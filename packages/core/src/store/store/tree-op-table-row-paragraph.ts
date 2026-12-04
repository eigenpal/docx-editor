// The paragraph content an inserted table row's cells start with.
//
// Inserting a row copies each source cell's first-paragraph properties into the new cell's
// empty paragraph, so a new row matches the row it was made from instead of falling back to
// the document defaults (`w:tr`, ECMA-376 Part 1 §17.4.78; `w:tc`, §17.4.65).
//
// The new paragraph mark (`w:pPr/w:rPr`, §17.3.1.29) takes the run properties (`w:rPr`,
// §17.3.2.28) of the source cell's first character. Generated tables often format every run
// directly and leave the mark empty, and an absent mark element is an unformatted mark, so
// copying the mark alone gave the new row the style default. A source cell with no text keeps
// its own mark. Only the face carries over: the source text never does.
//
// A mark formats only the empty line; text written into the cell needs a run that carries the
// face. So when the mark has formatting, the new paragraph also holds an empty run with it:
// written or typed text joins it, the way it joins any run already in a paragraph.
//
// Only WordprocessingML properties are copied, re-spelled under the prefix the new row uses.
// An extension namespace may be bound only on the source paragraph, where a copy cannot
// follow it. Revision markers are dropped: the copy is a fresh paragraph, not a continuation of
// someone's pending decision. A section break never belongs in a table cell.

import {
  WML_NAMESPACE_URI,
  XML_NAMESPACE_URI,
  type OoxmlAttribute,
  type OoxmlElement,
  type OoxmlNode,
} from '../package/ooxml-tree.ts';
import type { WmlFreshNamespaceContext } from '../package/wml-namespace.ts';
import { paragraphPropertiesNodeOf } from './tree-op-nodes.ts';
import { isWmlElement } from './tree-op-table-shared.ts';
import { NOT_INHERITED } from './mark-character-style-run.ts';

const PPR_DROPPED = new Set(['pPrChange', 'sectPr', 'rPr']);
// Revision markers, plus visibility: a hidden source must not hide the values written here.
// The same rule new text follows when it joins an empty run (`mark-character-style-run.ts`).
const MARK_DROPPED = NOT_INHERITED;
/** Revision records dropped at any depth: a copy must not repeat someone's decision. */
const REVISION_RECORDS = new Set([
  'ins',
  'del',
  'moveFrom',
  'moveTo',
  'rPrChange',
  'pPrChange',
  'numberingChange',
]);
function wmlChildren(node: OoxmlElement, dropped: ReadonlySet<string>): OoxmlNode[] {
  return node.children.filter(
    (child) =>
      child.kind !== 'textValue' &&
      child.namespaceUri === WML_NAMESPACE_URI &&
      !dropped.has(child.localName)
  );
}

function withChildren(node: OoxmlElement, children: readonly OoxmlNode[]): OoxmlElement {
  return { ...node, children } as OoxmlElement;
}

interface SourceContent {
  /** The new paragraph's children before respelling: `w:pPr`, then the seed run. */
  readonly nodes: readonly OoxmlNode[];
  /** Their node count, an upper bound on what respelling creates. */
  readonly count: number;
}

const sources = new WeakMap<OoxmlElement, SourceContent | null>();

function element(
  template: OoxmlElement,
  kind: OoxmlElement['kind'],
  localName: string,
  children: readonly OoxmlNode[]
): OoxmlElement {
  return { ...template, kind, localName, attributes: [], children } as OoxmlElement;
}

function nodeCount(node: OoxmlNode): number {
  if (node.kind === 'textValue') return 1;
  let count = 1;
  for (const child of node.children) count += nodeCount(child);
  return count;
}

/** Text-bearing run content: a character the reader sees. */
const CHARACTER_CONTENT = new Set(['t', 'tab', 'sym', 'noBreakHyphen', 'softHyphen']);
/** Wrappers whose runs are not characters of the cell: struck text, moved-away text. */
const SKIPPED_WRAPPERS = new Set(['del', 'moveFrom', 'pPr']);
/** Content whose face belongs to it alone: a link, a field, a note reference mark. */
const OWN_FACE_WRAPPERS = new Set(['hyperlink', 'fldSimple']);
const OWN_FACE_RUN_CONTENT = new Set(['fldChar', 'footnoteReference', 'endnoteReference']);
/** A bound on the nodes one walk visits: a hostile file must not make it unbounded. */
const WALK_LIMIT = 10_000;

function isWml(node: OoxmlNode): node is OoxmlElement {
  return node.kind !== 'textValue' && node.namespaceUri === WML_NAMESPACE_URI;
}

function holdsCharacter(run: OoxmlElement): boolean {
  return run.children.some(
    (child) =>
      isWml(child) &&
      CHARACTER_CONTENT.has(child.localName) &&
      (child.localName !== 't' ||
        child.children.some((value) => value.kind === 'textValue' && value.value.length > 0))
  );
}

/**
 * The run that holds the first visible character of `paragraph`, `'none'` when that character
 * has a face of its own (a link, a field, a note reference), or null when there is no text.
 * A new row does not take a link's face, and does not reach past the link for another one.
 */
function firstCharacterRun(paragraph: OoxmlElement): OoxmlElement | 'none' | null {
  const pending: OoxmlNode[] = [...paragraph.children].reverse();
  let ownFace = 0;
  for (let visits = 0; pending.length > 0 && visits < WALK_LIMIT; visits += 1) {
    const node = pending.pop()!;
    if (node === CLOSE) {
      ownFace -= 1;
      continue;
    }
    if (!isWml(node) || SKIPPED_WRAPPERS.has(node.localName)) continue;
    if (node.localName === 'r') {
      if (node.children.some((child) => isWml(child) && OWN_FACE_RUN_CONTENT.has(child.localName)))
        return 'none';
      if (holdsCharacter(node)) return ownFace > 0 ? 'none' : node;
      continue;
    }
    if (OWN_FACE_WRAPPERS.has(node.localName)) {
      ownFace += 1;
      pending.push(CLOSE);
    }
    for (let index = node.children.length - 1; index >= 0; index -= 1)
      pending.push(node.children[index]!);
  }
  return null;
}

/** Marks the end of an own-face wrapper in the walk. */
const CLOSE: OoxmlNode = Object.freeze({ id: '', kind: 'textValue', value: '' }) as OoxmlNode;

function sourceContent(cell: OoxmlElement): SourceContent | null {
  const cached = sources.get(cell);
  if (cached !== undefined) return cached;
  const paragraph = cell.children.find((child) => child.kind === 'paragraph');
  let result: SourceContent | null = null;
  if (paragraph) {
    const pPr = paragraphPropertiesNodeOf(paragraph);
    const ownMark = pPr?.children.find((child) => isWmlElement(child, 'rPr')) as
      OoxmlElement | undefined;
    // The first character's face when the cell has text, else the source mark's. A container
    // holding only revision markers or visibility has no formatting of its own.
    const first = firstCharacterRun(paragraph as OoxmlElement);
    const faceSource =
      first === 'none'
        ? undefined
        : first
          ? (first.children.find((child) => isWmlElement(child, 'rPr')) as OoxmlElement | undefined)
          : ownMark;
    const faceChildren = faceSource ? wmlChildren(faceSource, MARK_DROPPED) : [];
    const mark =
      faceChildren.length > 0
        ? withChildren(
            { ...faceSource!, kind: 'runProperties', localName: 'rPr' } as OoxmlElement,
            faceChildren
          )
        : undefined;
    // The seed run carries the face written text shows: the mark's, and nothing else.
    const face = mark;
    const properties = pPr ? wmlChildren(pPr, PPR_DROPPED) : [];
    const pPrChildren = mark ? [...properties, mark] : properties;
    const nodes: OoxmlNode[] = [];
    // A source with no `w:pPr` still gets one when its first character has a face.
    if (pPrChildren.length > 0)
      nodes.push(
        element(pPr ?? (paragraph as OoxmlElement), 'paragraphProperties', 'pPr', pPrChildren)
      );
    if (face) nodes.push(element(face, 'run', 'r', [face]));
    if (nodes.length > 0)
      result = { nodes, count: nodes.reduce((total, node) => total + nodeCount(node), 0) };
  }
  sources.set(cell, result);
  return result;
}

/** A WML-only copy under the row's prefixes, with fresh identities and no local bindings. */
function respelled(
  node: OoxmlNode,
  wml: WmlFreshNamespaceContext,
  nextId: () => string
): OoxmlNode | null {
  if (node.kind === 'textValue') return { id: nextId(), kind: 'textValue', value: node.value };
  if (node.namespaceUri !== WML_NAMESPACE_URI || REVISION_RECORDS.has(node.localName)) return null;
  const attributes: OoxmlAttribute[] = [];
  for (const attribute of node.attributes) {
    if (attribute.namespaceUri === WML_NAMESPACE_URI)
      attributes.push({ ...attribute, prefix: wml.attributePrefix } as OoxmlAttribute);
    else if (attribute.namespaceUri === XML_NAMESPACE_URI || !attribute.namespaceUri)
      attributes.push(attribute);
  }
  const children: OoxmlNode[] = [];
  for (const child of node.children) {
    const copy = respelled(child, wml, nextId);
    if (copy) children.push(copy);
  }
  const { prefix: _prefix, ...rest } = node;
  return {
    ...rest,
    ...(wml.elementPrefix === undefined ? {} : { prefix: wml.elementPrefix }),
    id: nextId(),
    namespaceBindings: [],
    attributes,
    children,
  } as OoxmlNode;
}

/** Fresh paragraph content for a cell copied from `sourceCell`. */
export function insertedCellParagraphContent(
  sourceCell: OoxmlElement,
  nextId: () => string,
  wml: WmlFreshNamespaceContext
): OoxmlNode[] {
  const source = sourceContent(sourceCell);
  if (!source) return [];
  return source.nodes.flatMap((node) => respelled(node, wml, nextId) ?? []);
}

/** An upper bound on the nodes {@link insertedCellParagraphContent} creates, for budgeting. */
export function insertedCellParagraphNodeCount(sourceCell: OoxmlElement): number {
  const source = sourceContent(sourceCell);
  return source?.count ?? 0;
}
