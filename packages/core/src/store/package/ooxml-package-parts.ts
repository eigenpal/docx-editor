// Reading the XML parts of a package into canonical trees, in steps.

import { documentPrefix, wantsDocumentPrefix } from './document-prefix.ts';
import type { OptionalPartRole } from './ooxml-optional-parts.ts';
import type { OoxmlUnreadPart } from './ooxml-package.ts';
import { readOoxmlPartSteps } from './ooxml-part-steps.ts';
import type { OoxmlPart, OoxmlReadRejection } from './ooxml-tree.ts';
import { asciiFold, normalizePartName } from './opc-names.ts';
import { decodeXmlBytes } from './xml-bytes.ts';
import type { XmlLimits } from './xml-reader.ts';

export interface XmlPartsSource {
  /** Every part of the package by canonical name, in the order the archive stores them. */
  readonly entries: ReadonlyMap<string, Uint8Array>;
  /** The content type of a part to parse, or null for a part that stays bytes. */
  readonly contentTypeOf: (partName: string) => string | null;
  /** The parts that stay bytes when they cannot be read (`optionalPartKeys`). */
  readonly optional: ReadonlyMap<string, OptionalPartRole>;
  readonly maxXmlParts: number;
  readonly xml: XmlLimits | undefined;
  readonly mainDocumentPart: string;
  /**
   * Told once about the first blocks of a very long main part: every other part, and a main
   * part of those blocks (`document-prefix.ts`). That main part then reads last.
   */
  readonly onPrefix?: (
    parts: ReadonlyMap<string, OoxmlPart>,
    unreadParts: readonly OoxmlUnreadPart[]
  ) => void;
}

type XmlPartsRejection = OoxmlReadRejection | 'too-many-xml-parts' | 'bad-relationship-target';

type XmlPartsResult =
  | {
      readonly ok: true;
      readonly parts: ReadonlyMap<string, OoxmlPart>;
      readonly unreadParts: readonly OoxmlUnreadPart[];
    }
  | { readonly ok: false; readonly reason: XmlPartsRejection; readonly detail?: string };

/** Read every XML part of `source`, bounded, yielding between units of work. */
export function* readXmlPartsSteps(source: XmlPartsSource): Generator<void, XmlPartsResult> {
  const { entries, optional, mainDocumentPart, onPrefix } = source;
  const parts = new Map<string, OoxmlPart>();
  const unreadParts: OoxmlUnreadPart[] = [];
  /** An optional part that cannot be read stays bytes; any other part refuses the package. */
  const keepsBytes = (partName: string, reason: OoxmlReadRejection): boolean => {
    const role = reason === 'invalid-limits' ? undefined : optional.get(asciiFold(partName));
    if (role === undefined) return false;
    unreadParts.push(Object.freeze({ partName, reason, role }));
    return true;
  };
  /** A main part that waits for the other parts, so its first page can show with them. */
  let last: { readonly name: string; readonly contentType: string; readonly xml: string } | null =
    null;
  for (const [partName, data] of entries) {
    const contentType = source.contentTypeOf(partName);
    if (contentType === null) continue;
    // An unread part was a parse attempt too, so it counts against the cap.
    if (parts.size + unreadParts.length + (last ? 1 : 0) >= source.maxXmlParts) {
      return { ok: false, reason: 'too-many-xml-parts' };
    }
    // Re-normalize even though `readZip` already did: this is the name that becomes a node
    // identity prefix, and it must not be reachable through a second, unchecked route.
    const normalized = normalizePartName(partName);
    if (!normalized.ok) {
      return {
        ok: false,
        reason: 'bad-relationship-target',
        detail: `${partName}: ${normalized.reason}`,
      };
    }
    const name = normalized.partName;
    const decoded = decodeXmlBytes(data, source.xml);
    if (!decoded.ok) {
      if (keepsBytes(name, decoded.reason)) continue;
      return { ok: false, reason: decoded.reason, detail: partName };
    }
    if (onPrefix && partName === mainDocumentPart && wantsDocumentPrefix(decoded.xml)) {
      last = { name, contentType, xml: decoded.xml };
      yield;
      continue;
    }
    const read = yield* readOoxmlPartSteps(decoded.xml, { name, contentType }, source.xml);
    if (!read.ok) {
      if (keepsBytes(name, read.reason)) continue;
      return { ok: false, reason: read.reason, detail: partName };
    }
    parts.set(name, read.part);
  }
  if (last === null) return { ok: true, parts, unreadParts };

  const { name, contentType, xml } = last;
  const read = yield* readOoxmlPartSteps(xml, { name, contentType }, source.xml, {
    root: (reader) => documentPrefix(reader, xml),
    read: (part) =>
      onPrefix!(inStoredOrder(entries, new Map(parts).set(name, part)), [...unreadParts]),
  });
  if (!read.ok) return { ok: false, reason: read.reason, detail: name };
  return { ok: true, parts: inStoredOrder(entries, parts.set(name, read.part)), unreadParts };
}

/** `parts` in the order the archive stores them, which the part that read last left. */
function inStoredOrder(
  entries: ReadonlyMap<string, Uint8Array>,
  parts: ReadonlyMap<string, OoxmlPart>
): ReadonlyMap<string, OoxmlPart> {
  const ordered = new Map<string, OoxmlPart>();
  for (const name of entries.keys()) {
    const normalized = normalizePartName(name);
    const part = normalized.ok ? parts.get(normalized.partName) : undefined;
    if (part) ordered.set(part.name, part);
  }
  return ordered;
}
