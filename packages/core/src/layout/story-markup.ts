// An XML block and a proofing range can change an otherwise untouched paragraph.
// Materialize only the affected paths in the screen projection. The tree and
// the print layout keep the originals, including their paragraph identities.
import type { OoxmlElement, OoxmlNode } from '@docx-editor.dev/core/store';
import {
  isContentControlWrapper,
  tableContentChildren,
  contentControlContentChildren,
} from '../store/package/content-control-nodes.ts';
import { buildCellGridSlots, rowGrid } from '../store/store/tree-op-table-vmerge.ts';
import { readOmitsElements } from '../store/package/ooxml-read-metadata.ts';
import {
  WML_NAMESPACE_URI,
  isInlineRunContainer,
  MAX_INLINE_CONTAINER_DEPTH,
} from '../store/package/ooxml-shared.ts';
import { settingsAttributeValue } from '../store/package/settings-onoff.ts';
import { MAX_XML_DEPTH } from '../store/package/xml-reader.ts';
import {
  hasRun,
  isCustomXml,
  screenMarkupOf,
  xmlLabels,
  type XmlDisplay,
  type XmlLabel,
} from './screen-markup.ts';
import type { StyleCascadeTable } from './style-cascade.ts';

type Crossing = { incoming: number; outgoing: number };
interface ParagraphCues {
  block?: boolean;
  /** A paragraph mark can join its inline XML labels to the next line. */
  inline?: XmlDisplay;
  before: XmlLabel[];
  after: XmlLabel[];
  spelling?: Crossing;
  grammar?: Crossing;
  /** Direct proofing children of the story before this paragraph. */
  leading?: OoxmlElement[];
}

const cues = Symbol('story cues');
export function paragraphCues(node: OoxmlElement) {
  return (node as { [cues]?: ParagraphCues & { key: string } })[cues];
}

// w:proofErr (CT_ProofErr, ECMA-376 Part 1 §17.13.8.1), ST_ProofErr (§17.18.70).
export function proofType(node: OoxmlNode) {
  if (
    node.kind === 'textValue' ||
    node.localName !== 'proofErr' ||
    node.namespaceUri !== WML_NAMESPACE_URI
  )
    return;
  const type = settingsAttributeValue(node, 'type');
  if (type === 'spellStart' || type === 'spellEnd' || type === 'gramStart' || type === 'gramEnd')
    return type;
}

type ProofType = NonNullable<ReturnType<typeof proofType>>;
type Anchor = ProofType | 'inlineXml';
const anchorCache = new WeakMap<OoxmlElement, readonly Anchor[]>();
const none: readonly Anchor[] = [];

function paragraphAnchors(paragraph: OoxmlElement) {
  const prior = anchorCache.get(paragraph);
  if (prior) return prior;
  let found: Anchor[] | undefined;
  let checkMark = paragraph.children[0]?.kind === 'paragraphProperties';
  function collect(children: readonly OoxmlNode[], depth: number) {
    if (depth >= MAX_INLINE_CONTAINER_DEPTH) return;
    for (const child of children) {
      if (child.kind === 'run' || child.kind === 'textValue') continue;
      const type = proofType(child);
      if (type) (found ??= []).push(type);
      else if (isInlineRunContainer(child) || child.kind === 'fldSimple') {
        if (checkMark && isCustomXml(child)) {
          (found ??= []).push('inlineXml');
          checkMark = false;
        }
        collect(child.children, depth + 1);
      } else if (isContentControlWrapper(child))
        collect(contentControlContentChildren(child), depth + 1);
    }
  }
  collect(paragraph.children, 0);
  const result = found ?? none;
  anchorCache.set(paragraph, result);
  return result;
}

// Pair in story order. Only pairs that span two different paragraphs need
// additional state. One pass over those paragraphs handles all overlaps.
class Crossings {
  private starts: number[] = [];
  private matched = 0;
  private changes = new Map<number, number>();
  add(start: boolean, at: number) {
    if (start) {
      this.starts.push(at);
      return;
    }
    const from = this.starts[this.matched];
    if (from === undefined) return;
    this.matched++;
    if (from === at) return;
    this.changes.set(from, (this.changes.get(from) ?? 0) + 1);
    this.changes.set(at, (this.changes.get(at) ?? 0) - 1);
  }
  apply(count: number, set: (index: number, value: Crossing) => void) {
    if (!this.changes.size) return;
    let active = 0;
    for (let i = 0; i < count; i++) {
      // A boundary between blocks occupies an even position. The following
      // paragraph occupies the next, odd position, including its inline marks.
      active += this.changes.get(i * 2) ?? 0;
      const incoming = active;
      active += this.changes.get(i * 2 + 1) ?? 0;
      if (incoming || active) set(i, { incoming, outgoing: active });
    }
  }
}

const projected = new WeakMap<OoxmlElement, { key: string; node: OoxmlElement }>();

// Keep an unchanged paragraph by identity, including one next to an edit.
function withCues(node: OoxmlElement, value: ParagraphCues): OoxmlElement {
  const key = JSON.stringify({ ...value, leading: value.leading?.map(proofType) });
  const previous = projected.get(node);
  if (previous?.key === key) return previous.node;
  // A block without w:p (CT_P, §17.3.1.22) still has a place in the flow.
  // Its empty line has no text spans or address in the editing model.
  const source: OoxmlElement =
    node.kind === 'paragraph' && !value.block
      ? node
      : {
          ...node,
          id: node.id + '#screen',
          kind: 'paragraph',
          namespaceUri: WML_NAMESPACE_URI,
          localName: 'p',
          attributes: [],
          children: [],
        };
  // w:pPr always stays first in a paragraph (CT_PPr, §17.3.1.26).
  const start = source.children[0]?.kind === 'paragraphProperties' ? 1 : 0;
  const children = value.leading
    ? [...source.children.slice(0, start), ...value.leading, ...source.children.slice(start)]
    : source.children;
  const copy = { ...source, children, [cues]: { ...value, key } } as OoxmlElement;
  projected.set(node, { key, node: copy });
  return copy;
}

// A table or a tracked join cannot receive a neighbouring paragraph's
// labels. Give them a screen line without an address in the source.
export function standaloneXmlLabels(block: OoxmlElement, before: XmlLabel[]) {
  return withCues(block, { block: true, before, after: [] });
}

// A hidden mark can remove the first paragraph of a block. Move its
// opening labels to the surviving paragraph without adding a blank line.
export function prependXmlLabels(block: OoxmlElement, labels: readonly XmlLabel[]) {
  const edges = paragraphCues(block);
  return withCues(block, {
    before: [...labels, ...(edges?.before ?? [])],
    after: edges?.after ?? [],
    ...(edges?.spelling && { spelling: edges.spelling }),
    ...(edges?.grammar && { grammar: edges.grammar }),
    ...(edges?.block && { block: true }),
  });
}

// A removed paragraph mark w:del (CT_TrackChange, §17.13.5.15) leaves the
// outer edges of the joined paragraphs in place. Inline anchors, including
// the ones between members, remain in their authored order in the content.
export function mergedStoryCues(merged: OoxmlElement, members: readonly OoxmlElement[]) {
  const first = paragraphCues(members[0]!);
  const last = paragraphCues(members.at(-1)!);
  const inline = members.find((member) => paragraphCues(member)?.inline);
  if (!first && !last && !inline) return merged;
  const value: ParagraphCues = { before: first?.before ?? [], after: last?.after ?? [] };
  if (inline) value.inline = paragraphCues(inline)!.inline!;
  for (const kind of ['spelling', 'grammar'] as const) {
    const incoming = first?.[kind]?.incoming ?? 0;
    const outgoing = last?.[kind]?.outgoing ?? 0;
    if (incoming || outgoing) value[kind] = { incoming, outgoing };
  }
  return withCues(merged, value);
}

function isBlockContainer(node: OoxmlElement) {
  return (
    node.kind === 'table' ||
    node.kind === 'tableRow' ||
    node.kind === 'tableCell' ||
    isContentControlWrapper(node) ||
    node.kind === 'contentControlContent' ||
    (node.localName === 'sdtContent' && node.namespaceUri === WML_NAMESPACE_URI) ||
    isCustomXml(node)
  );
}

// A w:vMerge continuation (CT_VMerge, §17.4.84) only disappears when
// the previous row also merges at the same grid start. An orphan is visible.
// Keep it in the proofing walk, but put the XML labels on visible paragraphs.
function markContinuations(
  row: Extract<OoxmlNode, { kind: 'tableRow' }>,
  above: Set<number>,
  hidden: Set<OoxmlElement>
) {
  const children = tableContentChildren(row.children);
  const cells = children.filter((cell) => cell.kind === 'tableCell');
  const slots = children === row.children ? rowGrid(row).slots : buildCellGridSlots(row, cells);
  for (const [index, slot] of slots.entries()) {
    if (slot.vMergeKind === 'continue' && above.has(slot.startCol)) hidden.add(cells[index]!);
  }
  above.clear();
  for (const slot of slots) if (slot.vMergeKind !== 'none') above.add(slot.startCol);
}

// A text edit changes the part root, but it does not change all of its
// paragraphs. Reuse the block owner's identity comparison for a clean story.
const plainStories = new WeakSet<readonly OoxmlNode[]>();
export function plainStory(children: readonly OoxmlNode[]) {
  return plainStories.has(children);
}

// w:customXml around cells, rows or blocks (CT_CustomXmlCell, CT_CustomXmlRow,
// CT_CustomXmlBlock, §§17.5.1.4–17.5.1.6). Place cues at the first and last
// paragraphs, including table paragraphs, in the same story.
export function storyWithMarkup(
  root: OoxmlElement,
  styles?: StyleCascadeTable,
  partRoot = root,
  changedSincePlain?: readonly number[]
) {
  const settings = screenMarkupOf(styles);
  if (!settings) return root;
  if (
    readOmitsElements(partRoot, ['customXml', 'proofErr']) ||
    changedSincePlain?.every((index) => {
      const node = root.children[index]!;
      // A paired proofing anchor or a hidden paragraph mark can affect
      // a neighbouring paragraph. Recheck these before reusing the list.
      return node.kind === 'paragraph' && paragraphAnchors(node).length === 0;
    })
  ) {
    plainStories.add(root.children);
    return root;
  }
  const view = settings;
  const checkMerges =
    (view.tags || view.names || !readOmitsElements(partRoot, ['placeholder'])) &&
    !readOmitsElements(partRoot, ['customXml']) &&
    !readOmitsElements(partRoot, ['vMerge']);
  const hidden = new Set<OoxmlElement>();
  const paragraphs: OoxmlElement[] = [];
  const annotations = new Map<OoxmlElement, ParagraphCues>();
  const spelling = new Crossings();
  const grammar = new Crossings();
  function at(i: number) {
    const node = paragraphs[i]!;
    let value = annotations.get(node);
    if (!value) {
      value = { before: [], after: [] };
      annotations.set(node, value);
    }
    return value;
  }
  let leading: OoxmlElement[] | undefined;
  let plain = true;
  const showSpelling = settings.spelling;
  const showGrammar = settings.grammar;
  function anchor(type: ProofType, position: number) {
    plain = false;
    if (showSpelling && (type === 'spellStart' || type === 'spellEnd'))
      spelling.add(type === 'spellStart', position);
    if (showGrammar && (type === 'gramStart' || type === 'gramEnd'))
      grammar.add(type === 'gramStart', position);
  }
  // The XML reader bounds physical depth. A block w:sdt (CT_SdtBlock, §17.5.2.29)
  // and its w:sdtContent (CT_SdtContentBlock, §17.5.2.34) count as one control
  // in the story walk, but occupy two physical levels here.
  function visit(
    parent: OoxmlElement,
    depth: number,
    above?: Set<number>,
    inContinuation = false,
    xmlDepth = 0
  ) {
    if (depth >= MAX_XML_DEPTH) return;
    if (checkMerges && parent.kind === 'table') above = new Set();
    if (above && parent.kind === 'tableRow') markContinuations(parent, above, hidden);
    for (const node of parent.children) {
      if (node.kind === 'textValue') continue;
      const first = paragraphs.length;
      if (node.kind === 'paragraph') {
        paragraphs.push(node);
        if (inContinuation) hidden.add(node);
        if (leading) {
          at(first).leading = leading;
          for (const marker of leading) anchor(proofType(marker)!, first * 2 + 1);
          leading = undefined;
        }
        for (const type of paragraphAnchors(node)) {
          if (type === 'inlineXml') {
            plain = false;
            at(first).inline = { tags: view.tags, names: view.names };
          } else anchor(type, first * 2 + 1);
        }
        continue;
      }
      const boundary = proofType(node);
      if (boundary) {
        (leading ??= []).push(node);
        continue;
      }
      if (!isBlockContainer(node)) continue;
      const xml = isCustomXml(node);
      visit(
        node,
        depth + 1,
        above,
        inContinuation || hidden.has(node),
        xml ? xmlDepth + 1 : xmlDepth
      );
      if (!xml || inContinuation) continue;
      plain = false;
      const empty = !hasRun(node);
      const { name, text } = xmlLabels(node, view, empty);
      if (!name && !text) continue;
      if (first === paragraphs.length) {
        // An empty child wrapper or bookmark does not fill the block.
        if (!empty) continue;
        paragraphs.push(node);
        at(first).block = true;
      }
      let start = first;
      let end = paragraphs.length - 1;
      while (start <= end && hidden.has(paragraphs[start]!)) start++;
      while (end >= start && hidden.has(paragraphs[end]!)) end--;
      if (start > end) continue;
      if (text) at(start).before.unshift({ kind: 'placeholder', text, xmlDepth });
      if (name) {
        at(start).before.unshift({ kind: 'start', text: name, xmlDepth });
        at(end).after.push({ kind: 'end', text: name, xmlDepth });
      }
    }
  }
  visit(root, 0);
  if (leading) for (const marker of leading) anchor(proofType(marker)!, paragraphs.length * 2);
  spelling.apply(paragraphs.length, (i, state) => {
    at(i).spelling = state;
  });
  grammar.apply(paragraphs.length, (i, state) => {
    at(i).grammar = state;
  });
  if (plain) plainStories.add(root.children);
  if (!annotations.size) return root;

  function apply(node: OoxmlElement, depth: number): OoxmlElement {
    const value = annotations.get(node);
    if (value) {
      const paragraph = withCues(node, value);
      // Keep every child of the source block. The extra paragraph exists
      // only in this view and has no addressable text.
      return value.block
        ? ({ ...node, children: [...node.children, paragraph] } as OoxmlElement)
        : paragraph;
    }
    if (depth > MAX_XML_DEPTH || (node !== root && !isBlockContainer(node))) return node;
    let next: OoxmlNode[] | undefined;
    for (let i = 0; i < node.children.length; i++) {
      const child = node.children[i]!;
      if (child.kind === 'textValue') continue;
      const replacement = apply(child, depth + 1);
      if (child !== replacement) (next ??= [...node.children])[i] = replacement;
    }
    return next ? ({ ...node, children: next } as OoxmlElement) : node;
  }
  return apply(root, 0);
}
