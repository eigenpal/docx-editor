// A table of contents written as a simple field, rewritten as its complex field.
//
// `w:fldSimple` (`CT_SimpleField`, §17.16.19) holds a field's instruction and its whole
// result inside one paragraph. A refreshed TOC result is a run of paragraphs, so it cannot
// stay a simple field. The complex form (`w:fldChar`, §17.16.18, and `w:instrText`,
// §17.16.23) has the same meaning and can span paragraphs, so a TOC (§17.16.5.68) refresh
// first rewrites a simple field as a complex one.

import { findNode, type EditOptions } from '../package/ooxml-edit.ts';
import type { OoxmlPart } from '../package/ooxml-tree.ts';
import { fldCharType } from '../package/field-nodes.ts';
import { detectBodyTocs, tocSimpleFieldId, type DetectedToc } from '../package/toc-detect.ts';
import { complexFieldFromSimple } from './field-simple-to-complex.ts';

/** The part and TOC to edit: unchanged for a complex field, rewritten for a simple one. */
export interface ComplexToc {
  readonly part: OoxmlPart;
  readonly toc: DetectedToc;
}

/**
 * `toc` as a complex field. A complex field comes back as it is. A simple field is rewritten
 * in place, and the TOC is detected again in the rewritten part. Its begin marker is a new
 * node, so a TOC outside a content control takes a new id. Null when the rewrite fails.
 */
export function complexToc(
  part: OoxmlPart,
  toc: DetectedToc,
  options?: EditOptions
): ComplexToc | null {
  const simpleId = tocSimpleFieldId(toc);
  if (simpleId === undefined) return { part, toc };
  const rewritten = complexFieldFromSimple(part, simpleId, options);
  if (!rewritten.ok) return null;
  // The first marker run holds the begin field character.
  const marker = findNode(rewritten.part, rewritten.created[0] ?? '');
  const begin =
    marker && marker.kind !== 'textValue'
      ? marker.children.find((child) => fldCharType(child) === 'begin')
      : undefined;
  const again = begin
    ? detectBodyTocs(rewritten.part).find((candidate) => candidate.beginNodeId === begin.id)
    : undefined;
  return again ? { part: rewritten.part, toc: again } : null;
}
