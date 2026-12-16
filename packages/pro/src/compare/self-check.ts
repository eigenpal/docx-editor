/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
/**
 * Proves a compare result with the engine's own review operations: accepting every revision
 * must give the revised document, and rejecting every revision must give the original.
 *
 * Text is the hard requirement. Paragraph properties are checked too, but a difference there
 * is reported rather than fatal: some structure has no revision form (a content control added
 * around existing text, a section break added or removed), and refusing the whole compare for
 * it would be worse than showing every text change.
 *
 * Only these stories are checked: the main story, the notes, and the headers and footers of the
 * final section. Earlier sections' headers and footers compare with the same engine.
 */
import {
  applyTreeOp,
  digestPart,
  readOoxmlPart,
  resolveHeaderFooterResolutionBySection,
  serializeOoxmlPart,
  sha256Bytes,
  type OoxmlNode,
  type OoxmlPackage,
  type OoxmlPart,
  type ParagraphDigest,
} from '@docx-editor.dev/core/store';
import { pushAll } from './arrays.ts';
import { markupFingerprint, rangePositions, storyUnits } from './kept-markup.ts';
import { comparedStoryParts, earlierFurnitureShown } from './stories.ts';
import { relatedPart } from './related-parts.ts';
import { defaultParagraphStyle, propertySet } from './document-defaults.ts';
import {
  attributeOf,
  childNamed,
  elementChildren,
  isElement,
  type ElementNode,
} from './xml-fragments.ts';

/** The compared story parts of `pkg`, the main story first. */
const storyParts = comparedStoryParts;

type Level = 'text' | 'properties';

const NOTE_REFERENCES: Readonly<Record<string, 'footnote' | 'endnote'>> = {
  footnoteReference: 'footnote',
  endnoteReference: 'endnote',
};

/**
 * Note ids, as `footnote:3`, that the main story references, each with the position of its
 * first reference. A notes part may list notes in any order; readers show them by reference.
 */
function referencedNotes(parts: readonly OoxmlPart[]): ReadonlyMap<string, number> {
  const out = new Map<string, number>();
  const main = parts[0];
  const stack: ElementNode[] = main ? [main.root as ElementNode] : [];
  while (stack.length > 0) {
    const node = stack.pop()!;
    const kind = NOTE_REFERENCES[node.localName];
    if (kind) {
      const key = `${kind}:${attributeOf(node, 'id') ?? ''}`;
      if (!out.has(key)) out.set(key, out.size);
      continue;
    }
    // Children are pushed last first, so they are visited in document order.
    const children = elementChildren(node);
    for (let i = children.length - 1; i >= 0; i--) stack.push(children[i]!);
  }
  return out;
}

/**
 * A notes part with only the notes something references, in reference order, after its
 * separators: notes nothing references never show.
 */
function referencedOnly(part: OoxmlPart, referenced: ReadonlyMap<string, number>): OoxmlPart {
  const kind = part.root.localName === 'footnotes' ? 'footnote' : 'endnote';
  const keyOf = (note: ElementNode) => `${kind}:${attributeOf(note, 'id') ?? ''}`;
  const all = elementChildren(part.root);
  const others = all.filter((note) => note.localName !== kind);
  const notes = all
    .filter((note) => note.localName === kind && referenced.has(keyOf(note)))
    .sort((a, b) => referenced.get(keyOf(a))! - referenced.get(keyOf(b))!);
  const children = [...others, ...notes];
  return { ...part, root: { ...part.root, children } as OoxmlPart['root'] };
}

const isNotesPart = (part: OoxmlPart) =>
  part.root.localName === 'footnotes' || part.root.localName === 'endnotes';

/** Paragraph text (and, at the properties level, paragraph properties) per story, sorted. */
const W_MAIN = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';

/**
 * One field instruction, in a form that a hyperlink element and its field share: the link
 * target is a relationship on one and text on the other, so only the anchor takes part.
 */
function normalInstruction(instr: string): string {
  const text = instr.replace(/\s+/g, ' ').trim();
  if (!/^HYPERLINK\b/i.test(text)) return text;
  const anchor = /\\l\s+"([^"]*)"/.exec(text);
  return anchor ? `HYPERLINK \\l ${anchor[1]}` : 'HYPERLINK';
}

/**
 * The part without field codes, and its field instructions in document order. Field codes are
 * not text a reader sees; a hyperlink or simple field and the same field written with field
 * characters compare as equal, and any instruction difference still shows.
 */
const fieldFree = new WeakMap<OoxmlPart, { part: OoxmlPart; fields: string }>();

function withoutFieldCodes(part: OoxmlPart): { part: OoxmlPart; fields: string } {
  let known = fieldFree.get(part);
  if (!known) fieldFree.set(part, (known = fieldCodesRemoved(part)));
  return known;
}

/** Text under `node`, from its `w:t` elements. */
function textOf(node: ElementNode): string {
  let out = '';
  for (const child of node.children) {
    if (!isElement(child)) continue;
    if (child.localName === 't')
      out += child.children.map((item) => (isElement(item) ? '' : item.value)).join('');
    else out += textOf(child);
  }
  return out;
}

/** A content control that shows its placeholder and holds nothing but white space. */
function emptyPlaceholder(control: ElementNode): boolean {
  const properties = elementChildren(control).find((child) => child.localName === 'sdtPr');
  if (!properties || !elementChildren(properties).some((c) => c.localName === 'showingPlcHdr'))
    return false;
  const content = elementChildren(control).find((child) => child.localName === 'sdtContent');
  return !content || textOf(content).trim() === '';
}

function fieldCodesRemoved(part: OoxmlPart): { part: OoxmlPart; fields: string } {
  const fields: string[] = [];
  const open: { instr: string; index: number }[] = [];
  let untyped = false;
  const walk = (node: ElementNode, paragraph: ElementNode | null, control = false): ElementNode => {
    const name = node.localName;
    const inParagraph = name === 'p' ? node : paragraph;
    // A content control's content is digested from its typed tree: change it by a re-read.
    const inControl = control || name === 'sdt';
    if (name === 'hyperlink') {
      const anchor = attributeOf(node, 'anchor', W_MAIN);
      fields.push(anchor === undefined ? 'HYPERLINK' : `HYPERLINK \\l ${anchor}`);
    } else if (name === 'fldChar') {
      const type = attributeOf(node, 'fldCharType', W_MAIN);
      if (type === 'begin') {
        open.push({ instr: '', index: fields.length });
        fields.push('');
      } else if (type === 'end') {
        const field = open.pop();
        if (field) fields[field.index] = normalInstruction(field.instr);
      }
    }
    let changed = false;
    const children: OoxmlNode[] = [];
    for (const child of node.children) {
      if (!isElement(child)) {
        children.push(child);
        continue;
      }
      if (child.localName === 'sdt' && emptyPlaceholder(child)) {
        // A control emptied by a decision shows placeholder spaces, as an emptied control
        // does in any editor; it carries no text of either document.
        changed = true;
        untyped = true;
        continue;
      }
      if (child.localName === 'instrText' || child.localName === 'delInstrText') {
        const top = open[open.length - 1];
        if (top)
          top.instr += child.children.map((item) => (isElement(item) ? '' : item.value)).join('');
        changed = true;
        continue;
      }
      if (child.localName === 'fldSimple') {
        // A simple field shows its result like a field with field characters does.
        fields.push(normalInstruction(attributeOf(child, 'instr', W_MAIN) ?? ''));
        const inner = elementChildren(child)
          .filter((item) => item.localName !== 'fldData')
          .map((item) => walk(item, inParagraph, inControl));
        // Content under a simple field is read untyped; type it, so its runs show their text.
        const typed = inParagraph && !inControl ? typedContent(part, inParagraph, inner) : null;
        if (typed) pushAll(children, typed);
        else {
          pushAll(children, inner);
          untyped = true;
        }
        changed = true;
        continue;
      }
      const next = walk(child, inParagraph, inControl);
      if (next !== child) changed = true;
      children.push(next);
    }
    return changed ? ({ ...node, children } as ElementNode) : node;
  };
  if (!isElement(part.root)) return { part, fields: '' };
  const root = walk(part.root, null);
  if (root === part.root) return { part, fields: oneEntryPerLink(fields) };
  const changed = { ...part, root } as OoxmlPart;
  if (!untyped) return { part: changed, fields: oneEntryPerLink(fields) };
  // Re-read, so the typed tree the digest reads holds the changed content.
  const reread = readOoxmlPart(serializeOoxmlPart(changed), {
    name: part.name,
    contentType: part.contentType,
  });
  return { part: reread.ok ? reread.part : changed, fields: oneEntryPerLink(fields) };
}

/**
 * Inline content as the reader types it inside a paragraph: `content` is serialized in a copy
 * of `paragraph` (which keeps its namespace scope) within the part's root, and read back.
 */
function typedContent(
  part: OoxmlPart,
  paragraph: ElementNode,
  content: readonly ElementNode[]
): readonly OoxmlNode[] | null {
  if (!isElement(part.root)) return null;
  const p = { ...paragraph, children: content } as ElementNode;
  const body = elementChildren(part.root).find((child) => child.localName === 'body');
  const holder = body ? [{ ...body, children: [p] } as ElementNode] : [p];
  const fragment = readOoxmlPart(
    serializeOoxmlPart({ ...part, root: { ...part.root, children: holder } } as OoxmlPart),
    { name: part.name, contentType: part.contentType }
  );
  if (!fragment.ok || !isElement(fragment.part.root)) return null;
  const top = elementChildren(fragment.part.root)[0];
  const read = top?.localName === 'body' ? elementChildren(top)[0] : top;
  return read?.localName === 'p' ? read.children.filter((child) => isElement(child)) : null;
}

/**
 * A link split in pieces around a revision (or around a field inside it) is still one link:
 * a piece repeats the previous link entry when no other link comes between them.
 */
function oneEntryPerLink(fields: readonly string[]): string {
  let lastLink = '';
  const out: string[] = [];
  for (const field of fields) {
    if (field.startsWith('HYPERLINK')) {
      if (field === lastLink) continue;
      lastLink = field;
    }
    out.push(field);
  }
  return out.join('|');
}

function fingerprint(list: readonly OoxmlPart[], level: Level): string {
  const stories: string[] = [];
  const referenced = referencedNotes(list);
  for (const story of list) {
    const { part, fields } = withoutFieldCodes(
      isNotesPart(story) ? referencedOnly(story, referenced) : story
    );
    const digest = digestPart(part);
    if (!digest) continue;
    // Empty paragraphs carry no text. A note whose reference was rejected (or accepted away)
    // stays as an empty note, and a deleted block content control keeps an empty paragraph
    // when no paragraph follows it to join.
    const notes = isNotesPart(part);
    const paragraphs = digest.paragraphs
      .filter((paragraph) => (level === 'properties' && !notes) || paragraph.text.trim() !== '')
      .map((paragraph) => paragraphFingerprint(paragraph, level));
    // Empty stories carry no content (a deleted header, a notes part with only separators).
    if (digest.paragraphs.every((paragraph) => paragraph.text.trim() === '')) continue;
    stories.push(`${paragraphs.join('\n')}${fields ? `\n\u0002${fields}` : ''}`);
  }
  return stories.sort().join('\n\n');
}

function paragraphFingerprint(paragraph: ParagraphDigest, level: Level): string {
  if (level === 'text') {
    // An emptied content control shows placeholder spaces; whitespace runs are not compared.
    return paragraph.text.replace(/\s+/g, ' ').trim();
  }
  // An empty paragraph-mark `w:rPr` (left when a mark revision resolves) carries nothing.
  const properties = paragraph.paragraphProperties.filter((property) => property !== 'rPr');
  return `${paragraph.text}\u0001${properties.join('|')}`;
}

/** Every revision element a decision resolves; `numberingChange` is dropped by every decision. */
export const REVISION_NAMES: ReadonlySet<string> = new Set([
  'ins',
  'del',
  'moveFrom',
  'moveTo',
  'rPrChange',
  'pPrChange',
  'sectPrChange',
  'tblPrChange',
  'tblPrExChange',
  'trPrChange',
  'tcPrChange',
  'tblGridChange',
  'numberingChange',
  'cellIns',
  'cellDel',
  'cellMerge',
]);

const W_NS = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';

/** Whether `node` holds a revision element. Drawing path commands such as `a:moveTo` are not. */
export function hasRevision(node: OoxmlPart['root'] | ElementNode): boolean {
  if (!isElement(node)) return false;
  if (node.namespaceUri === W_NS && REVISION_NAMES.has(node.localName)) return true;
  return node.children.some((child) => isElement(child) && hasRevision(child));
}

/** Reasons a review decision refuses that come from the content, not from the compare. */
const GUARDS = new Set(['locked', 'bound']);
/** A decision refused for another reason, or one that left a revision behind. */
const UNDECIDED = 'undecided';
/** A rejected default paragraph style with other properties than the original's. */
const DEFAULT_STYLE = 'default-style';

/** The default paragraph style of a package's styles part. */
function defaultStyleOf(pkg: OoxmlPackage): ElementNode | undefined {
  const styles = relatedPart(pkg, 'styles');
  return styles ? defaultParagraphStyle(styles.root as ElementNode) : undefined;
}

function resolved(
  pkg: OoxmlPackage,
  op: 'acceptAllRevisions' | 'rejectAllRevisions',
  guards: Set<string>
): OoxmlPart[] {
  const out: OoxmlPart[] = [];
  for (const part of storyParts(pkg)) {
    if (!hasRevision(part.root)) {
      out.push(part);
      continue;
    }
    out.push(decide(part, op, guards));
  }
  return out;
}

/**
 * `part` with every revision decided by `op`, re-read so renamed elements (a restored
 * `w:instrText`) take their typed kinds. Every revision the compare wrote must resolve: a
 * refused decision, or one that leaves a revision behind, means a reviewer cannot reach that
 * document. The guard names a refusal the content causes; any other one is `undecided`.
 */
function decide(
  part: OoxmlPart,
  op: 'acceptAllRevisions' | 'rejectAllRevisions',
  guards: Set<string>
): OoxmlPart {
  const result = applyTreeOp(part, { op });
  if (!result.ok) guards.add(GUARDS.has(result.reason) ? result.reason : UNDECIDED);
  else if (hasRevision(result.part.root)) guards.add(UNDECIDED);
  const next = result.ok ? result.part : part;
  const reread = readOoxmlPart(serializeOoxmlPart(next), {
    name: next.name,
    contentType: next.contentType,
  });
  return reread.ok ? reread.part : next;
}

/**
 * What every section shows in its header and footer slots, as `kind:type=text` per section.
 * With `op`, the main story and every header and footer part are resolved first.
 */
const furnitureEncoder = new TextEncoder();

function sectionFurniture(
  pkg: OoxmlPackage,
  op?: 'acceptAllRevisions' | 'rejectAllRevisions',
  /** The main story already resolved with `op`. */
  main?: OoxmlPart,
  guards: Set<string> = new Set()
): string {
  let view = pkg;
  if (op) {
    const parts = new Map(pkg.parts);
    if (main?.name !== pkg.mainDocumentPart) main = undefined;
    if (main) parts.set(pkg.mainDocumentPart, main);
    const names = new Set<string>();
    for (const section of resolveHeaderFooterResolutionBySection(pkg))
      for (const slots of [section.headers, section.footers])
        for (const slot of slots.values()) names.add(slot.part.name);
    if (!main) names.add(pkg.mainDocumentPart);
    for (const name of names) {
      const part = parts.get(name);
      if (!part || !hasRevision(part.root)) continue;
      // Parts only earlier sections show are decided here, so their refusals count too.
      parts.set(name, decide(part, op, guards));
    }
    view = { ...pkg, parts };
  }
  // Sections share parts: each part's text is read and hashed once, and a section names it by
  // the hash, so a long header in many sections is not copied into every section's entry.
  const texts = new Map<OoxmlPart, string>();
  const textOf = (part: OoxmlPart) => {
    let text = texts.get(part);
    if (text === undefined) {
      const full = fingerprint([part], 'text');
      text = full === '' ? '' : sha256Bytes(furnitureEncoder.encode(full));
      texts.set(part, text);
    }
    return text;
  };
  return resolveHeaderFooterResolutionBySection(view)
    .map((section) => {
      const entries: string[] = [];
      for (const [kind, slots] of [
        ['header', section.headers],
        ['footer', section.footers],
      ] as const)
        for (const [type, slot] of slots) {
          // An empty header or footer shows the same as none.
          const text = textOf(slot.part);
          if (text !== '') entries.push(`${kind}:${type}=${text}`);
        }
      return entries.sort().join('|');
    })
    .join('\n');
}

export interface SelfCheckResult {
  /** Accepting every revision gives the revised document's text. */
  readonly accept: boolean;
  /** Rejecting every revision gives the original's text. */
  readonly reject: boolean;
  /** Paragraph properties also agree in both directions. */
  readonly properties: boolean;
  /** False when the text agrees but a section shows other headers or footers. */
  readonly furniture?: boolean;
  /**
   * Why some revisions cannot be accepted or rejected, comma-separated: `locked` or `bound` for
   * a lock or a data binding on a content control, `undecided` for any other refusal or a
   * revision left behind. Any guard fails the check, whatever the text shows.
   */
  readonly guard?: string;
  readonly detail?: string;
}

function firstDifference(a: string, b: string): string {
  let i = 0;
  while (i < a.length && a[i] === b[i]) i++;
  return `${JSON.stringify(a.slice(Math.max(0, i - 40), i + 80))} vs ${JSON.stringify(b.slice(Math.max(0, i - 40), i + 80))}`;
}

export function selfCheck(
  output: OoxmlPackage,
  original: OoxmlPackage,
  revised: OoxmlPackage,
  /**
   * For sections that do not pair: the revised part each output header or footer part shows
   * after accept. The check then also compares all of each earlier section's parts.
   */
  furnitureSources?: ReadonlyMap<string, string | null>
): SelfCheckResult {
  const guards = new Set<string>();
  const accepted = resolved(output, 'acceptAllRevisions', guards);
  const rejected = resolved(output, 'rejectAllRevisions', guards);
  // The default paragraph style can hold the revised defaults with a record of the original
  // style's properties, `w:pPrChange` (§17.13.5.29) and `w:rPrChange` (§17.13.5.31). It must
  // resolve both ways, and reject must give the original style's properties back.
  const styles = relatedPart(output, 'styles');
  const before = defaultStyleOf(original);
  const recorded = styles && defaultStyleOf(output);
  if (styles && recorded && hasRevision(recorded) && !(before && hasRevision(before))) {
    decide(styles, 'acceptAllRevisions', guards);
    const undone = defaultParagraphStyle(
      decide(styles, 'rejectAllRevisions', guards).root as ElementNode
    );
    const sets = (style: ElementNode | undefined) =>
      (['pPr', 'rPr'] as const)
        .map((half) => propertySet(style && childNamed(style, half), half).key)
        .join('|');
    if (sets(undone) !== sets(before)) guards.add(DEFAULT_STYLE);
  }
  const check = (level: Level) => {
    const a = fingerprint(accepted, level);
    const r = fingerprint(rejected, level);
    const expectedA = fingerprint(storyParts(revised), level);
    const expectedR = fingerprint(storyParts(original), level);
    return {
      accept: a === expectedA,
      reject: r === expectedR,
      detail:
        a !== expectedA
          ? `accept: ${firstDifference(a, expectedA)}`
          : r !== expectedR
            ? `reject: ${firstDifference(r, expectedR)}`
            : undefined,
    };
  };
  const furniture = (): ReturnType<typeof check> => {
    const main = accepted[0];
    const accept =
      sectionFurniture(output, 'acceptAllRevisions', main, guards) === sectionFurniture(revised) &&
      (!furnitureSources ||
        !main ||
        main.name !== output.mainDocumentPart ||
        earlierFurnitureShown(
          { ...output, parts: new Map(output.parts).set(main.name, main) },
          revised,
          furnitureSources
        ));
    const reject =
      sectionFurniture(output, 'rejectAllRevisions', rejected[0], guards) ===
      sectionFurniture(original);
    const which = !accept ? 'accept' : !reject ? 'reject' : undefined;
    return {
      accept,
      reject,
      detail: which && `${which}: a section shows other headers or footers`,
    };
  };
  const stories = check('text');
  const sections = stories.accept && stories.reject ? furniture() : undefined;
  const text = sections ?? stories;
  const properties = text.accept && text.reject ? check('properties') : text;
  const detail = text.detail ?? properties.detail;
  return {
    accept: text.accept,
    reject: text.reject,
    properties: properties.accept && properties.reject,
    ...(sections ? { furniture: sections.accept && sections.reject } : {}),
    ...(guards.size > 0 ? { guard: [...guards].sort().join(',') } : {}),
    ...(detail === undefined ? {} : { detail }),
  };
}

/** Move range markers, which take revision ids. */
const MOVE_RANGES = new Set([
  'moveFromRangeStart',
  'moveFromRangeEnd',
  'moveToRangeStart',
  'moveToRangeEnd',
]);

/** Node ids of the revision sites in `node` whose `w:id` is one of `ids`. */
function sitesWithIds(node: ElementNode, ids: ReadonlySet<string>, out: string[]): string[] {
  if (
    node.namespaceUri === W_NS &&
    (REVISION_NAMES.has(node.localName) || MOVE_RANGES.has(node.localName)) &&
    ids.has(attributeOf(node, 'id', W_NS) ?? '')
  )
    out.push(node.id);
  for (const child of elementChildren(node)) sitesWithIds(child, ids, out);
  return out;
}

/**
 * Every revision of the compared stories, as `name|author|date|id`, sorted and without
 * repeats: one revision split over several elements counts once.
 */
function revisionIdentities(parts: readonly OoxmlPart[]): string {
  const out = new Set<string>();
  const visit = (node: ElementNode) => {
    if (node.namespaceUri === W_NS && REVISION_NAMES.has(node.localName))
      out.add(
        ['', 'author', 'date', 'id']
          .map((name) => (name ? (attributeOf(node, name, W_NS) ?? '') : node.localName))
          .join('|')
      );
    for (const child of elementChildren(node)) visit(child);
  };
  for (const part of parts) visit(part.root as ElementNode);
  return [...out].sort().join('\n');
}

/** Story roots whose revisions a compare that keeps the original's revisions writes. */
const KEPT_STORY_ROOTS = new Set(['document', 'hdr', 'ftr', 'footnotes', 'endnotes', 'comments']);

/** Every story part of `pkg`: the body, all headers and footers, notes, and comments. */
function keptStoryParts(pkg: OoxmlPackage): OoxmlPart[] {
  return [...pkg.parts.values()]
    .filter((part) => {
      const root = part.root;
      return isElement(root) && root.namespaceUri === W_NS && KEPT_STORY_ROOTS.has(root.localName);
    })
    .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
}

/** The text of each paragraph of `part`, one per line, for parts the digest does not read. */
function plainText(part: OoxmlPart): string {
  const out: string[] = [];
  const visit = (node: ElementNode) => {
    if (node.namespaceUri === W_NS && node.localName === 'p') out.push(textOf(node));
    else for (const child of elementChildren(node)) visit(child);
  };
  visit(part.root as ElementNode);
  return out.join('\n');
}

/**
 * Proves a compare that keeps the original's tracked changes. `compared` is the compare of the
 * accepted original with the revised document, and `ours` holds the ids its revisions take in
 * `output`. These views must hold, each with every decision resolved:
 *
 * - accepting every revision gives the revised document, as accepting `compared` does;
 * - in the compared stories, rejecting every revision gives the original with its own
 *   revisions rejected;
 * - rejecting only the compare's revisions keeps every revision of the original, with its
 *   author, date, and id, and accepting those then gives what rejecting `compared` gives.
 *
 * The compared stories also keep their properties: a view that resolves `compared` the same
 * way must show the same paragraph and run properties.
 */
export function keptRevisionsCheck(
  output: OoxmlPackage,
  original: OoxmlPackage,
  revised: OoxmlPackage,
  compared: OoxmlPackage,
  ours: ReadonlySet<string>
): { readonly ok: boolean; readonly detail?: string } {
  const guards = new Set<string>();
  // Decisions on the reference documents: their guards say nothing about the output.
  const reference = new Set<string>();
  const fail = (view: string, a: string, b: string) => ({
    ok: false,
    detail: `${view}: ${firstDifference(a, b)}`,
  });
  const accepted = resolved(output, 'acceptAllRevisions', guards);
  const acceptedText = fingerprint(accepted, 'text');
  const expectedAccepted = fingerprint(storyParts(revised), 'text');
  if (acceptedText !== expectedAccepted) return fail('accept', acceptedText, expectedAccepted);
  const rejected = resolved(output, 'rejectAllRevisions', guards);
  const rejectedText = fingerprint(rejected, 'text');
  const originalRejected = resolved(original, 'rejectAllRevisions', reference);
  const expectedRejected = fingerprint(originalRejected, 'text');
  if (rejectedText !== expectedRejected) return fail('reject', rejectedText, expectedRejected);
  // Every story part with only the compare's revisions rejected.
  const theirs = new Map<string, OoxmlPart>();
  for (const part of keptStoryParts(output)) {
    const sites = hasRevision(part.root) ? sitesWithIds(part.root as ElementNode, ours, []) : [];
    if (sites.length === 0) {
      theirs.set(part.name, part);
      continue;
    }
    const result = applyTreeOp(part, { op: 'rejectAllRevisions', siteNodeIds: sites });
    if (!result.ok) {
      guards.add(GUARDS.has(result.reason) ? result.reason : UNDECIDED);
      continue;
    }
    const reread = readOoxmlPart(serializeOoxmlPart(result.part), {
      name: part.name,
      contentType: part.contentType,
    });
    theirs.set(part.name, reread.ok ? reread.part : result.part);
  }
  if (guards.size > 0) return { ok: false, detail: `undecided: ${[...guards].sort().join(',')}` };
  const kept = revisionIdentities([...theirs.values()]);
  const expectedKept = revisionIdentities(keptStoryParts(original));
  if (kept !== expectedKept) return fail('revisions', kept, expectedKept);
  const accept = (part: OoxmlPart, into: Set<string>) =>
    hasRevision(part.root) ? decide(part, 'acceptAllRevisions', into) : part;
  const stories = storyParts(output).map((part) => theirs.get(part.name) ?? part);
  const theirsAccepted = stories.map((part) => accept(part, guards));
  const comparedRejected = resolved(compared, 'rejectAllRevisions', reference);
  const theirsText = fingerprint(theirsAccepted, 'text');
  const expectedTheirs = fingerprint(resolved(original, 'acceptAllRevisions', reference), 'text');
  if (theirsText !== expectedTheirs) return fail('original', theirsText, expectedTheirs);
  // Headers and footers of earlier sections and comments: each part against the same views.
  const named = new Set(storyParts(output).map((part) => part.name));
  for (const part of keptStoryParts(output)) {
    if (named.has(part.name)) continue;
    // A compare can merge these parts, such as the comments of both documents, so each view
    // is checked against `compared` resolved the same way. Rejecting everything must resolve.
    const before = compared.parts.get(part.name);
    if (!before) return { ok: false, detail: `part: ${part.name}` };
    if (hasRevision(part.root)) decide(part, 'rejectAllRevisions', guards);
    const views: [string, OoxmlPart, OoxmlPart][] = [
      ['accept', accept(part, guards), accept(before, reference)],
      [
        'original',
        accept(theirs.get(part.name)!, guards),
        decide(before, 'rejectAllRevisions', reference),
      ],
    ];
    for (const [view, actual, expected] of views) {
      const a = plainText(actual);
      const b = plainText(expected);
      if (a !== b) return fail(`${view} ${part.name}`, a, b);
    }
  }
  // Each story of the original, by unit (the body, a header, a note, or a comment): when
  // rejecting `compared` gives it accepted, with the same properties, rejecting only the
  // compare's revisions gives its exact markup, and rejecting all gives it rejected.
  const units = (parts: readonly OoxmlPart[]) =>
    new Map(parts.flatMap((part) => [...storyUnits(part)]));
  const decided = (pkg: OoxmlPackage, op: 'acceptAllRevisions' | 'rejectAllRevisions') =>
    units(
      keptStoryParts(pkg).map((part) =>
        hasRevision(part.root) ? decide(part, op, pkg === output ? guards : reference) : part
      )
    );
  const theirsUnits = units([...theirs.values()]);
  const comparedRejectedUnits = decided(compared, 'rejectAllRevisions');
  const acceptedUnits = decided(original, 'acceptAllRevisions');
  const rejectedUnits = decided(original, 'rejectAllRevisions');
  const outputRejectedUnits = decided(output, 'rejectAllRevisions');
  for (const [key, source] of units(keptStoryParts(original))) {
    if (hasRevision(source)) {
      const expected = rangePositions(source);
      if (expected.size) {
        const restored = theirsUnits.get(key);
        if (!restored) return { ok: false, detail: `story: ${key}` };
        const actual = rangePositions(restored);
        for (const [marker, offset] of expected)
          if (actual.get(marker) !== offset)
            return { ok: false, detail: `range: ${key} ${marker}` };
      }
    }
    const before = comparedRejectedUnits.get(key);
    const accepted = acceptedUnits.get(key);
    if (
      !before ||
      !accepted ||
      markupFingerprint(before, false) !== markupFingerprint(accepted, false)
    )
      continue;
    const mine = theirsUnits.get(key);
    const all = outputRejectedUnits.get(key);
    if (!mine || !all) return { ok: false, detail: `story: ${key}` };
    const views: [string, string, string][] = [
      ['markup', markupFingerprint(mine), markupFingerprint(source)],
      ['reject', markupFingerprint(all, false), markupFingerprint(rejectedUnits.get(key)!, false)],
    ];
    for (const [view, a, b] of views) if (a !== b) return fail(`${view} ${key}`, a, b);
  }
  // Properties: each view against `compared` resolved the same way.
  const properties = (list: readonly OoxmlPart[]) => fingerprint(list, 'properties');
  const comparedAccepted = resolved(compared, 'acceptAllRevisions', reference);
  const pairs: [string, string, string][] = [
    ['accept properties', properties(accepted), properties(comparedAccepted)],
    ['original properties', properties(theirsAccepted), properties(comparedRejected)],
  ];
  // When rejecting `compared` gives the accepted original's properties, rejecting everything
  // must give the original's rejected properties.
  const acceptedOriginal = resolved(original, 'acceptAllRevisions', reference);
  if (properties(comparedRejected) === properties(acceptedOriginal))
    pairs.push(['reject properties', properties(rejected), properties(originalRejected)]);
  for (const [view, a, b] of pairs) if (a !== b) return fail(view, a, b);
  return guards.size > 0
    ? { ok: false, detail: `undecided: ${[...guards].sort().join(',')}` }
    : { ok: true };
}
