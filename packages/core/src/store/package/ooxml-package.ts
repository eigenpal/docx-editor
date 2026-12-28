// Bounded OPC loading into canonical typed OOXML trees (typed-ooxml-paragraph-editor task 4.4).
//
// Composes the already-hardened package primitives — `readZip` (entry/size/ratio limits and
// OPC name normalization), `normalizePartName` / `resolveInternalTarget` /
// `validateExternalTarget`, `buildTolerantContentTypeIndex`, and `buildRelationshipSet` — into ONE
// loader that produces `OoxmlPart` trees. It replaces nothing yet: `parseDocx` still builds
// the `PackageModel`, and this is the path that becomes authoritative as sections 5 and 6
// move the store and binding onto the tree (task 6.7 then deletes the byte-range model).
//
// Trust boundary rules enforced here, all of them fail-closed:
//   - every part name and every INTERNAL relationship target is re-normalized, so a
//     traversing or encoded target cannot name a part outside the package;
//   - an EXTERNAL relationship is recorded and sink-validated but NEVER resolved against
//     the package and NEVER fetched (CLAUDE.md: no zero-click external fetch);
//   - XML parsing inherits `readXml`'s DTD/entity refusal and byte/element caps;
//   - the number of parts converted into trees is capped, so a package cannot force
//     unbounded tree construction.
// One deliberate tolerance: a content-type record with malformed MIME syntax is ignored
// (treated as absent) unless it decides the type of a part the document needs.

import { contentTypeExportPackage } from './content-type-export.ts';
import { textboxFallbackExportPackageSteps } from './textbox-fallback-export.ts';
import { shapeFormatExportPackage } from './shape-format-export.ts';
import { readOoxmlPartSteps } from './ooxml-part-steps.ts';
import { transitionalRelationshipType } from './strict-identifiers.ts';
import { resolvePackageLimits } from './package-limits.ts';
import {
  readZip,
  readReplicaEntries,
  writeZipSteps,
  strFromU8,
  type ZipLimits,
  type ZipRejection,
  DEFAULT_ZIP_LIMITS,
} from './zip.ts';
import { compoundFileKind } from './compound-file.ts';
import {
  readXml,
  XML_HARD_MAX_BYTES,
  type XmlLimits,
  type XmlNode,
  type XmlRejection,
} from './xml-reader.ts';
import { asciiFold, normalizePartName, type NameRejection } from './opc-names.ts';
import {
  canonicalPartNames,
  relsOwnerOf,
  type RawRelationshipTarget,
} from './package-part-case.ts';
import { optionalPartKeys } from './ooxml-optional-parts.ts';
import {
  buildRelationshipSet,
  resolveRelationship,
  type RelationshipRecord,
} from './relationships.ts';
import {
  buildTolerantContentTypeIndex,
  governedByIgnoredRecord,
  isConventionalMime,
  resolveContentType,
  type ContentTypeIndex,
  type DefaultRecord,
  type IgnoredContentTypes,
  type OverrideRecord,
} from './content-types.ts';
import type { OoxmlPart, OoxmlReadRejection } from './ooxml-tree.ts';
import { serializeOoxmlPartSteps } from './ooxml-serialize-steps.ts';
import { captureXmlPartRoot } from './canonical-primitive-lower.ts';
import { commentExportPackage } from './comment-export-cleanup.ts';
import { uniqueRevisionIdsExportPackageSteps } from './revision-id-export.ts';
import { withoutDuplicateNoteProperties } from './note-lifecycle-props.ts';
import { withoutRowlessTables } from './rowless-table-export.ts';

const CONTENT_TYPES_PART = '/[Content_Types].xml';
const CONTENT_TYPES_NAMESPACE = 'http://schemas.openxmlformats.org/package/2006/content-types';
export const OFFICE_DOCUMENT_REL_TYPE =
  'http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument';

const OFFICE_RELATIONSHIPS = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
/**
 * Relationships whose targets are binary payloads the engine keeps as bytes and identifies
 * by their signature, never by their declared type. Every OTHER internal target of the
 * package root or the main document is required: a dropped content-type record that decides
 * its type refuses the package, because the part would otherwise load as unknown bytes and
 * the document would open without it.
 */
const PAYLOAD_RELATIONSHIP_TYPES: ReadonlySet<string> = new Set([
  `${OFFICE_RELATIONSHIPS}/image`,
  `${OFFICE_RELATIONSHIPS}/oleObject`,
  `${OFFICE_RELATIONSHIPS}/package`,
  `${OFFICE_RELATIONSHIPS}/audio`,
  `${OFFICE_RELATIONSHIPS}/video`,
  'http://schemas.microsoft.com/office/2007/relationships/media',
  'http://schemas.microsoft.com/office/2007/relationships/hdphoto',
  'http://schemas.openxmlformats.org/package/2006/relationships/metadata/thumbnail',
]);

/** MIME types read into canonical trees. Anything else stays bytes (media, fonts, ...). */
const XML_CONTENT_TYPE_RE = /(?:\/xml|\+xml)$/i;

type XmlBytesResult =
  | { readonly ok: true; readonly xml: string }
  | { readonly ok: false; readonly reason: XmlRejection };

/**
 * A UTF-16 decoder for one of the WHATWG labels, typed for a build with no DOM.
 *
 * `TextDecoder` is a global in every runtime this ships to, but the neutral lanes compile with
 * the DOM lib deliberately omitted, and there its type comes from Node — whose `Encoding` union
 * is Buffer's (`utf16le`) rather than the WHATWG label set (`utf-16le`, `utf-16be`). The two
 * labels below are the ones an XML processor is required to recognize and the ones both runtimes
 * accept, so what is narrow is the TYPE, not the platform. Nothing about the decode changes:
 * same labels, same `fatal`, same call.
 */
type Utf16Label = 'utf-16le' | 'utf-16be';
type Utf16DecoderCtor = new (
  label: Utf16Label,
  options: { readonly fatal: true }
) => { decode(bytes: Uint8Array): string };

function utf16Decoder(label: Utf16Label): { decode(bytes: Uint8Array): string } {
  return new (TextDecoder as unknown as Utf16DecoderCtor)(label, { fatal: true });
}

/**
 * Decode the encodings XML processors are required to recognize without an encoding hint.
 * The raw-byte ceiling is checked before decoding so UTF-16 input cannot allocate past the
 * package reader's configured XML budget.
 */
export function decodeXmlBytes(bytes: Uint8Array, limits?: XmlLimits): XmlBytesResult {
  const configuredMax = limits?.maxBytes ?? XML_HARD_MAX_BYTES;
  if (!Number.isFinite(configuredMax) || !Number.isInteger(configuredMax) || configuredMax < 0) {
    return { ok: false, reason: 'invalid-limits' };
  }
  if (bytes.byteLength > Math.min(configuredMax, XML_HARD_MAX_BYTES)) {
    return { ok: false, reason: 'too-large' };
  }

  try {
    if (bytes[0] === 0xff && bytes[1] === 0xfe) {
      return { ok: true, xml: utf16Decoder('utf-16le').decode(bytes.subarray(2)) };
    }
    if (bytes[0] === 0xfe && bytes[1] === 0xff) {
      return { ok: true, xml: utf16Decoder('utf-16be').decode(bytes.subarray(2)) };
    }
    if (bytes[0] === 0x3c && bytes[1] === 0x00 && bytes[2] === 0x3f && bytes[3] === 0x00) {
      return { ok: true, xml: utf16Decoder('utf-16le').decode(bytes) };
    }
    if (bytes[0] === 0x00 && bytes[1] === 0x3c && bytes[2] === 0x00 && bytes[3] === 0x3f) {
      return { ok: true, xml: utf16Decoder('utf-16be').decode(bytes) };
    }
    const offset = bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf ? 3 : 0;
    return { ok: true, xml: strFromU8(bytes.subarray(offset)) };
  } catch {
    return { ok: false, reason: 'parse-error' };
  }
}

/**
 * Caps applied while loading a package: zip, XML, part count and relationship count.
 *
 * Every field is optional, inside `zip` and `xml` too: an unset field keeps its engine default.
 * Counts and byte sizes are non-negative integers, and `zip.maxRatio` a non-negative finite
 * number. Zero refuses every package. The reader refuses other values with `invalid-limits`.
 */
export interface OoxmlPackageLimits {
  /** Archive caps. An unset field keeps its `DEFAULT_ZIP_LIMITS` value. */
  readonly zip?: Partial<ZipLimits>;
  /** Per-part XML caps. An unset field keeps the engine budget. */
  readonly xml?: Partial<XmlLimits>;
  /** Cap on parts converted into canonical trees (N/N+1 gate, not a soft target). */
  readonly maxXmlParts?: number;
  /** Cap on relationship records across every rels part. */
  readonly maxRelationships?: number;
}

/**
 * The limits in force when a host configures none. Conservative and finite.
 *
 * Each section may own up to three Header parts and three Footer parts (ECMA-376 Part 1,
 * 11.3.9 and 11.3.6; `headerReference` / `footerReference`, `CT_HdrFtrRef`, Part 1, 17.10.5
 * and 17.10.2), so the XML part count of a legitimate document grows with its sections.
 * Every XML part is one archive entry, so `maxXmlParts` matches the default `zip.maxEntries`;
 * total size stays bounded by `zip.maxTotalBytes` and the per-part XML budget, not by this
 * count. Each relationship is one `Relationship` element (ECMA-376 Part 2, 6.5.3.4), and a
 * part usually has one inbound relationship plus its own, such as hyperlinks, so
 * `maxRelationships` allows five per part.
 */
export const DEFAULT_OOXML_PACKAGE_LIMITS: Required<
  Pick<OoxmlPackageLimits, 'maxXmlParts' | 'maxRelationships'>
> = Object.freeze({
  maxXmlParts: DEFAULT_ZIP_LIMITS.maxEntries,
  maxRelationships: 5 * DEFAULT_ZIP_LIMITS.maxEntries,
});

/**
 * An external relationship target. Retained verbatim as authored evidence, with the
 * sink-safety verdict alongside it. Never resolved against the package, never fetched.
 */
export interface OoxmlExternalTarget {
  readonly ownerPart: string;
  readonly id: string;
  readonly type: string;
  readonly rawTarget: string;
  /** False when the target is not a safe sink (javascript:, file:, ...). Still not fetched. */
  readonly sinkSafe: boolean;
}

/**
 * A loaded package: every XML part as a canonical tree, plus the non-XML parts kept verbatim.
 *
 * The preservation model in one value. Modelled parts re-emit normalized; everything else is
 * byte-identical, which is why an unrecognized part never costs a document anything.
 */
export interface OoxmlPackage {
  /** Canonical trees, keyed by canonical part name. Non-XML parts are absent by design. */
  readonly parts: ReadonlyMap<string, OoxmlPart>;
  /** Raw bytes of every entry, including the non-XML parts that have no tree. */
  readonly partBytes: ReadonlyMap<string, Uint8Array>;
  /** Internal relationships by owner part, in authored order. */
  readonly relationships: ReadonlyMap<string, readonly RelationshipRecord[]>;
  readonly externalTargets: readonly OoxmlExternalTarget[];
  readonly contentTypes: ContentTypeIndex;
  /** Canonical name of the part the root `officeDocument` relationship points at. */
  readonly mainDocumentPart: string;
  /**
   * Parts kept as their stored bytes because they could not be read, in package order. Only
   * parts that layout and editing never read qualify: custom XML data, its properties, and the
   * file properties. Absent when every XML part was read.
   */
  readonly unreadParts?: readonly OoxmlUnreadPart[];
  /**
   * Canonical part name -> the name the file stores it under, for the parts whose stored
   * spelling differs in letter case from the spelling the package refers to them by. Part names
   * are equivalent by ASCII case-insensitive matching (ECMA-376 Part 2, 6.2.2.3); a save writes
   * each part under its stored name again. Absent when every name matched.
   */
  readonly storedPartNames?: ReadonlyMap<string, string>;
}

/** An XML part the document opened without, kept as its stored bytes. */
export interface OoxmlUnreadPart {
  /** Canonical part name. The bytes stay in `partBytes` under this name. */
  readonly partName: string;
  /** Why the part could not be read. */
  readonly reason: OoxmlReadRejection;
  /** What the part is, as the relationship that made it optional names it. */
  readonly role: 'custom-xml' | 'document-properties';
}

/** Why a package could not be loaded. Every code describes the FILE, not the caller. */
export type OoxmlPackageRejection =
  | ZipRejection
  | OoxmlReadRejection
  | 'no-content-types'
  | 'bad-content-types'
  | 'no-main-document'
  | 'bad-relationship-target'
  | 'duplicate-relationship-id'
  | 'too-many-relationships'
  | 'too-many-xml-parts'
  | 'not-wordprocessingml'
  // A compound file, not a ZIP package: a legacy binary document, or an encrypted package.
  | 'legacy-binary-format'
  | 'password-protected';

/** A loaded package, or a typed refusal. Never throws. */
export type OoxmlPackageResult =
  | { readonly ok: true; readonly package: OoxmlPackage }
  | {
      readonly ok: false;
      readonly reason: OoxmlPackageRejection;
      readonly detail?: string;
      readonly limit?: 'zip.maxTotalBytes' | 'zip.maxRatio';
    };

function isElement(node: XmlNode): node is Extract<XmlNode, { type: 'element' }> {
  return node.type === 'element';
}

/**
 * Every element whose LOCAL name is `localName`, anywhere under `nodes`.
 *
 * Matching the local name rather than the authored QName is what makes this survive a
 * round trip: the canonical tree emits controlled prefixes, so a `<Relationship>` written
 * under a default namespace can legitimately reopen as `<ns0:Relationship>`. Comparing the
 * whole QName made the reader see zero relationships and reject its own output as having
 * no main document. Descending into children as well keeps a rels or types root wrapped in
 * unexpected structure from silently reading as empty.
 */
function collectElements(
  nodes: readonly XmlNode[],
  localName: string,
  out: Extract<XmlNode, { type: 'element' }>[] = []
): Extract<XmlNode, { type: 'element' }>[] {
  for (const node of nodes) {
    if (!isElement(node)) continue;
    const colon = node.name.indexOf(':');
    if ((colon === -1 ? node.name : node.name.slice(colon + 1)) === localName) out.push(node);
    collectElements(node.children, localName, out);
  }
  return out;
}

/** An attribute value by LOCAL name, for the same prefix-independence reason. */
function attributeByLocalName(
  element: Extract<XmlNode, { type: 'element' }>,
  localName: string
): string | undefined {
  for (const [name, value] of Object.entries(element.attributes)) {
    const colon = name.indexOf(':');
    if ((colon === -1 ? name : name.slice(colon + 1)) === localName) return value;
  }
  return undefined;
}

function parseXmlQName(name: string): { readonly prefix: string; readonly localName: string } {
  const colon = name.indexOf(':');
  return colon === -1
    ? { prefix: '', localName: name }
    : { prefix: name.slice(0, colon), localName: name.slice(colon + 1) };
}

function xmlnsBindingsOf(
  attributes: Readonly<Record<string, string>>
): ReadonlyMap<string, string> {
  const bindings = new Map<string, string>();
  for (const [name, value] of Object.entries(attributes)) {
    if (name === 'xmlns') bindings.set('', value);
    else if (name.startsWith('xmlns:')) bindings.set(name.slice(6), value);
  }
  return bindings;
}

function mergeNamespaceScope(
  inherited: ReadonlyMap<string, string>,
  element: Extract<XmlNode, { type: 'element' }>
): ReadonlyMap<string, string> {
  const local = xmlnsBindingsOf(element.attributes);
  if (local.size === 0) return inherited;
  return new Map([...inherited, ...local]);
}

function elementNamespaceUri(
  element: Extract<XmlNode, { type: 'element' }>,
  scope: ReadonlyMap<string, string>
): string | undefined {
  return scope.get(parseXmlQName(element.name).prefix);
}

/** An unqualified attribute value — prefixed lookalikes are ignored for indexing. */
function unqualifiedXmlAttribute(
  element: Extract<XmlNode, { type: 'element' }>,
  localName: string
): string | undefined {
  for (const [name, value] of Object.entries(element.attributes)) {
    if (name.indexOf(':') !== -1) continue;
    if (name === localName) return value;
  }
  return undefined;
}

function collectContentTypeElements(
  nodes: readonly XmlNode[],
  localName: 'Default' | 'Override',
  inherited: ReadonlyMap<string, string>,
  out: Extract<XmlNode, { type: 'element' }>[] = []
): Extract<XmlNode, { type: 'element' }>[] {
  for (const node of nodes) {
    if (!isElement(node)) continue;
    const scope = mergeNamespaceScope(inherited, node);
    const qname = parseXmlQName(node.name);
    if (
      qname.localName === localName &&
      elementNamespaceUri(node, scope) === CONTENT_TYPES_NAMESPACE
    ) {
      out.push(node);
    }
    collectContentTypeElements(node.children, localName, scope, out);
  }
  return out;
}

function readContentTypes(
  nodes: readonly XmlNode[]
): { readonly index: ContentTypeIndex; readonly ignored: IgnoredContentTypes } | null {
  const defaults: DefaultRecord[] = [];
  const overrides: OverrideRecord[] = [];
  let order = 0;
  const emptyScope = new Map<string, string>();
  for (const element of collectContentTypeElements(nodes, 'Default', emptyScope)) {
    const extension = unqualifiedXmlAttribute(element, 'Extension');
    const contentType = unqualifiedXmlAttribute(element, 'ContentType');
    if (extension === undefined || contentType === undefined) continue;
    defaults.push({ extension, contentType, order: order++ });
  }
  for (const element of collectContentTypeElements(nodes, 'Override', emptyScope)) {
    const partName = unqualifiedXmlAttribute(element, 'PartName');
    const contentType = unqualifiedXmlAttribute(element, 'ContentType');
    if (partName === undefined || contentType === undefined) continue;
    overrides.push({ partName, contentType, order: order++ });
  }
  const built = buildTolerantContentTypeIndex({ defaults, overrides });
  return built.ok ? { index: built.index, ignored: built.ignored } : null;
}

/**
 * The first required part whose content type a dropped (invalid-MIME) record decides, or
 * `null`. Required: the main document part, every relationships part, and every part the
 * package root or the main document relates to, except binary payloads.
 */
function requiredPartWithIgnoredType(
  mainDocumentPart: string,
  ownedRelationships: readonly RelationshipRecord[],
  partNames: ReadonlySet<string> | ReadonlyMap<string, unknown>,
  index: ContentTypeIndex,
  ignored: IgnoredContentTypes
): string | null {
  if (ignored.overrideKeys.size === 0 && ignored.extensions.size === 0) return null;
  if (governedByIgnoredRecord(index, ignored, mainDocumentPart)) return mainDocumentPart;
  for (const partName of partNames.keys()) {
    if (relsOwnerOf(partName) !== null && governedByIgnoredRecord(index, ignored, partName)) {
      return partName;
    }
  }
  for (const record of ownedRelationships) {
    if (PAYLOAD_RELATIONSHIP_TYPES.has(record.type)) continue;
    const resolved = resolveRelationship(record);
    if (resolved.mode !== 'Internal' || !resolved.target.ok) continue;
    const target = resolved.target.partName;
    if (partNames.has(target) && governedByIgnoredRecord(index, ignored, target)) return target;
  }
  return null;
}

/** An entry by ASCII case-insensitive part name (ECMA-376 Part 2, 6.2.2.3). */
function entryByFoldedName(
  entries: ReadonlyMap<string, Uint8Array>,
  partName: string
): Uint8Array | undefined {
  const exact = entries.get(partName);
  if (exact) return exact;
  const key = asciiFold(partName);
  for (const [name, data] of entries) if (asciiFold(name) === key) return data;
  return undefined;
}

/**
 * Main Document part content types: the two ECMA-376 Part 1, 11.3.10 lists, and their
 * macro-enabled variants. Strict packages use the same types.
 */
const WORDPROCESSINGML_MAIN_TYPES: ReadonlySet<string> = new Set([
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.template.main+xml',
  'application/vnd.ms-word.document.macroenabled.main+xml',
  'application/vnd.ms-word.template.macroenabledtemplate.main+xml',
]);

/**
 * Whether a main part's content type names a WordprocessingML document. Any other XML type
 * passes on to a root element check: some files omit the Override and type the part by its
 * extension Default, and some use a nonstandard WordprocessingML type.
 */
function mainDocumentKind(contentType: string): 'wordprocessingml' | 'other-xml' | 'not-xml' {
  const essence = asciiFold(contentType.split(';')[0]!.trim());
  if (WORDPROCESSINGML_MAIN_TYPES.has(essence)) return 'wordprocessingml';
  return XML_CONTENT_TYPE_RE.test(essence) ? 'other-xml' : 'not-xml';
}

/**
 * The WordprocessingML main namespace in the Transitional and Strict conformance classes
 * (ECMA-376 Part 1, 17.2.3 `document`; Part 1, 2.1 and Part 4, 2.1).
 */
const WORDPROCESSINGML_MAIN_NAMESPACES: ReadonlySet<string> = new Set([
  'http://schemas.openxmlformats.org/wordprocessingml/2006/main',
  'http://purl.oclc.org/ooxml/wordprocessingml/main',
]);

/** Entries renamed back to the names the file stored them under. */
function withStoredNames(
  entries: ReadonlyMap<string, Uint8Array>,
  stored: ReadonlyMap<string, string> | undefined
): ReadonlyMap<string, Uint8Array> {
  if (!stored || stored.size === 0) return entries;
  const renamed = new Map<string, Uint8Array>();
  for (const [name, data] of entries) renamed.set(stored.get(name) ?? name, data);
  return renamed;
}

/** Resolve a part's declared content type: Override wins, then the extension Default. */
function contentTypeFor(partName: string, index: ContentTypeIndex): string {
  const resolved = resolveContentType(index, partName);
  return resolved.ok ? resolved.contentType : '';
}

/**
 * The content type of a part the reader parses into a tree, or null for a part that stays
 * bytes: the content types part, media, and every part whose type is not an XML type.
 */
export function parsedXmlContentType(partName: string, index: ContentTypeIndex): string | null {
  if (partName === CONTENT_TYPES_PART) return null;
  const contentType = contentTypeFor(partName, index);
  // Media SVG stays raw bytes — tree parsing would break D9 byte identity for parts.
  if (contentType.toLowerCase() === 'image/svg+xml') return null;
  if (!XML_CONTENT_TYPE_RE.test(contentType)) return null;
  // An extension-style type (`image/.svg+xml`) names no XML vocabulary: its part stays bytes.
  if (!isConventionalMime(contentType)) return null;
  return contentType;
}

/**
 * Times {@link readOoxmlPackage} has run in this process.
 *
 * Publishing one image used to save and re-parse the whole package. Tests count this so a
 * large document cannot hide the extra parse behind wall-clock noise.
 */
let packageReadCount = 0;

/** Test-observable count of {@link readOoxmlPackage} calls. */
export function ooxmlPackageReadCount(): number {
  return packageReadCount;
}

/**
 * Load DOCX bytes into canonical typed/generic OOXML trees, bounded at every step.
 *
 * THE trust boundary for a document. Composes the hardened primitives — zip limits and OPC name
 * normalization, content-type indexing, relationship validation, entity-free XML — into one
 * loader, and returns a typed rejection rather than throwing from inside a decoder.
 *
 * Fails closed on every limit, malformed name, unresolvable internal target, duplicate
 * relationship id, and XML rejection. An external relationship never causes a failure and
 * never causes a fetch: it is recorded with its sink-safety verdict for a later, explicitly
 * user-gated lane. A content-type record with an invalid MIME type is treated as absent,
 * unless it decides the type of the main document part, a relationships part, or a
 * non-payload part that the package root or the main document relates to.
 */
export function readOoxmlPackage(
  bytes: Uint8Array,
  limits: OoxmlPackageLimits = {}
): OoxmlPackageResult {
  const steps = readOoxmlPackageSteps(bytes, limits);
  for (;;) {
    const next = steps.next();
    if (next.done) return next.value;
  }
}

/**
 * {@link readOoxmlPackage}, yielding between units of work: after the unzip, and inside a
 * long XML part (see `ooxml-part-steps.ts`). A caller that stops between yields gives the page
 * a turn while a large document reads; the answer is the same either way.
 *
 * @internal
 */
export function* readOoxmlPackageSteps(
  bytes: Uint8Array,
  limits: OoxmlPackageLimits = {}
): Generator<void, OoxmlPackageResult> {
  return yield* readPackageSteps({ bytes }, limits);
}

/** Reopen a collaboration snapshot through the bounded OPC and XML readers. */
export function readReplicaPackage(
  pkg: OoxmlPackage,
  limits: OoxmlPackageLimits
): OoxmlPackageResult {
  return runSteps(readPackageSteps({ pkg }, limits));
}

/** Read DOCX bytes, or a snapshot as {@link readReplicaPackage} does. */
export function* readPackageSteps(
  source: { bytes: Uint8Array } | { pkg: OoxmlPackage },
  limits: OoxmlPackageLimits
): Generator<void, OoxmlPackageResult> {
  packageReadCount += 1;
  const budgets = resolvePackageLimits(limits);
  if (!budgets) return { ok: false, reason: 'invalid-limits' };
  // A compound file is not a ZIP package. Name it before the unzip reports it as damaged.
  const compound = 'bytes' in source ? compoundFileKind(source.bytes) : null;
  if (compound !== null) {
    return {
      ok: false,
      reason: compound === 'encrypted-package' ? 'password-protected' : 'legacy-binary-format',
    };
  }
  const zip =
    'bytes' in source
      ? readZip(source.bytes, budgets.zip)
      : readReplicaEntries(
          yield* packageEntries(source.pkg, { keepRevisionIds: true }),
          budgets.zip
        );
  yield;
  if (!zip.ok)
    return {
      ok: false,
      reason: zip.reason,
      detail: zip.detail,
      ...(zip.limit === undefined ? {} : { limit: zip.limit }),
    };

  const contentTypeBytes = entryByFoldedName(zip.entries, CONTENT_TYPES_PART);
  if (!contentTypeBytes) return { ok: false, reason: 'no-content-types' };
  const decodedContentTypes = decodeXmlBytes(contentTypeBytes, budgets.xml);
  if (!decodedContentTypes.ok) return { ok: false, reason: decodedContentTypes.reason };
  const parsedContentTypes = readXml(decodedContentTypes.xml, budgets.xml);
  if (!parsedContentTypes.ok) {
    // Preserve the existing malformed-content-types refusal, but retain resource failures.
    const reason = parsedContentTypes.reason;
    return {
      ok: false,
      reason:
        reason === 'too-large' || reason === 'too-many-elements' || reason === 'too-deep'
          ? reason
          : 'bad-content-types',
    };
  }
  const contentTypeRead = readContentTypes(parsedContentTypes.nodes);
  if (!contentTypeRead) return { ok: false, reason: 'bad-content-types' };
  const contentTypes = contentTypeRead.index;

  const maxRelationships =
    budgets.maxRelationships ?? DEFAULT_OOXML_PACKAGE_LIMITS.maxRelationships;
  const records: RelationshipRecord[] = [];
  const externalTargets: OoxmlExternalTarget[] = [];
  let order = 0;

  // Relationships parts are found by name in any letter case (ECMA-376 Part 2, 6.2.2.3 and
  // 6.5.2). Their owners get canonical names once every relationship is known.
  const found: {
    readonly relsPart: string;
    readonly record: Omit<RelationshipRecord, 'ownerPart'>;
  }[] = [];
  const relsTargets = new Map<string, RawRelationshipTarget[]>();
  for (const [partName, data] of zip.entries) {
    if (relsOwnerOf(partName) === null) continue;
    const decoded = decodeXmlBytes(data, budgets.xml);
    if (!decoded.ok) return { ok: false, reason: decoded.reason, detail: partName };
    const parsed = readXml(decoded.xml, budgets.xml);
    if (!parsed.ok) return { ok: false, reason: parsed.reason, detail: partName };
    const targets: RawRelationshipTarget[] = [];
    relsTargets.set(partName, targets);
    for (const element of collectElements(parsed.nodes, 'Relationship')) {
      if (found.length >= maxRelationships) {
        return { ok: false, reason: 'too-many-relationships' };
      }
      const id = attributeByLocalName(element, 'Id');
      // A Strict relationship type reads as its Transitional equivalent, so the main document
      // of a Strict package is found (ECMA-376 Part 1, 11.3.10; Part 4, 9.2.10).
      const authoredType = attributeByLocalName(element, 'Type');
      const type =
        authoredType === undefined ? undefined : transitionalRelationshipType(authoredType);
      const rawTarget = attributeByLocalName(element, 'Target');
      if (id === undefined || type === undefined || rawTarget === undefined) {
        return {
          ok: false,
          reason: 'bad-relationship-target',
          detail: `${partName}: missing attribute`,
        };
      }
      const targetMode =
        attributeByLocalName(element, 'TargetMode') === 'External' ? 'External' : 'Internal';
      targets.push({ rawTarget, internal: targetMode === 'Internal' });
      found.push({
        relsPart: partName,
        record: { id, type, rawTarget, targetMode, order: order++ },
      });
    }
  }

  const names = canonicalPartNames(zip.entries.keys(), relsTargets, [CONTENT_TYPES_PART]);
  const entries = new Map<string, Uint8Array>();
  for (const [stored, data] of zip.entries)
    entries.set(names.canonical.get(stored) ?? stored, data);
  for (const { relsPart, record } of found) {
    const canonicalRels = names.canonical.get(relsPart) ?? relsPart;
    records.push({ ...record, ownerPart: relsOwnerOf(canonicalRels) ?? relsOwnerOf(relsPart)! });
  }

  const set = buildRelationshipSet(records);
  if (!set.ok) {
    return {
      ok: false,
      reason: 'duplicate-relationship-id',
      detail: `${set.error.ownerPart}: ${set.error.id}`,
    };
  }

  // Resolve every relationship BEFORE reading any part, so a traversing internal target
  // fails the load rather than being discovered halfway through building trees.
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
      continue;
    }
    if (!resolved.target.ok) {
      return {
        ok: false,
        reason: 'bad-relationship-target',
        detail: `${record.ownerPart}/${record.id} -> ${record.rawTarget}: ${resolved.target.reason satisfies NameRejection}`,
      };
    }
  }

  const rootRels = set.byOwner.get('/') ?? [];
  const officeDocument = rootRels.find((record) => record.type === OFFICE_DOCUMENT_REL_TYPE);
  if (!officeDocument) return { ok: false, reason: 'no-main-document' };
  const mainResolved = resolveRelationship(officeDocument);
  if (mainResolved.mode !== 'Internal' || !mainResolved.target.ok) {
    return { ok: false, reason: 'no-main-document', detail: officeDocument.rawTarget };
  }
  const mainDocumentPart = mainResolved.target.partName;
  if (!entries.has(mainDocumentPart)) {
    return { ok: false, reason: 'no-main-document', detail: mainDocumentPart };
  }
  const misdeclared = requiredPartWithIgnoredType(
    mainDocumentPart,
    rootRels.concat(set.byOwner.get(mainDocumentPart) ?? []),
    entries,
    contentTypes,
    contentTypeRead.ignored
  );
  if (misdeclared !== null) {
    return { ok: false, reason: 'bad-content-types', detail: misdeclared };
  }
  // The officeDocument target of a package that is not a WordprocessingML document, such as a
  // workbook renamed to .docx, would otherwise open as an empty page. ECMA-376 Part 1, 11.3.10.
  const mainContentType = contentTypeFor(mainDocumentPart, contentTypes);
  const mainKind = mainDocumentKind(mainContentType);
  if (mainKind === 'not-xml') {
    return {
      ok: false,
      reason: 'not-wordprocessingml',
      detail: `${mainDocumentPart}: ${mainContentType || 'no content type'}`,
    };
  }

  const maxXmlParts = budgets.maxXmlParts ?? DEFAULT_OOXML_PACKAGE_LIMITS.maxXmlParts;
  const parts = new Map<string, OoxmlPart>();
  const optional = optionalPartKeys(records);
  const unreadParts: OoxmlUnreadPart[] = [];
  /** An optional part that cannot be read stays bytes; any other part refuses the package. */
  const keepsBytes = (partName: string, reason: OoxmlReadRejection): boolean => {
    const role = reason === 'invalid-limits' ? undefined : optional.get(asciiFold(partName));
    if (role === undefined) return false;
    unreadParts.push(Object.freeze({ partName, reason, role }));
    return true;
  };
  for (const [partName, data] of entries) {
    if (partName === CONTENT_TYPES_PART) continue;
    const contentType = parsedXmlContentType(partName, contentTypes);
    if (contentType === null) continue;
    // An unread part was a parse attempt too, so it counts against the cap.
    if (parts.size + unreadParts.length >= maxXmlParts) {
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
    const decoded = decodeXmlBytes(data, budgets.xml);
    if (!decoded.ok) {
      if (keepsBytes(normalized.partName, decoded.reason)) continue;
      return { ok: false, reason: decoded.reason, detail: partName };
    }
    const read = yield* readOoxmlPartSteps(
      decoded.xml,
      { name: normalized.partName, contentType },
      budgets.xml
    );
    if (!read.ok) {
      if (keepsBytes(normalized.partName, read.reason)) continue;
      return { ok: false, reason: read.reason, detail: partName };
    }
    parts.set(normalized.partName, read.part);
  }
  // A main part not typed as a WordprocessingML document must still be a `w:document`.
  const mainRoot = parts.get(mainDocumentPart)?.root;
  if (
    mainKind === 'other-xml' &&
    (mainRoot?.localName !== 'document' ||
      !WORDPROCESSINGML_MAIN_NAMESPACES.has(mainRoot.namespaceUri))
  ) {
    return {
      ok: false,
      reason: 'not-wordprocessingml',
      detail: `${mainDocumentPart}: ${mainContentType || 'no content type'}`,
    };
  }

  return {
    ok: true,
    package: Object.freeze({
      parts,
      partBytes: entries,
      relationships: set.byOwner,
      externalTargets: Object.freeze(externalTargets),
      contentTypes,
      mainDocumentPart,
      ...(unreadParts.length === 0 ? {} : { unreadParts: Object.freeze(unreadParts) }),
      ...(names.stored.size === 0 ? {} : { storedPartNames: names.stored }),
    }),
  };
}

/**
 * Serialize a canonical package back to DOCX bytes.
 *
 * Starts from the ORIGINAL entry bytes and overwrites only the parts held as trees. A part
 * the loader did not model — media, fonts, an XML part outside the modeled set — passes
 * through untouched, so round-tripping a document cannot lose a part the engine never
 * claimed to understand.
 *
 * The modeled parts are re-emitted NORMALIZED from the tree rather than patched as text.
 * That is the whole point of the canonical tree: correctness is judged by the two D9
 * oracles (the namespace-aware fingerprint and the save/reopen semantic digest), not by
 * byte equality, so a different-but-equivalent spelling is not a defect.
 *
 * `writeZip` re-validates every part name, so a name that became unsafe between load and
 * save cannot be smuggled into the archive.
 *
 * Every revision element in the saved file has its own `@w:id`, unique across all parts and
 * within the 32-bit signed range. The ids in `pkg` do not change.
 */
export function writeOoxmlPackage(pkg: OoxmlPackage): Uint8Array {
  return runSteps(writeOoxmlPackageSteps(pkg));
}

/**
 * {@link writeOoxmlPackage}, keeping every revision `@w:id` as `pkg` holds it.
 *
 * For bytes that a replica loads as the shared document, such as a peer joining a
 * collaboration room. The loaded tree must hold the same revision ids as the shared state,
 * so the save-time renumbering does not apply.
 *
 * @internal
 */
export function writeOoxmlPackageKeepingRevisionIds(pkg: OoxmlPackage): Uint8Array {
  return runSteps(writeOoxmlPackageSteps(pkg, { keepRevisionIds: true }));
}

function runSteps<T>(steps: Generator<void, T>): T {
  for (;;) {
    const next = steps.next();
    if (next.done) return next.value;
  }
}

/**
 * {@link writeOoxmlPackage}, yielding between units of work: between paragraphs of a long
 * part and between slices of a long ZIP entry. A caller that stops between yields keeps the
 * page responsive while a large document saves; the bytes are the same either way.
 *
 * The package is immutable, so the result describes `pkg` even when the caller's document
 * moves on between steps. Paragraphs serialized by an earlier save are reused, so a save
 * after a small edit does real work only for what the edit changed.
 *
 * @internal
 */
export function* writeOoxmlPackageSteps(
  pkg: OoxmlPackage,
  options: { readonly keepRevisionIds?: boolean } = {}
): Generator<void, Uint8Array> {
  return yield* writeZipSteps(yield* packageEntries(pkg, options));
}

function* packageEntries(
  pkg: OoxmlPackage,
  options: { readonly keepRevisionIds?: boolean }
): Generator<void, ReadonlyMap<string, Uint8Array>> {
  // Concurrent note property writes can leave a repeated element in shared state; the saved
  // file keeps the first copy, which is the one every reader uses.
  // A room keeps its seeded [Content_Types].xml bytes; the saved file takes its content type
  // index. Concurrent shape fill writes can leave an empty hidden fill or a disagreeing VML copy.
  // Concurrent row deletions can leave a table with no rows; the saved file leaves it out.
  // Replica bytes keep it, so a joining peer loads the shared state as it is.
  const deduped = withoutDuplicateNoteProperties(pkg);
  const cleaned = shapeFormatExportPackage(
    commentExportPackage(
      contentTypeExportPackage(options.keepRevisionIds ? deduped : withoutRowlessTables(deduped))
    )
  );
  // Revision ids are made unique before the text box fallbacks re-sync, so a fallback copies
  // the ids its choice saves with.
  const exported = yield* textboxFallbackExportPackageSteps(
    options.keepRevisionIds ? cleaned : yield* uniqueRevisionIdsExportPackageSteps(cleaned)
  );
  yield;
  const entries = new Map<string, Uint8Array>(exported.partBytes);
  for (const [name, part] of exported.parts) {
    entries.set(name, yield* serializeOoxmlPartSteps(part));
    yield;
  }
  return withStoredNames(entries, exported.storedPartNames);
}

/** A package holding exactly one part, for callers that never open a real one. */
export function singlePartPackage(part: OoxmlPart): OoxmlPackage {
  return Object.freeze({
    parts: new Map([[part.name, part]]),
    partBytes: new Map(),
    relationships: new Map(),
    externalTargets: [],
    contentTypes: {
      defaults: new Map(),
      overrides: new Map([[part.name.toLowerCase(), part.contentType]]),
    },
    mainDocumentPart: part.name,
  }) as OoxmlPackage;
}

/** Replace one part's tree, returning a new package. Pure, like the tree edits themselves. */
export function withPart(pkg: OoxmlPackage, part: OoxmlPart): OoxmlPackage {
  // Copy the map directly instead of spreading through an intermediate entry array; this
  // runs on every staged op of every transaction.
  const previous = pkg.parts.get(part.name);
  const parts = new Map(pkg.parts);
  parts.set(part.name, part);
  const next = Object.freeze({ ...pkg, parts });
  if (!previous || previous.root.id !== part.root.id) captureXmlPartRoot(part);
  return next;
}

/**
 * `withPart` for the many ops of one transaction.
 *
 * `withPart` copies the whole parts map, and a formatting write stages one op per run, so a
 * whole-document format in a document with many header and footer parts copied the map
 * thousands of times. The writer copies the map once, on its first write, and then writes
 * each later part into that copy. Each call still returns a new frozen package, so a cache
 * keyed on the package object gets a new key for each write.
 *
 * Only for a caller that owns a commit boundary and drops every intermediate package: the
 * map of an intermediate package changes after it is handed back. A package that the writer
 * did not make (an `applyPackage` result, for example) gets a fresh copy again.
 *
 * @internal
 */
export function createStagedPackageWriter(): (pkg: OoxmlPackage, part: OoxmlPart) => OoxmlPackage {
  let owned: Map<string, OoxmlPart> | null = null;
  return (pkg, part) => {
    if (owned === null || pkg.parts !== owned) {
      const next = withPart(pkg, part);
      owned = next.parts as Map<string, OoxmlPart>;
      return next;
    }
    const previous = owned.get(part.name);
    owned.set(part.name, part);
    if (!previous || previous.root.id !== part.root.id) captureXmlPartRoot(part);
    return Object.freeze({ ...pkg, parts: owned });
  };
}

export {
  DEFAULT_DRAWING_PROJECTION_LIMITS,
  DEFAULT_SUPPORTED_MC_REQUIRES,
  drawingAccessibility,
  projectDrawing,
  projectDrawingsInPackage,
  projectDrawingsInPart,
  type DrawingAccessibility,
  type DrawingDiagnostic,
  type DrawingKind,
  type DrawingProjection,
  type DrawingProjectionLimits,
  type ImageWrapTarget,
} from './drawing-projection.ts';
export {
  createImageResourceCache,
  imageResourceLookupFor,
  liveDrawingReferenceCount,
  sniffImageMime,
  type ImageDecodePort,
  type ImageResourceLookup,
  type ImageResourceState,
  type SupportedImageMime,
} from './image-resources.ts';
export {
  allocateDrawingPropertyId,
  withBinaryPart,
  withEmbeddedImage,
  withoutUnreferencedImagePart,
  type DrawingPropertyIdResult,
} from './drawing-package-edit.ts';
// The archive and XML budgets inside `OoxmlPackageLimits`.
export type { XmlLimits, ZipLimits };
