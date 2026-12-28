/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// The document an editor opens for a session. The session has the room's package in memory, so
// an editor that has the session needs no DOCX file. A host that wants the file reads
// `handle.document`, and the bytes are written then.

import {
  opensAsPackage,
  writeOoxmlPackageKeepingRevisionIds,
  type OoxmlPackage,
} from '@docx-editor.dev/core/store';
import type { DocumentRegistry, PackageMaterializer } from './document/index.ts';
import { droppedContentDetail, packageVersionFailure } from './document/schema.ts';
import { limitFailure } from './resource-pressure.ts';
import type { SharedBlobStore } from './shared-blob-store.ts';

/** The DOCX files that rooms wrote; see `wroteDocument`. */
const written = new WeakSet<Uint8Array>();

/** Whether a room wrote `document`. An editor that gets it opens the session's document. */
export function wroteDocument(document: Uint8Array): boolean {
  return written.has(document);
}

/** What shared state shows, or the last document it could show. */
export class OpeningView {
  constructor(
    private readonly registry: DocumentRegistry,
    private readonly blobs: SharedBlobStore,
    private readonly materializer: PackageMaterializer,
    /** Always the package the editor holds, so it keeps no older document in memory. */
    private last: OoxmlPackage
  ) {}

  /** The editor shows `pkg`, which a later opening falls back to. */
  keep(pkg: OoxmlPackage): void {
    this.last = pkg;
  }

  /**
   * The same checks as the publish to an attached editor (`publishSharedToPort`), without its
   * reports: the attach that follows this read publishes, and reports what is wrong.
   */
  readonly read = (): OoxmlPackage => {
    try {
      if (packageVersionFailure(this.registry.schema.meta)) return this.last;
      if (limitFailure(this.registry, this.blobs)) return this.last;
      const shown = this.materializer.current();
      if (!shown.ok || this.blobs.poisonedDigest() || droppedContentDetail(shown.issues)) {
        return this.last;
      }
      if (shown.package === this.last || opensAsPackage(shown.package)) this.last = shown.package;
    } catch {
      // Shared state that throws is damaged. The attach reports it.
    }
    return this.last;
  };
}

/**
 * The room's DOCX bytes, written when a host first reads them. A room that no file can hold
 * writes now, so it refuses the join.
 */
export function bytesOnRead(
  pkg: OoxmlPackage
): (session: { openingPackage(): OoxmlPackage }) => Uint8Array {
  let bytes = opensAsPackage(pkg) ? null : write(pkg);
  return (session) => (bytes ??= write(session.openingPackage()));
}

function write(pkg: OoxmlPackage): Uint8Array {
  const bytes = writeOoxmlPackageKeepingRevisionIds(pkg);
  written.add(bytes);
  return bytes;
}
