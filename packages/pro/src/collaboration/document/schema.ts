/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
import * as Y from 'yjs';
import type { CanonicalBinaryDescriptor } from '@docx-editor.dev/core/collaboration/replication';
import { holdsPendingUpdate, itemIdOf, mapEntry, pendingItems } from './yjs-items.ts';
import { rejectDangerousKey, rejectString } from './limits.ts';
import { asLogicalId, type LogicalId } from './identity.ts';

import {
  DOCUMENT_COLLABORATION_VERSIONS,
  documentCompatibilityFailure,
  type DocumentCollaborationVersions,
} from '../document-compatibility.ts';

export const PACKAGE_PROTOCOL_VERSION = DOCUMENT_COLLABORATION_VERSIONS.protocolVersion;
export const PACKAGE_SHARED_SCHEMA_VERSION = DOCUMENT_COLLABORATION_VERSIONS.sharedSchemaVersion;
export const PACKAGE_REPAIR_VERSION = DOCUMENT_COLLABORATION_VERSIONS.repairVersion;
export const PACKAGE_CANONICAL_MODEL_VERSION =
  DOCUMENT_COLLABORATION_VERSIONS.canonicalModelVersion;

/**
 * Holds the format fields. Every release reads it to accept or refuse a room, so its name
 * never changes (`readCollaborationFormatVersion`).
 */
export const PACKAGE_META_KEY = 'docx-package-meta-v1';

/**
 * Shared record of every seed transaction. More than one entry means two seeds merged: the
 * room is polluted. An EMPTY array is a legacy room, and is healthy.
 */
export const SEED_RECORDS_KEY = 'docx-collaboration-seeds-v1';

/** How many seed transactions a room records. Only the count matters; entries are remote. */
export const seedRecordCount = (ydoc: Y.Doc): number => ydoc.getArray(SEED_RECORDS_KEY).length;
/*
 * The other roots have short names. Yjs writes the root's name into every entry of a
 * root-level map, so a long name repeats once per node and once per attribute. Shared schema
 * version 6 shortened them; at version 5 these names made up about 18% of a room.
 */
export const PACKAGE_NODES_KEY = 'dx:n';
export const PACKAGE_PARTS_KEY = 'dx:p';
export const PACKAGE_RELS_KEY = 'dx:r';
export const PACKAGE_OVERRIDES_KEY = 'dx:o';
export const PACKAGE_DEFAULTS_KEY = 'dx:d';
export const PACKAGE_BINARIES_KEY = 'dx:x';
export const PACKAGE_NAMESPACES_KEY = 'dx:s';
export const PACKAGE_ATTRIBUTES_KEY = 'dx:a';
export const PACKAGE_BINDINGS_KEY = 'dx:b';

export const NODE_SHELL_FIELD = 's';
/** Immutable descriptor fallback for a container retained through creation undo. */
export const NODE_INITIAL_SHELL_FIELD = 'b';
export const NODE_TEXT_FIELD = 't';
/** Short for the same reason as the root names: every node record writes it. */
export const NODE_CHILDREN_FIELD = 'c';
export const NODE_DELETED_FIELD = 'deleted';
export const NODE_REPLACED_BY_FIELD = 'replacedBy';
/**
 * An empty paragraph join stores `<sequence>~<client:clock>` on the removed
 * paragraph. The character marks the boundary in the survivor. At the start
 * of an empty survivor, use `<sequence>~` alone. Successive joins share the
 * boundary even when part of an earlier paragraph has arrived. See
 * `empty-join-anchor.ts` (w:p, CT_P, ECMA-376 Part 1 §17.3.1.22).
 */
export const NODE_JOINED_AFTER_FIELD = 'joinedAfter';

/**
 * Whether a record change touches a field that decides whether the node shows, and where its
 * remaining content shows: its deletion, its survivor, or its join anchor.
 */
export function tombstoneFieldChanged(keys: ReadonlyMap<string, unknown>): boolean {
  return (
    keys.has(NODE_DELETED_FIELD) ||
    keys.has(NODE_REPLACED_BY_FIELD) ||
    keys.has(NODE_JOINED_AFTER_FIELD)
  );
}
/**
 * Set on a comment or note an undo took out of its part (`history-undone.ts`): no repair
 * gives it an edge back, and the redo that lists it again clears the mark.
 */
export const NODE_UNDONE_FIELD = 'undone';
/**
 * The run this run was split off from — the original run id a format split superseded.
 *
 * Written once by the peer that minted the run, so two peers splitting the same original
 * concurrently write it on their OWN (different) run records, never racing one shared
 * container. Both carry the same origin id, so materialize can group the concurrent splits
 * and keep one replica's runs deterministically, dropping the duplicated text (#581).
 * Internal shared state, never serialized to the `.docx`.
 */
export const NODE_SPLIT_FROM_FIELD = 'splitFrom';
/** Immutable ancestry survives undo when another author still owns descendant splits. */
export const NODE_SPLIT_LINEAGE_FIELD = 'splitLineage';
/** Source text when a run split, used to rebase a concurrent text edit onto its products. */
export const NODE_SPLIT_BASE_TEXT_FIELD = 'splitBaseText';

/** Node record fields whose change can change which split branches are reachable. */
export const SPLIT_BRANCH_FIELDS: ReadonlySet<string> = new Set([
  NODE_DELETED_FIELD,
  NODE_REPLACED_BY_FIELD,
  NODE_SPLIT_FROM_FIELD,
  NODE_SPLIT_LINEAGE_FIELD,
  NODE_CHILDREN_FIELD,
]);

/** Unit separator. XML names and NCName prefixes cannot hold this character. */
export const FIELD_SEP = '\u001f';

const EMPTY_NAMESPACE_ID = '-';

export const BOOTSTRAP_ORIGIN = Object.freeze({ kind: 'docx-package-bootstrap' });
export const JOURNAL_ORIGIN = Object.freeze({ kind: 'docx-package-journal' });

export type PackageSchemaVersions = DocumentCollaborationVersions;

export const PACKAGE_SCHEMA_VERSIONS: PackageSchemaVersions = DOCUMENT_COLLABORATION_VERSIONS;

export interface EncodedAttribute {
  readonly namespaceUri: string;
  readonly localName: string;
  readonly prefix?: string;
  readonly value: string;
}

export interface EncodedBinding {
  readonly prefix: string;
  readonly namespaceUri: string;
}

export interface ElementRecord {
  readonly logicalId: LogicalId;
  readonly kind: string;
  readonly namespaceUri: string;
  readonly localName: string;
  readonly prefix?: string;
  readonly attributes: readonly EncodedAttribute[];
  readonly bindings: readonly EncodedBinding[];
  readonly childIds: readonly LogicalId[];
}

export interface TextRecord {
  readonly logicalId: LogicalId;
  readonly kind: 'textValue';
  readonly value: string;
}

export type SharedRecord = ElementRecord | TextRecord;

export function isTextRecord(record: SharedRecord): record is TextRecord {
  return record.kind === 'textValue';
}

export function isElementRecord(record: SharedRecord): record is ElementRecord {
  return !isTextRecord(record);
}

export interface PartDirectoryEntry {
  readonly name: string;
  readonly id: string;
  readonly rootLogicalId: LogicalId;
  readonly contentType: string;
}

export interface EncodedRelationship {
  readonly ownerPart: string;
  readonly id: string;
  readonly type: string;
  readonly rawTarget: string;
  readonly targetMode: 'Internal' | 'External';
  readonly order: number;
  /** An undo took it out. It shows while content names it (`undone-resources.ts`). */
  readonly undone?: true;
}

export type RepairIssueCode =
  | 'duplicate-parent'
  | 'duplicate-child'
  | 'cycle'
  | 'self-child'
  | 'missing-node'
  | 'child-id-not-in-registry'
  | 'deleted-referenced'
  | 'orphan'
  | 'orphan-with-content'
  /** A part kept as one value whose value does not read (`opaque-parts.ts`). */
  | 'unreadable-part';

export interface RepairIssue {
  readonly code: RepairIssueCode;
  readonly logicalId?: LogicalId;
}

/**
 * Repair codes that mean shared state held content the materialized package does not.
 *
 * The rest of {@link RepairIssueCode} describes structure the materializer can drop without
 * losing anything a reader could have seen: `self-child`, `duplicate-child` and
 * `duplicate-parent` name a placement that was never possible in a tree, and a plain `orphan`
 * has no text, no children and no attributes. Those repair silently, which is correct.
 *
 * Three codes are deliberately absent, all because they are what healthy editing looks like:
 *
 * - `deleted-referenced` — a parent that still lists a tombstoned child is the ordinary shape
 *   of a concurrent delete, since the tombstone lands before the author's new child list
 *   reaches every replica.
 * - `orphan-with-content` — deleting a run unlinks it and leaves the record behind, so its text
 *   is unreferenced content by design. Measured, not assumed: including this code took every
 *   delete in `document-session.test.ts` to `error`, which stopped the remote apply and left
 *   the deletion unreplicated. A status that fires on every delete tells a reader nothing.
 * - `duplicate-parent` — two child arrays list one node because two peers relocated it, which
 *   is what `splitParagraph` and a paste do to every run after the caret. Each replica can only
 *   unlist the parent it saw, so the merged listing names both. The materializer answers it the
 *   one deterministic way — first preorder placement wins — and every replica walks the same
 *   shared state, so every replica reaches the same tree. Nothing leaves the document: the
 *   node is placed exactly once, and no tree could have held it twice. What the losing parent
 *   loses is a PLACEMENT, not content, and it is left as an empty element.
 *
 *   Measured, not assumed: escalating it stopped the remote apply on BOTH peers, so each kept
 *   its own local edit, the status stuck at `error`, and `gateOperations` refused every later
 *   keystroke. Two people pressing Enter in one paragraph took the room read-only and
 *   permanently split-brained — see `document-concurrent-relocation.test.ts`. The report itself
 *   stays in {@link RepairIssue}, so a caller that wants to count contests still can.
 *
 * The consequence is that the one loss shape which presents AS an orphan — content stranded by
 * a concurrent first-create of a part — is still not reported. Separating that from a deleted
 * run needs the tombstone to say which it was, so it waits on the same work as D15.
 *
 * What remains cannot arise from healthy editing: each one means a parent names a child this
 * replica cannot produce, so the document is short of something shared state says is there.
 */
const DROPPED_CONTENT_REPAIR_CODES: ReadonlySet<RepairIssueCode> = Object.freeze(
  new Set<RepairIssueCode>(['missing-node', 'child-id-not-in-registry', 'cycle', 'unreadable-part'])
);

/** Longest detail string built from an issue list. Enough for every distinct code twice over. */
const MAX_DROPPED_DETAIL_LENGTH = 200;

/**
 * Summarize the dropped-content issues in `issues`, or `null` when there are none.
 *
 * Counts by code rather than listing logical ids: an id means nothing to a reader, and one
 * malformed subtree can produce thousands of them.
 */
export function droppedContentDetail(issues: readonly RepairIssue[]): string | null {
  const counts = new Map<RepairIssueCode, number>();
  for (const issue of issues) {
    if (!DROPPED_CONTENT_REPAIR_CODES.has(issue.code)) continue;
    counts.set(issue.code, (counts.get(issue.code) ?? 0) + 1);
  }
  if (counts.size === 0) return null;
  return [...counts]
    .sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0))
    .map(([code, count]) => `${code}=${count}`)
    .join(',')
    .slice(0, MAX_DROPPED_DETAIL_LENGTH);
}

export interface DirtyPaths {
  readonly logicalIds: ReadonlySet<LogicalId>;
  readonly membershipChanged: boolean;
  readonly packageChanged: boolean;
}

export interface UnpackedNodeShell {
  readonly kind: string;
  readonly namespaceId: string;
  readonly localName: string;
  readonly prefix: string;
}

export interface PackageSchema {
  readonly meta: Y.Map<unknown>;
  readonly nodes: Y.Map<Y.Map<unknown>>;
  readonly parts: Y.Map<Y.Map<unknown>>;
  readonly relationships: Y.Map<Y.Map<Y.Map<unknown>>>;
  readonly overrides: Y.Map<string>;
  readonly defaults: Y.Map<string>;
  readonly binaries: Y.Map<Y.Map<unknown>>;
  readonly namespaces: Y.Map<string>;
  readonly attributes: Y.Map<string>;
  readonly bindings: Y.Map<string>;
}

export function packageSchemaOf(doc: Y.Doc): PackageSchema {
  return {
    meta: doc.getMap(PACKAGE_META_KEY),
    nodes: doc.getMap(PACKAGE_NODES_KEY),
    parts: doc.getMap(PACKAGE_PARTS_KEY),
    relationships: doc.getMap(PACKAGE_RELS_KEY),
    overrides: doc.getMap(PACKAGE_OVERRIDES_KEY),
    defaults: doc.getMap(PACKAGE_DEFAULTS_KEY),
    binaries: doc.getMap(PACKAGE_BINARIES_KEY),
    namespaces: doc.getMap(PACKAGE_NAMESPACES_KEY),
    attributes: doc.getMap(PACKAGE_ATTRIBUTES_KEY),
    bindings: doc.getMap(PACKAGE_BINDINGS_KEY),
  };
}

/**
 * Well-known OOXML namespace URIs map to short ids.
 *
 * The id is a function of the URI string, not a replica-local counter. Two replicas that
 * intern the same URI write the same map key and the same value, so the writes converge.
 */
const WELL_KNOWN_NAMESPACES: readonly (readonly [string, string])[] = [
  ['http://schemas.openxmlformats.org/wordprocessingml/2006/main', 'w'],
  ['http://schemas.openxmlformats.org/officeDocument/2006/relationships', 'r'],
  ['http://schemas.openxmlformats.org/package/2006/relationships', 'pr'],
  ['http://schemas.openxmlformats.org/package/2006/content-types', 'ct'],
  ['http://www.w3.org/XML/1998/namespace', 'xml'],
  ['http://www.w3.org/2000/xmlns/', 'xmlns'],
  ['http://schemas.openxmlformats.org/drawingml/2006/main', 'a'],
  ['http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing', 'wp'],
  ['http://schemas.openxmlformats.org/drawingml/2006/picture', 'pic'],
  ['http://schemas.openxmlformats.org/officeDocument/2006/math', 'm'],
  ['http://schemas.openxmlformats.org/markup-compatibility/2006', 'mc'],
  ['http://schemas.microsoft.com/office/word/2010/wordml', 'w14'],
  ['http://schemas.microsoft.com/office/word/2012/wordml', 'w15'],
  ['http://schemas.microsoft.com/office/word/2015/wordml/symex', 'w16se'],
  ['http://schemas.microsoft.com/office/word/2016/wordml/cid', 'w16cid'],
  ['http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument', 'od'],
  ['http://schemas.openxmlformats.org/officeDocument/2006/extended-properties', 'ep'],
  ['http://schemas.openxmlformats.org/package/2006/metadata/core-properties', 'cp'],
  ['http://purl.org/dc/elements/1.1/', 'dc'],
  ['http://purl.org/dc/terms/', 'dcterms'],
  ['http://www.w3.org/2001/XMLSchema-instance', 'xsi'],
  ['http://schemas.openxmlformats.org/officeDocument/2006/docPropsVTypes', 'vt'],
  ['http://schemas.microsoft.com/office/word/2010/wordprocessingCanvas', 'wpc'],
  ['http://schemas.microsoft.com/office/word/2010/wordprocessingGroup', 'wpg'],
  ['http://schemas.microsoft.com/office/word/2010/wordprocessingInk', 'wpi'],
  ['http://schemas.microsoft.com/office/word/2010/wordprocessingShape', 'wps'],
  ['http://schemas.openxmlformats.org/drawingml/2006/chart', 'c'],
  ['http://schemas.openxmlformats.org/schemaLibrary/2006/main', 'sl'],
];

const WELL_KNOWN_ID_BY_URI = new Map(WELL_KNOWN_NAMESPACES);
const WELL_KNOWN_URI_BY_ID = new Map(WELL_KNOWN_NAMESPACES.map(([uri, id]) => [id, uri] as const));

function fnv1a64Hex(text: string): string {
  let hash = 0xcbf29ce484222325n;
  const prime = 0x100000001b3n;
  for (let index = 0; index < text.length; index += 1) {
    hash ^= BigInt(text.charCodeAt(index));
    hash = (hash * prime) & 0xffffffffffffffffn;
  }
  return hash.toString(16).padStart(16, '0');
}

/** Content-derived namespace id. The same URI always yields the same id. */
export function namespaceIdOf(uri: string): string {
  if (uri.length === 0) return EMPTY_NAMESPACE_ID;
  return WELL_KNOWN_ID_BY_URI.get(uri) ?? `n${fnv1a64Hex(uri)}`;
}

export function internNamespace(
  namespaces: Y.Map<string>,
  uri: string,
  maxStringLength: number
): string {
  const id = namespaceIdOf(uri);
  if (uri.length === 0) return id;
  if (rejectDangerousKey(id) || rejectString(uri, maxStringLength)) return id;
  if (namespaces.get(id) !== uri) namespaces.set(id, uri);
  return id;
}

export function namespaceUriOf(namespaces: Y.Map<string>, id: string): string {
  if (id === EMPTY_NAMESPACE_ID || rejectDangerousKey(id)) return '';
  const stored = namespaces.get(id);
  if (typeof stored === 'string') return stored;
  return WELL_KNOWN_URI_BY_ID.get(id) ?? '';
}

export function packNodeShell(
  kind: string,
  namespaceId: string,
  localName: string,
  prefix: string
): string {
  return `${kind}${FIELD_SEP}${namespaceId}${FIELD_SEP}${localName}${FIELD_SEP}${prefix}`;
}

export function unpackNodeShell(packed: string): UnpackedNodeShell {
  const parts = packed.split(FIELD_SEP);
  return {
    kind: parts[0] || 'generic',
    namespaceId: parts[1] ?? '',
    localName: parts[2] ?? '',
    prefix: parts[3] ?? '',
  };
}

/** Mutable renames undo normally; retained records fall back to their creation descriptor. */
export function readNodeShell(record: Y.Map<unknown>): UnpackedNodeShell {
  const shell = record.has(NODE_SHELL_FIELD)
    ? record.get(NODE_SHELL_FIELD)
    : record.get(NODE_INITIAL_SHELL_FIELD);
  return unpackNodeShell(typeof shell === 'string' ? shell : '');
}

export function attributeMapKey(logicalId: string, namespaceId: string, localName: string): string {
  return `${logicalId}${FIELD_SEP}${namespaceId}${FIELD_SEP}${localName}`;
}

export function parseAttributeMapKey(key: string): {
  readonly logicalId: LogicalId;
  readonly namespaceId: string;
  readonly localName: string;
} | null {
  const parts = key.split(FIELD_SEP);
  if (parts.length !== 3) return null;
  const logicalId = parts[0]!;
  const namespaceId = parts[1]!;
  const localName = parts[2]!;
  if (logicalId.length === 0 || localName.length === 0) return null;
  return { logicalId: asLogicalId(logicalId), namespaceId, localName };
}

export function bindingMapKey(logicalId: string, prefix: string): string {
  return `${logicalId}${FIELD_SEP}${prefix}`;
}

export function parseBindingMapKey(
  key: string
): { readonly logicalId: LogicalId; readonly prefix: string } | null {
  const parts = key.split(FIELD_SEP);
  if (parts.length !== 2) return null;
  const logicalId = parts[0]!;
  const prefix = parts[1]!;
  if (logicalId.length === 0) return null;
  return { logicalId: asLogicalId(logicalId), prefix };
}

export function packAttributeValue(prefix: string, value: string): string {
  return `${prefix}${FIELD_SEP}${value}`;
}

export function unpackAttributeValue(packed: string): {
  readonly prefix: string;
  readonly value: string;
} {
  const split = packed.indexOf(FIELD_SEP);
  if (split < 0) return { prefix: '', value: packed };
  return { prefix: packed.slice(0, split), value: packed.slice(split + 1) };
}

export function makeElementRecord(
  record: Omit<ElementRecord, 'childIds' | 'attributes' | 'bindings'> & {
    readonly namespaceId: string;
    readonly childIds?: readonly LogicalId[];
  }
): Y.Map<unknown> {
  const rec = new Y.Map<unknown>();
  const shell = packNodeShell(
    record.kind,
    record.namespaceId,
    record.localName,
    record.prefix ?? ''
  );
  rec.set(NODE_INITIAL_SHELL_FIELD, shell);
  const children = new Y.Array<string>();
  if (record.childIds && record.childIds.length > 0) children.push([...record.childIds]);
  rec.set(NODE_CHILDREN_FIELD, children);
  return rec;
}

export function makeTextRecord(value: string): Y.Map<unknown> {
  const rec = new Y.Map<unknown>();
  rec.set(NODE_TEXT_FIELD, new Y.Text(value));
  return rec;
}

export function makePartEntry(
  id: string,
  rootLogicalId: LogicalId,
  contentType: string
): Y.Map<unknown> {
  const rec = new Y.Map<unknown>();
  rec.set('id', id);
  rec.set('rootId', rootLogicalId);
  rec.set('contentType', contentType);
  return rec;
}

export function makeRelationshipEntry(record: EncodedRelationship): Y.Map<unknown> {
  const rec = new Y.Map<unknown>();
  rec.set('ownerPart', record.ownerPart);
  rec.set('id', record.id);
  rec.set('type', record.type);
  rec.set('rawTarget', record.rawTarget);
  rec.set('targetMode', record.targetMode);
  rec.set('order', record.order);
  if (record.undone) rec.set(NODE_UNDONE_FIELD, true);
  return rec;
}

export function makeBinaryEntry(descriptor: CanonicalBinaryDescriptor): Y.Map<unknown> {
  const rec = new Y.Map<unknown>();
  rec.set('digest', descriptor.digest);
  rec.set('size', descriptor.size);
  rec.set('mediaType', descriptor.mediaType);
  rec.set('storageKey', descriptor.storageKey);
  return rec;
}

/** Refuse incompatible persisted rooms before interpreting their split metadata. */
export function packageVersionFailure(meta: Y.Map<unknown>) {
  return documentCompatibilityFailure({
    protocolVersion: meta.get('protocolVersion'),
    sharedSchemaVersion: meta.get('sharedSchemaVersion'),
    repairVersion: meta.get('repairVersion'),
    canonicalModelVersion: meta.get('canonicalModelVersion'),
  });
}

export function writeSchemaVersions(meta: Y.Map<unknown>): void {
  meta.set('protocolVersion', PACKAGE_PROTOCOL_VERSION);
  meta.set('sharedSchemaVersion', PACKAGE_SHARED_SCHEMA_VERSION);
  meta.set('repairVersion', PACKAGE_REPAIR_VERSION);
  meta.set('canonicalModelVersion', PACKAGE_CANONICAL_MODEL_VERSION);
  meta.set('initialized', true);
}

/**
 * Whether the nodes map once held `id` and the entry was deleted.
 *
 * Yjs keeps a deleted map entry as a deleted item, while a key whose update has not arrived
 * has no item at all. A listed child with no record is therefore one of two things: pending
 * — a peer listed it before its record reached this replica, which Yjs's per-author ordering
 * allows — or removed, which no honest edit does, because a delete is a tombstone. Only the
 * second is lost content. Reads Yjs's internal `_map`, stable across Yjs 13.
 */
export function nodeRecordRemoved<Value>(nodes: Y.Map<Value>, id: string): boolean {
  const item = mapEntry(nodes, id);
  return item !== undefined && item.deleted;
}

/** Whether Yjs holds updates it cannot integrate yet, waiting on ones that have not arrived. */
export function hasPendingUpdates(doc: Y.Doc): boolean {
  return holdsPendingUpdate(doc);
}

/** What a held-back update will add: the items it names as origins, and the map keys it sets. */
interface PendingStructs {
  /** `client:clock` of each item a pending item was typed after. */
  readonly origins: ReadonlySet<string>;
  /** `client:clock:key` of each key a pending item sets in a map whose own item exists. */
  readonly fields: ReadonlySet<string>;
  /** Each string a pending item inserts into an array: the IDs a child listing will name. */
  readonly listed: ReadonlySet<string>;
}

const pendingStructs = new WeakMap<readonly Y.Item[], PendingStructs>();

function pendingStructsOf(doc: Y.Doc): PendingStructs {
  const pending = pendingItems(doc);
  const known = pendingStructs.get(pending);
  if (known) return known;
  const origins = new Set<string>();
  const fields = new Set<string>();
  const listed = new Set<string>();
  for (const struct of pending) {
    if (struct.origin) origins.add(`${struct.origin.client}:${struct.origin.clock}`);
    if (struct.parent instanceof Y.ID && struct.parentSub !== null) {
      fields.add(`${struct.parent.client}:${struct.parent.clock}:${struct.parentSub}`);
    }
    if (struct.parentSub === null && struct.content instanceof Y.ContentAny) {
      for (const value of struct.content.arr) if (typeof value === 'string') listed.add(value);
    }
  }
  const summary = { origins, fields, listed };
  pendingStructs.set(pending, summary);
  return summary;
}

/**
 * Whether a map has no value for `key` yet because a held-back update sets it.
 *
 * Yjs integrates one author's items in clock order, so a record can arrive while a key the same
 * author set later waits on another peer's update. Writing a value for that key now would
 * replace the author's when it arrives.
 */
export function mapFieldArriving<Value>(map: Y.Map<Value>, key: string): boolean {
  if (map.has(key) || map.doc === null) return false;
  const id = itemIdOf(map);
  return id !== null && pendingStructsOf(map.doc).fields.has(`${id.client}:${id.clock}:${key}`);
}

/**
 * Whether a held-back update lists the node `id` under a parent. Yjs integrates a split's new
 * paragraph record and its text before it lists the paragraph when that listing waits on
 * another peer's update, so the paragraph exists and shows nowhere for a while.
 */
export function listingArriving(doc: Y.Doc, id: string): boolean {
  return hasPendingUpdates(doc) && pendingStructsOf(doc).listed.has(id);
}

/**
 * Whether a map key lost its value to an overwrite whose new value has not integrated yet.
 *
 * Yjs applies a delete as soon as its target exists, but holds an insert until everything it
 * depends on has arrived. So a peer's overwrite can land as "old value gone, new value not
 * yet". The new value of a key names the value it replaced as its origin, so the gap is
 * exactly a pending item whose origin is the deleted one. Any other pending update says
 * nothing about this key: a deleted value with no such successor was really removed, for
 * example by an undo, even while a peer holds an unrelated update back forever.
 */
export function mapFieldPending(map: Y.Map<unknown>, key: string): boolean {
  if (map.has(key) || map.doc === null || !hasPendingUpdates(map.doc)) return false;
  const item = mapEntry(map, key);
  if (item === undefined || !item.deleted) return false;
  // A value written as several items is named by its last one, which a successor follows.
  const last = { client: item.id.client, clock: item.id.clock + Math.max(1, item.length) - 1 };
  return pendingStructsOf(map.doc).origins.has(`${last.client}:${last.clock}`);
}

export function isNodeMap(value: unknown): value is Y.Map<unknown> {
  return value instanceof Y.Map;
}

// The nodes map is peer-writable, so a value read from it is attacker-controlled: a hostile
// update can plant a scalar where a record belongs. Every reader below takes `unknown` and
// treats a non-map as "no such node", so a crafted shape degrades to an absent node rather
// than crashing the observer or the materializer mid-`applyUpdate`.

/** A node's child array. Its entries are logical IDs by the schema; readers screen each one. */
export function childArrayOf(record: unknown): Y.Array<LogicalId> | null {
  if (!isNodeMap(record)) return null;
  const children: unknown = record.get(NODE_CHILDREN_FIELD);
  return children instanceof Y.Array ? (children as Y.Array<LogicalId>) : null;
}

export function isTextNodeMap(record: unknown): boolean {
  return isNodeMap(record) && record.get(NODE_TEXT_FIELD) instanceof Y.Text;
}

/** True only when `record` is a node map flagged tombstoned. A non-map reads as not-a-node. */
export function nodeRecordTombstoned(record: unknown): boolean {
  return isNodeMap(record) && record.get(NODE_DELETED_FIELD) === true;
}

/** Whether an undo took this record out of its part. */
export function nodeRecordUndone(record: unknown): boolean {
  return isNodeMap(record) && record.get(NODE_UNDONE_FIELD) === true;
}

/** The survivor a tombstone names, or null when `record` is not a node map or names none. */
export function nodeRecordReplacedBy(record: unknown): LogicalId | null {
  return idField(record, NODE_REPLACED_BY_FIELD);
}

/** A field that names another node, or null when `record` is not a node map or names none. */
function idField(record: unknown, field: string): LogicalId | null {
  if (!isNodeMap(record)) return null;
  const value = record.get(field);
  return typeof value === 'string' && value.length > 0 ? asLogicalId(value) : null;
}

/**
 * Tombstones in the order their joins were written, the same on every replica.
 *
 * A survivor shows each joined paragraph's children after its own. Walking the tombstones in
 * the order this replica happened to process them showed one paragraph's pieces in different
 * orders on different replicas, all `ready`. The Yjs id of each `replacedBy` write orders one
 * author's joins causally (a later join has a higher clock) and breaks ties between authors
 * by client, so live and cold replicas agree.
 */
export function bySurvivorEdge<Id extends string, Value>(
  nodes: Y.Map<Value>,
  ids: Iterable<Id> | undefined
): Id[] {
  const edge = (id: Id): { client: number; clock: number } => survivorEdgeOf(nodes.get(id));
  return [...(ids ?? [])].sort((left, right) => {
    const a = edge(left);
    const b = edge(right);
    return a.clock - b.clock || a.client - b.client || (left < right ? -1 : left > right ? 1 : 0);
  });
}

/** The Yjs id of a tombstone's `replacedBy` write (`bySurvivorEdge`), or zero for none. */
export function survivorEdgeOf(record: unknown): { client: number; clock: number } {
  if (!isNodeMap(record)) return { client: 0, clock: 0 };
  return mapEntry(record, NODE_REPLACED_BY_FIELD)?.id ?? { client: 0, clock: 0 };
}

/** Join order at a shared position, including concurrent or saturated sequence numbers. */
export function joinRankOf(record: unknown, sequence: number): readonly [number, number, number] {
  const { clock, client } = survivorEdgeOf(record);
  return [sequence, clock, client];
}

/** The longest `joinedAfter` value, and the largest sequence it may name. */
const MAX_JOINED_AFTER_LENGTH = 64;
export const MAX_JOIN_SEQUENCE = 1_000_000;

/**
 * A tombstone's join anchor (`NODE_JOINED_AFTER_FIELD`), or null for none or a malformed one.
 * `identity` is null when the survivor showed no character.
 */
export function nodeRecordJoinedAfter(
  record: unknown
): { readonly sequence: number; readonly identity: string | null } | null {
  if (!isNodeMap(record)) return null;
  const value = record.get(NODE_JOINED_AFTER_FIELD);
  if (typeof value !== 'string' || value.length > MAX_JOINED_AFTER_LENGTH) return null;
  const match = /^(\d{1,7})~(?:(\d{1,16}):(\d{1,16}))?$/.exec(value);
  if (!match) return null;
  const sequence = Number(match[1]);
  if (sequence < 1 || sequence > MAX_JOIN_SEQUENCE) return null;
  if (match[2] === undefined) return { sequence, identity: null };
  // A client and clock are Yjs numbers: a value past the safe integers names no character.
  const client = Number(match[2]);
  const clock = Number(match[3]);
  if (!Number.isSafeInteger(client) || !Number.isSafeInteger(clock)) return null;
  return { sequence, identity: `${match[2]}:${match[3]}` };
}

/** The original run a split produced this one from, guarded against peer-planted shapes. */
export function nodeRecordSplitFrom(record: unknown): LogicalId | null {
  return idField(record, NODE_SPLIT_FROM_FIELD);
}

export function nodeRecordSplitLineage(record: unknown): LogicalId | null {
  return idField(record, NODE_SPLIT_LINEAGE_FIELD) ?? nodeRecordSplitFrom(record);
}

export function nodeRecordSplitBaseText(record: unknown, maxLength: number): string | null {
  if (!isNodeMap(record)) return null;
  const value = record.get(NODE_SPLIT_BASE_TEXT_FIELD);
  return typeof value === 'string' && value.length <= maxLength ? value : null;
}
