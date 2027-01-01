// Which blocks can draw text in a face that a language selects.
//
// The scan in `east-asian-font-families.ts` resolves the cascade of every run. Most documents
// have no text for it to find, and what the XML reader noted about each block shows that.

import { knownFontDeclarations } from '../store/package/block-facts.ts';
import type { OoxmlElement, OoxmlNode } from '../store/package/ooxml-tree.ts';
import {
  EAST_ASIAN_TEXT,
  FIELD,
  knownNodeFacts,
  NOTE_REFERENCE,
  paragraphFlags,
  SYMBOL,
} from '../store/package/paragraph-content-flags.ts';

/** The nodes between a story and its paragraphs. */
const CONTAINERS: ReadonlySet<OoxmlNode['kind']> = new Set([
  'body',
  'table',
  'tableRow',
  'tableCell',
  'contentControl',
  'contentControlContent',
] as const);
/** Their properties, which hold no text. */
const PROPERTIES: ReadonlySet<string> = new Set([
  'sectPr',
  'sdtPr',
  'sdtEndPr',
  'tblPr',
  'tblGrid',
  'tblPrEx',
  'trPr',
  'tcPr',
]);
/** Text that layout makes for a field, a symbol or a note mark is not in the tree. */
const LANGUAGE_CONTENT = EAST_ASIAN_TEXT | FIELD | SYMBOL | NOTE_REFERENCE;

const selections = new WeakMap<object, boolean>();

/**
 * Whether a w:rFonts (CT_Fonts, ECMA-376 Part 1, 17.3.2.26) can put text in an East Asian face
 * that has no East Asian characters: through w:hint (ST_Hint, §17.18.41), or through an East
 * Asian theme font (ST_Theme, §17.18.96) in one of the other slots.
 */
function selectsLanguageFace(font: OoxmlElement): boolean {
  let known = selections.get(font.attributes);
  if (known === undefined) {
    known = font.attributes.some(
      ({ localName, value }) =>
        (localName === 'hint' && value === 'eastAsia') ||
        (localName !== 'eastAsiaTheme' && localName.endsWith('Theme') && value.endsWith('EastAsia'))
    );
    selections.set(font.attributes, known);
  }
  return known;
}

/** Whether a w:rFonts anywhere under `root` {@link selectsLanguageFace}. */
export function namesLanguageFace(root: OoxmlElement): boolean {
  const known = knownFontDeclarations(root);
  if (known) return known.some(selectsLanguageFace);
  const pending: OoxmlNode[] = [root];
  while (pending.length > 0) {
    const node = pending.pop()!;
    if (node.kind === 'textValue') continue;
    if (node.localName === 'rFonts' && selectsLanguageFace(node)) return true;
    for (const child of node.children) pending.push(child);
  }
  return false;
}

/**
 * Whether no text under `block` can draw in an East Asian face, unless a style selects one. An
 * edit leaves the nodes above it without facts, so this asks their children.
 */
export function omitsLanguageFaces(block: OoxmlNode): boolean {
  if (block.kind === 'textValue') return true;
  const flags = block.kind === 'paragraph' ? paragraphFlags(block) : knownNodeFacts(block)?.flags;
  if (flags !== undefined) return !(flags & LANGUAGE_CONTENT) && !namesLanguageFace(block);
  if (CONTAINERS.has(block.kind)) return block.children.every(omitsLanguageFaces);
  // Any other content goes to the scan.
  return block.children.length === 0 || PROPERTIES.has(block.localName);
}
