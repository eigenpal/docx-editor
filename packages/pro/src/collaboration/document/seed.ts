/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
import type { OoxmlElement, OoxmlPackage, OoxmlTextNode } from '@docx-editor.dev/core/store';
import type {
  CanonicalBinaryDescriptor,
  CanonicalPrimitiveEffect,
} from '@docx-editor.dev/core/collaboration/replication';
import {
  DEFAULT_DOCUMENT_LIMITS,
  rejectDangerousKey,
  rejectPartName,
  rejectString,
  type LimitCode,
} from './limits.ts';
import {
  BOOTSTRAP_ORIGIN,
  writeSchemaVersions,
  type EncodedAttribute,
  type EncodedBinding,
} from './schema.ts';
import type { DocumentRegistry } from './registry.ts';
import { sharedMetaOf } from '../compact/bridge.ts';
import { SeedGroups } from '../compact/seed-groups.ts';
import { idOf, type LogicalId } from './identity.ts';
import { linearizeParagraph } from './paragraph-linear.ts';
import { SharedTextValueRefused } from './paragraph-text-codec.ts';
import { writeInlineText } from './paragraph-text-view.ts';
import { encodeItems } from './paragraph-text.ts';
import {
  isOpaquePartType,
  makeOpaquePartEntry,
  nodeCountOf,
  opaquePartXml,
} from './opaque-parts.ts';

export interface BlobBytesStore {
  get(digest: string): Uint8Array | null;
  put(digest: string, bytes: Uint8Array): void;
}

export type SeedResult =
  { readonly ok: true } | { readonly ok: false; readonly code: LimitCode | 'already-initialized' };

export class MemoryBlobStore implements BlobBytesStore {
  private readonly blobs = new Map<string, Uint8Array>();
  get(digest: string): Uint8Array | null {
    const bytes = this.blobs.get(digest);
    return bytes ? bytes.slice() : null;
  }
  put(digest: string, bytes: Uint8Array): void {
    this.blobs.set(digest, bytes.slice());
  }
}

export async function sha256Digest(bytes: Uint8Array): Promise<string> {
  const digest = await globalThis.crypto.subtle.digest(
    'SHA-256',
    bytes.slice().buffer as ArrayBuffer
  );
  return `sha256:${[...new Uint8Array(digest)].map((value) => value.toString(16).padStart(2, '0')).join('')}`;
}

/**
 * Bytes for one binary part, including the leading-slash variant OPC allows.
 *
 * Image insert stores `/word/media/…` while some zip entries omit the slash. One lookup
 * must not walk the rest of the package.
 */
export type BinaryPartReader = (storageKey: string) => Uint8Array | null;

/** Live package reader attached to a collaboration port. Absent when the port cannot see bytes. */
export function binaryPartReaderOf(port: object): BinaryPartReader | null {
  const reader = (port as { readonly binaryPart?: BinaryPartReader }).binaryPart;
  return typeof reader === 'function' ? reader : null;
}

export type BinaryPayload = {
  readonly digest: string;
  readonly bytes: Uint8Array;
};

export type CollectJournalBinariesResult =
  | { readonly ok: true; readonly payloads: readonly BinaryPayload[] }
  | {
      readonly ok: false;
      readonly failure: {
        readonly code: 'missing-local-blob' | 'blob-read';
        readonly detail?: string;
      };
    };

let journalBinaryLookups = 0;

/** Test-observable count of `putBinary` byte lookups. */
export function journalBinaryLookupCount(): number {
  return journalBinaryLookups;
}

/**
 * Resolve `putBinary` payloads from live part bytes.
 *
 * Call this outside the Yjs transaction. The journal names a digest, not bytes, and those
 * bytes already live in the local package. A save/re-parse would walk every XML node while
 * the transaction is open.
 */
export function collectJournalBinaryPayloads(
  effects: readonly CanonicalPrimitiveEffect[],
  bytesFor: BinaryPartReader | null
): CollectJournalBinariesResult | null {
  const descriptors: CanonicalBinaryDescriptor[] = [];
  for (const effect of effects) {
    if (effect.kind === 'putBinary') descriptors.push(effect.descriptor);
  }
  if (descriptors.length === 0) return null;
  if (!bytesFor) {
    return { ok: false, failure: { code: 'blob-read', detail: 'binary-part-reader' } };
  }
  const payloads: BinaryPayload[] = [];
  for (const descriptor of descriptors) {
    journalBinaryLookups += 1;
    const bytes = bytesFor(descriptor.storageKey);
    if (!bytes) {
      return {
        ok: false,
        failure: { code: 'missing-local-blob', detail: descriptor.storageKey },
      };
    }
    payloads.push({ digest: descriptor.digest, bytes });
  }
  return { ok: true, payloads };
}

/** Put already-resolved image bytes. Safe inside a Yjs transaction: no parse, no serialize. */
export function publishBinaryPayloads(
  blobs: BlobBytesStore,
  payloads: readonly BinaryPayload[]
): void {
  for (const payload of payloads) blobs.put(payload.digest, payload.bytes);
}

function encodedAttributesOf(node: OoxmlElement): EncodedAttribute[] {
  return node.attributes.map((attribute) => ({
    namespaceUri: attribute.namespaceUri,
    localName: attribute.localName,
    prefix: attribute.prefix,
    value: attribute.value,
  }));
}

function encodedBindingsOf(node: OoxmlElement): EncodedBinding[] {
  return node.namespaceBindings.map((binding) => ({
    prefix: binding.prefix,
    namespaceUri: binding.namespaceUri,
  }));
}

interface SeedProgress {
  nodes: number;
  /** Where each record goes in a compact room. Null for a plain document. */
  readonly groups: SeedGroups | null;
}

function visitNode(
  registry: DocumentRegistry,
  node: OoxmlElement | OoxmlTextNode,
  parentId: LogicalId | null,
  depth: number,
  counts: SeedProgress
): LimitCode | null {
  const write = (): LimitCode | null => visitRecord(registry, node, depth, counts);
  const error = counts.groups ? counts.groups.block(node, write) : write();
  if (error) return error;
  if (parentId) {
    registry.spliceChildren(parentId, registry.childArray(parentId).length, 0, [idOf(node)]);
  }
  return null;
}

/** Write a node's record and everything under it. */
function visitRecord(
  registry: DocumentRegistry,
  node: OoxmlElement | OoxmlTextNode,
  depth: number,
  counts: SeedProgress
): LimitCode | null {
  if (depth > registry.limits.maxTreeDepth) return 'tree-too-deep';
  if (rejectDangerousKey(node.id)) return 'prototype-key';
  counts.nodes += 1;
  if (counts.nodes > registry.limits.maxNodes) return 'too-many-nodes';
  if (node.kind === 'textValue') {
    if (node.value.length > registry.limits.maxTextLength) return 'text-too-long';
    registry.putText(idOf(node), node.value);
  } else {
    if (node.attributes.length > registry.limits.maxAttributes) return 'too-many-attributes';
    if (node.children.length > registry.limits.maxChildren) return 'too-many-children';
    if (rejectString(node.namespaceUri, registry.limits.maxStringLength)) return 'invalid-string';
    for (const attribute of node.attributes) {
      if (rejectDangerousKey(attribute.localName)) return 'prototype-key';
      if (rejectString(attribute.namespaceUri, registry.limits.maxStringLength)) {
        return 'invalid-string';
      }
    }
    for (const binding of node.namespaceBindings) {
      if (rejectDangerousKey(binding.prefix)) return 'prototype-key';
      if (rejectString(binding.namespaceUri, registry.limits.maxStringLength)) {
        return 'invalid-string';
      }
    }
    registry.putElement({
      logicalId: idOf(node),
      kind: node.kind,
      namespaceUri: node.namespaceUri,
      localName: node.localName,
      prefix: node.prefix,
      attributes: encodedAttributesOf(node),
      bindings: encodedBindingsOf(node),
    });
    if (node.kind === 'paragraph') {
      const error = visitParagraph(registry, node, depth, counts);
      if (error) return error;
    } else {
      for (const child of node.children) {
        const error = visitNode(registry, child, idOf(node), depth + 1, counts);
        if (error) return error;
      }
    }
  }
  return null;
}

/**
 * A paragraph's block children (`w:pPr`) are records under it; its inline content is one
 * shared text, whose embedded nodes are records no child array lists.
 */
function visitParagraph(
  registry: DocumentRegistry,
  paragraph: OoxmlElement,
  depth: number,
  counts: SeedProgress
): LimitCode | null {
  const linear = linearizeParagraph(paragraph);
  for (const child of linear.shell.children) {
    const error = visitNode(registry, child, idOf(paragraph), depth + 1, counts);
    if (error) return error;
  }
  let length = 0;
  for (const item of linear.items) {
    length += 1;
    if (item.kind !== 'embed') continue;
    const error = visitNode(registry, item.node, null, depth + 1, counts);
    if (error) return error;
  }
  if (length > registry.limits.maxTextLength) return 'text-too-long';
  const record = registry.schema.nodes.get(paragraph.id);
  if (!record) return null;
  try {
    writeInlineText(record, encodeItems(linear.items, paragraph.id, registry.limits));
  } catch (error) {
    // A value the shared text cannot hold whole refuses the seed, rather than lose a part.
    if (error instanceof SharedTextValueRefused) return error.code;
    throw error;
  }
  return null;
}

async function describeBinaries(pkg: OoxmlPackage): Promise<
  | {
      readonly ok: true;
      readonly descriptors: CanonicalBinaryDescriptor[];
      readonly payloads: readonly { readonly digest: string; readonly bytes: Uint8Array }[];
    }
  | { readonly ok: false; readonly code: LimitCode }
> {
  const descriptors: CanonicalBinaryDescriptor[] = [];
  const payloads: { digest: string; bytes: Uint8Array }[] = [];
  for (const [name, bytes] of pkg.partBytes) {
    if (pkg.parts.has(name)) continue;
    const resolved = pkg.contentTypes.overrides.get(name);
    const contentType = resolved ?? 'application/octet-stream';
    const partError = rejectPartName(name);
    if (partError) return { ok: false, code: partError };
    if (bytes.byteLength > DEFAULT_DOCUMENT_LIMITS.maxBlobBytes) {
      return { ok: false, code: 'blob-too-large' };
    }
    const digest = await sha256Digest(bytes);
    payloads.push({ digest, bytes });
    descriptors.push({
      digest,
      size: bytes.byteLength,
      mediaType: contentType,
      storageKey: name,
    });
  }
  return { ok: true, descriptors, payloads };
}

/**
 * Seed complete shared state from a validated package in one Yjs transaction.
 * Binary bytes stay in `blobs`. Shared state stores descriptors only.
 *
 * `recordSeed` writes what the caller records about the seed, such as its `documentId`. Nobody
 * then sees a complete room without it.
 */
export async function seedPackage(
  registry: DocumentRegistry,
  pkg: OoxmlPackage,
  blobs: BlobBytesStore = new MemoryBlobStore(),
  recordSeed: () => void = () => {}
): Promise<SeedResult> {
  if (pkg.parts.size > registry.limits.maxParts) return { ok: false, code: 'too-many-parts' };
  const binaries = await describeBinaries(pkg);
  if (!binaries.ok) return binaries;
  let error: LimitCode | 'already-initialized' | null = null;
  let groups: SeedGroups | null = null;
  registry.beginBulkLoad();
  try {
    registry.doc.transact(() => {
      // Another participant can complete the room while this one reads the media. Ask the room:
      // a session does not have the records of one it cannot read.
      if (sharedMetaOf(registry.doc).get('initialized') === true) {
        error = 'already-initialized';
        return;
      }
      for (const payload of binaries.payloads) blobs.put(payload.digest, payload.bytes);
      groups = SeedGroups.of(registry, pkg);
      const counts: SeedProgress = { nodes: 0, groups };
      for (const [name, part] of pkg.parts) {
        const partError = rejectPartName(name);
        if (partError) {
          error = partError;
          return;
        }
        if (rejectString(part.contentType, registry.limits.maxMediaTypeLength)) {
          error = 'invalid-string';
          return;
        }
        // A part longer than one shared value stays records, as every other part.
        const xml = isOpaquePartType(part.contentType)
          ? opaquePartXml(part, pkg.partBytes.get(name), registry.limits)
          : null;
        if (xml !== null) {
          // Its nodes count against `maxNodes` as records do: the view builds every one.
          counts.nodes += nodeCountOf(part);
          if (counts.nodes > registry.limits.maxNodes) {
            error = 'too-many-nodes';
            return;
          }
          const entry = makeOpaquePartEntry({
            name,
            id: part.id,
            contentType: part.contentType,
            xml,
          });
          const put = (): unknown => registry.schema.parts.set(name, entry);
          if (groups) groups.apart(put);
          else put();
          continue;
        }
        const visitError = visitNode(registry, part.root, null, 0, counts);
        if (visitError) {
          error = visitError;
          return;
        }
        registry.putXmlPart({
          name,
          id: part.id,
          rootLogicalId: idOf(part.root),
          contentType: part.contentType,
        });
      }
      let relationshipCount = 0;
      for (const records of pkg.relationships.values()) {
        for (const record of records) {
          relationshipCount += 1;
          if (relationshipCount > registry.limits.maxRelationships) {
            error = 'too-many-relationships';
            return;
          }
          if (record.ownerPart !== '/') {
            const ownerError = rejectPartName(record.ownerPart);
            if (ownerError) {
              error = ownerError;
              return;
            }
          }
          if (rejectDangerousKey(record.id)) {
            error = 'prototype-key';
            return;
          }
          registry.putRelationship({
            ownerPart: record.ownerPart,
            id: record.id,
            type: record.type,
            rawTarget: record.rawTarget,
            targetMode: record.targetMode,
            order: record.order,
          });
        }
      }
      for (const [extension, mediaType] of pkg.contentTypes.defaults) {
        if (rejectDangerousKey(extension)) {
          error = 'prototype-key';
          return;
        }
        registry.putContentTypeDefault(extension, mediaType);
      }
      for (const [partName, mediaType] of pkg.contentTypes.overrides) {
        const partError = rejectPartName(partName);
        if (partError) {
          error = partError;
          return;
        }
        registry.putContentTypeOverride(partName, mediaType);
      }
      for (const descriptor of binaries.descriptors) {
        registry.putBinary(descriptor);
      }
      // Initialization is the LAST write. Yjs commits everything already written when a limit
      // refusal stops this callback, so marking the room initialized first left a FAILED seed
      // advertising a joinable room: joiners passed the initialization wait and then hit
      // `document-id-mismatch`, and a retried `create` refused with `already-initialized`.
      // Order inside one transaction is invisible to a peer — the update applies atomically —
      // so writing the flag last only changes what a failed seed leaves behind: inert records
      // in a room that still reads uninitialized, which a retry overwrites.
      groups?.complete();
      recordSeed();
      writeSchemaVersions(registry.schema.meta);
      registry.schema.meta.set('mainDocumentPart', pkg.mainDocumentPart);
    }, BOOTSTRAP_ORIGIN);
  } finally {
    // TypeScript does not follow the assignment in the callback above.
    (groups as SeedGroups | null)?.close();
    registry.endBulkLoad();
  }
  return error ? { ok: false, code: error } : { ok: true };
}
