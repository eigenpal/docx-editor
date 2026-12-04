// The marks one half of a tracked row move writes on its rows (`tree-op-tracked-row-move.ts`).
//
// A half is one of:
//   - `moveFrom` / `moveTo`: the moved form. Paragraph marks take `w:pPr/w:rPr/w:moveFrom` or
//     `w:moveTo` (`CT_TrackChange`, 17.13.5.21 and 17.13.5.26), and runs sit in `w:moveFrom` or
//     `w:moveTo` (`CT_RunTrackChange`, 17.13.5.22 and 17.13.5.25). A deletion (`w:del`,
//     17.13.5.14) is dropped in both halves: its text is plain moved text. Another author's
//     insertion of runs (`w:ins`, 17.13.5.18), of a paragraph mark (17.13.5.16), or of the row
//     (`w:trPr/w:ins`, 17.13.5.17) stays in the source copy only. A paragraph mark insertion on a
//     cell's last paragraph is dropped in both halves, as other DOCX applications do.
//   - `ins` / `del`: the replaced form. The row takes `w:trPr/w:ins` or `w:trPr/w:del`, each
//     paragraph mark `w:ins` or `w:del`, and the runs sit in `w:ins` or `w:del` with their text
//     as `w:delText` (17.3.3.7). At the destination the moving author's own insertions and other
//     insertions join the one insertion. At the source the moving author's own insertions go,
//     and another author's insertion keeps its runs inside a deletion.
//   - `null`: the locked form's destination, untracked.
//
// A block content control (`w:sdt`, `CT_SdtBlock`, 17.5.2.29) keeps its tags. A custom XML
// revision pair marks each tag (`w:customXmlMoveFromRangeStart`, `w:customXmlMoveToRangeStart`,
// `w:customXmlDelRangeStart` and their ends; `CT_TrackChange` and `CT_Markup`, 17.13.5.4 to
// 17.13.5.11). When the control comes first in the cell, the named range opens before it with
// `w:displacedByCustomXml="next"`, after the custom XML start.

import type { OoxmlElement, OoxmlNode, OoxmlTableRowNode } from '../package/ooxml-tree.ts';
import { withDeletedTextRestored } from './revision-rebuild-helpers.ts';
import { patchTrPrChild } from './tree-op-table-properties.ts';
import { build, revisionAttributes } from './tree-op-tracked-builders.ts';
import type { RevisionAttributionInput } from './tree-op-types.ts';

export type Half = 'moveFrom' | 'moveTo' | 'ins' | 'del';

const WRAPPER_KIND = {
  moveFrom: 'revisionMoveFrom',
  moveTo: 'revisionMoveTo',
  ins: 'revisionInsert',
  del: 'revisionDelete',
} as const;

const CUSTOM_XML = {
  moveFrom: 'customXmlMoveFrom',
  moveTo: 'customXmlMoveTo',
  ins: 'customXmlIns',
  del: 'customXmlDel',
} as const;

/** Any element, read through its generic shape. */
type Container = OoxmlElement & { readonly children: readonly OoxmlNode[] };
export const childrenOf = (node: OoxmlNode | undefined): readonly OoxmlNode[] =>
  node && node.kind !== 'textValue' ? (node as Container).children : [];

export const isWml = (node: OoxmlNode, localName: string): node is OoxmlElement =>
  node.kind !== 'textValue' && node.localName === localName;

export const attributeOf = (node: OoxmlElement, localName: string): string | undefined =>
  node.attributes.find((attribute) => attribute.localName === localName)?.value;

/** Paragraph properties that must follow `w:rPr` in `CT_PPr`. */
const trailsMarkProperties = (node: OoxmlNode): boolean =>
  isWml(node, 'sectPr') || isWml(node, 'pPrChange');

/** `EG_ParaRPrTrackChanges` comes first in `CT_ParaRPr`, in the order ins, del, moveFrom, moveTo. */
const TRACK_ORDER = ['ins', 'del', 'moveFrom', 'moveTo'];

export interface Stamp {
  /** The half, or `null` for rows that stay untracked. */
  readonly half: Half | null;
  /** Nodes of the original rows that this half drops, collected for the op's effect. */
  readonly dropped?: string[];
  readonly revision: RevisionAttributionInput;
  readonly nextId: () => string;
  readonly revisionIds: () => string;
}

const ownedBy = (node: OoxmlElement, stamp: Stamp): boolean =>
  (attributeOf(node, 'author') ?? stamp.revision.author) === stamp.revision.author;

function marker(stamp: Stamp, localName: string, kind: OoxmlElement['kind'] = 'generic') {
  return build(
    stamp.nextId(),
    kind,
    localName,
    revisionAttributes(stamp.revisionIds(), stamp.revision),
    []
  );
}

/**
 * `w:pPr` with this half's paragraph mark in its `w:rPr`, in schema order, other properties kept.
 * `last` says the paragraph ends its cell.
 */
function markedProperties(paragraph: OoxmlElement, stamp: Stamp, last: boolean): OoxmlElement {
  const half = stamp.half!;
  const properties = childrenOf(paragraph).find((child) => child.kind === 'paragraphProperties') as
    Container | undefined;
  const markRun = childrenOf(properties).find((child) => isWml(child, 'rPr')) as
    Container | undefined;
  const kept = childrenOf(markRun).filter((child) => {
    if (!isWml(child, 'ins')) return true;
    const keep = half === 'del' || (half === 'moveFrom' && !last);
    if (!keep) stamp.dropped?.push(child.id);
    return keep;
  });
  const order = (node: OoxmlNode) =>
    TRACK_ORDER.indexOf(node.kind === 'textValue' ? '' : node.localName);
  const lead = kept.filter((child) => order(child) !== -1);
  const rest = kept.filter((child) => !lead.includes(child));
  const marks = [...lead, marker(stamp, half)].sort((a, b) => order(a) - order(b));
  const rPr = build(
    markRun?.id ?? stamp.nextId(),
    'runProperties',
    'rPr',
    markRun?.attributes ?? [],
    [...marks, ...rest]
  );
  const others = childrenOf(properties).filter((child) => child !== markRun);
  return build(
    properties?.id ?? stamp.nextId(),
    'paragraphProperties',
    'pPr',
    properties?.attributes ?? [],
    [
      ...others.filter((child) => !trailsMarkProperties(child)),
      rPr,
      ...others.filter(trailsMarkProperties),
    ]
  );
}

/**
 * Containers whose runs are wrapped where they stand: a hyperlink cannot sit in a move wrapper
 * (`CT_RunTrackChange` holds `EG_ContentRunContent` only), and wrapping the inner runs of a
 * `w:smartTag` (`CT_SmartTagRun`), `w:dir` (`CT_DirContentRun`), or `w:bdo` (`CT_BdoContentRun`)
 * marks their text the same way. `trackingOf` refuses the other run containers.
 */
const wrapsInside = (node: OoxmlNode): boolean =>
  node.kind === 'hyperlink' || isWml(node, 'smartTag') || isWml(node, 'dir') || isWml(node, 'bdo');

/** A run with its text in the deleted form (`w:t` becomes `w:delText`). */
const deletedRun = (run: OoxmlNode): OoxmlNode =>
  run.kind === 'textValue'
    ? run
    : ({
        ...run,
        children: run.children.map((child) =>
          child.kind === 'text' ? { ...child, kind: 'deletedText', localName: 'delText' } : child
        ),
      } as OoxmlNode);

/** Inline content with each run of consecutive `w:r` in one wrapper of this half. */
function wrappedContent(children: readonly OoxmlNode[], stamp: Stamp): OoxmlNode[] {
  const half = stamp.half!;
  const prepared = children.flatMap((child): OoxmlNode[] => {
    if (child.kind === 'revisionDelete' && (half === 'moveFrom' || half === 'moveTo')) {
      stamp.dropped?.push(child.id);
      return child.children.map(withDeletedTextRestored);
    }
    if (child.kind === 'revisionInsert' && (half === 'moveTo' || half === 'ins')) {
      stamp.dropped?.push(child.id);
      return [...child.children];
    }
    if (child.kind === 'revisionInsert' && half === 'del' && ownedBy(child, stamp)) return [];
    return [child];
  });
  const wrap = (runs: readonly OoxmlNode[]) =>
    build(
      stamp.nextId(),
      WRAPPER_KIND[half],
      half,
      revisionAttributes(stamp.revisionIds(), stamp.revision),
      half === 'del' ? runs.map(deletedRun) : runs
    );
  const out: OoxmlNode[] = [];
  let runs: OoxmlNode[] = [];
  const flush = () => {
    if (runs.length > 0) out.push(wrap(runs));
    runs = [];
  };
  for (const child of prepared) {
    // In the moved-away form, an insertion joins the runs around it (`CT_RunTrackChange` holds
    // `w:ins`).
    if (child.kind === 'run' || (child.kind === 'revisionInsert' && half === 'moveFrom')) {
      runs.push(child);
      continue;
    }
    flush();
    if (child.kind === 'revisionInsert' && half === 'del')
      out.push({ ...child, children: [wrap(child.children)] } as OoxmlElement);
    else
      out.push(
        wrapsInside(child)
          ? ({ ...child, children: wrappedContent(childrenOf(child), stamp) } as OoxmlElement)
          : child
      );
  }
  flush();
  return out;
}

/** A paragraph of this half, with `rangeStart` after its properties when given. */
function stampedParagraph(
  paragraph: OoxmlElement,
  stamp: Stamp,
  rangeStart: OoxmlElement | null,
  last: boolean
): OoxmlElement {
  const properties = paragraph.children.filter((child) => child.kind === 'paragraphProperties');
  const content = paragraph.children.filter((child) => child.kind !== 'paragraphProperties');
  const start = rangeStart ? [rangeStart] : [];
  return {
    ...paragraph,
    children:
      stamp.half === null
        ? [...properties, ...start, ...content]
        : [markedProperties(paragraph, stamp, last), ...start, ...wrappedContent(content, stamp)],
  } as OoxmlElement;
}

/** A custom XML revision pair of this half (`CT_TrackChange` start, `CT_Markup` end). */
function customXmlPair(stamp: Stamp): { start: OoxmlElement; end: OoxmlElement } {
  const localName = CUSTOM_XML[stamp.half!];
  const [idAttribute, ...attribution] = revisionAttributes(stamp.revisionIds(), stamp.revision);
  return {
    start: build(
      stamp.nextId(),
      'generic',
      `${localName}RangeStart`,
      [idAttribute!, ...attribution],
      []
    ),
    end: build(stamp.nextId(), 'generic', `${localName}RangeEnd`, [idAttribute!], []),
  };
}

/** A range start that the custom XML markup after it displaces (`w:displacedByCustomXml`). */
const displacedByNext = (start: OoxmlElement): OoxmlElement =>
  ({
    ...start,
    attributes: [
      ...start.attributes,
      { ...start.attributes[0]!, localName: 'displacedByCustomXml', value: 'next' },
    ],
  }) as OoxmlElement;

/** The last paragraph of a cell, also inside block content controls. */
function lastParagraphOf(cell: OoxmlNode): string | null {
  let last: string | null = null;
  const visit = (node: OoxmlNode): void => {
    for (const child of childrenOf(node)) {
      if (child.kind === 'paragraph') last = child.id;
      else if (child.kind === 'contentControl' || child.kind === 'contentControlContent')
        visit(child);
    }
  };
  visit(cell);
  return last;
}

/** `w:trPr` with this half's row marker: added for `ins` and `del`, the insertion dropped for `moveTo`. */
function rowProperties(row: OoxmlTableRowNode, stamp: Stamp): OoxmlTableRowNode {
  const half = stamp.half;
  const at = row.children.findIndex((child) => isWml(child, 'trPr'));
  const trPr = at === -1 ? undefined : (row.children[at] as OoxmlElement);
  if (half === 'moveTo' && trPr) {
    const ins = trPr.children.filter((child) => isWml(child, 'ins'));
    if (ins.length === 0) return row;
    for (const node of ins) stamp.dropped?.push(node.id);
    const children = trPr.children.filter((child) => !ins.includes(child));
    // A `w:trPr` left empty goes too.
    if (children.length === 0) stamp.dropped?.push(trPr.id);
    return {
      ...row,
      children: row.children.flatMap((child): OoxmlNode[] =>
        child !== trPr ? [child] : children.length ? [{ ...trPr, children } as OoxmlElement] : []
      ),
    } as OoxmlTableRowNode;
  }
  if (half !== 'ins' && half !== 'del') return row;
  const patched = patchTrPrChild(
    trPr ?? build(stamp.nextId(), 'generic', 'trPr', [], []),
    marker(stamp, half)
  );
  if (!patched.ok) return row;
  if (trPr)
    return {
      ...row,
      children: row.children.map((child) => (child === trPr ? patched.container : child)),
    } as OoxmlTableRowNode;
  // `CT_Row`: `w:tblPrEx`, then `w:trPr`, then the cells.
  const after = row.children.findIndex((child) => isWml(child, 'tblPrEx')) + 1;
  return {
    ...row,
    children: [...row.children.slice(0, after), patched.container, ...row.children.slice(after)],
  } as OoxmlTableRowNode;
}

/**
 * `rows` as this half writes them; the first paragraph of the first row opens the named range,
 * or the range opens before a content control that comes first.
 */
export function stampedRows(
  rows: readonly OoxmlTableRowNode[],
  stamp: Stamp,
  rangeStart: OoxmlElement | null
): OoxmlTableRowNode[] {
  let start: OoxmlElement | null = rangeStart;
  const blocks = (children: readonly OoxmlNode[], last: string | null): OoxmlNode[] =>
    children.flatMap((block): OoxmlNode[] => {
      if (block.kind === 'paragraph') {
        const stamped = stampedParagraph(block, stamp, start, block.id === last);
        start = null;
        return [stamped];
      }
      if (block.kind !== 'contentControl') return [block];
      const opening = start ? [displacedByNext(start)] : [];
      start = null;
      const content = (part: OoxmlNode): OoxmlNode[] => blocks(childrenOf(part), last);
      if (stamp.half === null)
        return [
          ...opening,
          {
            ...block,
            children: block.children.map((part) =>
              part.kind === 'contentControlContent' ? { ...part, children: content(part) } : part
            ),
          } as OoxmlElement,
        ];
      const [open, close] = [customXmlPair(stamp), customXmlPair(stamp)];
      const control = {
        ...block,
        children: block.children.map((part) =>
          part.kind === 'contentControlContent'
            ? { ...part, children: [open.end, ...content(part), close.start] }
            : part
        ),
      } as OoxmlElement;
      return [open.start, ...opening, control, close.end];
    });
  return rows.map((row) => {
    const marked = rowProperties(row, stamp);
    return {
      ...marked,
      children: marked.children.map((cell) =>
        cell.kind !== 'tableCell'
          ? cell
          : { ...cell, children: blocks(cell.children, lastParagraphOf(cell)) }
      ),
    } as OoxmlTableRowNode;
  });
}
