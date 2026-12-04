// A table row move proposed in suggesting mode, in the moved-paragraph form.
//
// Other DOCX applications record a tracked row move without a row marker (`w:trPr/w:ins`,
// 17.13.5.17, or `w:trPr/w:del`, 17.13.5.12). The rows stay at the source and arrive at the
// destination. Each paragraph of the source rows carries a moved-away paragraph mark
// (`w:pPr/w:rPr/w:moveFrom`, `CT_TrackChange`, 17.13.5.21), and its runs sit in `w:moveFrom`
// (`CT_RunTrackChange`, 17.13.5.22). The destination rows carry `w:moveTo` marks and wrappers
// (17.13.5.26 and 17.13.5.25). One named container opens each half: `w:moveFromRangeStart`
// (17.13.5.24) and `w:moveToRangeStart` (17.13.5.28) share a `w:name`, sit in the first
// paragraph of their rows, and close with `w:moveFromRangeEnd` (17.13.5.23) and
// `w:moveToRangeEnd` (17.13.5.27) right after the last row, or after the table when that row
// is the table's last row (`w:tr`, `CT_Row`, 17.4.78; `w:tbl`, 17.4.37).
//
// The moved rows keep their node ids at the destination, so a peer typing in a moved row keeps
// typing in it. The source rows are copies with fresh ids.

import {
  findNode,
  insertChildren,
  parentNodeOf,
  removeNode,
  replaceNode,
  type EditOptions,
  type OoxmlEditResult,
} from '../package/ooxml-edit.ts';
import { W14_NAMESPACE_URI } from '../package/ooxml-shared.ts';
import type {
  OoxmlElement,
  OoxmlNode,
  OoxmlPart,
  OoxmlTableNode,
  OoxmlTableRowNode,
} from '../package/ooxml-tree.ts';
import { usedParaIds, w14PrefixInScopeAt, withFreshParaIds } from '../package/para-id.ts';
import { namedMoveRanges } from './revision-named-move-ranges.ts';
import { cloneWithNewIds } from './tree-op-nodes.ts';
import { build, revisionAttributes } from './tree-op-tracked-builders.ts';
import type { RevisionAttributionInput } from './tree-op-types.ts';

type Half = 'moveFrom' | 'moveTo';
type Edit = (current: OoxmlPart) => OoxmlEditResult;

const WRAPPER_KIND = { moveFrom: 'revisionMoveFrom', moveTo: 'revisionMoveTo' } as const;

/** Any element, read through its generic shape. */
type Container = OoxmlElement & { readonly children: readonly OoxmlNode[] };
const childrenOf = (node: OoxmlNode | undefined): readonly OoxmlNode[] =>
  node && node.kind !== 'textValue' ? (node as Container).children : [];
const invariant = (nodeId: string): OoxmlEditResult => ({
  ok: false,
  issues: [{ code: 'known-node-invariant', path: nodeId, nodeId }],
});

const isWml = (node: OoxmlNode, localName: string): node is OoxmlElement =>
  node.kind !== 'textValue' && node.localName === localName;

/** Paragraph properties that must follow `w:rPr` in `CT_PPr`. */
const trailsMarkProperties = (node: OoxmlNode): boolean =>
  isWml(node, 'sectPr') || isWml(node, 'pPrChange');

interface Stamp {
  readonly half: Half;
  readonly revision: RevisionAttributionInput;
  readonly nextId: () => string;
  readonly revisionIds: () => string;
}

/** `w:pPr` with the moved paragraph mark first in its `w:rPr`, other properties kept. */
function markedProperties(paragraph: OoxmlElement, stamp: Stamp): OoxmlElement {
  const mark = build(
    stamp.nextId(),
    'generic',
    stamp.half,
    revisionAttributes(stamp.revisionIds(), stamp.revision),
    []
  );
  const properties = childrenOf(paragraph).find((child) => child.kind === 'paragraphProperties') as
    Container | undefined;
  const markRun = childrenOf(properties).find((child) => isWml(child, 'rPr')) as
    Container | undefined;
  const rPr = build(
    markRun?.id ?? stamp.nextId(),
    'runProperties',
    'rPr',
    markRun?.attributes ?? [],
    [mark, ...childrenOf(markRun)]
  );
  const rest = childrenOf(properties).filter((child) => child !== markRun);
  return build(
    properties?.id ?? stamp.nextId(),
    'paragraphProperties',
    'pPr',
    properties?.attributes ?? [],
    [
      ...rest.filter((child) => !trailsMarkProperties(child)),
      rPr,
      ...rest.filter(trailsMarkProperties),
    ]
  );
}

/**
 * Containers whose runs are wrapped where they stand: a hyperlink cannot sit in a move wrapper
 * (`CT_RunTrackChange` holds `EG_ContentRunContent` only), and wrapping the inner runs of a
 * `w:smartTag` (`CT_SmartTagRun`), `w:dir` (`CT_DirContentRun`), or `w:bdo` (`CT_BdoContentRun`)
 * marks their text the same way. `copyable` refuses the other run containers.
 */
const wrapsInside = (node: OoxmlNode): boolean =>
  node.kind === 'hyperlink' || isWml(node, 'smartTag') || isWml(node, 'dir') || isWml(node, 'bdo');

/** Inline content with each run of consecutive `w:r` in one move wrapper. */
function wrappedContent(children: readonly OoxmlNode[], stamp: Stamp): OoxmlNode[] {
  const out: OoxmlNode[] = [];
  let runs: OoxmlNode[] = [];
  const flush = () => {
    if (runs.length === 0) return;
    out.push(
      build(
        stamp.nextId(),
        WRAPPER_KIND[stamp.half],
        stamp.half,
        revisionAttributes(stamp.revisionIds(), stamp.revision),
        runs
      )
    );
    runs = [];
  };
  for (const child of children) {
    if (child.kind === 'run') {
      runs.push(child);
      continue;
    }
    flush();
    out.push(
      wrapsInside(child)
        ? ({ ...child, children: wrappedContent(childrenOf(child), stamp) } as OoxmlElement)
        : child
    );
  }
  flush();
  return out;
}

/** A paragraph in the moved form, with `rangeStart` after its properties when given. */
function movedParagraph(
  paragraph: OoxmlElement,
  stamp: Stamp,
  rangeStart: OoxmlElement | null
): OoxmlElement {
  const content = paragraph.children.filter((child) => child.kind !== 'paragraphProperties');
  return {
    ...paragraph,
    children: [
      markedProperties(paragraph, stamp),
      ...(rangeStart ? [rangeStart] : []),
      ...wrappedContent(content, stamp),
    ],
  } as OoxmlElement;
}

/** `rows` in the moved form; the first paragraph of the first row opens the named range. */
function movedRows(
  rows: readonly OoxmlTableRowNode[],
  stamp: Stamp,
  rangeStart: OoxmlElement
): OoxmlTableRowNode[] {
  let start: OoxmlElement | null = rangeStart;
  return rows.map(
    (row) =>
      ({
        ...row,
        children: row.children.map((cell) =>
          cell.kind !== 'tableCell'
            ? cell
            : {
                ...cell,
                children: cell.children.map((block) => {
                  if (block.kind !== 'paragraph') return block;
                  const moved = movedParagraph(block, stamp, start);
                  start = null;
                  return moved;
                }),
              }
        ),
      }) as OoxmlTableRowNode
  );
}

/** A move name no named range of the part uses, from the range start's revision id. */
function freshMoveName(part: OoxmlPart, seed: string): string {
  const used = new Set(namedMoveRanges(part.root).keys());
  let name = `move${seed}`;
  for (let suffix = 1; used.has(name); suffix += 1) name = `move${seed}_${suffix}`;
  return name;
}

function rangeMarkers(
  half: Half,
  name: string,
  revision: RevisionAttributionInput,
  nextId: () => string,
  id: string
): { readonly start: OoxmlElement; readonly end: OoxmlElement } {
  const [idAttribute, ...attribution] = revisionAttributes(id, revision);
  const nameAttribute = { ...idAttribute!, localName: 'name', value: name };
  return {
    start: build(
      nextId(),
      `${half}RangeStart`,
      `${half}RangeStart`,
      [idAttribute!, ...attribution, nameAttribute],
      []
    ),
    end: build(nextId(), `${half}RangeEnd`, `${half}RangeEnd`, [idAttribute!], []),
  };
}

function subtreeIds(node: OoxmlNode): string[] {
  const ids: string[] = [];
  const stack: OoxmlNode[] = [node];
  while (stack.length > 0) {
    const current = stack.pop()!;
    ids.push(current.id);
    if (current.kind !== 'textValue') stack.push(...current.children);
  }
  return ids;
}

/** `w14:paraId` and `w14:textId` on a `w:tr` name that row only; the copy drops them. */
function withoutRowIdentity(row: OoxmlTableRowNode): OoxmlTableRowNode {
  const attributes = row.attributes.filter(
    (attribute) => attribute.namespaceUri !== W14_NAMESPACE_URI
  );
  return attributes.length === row.attributes.length ? row : { ...row, attributes };
}

/**
 * Put a range end right after `lastRowId`: inside the table, or after the table when no row
 * follows, as other DOCX applications write it.
 */
export function placeRangeEnd(
  current: OoxmlPart,
  tableId: string,
  lastRowId: string,
  end: OoxmlElement,
  options: EditOptions | undefined
): OoxmlEditResult {
  const table = findNode(current, tableId) as OoxmlTableNode | undefined;
  const at = table?.children.findIndex((child) => child.id === lastRowId) ?? -1;
  if (!table || at === -1) return invariant(lastRowId);
  const rowFollows = table.children.slice(at + 1).some((child) => child.kind === 'tableRow');
  if (rowFollows) return insertChildren(current, table.id, at + 1, [end], options);
  const parent = parentNodeOf(current, table.id);
  if (!parent) return invariant(tableId);
  const index = parent.children.findIndex((child) => child.id === table.id);
  return insertChildren(current, parent.id, index + 1, [end], options);
}

export interface TrackedRowMove {
  /** The source rows: copies in the moved-away form with fresh ids, in table order. */
  readonly copies: readonly OoxmlTableRowNode[];
  /** Closes the moved-away range; place it after the last copy. */
  readonly fromEnd: OoxmlElement;
  /** Closes the arrived range; place it after the last moved row. */
  readonly toEnd: OoxmlElement;
  readonly created: readonly string[];
  /** Rewrites one moved row, where it now stands, in the arrived form. */
  readonly markArrived: (rowId: string, options: EditOptions | undefined) => Edit;
}

/**
 * The tracked form of moving `rows`. Every mark and wrapper takes its own revision id, and the
 * two range starts share one fresh move name. The rows hold no revisions or ids that a copy
 * cannot repeat (`trackingOf` refuses those first).
 */
export function trackedRowMove(
  part: OoxmlPart,
  table: OoxmlTableNode,
  rows: readonly OoxmlTableRowNode[],
  revision: RevisionAttributionInput,
  ids: { readonly nextId: () => string; readonly revisionIds: () => string }
): TrackedRowMove {
  const { nextId, revisionIds } = ids;
  const toId = revisionIds();
  const name = freshMoveName(part, toId);
  const to = rangeMarkers('moveTo', name, revision, nextId, toId);
  const toStart = to.start;
  const from = rangeMarkers('moveFrom', name, revision, nextId, revisionIds());
  const w14 = w14PrefixInScopeAt(part, table);
  const used = new Set(usedParaIds(part.root));
  const counter = { value: 0 };
  const sources = rows.map(
    (row) =>
      withFreshParaIds(
        withoutRowIdentity(cloneWithNewIds(row, nextId) as OoxmlTableRowNode),
        used,
        `${row.id}:moved-from`,
        counter,
        w14
      ) as OoxmlTableRowNode
  );
  const copies = movedRows(
    sources,
    { half: 'moveFrom', revision, nextId, revisionIds },
    from.start
  );
  const arrived = new Map(
    movedRows(rows, { half: 'moveTo', revision, nextId, revisionIds }, toStart).map((row) => [
      row.id,
      row,
    ])
  );
  return {
    copies,
    fromEnd: from.end,
    toEnd: to.end,
    created: [
      ...copies.flatMap(subtreeIds),
      from.end.id,
      to.end.id,
      ...[...arrived.values()].flatMap((row) => newIdsIn(row, part)),
    ],
    markArrived: (rowId, options) => (current) =>
      replaceNode(current, rowId, arrived.get(rowId) ?? findNode(current, rowId)!, options),
  };
}

/** Ids in `row` that the part does not hold yet: the marks, wrappers, and containers added. */
function newIdsIn(row: OoxmlNode, part: OoxmlPart): string[] {
  return subtreeIds(row).filter((id) => !findNode(part, id));
}

/** The moved mark (`w:moveTo` or `w:moveFrom`) of a paragraph's own mark properties. */
function movedMarkOf(paragraph: OoxmlNode): OoxmlElement | undefined {
  const properties = childrenOf(paragraph).find((child) => child.kind === 'paragraphProperties');
  const markRun = childrenOf(properties).find((child) => isWml(child, 'rPr'));
  return childrenOf(markRun).find(
    (child): child is OoxmlElement => isWml(child, 'moveTo') || isWml(child, 'moveFrom')
  );
}

const attributeOf = (node: OoxmlElement, localName: string): string | undefined =>
  node.attributes.find((attribute) => attribute.localName === localName)?.value;

/**
 * The end of the arrived range that `rows` hold whole, when they are the destination rows of a
 * move `author` proposed: every paragraph carries the author's `w:moveTo` mark, the first one
 * opens the range, and its end follows the last row (inside the table, or after it). Moving such
 * rows again moves the proposal, as other DOCX applications do: the source rows stay, and the
 * range end goes along with the rows.
 */
export function arrivedRangeEnd(
  part: OoxmlPart,
  table: OoxmlTableNode,
  rows: readonly OoxmlTableRowNode[],
  author: string
): OoxmlElement | null {
  const paragraphs: readonly OoxmlNode[] = rows.flatMap((row): OoxmlNode[] =>
    row.children
      .filter((cell) => cell.kind === 'tableCell')
      .flatMap((cell) => childrenOf(cell).filter((block) => !isWml(block, 'tcPr')))
  );
  if (paragraphs.length === 0) return null;
  for (const block of paragraphs) {
    if (block.kind !== 'paragraph') return null;
    const mark = movedMarkOf(block);
    if (!mark || mark.localName !== 'moveTo' || attributeOf(mark, 'author') !== author) return null;
  }
  const start = childrenOf(paragraphs[0]).find((child) => child.kind === 'moveToRangeStart') as
    OoxmlElement | undefined;
  const id = start && attributeOf(start, 'id');
  if (id === undefined) return null;
  const after = (siblings: readonly OoxmlNode[], from: number): OoxmlElement | null => {
    for (const sibling of siblings.slice(from + 1)) {
      if (sibling.kind === 'moveToRangeEnd' && attributeOf(sibling as OoxmlElement, 'id') === id)
        return sibling as OoxmlElement;
      if (sibling.kind === 'tableRow' || sibling.kind === 'paragraph' || sibling.kind === 'table')
        return null;
    }
    return null;
  };
  const last = table.children.findIndex((child) => child.id === rows[rows.length - 1]!.id);
  if (last === -1) return null;
  if (table.children.slice(last + 1).some((child) => child.kind === 'tableRow'))
    return after(table.children, last);
  const parent = parentNodeOf(part, table.id);
  return (
    after(table.children, last) ??
    (parent
      ? after(
          parent.children,
          parent.children.findIndex((c) => c.id === table.id)
        )
      : null)
  );
}

/** Edits that put `end` right after `lastRowId` in `tableId` again, after the rows moved. */
export function followingRangeEnd(
  end: OoxmlElement,
  tableId: () => string,
  lastRowId: string,
  options: EditOptions | undefined
): Edit[] {
  return [
    (current) => removeNode(current, end.id, options),
    (current) => placeRangeEnd(current, tableId(), lastRowId, end, options),
  ];
}
