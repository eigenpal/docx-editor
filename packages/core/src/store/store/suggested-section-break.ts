// A suggested section break that also changes how the next section starts.
//
// The break is a paragraph mark recorded as inserted (`w:rPr/w:ins`, ECMA-376 Part 1 §17.13.5.20)
// that carries a `w:sectPr` (§17.6.18). The kind of break is the `w:type` of the section AFTER it
// (§17.6.22, `ST_SectionMark` §17.18.77), so suggesting a break can change a second element. That
// change is recorded there as `w:sectPrChange` (`CT_SectPrChange`, §17.13.5.32), under the id,
// author, and date of the inserted mark. The shared address makes the two one review decision,
// in the live document and in a saved file: neither half can be decided without the other.
//
// `CT_SectPr` holds one `w:sectPrChange`. A second break suggested in the same section takes over
// the start of the following section, and the first break's record moves with the section start
// it describes, to the `w:sectPr` the second break mints. When a break goes away, the following
// section starts where the removed one did, so its `w:type` and that record move back.

import {
  WML_NAMESPACE_URI,
  type OoxmlElement,
  type OoxmlNode,
  type OoxmlParagraphNode,
  type OoxmlPart,
} from '../package/ooxml-tree.ts';
import { collectSectionPropertyNodes } from '../package/hf-references.ts';
import { replaceChildren, type EditOptions } from '../package/ooxml-edit.ts';
import { addressOf, sameRevision } from './revision-address.ts';
import { cloneWithNewIds, namedChild, paragraphPropertiesNodeOf } from './tree-op-nodes.ts';
import { recordedProperties } from './tree-op-tracked-properties.ts';
import { sectionBreakTypeOf } from './tree-op-section-address.ts';
import {
  sectionElement,
  sectionInsertIndex,
  withExplicitSectionType,
  wmlAttribute,
} from './tree-op-section-children.ts';

/** A pending inserted section break, and its record on the section that starts after it. */
export interface SuggestedBreakStart {
  /** The `w:ins` of the paragraph mark that is the break. */
  readonly mark: OoxmlElement;
  /** The `w:sectPr` the mark carries. */
  readonly ended: OoxmlElement;
  /** The `w:sectPr` of the section that starts at the break. */
  readonly next: OoxmlElement;
  /** The `w:sectPrChange` in {@link next}. */
  readonly record: OoxmlElement;
}

const isNamed = (node: OoxmlNode, localName: string): boolean =>
  node.kind !== 'textValue' &&
  node.namespaceUri === WML_NAMESPACE_URI &&
  node.localName === localName;

const isReference = (node: OoxmlNode): boolean =>
  isNamed(node, 'headerReference') || isNamed(node, 'footerReference');

const isStart = (node: OoxmlNode): boolean =>
  isNamed(node, 'type') || isNamed(node, 'sectPrChange');

const elementNamed = (
  node: OoxmlNode | null | undefined,
  localName: string
): OoxmlElement | undefined => {
  if (!node || node.kind === 'textValue') return undefined;
  for (const child of node.children)
    if (child.kind !== 'textValue' && isNamed(child, localName)) return child;
  return undefined;
};

const recordOf = (section: OoxmlNode | null | undefined): OoxmlElement | undefined =>
  elementNamed(section, 'sectPrChange');

/** The `w:ins` on a paragraph's own mark. */
function insertedMarkOf(paragraph: OoxmlNode): OoxmlElement | undefined {
  if (paragraph.kind !== 'paragraph') return undefined;
  return elementNamed(namedChild(paragraphPropertiesNodeOf(paragraph), 'rPr'), 'ins');
}

/** A part's `w:sectPr` nodes in section order, from `collectSectionPropertyNodes`. */
export type SectionNodes = readonly (OoxmlElement | null)[];

const NONE: readonly SuggestedBreakStart[] = Object.freeze([]);
const startsByRoot = new WeakMap<OoxmlNode, readonly SuggestedBreakStart[]>();

/**
 * Every suggested break in the body that recorded a change to the section after it, in order.
 * A document with no `w:sectPrChange` needs only its section list, which reads the whole body.
 * A caller that already has the list passes it as `sections`. It must be the result of
 * `collectSectionPropertyNodes` for this same `root`, because the answer is kept for `root`.
 */
export function suggestedBreakStarts(
  root: OoxmlNode,
  sections?: SectionNodes
): readonly SuggestedBreakStart[] {
  const known = startsByRoot.get(root);
  if (known) return known;
  const found = readSuggestedBreakStarts(root, sections ?? collectSectionPropertyNodes(root));
  startsByRoot.set(root, found);
  return found;
}

function readSuggestedBreakStarts(
  root: OoxmlNode,
  sections: SectionNodes
): readonly SuggestedBreakStart[] {
  const candidates = new Map<string, { ended: OoxmlElement; next: OoxmlElement }>();
  for (let index = 1; index < sections.length; index += 1) {
    const ended = sections[index - 1];
    const next = sections[index];
    if (ended && next && recordOf(next)) candidates.set(ended.id, { ended, next });
  }
  if (candidates.size === 0) return NONE;
  const found: SuggestedBreakStart[] = [];
  const visit = (node: OoxmlNode): void => {
    if (node.kind === 'textValue' || node.kind === 'table') return;
    if (node.kind !== 'paragraph') {
      for (const child of node.children) visit(child);
      return;
    }
    const section = namedChild(paragraphPropertiesNodeOf(node), 'sectPr');
    const pair = section && candidates.get(section.id);
    const mark = pair && insertedMarkOf(node);
    const record = pair && recordOf(pair.next);
    const own = mark && addressOf(mark);
    const recorded = record && addressOf(record);
    if (own && recorded && sameRevision(own, recorded)) found.push({ mark, record, ...pair });
  };
  visit(root);
  return found;
}

/** Whether a section holds a pending property change that no suggested break before it made. */
export function holdsOtherSectionChange(part: OoxmlPart, section: OoxmlNode | null): boolean {
  const record = recordOf(section);
  return (
    record !== undefined &&
    !suggestedBreakStarts(part.root).some((start) => start.record.id === record.id)
  );
}

/**
 * Whether a break of `breakType` inserted in `section` changes that section: it starts another
 * way after the break, or it gives up the record of an earlier suggested break.
 */
export function breakChangesSection(
  part: OoxmlPart,
  section: OoxmlNode | null,
  breakType: string | undefined
): boolean {
  return (
    (breakType !== undefined && sectionBreakTypeOf(section) !== breakType) ||
    (recordOf(section) !== undefined && !holdsOtherSectionChange(part, section))
  );
}

/** {@link holdsOtherSectionChange} for any section of the part. */
export function anyOtherSectionChange(part: OoxmlPart): boolean {
  const sections = collectSectionPropertyNodes(part.root);
  const linked = new Set(suggestedBreakStarts(part.root, sections).map(({ record }) => record.id));
  return sections.some((section) => {
    const record = recordOf(section);
    return record !== undefined && !linked.has(record.id);
  });
}

/**
 * `children`, the section's new content, with the record of a break inserted at `paragraph`.
 *
 * The record holds the complete earlier set (§17.13.5.32), and names `w:type` even when the
 * section did not: a reject keeps a setting the record leaves out. The section names its new
 * `w:type` too, because a reader can take a missing one as unchanged. `prior` is null for a
 * section the document never wrote. Returns null when `author` did not suggest the paragraph's mark, or
 * when the section holds a change of its own: `CT_SectPr` has room for one record.
 */
export function withSuggestedStart(
  part: OoxmlPart,
  paragraph: OoxmlParagraphNode,
  prior: OoxmlNode | null,
  children: readonly OoxmlNode[],
  author: string,
  nextId: () => string
): OoxmlNode[] | null {
  const mark = insertedMarkOf(paragraph);
  if (!mark || addressOf(mark)?.author !== author) return null;
  if (holdsOtherSectionChange(part, prior)) return null;
  const settings = (prior && prior.kind !== 'textValue' ? prior.children : children).filter(
    (child) => !isReference(child)
  );
  // An earlier suggested break's record already holds how the section started before either.
  const standing = recordOf(prior);
  const type =
    ((standing && recordedProperties(standing)) ?? (prior ? settings : [])).find((child) =>
      isNamed(child, 'type')
    ) ?? sectionElement(nextId(), 'type', [wmlAttribute('val', 'nextPage')], []);
  const recorded = settings
    .filter((child) => !isStart(child))
    .map((child) => cloneWithNewIds(child, nextId));
  recorded.splice(sectionInsertIndex(recorded, 'type'), 0, cloneWithNewIds(type, nextId));
  const change = sectionElement(nextId(), 'sectPrChange', mark.attributes, [
    sectionElement(nextId(), 'sectPr', [], recorded),
  ]);
  return [...withExplicitSectionType(withoutSectionChange(children), nextId), change];
}

/** A section's children without its `w:sectPrChange`. */
export function withoutSectionChange(children: readonly OoxmlNode[]): OoxmlNode[] {
  return children.filter((child) => !isNamed(child, 'sectPrChange'));
}

/**
 * `after` with the start of each section put back when the suggested break before it is gone:
 * rejected, taken back by its author, or deleted. Only `w:type` and its record go back, so page
 * settings changed since the suggestion stay. `sections` are the section nodes of `before`.
 * Null when a write failed.
 */
export function restoreSuggestedStarts(
  before: OoxmlPart,
  sections: SectionNodes,
  after: OoxmlPart,
  options?: EditOptions
): OoxmlPart | null {
  const links = suggestedBreakStarts(before.root, sections);
  if (links.length === 0) return after;
  const kept = new Map<string, OoxmlElement>();
  for (const section of collectSectionPropertyNodes(after.root))
    if (section) kept.set(section.id, section);
  if (links.every((link) => kept.has(link.ended.id))) return after;
  const inboundOf = new Map(links.map((link) => [link.next.id, link]));
  let pending: ReadonlySet<string> | undefined;
  /** Section id to how it starts now that the break before it is gone. */
  const starts = new Map<string, readonly OoxmlNode[]>();
  let part = after;
  for (const link of links) {
    if (kept.has(link.ended.id)) continue;
    const inbound = inboundOf.get(link.ended.id);
    // The removed section's own record goes along only while its break is still undecided.
    const start =
      starts.get(link.ended.id) ??
      link.ended.children.filter(
        (child) =>
          isNamed(child, 'type') ||
          (inbound?.record === child &&
            (pending ??= insertedMarkIds(after.root)).has(inbound.mark.id))
      );
    starts.set(link.next.id, start);
    const next = kept.get(link.next.id);
    if (!next) continue;
    const children = [
      ...next.children.filter(isReference),
      ...link.next.children.filter((child) => !isReference(child) && !isStart(child)),
    ];
    for (const child of start)
      if (child.kind !== 'textValue')
        children.splice(sectionInsertIndex(children, child.localName), 0, child);
    const written = replaceChildren(part, next.id, children, options);
    if (!written.ok) return null;
    part = written.part;
  }
  return part;
}

/** The ids of every paragraph mark that is a pending insertion. */
function insertedMarkIds(root: OoxmlNode): ReadonlySet<string> {
  const ids = new Set<string>();
  const visit = (node: OoxmlNode): void => {
    if (node.kind === 'textValue') return;
    const mark = insertedMarkOf(node);
    if (mark) ids.add(mark.id);
    else if (node.kind !== 'paragraph') for (const child of node.children) visit(child);
  };
  visit(root);
  return ids;
}
