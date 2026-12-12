/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
/**
 * Writes the original's tracked changes into a compare result, from a plan that pairs the two
 * documents' tokens (`kept-revisions.ts`).
 *
 * - A run the original inserts goes inside a copy of the original's `w:ins` (17.13.5.18). When
 *   the compare deletes that text, the copy goes around the compare's `w:del` (17.13.5.14):
 *   a deletion of an insertion, which rejecting the deletion turns back into the insertion.
 * - A run the original formats with a record, `w:rPrChange` (17.13.5.31), takes that record.
 * - Content the original deletes comes back as a copy of the original's deletion, before what
 *   the compare inserts at the same place.
 * - A paragraph mark the original inserts or deletes takes the original's mark revision in
 *   `w:pPr/w:rPr` (CT_ParaRPr, 17.3.1.29), and a paragraph property record, `w:pPrChange`
 *   (17.13.5.29), comes back in `w:pPr`. A deleted mark splits the paragraph where it was.
 * - A row the original inserts takes the original's `w:trPr/w:ins` (17.13.5.17); a row it
 *   deletes, `w:trPr/w:del` (17.13.5.12), comes back whole. So does a table whose rows it all
 *   deletes, and deleted paragraphs that no kept paragraph can hold go between blocks.
 */
import {
  CONTENT_REVISIONS,
  W_NS,
  WRAPPER_PROPERTIES,
  type Leaf,
  type ParagraphInfo,
  type Piece,
} from './kept-tokens.ts';
import { attributeOf, childNamed, elementXml, type ElementNode } from './xml-fragments.ts';
import type { OoxmlNode } from '@docx-editor.dev/core/store';

const XML_NAMESPACE_URI = 'http://www.w3.org/XML/1998/namespace';

/** What the original records on one token: the insertions around it and its format record. */
export interface Annotation {
  readonly insertions: readonly ElementNode[];
  readonly format?: ElementNode;
}

export interface MarkAnnotation {
  insertion?: ElementNode;
  format?: ElementNode;
  paragraphFormat?: ElementNode;
}

/** Original content that a plan puts back: a deleted leaf, or a deleted paragraph mark. */
export type Item =
  | { readonly type: 'leaf'; readonly leaf: Leaf }
  | { readonly type: 'mark'; readonly paragraph: ParagraphInfo };

/** A block the original deletes: whole paragraphs, or a table it deletes row by row. */
export type Block = { readonly items: readonly Item[] } | { readonly node: ElementNode };

export interface PartPlan {
  readonly pieces: Map<Piece, Annotation>;
  readonly leaves: Map<Leaf, Annotation>;
  readonly after: Map<Piece | Leaf, Item[]>;
  readonly atStart: Map<ElementNode, Item[]>;
  readonly afterParagraph: Map<ElementNode, Item[]>;
  readonly marks: Map<ElementNode, MarkAnnotation>;
  readonly rowInsertions: Map<ElementNode, ElementNode>;
  readonly rowsBefore: Map<ElementNode, ElementNode[]>;
  readonly rowsAfter: Map<ElementNode, ElementNode[]>;
  /** Deleted blocks that go before or after a block of the result. */
  readonly blocksBefore: Map<ElementNode, Block[]>;
  readonly blocksAfter: Map<ElementNode, Block[]>;
  /** Markers the result already holds: a copied deletion leaves them out. */
  readonly markers: ReadonlySet<string>;
  readonly deletedBoundaries: ReadonlySet<string>;
  /** The result's paragraphs, by node. */
  readonly paragraphs: ReadonlyMap<ElementNode, ParagraphInfo>;
}

export function emptyPlan(
  markers: ReadonlySet<string>,
  paragraphs: ReadonlyMap<ElementNode, ParagraphInfo>,
  deletedBoundaries: ReadonlySet<string>
): PartPlan {
  return {
    pieces: new Map(),
    leaves: new Map(),
    after: new Map(),
    atStart: new Map(),
    afterParagraph: new Map(),
    marks: new Map(),
    rowInsertions: new Map(),
    rowsBefore: new Map(),
    rowsAfter: new Map(),
    blocksBefore: new Map(),
    blocksAfter: new Map(),
    markers,
    deletedBoundaries,
    paragraphs,
  };
}

let copies = 0;

/** A copy of `node` with other children, under a fresh node id. */
function withChildren<T extends ElementNode>(node: T, children: readonly OoxmlNode[]): T {
  return { ...node, id: `${node.id}~kept${++copies}`, children } as T;
}

/** Applies `plan` to the result part's root. */
export function rebuildPart(root: ElementNode, plan: PartPlan): ElementNode {
  return rewrite(root, plan)[0]!;
}

function rewrite(node: ElementNode, plan: PartPlan): ElementNode[] {
  if (node.namespaceUri === W_NS && node.localName === 'p') {
    const info = plan.paragraphs.get(node);
    const paragraphs = info ? rebuildParagraph(info, plan) : [node];
    const after = plan.afterParagraph.get(node);
    return after ? [...paragraphs, ...splitParagraphs([], after, plan, null)] : paragraphs;
  }
  let changed = false;
  const children: OoxmlNode[] = [];
  for (const child of node.children) {
    if (child.kind === 'textValue') {
      children.push(child);
      continue;
    }
    const before = [...(plan.rowsBefore.get(child) ?? []), ...blockNodes(child, 'before', plan)];
    const next = rewrite(child, plan);
    if (next.length !== 1 || next[0] !== child) changed = true;
    const after = [...blockNodes(child, 'after', plan), ...(plan.rowsAfter.get(child) ?? [])];
    children.push(...before, ...next, ...after);
    if (before.length > 0 || after.length > 0) changed = true;
  }
  let out = changed ? withChildren(node, children) : node;
  const insertion = plan.rowInsertions.get(node);
  if (insertion) out = withRowInsertion(out, insertion);
  return [out];
}

function blockNodes(anchor: ElementNode, side: 'before' | 'after', plan: PartPlan): ElementNode[] {
  const blocks = (side === 'before' ? plan.blocksBefore : plan.blocksAfter).get(anchor) ?? [];
  return blocks.flatMap((block) =>
    'node' in block ? [block.node] : splitParagraphs([], block.items, plan, null)
  );
}

/** Row properties keep `w:ins` after every property and before `w:del` (CT_TrPr, 17.4.81). */
function withRowInsertion(row: ElementNode, insertion: ElementNode): ElementNode {
  const trPr = childNamed(row, 'trPr');
  if (!trPr) {
    const shell = withChildren({ ...insertion, localName: 'trPr', attributes: [] } as ElementNode, [
      insertion,
    ]);
    const at = row.children.findIndex(
      (child) => child.kind !== 'textValue' && child.localName !== 'tblPrEx'
    );
    const children = [...row.children];
    children.splice(at < 0 ? children.length : at, 0, shell);
    return withChildren(row, children);
  }
  const at = trPr.children.findIndex(
    (child) =>
      child.kind !== 'textValue' &&
      child.namespaceUri === W_NS &&
      (child.localName === 'del' || child.localName === 'trPrChange')
  );
  const kids = [...trPr.children];
  kids.splice(at < 0 ? kids.length : at, 0, insertion);
  const next = withChildren(trPr, kids);
  return withChildren(
    row,
    row.children.map((child) => (child === trPr ? next : child))
  );
}

/** One inline item of a rebuilt paragraph, with the wrappers it sits in. */
type Flat =
  | { readonly kind: 'node'; readonly chain: readonly ElementNode[]; readonly node: ElementNode }
  | { readonly kind: 'split'; readonly paragraph: ParagraphInfo };

const isRevision = (node: ElementNode) =>
  node.namespaceUri === W_NS && CONTENT_REVISIONS.has(node.localName);

/**
 * The chain of a result leaf with the original's insertions added. They go above the result's
 * own revision wrappers: an insertion holds a deletion of its text, never the other way.
 */
function chainWith(
  chain: readonly ElementNode[],
  insertions: readonly ElementNode[]
): ElementNode[] {
  if (insertions.length === 0) return [...chain];
  const at = chain.findIndex(isRevision);
  const out = [...chain];
  out.splice(at < 0 ? out.length : at, 0, ...insertions);
  return out;
}

function rebuildParagraph(info: ParagraphInfo, plan: PartPlan): ElementNode[] {
  const flat: Flat[] = [];
  const start = plan.atStart.get(info.node);
  if (start) pushItems(flat, start, plan);
  for (const leaf of info.leaves) {
    if (leaf.pieces.length === 0 || leaf.node.localName !== 'r') {
      if (
        plan.deletedBoundaries.size &&
        leaf.node.namespaceUri === W_NS &&
        plan.deletedBoundaries.has(`${leaf.node.localName}:${attributeOf(leaf.node, 'id', W_NS)}`)
      )
        continue;
      const annotation = plan.leaves.get(leaf);
      flat.push({
        kind: 'node',
        chain: chainWith(leaf.chain, annotation?.insertions ?? []),
        node: leaf.node,
      });
      const after = plan.after.get(leaf);
      if (after) pushItems(flat, after, plan);
      continue;
    }
    runSegments(leaf, plan, flat);
  }
  const mark = plan.marks.get(info.node);
  const pPr = mark ? markedProperties(info, mark) : info.pPr;
  const shell = { node: info.node, pPr };
  return splitParagraphs(flat, [], plan, shell);
}

/** Splits a run where the annotation changes or original content goes in. */
function runSegments(leaf: Leaf, plan: PartPlan, flat: Flat[]): void {
  let pieces: Piece[] = [];
  let current: Annotation | undefined;
  const flush = () => {
    if (pieces.length === 0) return;
    flat.push({
      kind: 'node',
      chain: chainWith(leaf.chain, current?.insertions ?? []),
      node: runOf(leaf.node, pieces, current?.format),
    });
    pieces = [];
  };
  for (const piece of leaf.pieces) {
    // A piece without a token, such as a comment reference, takes the annotation before it.
    const annotation = piece.token ? plan.pieces.get(piece) : current;
    if (piece.token && pieces.length > 0 && !sameAnnotation(annotation, current)) flush();
    if (piece.token) current = annotation;
    pieces.push(piece);
    const after = plan.after.get(piece);
    if (after) {
      flush();
      pushItems(flat, after, plan);
    }
  }
  flush();
}

function sameAnnotation(a: Annotation | undefined, b: Annotation | undefined): boolean {
  if (a === b) return true;
  const insA = a?.insertions ?? [];
  const insB = b?.insertions ?? [];
  return (
    a?.format === b?.format &&
    insA.length === insB.length &&
    insA.every((node, index) => node === insB[index])
  );
}

/** A copy of `run` with only `pieces`, and the original's format record when one is given. */
function runOf(
  run: ElementNode,
  pieces: readonly Piece[],
  format: ElementNode | undefined
): ElementNode {
  const children: OoxmlNode[] = [];
  const rPr = childNamed(run, 'rPr');
  if (format) children.push(withFormat(rPr, format));
  else if (rPr) children.push(rPr);
  let index = 0;
  while (index < pieces.length) {
    const piece = pieces[index]!;
    if (piece.offset < 0) {
      children.push(piece.child);
      index++;
      continue;
    }
    let end = index;
    while (end + 1 < pieces.length && pieces[end + 1]!.child === piece.child) end++;
    children.push(textSlice(piece.child, pieces[index]!.offset, pieces[end]!.offset + 1));
    index = end + 1;
  }
  return withChildren(run, children);
}

/** Run properties with a format record as their last child (CT_RPr, 17.3.2.28). */
function withFormat(rPr: ElementNode | undefined, format: ElementNode): ElementNode {
  if (!rPr)
    return withChildren({ ...format, localName: 'rPr', attributes: [] } as ElementNode, [format]);
  return withChildren(rPr, [...rPr.children, format]);
}

function textSlice(text: ElementNode, from: number, to: number): ElementNode {
  const value = text.children
    .map((child) => (child.kind === 'textValue' ? child.value : ''))
    .join('');
  if (from === 0 && to === value.length) return text;
  const slice = value.slice(from, to);
  const preserved = text.attributes.some(
    (attribute) => attribute.namespaceUri === XML_NAMESPACE_URI && attribute.localName === 'space'
  );
  const attributes = preserved
    ? text.attributes
    : [
        ...text.attributes,
        {
          kind: 'xmlSpace' as const,
          namespaceUri: XML_NAMESPACE_URI,
          localName: 'space' as const,
          prefix: 'xml' as const,
          value: 'preserve' as const,
        },
      ];
  return {
    ...text,
    id: `${text.id}~kept${++copies}`,
    attributes,
    children: [{ id: `${text.id}~kept${++copies}`, kind: 'textValue', value: slice }],
  } as ElementNode;
}

/** Original content put back: a deleted leaf with its own wrappers, or a paragraph split. */
function pushItems(flat: Flat[], items: readonly Item[], plan: PartPlan): void {
  for (const item of items) {
    if (item.type === 'mark') {
      flat.push({ kind: 'split', paragraph: item.paragraph });
      continue;
    }
    const node = withoutKnownMarkers(item.leaf.node, plan.markers);
    if (node) flat.push({ kind: 'node', chain: item.leaf.chain, node });
  }
}

/**
 * A deleted leaf without the range markers and comment references that the result already
 * holds: the compare moved them out of the deletion before it accepted the original.
 */
function withoutKnownMarkers(node: ElementNode, markers: ReadonlySet<string>): ElementNode | null {
  const key = (child: ElementNode) => `${child.localName}:${attributeOf(child, 'id', W_NS) ?? ''}`;
  if (node.localName !== 'r') return markers.has(key(node)) ? null : node;
  const children = node.children.filter(
    (child) =>
      child.kind === 'textValue' ||
      !(
        child.namespaceUri === W_NS &&
        child.localName === 'commentReference' &&
        markers.has(key(child))
      )
  );
  if (children.length === node.children.length) return node;
  return children.some((child) => child.kind !== 'textValue' && child.localName !== 'rPr')
    ? withChildren(node, children)
    : null;
}

/**
 * Paragraphs from inline items: each split ends a paragraph of the original. The last
 * paragraph takes `shell`; without one, the items must end with a split.
 */
function splitParagraphs(
  flat: readonly Flat[],
  extra: readonly Item[],
  plan: PartPlan,
  shell: { node: ElementNode; pPr: ElementNode | undefined } | null
): ElementNode[] {
  const items = [...flat];
  pushItems(items, extra, plan);
  const out: ElementNode[] = [];
  let current: Flat[] = [];
  for (const item of items) {
    if (item.kind === 'split') {
      const pPr = item.paragraph.pPr;
      out.push(paragraphOf(item.paragraph.node, pPr, current));
      current = [];
      continue;
    }
    current.push(item);
  }
  if (shell) out.push(paragraphOf(shell.node, shell.pPr, current));
  else if (current.length > 0)
    throw new KeptPlanError('Original content after a block insertion point.');
  return out;
}

/** Why the original's revisions cannot be written back into the compare result. */
export class KeptPlanError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'KeptPlanError';
  }
}

function paragraphOf(
  shell: ElementNode,
  pPr: ElementNode | undefined,
  items: readonly Flat[]
): ElementNode {
  const children: OoxmlNode[] = pPr ? [pPr] : [];
  children.push(...group(items as readonly Extract<Flat, { kind: 'node' }>[], 0));
  return withChildren(shell, children);
}

/** Rebuilds the wrappers around consecutive items that sit in the same wrapper. */
function group(items: readonly Extract<Flat, { kind: 'node' }>[], depth: number): ElementNode[] {
  const out: ElementNode[] = [];
  let index = 0;
  while (index < items.length) {
    const item = items[index]!;
    if (item.chain.length <= depth) {
      out.push(item.node);
      index++;
      continue;
    }
    const wrapper = item.chain[depth]!;
    let end = index + 1;
    while (
      end < items.length &&
      items[end]!.chain.length > depth &&
      sameWrapper(items[end]!.chain[depth]!, wrapper)
    )
      end++;
    out.push(wrapped(wrapper, group(items.slice(index, end), depth + 1)));
    index = end;
  }
  return out;
}

const shellKeys = new WeakMap<ElementNode, string>();

/** A wrapper's identity: its name, attributes, and properties, as two copies of it share. */
function shellKey(node: ElementNode): string {
  let key = shellKeys.get(node);
  if (key === undefined) {
    const attributes = node.attributes
      .map((attribute) => `${attribute.namespaceUri}|${attribute.localName}=${attribute.value}`)
      .sort()
      .join(' ');
    const properties = node.children
      .filter(
        (child): child is ElementNode =>
          child.kind !== 'textValue' &&
          child.namespaceUri === W_NS &&
          (WRAPPER_PROPERTIES.has(child.localName) ||
            child.localName === 'sdtPr' ||
            child.localName === 'sdtEndPr')
      )
      .map((child) => elementXml(child as ElementNode))
      .join('');
    key = `${node.namespaceUri}|${node.localName}|${attributes}|${properties}`;
    shellKeys.set(node, key);
  }
  return key;
}

const sameWrapper = (a: ElementNode, b: ElementNode) => a === b || shellKey(a) === shellKey(b);

/** `wrapper` around `children`, its properties kept first. */
function wrapped(wrapper: ElementNode, children: readonly ElementNode[]): ElementNode {
  if (wrapper.namespaceUri === W_NS && wrapper.localName === 'sdt') {
    const content = childNamed(wrapper, 'sdtContent');
    const shell = wrapper.children.filter(
      (child) => child.kind === 'textValue' || child.localName !== 'sdtContent'
    );
    const inner = content
      ? withChildren(content, children)
      : withChildren(
          { ...wrapper, localName: 'sdtContent', attributes: [] } as ElementNode,
          children
        );
    return withChildren(wrapper, [...shell, inner]);
  }
  const properties = wrapper.children.filter(
    (child) =>
      child.kind !== 'textValue' &&
      child.namespaceUri === W_NS &&
      WRAPPER_PROPERTIES.has(child.localName)
  );
  return withChildren(wrapper, [...properties, ...children]);
}

/**
 * The result paragraph's properties with the original's mark revision, mark format record,
 * and paragraph format record. In CT_ParaRPr the insertion comes first, before any deletion
 * the result records; a format record comes last, in `w:rPr` and in `w:pPr` (CT_PPr, 17.3.1.26).
 */
function markedProperties(info: ParagraphInfo, mark: MarkAnnotation): ElementNode | undefined {
  const template = mark.insertion ?? mark.format ?? mark.paragraphFormat;
  if (!template) return info.pPr;
  let rPr = info.markRPr;
  if (mark.insertion || mark.format) {
    const kids: OoxmlNode[] = rPr ? [...rPr.children] : [];
    if (mark.insertion) kids.unshift(mark.insertion);
    if (mark.format) kids.push(mark.format);
    rPr = rPr
      ? withChildren(rPr, kids)
      : withChildren({ ...template, localName: 'rPr', attributes: [] } as ElementNode, kids);
  }
  const base = info.pPr;
  const kids: OoxmlNode[] = base ? base.children.filter((child) => child !== info.markRPr) : [];
  if (rPr) {
    // The mark's properties sit before a section break and a paragraph format record.
    const at = kids.findIndex(
      (child) =>
        child.kind !== 'textValue' &&
        child.namespaceUri === W_NS &&
        (child.localName === 'sectPr' || child.localName === 'pPrChange')
    );
    kids.splice(at < 0 ? kids.length : at, 0, rPr);
  }
  if (mark.paragraphFormat) kids.push(mark.paragraphFormat);
  return base
    ? withChildren(base, kids)
    : withChildren({ ...template, localName: 'pPr', attributes: [] } as ElementNode, kids);
}
