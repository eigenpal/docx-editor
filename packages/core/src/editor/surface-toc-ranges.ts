import { tocContentKey } from '../store/package/toc-content-key.ts';
import { FieldResultsModeMemo } from '../store/package/field-result-mode.ts';
import { findNode } from '../store/package/ooxml-edit.ts';
// Field boundaries, rather than paragraph ownership, define the generated read-only region.
import { paragraphOffsetIndex, type OoxmlPart, type TreeDocOp } from '@docx-editor.dev/core/store';
import type { OoxmlElement } from '../store/package/ooxml-tree.ts';
import { detectBodyTocs, tocFieldRange, type DetectedToc } from '../store/package/toc-detect.ts';
import { treeOpReach } from '../store/store/tree-op-content-controls.ts';
import { parentOf } from '../store/store/tree-op-nodes.ts';
import { galleryOf } from '../store/store/tree-op-toc-remove.ts';
import type { SemanticPosition, SemanticSelection } from '../layout/semantic-interaction.ts';

const NO_REMOVED_TOCS: ReadonlySet<string> = new Set();
/** The refusal of a write into a generated table of contents. */
export const TOC_READ_ONLY_REFUSAL = 'the table of contents is generated and read-only';
/** A table or TOC at the caret would land inside a TOC field: no paragraph boundary is there. */
export const TOC_BLOCK_REFUSAL =
  'this would land inside the table of contents; add a paragraph after this line first';

export interface TocParagraphRange {
  readonly toc: DetectedToc;
  readonly paragraphId: string;
  readonly start: number;
  readonly end: number;
  readonly length: number;
  readonly startsHere: boolean;
  readonly endsHere: boolean;
}
const cache = new FieldResultsModeMemo<object, readonly TocParagraphRange[]>();
export function tocParagraphRanges(part: OoxmlPart): readonly TocParagraphRange[] {
  const key = tocContentKey(part);
  const cached = cache.get(key);
  if (cached) return cached;
  const tocs = detectBodyTocs(part);
  const ranges: TocParagraphRange[] = [];
  for (const toc of tocs) {
    const field = tocFieldRange(toc);
    for (const paragraphId of new Set([
      toc.beginParagraphId,
      ...toc.resultParagraphIds,
      toc.endParagraphId,
    ])) {
      const paragraph = findNode(part, paragraphId);
      if (paragraph?.kind !== 'paragraph') continue;
      const offsets = paragraphOffsetIndex(paragraph);
      const startsHere = paragraphId === toc.beginParagraphId;
      const endsHere = paragraphId === toc.endParagraphId;
      ranges.push({
        toc,
        paragraphId,
        length: offsets.length,
        startsHere,
        endsHere,
        start: startsHere ? (offsets.spanOf(toc.beginNodeId)?.start ?? 0) : 0,
        // A simple field (`w:fldSimple`) is one node: its own span ends the region.
        end: endsHere
          ? (offsets.spanOf(field?.endNodeId ?? toc.beginNodeId)?.end ?? offsets.length)
          : offsets.length,
      });
    }
  }
  cache.set(key, ranges);
  return ranges;
}
// A document may have many TOC fields (ECMA-376 Part 1 §17.16.5.68).
// Group their paragraphs once for the hover and lock checks on this revision.
const rangesByToc = new FieldResultsModeMemo<object, Map<string, TocParagraphRange[]>>();
export function rangesForToc(part: OoxmlPart, id: string): readonly TocParagraphRange[] {
  const key = tocContentKey(part);
  let groups = rangesByToc.get(key);
  if (!groups) {
    groups = new Map();
    for (const range of tocParagraphRanges(part)) {
      const list = groups.get(range.toc.id);
      if (list) list.push(range);
      else groups.set(range.toc.id, [range]);
    }
    rangesByToc.set(key, groups);
  }
  return groups.get(id) ?? [];
}
const paragraphIdCache = new FieldResultsModeMemo<object, ReadonlySet<string>>();
/** The paragraphs that hold part of a TOC field, from {@link tocParagraphRanges}. */
export function tocParagraphIdSet(part: OoxmlPart): ReadonlySet<string> {
  const key = tocContentKey(part);
  const cached = paragraphIdCache.get(key);
  if (cached) return cached;
  const ids = new Set(tocParagraphRanges(part).map((range) => range.paragraphId));
  paragraphIdCache.set(key, ids);
  return ids;
}
export function fullyProtectedTocParagraphs(part: OoxmlPart): ReadonlySet<string> {
  return new Set(
    tocParagraphRanges(part)
      .filter((r) => r.start === 0 && r.end === r.length && !holdsOnlyEndMark(r))
      .map((r) => r.paragraphId)
  );
}
/** Whether the range's paragraph starts with the end mark, as a closing line does. */
function holdsOnlyEndMark(range: TocParagraphRange): boolean {
  return range.endsHere && !range.startsHere && range.end === 0;
}
function contains(range: TocParagraphRange, offset: number): boolean {
  if (holdsOnlyEndMark(range)) return false;
  if (range.startsHere && range.start > 0 && offset <= range.start) return false;
  if (range.endsHere && range.end < range.length && offset >= range.end) return false;
  return offset >= range.start && offset <= range.end;
}
/**
 * Whether content written at `offset` lands in the field result. The field's own edges are
 * outside it, even where the caret counts as inside a row ({@link contains}): content placed
 * there goes before the begin `w:fldChar` or after the end `w:fldChar`
 * (`store/store/tree-op-field-edge.ts`).
 */
function writeLandsInside(range: TocParagraphRange, offset: number): boolean {
  if (range.startsHere && offset === range.start) return false;
  if (range.endsHere && offset === range.end) return false;
  return contains(range, offset);
}
/** Whether a write over `[start, end)` of the range's paragraph reaches generated content. */
function rangeTouches(range: TocParagraphRange, start: number, end: number): boolean {
  return start === end ? writeLandsInside(range, start) : start < range.end && end > range.start;
}
/**
 * Whether a paragraph-level write (its properties or its mark) reaches generated content:
 * the paragraph holds generated text, or only field characters (such as a shown closing
 * line). An end paragraph whose end mark comes first, before a heading, holds no generated
 * text, so it keeps accepting paragraph formatting.
 */
function paragraphWriteTouches(range: TocParagraphRange): boolean {
  return range.end > range.start || range.length === 0;
}
export function tocAtPosition(
  part: OoxmlPart,
  position: SemanticPosition,
  /** TOCs that the write removes whole: a position in one of them is not a write into it. */
  removed: ReadonlySet<string> = NO_REMOVED_TOCS
): DetectedToc | undefined {
  return tocParagraphRanges(part).find(
    (r) =>
      r.paragraphId === position.paragraphId &&
      !removed.has(r.toc.id) &&
      contains(r, position.offset)
  )?.toc;
}
/**
 * Whether a format write over `[start, end)` of a paragraph is dropped because it reaches the
 * generated text of a table of contents. It asks the predicate that `opTouchesTocRange` asks
 * of each run's write ({@link rangeTouches}), so a read and the write agree on every span
 * that holds text. A zero-width span, such as an absolute position tab (`w:ptab`,
 * §17.3.3.23), counts when content written at its offset would land inside the field. No
 * format write reaches a zero-width span, so the toggle read skips one anyway
 * (`surface-format.ts`). Text before the field begins or after it ends is ordinary.
 */
export function tocHoldsSpan(
  part: OoxmlPart,
  span: { readonly paragraphId: string; readonly start: number; readonly end: number }
): boolean {
  const ranges = tocRangesByParagraph(part).get(span.paragraphId);
  if (!ranges) return false;
  return ranges.some((r) => rangeTouches(r, span.start, span.end));
}
const byParagraph = new WeakMap<OoxmlPart, ReadonlyMap<string, readonly TocParagraphRange[]>>();
/** The TOC ranges of each paragraph, so a read over many spans looks each one up once. */
function tocRangesByParagraph(part: OoxmlPart): ReadonlyMap<string, readonly TocParagraphRange[]> {
  let map = byParagraph.get(part);
  if (!map) {
    const grouped = new Map<string, TocParagraphRange[]>();
    for (const r of tocParagraphRanges(part)) {
      const list = grouped.get(r.paragraphId);
      if (list) list.push(r);
      else grouped.set(r.paragraphId, [r]);
    }
    map = grouped;
    byParagraph.set(part, map);
  }
  return map;
}
export function selectionTouchesTocRange(
  part: OoxmlPart,
  selection: SemanticSelection,
  removed: ReadonlySet<string> = NO_REMOVED_TOCS
): boolean {
  const { anchor, head } = selection;
  if (anchor.paragraphId === head.paragraphId) {
    const start = Math.min(anchor.offset, head.offset),
      end = Math.max(anchor.offset, head.offset);
    return tocParagraphRanges(part).some(
      (r) => r.paragraphId === anchor.paragraphId && rangeTouches(r, start, end)
    );
  }
  // Whole controls can be removed by a surrounding selection. The operation guard checks
  // writes into generated paragraphs; selection endpoints catch edits starting inside one.
  return (
    tocAtPosition(part, anchor, removed) !== undefined ||
    tocAtPosition(part, head, removed) !== undefined
  );
}
/** The TOCs that a batch removes whole (`removeToc`). */
export function tocsRemovedBy(ops: readonly TreeDocOp[]): ReadonlySet<string> {
  const ids = ops.flatMap((op) => (op.op === 'removeToc' ? [op.tocId] : []));
  return ids.length === 0 ? NO_REMOVED_TOCS : new Set(ids);
}
/** Maps an offset an op names back to the part before its batch; see `batchTouchesTocRange`. */
type BatchOffset = (paragraphId: string, offset: number) => number;
const unmoved: BatchOffset = (_paragraphId, offset) => offset;

export function opTouchesTocRange(
  part: OoxmlPart,
  op: TreeDocOp,
  before: BatchOffset = unmoved,
  /** TOCs that an earlier op of the batch removed (`removeToc`): nothing of them is left. */
  removedTocIds: ReadonlySet<string> = NO_REMOVED_TOCS
): boolean {
  // The table's own page-number pass rewrites only the numbers it generated, in the rows of
  // the table it names. It is not an edit of generated text, so the guard does not stop it.
  if (op.op === 'rewriteTocPageNumbers') return false;
  const all = tocParagraphRanges(part);
  const ranges =
    removedTocIds.size === 0 ? all : all.filter((range) => !removedTocIds.has(range.toc.id));
  if (ranges.length === 0) return false;
  // A block before a paragraph inside an existing TOC would land in its field.
  if (op.op === 'insertToc' || op.op === 'insertTable') {
    // A split anchor is a TOC paragraph cut in two: any TOC paragraph refuses it.
    if (op.splitAt !== undefined) {
      return ranges.some((r) => r.paragraphId === op.beforeParagraphId);
    }
    return tocRefusesInsertBefore(part, op.beforeParagraphId);
  }
  const reach = treeOpReach(op);
  if (reach.kind === 'nodes') {
    return reach.targets.some((target) =>
      ranges.some((r) => {
        if (target.nodeId !== r.paragraphId) return false;
        if (target.range) {
          const { start, end } = target.range;
          return rangeTouches(r, before(r.paragraphId, start), before(r.paragraphId, end));
        }
        // The paragraph a TOC ends in takes the next paragraph's join: the joined text lands
        // after its end mark. A closing line that holds only the end mark also takes a section
        // break that ends there. Neither changes the field.
        if (r.endsHere && op.op === 'joinParagraphs' && op.firstId === r.paragraphId) return false;
        if (holdsOnlyEndMark(r) && op.op === 'setSectionMark') return false;
        if (target.removes || target.structural) return true;
        return paragraphWriteTouches(r);
      })
    );
  }
  // Text typed inside a content control (a TOC control included) names the control and the
  // position it lands at; the position decides, as for a range op.
  if (reach.kind === 'control' && reach.at && !reach.replacesContent) {
    const { paragraphId } = reach.at;
    const offset = before(paragraphId, reach.at.offset);
    return ranges.some((r) => r.paragraphId === paragraphId && rangeTouches(r, offset, offset));
  }
  // Page setup names the paragraph whose section it writes; the section is not TOC content.
  if (op.op === 'setSectionProperties') return false;
  // Retain the existing refusal for paragraph ids in other operation shapes.
  const ids = new Set(ranges.map((r) => r.paragraphId));
  const inspect = (value: unknown, key = ''): boolean => {
    if (typeof value === 'string') return /(?:Id|Ids)$/.test(key) && ids.has(value);
    if (Array.isArray(value)) return value.some((v) => inspect(v, key));
    return (
      !!value && typeof value === 'object' && Object.entries(value).some(([k, v]) => inspect(v, k))
    );
  };
  return inspect(op);
}

/**
 * Whether any op of a batch reaches generated content. The ranges describe the part before
 * the batch, so a later op's offsets are read back through the text that earlier ops insert
 * or delete: a link wrapped around text the batch just typed names that text, not the TOC.
 */
export function batchTouchesTocRange(
  part: OoxmlPart,
  ops: readonly TreeDocOp[],
  /** The batch is attributed as tracked changes when committed (suggesting mode). */
  tracked = false
): boolean {
  const edits: { paragraphId: string; at: number; inserted: number; deleted: number }[] = [];
  const before: BatchOffset = (paragraphId, offset) => {
    let at = offset;
    for (let index = edits.length - 1; index >= 0; index -= 1) {
      const edit = edits[index]!;
      if (edit.paragraphId !== paragraphId || at <= edit.at) continue;
      at = at >= edit.at + edit.inserted ? at - edit.inserted + edit.deleted : edit.at;
    }
    return at;
  };
  const removedTocIds = new Set<string>();
  for (const op of ops) {
    if (opTouchesTocRange(part, op, before, removedTocIds)) return true;
    // A range deletion that covers a whole TOC removes it first (`range-toc-removal.ts`).
    if (op.op === 'removeToc') removedTocIds.add(op.tocId);
    if (op.op === 'insertText') {
      edits.push({
        paragraphId: op.paragraphId,
        at: op.offset,
        inserted: op.text.length,
        deleted: 0,
      });
    } else if (op.op === 'deleteText' && !op.revision && !tracked) {
      // A tracked deletion strikes the text in place, so later offsets do not move.
      const deleted = op.end - op.start;
      edits.push({ paragraphId: op.paragraphId, at: op.start, inserted: 0, deleted });
    }
  }
  return false;
}
/**
 * Whether the TOC guard protects a paragraph from paragraph-level writes (its properties,
 * its mark, a table split): it holds generated text, or only the end mark. A closing line
 * that also holds a heading takes them freely.
 */
export function tocProtectsParagraph(part: OoxmlPart, paragraphId: string): boolean {
  // Looked up per paragraph: a toolbar read over Select All asks this of every paragraph.
  return tocRangesByParagraph(part).get(paragraphId)?.some(paragraphWriteTouches) ?? false;
}
/** Whether a paragraph is a closing line: it starts with a TOC's end mark. */
export function tocIsClosingLine(part: OoxmlPart, paragraphId: string): boolean {
  return tocParagraphRanges(part).some((r) => r.paragraphId === paragraphId && holdsOnlyEndMark(r));
}
/**
 * The paragraph a block inserted at the caret (a table or a TOC) goes before. A block goes
 * before the caret's paragraph, except on a closing line: there it would land inside the
 * field result, so it goes after the closing line, as a pasted table does. Null when no
 * paragraph follows the closing line in its container.
 */
export function tocBlockAnchor(part: OoxmlPart, paragraphId: string): string | null {
  if (!tocIsClosingLine(part, paragraphId)) return paragraphId;
  const siblings = parentOf(part, paragraphId)?.children ?? [];
  const next = siblings[siblings.findIndex((child) => child.id === paragraphId) + 1];
  return next?.kind === 'paragraph' ? next.id : null;
}
/**
 * Whether the TOC guard refuses a block (a table or a TOC) inserted before a paragraph: any
 * TOC paragraph except the one where a TOC begins, since a block there would land in the field.
 */
export function tocRefusesInsertBefore(part: OoxmlPart, paragraphId: string): boolean {
  return tocParagraphRanges(part).some((r) => r.paragraphId === paragraphId && !r.startsHere);
}
/** Whether the TOC guard refuses a section mark on a paragraph (see `opTouchesTocRange`). */
export function tocRefusesSectionMark(part: OoxmlPart, paragraphId: string): boolean {
  return tocParagraphRanges(part).some(
    (r) => r.paragraphId === paragraphId && !holdsOnlyEndMark(r)
  );
}
/**
 * Whether the TOC guard refuses a join of `paragraphIds` into the first one: every one
 * of them is removed or restructured, except a first paragraph that a TOC ends in (the
 * joined text lands after its end mark, so the guard lets the next paragraph join it).
 */
export function tocRefusesJoin(
  part: OoxmlPart,
  paragraphIds: readonly string[],
  removed: ReadonlySet<string> = NO_REMOVED_TOCS
): boolean {
  const ranges = tocParagraphRanges(part).filter((r) => !removed.has(r.toc.id));
  return paragraphIds.some((id, index) =>
    ranges.some((r) => r.paragraphId === id && !(index === 0 && r.endsHere))
  );
}
/**
 * Whether the TOC guard refuses text written over the selection. Inside one paragraph it
 * asks {@link selectionTouchesTocRange}. A range across paragraphs also removes the ones
 * between its ends and joins its ends, so it asks {@link tocRefusesJoin} too.
 */
export function tocRefusesTextWrite(
  part: OoxmlPart,
  selection: SemanticSelection,
  paragraphIds: readonly string[],
  /** TOCs that the write removes whole (`tocsRemovedBy` of its range deletion plan). */
  removed: ReadonlySet<string> = NO_REMOVED_TOCS
): boolean {
  if (selectionTouchesTocRange(part, selection, removed)) return true;
  if (selection.anchor.paragraphId === selection.head.paragraphId) return false;
  return tocRefusesJoin(part, paragraphIds, removed);
}
/** Whether the end of a paragraph, where an anchored object is inserted, is generated. */
export function tocAtParagraphEnd(part: OoxmlPart, paragraphId: string): boolean {
  return tocParagraphRanges(part).some(
    (r) => r.paragraphId === paragraphId && contains(r, r.length)
  );
}
/** One paragraph's selected span, `[start, end)` in its own offsets. */
export interface TocSelectedSpan {
  readonly paragraphId: string;
  readonly start: number;
  readonly end: number;
}
/**
 * Whether the TOC guard refuses a run format over `spans`. It asks the predicates
 * `opTouchesTocRange` asks of each op. Most formats drop the writes that reach generated
 * text and refuse only when none is left: a span that reaches ordinary text keeps a write,
 * as does a caret where typed text would land. The format painter writes the selection as
 * one unit, so `whole` refuses it when any write reaches generated text. A span past the
 * last character writes the paragraph mark. At a caret in an empty closing line a format is
 * armed for the next typed text, unless `writesEmptyMark` (clearing writes the mark).
 */
export function tocRefusesRunFormatting(
  part: OoxmlPart,
  spans: readonly TocSelectedSpan[],
  { whole, writesEmptyMark }: { readonly whole: boolean; readonly writesEmptyMark: boolean }
): boolean {
  const ranges = tocParagraphRanges(part);
  if (ranges.length === 0 || spans.length === 0) return false;
  const reaches = (span: TocSelectedSpan, inside: boolean) =>
    ranges.some((r) => {
      if (r.paragraphId !== span.paragraphId) return false;
      if (span.start === span.end)
        return writeLandsInside(r, span.start) || (writesEmptyMark && r.length === 0);
      const end = Math.min(span.end, r.length);
      if (span.start >= end) return paragraphWriteTouches(r);
      // Text before `r.start` or after `r.end` is ordinary and keeps its write.
      const touches = rangeTouches(r, span.start, end);
      return inside ? touches && span.start >= r.start && end <= r.end : touches;
    });
  return whole ? spans.some((span) => reaches(span, false)) : spans.every((s) => reaches(s, true));
}
/**
 * Whether the TOC guard refuses a paragraph format over `paragraphIds`. Most formats drop
 * the writes that reach a TOC paragraph and refuse only when none is left. A list or an
 * indent step writes the selection as one unit, so `whole` refuses it when any write
 * reaches one.
 */
export function tocRefusesParagraphFormatting(
  part: OoxmlPart,
  paragraphIds: readonly string[],
  whole: boolean
): boolean {
  const ranges = tocParagraphRanges(part);
  if (ranges.length === 0 || paragraphIds.length === 0) return false;
  const touches = (id: string) =>
    ranges.some((r) => r.paragraphId === id && paragraphWriteTouches(r));
  return whole ? paragraphIds.some(touches) : paragraphIds.every(touches);
}

export function tocControlId(toc: DetectedToc, part: OoxmlPart): string {
  const partial = rangesForToc(part, toc.id).some(
    (range) => range.start > 0 || range.end < range.length
  );
  return !partial && toc.contentControlId ? toc.contentControlId : `toc:${toc.id}`;
}

/**
 * The TOC whose content control holds a paragraph, when that control is the whole table of
 * contents: a block `w:sdt` (§17.5.2.29) whose `w:docPartObj` (§17.5.2.13) names the
 * "Table of Contents" gallery (`w:docPartGallery`, §17.5.2.11). Its heading and any other
 * paragraph in it belong to the TOC, though they hold no field text.
 */
export function tocOwningParagraph(part: OoxmlPart, paragraphId: string): DetectedToc | undefined {
  const controlled = detectBodyTocs(part).filter((toc) => {
    if (toc.contentControlId === undefined || toc.id !== toc.contentControlId) return false;
    // A wrapper control around the TOC and other content is not the TOC: only the gallery
    // control is.
    const control = findNode(part, toc.contentControlId);
    return (
      control !== null &&
      control.kind !== 'textValue' &&
      galleryOf(control as OoxmlElement) === 'Table of Contents'
    );
  });
  if (controlled.length === 0) return undefined;
  // A bounded walk up the node index: a body paragraph sits a few levels below the body.
  for (let node = parentOf(part, paragraphId), depth = 0; node && depth < 64; depth += 1) {
    const toc = controlled.find((candidate) => candidate.contentControlId === node!.id);
    if (toc) return toc;
    node = parentOf(part, node.id);
  }
  return undefined;
}

/**
 * The TOC whose chrome (hover, label tab, right-click) a paragraph outside the field takes:
 * {@link tocOwningParagraph}, when the chrome boxes that control. When the field fills only
 * part of a line, the chrome boxes the field alone ({@link tocControlId}), so the rest of the
 * control gets none. The paragraph stays editable either way.
 */
export function tocChromeOwningParagraph(
  part: OoxmlPart,
  paragraphId: string
): DetectedToc | undefined {
  const owner = tocOwningParagraph(part, paragraphId);
  return owner && tocControlId(owner, part) === owner.contentControlId ? owner : undefined;
}

/**
 * The TOC whose label tab the caret shows: the TOC at a refused write, or the one whose
 * control holds a paragraph with no field text, such as its heading (see
 * {@link tocChromeOwningParagraph}). The edge before the field begin, in a field paragraph,
 * is outside, as the write-lock notice says.
 */
export function tocAtCaret(part: OoxmlPart, head: SemanticPosition): DetectedToc | undefined {
  const caret = { anchor: head, head };
  if (selectionTouchesTocRange(part, caret)) return tocAtPosition(part, head);
  if (tocParagraphIdSet(part).has(head.paragraphId)) return undefined;
  return tocChromeOwningParagraph(part, head.paragraphId);
}

/**
 * The TOC a command addresses: the one named by `tocId`; else the right-click target, since a
 * menu row carries no id and, with two tables of contents, the caret is inside neither; else
 * the one holding `paragraphId`; else the only one.
 */
export function targetTocIn(
  part: OoxmlPart,
  tocId: string | undefined,
  contextTocId: string | null,
  paragraphId: string
): DetectedToc | null {
  const tocs = detectBodyTocs(part);
  if (tocId) return tocs.find((toc) => toc.id === tocId) ?? null;
  const pointed = contextTocId ? tocs.find((toc) => toc.id === contextTocId) : undefined;
  if (pointed) return pointed;
  return (
    tocs.find(
      (toc) =>
        toc.beginParagraphId === paragraphId ||
        toc.endParagraphId === paragraphId ||
        toc.resultParagraphIds.includes(paragraphId)
    ) ??
    tocOwningParagraph(part, paragraphId) ??
    (tocs.length === 1 ? tocs[0]! : null)
  );
}

/**
 * The TOC a pointer gesture on `target` in `paragraphId` addresses.
 *
 * A gesture on field text (a `[data-start]` run) addresses the TOC whose field result
 * (`TOC`, ECMA-376 §17.16.5.68) covers that text. A gesture on the TOC's content control, or
 * on a line of the field with no run under it (a tab leader, the line box, an empty closing
 * line), addresses the TOC when the line holds no text outside the field.
 */
export function tocForElement(
  part: OoxmlPart,
  paragraphId: string | null | undefined,
  target: Element | null
): DetectedToc | undefined {
  if (!paragraphId) return undefined;
  const owner = tocChromeOwningParagraph(part, paragraphId);
  if (owner) return owner;
  const run = target?.closest<HTMLElement>('[data-start]');
  return tocParagraphRanges(part).find(
    (range) =>
      range.paragraphId === paragraphId &&
      (run
        ? Number(run.dataset.start) < range.end && Number(run.dataset.end) > range.start
        : range.start === 0 && range.end === range.length)
  )?.toc;
}

/** Whether a body paragraph belongs to a detected TOC boundary or cached result. */
export function paragraphInBodyToc(part: OoxmlPart, paragraphId: string): boolean {
  return detectBodyTocs(part).some(
    (toc) =>
      toc.beginParagraphId === paragraphId ||
      toc.endParagraphId === paragraphId ||
      toc.resultParagraphIds.includes(paragraphId)
  );
}
