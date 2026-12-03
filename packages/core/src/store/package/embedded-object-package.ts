// The package parts of an embedded object: read its preview and data bytes, add a new data part,
// and drop the old parts a replacement leaves unreferenced. DOM-free.
//
// The data part is an Embedded Object part (ECMA-376 Part 1, 15.2.10) or an Embedded Package
// part (Part 1, 15.2.11). Its bytes are attacker-controlled: they are copied, sized, and
// checked for a compound-file or ZIP signature, and never parsed or run. A linked object's target is
// an external relationship, which is never resolved or fetched.

import { partNumberCandidates } from './actor-scoped-ids.ts';
import { canonicalMediaReferenceCount } from './canonical-media-references.ts';
import {
  recordDeleteBinary,
  recordDeleteContentTypeOverride,
  runWithoutJournalCapture,
} from './canonical-primitive-capture.ts';
import { resolveContentType } from './content-types.ts';
import { withBinaryPart, removeOwnerRelationship } from './drawing-package-edit.ts';
import type { EmbeddedObjectMarkup } from './embedded-object.ts';
import { withoutContentTypeOverride } from './hf-lifecycle-shell.ts';
import { normalizePartName, partNameKey, resolveInternalTarget } from './opc-names.ts';
import type { OoxmlPackage } from './ooxml-package.ts';
import { withRelationship, withRelationshipsPartFor } from './package-edit.ts';
import { IMAGE_RELATIONSHIP_TYPE } from './relationships.ts';

const OFFICE_RELATIONSHIPS = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
/** The relationship to an Embedded Object part (Part 1, 15.2.10). */
export const OLE_OBJECT_RELATIONSHIP_TYPE = `${OFFICE_RELATIONSHIPS}/oleObject`;
/** The relationship to an Embedded Package part (Part 1, 15.2.11). */
export const EMBEDDED_PACKAGE_RELATIONSHIP_TYPE = `${OFFICE_RELATIONSHIPS}/package`;
/** The content type of a new Embedded Object part. */
export const OLE_OBJECT_CONTENT_TYPE = 'application/vnd.openxmlformats-officedocument.oleObject';
/** The signature of a compound file, the storage an Embedded Object part holds. */
const COMPOUND_FILE_SIGNATURE = [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1];
/** The signature of a ZIP local file header, the start of an Embedded Package part. */
const ZIP_SIGNATURE = [0x50, 0x4b, 0x03, 0x04];
/** The storage of a data part: a compound file (15.2.10) or a ZIP package (15.2.11). */
export type EmbeddedObjectDataKind = 'compound' | 'package';
/** The content type of a new Embedded Package part whose original states none. */
const PACKAGE_FALLBACK_CONTENT_TYPE = 'application/octet-stream';
/** The largest data part a replacement writes: 64 MiB. */
export const MAX_EMBEDDED_OBJECT_DATA_BYTES = 64 * 1024 * 1024;

/** One resolved part of an embedded object. */
export interface EmbeddedObjectPart {
  readonly partName: string;
  /** The content type, reduced to a safe token; `application/octet-stream` otherwise. */
  readonly mime: string;
  readonly bytes: Uint8Array;
}

/** The parts an embedded object's markup names, resolved in `pkg`. */
export interface EmbeddedObjectParts {
  readonly preview: EmbeddedObjectPart | null;
  readonly data: EmbeddedObjectPart | null;
  /** The storage the data relationship names; a replacement must use the same one. */
  readonly dataKind: EmbeddedObjectDataKind;
  /** The data relationship is external (a linked object). Its target is never read. */
  readonly external: boolean;
}

const SAFE_MIME = /^(?:image|application)\/[a-z0-9][a-z0-9.+-]{0,126}$/;

function safeMime(raw: string | null, family: 'image' | 'application'): string {
  const value = raw?.trim().toLowerCase() ?? '';
  return SAFE_MIME.test(value) && value.startsWith(`${family}/`)
    ? value
    : 'application/octet-stream';
}

/** The binary parts of each package by normalized name, built once per `partBytes` map. */
const binaryIndexes = new WeakMap<OoxmlPackage['partBytes'], Map<string, Uint8Array>>();

function storedBytes(pkg: OoxmlPackage, partName: string): Uint8Array | null {
  let index = binaryIndexes.get(pkg.partBytes);
  if (!index) {
    index = new Map();
    for (const [name, bytes] of pkg.partBytes) {
      const normalized = normalizePartName(name);
      const key = normalized.ok ? partNameKey(normalized.partName) : null;
      if (key !== null && !index.has(key)) index.set(key, bytes);
    }
    binaryIndexes.set(pkg.partBytes, index);
  }
  return index.get(partNameKey(partName)) ?? null;
}

type RelationshipEntry = NonNullable<ReturnType<OoxmlPackage['relationships']['get']>>[number];
type RelationshipIndex = {
  /** The first internal relationship with each id. */
  readonly internal: ReadonlyMap<string, RelationshipEntry>;
  /** The first relationship with each id, of any target mode. */
  readonly any: ReadonlyMap<string, RelationshipEntry>;
};
/** Relationship lists are immutable, so an index per list keeps a listing linear. */
const relationshipIndexes = new WeakMap<readonly RelationshipEntry[], RelationshipIndex>();
const EMPTY_INDEX: RelationshipIndex = { internal: new Map(), any: new Map() };

function relationshipIndex(pkg: OoxmlPackage, owner: string): RelationshipIndex {
  const records = pkg.relationships.get(owner);
  if (!records) return EMPTY_INDEX;
  let index = relationshipIndexes.get(records);
  if (!index) {
    const internal = new Map<string, RelationshipEntry>();
    const any = new Map<string, RelationshipEntry>();
    for (const record of records) {
      if (!any.has(record.id)) any.set(record.id, record);
      if (record.targetMode !== 'External' && !internal.has(record.id))
        internal.set(record.id, record);
    }
    index = { internal, any };
    relationshipIndexes.set(records, index);
  }
  return index;
}

const externalIndexes = new WeakMap<OoxmlPackage['externalTargets'], ReadonlySet<string>>();

/** Whether `owner` has an external relationship `id`. */
function isExternalRelationship(pkg: OoxmlPackage, owner: string, id: string): boolean {
  let index = externalIndexes.get(pkg.externalTargets);
  if (!index) {
    index = new Set(pkg.externalTargets.map((entry) => `${entry.ownerPart}\u0000${entry.id}`));
    externalIndexes.set(pkg.externalTargets, index);
  }
  return index.has(`${owner}\u0000${id}`);
}

function resolvedPart(
  pkg: OoxmlPackage,
  owner: string,
  relationshipId: string | null,
  types: readonly string[],
  family: 'image' | 'application'
): EmbeddedObjectPart | null {
  if (relationshipId === null) return null;
  const record = relationshipIndex(pkg, owner).internal.get(relationshipId);
  if (!record || !types.includes(record.type)) return null;
  const target = resolveInternalTarget(owner, record.rawTarget);
  if (!target.ok) return null;
  const bytes = storedBytes(pkg, target.partName);
  if (!bytes) return null;
  const type = resolveContentType(pkg.contentTypes, target.partName);
  return {
    partName: target.partName,
    mime: safeMime(type.ok ? type.contentType : null, family),
    bytes,
  };
}

/** The preview and data parts of `markup` in `owner`. Bytes are the package's own; copy them. */
export function embeddedObjectParts(
  pkg: OoxmlPackage,
  owner: string,
  markup: EmbeddedObjectMarkup
): EmbeddedObjectParts {
  const external =
    markup.dataRelationshipId !== null &&
    isExternalRelationship(pkg, owner, markup.dataRelationshipId);
  const dataRecord =
    markup.dataRelationshipId === null
      ? undefined
      : relationshipIndex(pkg, owner).any.get(markup.dataRelationshipId);
  return {
    dataKind: dataRecord?.type === EMBEDDED_PACKAGE_RELATIONSHIP_TYPE ? 'package' : 'compound',
    preview: resolvedPart(
      pkg,
      owner,
      markup.previewRelationshipId,
      [IMAGE_RELATIONSHIP_TYPE],
      'image'
    ),
    data: external
      ? null
      : resolvedPart(
          pkg,
          owner,
          markup.dataRelationshipId,
          [OLE_OBJECT_RELATIONSHIP_TYPE, EMBEDDED_PACKAGE_RELATIONSHIP_TYPE],
          'application'
        ),
    external,
  };
}

/** The storage `bytes` start with, or null when they are no sized compound file or ZIP. */
export function embeddedObjectDataKind(bytes: Uint8Array): EmbeddedObjectDataKind | null {
  if (bytes.byteLength < 22 || bytes.byteLength > MAX_EMBEDDED_OBJECT_DATA_BYTES) return null;
  if (ZIP_SIGNATURE.every((byte, index) => bytes[index] === byte)) return 'package';
  return bytes.byteLength >= 512 &&
    COMPOUND_FILE_SIGNATURE.every((byte, index) => bytes[index] === byte)
    ? 'compound'
    : null;
}

/** Each internal relationship of `ids` in `owner` with the part it targets, for cleanup. */
export function relationshipTargets(
  pkg: OoxmlPackage,
  owner: string,
  ids: readonly string[]
): { readonly relationshipId: string; readonly partName: string | null }[] {
  const index = relationshipIndex(pkg, owner).internal;
  return ids.map((relationshipId) => {
    const record = index.get(relationshipId);
    const target = record ? resolveInternalTarget(owner, record.rawTarget) : null;
    return { relationshipId, partName: target?.ok ? target.partName : null };
  });
}

/** Whether `bytes` can be the data part of an embedded object, of `kind` when given. */
export function isEmbeddedObjectData(bytes: Uint8Array, kind?: EmbeddedObjectDataKind): boolean {
  const actual = embeddedObjectDataKind(bytes);
  return actual !== null && (kind === undefined || actual === kind);
}

/**
 * The extensions a new Embedded Package part (Part 1, 15.2.11) keeps from the old one: ZIP
 * package formats. Any other, such as `xml` or `rels`, becomes `bin`, so a new part never
 * takes a name that a package reader treats as markup.
 */
const PACKAGE_EXTENSIONS = new Set([
  'zip',
  'docx',
  'docm',
  'dotx',
  'dotm',
  'xlsx',
  'xlsm',
  'xlsb',
  'xltx',
  'xltm',
  'pptx',
  'pptm',
  'potx',
  'potm',
  'ppsx',
  'ppsm',
  'sldx',
  'vsdx',
  'vsdm',
  'vstx',
]);

/** A short lowercase file extension of `partName`, or null. */
function extensionOf(partName: string | undefined): string | null {
  const match = /\.([a-z0-9]{1,8})$/i.exec(partName ?? '');
  return match ? match[1]!.toLowerCase() : null;
}

/** The part-name keys of one part map, built once per map, so each lookup costs O(1). */
const partNameKeys = new WeakMap<ReadonlyMap<string, unknown>, ReadonlySet<string>>();
let partNameIndexBuilds = 0;
/** How many part-name indexes have been built, for tests of the cache. @internal */
export const partNameIndexBuildCount = (): number => partNameIndexBuilds;

function partNameKeysOf(map: ReadonlyMap<string, unknown>): ReadonlySet<string> {
  let keys = partNameKeys.get(map);
  if (!keys) {
    partNameIndexBuilds += 1;
    const built = new Set<string>();
    for (const name of map.keys()) {
      const normalized = normalizePartName(name);
      if (normalized.ok) built.add(partNameKey(normalized.partName));
    }
    partNameKeys.set(map, (keys = built));
  }
  return keys;
}

export function partPresent(pkg: OoxmlPackage, canonical: string): boolean {
  const key = partNameKey(canonical);
  return partNameKeysOf(pkg.partBytes).has(key) || partNameKeysOf(pkg.parts).has(key);
}

/** Why `withEmbeddedObjectData` wrote nothing. */
export type EmbeddedObjectDataRefusal =
  | 'embedded-object-invalid-data'
  | 'embedded-object-owner-unsupported'
  | 'embedded-object-no-part-name'
  | 'embedded-object-relationship-unwritable';

/**
 * Whether the part `owner` can take a new data part. The new part goes in `/word/embeddings/`,
 * so its owner must be a part in `/word/`.
 */
export function takesEmbeddedObjectData(owner: string): boolean {
  return owner.slice(0, owner.lastIndexOf('/') + 1) === '/word/';
}

/**
 * Add `bytes` as a new data part of `owner` of the same storage as `like`: an Embedded Object
 * part (15.2.10) or an Embedded Package part (15.2.11) with the content type and extension of
 * the old part. Adds the part, its content type, and the relationship. A refusal names why:
 * bytes of another storage, an owner outside `/word/`, no free part name, or a relationship
 * that cannot be written.
 */
export function withEmbeddedObjectData(
  pkg: OoxmlPackage,
  owner: string,
  bytes: Uint8Array,
  like: Pick<EmbeddedObjectParts, 'data' | 'dataKind'>
):
  | {
      readonly ok: true;
      readonly pkg: OoxmlPackage;
      readonly partName: string;
      readonly relationshipId: string;
    }
  | { readonly ok: false; readonly detail: EmbeddedObjectDataRefusal } {
  const refuse = (detail: EmbeddedObjectDataRefusal) => ({ ok: false, detail }) as const;
  if (!isEmbeddedObjectData(bytes, like.dataKind)) return refuse('embedded-object-invalid-data');
  if (!takesEmbeddedObjectData(owner)) return refuse('embedded-object-owner-unsupported');
  const embedded = like.dataKind === 'package';
  const stem = embedded ? 'embeddedPackage' : 'oleObject';
  const kept = embedded ? extensionOf(like.data?.partName) : null;
  const extension = kept !== null && PACKAGE_EXTENSIONS.has(kept) ? kept : 'bin';
  const contentType = embedded
    ? like.data && !/xml$/.test(like.data.mime)
      ? like.data.mime
      : PACKAGE_FALLBACK_CONTENT_TYPE
    : OLE_OBJECT_CONTENT_TYPE;
  let canonical: string | null = null;
  for (const index of partNumberCandidates(1_000_000)) {
    const candidate = `/word/embeddings/${stem}${index}.${extension}`;
    if (!partPresent(pkg, candidate)) {
      canonical = candidate;
      break;
    }
  }
  if (canonical === null) return refuse('embedded-object-no-part-name');
  const stored = withBinaryPart(pkg, canonical, bytes, contentType);
  const related = withRelationship(
    withRelationshipsPartFor(stored, owner),
    owner,
    embedded ? EMBEDDED_PACKAGE_RELATIONSHIP_TYPE : OLE_OBJECT_RELATIONSHIP_TYPE,
    canonical.slice('/word/'.length)
  );
  return related.ok
    ? { ok: true, pkg: related.pkg, partName: canonical, relationshipId: related.relationshipId }
    : refuse('embedded-object-relationship-unwritable');
}

/** Whether any relationship or authored reference in the package still reaches `partName`. */
export function partReferenced(pkg: OoxmlPackage, partName: string): boolean {
  const key = partNameKey(partName);
  for (const [owner, records] of pkg.relationships) {
    for (const record of records) {
      if (record.targetMode === 'External') continue;
      const target = resolveInternalTarget(owner, record.rawTarget);
      if (target.ok && partNameKey(target.partName) === key) return true;
    }
  }
  return false;
}

/** Remove `partName` and its content-type override when nothing reaches it any more. */
export function withoutUnreferencedPart(pkg: OoxmlPackage, partName: string): OoxmlPackage {
  if (partReferenced(pkg, partName)) return pkg;
  const key = partNameKey(partName);
  let removedName: string | null = null;
  let overrideRemoved = false;
  const next = runWithoutJournalCapture(() => {
    const partBytes = new Map(pkg.partBytes);
    for (const name of pkg.partBytes.keys()) {
      const normalized = normalizePartName(name);
      if (normalized.ok && partNameKey(normalized.partName) === key) {
        partBytes.delete(name);
        removedName = name;
      }
    }
    if (removedName === null) return pkg;
    const without = Object.freeze({ ...pkg, partBytes });
    const withoutOverride = withoutContentTypeOverride(without, partName);
    overrideRemoved = withoutOverride !== null && withoutOverride !== without;
    return withoutOverride ?? without;
  });
  // Recorded outside the suppressed frame, so peers drop the part and its `Override` too.
  if (next !== pkg && removedName !== null) {
    recordDeleteBinary(removedName);
    if (overrideRemoved) recordDeleteContentTypeOverride(partName);
  }
  return next;
}

/**
 * After a replacement, drop each old relationship that no markup in `owner` names any more,
 * then each old part that no relationship reaches. A part another object or picture still uses
 * stays.
 *
 * The scan is bounded (`canonicalMediaReferenceCount`: 50,000 nodes, depth 64). The package
 * has no relationship reference index, so a part too large to scan keeps its old relationship
 * and part: the saved file is valid and larger, and no reference breaks. This is intentional.
 */
export function withoutOrphanedObjectParts(
  pkg: OoxmlPackage,
  owner: string,
  previous: readonly { readonly relationshipId: string | null; readonly partName: string | null }[]
): OoxmlPackage {
  let next = pkg;
  for (const { relationshipId } of previous) {
    if (relationshipId === null || !next.parts.get(owner)) continue;
    const references = canonicalMediaReferenceCount(
      next.parts.get(owner)!.root,
      new Set([relationshipId])
    );
    if (references.count > 0 || references.truncated) continue;
    next = removeOwnerRelationship(next, owner, relationshipId) ?? next;
  }
  for (const { partName } of previous) {
    if (partName !== null) next = withoutUnreferencedPart(next, partName);
  }
  return next;
}
