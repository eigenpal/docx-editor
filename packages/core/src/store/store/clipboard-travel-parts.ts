// The package parts that a clipboard fragment carries beside its pictures.
//
// An object in the text names a part by relationship, and that part can name more parts:
//
// - a chart (`c:chart`, `CT_RelId`, ECMA-376 Part 1 §21.2.2.26): its workbook
//   (`c:externalData`, §21.2.2.63), style, colors, theme override, and drawing of shapes
//   (`c:userShapes`, §21.2.2.221)
// - a diagram (`dgm:relIds`, `CT_RelIds`, §21.4.2.22): its data, layout, style, and colors,
//   and the saved drawing that the data part names
// - an embedded object (`CT_Object`, §17.3.3.19): its Embedded Package part (§15.2.11) or its
//   Embedded Object part (§15.2.10)
// - ink, and anything else that a drawing names
//
// A copy carries all of them. A paste asks the same question of the fragment, which any page
// can write. For such a FOREIGN fragment the list of content types is closed: no OLE storage,
// no macro, and no control goes into the document. The fragment that this page copied itself is
// the document's own content (`clipboard-own-fragment.ts`), so an OWN fragment keeps every part.
//
// One part that cannot travel does not stop the object: the reference to it goes, and the rest
// travels. A chart without its workbook keeps its cached values.

import type { OoxmlPackage } from '../package/ooxml-package.ts';
import {
  DRAWINGML_MAIN_NAMESPACE_URI,
  RELATIONSHIPS_NAMESPACE_URI,
} from '../package/ooxml-shared.ts';
import type { OoxmlElement, OoxmlNode, OoxmlPart } from '../package/ooxml-tree.ts';
import { CHART_NAMESPACE_URI } from '../package/chart-parts.ts';
import { CHARTEX_NAMESPACE_URI, CHARTEX_RELATIONSHIP_TYPE } from '../package/chartex-parts.ts';
import { binaryPartBytes, CHART_RELATIONSHIP_TYPE } from '../package/chart-edit/data.ts';
import { DEFAULT_ZIP_LIMITS, readSelectedZipEntries } from '../package/zip.ts';
import { decodeXmlBytes } from '../package/ooxml-package.ts';
import { readXml } from '../package/xml-reader.ts';
import { MAX_CHART_COPY_DEPTH, MAX_CHART_COPY_PARTS } from '../package/chart-edit/duplicate.ts';
import { CHART_CONTENT_TYPE, XLSX_CONTENT_TYPE } from '../package/chart-edit/insert.ts';
import {
  COLORS_RELATIONSHIP_TYPE,
  DATA_RELATIONSHIP_TYPE,
  DRAWING_RELATIONSHIP_TYPE,
  LAYOUT_RELATIONSHIP_TYPE,
  STYLE_RELATIONSHIP_TYPE,
  drawingRelationshipId,
} from '../package/diagram-parts.ts';
import {
  EMBEDDED_PACKAGE_RELATIONSHIP_TYPE,
  isEmbeddedObjectData,
} from '../package/embedded-object-package.ts';
import { HYPERLINK_RELATIONSHIP_TYPE } from '../package/hyperlink.ts';
import { internalPartRoot } from '../package/package-part-links.ts';
import { relationshipsOf, resolveContentTypeOf } from '../package/package-edit.ts';
import { partNameKey, resolveInternalTarget } from '../package/opc-names.ts';
import { IMAGE_RELATIONSHIP_TYPE, type RelationshipRecord } from '../package/relationships.ts';
import { admittedMediaMime } from './clipboard-media.ts';

/** Who wrote a fragment: this page (`clipboard-own-fragment.ts`), or anyone. */
export type FragmentTrust = 'own' | 'foreign';

const DIAGRAM_TYPE = 'application/vnd.openxmlformats-officedocument.drawingml';
const OFFICE_DOCUMENT_TYPE = 'application/vnd.openxmlformats-officedocument';
const RELATIONSHIP_BASE = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';

const UNTYPED_BYTES = 'application/octet-stream';

/** Embedded packages without macros. */
const PACKAGE_TYPES: ReadonlySet<string> = new Set([
  XLSX_CONTENT_TYPE,
  `${OFFICE_DOCUMENT_TYPE}.wordprocessingml.document`,
  `${OFFICE_DOCUMENT_TYPE}.presentationml.presentation`,
  `${OFFICE_DOCUMENT_TYPE}.presentationml.slide`,
]);

/** The relationships of a story part that a foreign fragment brings a part for. */
const FOREIGN_ROOT_TYPES: ReadonlyMap<string, ReadonlySet<string>> = new Map([
  [CHART_RELATIONSHIP_TYPE, new Set([CHART_CONTENT_TYPE])],
  [CHARTEX_RELATIONSHIP_TYPE, new Set(['application/vnd.ms-office.chartex+xml'])],
  [DATA_RELATIONSHIP_TYPE, new Set([`${DIAGRAM_TYPE}.diagramdata+xml`])],
  [LAYOUT_RELATIONSHIP_TYPE, new Set([`${DIAGRAM_TYPE}.diagramlayout+xml`])],
  [STYLE_RELATIONSHIP_TYPE, new Set([`${DIAGRAM_TYPE}.diagramstyle+xml`])],
  [COLORS_RELATIONSHIP_TYPE, new Set([`${DIAGRAM_TYPE}.diagramcolors+xml`])],
  [DRAWING_RELATIONSHIP_TYPE, new Set(['application/vnd.ms-office.drawingml.diagramdrawing+xml'])],
  [EMBEDDED_PACKAGE_RELATIONSHIP_TYPE, PACKAGE_TYPES],
  // Ink (`w14:contentPart`) is a custom XML relationship to an InkML part.
  [`${RELATIONSHIP_BASE}/customXml`, new Set(['application/inkml+xml'])],
]);

/** The XML parts that one of those parts can reach in a foreign fragment. */
const FOREIGN_CHILD_TYPES: ReadonlySet<string> = new Set([
  'application/vnd.ms-office.chartstyle+xml',
  'application/vnd.ms-office.chartcolorstyle+xml',
  `${DIAGRAM_TYPE}.chartshapes+xml`,
  `${OFFICE_DOCUMENT_TYPE}.themeoverride+xml`,
  'application/vnd.ms-office.drawingml.diagramdrawing+xml',
]);

/** The parts of an Office package that hold a macro or a control. */
const MACRO_PART = /(?:^|\/)(?:vbaProject[^/]*|vbaData\.xml|macrosheets\/.*|activeX\/.*)$/i;

const CONTENT_TYPES = '/[Content_Types].xml';
const MAX_CONTENT_TYPES_BYTES = 1024 * 1024;
const MACRO_TYPE = /vbaProject|vbaData|macroEnabled|macrosheet|activeX/i;

/**
 * Whether `bytes` are a ZIP package that lists no macro and no control. The content type of the
 * package is only a claim of the fragment. The names are read, and only the package's own list
 * of content types is unpacked.
 */
function isMacroFreePackage(bytes: Uint8Array): boolean {
  // Many charts of a fragment can name one workbook, so its list is read once.
  let clean = macroFree.get(bytes);
  if (clean === undefined) macroFree.set(bytes, (clean = listsNoMacro(bytes)));
  return clean;
}

const macroFree = new WeakMap<Uint8Array, boolean>();

function listsNoMacro(bytes: Uint8Array): boolean {
  if (!isEmbeddedObjectData(bytes, 'package')) return false;
  // Apply the same path, duplicate and inflation limits as a document read. Only the
  // media types stream (Types, CT_Types, ECMA-376 Part 2 §7.2.3.2.3) needs inflation.
  let clean = true;
  const zip = readSelectedZipEntries(bytes, DEFAULT_ZIP_LIMITS, (name, size) => {
    if (MACRO_PART.test(name)) clean = false;
    return clean && name === CONTENT_TYPES && size <= MAX_CONTENT_TYPES_BYTES;
  });
  if (!clean || !zip.ok) return false;
  const types = zip.entries.get(CONTENT_TYPES);
  if (!types) return false;
  const decoded = decodeXmlBytes(types);
  if (!decoded.ok) return false;
  const parsed = readXml(decoded.xml);
  if (!parsed.ok) return false;
  const root = parsed.nodes.find((node) => node.type === 'element');
  if (!root || !/^(?:[^:]+:)?Types$/.test(root.name)) return false;
  // Parse attribute values so character references and alternate XML encodings cannot
  // hide a macro content type. The stream has one level of Default and Override elements.
  return root.children.every(
    (node) =>
      node.type === 'text' ||
      (/^(?:[^:]+:)?(?:Default|Override)$/.test(node.name) &&
        !node.children.some((child) => child.type === 'element') &&
        !!node.attributes.ContentType &&
        !MACRO_TYPE.test(node.attributes.ContentType))
  );
}

/** What the fragment writes itself, or never carries, whatever names it. */
const STORY_RELATIONSHIP_TYPES: ReadonlySet<string> = new Set(
  [
    'styles',
    'numbering',
    'footnotes',
    'endnotes',
    'header',
    'footer',
    'comments',
    'settings',
    'theme',
    'fontTable',
    'aFChunk',
    'subDocument',
    'officeDocument',
  ].map((name) => `${RELATIONSHIP_BASE}/${name}`)
);

/** The names a fragment gives its own parts. Another part under one of them would replace it. */
const FRAGMENT_PART_KEYS: ReadonlySet<string> = new Set(
  ['document', 'styles', 'numbering', 'footnotes', 'endnotes', 'comments', 'commentsExtended'].map(
    (name) => partNameKey(`/word/${name}.xml`)
  )
);

/** One part of an object, under its name in the source package. */
export interface TravelPart {
  readonly name: string;
  readonly contentType: string;
  /** The XML part without the references that stay behind, or the bytes of a binary part. */
  readonly content: OoxmlPart | Uint8Array;
  /** The relationships that travel: to other parts of the same object, and hyperlinks. */
  readonly relationships: readonly RelationshipRecord[];
}

/** Elements that are only a reference: without its relationship the element goes. */
function isReferenceElement(node: OoxmlElement): boolean {
  if (node.namespaceUri === DRAWINGML_MAIN_NAMESPACE_URI)
    return node.localName === 'hlinkClick' || node.localName === 'hlinkHover';
  return (
    (node.namespaceUri === CHART_NAMESPACE_URI || node.namespaceUri === CHARTEX_NAMESPACE_URI) &&
    (node.localName === 'externalData' || node.localName === 'userShapes')
  );
}

/** `root` without each reference to a relationship that is not in `kept`. */
function withoutReferences(root: OoxmlElement, kept: ReadonlySet<string>): OoxmlElement {
  const walk = (node: OoxmlElement): OoxmlElement | null => {
    const attributes = node.attributes.filter(
      ({ namespaceUri, value }) =>
        namespaceUri !== RELATIONSHIPS_NAMESPACE_URI || value === '' || kept.has(value)
    );
    let changed = attributes.length !== node.attributes.length;
    if (changed && isReferenceElement(node)) return null;
    const children: OoxmlNode[] = [];
    for (const child of node.children) {
      const next = child.kind === 'textValue' ? child : walk(child);
      if (next !== child) changed = true;
      if (next) children.push(next);
    }
    return changed ? ({ ...node, attributes, children } as OoxmlElement) : node;
  };
  return walk(root) ?? root;
}

function collectParts(
  pkg: OoxmlPackage,
  record: RelationshipRecord,
  trust: FragmentTrust,
  xmlOnly: boolean
): readonly TravelPart[] | null {
  const own = trust === 'own';
  const rootTypes = FOREIGN_ROOT_TYPES.get(record.type);
  if (record.targetMode === 'External' || STORY_RELATIONSHIP_TYPES.has(record.type)) return null;
  if (record.type === IMAGE_RELATIONSHIP_TYPE || (!own && !rootTypes)) return null;

  const parts = new Map<string, TravelPart | null>();
  const refused = new Set<string>();

  const admits = (type: string, depth: number, bytes: Uint8Array | null): boolean => {
    if (bytes && xmlOnly) return false;
    if (own) return true;
    if (bytes === null) return depth === 0 ? rootTypes!.has(type) : FOREIGN_CHILD_TYPES.has(type);
    if (type.startsWith('image/')) return depth > 0 && admittedMediaMime(bytes, type) !== null;
    if (depth === 0 && !rootTypes!.has(type)) return false;
    return PACKAGE_TYPES.has(type) && isMacroFreePackage(bytes);
  };

  /** Carry the part `name` and what it reaches. False when the part stays behind. */
  const carry = (name: string, depth: number): boolean => {
    const key = partNameKey(name);
    if (parts.has(key)) return true;
    if (refused.has(key)) return false;
    const xml = pkg.parts.get(name);
    const bytes = xml ? null : binaryPartBytes(pkg, name);
    // A damaged file can leave the type of binary data out. The data is still the document's own.
    const contentType = resolveContentTypeOf(pkg, name) ?? (own && bytes ? UNTYPED_BYTES : '');
    const records = relationshipsOf(pkg, name);
    if (
      depth > MAX_CHART_COPY_DEPTH ||
      parts.size >= MAX_CHART_COPY_PARTS ||
      FRAGMENT_PART_KEYS.has(key) ||
      (!xml && !bytes) ||
      // The ids inside binary bytes cannot be rewritten, so such a part names no other part.
      (bytes && records.length > 0) ||
      !contentType ||
      !admits(contentType.toLowerCase(), depth, bytes ?? null)
    ) {
      refused.add(key);
      return false;
    }
    if (!xml) {
      parts.set(key, { name, contentType, content: bytes!, relationships: [] });
      return true;
    }
    // Held open while its own parts are read, so the root stays first and a cycle ends here.
    parts.set(key, null);
    const relationships = records.filter((child) => {
      if (child.targetMode === 'External') return child.type === HYPERLINK_RELATIONSHIP_TYPE;
      const target = resolveInternalTarget(name, child.rawTarget);
      return target.ok && carry(target.partName, depth + 1);
    });
    const root = withoutReferences(xml.root, new Set(relationships.map(({ id }) => id)));
    const content = root === xml.root ? xml : { ...xml, root };
    parts.set(key, { name, contentType, content, relationships });
    return true;
  };

  const target = resolveInternalTarget(record.ownerPart, record.rawTarget);
  if (!target.ok || !carry(target.partName, 0)) return null;
  return [...parts.values()].filter((part) => part !== null);
}

/** A copy or paste asks for the same object more than once. */
const travelling = new WeakMap<OoxmlPackage, Map<string, readonly TravelPart[] | null>>();

/** Names an object: two relationships of one part with the same key share one copy of it. */
export const travelTargetKey = (type: string, partName: string, cell = 0): string =>
  `${cell}\0${type}\0${partNameKey(partName)}`;

/**
 * Every part of the object that `record`, a relationship of a story part, names, the named part
 * first. Null for a picture, which travels as media, and when the named
 * part itself cannot travel. With `xmlOnly`, binary parts such as a chart's workbook stay
 * behind.
 */
export function travelPartsOf(
  pkg: OoxmlPackage,
  record: RelationshipRecord,
  trust: FragmentTrust,
  xmlOnly = false
): readonly TravelPart[] | null {
  if (record.targetMode === 'External') return null;
  const target = resolveInternalTarget(record.ownerPart, record.rawTarget);
  if (!target.ok) return null;
  let known = travelling.get(pkg);
  if (!known) travelling.set(pkg, (known = new Map()));
  const key = `${trust}\0${xmlOnly}\0${travelTargetKey(record.type, target.partName)}`;
  let parts = known.get(key);
  if (parts === undefined) {
    parts = collectParts(pkg, record, trust, xmlOnly);
    known.set(key, parts);
  }
  return parts;
}

/** `pkg` with only `parts` in it, as the source of a copy into another package. */
export function packageOfTravelParts(
  pkg: OoxmlPackage,
  parts: readonly TravelPart[]
): OoxmlPackage {
  const trees = new Map<string, OoxmlPart>();
  const bytes = new Map<string, Uint8Array>();
  const relationships = new Map<string, readonly RelationshipRecord[]>();
  for (const part of parts) {
    if (part.content instanceof Uint8Array) bytes.set(part.name, part.content);
    else trees.set(part.name, part.content);
    relationships.set(part.name, part.relationships);
  }
  return { ...pkg, parts: trees, partBytes: bytes, relationships };
}

/**
 * Add the relationships that `ids` reach through a diagram. The data part names the saved
 * drawing (`dsp:dataModelExt/@relId`) by a relationship of the STORY part, so no markup in the
 * text holds that id.
 */
export function addDiagramDrawingIds(pkg: OoxmlPackage, ownerPart: string, ids: Set<string>): void {
  for (const record of relationshipsOf(pkg, ownerPart)) {
    if (record.type !== DATA_RELATIONSHIP_TYPE || !ids.has(record.id)) continue;
    const data = internalPartRoot(pkg, ownerPart, record.id, DATA_RELATIONSHIP_TYPE);
    const drawing = data && drawingRelationshipId(data.root);
    if (drawing && internalPartRoot(pkg, ownerPart, drawing, DRAWING_RELATIONSHIP_TYPE))
      ids.add(drawing);
  }
}

/** Whether `record` names the saved drawing of a diagram, which its data part refers to. */
export function isDiagramDrawingRelationship(record: RelationshipRecord): boolean {
  return record.type === DRAWING_RELATIONSHIP_TYPE;
}
