import { paragraphCues } from './story-markup.ts';
// Line breaks after a small edit in a long paragraph.
//
// A w:p (CT_P, ECMA-376 Part 1 §17.3.1.22) breaks into lines one after another,
// each from where the last one ended. For simple text, an edit to its runs
// (w:r, CT_R, §17.3.2.25) or their text (w:t, CT_Text, §17.3.3.31) cannot move
// a line that closed two full lines before the first changed character. Keep
// those lines of the previous revision, and break only the rest from the start
// of the first line that is not kept.
//
// Some text selects rules for the whole paragraph. One East Asian character,
// for example, can move a line far before it. So this applies only when every
// character and run property of the paragraph is in a small set without such
// rules. Anything else breaks the whole paragraph.

import type { OoxmlProperty } from '@docx-editor.dev/core/store';
import type { OoxmlElement, OoxmlNode } from '../store/package/ooxml-tree.ts';
import { sameOrderedChildren } from '../store/package/same-ordered-children.ts';
import { weakRefOf, type WeakRefOf } from '../store/package/weak-ref.ts';
import { modelTextOfRunChild } from './field-run-text.ts';
import { paragraphHyphenation } from './hyphenation/automatic-hyphen-break.ts';
import type { ParagraphKeyMemoEntry, ParagraphLayoutCache } from './layout-cache.ts';
import { lineHangingPunctuationAdvance } from './line-hanging-punctuation.ts';
import type { ParagraphBreakRequest } from './paragraph-break-request.ts';
import { readOnlyBreakCache } from './paragraph-cache-peek.ts';
import { frozenLine, type PendingLine } from './pending-line.ts';
import { paragraphMergeGroupOf } from './story-roots.ts';
import { styleSeparatorMembersOf } from './style-separator-group.ts';
import { paragraphIsRtl } from './rtl-paragraph.ts';
import { editableTableParagraph, ordinaryBreakParagraph } from './table-ordinary-paragraph.ts';

type Variant = (node: OoxmlNode, key: string) => ParagraphKeyMemoEntry | undefined;
type Revision = {
  readonly paragraph: WeakRefOf<OoxmlElement>;
  readonly key: string;
  readonly id: string;
  readonly tag: string;
};
type Request = Omit<ParagraphBreakRequest, 'cache' | 'cacheKey'>;

interface EditIndex {
  readonly variant: Variant;
  /** The last break of each context tag, least recently stored first. */
  readonly revisions: Map<string, Revision>;
  /**
   * The tag of the paragraph whose content changed most recently. Eviction
   * skips it, so the other paragraphs of a pass cannot evict the paragraph
   * that you type in.
   */
  editedTag: string | undefined;
  /**
   * The paragraph of the entry of `editedTag`. Each entry holds its paragraph
   * weakly, and a typing burst can drop the previous revision before the next
   * key. This one strong reference keeps the next edit able to compare. It
   * holds one paragraph only, and a replacement or `clearEditedParagraphs`
   * releases it.
   */
  editedParagraph: OoxmlElement | undefined;
  /** Entries for each paragraph id. A lookup for any other paragraph costs one check. */
  readonly ids: Map<string, number>;
  /** The revision that made each line array that the main cache can return. */
  readonly breaks: WeakMap<readonly PendingLine[], Revision>;
}

const indexes = new WeakMap<object, EditIndex>();
// One entry for each paragraph and layout context that was broken recently:
// 256 entries and the edited paragraph. A miss only costs a full break.
const MAX_REVISIONS = 257;
// Lines that close before the edit and are not kept. Two lines keep every
// look past a line end (the next word, a hanging space or mark) in old text.
const UNKEPT_LINES = 2;
// A shorter paragraph breaks fast enough in full.
const MIN_KEPT_LINES = 8;

function emptyIndex(variant: Variant): EditIndex {
  return {
    variant,
    revisions: new Map(),
    editedTag: undefined,
    editedParagraph: undefined,
    ids: new Map(),
    breaks: new WeakMap(),
  };
}

export function enableEditedParagraphs(cache: object, variant: Variant): void {
  indexes.set(cache, emptyIndex(variant));
}

export function clearEditedParagraphs(cache: object): void {
  const index = indexes.get(cache);
  if (index) indexes.set(cache, emptyIndex(index.variant));
}

/**
 * @internal The entries of the index of `cache`, and whether its count for
 * each paragraph id agrees with them.
 */
export function editedParagraphIndexTestState(cache: object): {
  readonly entries: number;
  readonly consistent: boolean;
} {
  const index = indexes.get(cache);
  if (!index) return { entries: 0, consistent: true };
  const counts = new Map<string, number>();
  for (const { id } of index.revisions.values()) counts.set(id, (counts.get(id) ?? 0) + 1);
  const consistent =
    counts.size === index.ids.size &&
    [...counts].every(([id, count]) => index.ids.get(id) === count) &&
    (index.editedTag === undefined || index.revisions.has(index.editedTag));
  return { entries: index.revisions.size, consistent };
}

let observed: { kept: number; broken: number } | null = null;

/** @internal Counts lines kept from the previous revision and lines broken again. */
export function editedParagraphTestRecorder(): {
  readonly kept: number;
  readonly broken: number;
  dispose(): void;
} {
  const counts = { kept: 0, broken: 0 };
  const prior = observed;
  observed = counts;
  return {
    get kept() {
      return counts.kept;
    },
    get broken() {
      return counts.broken;
    },
    dispose() {
      if (observed === counts) observed = prior;
    },
  };
}

// w:rtl (CT_OnOff, §17.3.2.30), w:cs (CT_OnOff, §17.3.2.7), w:eastAsianLayout
// (CT_EastAsianLayout, §17.3.2.10), w:fitText (CT_FitText, §17.3.2.14),
// w:em (CT_Em, §17.3.2.12), and a w:rFonts hint (CT_Fonts, §17.3.2.26).
const COMPLEX_RUN_PROPERTIES = new Set(['rtl', 'cs', 'eastAsianLayout', 'fitText', 'em']);
function complexRunProperty(property: OoxmlProperty): boolean {
  return (
    COMPLEX_RUN_PROPERTIES.has(property.localName) ||
    (property.localName === 'rFonts' && property.attributes?.hint !== undefined)
  );
}

/**
 * Where the paragraph sits. An eligible request has the plain prepass key (the
 * variant lookup matches `key` exactly), and `bodyParagraphBreakKey` adds a
 * placement suffix whenever one of these values can move a line: exclusions,
 * an own band, or a displaced anchor start. With no suffix, the break cache
 * already returns the same lines at any of these values, so the tag does not
 * hold them either. Each other scalar stays in the tag, so a new flow input
 * stops reuse until it is reviewed, and never changes a kept line.
 */
const PLACEMENT_SCALARS = new Set([
  'paragraphStartY',
  'anchorParagraphStartY',
  'regionBottomY',
  'paragraphSpaceBefore',
]);

/** Every input of the break except the paragraph's content, or undefined to refuse. */
function contextTag(v: ParagraphKeyMemoEntry, request: Request): string | undefined {
  const { flow } = request;
  if (
    flow.startOffset ||
    flow.pageExclusionZones?.length ||
    flow.fieldCodeRanges?.length ||
    flow.tocLinkStyleRanges?.length ||
    flow.suppressEmptyPlaceholderLine ||
    flow.advanceShifts ||
    flow.anchorCellBox ||
    flow.ownBandsFromFirstLine?.size
  )
    return;
  // Automatic hyphenation (w:autoHyphenation, CT_OnOff, ECMA-376 Part 1
  // §17.15.1.10) counts consecutive hyphenated lines across the whole
  // paragraph (w:consecutiveHyphenLimit, CT_DecimalNumber, §17.15.1.22).
  if (paragraphHyphenation(request.styleCascade, request.formatting.props)) return;
  // A right-to-left paragraph (w:bidi, CT_OnOff, §17.3.1.6) reorders each line.
  // Inherited complex script, East Asian or fitted text runs refuse too.
  const { formatting } = request;
  if (
    paragraphIsRtl(formatting.props) ||
    formatting.inheritedRunProperties.some(complexRunProperty) ||
    formatting.markRunProperties.some(complexRunProperty)
  )
    return;
  const scalars: unknown[] = [];
  for (const [name, value] of Object.entries(flow)) {
    if (typeof value === 'object' || typeof value === 'function') continue;
    if (PLACEMENT_SCALARS.has(name)) continue;
    scalars.push(name, value);
  }
  return JSON.stringify([
    request.paragraphId,
    v.producerIdentity,
    v.drawingIdentity,
    v.projectionIdentity,
    v.exclusionIdentity,
    v.propertiesToken,
    request.producer,
    request.compatibilityMode ?? null,
    request.bodyLineUnit ?? null,
    request.available,
    request.indentLeft,
    flow.marginExtent?.left ?? null,
    flow.marginExtent?.right ?? null,
    flow.cellAnchorScope?.inTableCell ?? null,
    scalars,
  ]);
}

// Run properties (w:rPr, CT_RPr, ECMA-376 Part 1 §17.3.2.28) that change
// only the width, height or paint of their own text. Fonts (w:rFonts,
// CT_Fonts, §17.3.2.26), languages (w:lang, CT_Language, §17.3.2.20) and
// styles (w:rStyle, CT_String, §17.3.2.29) can select East Asian or complex
// script rules, so they refuse.
const SIMPLE_RUN_PROPERTIES = new Set([
  'b',
  'bCs',
  'i',
  'iCs',
  'u',
  'sz',
  'szCs',
  'color',
  'strike',
  'dstrike',
  'caps',
  'smallCaps',
  'highlight',
  'shd',
  'noProof',
  'spacing',
  'vertAlign',
  'position',
  'kern',
]);

/**
 * Characters with no rule that reads beyond the nearest break: Latin,
 * Greek and Cyrillic letters, ASCII marks and common quotes and dashes.
 * East Asian, complex script and right-to-left text select rules for the
 * whole paragraph. Combining marks, no-break spaces and hyphens join
 * neighbours, and optional hyphens (U+00AD) break inside words.
 */
function simpleCode(code: number): boolean {
  if (code >= 0x20 && code <= 0x7e) return true;
  if (code >= 0xc0 && code <= 0x24f) return true;
  // Greek letters with and without tonos and dialytika. U+0387 (ano teleia)
  // is punctuation and refuses.
  if (code === 0x386 || (code >= 0x388 && code <= 0x3ce)) return true;
  if (code >= 0x400 && code <= 0x45f) return true;
  return (
    code === 0x2013 ||
    code === 0x2014 ||
    code === 0x2018 ||
    code === 0x2019 ||
    code === 0x201c ||
    code === 0x201d
  );
}

const simpleTexts = new WeakMap<object, boolean>();
const simpleParagraphs = new WeakMap<object, boolean>();

function simpleTextNode(node: OoxmlElement): boolean {
  let known = simpleTexts.get(node);
  if (known === undefined) {
    known = true;
    for (const value of node.children) {
      if (value.kind !== 'textValue') {
        known = false;
        break;
      }
      const text = value.value;
      for (let i = 0; i < text.length && known; i++) known = simpleCode(text.charCodeAt(i));
    }
    simpleTexts.set(node, known);
  }
  return known;
}

function simpleRunChild(node: OoxmlNode): boolean {
  if (node.kind === 'textValue') return false;
  if (node.kind === 'text' || node.kind === 'deletedText') return simpleTextNode(node);
  if (node.kind === 'tab') return node.children.length === 0;
  if (node.kind === 'runProperties')
    return node.children.every(
      (property) => property.children.length === 0 && SIMPLE_RUN_PROPERTIES.has(property.localName)
    );
  // A text wrapping w:br (CT_Br, §17.3.3.1) ends a line. Page and column
  // breaks also move the following text.
  if (node.kind === 'hardBreak')
    return node.attributes.every((a) => a.localName === 'type' && a.value === 'textWrapping');
  return node.localName === 'lastRenderedPageBreak' && node.children.length === 0;
}

function simpleRun(node: OoxmlNode): boolean {
  return node.kind === 'run' && node.children.every(simpleRunChild);
}

// w:ins (CT_RunTrackChange, §17.13.5.18) and w:del (CT_RunTrackChange,
// §17.13.5.14) around runs.
function isRevision(node: OoxmlNode): boolean {
  return node.kind === 'revisionInsert' || node.kind === 'revisionDelete';
}

/** Every run of the paragraph has simple properties and characters only. */
function simpleParagraph(paragraph: OoxmlElement): boolean {
  let known = simpleParagraphs.get(paragraph);
  if (known === undefined) {
    known = paragraph.children.every(
      (child) =>
        child.kind === 'paragraphProperties' ||
        (child.kind !== 'textValue' && child.localName === 'proofErr') ||
        simpleRun(child) ||
        (child.kind !== 'textValue' && isRevision(child) && child.children.every(simpleRun))
    );
    simpleParagraphs.set(paragraph, known);
  }
  return known;
}

/** Model length of a run child, a run, or a paragraph child (§17.3.1.22). */
function modelLength(node: OoxmlNode): number {
  if (node.kind !== 'textValue' && isRevision(node)) {
    let length = 0;
    for (const child of node.children) length += modelLength(child);
    return length;
  }
  if (node.kind === 'run') {
    let length = 0;
    for (const child of node.children) length += modelTextOfRunChild(child).length;
    return length;
  }
  return node.kind === 'textValue' ? node.value.length : modelTextOfRunChild(node).length;
}

function sameNode(a: OoxmlNode, b: OoxmlNode): boolean {
  if (a === b) return true;
  if (a.kind === 'textValue' || b.kind === 'textValue') return false;
  return (
    a.kind === b.kind &&
    a.namespaceUri === b.namespaceUri &&
    a.localName === b.localName &&
    a.attributes.length === b.attributes.length &&
    a.attributes.every(
      (attribute, i) =>
        attribute.localName === b.attributes[i]!.localName &&
        attribute.namespaceUri === b.attributes[i]!.namespaceUri &&
        attribute.value === b.attributes[i]!.value
    ) &&
    sameOrderedChildren(a, b)
  );
}

function textOf(node: OoxmlNode): string | undefined {
  if (node.kind !== 'text' || node.children.length !== 1) return;
  const value = node.children[0]!;
  return value.kind === 'textValue' ? value.value : undefined;
}

function commonPrefix(a: string, b: string): number {
  const end = Math.min(a.length, b.length);
  let i = 0;
  while (i < end && a.charCodeAt(i) === b.charCodeAt(i)) i++;
  return i;
}

/**
 * The model offset of the first difference between two revisions of one
 * paragraph, or Infinity when all its children match. Everything before
 * the first change, including the text and properties, is the same.
 */
function firstDifference(before: OoxmlElement, after: OoxmlElement): number {
  let offset = 0;
  const count = Math.min(before.children.length, after.children.length);
  for (let i = 0; i < count; i++) {
    const a = before.children[i]!;
    const b = after.children[i]!;
    if (sameNode(a, b)) {
      offset += a.kind === 'paragraphProperties' ? 0 : modelLength(a);
      continue;
    }
    if (a.kind !== 'run' || b.kind !== 'run') return offset;
    const runCount = Math.min(a.children.length, b.children.length);
    for (let c = 0; c < runCount; c++) {
      const x = a.children[c]!;
      const y = b.children[c]!;
      if (sameNode(x, y)) {
        offset += x.kind === 'runProperties' ? 0 : modelLength(x);
        continue;
      }
      // w:rPr (CT_RPr, §17.3.2.28) applies to all text of the run.
      if (c === 0 && (x.kind === 'runProperties' || y.kind === 'runProperties')) return offset;
      const p = textOf(x);
      const q = textOf(y);
      return p === undefined || q === undefined ? offset : offset + commonPrefix(p, q);
    }
    return offset;
  }
  // Do not scan both paragraphs again to decide which entry to retain.
  return before.children.length === after.children.length ? Number.POSITIVE_INFINITY : offset;
}

/** The model offset where the first tracked change starts, or Infinity. */
function firstRevision(paragraph: OoxmlElement): number {
  let offset = 0;
  for (const child of paragraph.children) {
    if (isRevision(child)) return offset;
    offset += child.kind === 'paragraphProperties' ? 0 : modelLength(child);
  }
  return Number.POSITIVE_INFINITY;
}

/**
 * A line the next line can start after without any state from it. It ends
 * at an ordinary space (U+0020), so no cut of an oversized word continues.
 */
function plainLineEnd(line: PendingLine): boolean {
  const text = line.spans.at(-1)?.text;
  return (
    !!text?.endsWith(' ') &&
    !line.pageBreakAfter &&
    !line.columnBreakAfter &&
    !line.manualBreakAfter &&
    !line.spaceShrink &&
    !line.borrowedSpace &&
    !line.compressesSpaces &&
    !line.firstLineOffset &&
    !line.deletedRanges?.length &&
    !line.wrapSegment &&
    !line.wrapPassages &&
    line.drawings.length === 0 &&
    !lineHangingPunctuationAdvance(line)
  );
}

/**
 * How many leading lines of `lines` (the break of `before`) the break of
 * `after` keeps, and their end offset, or undefined to break in full.
 */
function keptLines(
  lines: readonly PendingLine[],
  after: OoxmlElement,
  edit: number
): number | undefined {
  if (lines.length < MIN_KEPT_LINES + UNKEPT_LINES + 1) return;
  // The line that holds the first changed character, or the last line.
  let low = 0;
  let high = lines.length - 1;
  while (low < high) {
    const mid = (low + high + 1) >> 1;
    if (lines[mid]!.start <= edit) low = mid;
    else high = mid - 1;
  }
  let kept = low - UNKEPT_LINES;
  // Each kept line ends where the next one starts, at an ordinary wrap.
  while (kept >= MIN_KEPT_LINES) {
    const last = lines[kept - 1]!;
    const next = lines[kept]!;
    if (last.end === next.start && last.end < edit && plainLineEnd(last)) break;
    kept--;
  }
  if (kept < MIN_KEPT_LINES) return;
  // A kept line holds no tracked change: a view or author filter can show
  // it another way. Both revisions are the same before the edit.
  if (lines[kept]!.start > firstRevision(after)) return;
  for (let i = 0; i < kept; i++) {
    const line = lines[i]!;
    if (
      !Object.isFrozen(line) ||
      (i > 0 && lines[i - 1]!.end !== line.start) ||
      line.deletedRanges?.length ||
      line.changeSites?.length ||
      line.anchorRevisions?.length
    )
      return;
  }
  return kept;
}

/** The context tag of an eligible paragraph, or undefined. */
function eligibleTag(index: EditIndex, key: string, request: Request): string | undefined {
  const paragraph = request.paragraph;
  if (
    paragraph.kind !== 'paragraph' ||
    paragraphCues(paragraph) ||
    styleSeparatorMembersOf(paragraph) ||
    paragraphMergeGroupOf(paragraph) ||
    !(ordinaryBreakParagraph(paragraph) || editableTableParagraph(paragraph, true)) ||
    !simpleParagraph(paragraph)
  )
    return;
  const v = index.variant(paragraph, key);
  return v && contextTag(v, request);
}

function countId(index: EditIndex, id: string, delta: number): void {
  const count = (index.ids.get(id) ?? 0) + delta;
  if (count > 0) index.ids.set(id, count);
  else index.ids.delete(id);
}

/**
 * Store `revision` of `paragraph` as the newest entry of its tag. `edited`
 * gives it the edited slot, which holds `paragraph` strongly. A full index
 * evicts its oldest entry other than that slot.
 */
function remember(
  index: EditIndex,
  revision: Revision,
  paragraph: OoxmlElement,
  edited: boolean
): void {
  const { revisions } = index;
  // The tag starts with the paragraph id, so a replaced entry has the same id.
  if (!revisions.delete(revision.tag)) countId(index, revision.id, 1);
  revisions.set(revision.tag, revision);
  if (edited) index.editedTag = revision.tag;
  // The slot follows the entry of its tag, also when an unchanged copy
  // replaces it, so it never keeps a paragraph that no entry names.
  if (revision.tag === index.editedTag) index.editedParagraph = paragraph;
  if (revisions.size <= MAX_REVISIONS) return;
  for (const [tag, oldest] of revisions) {
    if (tag === index.editedTag) continue;
    revisions.delete(tag);
    countId(index, oldest.id, -1);
    return;
  }
}

function revisionOf(
  index: EditIndex,
  tag: string,
  request: Request,
  key: string,
  lines: readonly PendingLine[]
): Revision {
  const id = request.paragraphId;
  const revision = { paragraph: weakRefOf(request.paragraph as OoxmlElement), key, id, tag };
  index.breaks.set(lines, revision);
  return revision;
}

/**
 * The main cache returned `lines` for a paragraph. After Undo or Redo these
 * are the lines of an earlier revision, so that revision becomes the entry of
 * its tag again, and the next edit compares with it. Only a tag that still
 * has an entry changes: an evicted paragraph stays out.
 */
export function noteCachedParagraphLines(
  cache: ParagraphLayoutCache<readonly PendingLine[]>,
  lines: readonly PendingLine[]
): void {
  const index = indexes.get(cache);
  const revision = index?.breaks.get(lines);
  if (!index || !revision) return;
  const current = index.revisions.get(revision.tag);
  if (!current || current === revision) return;
  const paragraph = revision.paragraph.deref();
  if (paragraph && paragraph !== current.paragraph.deref())
    remember(index, revision, paragraph, true);
}

/**
 * Remember a complete break of `request` under `key`, for the next revision of
 * the same paragraph. Only a paragraph long enough to keep lines takes an entry.
 */
export function rememberEditedParagraph(
  cache: ParagraphLayoutCache<readonly PendingLine[]>,
  key: string,
  request: Request,
  lines: readonly PendingLine[]
): void {
  const index = indexes.get(cache);
  if (!index || lines.length < MIN_KEPT_LINES + UNKEPT_LINES + 1) return;
  const tag = eligibleTag(index, key, request);
  if (!tag) return;
  // A full break after a change to the content, for example an edit before
  // the kept lines, still marks the paragraph as the one being edited. An
  // entry whose paragraph was collected was another node, so it counts as an
  // edit too: the next key then has a strong previous revision.
  const paragraph = request.paragraph as OoxmlElement;
  const previous = index.ids.has(request.paragraphId) ? index.revisions.get(tag) : undefined;
  const before = previous?.paragraph.deref();
  const edited =
    previous !== undefined &&
    before !== paragraph &&
    (before === undefined || !sameNode(before, paragraph));
  remember(index, revisionOf(index, tag, request, key, lines), paragraph, edited);
}

/**
 * Lines for `request` that keep the start of the previous revision's break of
 * the same paragraph, or undefined. `breakTail` breaks the request from its
 * `flow.startOffset`. The result becomes the entry for the next revision.
 */
export function editedParagraphLines(
  cache: ParagraphLayoutCache<readonly PendingLine[]>,
  key: string,
  request: Request,
  breakTail: (request: Request) => readonly PendingLine[]
): readonly PendingLine[] | undefined {
  const index = indexes.get(cache);
  if (!index?.ids.has(request.paragraphId)) return;
  const tag = eligibleTag(index, key, request);
  const previous = tag === undefined ? undefined : index.revisions.get(tag);
  const before = previous?.paragraph.deref();
  if (!tag || !previous || !before || before === request.paragraph) return;
  const lines = readOnlyBreakCache(cache)?.get(previous.key);
  // The lines must be the break that `previous` stored. Another break stored
  // under the same key later has no known relation to `before`.
  if (!lines || index.breaks.get(lines) !== previous) return;
  const after = request.paragraph as OoxmlElement;
  const edit = firstDifference(before, after);
  const kept = keptLines(lines, after, edit);
  if (kept === undefined) return;
  const startOffset = lines[kept]!.start;
  const tail = breakTail({ ...request, flow: { ...request.flow, startOffset } });
  // The tail must start where the kept lines end, and its first line is no
  // first line of the paragraph.
  if (tail.length === 0 || tail[0]!.start !== startOffset || tail[0]!.firstLineOffset) return;
  if (observed) {
    observed.kept += kept;
    observed.broken += tail.length;
  }
  const result = [...lines.slice(0, kept), ...tail.map(frozenLine)];
  // An unchanged copy of the paragraph (a new node with the same content)
  // differs nowhere before its end, and takes no edited slot.
  const edited = Number.isFinite(edit);
  remember(index, revisionOf(index, tag, request, key, result), after, edited);
  return result;
}
