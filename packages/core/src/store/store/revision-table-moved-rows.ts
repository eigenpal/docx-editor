// Table rows moved as a tracked change.
//
// A tracked row move in the moved-paragraph form has no row marker (`w:trPr/w:ins` or
// `w:trPr/w:del`, 17.13.5.17 and 17.13.5.12). Each paragraph of the moved row carries a moved
// paragraph mark instead: `w:pPr/w:rPr/w:moveFrom` at the source and `w:pPr/w:rPr/w:moveTo` at
// the destination (`CT_TrackChange`, 17.13.5.21 and 17.13.5.26). The run content sits in
// `w:moveFrom` and `w:moveTo` (`CT_RunTrackChange`, 17.13.5.22 and 17.13.5.25), and one named
// move container (`CT_MoveBookmark`: `w:moveFromRangeStart`, 17.13.5.24, and
// `w:moveToRangeStart`, 17.13.5.28) spans the rows (`w:tr`, `CT_Row`, 17.4.78). At a table edge
// the destination rows form a table of their own (`w:tbl`, 17.4.37).
//
// Accepting the move removes the source rows, and rejecting it removes the destination rows. A
// table left with no rows goes too. One decision on any part of the move decides all of it.

import {
  WML_NAMESPACE_URI,
  type OoxmlElement,
  type OoxmlNode,
  type OoxmlPart,
} from '../package/ooxml-tree.ts';
import { isInertMarker } from './revision-marker-content.ts';
import { namedMoveRanges } from './revision-named-move-ranges.ts';
import { holdsNoLiveText } from './revision-paragraph-merge.ts';
import { tableChildren } from './revision-table-children.ts';
import type { RevisionSite } from './tree-op-revisions.ts';

type Direction = 'moveFrom' | 'moveTo';

/** One row whose every paragraph mark records the same half of a move. */
interface MovedRow {
  readonly row: OoxmlElement;
  readonly direction: Direction;
  /** The moved paragraph mark sites, one per paragraph of the row. */
  readonly marks: readonly string[];
  /** The move wrappers of the row's direction. */
  readonly wrappers: readonly string[];
  /** The other inline children of the row's paragraphs, which a decision can keep. */
  readonly rest: readonly OoxmlNode[];
  /**
   * The innermost open move range of the row's direction at the end of each paragraph. One name
   * means the row belongs to that move. Ranges of two moves can overlap after concurrent
   * reorders, so the innermost range of the row's own half names it.
   */
  readonly names: ReadonlySet<string>;
}

const wmlAttribute = (node: OoxmlElement, name: string): string | undefined =>
  node.attributes.find(
    (attribute) => attribute.namespaceUri === WML_NAMESPACE_URI && attribute.localName === name
  )?.value;

/** The moved mark of a paragraph, when its mark properties carry exactly one. */
export function movedMarkOf(paragraph: OoxmlElement): OoxmlElement | null {
  let found: OoxmlElement | null = null;
  for (const properties of paragraph.children) {
    if (properties.kind === 'textValue' || properties.localName !== 'pPr') continue;
    for (const run of properties.children) {
      if (run.kind === 'textValue' || run.localName !== 'rPr') continue;
      for (const mark of run.children) {
        if (mark.kind === 'textValue' || mark.namespaceUri !== WML_NAMESPACE_URI) continue;
        if (mark.localName !== 'moveFrom' && mark.localName !== 'moveTo') continue;
        if (found) return null;
        found = mark;
      }
    }
  }
  return found;
}

/** Whether any of `sites` is a moved paragraph mark, the only shape a moved row can have. */
const holdsMovedMark = (sites: readonly RevisionSite[], direction?: Direction): boolean =>
  sites.some(
    (site) =>
      site.paragraphMark &&
      (direction === undefined
        ? site.node.localName === 'moveFrom' || site.node.localName === 'moveTo'
        : site.node.localName === direction)
  );

/** The innermost open move range of each half at the end of a paragraph. */
interface InnermostNames {
  readonly moveFrom: string | undefined;
  readonly moveTo: string | undefined;
}

/**
 * A tracked row move in the locked form (`tree-op-row-move-tracking.ts`): untracked rows inside
 * the arrived range, and rows with a row deletion (`w:trPr/w:del`, 17.13.5.12) inside the
 * moved-away range of the same name. It records a move of rows whose block content control
 * locks its content, and a decision decides it as one move.
 */
export interface LockedRowMove {
  readonly name: string;
  readonly from: readonly OoxmlElement[];
  readonly to: readonly OoxmlElement[];
  /** The range starts (`CT_MoveBookmark`, 17.13.5.24 and 17.13.5.28) and their containers. */
  readonly fromStart: { readonly node: OoxmlElement; readonly parent: OoxmlElement };
  readonly toStart: { readonly node: OoxmlElement; readonly parent: OoxmlElement };
}

interface Walked {
  readonly rows: readonly MovedRow[];
  readonly locked: readonly LockedRowMove[];
}

const rowCache = new WeakMap<OoxmlNode, Walked>();

/** Every row of `root` that one half of a tracked move took away or brought in. */
function movedRows(root: OoxmlNode): readonly MovedRow[] {
  return walkMovedRows(root).rows;
}

/** Every tracked row move of `root` in the locked form. */
export function lockedRowMoves(root: OoxmlNode): readonly LockedRowMove[] {
  return walkMovedRows(root).locked;
}

/** A row with no tracked change of its own: no row marker and no moved paragraph mark. */
function untrackedRow(row: OoxmlElement): boolean {
  const marked = (node: OoxmlNode): boolean =>
    node.kind !== 'textValue' &&
    ((node.namespaceUri === WML_NAMESPACE_URI &&
      ['ins', 'del', 'moveFrom', 'moveTo', 'cellIns', 'cellDel'].includes(node.localName)) ||
      node.children.some(marked));
  return !marked(row);
}

const deletedRow = (row: OoxmlElement): boolean =>
  row.children.some(
    (child) =>
      child.kind !== 'textValue' &&
      child.localName === 'trPr' &&
      child.children.some((mark) => mark.kind !== 'textValue' && mark.localName === 'del')
  );

// Only a nested paragraph or row, or a change to the open ranges, affects
// this walk. A w:p (CT_P, §17.3.1.22) can contain thousands of unrelated
// formatting decisions. Remember its relevant branches in document order.
// Both range starts (CT_MoveBookmark, §§17.13.5.24, 17.13.5.28) and ends
// (CT_MarkupRange, §§17.13.5.23, 17.13.5.27) can sit inside wrappers.
const rowInputsByParagraph = new WeakMap<OoxmlElement, readonly OoxmlNode[]>();

function affectsMovedRows(node: OoxmlNode): boolean {
  return (
    node.kind !== 'textValue' &&
    (node.kind === 'paragraph' ||
      node.kind === 'tableRow' ||
      node.kind === 'moveFromRangeStart' ||
      node.kind === 'moveFromRangeEnd' ||
      node.kind === 'moveToRangeStart' ||
      node.kind === 'moveToRangeEnd' ||
      node.children.some(affectsMovedRows))
  );
}

function rowInputs(node: OoxmlElement): readonly OoxmlNode[] {
  if (node.kind !== 'paragraph') return node.children;
  let inputs = rowInputsByParagraph.get(node);
  if (!inputs) {
    inputs = node.children.filter(affectsMovedRows);
    rowInputsByParagraph.set(node, inputs);
  }
  return inputs;
}

function walkMovedRows(root: OoxmlNode): Walked {
  const cached = rowCache.get(root);
  if (cached) return cached;
  const rows: MovedRow[] = [];
  type Open = {
    name: string;
    id: string | undefined;
    end: string;
    node: OoxmlElement;
    parent: OoxmlElement;
  };
  const candidates = new Map<
    string,
    { from: OoxmlElement[]; to: OoxmlElement[]; starts: Open[] }
  >();
  // Move containers are siblings of what they cover, so the walk keeps the open names.
  const open: Open[] = [];
  const namesAtEnd = new Map<string, InnermostNames>();
  const visit = (node: OoxmlNode): void => {
    if (node.kind === 'textValue') return;
    for (const child of rowInputs(node)) {
      if (child.kind === 'textValue') continue;
      if (child.kind === 'moveFromRangeStart' || child.kind === 'moveToRangeStart') {
        const name = wmlAttribute(child, 'name');
        if (name !== undefined)
          open.push({
            name,
            id: wmlAttribute(child, 'id'),
            end: child.kind.replace('Start', 'End'),
            node: child,
            parent: node,
          });
        continue;
      }
      if (child.kind === 'moveFromRangeEnd' || child.kind === 'moveToRangeEnd') {
        const id = wmlAttribute(child, 'id');
        for (let at = open.length - 1; at >= 0; at -= 1)
          if (open[at]!.id === id && open[at]!.end === child.kind) {
            open.splice(at, 1);
            break;
          }
        continue;
      }
      const before = rows.length;
      visit(child);
      if (child.kind === 'paragraph') {
        const innermost = (end: string): string | undefined => {
          for (let at = open.length - 1; at >= 0; at -= 1)
            if (open[at]!.end === end) return open[at]!.name;
          return undefined;
        };
        namesAtEnd.set(child.id, {
          moveFrom: innermost('moveFromRangeEnd'),
          moveTo: innermost('moveToRangeEnd'),
        });
      }
      if (child.kind === 'tableRow') {
        const moved = movedRowOf(child, namesAtEnd);
        // The rows of a table nested in a moved row move with it: only the outer row counts.
        if (moved) rows.splice(before, rows.length - before, moved);
        else {
          // The range a locked-form row sits in is still open after the row: its end follows.
          const half = deletedRow(child)
            ? 'moveFromRangeEnd'
            : untrackedRow(child)
              ? 'moveToRangeEnd'
              : '';
          let range: Open | undefined;
          for (let at = open.length - 1; at >= 0 && half; at -= 1)
            if (open[at]!.end === half) {
              range = open[at];
              break;
            }
          if (range) {
            const entry = candidates.get(range.name) ?? { from: [], to: [], starts: [] };
            (half === 'moveFromRangeEnd' ? entry.from : entry.to).push(child);
            if (!entry.starts.includes(range)) entry.starts.push(range);
            candidates.set(range.name, entry);
          }
        }
      }
    }
  };
  visit(root);
  const movedNames = new Set(rows.flatMap((row) => [...row.names]));
  const locked: LockedRowMove[] = [];
  for (const [name, entry] of candidates) {
    const fromStart = entry.starts.find((start) => start.node.kind === 'moveFromRangeStart');
    const toStart = entry.starts.find((start) => start.node.kind === 'moveToRangeStart');
    if (movedNames.has(name) || entry.starts.length !== 2 || !fromStart || !toStart) continue;
    if (entry.from.length === 0 || entry.to.length === 0) continue;
    locked.push({
      name,
      from: entry.from,
      to: entry.to,
      fromStart: { node: fromStart.node, parent: fromStart.parent },
      toStart: { node: toStart.node, parent: toStart.parent },
    });
  }
  const walked = { rows, locked };
  rowCache.set(root, walked);
  return walked;
}

/** The sites inside `node`, in document order. */
function sitesUnder(node: OoxmlNode, siteIds: ReadonlySet<string>, out: string[]): string[] {
  if (node.kind === 'textValue') return out;
  if (siteIds.has(node.id)) out.push(node.id);
  for (const child of node.children) sitesUnder(child, siteIds, out);
  return out;
}

/** Whether `sites` can hold a locked-form row move: it has a range start site. */
const holdsRangeStart = (sites: readonly RevisionSite[]): boolean =>
  sites.some((site) => site.node.kind === 'moveToRangeStart');

/**
 * Each locked-form row move as one decision group: its two range starts and every change in its
 * moved-away rows (the row deletion and its deleted marks and text).
 */
function lockedRowGroups(root: OoxmlNode, siteIds: ReadonlySet<string>): string[][] {
  return lockedRowMoves(root).map((move) => [
    ...[move.toStart.node.id, move.fromStart.node.id].filter((id) => siteIds.has(id)),
    ...move.from.flatMap((row) => sitesUnder(row, siteIds, [])),
  ]);
}

/**
 * The markers a decision on locked-form row moves spends: the named range markers, and on
 * reject the custom XML deletion markers (`w:customXmlDelRangeStart`, 17.13.5.5, and its end)
 * of the restored rows. `chosen` holds the decided sites.
 */
export function lockedMoveMarkers(
  root: OoxmlNode,
  chosen: ReadonlySet<string>,
  action: 'accept' | 'reject',
  rangeMarkers: (name: string) => readonly OoxmlElement[]
): string[] {
  const ids: string[] = [];
  for (const move of lockedRowMoves(root)) {
    if (!chosen.has(move.toStart.node.id) && !chosen.has(move.fromStart.node.id)) continue;
    ids.push(...rangeMarkers(move.name).map((marker) => marker.id));
    if (action === 'reject')
      for (const row of move.from) {
        const collect = (node: OoxmlNode): void => {
          if (node.kind === 'textValue') return;
          if (
            node.namespaceUri === WML_NAMESPACE_URI &&
            /^customXmlDelRange(?:Start|End)$/.test(node.localName)
          )
            ids.push(node.id);
          node.children.forEach(collect);
        };
        collect(row);
      }
  }
  return ids;
}

/** Run containers whose runs a move wraps in place (see `tree-op-tracked-row-move.ts`). */
const holdsWrappers = (node: OoxmlNode): node is OoxmlElement =>
  node.kind === 'hyperlink' ||
  (node.kind !== 'textValue' &&
    node.namespaceUri === WML_NAMESPACE_URI &&
    (node.localName === 'smartTag' || node.localName === 'dir' || node.localName === 'bdo'));

/**
 * Custom XML markup revision boundaries: the starts and ends of `w:customXmlDel…`,
 * `w:customXmlIns…`, `w:customXmlMoveFrom…`, and `w:customXmlMoveTo…` (17.13.5.4 to
 * 17.13.5.11). The move pair sits around the tags of a block content control in a moved cell.
 * They mark positions only.
 */
const CUSTOM_XML_REVISION_MARKERS = new Set(
  ['Ins', 'Del', 'MoveFrom', 'MoveTo'].flatMap((family) => [
    `customXml${family}RangeStart`,
    `customXml${family}RangeEnd`,
  ])
);

/**
 * The blocks of a cell that a moved row's decision reads: paragraphs and nested tables, also
 * inside block content controls (`w:sdt`, `CT_SdtBlock`, 17.5.2.29; `w:sdtContent`,
 * `CT_SdtContentBlock`, 17.5.2.34). The control moves with its row, and its paragraphs carry
 * the moved marks. `null` stands for a block the row cannot hold as one half of a move.
 */
function* cellBlocks(container: OoxmlElement, depth = 0): Generator<OoxmlElement | null> {
  for (const block of container.children) {
    if (block.kind === 'textValue' || block.localName === 'tcPr' || isInertMarker(block)) continue;
    if (
      block.namespaceUri === WML_NAMESPACE_URI &&
      CUSTOM_XML_REVISION_MARKERS.has(block.localName)
    )
      continue;
    if (block.kind === 'contentControl') {
      if (depth >= MAX_CONTROL_DEPTH) {
        yield null;
        return;
      }
      for (const part of block.children) {
        if (part.kind === 'contentControlContent') yield* cellBlocks(part, depth + 1);
        else if (
          part.kind !== 'contentControlProperties' &&
          part.kind !== 'contentControlEndProperties'
        ) {
          yield null;
          return;
        }
      }
      continue;
    }
    yield block;
  }
}

/** Nested block content controls a moved cell may hold; deeper nesting is not a moved row. */
const MAX_CONTROL_DEPTH = 32;

function movedRowOf(
  row: OoxmlElement,
  namesAtEnd: ReadonlyMap<string, InnermostNames>
): MovedRow | null {
  const cells = tableChildren(row, 'tableCell');
  if (cells.length === 0) return null;
  let direction: Direction | null = null;
  const marks: string[] = [];
  const wrappers: string[] = [];
  const rest: OoxmlNode[] = [];
  const names = new Set<string>();
  /**
   * The moved marks and wrappers of a table nested in a moved cell. Its paragraphs move with the
   * row: a paragraph with a mark of the row's direction joins the row's decision, and one with
   * no mark is removed with the row. A mark of the other
   * direction means the row is not one half of a move.
   */
  const nested = (node: OoxmlNode): boolean => {
    if (node.kind === 'textValue') return true;
    if (node.kind !== 'paragraph') return node.children.every(nested);
    // Another tracked change keeps the row, as it does in the row's own paragraphs.
    for (const inline of node.children)
      if (inline.kind === 'revisionInsert' || inline.kind === 'revisionDelete') rest.push(inline);
    const mark = movedMarkOf(node);
    if (!mark) return true;
    if (direction !== null && mark.localName !== direction) return false;
    direction = mark.localName as Direction;
    marks.push(mark.id);
    const wrapperKind = direction === 'moveFrom' ? 'revisionMoveFrom' : 'revisionMoveTo';
    for (const inline of node.children) if (inline.kind === wrapperKind) wrappers.push(inline.id);
    return true;
  };
  for (const cell of cells) {
    let paragraphs = 0;
    for (const block of cellBlocks(cell)) {
      if (block === null) return null;
      if (block.kind === 'table') {
        if (!nested(block)) return null;
        continue;
      }
      if (block.kind !== 'paragraph') return null;
      const mark = movedMarkOf(block);
      if (!mark || (direction !== null && mark.localName !== direction)) return null;
      direction = mark.localName as Direction;
      marks.push(mark.id);
      paragraphs += 1;
      const name = namesAtEnd.get(block.id)?.[direction];
      // A paragraph outside any range of its half leaves the row with no single move.
      names.add(name ?? '');
      const wrapperKind = direction === 'moveFrom' ? 'revisionMoveFrom' : 'revisionMoveTo';
      // A hyperlink, `w:smartTag`, `w:dir`, or `w:bdo` holds its own wrappers.
      const collect = (inline: OoxmlNode): void => {
        if (inline.kind === wrapperKind) wrappers.push(inline.id);
        else if (holdsWrappers(inline)) inline.children.forEach(collect);
        else rest.push(inline);
      };
      for (const inline of block.children) if (inline.localName !== 'pPr') collect(inline);
    }
    if (paragraphs === 0) return null;
  }
  return direction ? { row, direction, marks, wrappers, rest, names } : null;
}

/**
 * The sites of each tracked row move, as one group per move name: every moved paragraph mark in
 * its rows and every move wrapper of the name. One decision on any of them decides the group.
 */
export function movedRowGroups(root: OoxmlNode, sites: readonly RevisionSite[]): string[][] {
  const siteIds = new Set(sites.map((site) => site.node.id));
  const locked = holdsRangeStart(sites)
    ? lockedRowGroups(root, siteIds).filter((group) => group.length > 1)
    : [];
  // A document with no moved paragraph mark has no moved row: skip the walk.
  if (!holdsMovedMark(sites)) return locked;
  const rows = movedRows(root);
  if (rows.length === 0) return locked;
  const byName = new Map<string, Set<string>>();
  for (const moved of rows) {
    if (moved.names.size !== 1 || moved.names.has('')) continue;
    const [name] = moved.names;
    const group = byName.get(name!) ?? new Set<string>();
    for (const id of [...moved.marks, ...moved.wrappers]) if (siteIds.has(id)) group.add(id);
    byName.set(name!, group);
  }
  if (byName.size === 0) return locked;
  // The wrappers of the name outside its rows, such as a half that is not a row, decide with it.
  for (const [name, range] of namedMoveRanges(root)) {
    const group = byName.get(name);
    if (group)
      for (const wrapper of range.wrappers) if (siteIds.has(wrapper.id)) group.add(wrapper.id);
  }
  return [
    ...[...byName.values()].filter((group) => group.size > 1).map((group) => [...group]),
    ...locked,
  ];
}

/** One half of a tracked row move: its rows, and the sites a review card of that half lists. */
export interface MovedRowHalf {
  readonly name: string;
  readonly direction: Direction;
  readonly rows: readonly OoxmlElement[];
  /** Moved paragraph marks, move wrappers, and range markers of this half that are sites. */
  readonly siteIds: ReadonlySet<string>;
  /** A half of a locked-form move: its range start is its one site. */
  readonly locked?: boolean;
}

/**
 * Each half of each tracked row move, in document order of its first row. A row move is two
 * revisions, one per half (`w:moveFrom` and `w:moveTo`, 17.13.5.21 to 17.13.5.28), so the
 * review queue lists one card for each half.
 */
export function movedRowHalves(root: OoxmlNode, sites: readonly RevisionSite[]): MovedRowHalf[] {
  const siteIds = new Set(sites.map((site) => site.node.id));
  const locked: MovedRowHalf[] = holdsRangeStart(sites)
    ? lockedRowMoves(root).flatMap((move) =>
        (
          [
            ['moveTo', move.to, move.toStart.node.id],
            ['moveFrom', move.from, move.fromStart.node.id],
          ] as const
        )
          .filter(([, , id]) => siteIds.has(id))
          .map(([direction, rows, id]) => ({
            name: move.name,
            direction,
            rows,
            siteIds: new Set([id]),
            locked: true,
          }))
      )
    : [];
  if (!holdsMovedMark(sites)) return locked;
  const rows = movedRows(root);
  if (rows.length === 0) return locked;
  const halves = new Map<
    string,
    { name: string; direction: Direction; rows: OoxmlElement[]; siteIds: Set<string> }
  >();
  for (const moved of rows) {
    if (moved.names.size !== 1 || moved.names.has('')) continue;
    const [name] = moved.names;
    const key = `${moved.direction}\u0000${name!}`;
    const half = halves.get(key) ?? {
      name: name!,
      direction: moved.direction,
      rows: [],
      siteIds: new Set<string>(),
    };
    half.rows.push(moved.row);
    for (const id of [...moved.marks, ...moved.wrappers]) if (siteIds.has(id)) half.siteIds.add(id);
    halves.set(key, half);
  }
  if (halves.size === 0) return [];
  for (const [name, range] of namedMoveRanges(root))
    for (const direction of ['moveFrom', 'moveTo'] as const) {
      const half = halves.get(`${direction}\u0000${name}`);
      if (!half) continue;
      const wrapperKind = direction === 'moveFrom' ? 'revisionMoveFrom' : 'revisionMoveTo';
      for (const wrapper of range.wrappers)
        if (wrapper.kind === wrapperKind && siteIds.has(wrapper.id)) half.siteIds.add(wrapper.id);
      for (const marker of range.markers)
        if (marker.kind === `${direction}RangeStart` && siteIds.has(marker.id))
          half.siteIds.add(marker.id);
    }
  return [...halves.values(), ...locked];
}

/**
 * Rows that a decision on `sites` leaves with no content of their own: accepting removes a source
 * row, rejecting removes a destination row. Each maps to the paragraph mark sites that remove it.
 * Content the decision keeps, such as an insertion that is accepted, keeps its row.
 */
export function emptiedMovedRows(
  part: OoxmlPart,
  sites: readonly RevisionSite[],
  action: 'accept' | 'reject'
): ReadonlyMap<string, readonly string[]> {
  const emptied = new Map<string, readonly string[]>();
  const removing: Direction = action === 'accept' ? 'moveFrom' : 'moveTo';
  const chosen = new Set(sites.filter((site) => !site.refused).map((site) => site.node.id));
  // Rejecting a locked-form move removes its untracked arrived rows; accepting it removes the
  // moved-away rows through their row deletion.
  if (action === 'reject' && holdsRangeStart(sites))
    for (const move of lockedRowMoves(part.root))
      if (chosen.has(move.toStart.node.id))
        for (const row of move.to) emptied.set(row.id, [move.toStart.node.id]);
  if (!holdsMovedMark(sites, removing)) return emptied;
  for (const moved of movedRows(part.root)) {
    if (moved.direction !== removing) continue;
    if (!moved.marks.every((id) => chosen.has(id))) continue;
    if (!moved.wrappers.every((id) => chosen.has(id))) continue;
    const keeps = moved.rest.some((node) =>
      action === 'accept'
        ? !holdsNoLiveText(node)
        : !(
            isInertMarker(node) ||
            (node.kind === 'revisionInsert' && chosen.has(node.id)) ||
            (node.kind === 'run' && node.children.every((child) => child.localName === 'rPr'))
          )
    );
    if (!keeps) emptied.set(moved.row.id, moved.marks);
  }
  return emptied;
}

/**
 * `matched` with the rest of each tracked row move it touches. A decision addressed to one change
 * of the move, such as one cell's text, decides the whole move, marks included.
 */
export function withMovedRowGroups(
  root: OoxmlNode,
  sites: readonly RevisionSite[],
  matched: RevisionSite[]
): RevisionSite[] {
  const groups = movedRowGroups(root, sites);
  if (groups.length === 0) return matched;
  const ids = new Set(matched.map((site) => site.node.id));
  let grew = false;
  for (const group of groups)
    if (group.some((id) => ids.has(id)))
      for (const id of group)
        if (!ids.has(id)) {
          ids.add(id);
          grew = true;
        }
  return grew ? sites.filter((site) => ids.has(site.node.id)) : matched;
}

/**
 * Insertions in the moved-away rows of each tracked row move that `chosen` decides: run content
 * (`w:ins`, 17.13.5.18), paragraph marks (17.13.5.20), and rows (`w:trPr/w:ins`, 17.13.5.17).
 * Rejecting the move accepts them: the rows come back as the move saw them.
 */
export function sourceRowInsertions(
  root: OoxmlNode,
  sites: readonly RevisionSite[],
  chosen: ReadonlySet<string>
): ReadonlySet<string> {
  const accepted = new Set<string>();
  if (!holdsMovedMark(sites, 'moveFrom')) return accepted;
  const rows = movedRows(root);
  // A move is decided when its arrived half is: a decision on its moved-away rows alone, such as
  // removing them with their row insertion, leaves the move's own decision open.
  const decided = new Set<string>();
  for (const moved of rows)
    if (
      moved.direction === 'moveTo' &&
      moved.names.size === 1 &&
      [...moved.marks, ...moved.wrappers].some((id) => chosen.has(id))
    )
      decided.add([...moved.names][0]!);
  if (decided.size === 0) return accepted;
  const insertions = new Set(
    sites
      .filter((site) => !site.refused && site.node.localName === 'ins')
      .map((site) => site.node.id)
  );
  for (const moved of rows)
    if (
      moved.direction === 'moveFrom' &&
      moved.names.size === 1 &&
      decided.has([...moved.names][0]!)
    )
      for (const id of sitesUnder(moved.row, insertions, [])) accepted.add(id);
  return accepted;
}

/** The arrived half of a tracked row move whose moved-away rows a rejection removes. */
export interface OrphanedArrival {
  /** The moved paragraph marks and move wrappers that become insertions of the move's author. */
  readonly retag: readonly string[];
  /** The move's named range markers, spent with it. */
  readonly name: string;
}

/**
 * Tracked row moves whose every moved-away row has its row insertion (`w:trPr/w:ins`) rejected
 * by `chosen`, while the arrived half is not decided. The rows go, and the arrived rows then
 * read as inserted by the move's author: each `w:moveTo` mark and wrapper
 * becomes `w:ins`.
 */
export function orphanedArrivals(
  root: OoxmlNode,
  sites: readonly RevisionSite[],
  chosen: ReadonlySet<string>
): readonly OrphanedArrival[] {
  if (!holdsMovedMark(sites, 'moveTo')) return [];
  const rowInsertions = new Map<string, string>();
  for (const site of sites)
    if (site.node.localName === 'ins' && site.parent?.localName === 'trPr')
      rowInsertions.set(site.parent.id, site.node.id);
  const byName = new Map<string, MovedRow[]>();
  for (const moved of movedRows(root)) {
    if (moved.names.size !== 1) continue;
    const name = [...moved.names][0]!;
    byName.set(name, [...(byName.get(name) ?? []), moved]);
  }
  const out: OrphanedArrival[] = [];
  for (const [name, group] of byName) {
    const from = group.filter((moved) => moved.direction === 'moveFrom');
    const to = group.filter((moved) => moved.direction === 'moveTo');
    if (from.length === 0 || to.length === 0) continue;
    if (to.some((moved) => [...moved.marks, ...moved.wrappers].some((id) => chosen.has(id))))
      continue;
    const rejected = from.every((moved) => {
      const trPr = moved.row.children.find(
        (child) => child.kind !== 'textValue' && child.localName === 'trPr'
      );
      const site = trPr && rowInsertions.get(trPr.id);
      return site !== undefined && chosen.has(site);
    });
    if (rejected)
      out.push({ name, retag: to.flatMap((moved) => [...moved.marks, ...moved.wrappers]) });
  }
  return out;
}

/** The range starts of each locked-form row move, as revision sites. */
export function lockedRowMoveSites(root: OoxmlNode): RevisionSite[] {
  return lockedRowMoves(root).flatMap((move) =>
    [move.toStart, move.fromStart].map(({ node, parent }) => ({
      node,
      parent,
      refused: false,
      paragraphMark: false,
      propertyChange: false,
      nesting: 0,
    }))
  );
}
