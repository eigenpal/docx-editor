// Read the body story once per immutable part. Permission markers are part
// of the file, never user identities or grants from the host application.
import { columnRange, type BookmarkGrids, type ColumnRange } from '../package/bookmark-columns.ts';
import { readOmitsElements } from '../package/ooxml-read-metadata.ts';
import {
  MAX_INLINE_CONTAINER_DEPTH,
  WML_NAMESPACE_URI,
  isInlineRunContainer,
} from '../package/ooxml-shared.ts';
import type {
  OoxmlElement,
  OoxmlNode,
  OoxmlParagraphNode,
  OoxmlPart,
} from '../package/ooxml-tree.ts';
import { DESCENDANT_ID, FIELD, paragraphContentFlags } from '../package/paragraph-content-flags.ts';
import { MAX_XML_DEPTH } from '../package/xml-reader.ts';
import { carriedFieldDepth } from './cross-paragraph-field.ts';
import { validPermissionGrid } from './editing-range-grid.ts';
import { columnGrantHasText, includedCell, type ColumnGrant } from './editing-range-columns.ts';
import { MAX_TABLE_COLUMNS } from './table-constraints.ts';
import { createRecentRootCache } from './recent-root-cache.ts';
import { carriesRevisionId } from './tree-op-revision-ids.ts';
import { paragraphOffsetIndex } from './tree-op-segments.ts';
import { wmlAttributeValue as attr } from './tree-op-table-shared.ts';

// Keep endpoints as paragraph indexes. A grant across a long story needs
// two positions, not a copy of every paragraph between them.
interface Edge {
  readonly marker: OoxmlElement;
  readonly index: number;
  readonly offset?: number;
}
interface Grant {
  readonly first: Edge;
  readonly last: Edge;
  readonly columns?: ColumnRange;
}
interface InlineEdges {
  readonly first: OoxmlElement;
  last: OoxmlElement;
}
interface RangeIndex {
  readonly hasFields: boolean;
  readonly edges: ReadonlyMap<string, ReadonlyMap<number, InlineEdges>>;
  readonly positions: ReadonlyMap<string, number>;
  readonly paragraphs: readonly OoxmlParagraphNode[];
  readonly grants: readonly Grant[];
  lastQuery?: {
    readonly position: number;
    readonly from: number;
    readonly to: number;
    readonly result: TextGrant | undefined;
  };
  enabled?: boolean;
}
const empty: RangeIndex = {
  hasFields: false,
  edges: new Map(),
  positions: new Map(),
  paragraphs: [],
  grants: [],
  enabled: false,
};
const recent = createRecentRootCache<RangeIndex>(4);
const MAX_MARKERS = 20_000;

function customXml(node: OoxmlElement) {
  return node.namespaceUri === WML_NAMESPACE_URI && node.localName === 'customXml';
}

// w:permStart/@w:colFirst and @w:colLast (CT_PermStart, §17.13.7.2)
// are zero-based indices. Only spans and skips use the grid reader's digit limit.
function permissionColumn(raw: string | undefined) {
  if (!raw || !/^[ \t\r\n]*[+-]?\d+[ \t\r\n]*$/.test(raw)) return null;
  const index = Number(raw);
  return index >= 0 && index < MAX_TABLE_COLUMNS ? index : null;
}

// w:permStart (CT_PermStart) and w:permEnd (CT_Perm), ECMA-376 Part 1
// §§17.13.7.2 and 17.13.7.1. w:id is a string. Both ends must be unique,
// in order, and in the same story. A malformed pair never grants an edit.
function scan(part: OoxmlPart): RangeIndex {
  if (part.root.kind !== 'document' || readOmitsElements(part.root, ['permStart'])) return empty;
  const body = part.root.children.find((node) => node.kind === 'body');
  if (!body || body.kind !== 'body') return empty;
  const paragraphs: OoxmlParagraphNode[] = [];
  const positions = new Map<string, number>();
  const edges = new Map<string, Map<number, InlineEdges>>();
  const pairs = new Map<string, { first: Edge; last?: Edge } | null>();
  let count = 0;
  let overflow = false;
  let hasFields = false;

  // A block start belongs to the next paragraph and an end to the previous
  // one. w:displacedByCustomXml (ST_DisplacedByCustomXml, §17.18.13)
  // orders a marker relative to an adjacent XML tag at this same text edge.
  type Location = 'block' | OoxmlParagraphNode | null;
  function marker(node: OoxmlElement, location: Location) {
    if (++count > MAX_MARKERS) {
      overflow = true;
      return;
    }
    const id = attr(node, 'id');
    if (!id) return;
    const start = node.localName === 'permStart';
    const prior = pairs.get(id);
    const displaced = attr(node, 'displacedByCustomXml');
    if (
      !location ||
      (displaced !== undefined && displaced !== 'prev' && displaced !== 'next') ||
      (start ? prior !== undefined : !prior || !!prior.last)
    ) {
      pairs.set(id, null);
      return;
    }
    const inline = location !== 'block';
    const offset = inline ? paragraphOffsetIndex(location).spanOf(node)?.start : undefined;
    if (inline && offset === undefined) {
      pairs.set(id, null);
      return;
    }
    const index = paragraphs.length - (inline || !start ? 1 : 0);
    if (location !== 'block' && offset !== undefined) {
      // Keep the first and last marker at a shared offset in source order.
      // Other users' ranges must stay on their original side of a replacement.
      let inlineEdges = edges.get(location.id);
      if (!inlineEdges) edges.set(location.id, (inlineEdges = new Map()));
      const existing = inlineEdges.get(offset);
      if (existing) existing.last = node;
      else inlineEdges.set(offset, { first: node, last: node });
    }
    const edge: Edge = { marker: node, index, ...(offset === undefined ? {} : { offset }) };
    if (start) pairs.set(id, { first: edge });
    else if (prior) prior.last = edge;
  }

  function visit(node: OoxmlNode, parent: Location, depth: number) {
    if (overflow || node.kind === 'textValue') return;
    if (depth > MAX_XML_DEPTH) {
      overflow = true;
      return;
    }
    if (
      node.namespaceUri === WML_NAMESPACE_URI &&
      (node.localName === 'permStart' || node.localName === 'permEnd')
    ) {
      marker(node, node.children.length === 0 ? parent : null);
      return;
    }
    if (node.localName === 'fldChar' && node.namespaceUri === WML_NAMESPACE_URI) hasFields = true;
    let next: Location = null;
    if (node.kind === 'paragraph') {
      if (parent === 'block') {
        positions.set(node.id, paragraphs.length);
        paragraphs.push(node);
        next = node;
      }
      const flags = paragraphContentFlags(node);
      if (flags & FIELD) hasFields = true;
      if (!(flags & DESCENDANT_ID)) return;
    } else if (
      parent === 'block' &&
      (node.kind === 'table' ||
        node.kind === 'tableRow' ||
        node.kind === 'tableCell' ||
        customXml(node))
    ) {
      next = 'block';
    } else if (parent && parent !== 'block' && customXml(node) && isInlineRunContainer(node)) {
      next = parent;
    }
    // Count duplicate ids even under an unsupported wrapper. Such a marker
    // must not open a grant in a drawing, control, or another story.
    for (const child of node.children) visit(child, next, depth + 1);
  }
  for (const node of body.children) visit(node, 'block', 0);
  if (overflow) return empty;
  const grants: Grant[] = [];
  const grids: BookmarkGrids = new Map();
  const validGrids = new Map<ColumnRange['table'], boolean>();
  for (const pair of pairs.values()) {
    if (!pair?.last) continue;
    const { first, last } = pair;
    const start = paragraphs[first.index],
      end = paragraphs[last.index];
    if (!start || !end || last.index < first.index) continue;
    if (first.index === last.index && (first.offset ?? 0) > (last.offset ?? Infinity)) continue;
    // w:ed overrides w:edGrp (ST_EdGrp, §17.18.21). A displayed author
    // name never proves membership in a named account or group.
    const node = first.marker;
    if (attr(node, 'ed') !== undefined || attr(node, 'edGrp') !== 'everyone') continue;
    if (attr(node, 'colFirst') === undefined && attr(node, 'colLast') === undefined) {
      grants.push({ first, last });
      continue;
    }
    // Both inclusive grid limits are ST_DecimalNumber (§17.18.10).
    // An unresolved or incomplete column grant must never become linear.
    const left = permissionColumn(attr(node, 'colFirst'));
    const right = permissionColumn(attr(node, 'colLast'));
    if (left === null || right === null || left > right) continue;
    const columns = columnRange(
      part,
      {
        startNodeId: node.id,
        endNodeId: last.marker.id,
        start: { paragraphId: start.id, offset: first.offset ?? 0 },
        end: { paragraphId: end.id, offset: last.offset ?? paragraphOffsetIndex(end).length },
      },
      { first: left, last: right },
      grids
    );
    if (!columns) continue;
    const { table } = columns;
    let valid = validGrids.get(table);
    if (valid === undefined) {
      valid = validPermissionGrid(part, table);
      validGrids.set(table, valid);
    }
    if (valid) grants.push({ first, last, columns });
  }
  return grants.length ? { grants, positions, paragraphs, edges, hasFields } : empty;
}

function indexOf(part: OoxmlPart) {
  const prior = recent.get(part.root);
  if (prior) return prior;
  const index = scan(part);
  recent.set(part.root, index);
  return index;
}

// Do not open an editing surface if every interval contains only
// unsupported content. Bound the total work for overlapping table grants.
function hasEditableText(part: OoxmlPart, index: RangeIndex) {
  // Opening markers are in story order. Linear grants share their entire
  // overlap, so each paragraph needs at most one eligibility test.
  let next = 0;
  const tables = new Map<ColumnRange['table'], ColumnGrant[]>();
  for (const { first, last, columns } of index.grants) {
    if (columns) {
      const group = tables.get(columns.table) ?? [];
      group.push({ from: first.index, to: last.index, columns });
      tables.set(columns.table, group);
      continue;
    }
    next = Math.max(next, first.index);
    for (; next <= last.index; next++) {
      if (supportsText(part, index, index.paragraphs[next]!)) return true;
    }
  }
  for (const grants of tables.values()) {
    if (
      columnGrantHasText(part, index.paragraphs, grants, (paragraph) =>
        supportsText(part, index, paragraph)
      )
    )
      return true;
  }
  return false;
}

export function hasEditingRange(part: OoxmlPart) {
  const index = indexOf(part);
  return (index.enabled ??= hasEditableText(part, index));
}

// Read both boundaries before the delete collapses them to one offset.
export function replacementEdges(part: OoxmlPart, id: string, from: number, to: number) {
  const edges = indexOf(part).edges.get(id);
  return { after: edges?.get(from)?.last, before: edges?.get(to)?.first };
}

export interface TextGrant {
  readonly markerId: string;
  readonly start: number;
  readonly end: number;
  readonly opening?: OoxmlElement;
  readonly closing?: OoxmlElement;
}

export function editingRange(
  part: OoxmlPart,
  paragraphId: string,
  from: number,
  to: number,
  markerId?: string
): TextGrant | undefined {
  const index = indexOf(part);
  if (!(index.enabled ??= hasEditableText(part, index))) return;
  const position = index.positions.get(paragraphId);
  if (
    position === undefined ||
    !Number.isInteger(from) ||
    !Number.isInteger(to) ||
    from < 0 ||
    from > to
  )
    return;
  if (markerId !== undefined) return allowedText(part, index, position, from, to, markerId);
  const last = index.lastQuery;
  if (last && last.position === position && last.from === from && last.to === to)
    return last.result;
  const result = allowedText(part, index, position, from, to);
  index.lastQuery = { position, from, to, result };
  return result;
}

function allowedText(
  part: OoxmlPart,
  index: RangeIndex,
  position: number,
  from: number,
  to: number,
  markerId?: string
): TextGrant | undefined {
  const paragraph = index.paragraphs[position]!;
  if (!supportsText(part, index, paragraph)) return;
  const length = paragraphOffsetIndex(paragraph).length;
  if (to > length) return;
  for (const { first, last, columns } of index.grants) {
    // Pair insertion order is opening marker order.
    if (position < first.index) break;
    if (position > last.index || (markerId !== undefined && markerId !== first.marker.id)) continue;
    const opens = position === first.index && first.offset !== undefined;
    const closes = position === last.index && last.offset !== undefined;
    const start = opens ? first.offset! : 0;
    const end = closes ? last.offset! : length;
    if (from < start || to > end || (columns && !includedCell(part, paragraph.id, columns)))
      continue;
    return Object.freeze({
      markerId: first.marker.id,
      start,
      end,
      ...(opens && { opening: first.marker }),
      ...(closes && { closing: last.marker }),
    });
  }
}

// Overlapping grants can name the same large paragraph. Test its
// immutable children only once, without retaining its ancestors.
const eligible = new WeakMap<OoxmlParagraphNode, boolean>();
function supportsText(part: OoxmlPart, index: RangeIndex, paragraph: OoxmlParagraphNode): boolean {
  // w:fldChar (CT_FldChar, §17.16.18) can open a complex field in an
  // earlier paragraph. Only the local property check belongs in the memo.
  if (index.hasFields && carriedFieldDepth(part, paragraph.id)) return false;
  const prior = eligible.get(paragraph);
  if (prior !== undefined) return prior;
  const value = plainPermissionText(paragraph);
  eligible.set(paragraph, value);
  return value;
}

// w:pPrChange (CT_PPrChange, §17.13.5.29), w:rPrChange (CT_ParaRPrChange
// and CT_RPrChange, §§17.13.5.30–31) and paragraph mark revisions inside
// w:pPr/w:rPr (CT_ParaRPr, §17.3.1.29) also need revision-aware edits.
function unrevisedProperties(node: OoxmlNode, depth = 0): boolean {
  if (depth > MAX_XML_DEPTH || carriesRevisionId(node)) return false;
  return (
    node.kind === 'textValue' ||
    node.children.every((child) => unrevisedProperties(child, depth + 1))
  );
}

// w:p (CT_P, §17.3.1.22) and w:pPr (CT_PPr, §17.3.1.26) can enclose
// w:r (CT_R, §17.3.2.25), w:rPr (CT_RPr, §17.3.2.28), w:t (CT_Text,
// §17.3.3.31) and w:softHyphen or w:noBreakHyphen (CT_Empty, §§17.3.3.29,
// 17.3.3.18). w:customXml can wrap runs or blocks (CT_CustomXmlRun,
// CT_CustomXmlBlock, §§17.5.1.3, 17.5.1.6).
// Only ordinary text participates. A field, control, object, or tracked
// revision can change more than the selected characters. Its normal edit
// policy cannot be replaced with a position check.
function plainPermissionText(node: OoxmlElement, depth = 0): boolean {
  if (depth >= MAX_INLINE_CONTAINER_DEPTH) return false;
  return node.children.every((child) => {
    if (child.kind === 'textValue' || child.namespaceUri !== WML_NAMESPACE_URI) return false;
    if (child.kind === 'paragraphProperties') return unrevisedProperties(child);
    if (child.kind === 'run')
      return child.children.every(
        (item) =>
          (item.kind === 'runProperties' && unrevisedProperties(item)) ||
          item.kind === 'text' ||
          (item.namespaceUri === WML_NAMESPACE_URI &&
            (item.localName === 'softHyphen' || item.localName === 'noBreakHyphen'))
      );
    if (customXml(child))
      return isInlineRunContainer(child) && plainPermissionText(child, depth + 1);
    return (
      child.kind === 'bookmarkStart' ||
      child.kind === 'bookmarkEnd' ||
      child.localName === 'customXmlPr' ||
      child.localName === 'proofErr' ||
      child.localName === 'permStart' ||
      child.localName === 'permEnd'
    );
  });
}
