// Several opening passes need the same descendants of a w:tr (CT_Row,
// ECMA-376 Part 1 §17.4.78). Share one bounded read. Only an immutable
// row owns the answer. Even an edit with the same row id replaces it.
import { W14_NAMESPACE_URI, WML_NAMESPACE_URI } from './ooxml-shared.ts';
import type { OoxmlElement, OoxmlNode } from './ooxml-tree.ts';
import { MAX_XML_DEPTH } from './xml-reader.ts';

export const OPENING_ROW_LIMIT = 4096;
export const FONT_TEXT_ELEMENTS: ReadonlySet<string> = new Set([
  't',
  'delText',
  'instrText',
  'delInstrText',
]);

interface OpeningRow {
  readonly fonts: readonly OoxmlElement[];
  readonly fontVisits: number;
  readonly textLength: number;
  readonly ids: readonly string[];
  readonly mayMoveNumbers: boolean;
  readonly hasNote: boolean;
}
const rows = new WeakMap<object, OpeningRow | null>();

export function knownOpeningRow(row: object): OpeningRow | null | undefined {
  return rows.get(row);
}

export function openingRow(row: OoxmlElement): OpeningRow | null {
  if (row.kind !== 'tableRow' || row.localName !== 'tr' || row.namespaceUri !== WML_NAMESPACE_URI)
    return null;
  const known = rows.get(row);
  if (known !== undefined) return known;
  const fonts: OoxmlElement[] = [];
  const ids: string[] = [];
  let textLength = 0;
  let fontVisits = 0;
  let left = OPENING_ROW_LIMIT;
  let mayMoveNumbers = false;
  let hasNote = false;
  function visit(node: OoxmlNode, depth: number): boolean {
    if (--left < 0 || depth > MAX_XML_DEPTH) return false;
    fontVisits++;
    if (node.kind === 'textValue') {
      textLength += node.value.length;
      return true;
    }
    // Preserve even a misplaced w14:paraId (MS-DOCX §2.6.2.3), in tree order.
    for (const attr of node.attributes) {
      if (attr.localName === 'paraId' && attr.namespaceUri === W14_NAMESPACE_URI) {
        ids.push(attr.value);
        break;
      }
    }
    // w:footnoteReference and w:endnoteReference (CT_FtnEdnRef, §§17.11.14, 17.11.7).
    if (node.kind === 'noteReference') hasNote = true;
    const name = node.localName;
    // A nested w:tbl (CT_Tbl, §17.4.37) owns its rows separately. The
    // font scan can descend into w:sym (CT_Sym, §17.3.3.30) conditionally.
    if (node.kind === 'table' || name === 'sym') return false;
    // The catalog reads every rFonts. The script scan reads only w:rFonts
    // (CT_Fonts, §17.3.2.26), in reverse sibling order. Both need the
    // original attributes. Neither can skip a hidden descendant here.
    if (name === 'rFonts') {
      if (node.children.length) return false;
      fonts.push(node);
    }
    if (node.namespaceUri === WML_NAMESPACE_URI && FONT_TEXT_ELEMENTS.has(name)) {
      // The script scan charges w:t (CT_Text, §17.3.3.31) once.
      for (const child of node.children) {
        if (--left < 0 || child.kind !== 'textValue') return false;
        textLength += child.value.length;
      }
      return true;
    }
    // Paragraph marks (CT_TrackChange, §§17.13.5.15, 17.13.5.20,
    // 17.13.5.21, 17.13.5.26) and w:pPrChange (CT_PPrChange, §17.13.5.29).
    if (
      name === 'ins' ||
      name === 'del' ||
      name === 'moveFrom' ||
      name === 'moveTo' ||
      name === 'pPrChange'
    )
      mayMoveNumbers = true;
    for (const child of node.children) if (!visit(child, depth + 1)) return false;
    return true;
  }
  const result = visit(row, 0)
    ? { fonts, fontVisits, textLength, ids, mayMoveNumbers, hasNote }
    : null;
  rows.set(row, result);
  return result;
}
