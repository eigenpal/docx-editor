/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// Package-level projections, cached across materialize passes.
//
// A pass that only moved node text still assembled the package from scratch: it decoded and
// sorted the whole relationship map twice, re-read every content-type entry, and rebuilt the
// part-bytes map from every binary descriptor. None of that can have changed unless package
// metadata changed, and the materializer already knows when it did — the same `packageChanged`
// flag that drives `.rels` projection. So everything here lives until a pass runs with that
// flag set, and a text-only remote keystroke performs zero relationship decodes.

import {
  buildRelationshipSet,
  partNameKey,
  resolveRelationship,
  type OoxmlExternalTarget,
  type OoxmlPackage,
  type OoxmlPart,
  type RelationshipRecord,
} from '@docx-editor.dev/core/store';
import type { EncodedRelationship } from './schema.ts';
import type { DocumentRegistry } from './registry.ts';
import type { BlobBytesStore } from './seed.ts';
import { relationshipsByOwner } from './materialize-rels.ts';
import { mergeCustomXmlRelationships } from './materialize-custom-xml.ts';
import { countBlobBytes } from './materialize-freeze.ts';
import { removedOwners } from './removed-part-relationships.ts';
import { unusedRelationships, unusedTargets } from './undone-resources.ts';

/** The validated relationship projection a package embeds. `null` means a duplicate id. */
export interface RelationshipAssembly {
  readonly byOwner: ReadonlyMap<string, readonly RelationshipRecord[]>;
  readonly externalTargets: readonly OoxmlExternalTarget[];
}

export class PackageProjectionCache {
  private decoded: readonly EncodedRelationship[] | null = null;
  private merged: {
    readonly custom: readonly EncodedRelationship[];
    readonly records: readonly EncodedRelationship[];
  } | null = null;
  private grouped: {
    readonly records: readonly EncodedRelationship[];
    readonly map: Map<string, EncodedRelationship[]>;
  } | null = null;
  private assembly: {
    readonly records: readonly EncodedRelationship[];
    readonly value: RelationshipAssembly | null;
  } | null = null;
  /** The owners the room removed (`removed-part-relationships.ts`), read once per records. */
  private removed: {
    readonly records: readonly EncodedRelationship[];
    readonly owners: readonly string[];
    /** Whether an undo took out any of the records (`undone-resources.ts`). */
    readonly undone: boolean;
  } | null = null;
  private visible: {
    readonly records: readonly EncodedRelationship[];
    readonly hidden: string;
    readonly value: readonly EncodedRelationship[];
    /** The part-name keys of the files that only hidden, undone relationships target. */
    readonly unused: ReadonlySet<string>;
    /** Those relationships, which new IDs and part names avoid. */
    readonly kept: Pick<OoxmlPackage, 'hiddenRelationships'>;
  } | null = null;
  private defaults: ReadonlyMap<string, string> | null = null;
  private overrides: ReadonlyMap<string, string> | null = null;
  private partBytes: Map<string, Uint8Array> | null = null;
  /** The files the package shows, for the full set and the unused files they leave out. */
  private shownBytes: {
    readonly all: Map<string, Uint8Array>;
    readonly unused: ReadonlySet<string>;
    readonly value: Map<string, Uint8Array>;
  } | null = null;
  /** Media payload per storage key, with the digest it was read for. Survives invalidation. */
  private readonly blobBytes = new Map<string, { digest: string; bytes: Uint8Array }>();

  constructor(private readonly registry: DocumentRegistry) {}

  /** Drop every projection of package metadata. Blob payloads stay; digests vouch for them. */
  invalidate(): void {
    this.decoded = null;
    this.merged = null;
    this.grouped = null;
    this.assembly = null;
    this.removed = null;
    this.visible = null;
    this.defaults = null;
    this.overrides = null;
    this.partBytes = null;
    this.shownBytes = null;
  }

  /** The replicated relationships with the customXml repair folded in, decoded at most once. */
  projected(custom: readonly EncodedRelationship[]): readonly EncodedRelationship[] {
    if (!this.decoded) {
      this.decoded = this.registry.relationships();
      this.merged = null;
    }
    // `grouped` and `assembly` key on the record array's identity themselves, so a pass that
    // hands in a fresh empty `custom` array keeps them: the merged records stay `decoded`.
    if (!this.merged || this.merged.custom !== custom) {
      this.merged = {
        custom,
        records:
          custom.length === 0 ? this.decoded : mergeCustomXmlRelationships(this.decoded, custom),
      };
    }
    return this.merged.records;
  }

  /**
   * The records the package shows: without the relationships of a part the room removed,
   * unless `parts`, the parts this pass built, still holds a part under that name. A write to
   * the parts map invalidates this, as it can remove or restore an owner. The result keeps
   * its identity while nothing it hides changes, so the projections keyed on it stay cached.
   * It also leaves out the relationships that an undo took out and nothing in `parts` names.
   */
  shown(
    custom: readonly EncodedRelationship[],
    parts: ReadonlyMap<string, OoxmlPart>
  ): readonly EncodedRelationship[] {
    const records = this.projected(custom);
    if (this.removed?.records !== records) {
      const owners = removedOwners(this.registry.schema, records);
      this.removed = { records, owners, undone: records.some((record) => record.undone) };
    }
    if (this.removed.owners.length === 0 && !this.removed.undone) return records;
    const hidden = this.removed.owners.filter((owner) => !parts.has(owner));
    const unused = unusedRelationships(records, parts);
    const key = [...hidden, ...[...unused].map((r) => `${r.ownerPart}\t${r.id}`)].join('\n');
    if (this.visible?.records !== records || this.visible.hidden !== key) {
      const drop = new Set(hidden);
      this.visible = {
        records,
        hidden: key,
        value:
          key === ''
            ? records
            : records.filter((record) => !drop.has(record.ownerPart) && !unused.has(record)),
        unused: unusedTargets(records, unused),
        kept: unused.size === 0 ? {} : { hiddenRelationships: [...unused] },
      };
    }
    return this.visible.value;
  }

  /**
   * The relationships that `shown` found unused, as a package names them. A new picture must not
   * take the ID or the file name of one: the undo of that picture, or the redo of the hidden
   * one, would then show the wrong file.
   */
  hidden(): Pick<OoxmlPackage, 'hiddenRelationships'> {
    return this.removed?.undone ? (this.visible?.kept ?? {}) : {};
  }

  /** The records by owner; with `parts`, only the records the package shows (`shown`). */
  groupedByOwner(
    custom: readonly EncodedRelationship[],
    parts?: ReadonlyMap<string, OoxmlPart>
  ): Map<string, EncodedRelationship[]> {
    const records = parts ? this.shown(custom, parts) : this.projected(custom);
    if (!this.grouped || this.grouped.records !== records) {
      this.grouped = { records, map: relationshipsByOwner(records) };
    }
    return this.grouped.map;
  }

  relationshipAssembly(
    custom: readonly EncodedRelationship[],
    parts: ReadonlyMap<string, OoxmlPart>
  ): RelationshipAssembly | null {
    const records = this.shown(custom, parts);
    if (!this.assembly || this.assembly.records !== records) {
      this.assembly = { records, value: assembleRelationships(records as RelationshipRecord[]) };
    }
    return this.assembly.value;
  }

  contentTypeDefaults(): ReadonlyMap<string, string> {
    return (this.defaults ??= this.registry.contentTypeDefaults());
  }

  /** The declared content types, without those of files that `shown` found unused. */
  contentTypeOverrides(): ReadonlyMap<string, string> {
    const overrides = (this.overrides ??= this.registry.contentTypeOverrides());
    const unused = this.visible?.unused;
    if (!unused || unused.size === 0) return overrides;
    return new Map([...overrides].filter(([name]) => !unused.has(partNameKey(name))));
  }

  /** The files of {@link resolvePartBytes} that the package shows, or null for a missing one. */
  shownPartBytes(blobs: BlobBytesStore): Map<string, Uint8Array> | null {
    const all = this.resolvePartBytes(blobs);
    const unused = this.visible?.unused;
    if (!all || !unused || unused.size === 0) return all;
    if (this.shownBytes?.all !== all || this.shownBytes.unused !== unused) {
      // A storage key can leave out the first slash of the part name.
      const keyOf = (name: string) => partNameKey(name.startsWith('/') ? name : `/${name}`);
      const value = new Map([...all].filter(([name]) => !unused.has(keyOf(name))));
      this.shownBytes = { all, unused, value };
    }
    return this.shownBytes.value;
  }

  /**
   * Media bytes for every binary part, keyed the way the package wants them.
   *
   * The blob store returns a defensive copy on every read, and a descriptor names its bytes
   * by content digest — so a descriptor whose digest is unchanged names bytes this cache
   * already holds. Re-reading them would copy every image in the document to learn they are
   * the same images, on every pass, which is to say on every received character. The map
   * itself is reused across passes too, until a package write invalidates it: no descriptor
   * can change without one.
   */
  resolvePartBytes(blobs: BlobBytesStore): Map<string, Uint8Array> | null {
    if (this.partBytes) return this.partBytes;
    const partBytes = new Map<string, Uint8Array>();
    const live = new Set<string>();
    for (const descriptor of this.registry.binaries()) {
      live.add(descriptor.storageKey);
      const held = this.blobBytes.get(descriptor.storageKey);
      if (held && held.digest === descriptor.digest) {
        partBytes.set(descriptor.storageKey, held.bytes);
        continue;
      }
      const bytes = blobs.get(descriptor.digest);
      if (!bytes) return null;
      countBlobBytes(bytes.length);
      this.blobBytes.set(descriptor.storageKey, { digest: descriptor.digest, bytes });
      partBytes.set(descriptor.storageKey, bytes);
    }
    for (const key of [...this.blobBytes.keys()]) {
      if (!live.has(key)) this.blobBytes.delete(key);
    }
    this.partBytes = partBytes;
    return partBytes;
  }
}

function assembleRelationships(
  records: readonly RelationshipRecord[]
): RelationshipAssembly | null {
  const set = buildRelationshipSet(records);
  if (!set.ok) return null;
  const externalTargets: OoxmlExternalTarget[] = [];
  for (const record of records) {
    const resolved = resolveRelationship(record);
    if (resolved.mode === 'External') {
      externalTargets.push({
        ownerPart: record.ownerPart,
        id: record.id,
        type: record.type,
        rawTarget: record.rawTarget,
        sinkSafe: resolved.sinkSafe.ok,
      });
    }
  }
  return { byOwner: set.byOwner, externalTargets: Object.freeze(externalTargets) };
}
