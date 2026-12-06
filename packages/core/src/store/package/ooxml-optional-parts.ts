// Parts a document opens without, when they cannot be read.
//
// Layout and editing never depend on these parts. They carry data that rides along with the
// document: custom XML data, its properties, and the file properties. One malformed part of
// this kind must not refuse the whole document. The reader keeps such a part as its stored
// bytes, never parses it further (so a DTD or an entity in it is never expanded), and saves it
// back unchanged. Every other part stays fail-closed.
//
// The kinds come from the standard:
//   - Custom XML Data Storage part, ECMA-376 Part 1, 15.2.5: "can contain arbitrary XML" and is
//     there to round-trip custom data with the package.
//   - Custom XML Data Storage Properties part, ECMA-376 Part 1, 15.2.6, with the root
//     `ds:datastoreItem` (Part 1, 22.5.2.1).
//   - Core Properties part, ECMA-376 Part 2, 8.2.
//   - Extended and Custom File Properties parts, ECMA-376 Part 1, 15.2.12.3 and 15.2.12.2.
// A Thumbnail part (Part 1, 15.2.16) is an image and is never parsed, so it needs no entry.
//
// A part qualifies by the relationships that target it, never by its name or content type: a
// Custom XML Data Storage part has the generic `application/xml` type. When ANY other
// relationship also targets the part, it is not tolerated, so a hostile package cannot present
// the styles part as custom data to have its errors skipped.

import { asciiFold } from './opc-names.ts';
import { resolveRelationship, type RelationshipRecord } from './relationships.ts';

const OFFICE_RELS = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const STRICT_OFFICE_RELS = 'http://purl.oclc.org/ooxml/officeDocument/relationships';

/** Relationship types whose targets a document can open without. Transitional and Strict URIs. */
const OPTIONAL_RELATIONSHIP_TYPES: ReadonlySet<string> = new Set([
  `${OFFICE_RELS}/customXml`,
  `${OFFICE_RELS}/customXmlProps`,
  `${OFFICE_RELS}/extended-properties`,
  `${OFFICE_RELS}/custom-properties`,
  `${STRICT_OFFICE_RELS}/customXml`,
  `${STRICT_OFFICE_RELS}/customXmlProps`,
  `${STRICT_OFFICE_RELS}/extendedProperties`,
  `${STRICT_OFFICE_RELS}/customProperties`,
  'http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties',
  // The pre-standard spelling some producers still write for the core properties relationship.
  `${OFFICE_RELS}/metadata/core-properties`,
]);

/**
 * Folded names of the parts that stay bytes when they cannot be read: every internal target of
 * an optional relationship that no other relationship targets.
 */
export function optionalPartKeys(records: Iterable<RelationshipRecord>): ReadonlySet<string> {
  const optional = new Set<string>();
  const required = new Set<string>();
  for (const record of records) {
    const resolved = resolveRelationship(record);
    if (resolved.mode !== 'Internal' || !resolved.target.ok) continue;
    const key = asciiFold(resolved.target.partName);
    (OPTIONAL_RELATIONSHIP_TYPES.has(record.type) ? optional : required).add(key);
  }
  for (const key of required) optional.delete(key);
  return optional;
}
