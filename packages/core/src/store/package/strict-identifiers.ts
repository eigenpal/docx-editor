// Strict conformance identifiers, read as their Transitional equivalents.
//
// A Strict document (ECMA-376 Part 1, 2.1) and a Transitional document (Part 4, 2.1) use the
// same markup with other identifiers. Strict names its namespaces and relationship types under
// `http://purl.oclc.org/ooxml/`; Transitional names them under
// `http://schemas.openxmlformats.org/`. The package reader maps each Strict identifier to its
// Transitional equivalent at the read boundary, so the canonical tree, layout, editing, and
// collaboration see one vocabulary.
//
// The tables are closed lists taken from the standard, never a prefix rewrite:
//   - namespaces: the `targetNamespace` of each Strict schema (Part 1, Annex A) against the
//     Transitional schema of the same name (Part 4, Annex A), plus the root namespaces of the
//     part summaries (Part 1, 11.3, 12.3, 13.3, 14.2, and 15.2 against Part 4, 9.2, 10.2,
//     11.2, 12.2, and 13.2);
//   - relationship types: the source relationship of each part (the same subclauses), and the
//     explicit relationships of Part 1, 11.4 to 11.9, 12.4, 13.4, 13.5, and 15.3 against
//     Part 4, 9.3 to 9.8, 10.3, 11.3, 11.4, and 13.3.
// An identifier outside the tables stays as it is authored. The Open Packaging Conventions
// identifiers (Part 2) and the Markup Compatibility namespace (Part 3) are the same in both
// conformance classes, so they are not in the tables.
//
// The Strict value spaces are subsets of the Transitional ones for every simple type that
// differs (for example `ST_Jc`, `ST_OnOff`, and `ST_Percentage`; Part 4, 14.11), so a Strict
// tree with Transitional identifiers is Transitional markup. Only the conformance claim must
// go: see `w:conformance` below.

import { DRAWINGML_MAIN_NAMESPACE_URI, WML_NAMESPACE_URI } from './ooxml-shared.ts';
import type { OoxmlAttribute } from './ooxml-tree.ts';

const STRICT = 'http://purl.oclc.org/ooxml/';
const TRANSITIONAL = 'http://schemas.openxmlformats.org/';

/** Strict namespace path → Transitional namespace path, both after their roots. */
const NAMESPACE_PATHS: readonly (readonly [string, string])[] = [
  ['wordprocessingml/main', 'wordprocessingml/2006/main'],
  ['spreadsheetml/main', 'spreadsheetml/2006/main'],
  ['presentationml/main', 'presentationml/2006/main'],
  ['drawingml/main', 'drawingml/2006/main'],
  ['drawingml/chart', 'drawingml/2006/chart'],
  ['drawingml/chartDrawing', 'drawingml/2006/chartDrawing'],
  ['drawingml/diagram', 'drawingml/2006/diagram'],
  ['drawingml/lockedCanvas', 'drawingml/2006/lockedCanvas'],
  ['drawingml/picture', 'drawingml/2006/picture'],
  ['drawingml/spreadsheetDrawing', 'drawingml/2006/spreadsheetDrawing'],
  ['drawingml/wordprocessingDrawing', 'drawingml/2006/wordprocessingDrawing'],
  ['officeDocument/relationships', 'officeDocument/2006/relationships'],
  ['officeDocument/sharedTypes', 'officeDocument/2006/sharedTypes'],
  ['officeDocument/math', 'officeDocument/2006/math'],
  ['officeDocument/bibliography', 'officeDocument/2006/bibliography'],
  ['officeDocument/characteristics', 'officeDocument/2006/characteristics'],
  ['officeDocument/customXml', 'officeDocument/2006/customXml'],
  ['officeDocument/customXmlDataProps', 'officeDocument/2006/customXmlDataProps'],
  ['officeDocument/docPropsVTypes', 'officeDocument/2006/docPropsVTypes'],
  ['officeDocument/extendedProperties', 'officeDocument/2006/extended-properties'],
  ['officeDocument/customProperties', 'officeDocument/2006/custom-properties'],
  ['schemaLibrary/main', 'schemaLibrary/2006/main'],
];

/** Relationship type names that keep their spelling under `officeDocument/relationships/`. */
const RELATIONSHIP_NAMES: readonly string[] = [
  'aFChunk',
  'attachedTemplate',
  'audio',
  'calcChain',
  'chart',
  'chartUserShapes',
  'chartsheet',
  'commentAuthors',
  'comments',
  'connections',
  'control',
  'customProperty',
  'customXml',
  'customXmlProps',
  'diagramColors',
  'diagramData',
  'diagramLayout',
  'diagramQuickStyle',
  'dialogsheet',
  'drawing',
  'endnotes',
  'externalLink',
  'externalLinkPath',
  'font',
  'fontTable',
  'footer',
  'footnotes',
  'frame',
  'glossaryDocument',
  'handoutMaster',
  'header',
  'htmlPubSaveAs',
  'hyperlink',
  'image',
  'mailMergeHeaderSource',
  'mailMergeRecipientData',
  'mailMergeSource',
  'notesMaster',
  'notesSlide',
  'numbering',
  'officeDocument',
  'movie',
  'oleObject',
  'package',
  'pivotCacheDefinition',
  'pivotCacheRecords',
  'pivotTable',
  'presProps',
  'printerSettings',
  'queryTable',
  'revisionHeaders',
  'revisionLog',
  'settings',
  'sharedStrings',
  'sheetMetadata',
  'slide',
  'slideLayout',
  'slideMaster',
  'slideUpdateInfo',
  'slideUpdateUrl',
  'styles',
  'subDocument',
  'table',
  'tableSingleCells',
  'tableStyles',
  'tags',
  'theme',
  'themeOverride',
  'transform',
  'usernames',
  'video',
  'viewProps',
  'volatileDependencies',
  'webSettings',
  'worksheet',
  'xmlMaps',
];

const STRICT_RELATIONSHIPS = `${STRICT}officeDocument/relationships/`;
const TRANSITIONAL_RELATIONSHIPS = `${TRANSITIONAL}officeDocument/2006/relationships/`;

const NAMESPACES: ReadonlyMap<string, string> = new Map(
  NAMESPACE_PATHS.map(([strict, transitional]) => [STRICT + strict, TRANSITIONAL + transitional])
);

const RELATIONSHIP_TYPES: ReadonlyMap<string, string> = new Map([
  ...RELATIONSHIP_NAMES.map(
    (name) => [STRICT_RELATIONSHIPS + name, TRANSITIONAL_RELATIONSHIPS + name] as const
  ),
  // Part 1, 15.2.12.2 and 15.2.12.3 against Part 4, 13.2.11 and 13.2.12: respelled.
  [`${STRICT_RELATIONSHIPS}customProperties`, `${TRANSITIONAL_RELATIONSHIPS}custom-properties`],
  [`${STRICT_RELATIONSHIPS}extendedProperties`, `${TRANSITIONAL_RELATIONSHIPS}extended-properties`],
  // Part 1, 15.2.16 against Part 4, 13.2.16: the Transitional type is the package one.
  [
    `${STRICT_RELATIONSHIPS}metadata/thumbnail`,
    `${TRANSITIONAL}package/2006/relationships/metadata/thumbnail`,
  ],
]);

/**
 * The Transitional namespace for a Strict namespace URI. Any other URI is returned as it is.
 *
 * @internal
 */
export function transitionalNamespaceUri(uri: string): string {
  return uri.startsWith(STRICT) ? (NAMESPACES.get(uri) ?? uri) : uri;
}

/**
 * The Transitional relationship type for a Strict one. Any other type is returned as it is.
 *
 * @internal
 */
export function transitionalRelationshipType(type: string): string {
  return type.startsWith(STRICT) ? (RELATIONSHIP_TYPES.get(type) ?? type) : type;
}

/** Whether `value` names a Strict identifier at all; a cheap gate before any rewrite. */
export function hasStrictIdentifier(value: string): boolean {
  return value.includes(STRICT);
}

// A namespace declaration inside `w:dataBinding/@w:prefixMappings`: `xmlns:ns0='uri'`. Every
// quantifier is bounded or anchored on a quote, so a hostile value cannot backtrack.
const PREFIX_MAPPING_URI = /(xmlns(?::[^\s=]{1,256})?\s{0,16}=\s{0,16})(['"])([^'"]{0,2048})\2/g;

/**
 * `w:dataBinding/@w:prefixMappings` (ECMA-376 Part 1, 17.5.2.6) with each Strict namespace
 * replaced by its Transitional equivalent. The XPath resolves against parts whose namespaces
 * the reader maps, so a mapping left Strict would stop matching them.
 *
 * @internal
 */
export function transitionalPrefixMappings(value: string): string {
  if (!hasStrictIdentifier(value)) return value;
  return value.replace(
    PREFIX_MAPPING_URI,
    (_whole: string, head: string, quote: string, uri: string) =>
      `${head}${quote}${transitionalNamespaceUri(uri)}${quote}`
  );
}

/** The Open Packaging Conventions relationships namespace (Part 2, 6.5.3.4), in both classes. */
const PACKAGE_RELATIONSHIPS_NAMESPACE_URI =
  'http://schemas.openxmlformats.org/package/2006/relationships';

/**
 * The attributes of one element, with each attribute value that names a Strict identifier
 * replaced by its Transitional equivalent. Returns `attributes` itself when nothing changes.
 *
 * `namespaceUri` is the element's namespace AFTER the reader mapped it. The values mapped:
 *   - `Relationship/@Type` in a relationships part (Part 2, 6.5.3.4);
 *   - `a:graphicData/@uri` (`CT_GraphicalObjectData`, Part 1, 20.1.2.2.17), which names the
 *     namespace of the graphic object;
 *   - `w:dataBinding/@w:prefixMappings` (`CT_DataBinding`, Part 1, 17.5.2.6).
 * `w:document/@w:conformance="strict"` (`CT_Document`, `ST_ConformanceClass`; Part 1, 17.2.3
 * and 22.9.2.2) is removed: the tree holds Transitional identifiers, so the document saves as
 * Transitional, which is the default when the attribute is absent.
 *
 * Other URI-valued attributes stay as authored: extension URIs (`a:ext/@uri`) are GUIDs,
 * compatibility settings name vendor URIs, and custom XML names the author's own namespaces.
 *
 * @internal
 */
export function transitionalAttributes(
  namespaceUri: string,
  localName: string,
  attributes: readonly OoxmlAttribute[]
): readonly OoxmlAttribute[] {
  if (namespaceUri === WML_NAMESPACE_URI) {
    if (localName === 'document') {
      const index = attributes.findIndex(
        (attribute) =>
          attribute.localName === 'conformance' &&
          attribute.namespaceUri === WML_NAMESPACE_URI &&
          attribute.value === 'strict'
      );
      return index < 0 ? attributes : attributes.filter((_, at) => at !== index);
    }
    if (localName === 'dataBinding')
      return mappedValue(
        attributes,
        WML_NAMESPACE_URI,
        'prefixMappings',
        transitionalPrefixMappings
      );
    return attributes;
  }
  if (namespaceUri === DRAWINGML_MAIN_NAMESPACE_URI && localName === 'graphicData')
    return mappedValue(attributes, '', 'uri', transitionalNamespaceUri);
  if (namespaceUri === PACKAGE_RELATIONSHIPS_NAMESPACE_URI && localName === 'Relationship')
    return mappedValue(attributes, '', 'Type', transitionalRelationshipType);
  return attributes;
}

function mappedValue(
  attributes: readonly OoxmlAttribute[],
  namespaceUri: string,
  localName: string,
  map: (value: string) => string
): readonly OoxmlAttribute[] {
  const index = attributes.findIndex(
    (attribute) => attribute.localName === localName && attribute.namespaceUri === namespaceUri
  );
  if (index < 0) return attributes;
  const attribute = attributes[index]!;
  const value = map(attribute.value);
  if (value === attribute.value) return attributes;
  const mapped = attributes.slice();
  mapped[index] = { ...attribute, value } as OoxmlAttribute;
  return mapped;
}
