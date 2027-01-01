// The document of a collaboration session, for an editor that opens it without DOCX bytes.
//
// A session holds its room as a package already. An editor that has the session opens that
// package, so no host has to write a DOCX file only for the editor to read it again. The facade
// carries a document as bytes until it mounts, so a document without bytes gets a stand-in.

import type { EditorCollaborationSession } from '../collaboration/index.ts';
import { readOoxmlPackageSteps, type OoxmlPackage } from '../store/package/ooxml-package.ts';
import type {
  OoxmlPackageLimits,
  OoxmlPackagePrefixListener,
  OoxmlPackageResult,
} from '../store/package/ooxml-package.ts';
import type { OoxmlNode } from '../store/package/ooxml-tree.ts';
import { openPackageSteps } from '../store/store/opening-package.ts';

/** The part of a session that the open path reads. */
export type RoomDocumentSource = Pick<
  EditorCollaborationSession,
  'openingPackage' | 'wroteDocument'
>;

/** About how many bytes the parts of a document take, uncompressed. */
export interface DocumentSize {
  readonly mainPart: number;
  readonly total: number;
}

/** The stand-ins, and the size of the document each one stands for. */
const standIns = new WeakMap<Uint8Array, DocumentSize>();

/**
 * What an editor opens when its host passes no document: a stand-in for the document of
 * `session`, or undefined when no session offers one. The mount reads the session again, so
 * the stand-in never holds content.
 */
export function roomDocument(session: RoomDocumentSource | undefined): Uint8Array | undefined {
  const shared = session?.openingPackage?.();
  if (!shared) return undefined;
  // Not empty: zero bytes open as a blank document.
  const standIn = new Uint8Array(1);
  standIns.set(standIn, sizeOf(shared));
  return standIn;
}

/** The size of the document that `bytes` stand for, or null when they are a file. */
export function roomDocumentSize(bytes: Uint8Array): DocumentSize | null {
  return standIns.get(bytes) ?? null;
}

/**
 * Read the document of `session` when `bytes` stand for it or are the file it wrote, else read
 * `bytes`. When the session's document does not open, the file it wrote does, and the session
 * then reports its own failure. `onPrefix` hears the first blocks of a very long file, as
 * `readOoxmlPackageSteps` tells them.
 */
export function* readDocumentSteps(
  bytes: Uint8Array,
  session: RoomDocumentSource | undefined,
  limits: OoxmlPackageLimits | undefined,
  onPrefix?: OoxmlPackagePrefixListener
): Generator<void, OoxmlPackageResult> {
  const standIn = standIns.has(bytes);
  const shared =
    standIn || session?.wroteDocument?.(bytes) ? session?.openingPackage?.() : undefined;
  if (shared) {
    const opened = yield* openPackageSteps(shared, limits);
    if (opened.ok || standIn) return opened;
  }
  return yield* readOoxmlPackageSteps(bytes, limits, onPrefix);
}

function sizeOf(pkg: OoxmlPackage): DocumentSize {
  let total = 0;
  let mainPart = 0;
  for (const [name, part] of pkg.parts) {
    const size = markupSizeOf(part.root);
    if (name === pkg.mainDocumentPart) mainPart = size;
    total += size;
  }
  for (const [name, bytes] of pkg.partBytes) if (!pkg.parts.has(name)) total += bytes.byteLength;
  return { mainPart, total };
}

/** One pass over the nodes, without a serializer: names twice, attributes, and text. */
function markupSizeOf(root: OoxmlNode): number {
  let size = 0;
  const pending: OoxmlNode[] = [root];
  for (let node = pending.pop(); node; node = pending.pop()) {
    if (node.kind === 'textValue') {
      size += node.value.length;
      continue;
    }
    const tag = node.localName.length + (node.prefix ? node.prefix.length + 1 : 0);
    size += node.children.length > 0 ? 2 * tag + 5 : tag + 3;
    for (const attribute of node.attributes) {
      const prefix = attribute.prefix ? attribute.prefix.length + 1 : 0;
      size += prefix + attribute.localName.length + attribute.value.length + 4;
    }
    for (const child of node.children) pending.push(child);
  }
  return size;
}
