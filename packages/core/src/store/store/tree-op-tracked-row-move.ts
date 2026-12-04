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
//
// Another author's pending insertion (`w:ins`, `CT_RunTrackChange`, 17.13.5.18) stays in the
// source copy, inside its `w:moveFrom` wrapper. At the destination its text is plain moved text.
// So rejecting the insertion takes the text out of the source copy only, and accepting the move
// keeps the text, as other DOCX applications do. Another author's formatting change
// (`w:rPrChange`, `CT_RPrChange`, 17.13.5.31) stays in both copies.

import {
  findNode,
  insertChildren,
  parentNodeOf,
  removeNode,
  replaceNode,
  type EditOptions,
  type OoxmlEditResult,
} from '../package/ooxml-edit.ts';
import { W14_NAMESPACE_URI, WML_NAMESPACE_URI } from '../package/ooxml-shared.ts';
import type {
  OoxmlElement,
  OoxmlNode,
  OoxmlPart,
  OoxmlTableNode,
  OoxmlTableRowNode,
} from '../package/ooxml-tree.ts';
import { usedParaIds, w14PrefixInScopeAt, withFreshParaIds } from '../package/para-id.ts';
import { controlIdMinter } from './building-block-identities.ts';
import { namedMoveRanges } from './revision-named-move-ranges.ts';
import { cloneWithNewIds } from './tree-op-nodes.ts';
import { build, revisionAttributes } from './tree-op-tracked-builders.ts';
import {
  attributeOf,
  childrenOf,
  isWml,
  stampedRows,
  type Half,
} from './tree-op-tracked-row-stamp.ts';
import type { RevisionAttributionInput } from './tree-op-types.ts';

type Edit = (current: OoxmlPart) => OoxmlEditResult;

const invariant = (nodeId: string): OoxmlEditResult => ({
  ok: false,
  issues: [{ code: 'known-node-invariant', path: nodeId, nodeId }],
});

/** The copy's block content controls with control ids (`w:sdtPr/w:id`) of their own. */
function withFreshControlIds<T extends OoxmlNode>(
  node: T,
  mint: () => string | null,
  parent = ''
): T | null {
  if (node.kind === 'textValue') return node;
  let attributes = node.attributes;
  if (parent === 'sdtPr' && node.localName === 'id' && node.namespaceUri === WML_NAMESPACE_URI) {
    const id = mint();
    if (id === null) return null;
    attributes = attributes.map((attribute) =>
      attribute.localName === 'val' ? { ...attribute, value: id } : attribute
    );
  }
  const children: OoxmlNode[] = [];
  for (const child of node.children) {
    const fresh = withFreshControlIds(child, mint, node.localName);
    if (fresh === null) return null;
    children.push(fresh);
  }
  return { ...node, attributes, children } as T;
}

/** A move name no named range of the part uses, from the range start's revision id. */
function freshMoveName(part: OoxmlPart, seed: string): string {
  const used = new Set(namedMoveRanges(part.root).keys());
  let name = `move${seed}`;
  for (let suffix = 1; used.has(name); suffix += 1) name = `move${seed}_${suffix}`;
  return name;
}

function rangeMarkers(
  half: 'moveFrom' | 'moveTo',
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

/** Revisions the copy keeps from the source row: each takes a revision id of its own. */
const KEPT_REVISIONS: ReadonlySet<string> = new Set(['ins', 'rPrChange']);

function withFreshRevisionIds<T extends OoxmlNode>(node: T, revisionIds: () => string): T {
  if (node.kind === 'textValue') return node;
  const children = node.children.map((child) => withFreshRevisionIds(child, revisionIds));
  const renumber = node.namespaceUri === WML_NAMESPACE_URI && KEPT_REVISIONS.has(node.localName);
  const changed = children.some((child, index) => child !== node.children[index]);
  if (!renumber && !changed) return node;
  const attributes = renumber
    ? node.attributes.map((attribute) =>
        attribute.namespaceUri === WML_NAMESPACE_URI && attribute.localName === 'id'
          ? { ...attribute, value: revisionIds() }
          : attribute
      )
    : node.attributes;
  return { ...node, attributes, children } as T;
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
  /** The source rows: copies with fresh ids, in table order. */
  readonly copies: readonly OoxmlTableRowNode[];
  /** Closes the moved-away range; place it after the last copy. `null` in the replaced form. */
  readonly fromEnd: OoxmlElement | null;
  /** Closes the arrived range; place it after the last moved row. `null` in the replaced form. */
  readonly toEnd: OoxmlElement | null;
  readonly created: readonly string[];
  /** Nodes of the moved rows that the arrived form drops, such as an unwrapped insertion. */
  readonly deleted: readonly string[];
  /** Rewrites one moved row, where it now stands, in the arrived form. */
  readonly markArrived: (rowId: string, options: EditOptions | undefined) => Edit;
}

/**
 * The form a tracked row move takes (`tree-op-row-move-tracking.ts`): moved (`w:moveFrom` and
 * `w:moveTo` halves), replaced (a deleted copy and inserted rows), or locked (a deleted copy and
 * untracked rows, inside the named move ranges).
 */
export type TrackedRowForm = 'moved' | 'replace' | 'locked';

const HALVES: Record<TrackedRowForm, readonly [Half, Half | null]> = {
  moved: ['moveFrom', 'moveTo'],
  replace: ['del', 'ins'],
  locked: ['del', null],
};

/**
 * The tracked form of moving `rows`. Every mark and wrapper takes its own revision id, and the
 * two range starts share one fresh move name. The rows hold no ids that a copy cannot repeat,
 * and no revisions but those the form handles (`trackingOf` refuses the others first). The
 * arrived rows' block content controls take control ids of their own, as other DOCX
 * applications write them.
 */
export function trackedRowMove(
  part: OoxmlPart,
  table: OoxmlTableNode,
  rows: readonly OoxmlTableRowNode[],
  revision: RevisionAttributionInput,
  ids: {
    readonly nextId: () => string;
    readonly revisionIds: () => string;
    readonly form?: TrackedRowForm;
  }
): TrackedRowMove | null {
  const { nextId, revisionIds } = ids;
  const [fromHalf, toHalf] = HALVES[ids.form ?? 'moved'];
  const ranged = ids.form !== 'replace';
  const toId = ranged ? revisionIds() : '';
  const name = ranged ? freshMoveName(part, toId) : '';
  const to = ranged ? rangeMarkers('moveTo', name, revision, nextId, toId) : null;
  const from = ranged ? rangeMarkers('moveFrom', name, revision, nextId, revisionIds()) : null;
  const w14 = w14PrefixInScopeAt(part, table);
  const used = new Set(usedParaIds(part.root));
  const counter = { value: 0 };
  const sources = rows.map(
    (row) =>
      withFreshParaIds(
        withoutRowIdentity(
          withFreshRevisionIds(cloneWithNewIds(row, nextId) as OoxmlTableRowNode, revisionIds)
        ),
        used,
        `${row.id}:moved-from`,
        counter,
        w14
      ) as OoxmlTableRowNode
  );
  const copies = stampedRows(
    sources,
    { half: fromHalf, revision, nextId, revisionIds },
    from?.start ?? null
  );
  const dropped: string[] = [];
  const stamped = stampedRows(
    rows,
    { half: toHalf, revision, nextId, revisionIds, dropped },
    to?.start ?? null
  );
  const controlIds = rows.some(holdsControl) ? controlIdMinter(part) : null;
  const marked = controlIds ? stamped.map((row) => withFreshControlIds(row, controlIds)) : stamped;
  if (marked.some((row) => row === null)) return null;
  const arrived = new Map((marked as OoxmlTableRowNode[]).map((row) => [row.id, row]));
  return {
    copies,
    fromEnd: from?.end ?? null,
    toEnd: to?.end ?? null,
    created: [
      ...copies.flatMap(subtreeIds),
      ...(from && to ? [from.end.id, to.end.id] : []),
      ...[...arrived.values()].flatMap((row) => newIdsIn(row, part)),
    ],
    deleted: dropped,
    markArrived: (rowId, options) => (current) =>
      replaceNode(current, rowId, arrived.get(rowId) ?? findNode(current, rowId)!, options),
  };
}

const holdsControl = (node: OoxmlNode): boolean =>
  node.kind !== 'textValue' && (node.kind === 'contentControl' || node.children.some(holdsControl));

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
  // Paragraphs, also inside block content controls; their tags and move markers mark nothing.
  const blocks = (container: OoxmlNode): OoxmlNode[] =>
    childrenOf(container).flatMap((block): OoxmlNode[] => {
      if (block.kind === 'contentControl')
        return childrenOf(block)
          .filter((part) => part.kind === 'contentControlContent')
          .flatMap(blocks);
      const localName = block.kind === 'textValue' ? '' : block.localName;
      const marker =
        block.kind === 'moveToRangeStart' ||
        localName === 'tcPr' ||
        /^customXmlMove(?:From|To)Range(?:Start|End)$/.test(localName);
      return marker ? [] : [block];
    });
  const paragraphs: readonly OoxmlNode[] = rows.flatMap((row): OoxmlNode[] =>
    row.children.filter((cell) => cell.kind === 'tableCell').flatMap(blocks)
  );
  if (paragraphs.length === 0) return null;
  for (const block of paragraphs) {
    if (block.kind !== 'paragraph') return null;
    const mark = movedMarkOf(block);
    if (!mark || mark.localName !== 'moveTo' || attributeOf(mark, 'author') !== author) return null;
  }
  // The range opens in the first paragraph, or before a content control that comes first.
  const firstCell = rows[0]!.children.find((cell) => cell.kind === 'tableCell');
  const start = [...childrenOf(firstCell), ...childrenOf(paragraphs[0])].find(
    (child) => child.kind === 'moveToRangeStart'
  ) as OoxmlElement | undefined;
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
