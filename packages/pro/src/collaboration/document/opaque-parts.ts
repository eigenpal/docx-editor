/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
/**
 * Package parts that no edit writes, kept as one shared value each.
 *
 * Most of a short document's room was records for the elements of parts that nobody edits:
 * the theme, the font table, the web settings, and the styles copy that carries effects. Each
 * of those parts is one entry of the part directory with its XML in `xml`, and no node
 * records. Every replica parses that XML with the bounded reader of the core store, and node
 * IDs follow from the part name and each element's position, so every replica reads the same
 * tree with the same IDs.
 *
 * No live edit writes these parts, so a value per part loses no concurrent edit. A journal
 * that changes, adds, or deletes a node of one of them, as a whole-document replacement does,
 * writes the whole part instead (`document-opaque-journal.ts`). The nodes these parts make
 * count against `maxNodes` with the node records (`totalNodeCount`).
 *
 * The value comes from a peer, so a reader checks the name, the content type, and the length
 * before it parses. A value that does not read leaves the part out and reports
 * `unreadable-part`, which counts as dropped content.
 */
import * as Y from 'yjs';
import {
  canonicalOoxmlFingerprint,
  readOoxmlPart,
  serializeOoxmlPart,
  type OoxmlNode,
  type OoxmlPart,
} from '@docx-editor.dev/core/store';
import { rejectDangerousKey, rejectPartName, type DocumentLimits } from './limits.ts';
import { isNodeMap } from './schema.ts';

/**
 * The content types of parts no edit writes. A part is matched by its content type, not its
 * name: theme (ECMA-376 Part 1 §14.2.7), font table (§11.3.5), web settings (§11.3.13), and
 * the styles part with effects that some producers add beside the styles part.
 */
export const OPAQUE_PART_CONTENT_TYPES: ReadonlySet<string> = new Set([
  'application/vnd.openxmlformats-officedocument.theme+xml',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.fontTable+xml',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.webSettings+xml',
  'application/vnd.ms-word.stylesWithEffects+xml',
]);

const OPAQUE_TYPES_FOLDED = new Set(
  [...OPAQUE_PART_CONTENT_TYPES].map((type) => type.toLowerCase())
);

/** Whether parts of this content type are kept as one value. Media types ignore case. */
export function isOpaquePartType(contentType: string): boolean {
  return OPAQUE_TYPES_FOLDED.has(contentType.toLowerCase());
}

/** One part kept as one value, as read from the part directory. */
export interface OpaquePartEntry {
  readonly name: string;
  readonly id: string;
  readonly contentType: string;
  readonly xml: string;
}

/** The directory entry of a part kept as one value. */
export function makeOpaquePartEntry(entry: OpaquePartEntry): Y.Map<unknown> {
  const rec = new Y.Map<unknown>();
  rec.set('id', entry.id);
  rec.set('contentType', entry.contentType);
  rec.set('xml', entry.xml);
  return rec;
}

/** The longest XML the reader takes, in bytes: a value is at most one shared text long. */
const XML_MAX_BYTES = 64 * 1024 * 1024;

/** Whether `xml` reads back as exactly `part`: the same nodes, IDs, and namespace bindings. */
function readsAs(xml: string, part: OoxmlPart): boolean {
  const read = readOoxmlPart(xml, { name: part.name, contentType: part.contentType });
  return read.ok && JSON.stringify(read.part.root) === JSON.stringify(part.root);
}

/** A part's bytes as text: UTF-16 by its byte order mark, else UTF-8, without the mark. */
function xmlText(bytes: Uint8Array): string {
  const encoding =
    bytes[0] === 0xff && bytes[1] === 0xfe
      ? 'utf-16le'
      : bytes[0] === 0xfe && bytes[1] === 0xff
        ? 'utf-16be'
        : 'utf-8';
  return new TextDecoder(encoding).decode(bytes).replace(/^\uFEFF/, '');
}

/**
 * A part's XML for its directory entry, or null when it is longer than one shared text.
 *
 * The file's own XML is kept when it reads back as the part: a serialization declares every
 * namespace on the root, so it reads back with other bindings than the file's, and an edit
 * that compares the file with the room, as a whole-document replacement does, would see a
 * difference in every element. Otherwise, as for a part an edit built, the part serializes.
 */
export function opaquePartXml(
  part: OoxmlPart,
  bytes: Uint8Array | undefined,
  limits: DocumentLimits
): string | null {
  let xml: string | null = null;
  if (bytes && bytes.byteLength <= limits.maxTextLength * 4) {
    const text = xmlText(bytes);
    if (text.length <= limits.maxTextLength && readsAs(text, part)) xml = text;
  }
  xml ??= serializeOoxmlPart(part);
  return xml.length > limits.maxTextLength ? null : xml;
}

/**
 * The XML an edit writes for `part`, whose serialization is `xml`. The part's bytes as the
 * editor loaded them are kept when they hold the same content, for the reason
 * `opaquePartXml` gives: a later replacement with the same file then sees no difference.
 */
export function preferLoadedXml(
  part: OoxmlPart,
  xml: string,
  loaded: Uint8Array | null,
  limits: DocumentLimits
): string {
  if (!loaded || loaded.byteLength > limits.maxTextLength * 4) return xml;
  const text = xmlText(loaded);
  if (text.length > limits.maxTextLength) return xml;
  const read = readOoxmlPart(text, { name: part.name, contentType: part.contentType });
  return read.ok && canonicalOoxmlFingerprint(read.part) === canonicalOoxmlFingerprint(part)
    ? text
    : xml;
}

/**
 * Every directory entry that holds a part as one value, in name order. An entry that names
 * a root node is a part of records and is not listed. `refused` names the entries this reader
 * cannot trust: an unsafe name, another content type, or a value past the length bound.
 */
export function readOpaquePartEntries(
  parts: Y.Map<Y.Map<unknown>>,
  limits: DocumentLimits
): { readonly entries: readonly OpaquePartEntry[]; readonly refused: readonly string[] } {
  const entries: OpaquePartEntry[] = [];
  const refused: string[] = [];
  parts.forEach((value, name) => {
    if (!isNodeMap(value) || rejectDangerousKey(name)) return;
    const xml = value.get('xml');
    if (xml === undefined || value.get('rootId') !== undefined) return;
    const id = value.get('id');
    const contentType = value.get('contentType');
    if (
      rejectPartName(name) ||
      typeof xml !== 'string' ||
      xml.length > limits.maxTextLength ||
      typeof contentType !== 'string' ||
      contentType.length > limits.maxMediaTypeLength ||
      !isOpaquePartType(contentType)
    ) {
      refused.push(name);
      return;
    }
    entries.push({ name, id: typeof id === 'string' ? id : name, contentType, xml });
  });
  const byName = (left: string, right: string) => (left < right ? -1 : left > right ? 1 : 0);
  entries.sort((left, right) => byName(left.name, right.name));
  return { entries, refused: refused.sort(byName) };
}

/** How many nodes a tree holds. */
export function nodeCountOf(part: OoxmlPart): number {
  let count = 0;
  const stack: OoxmlNode[] = [part.root];
  while (stack.length > 0) {
    const node = stack.pop()!;
    count += 1;
    if (node.kind !== 'textValue') stack.push(...node.children);
  }
  return count;
}

/** What `addTo` found: entries that do not read, and whether the node budget ran out. */
export interface OpaquePartsAdded {
  readonly unreadable: readonly string[];
  /** Whether the parts make more nodes than `maxNodes` allows with the node records. */
  readonly overBudget: boolean;
}

export interface CachedPart {
  readonly id: string;
  readonly contentType: string;
  readonly xml: string;
  readonly part: OoxmlPart;
  readonly nodes: number;
}

/**
 * Parsed parts by name. A part whose entry did not change keeps its object, so a rebuild that
 * changed no theme hands the editor the same theme part and its caches stay valid.
 *
 * The nodes these parts make count against `maxNodes` with the room's node records: a value
 * holds no record, so without that count a peer could make every replica build any number of
 * nodes from values of 1 MiB each. Each read parses with an element budget of what is left.
 */
export class OpaquePartReader {
  private readonly cache = new Map<string, CachedPart>();

  /**
   * The part an entry holds, `over-budget` when it holds more nodes than `budget`, or null
   * when its XML does not read as one part.
   */
  partOf(entry: OpaquePartEntry, budget: number): CachedPart | 'over-budget' | null {
    const cached = this.cache.get(entry.name);
    if (
      cached &&
      cached.xml === entry.xml &&
      cached.id === entry.id &&
      cached.contentType === entry.contentType
    ) {
      return cached.nodes > budget ? 'over-budget' : cached;
    }
    this.cache.delete(entry.name);
    if (budget <= 0) return 'over-budget';
    const read = readOoxmlPart(
      entry.xml,
      { name: entry.name, contentType: entry.contentType },
      { maxBytes: XML_MAX_BYTES, maxElements: budget }
    );
    if (!read.ok) return read.reason === 'too-many-elements' ? 'over-budget' : null;
    const part: OoxmlPart = Object.freeze({ ...read.part, id: entry.id || entry.name });
    const found: CachedPart = { ...entry, part, nodes: nodeCountOf(part) };
    this.cache.set(entry.name, found);
    return found.nodes > budget ? 'over-budget' : found;
  }

  /**
   * Add the parts kept as one value to `parts`. A name that already holds a part of records
   * keeps it. The node records of the room and these parts share one `maxNodes` budget.
   */
  addTo(
    registry: {
      readonly schema: { readonly parts: Y.Map<Y.Map<unknown>> };
      readonly limits: DocumentLimits;
      nodeCount(): number;
    },
    parts: Map<string, OoxmlPart>
  ): OpaquePartsAdded {
    const { limits } = registry;
    const { entries, refused } = readOpaquePartEntries(registry.schema.parts, limits);
    const unreadable = [...refused];
    let used = registry.nodeCount();
    for (const entry of entries) {
      if (parts.has(entry.name)) continue;
      const read = this.partOf(entry, limits.maxNodes - used);
      if (read === 'over-budget') return { unreadable, overBudget: true };
      if (!read) {
        unreadable.push(entry.name);
        continue;
      }
      used += read.nodes;
      parts.set(entry.name, read.part);
    }
    const listed = new Set(entries.map((entry) => entry.name));
    for (const name of [...this.cache.keys()]) if (!listed.has(name)) this.cache.delete(name);
    return { unreadable, overBudget: false };
  }
}

/** The registry shape the reader needs: the part directory and the limits. */
interface DirectoryOwner {
  readonly schema: { readonly parts: Y.Map<Y.Map<unknown>> };
  readonly limits: DocumentLimits;
}

const readers = new WeakMap<Y.Map<Y.Map<unknown>>, OpaquePartReader>();

/** The one reader of a room's part directory, shared by its view and its limit checks. */
export function opaquePartReaderOf(registry: DirectoryOwner): OpaquePartReader {
  let reader = readers.get(registry.schema.parts);
  if (!reader) readers.set(registry.schema.parts, (reader = new OpaquePartReader()));
  return reader;
}

/**
 * How many nodes the parts kept as one value make, as the view builds them. Seeding, journal
 * admission, the resource limits, and their pressure readings add this to the node records,
 * so they count what the view counts. A part past `maxNodes` alone counts as one more than
 * `maxNodes`; a value that does not read counts no nodes, as the view shows none.
 */
export function opaqueNodeCount(registry: DirectoryOwner): number {
  const reader = opaquePartReaderOf(registry);
  let total = 0;
  for (const entry of readOpaquePartEntries(registry.schema.parts, registry.limits).entries) {
    const read = reader.partOf(entry, registry.limits.maxNodes);
    if (read === 'over-budget') return registry.limits.maxNodes + 1;
    if (read) total += read.nodes;
  }
  return total;
}

/** Node records plus the nodes of parts kept as one value: what `maxNodes` bounds. */
export function totalNodeCount(registry: DirectoryOwner & { nodeCount(): number }): number {
  return registry.nodeCount() + opaqueNodeCount(registry);
}
