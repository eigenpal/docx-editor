// The unread parts of a package that a replica did not read from a file.
//
// The package reader lists each optional part that it kept as stored bytes in
// `OoxmlPackage.unreadParts` (see `ooxml-optional-parts.ts`). A collaboration room does not
// replicate that list: an unread part is in shared state as bytes, like media. A package
// materialized from shared state therefore has the bytes and no list. Without the list, the
// opened event reports no unread part, and the guards that protect an unread custom XML store
// (ECMA-376 Part 1, 15.2.5) and its Part Relationships part (ECMA-376 Part 2, 6.5.2.3) are off.
//
// This module derives the list for such a package with the reader's own rule: an XML-typed part
// that is only bytes, that an optional relationship alone targets, and that cannot be read. An
// entry of the installed package is carried when the bytes are equal, so the usual remote
// update parses nothing.

import { asciiFold } from './opc-names.ts';
import { optionalPartKeys, type OptionalPartRole } from './ooxml-optional-parts.ts';
import { parsedXmlContentType, type OoxmlPackage, type OoxmlUnreadPart } from './ooxml-package.ts';
import { readOoxmlPart, type OoxmlReadRejection } from './ooxml-tree.ts';
import { decodeXmlBytes } from './xml-bytes.ts';

/**
 * Why these bytes cannot be read, or null when they can. Keyed on the byte array, which a
 * replica keeps while the part does not change, so one part is parsed one time.
 */
const readFailures = new WeakMap<Uint8Array, OoxmlReadRejection | null>();

function readFailureOf(
  bytes: Uint8Array,
  partName: string,
  contentType: string
): OoxmlReadRejection | null {
  const known = readFailures.get(bytes);
  if (known !== undefined) return known;
  const decoded = decodeXmlBytes(bytes);
  const read = decoded.ok ? readOoxmlPart(decoded.xml, { name: partName, contentType }) : decoded;
  const failure = read.ok ? null : read.reason;
  readFailures.set(bytes, failure);
  return failure;
}

function bytesEqual(left: Uint8Array | undefined, right: Uint8Array): boolean {
  if (left === right) return true;
  if (!left || left.byteLength !== right.byteLength) return false;
  for (let index = 0; index < left.byteLength; index += 1) {
    if (left[index] !== right[index]) return false;
  }
  return true;
}

function sameUnreadParts(
  left: readonly OoxmlUnreadPart[],
  right: readonly OoxmlUnreadPart[]
): boolean {
  return left.length === right.length && left.every((entry, index) => entry === right[index]);
}

/**
 * `next` with the list of its unread parts, for a package that `installed` precedes on this
 * replica. Returns `next` itself when it already has a list or has no unread part.
 *
 * The parts are read with the default XML limits. A part that the opening replica refused for
 * a lower limit of its own, and that reads here, is not listed.
 */
export function withRemoteUnreadParts(next: OoxmlPackage, installed: OoxmlPackage): OoxmlPackage {
  if (next.unreadParts) return next;
  const previous = installed.unreadParts ?? [];
  // The byte map keeps its identity until a part that is bytes changes, so the usual remote
  // update keeps the installed list without a scan.
  if (next.partBytes === installed.partBytes) {
    if (previous.length === 0) return next;
    if (previous.every((entry) => !next.parts.has(entry.partName))) {
      return Object.freeze({ ...next, unreadParts: previous });
    }
  }
  let optional: ReadonlyMap<string, OptionalPartRole> | null = null;
  const unread: OoxmlUnreadPart[] = [];
  for (const [partName, bytes] of next.partBytes) {
    if (next.parts.has(partName)) continue;
    const contentType = parsedXmlContentType(partName, next.contentTypes);
    if (contentType === null) continue;
    const carried = previous.find((entry) => entry.partName === partName);
    if (carried && bytesEqual(installed.partBytes.get(partName), bytes)) {
      unread.push(carried);
      continue;
    }
    optional ??= optionalPartKeys([...next.relationships.values()].flat());
    const role = optional.get(asciiFold(partName));
    if (role === undefined) continue;
    const reason = readFailureOf(bytes, partName, contentType);
    if (reason !== null) unread.push(Object.freeze({ partName, reason, role }));
  }
  if (unread.length === 0) return next;
  return Object.freeze({
    ...next,
    unreadParts: sameUnreadParts(unread, previous) ? previous : Object.freeze(unread),
  });
}
