// The list marker faces a large open asks for, read in growing body prefixes, match one walk of
// the same prefix, and the read of the whole document after them reads only the blocks after
// the last prefix.

import { describe, expect, spyOn, test } from 'bun:test';
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate';
import { openTreeSessionView } from '../../binding/tree-session.ts';
import type { TreeDocxSessionView } from '../../binding/tree-session-contract.ts';
import * as synthesized from '../../layout/synthesized-font-families.ts';
import { usedNumberingFontFamilies } from '../../layout/synthesized-font-families.ts';
import type { OoxmlElement } from '../../store/package/ooxml-tree.ts';
import { bodyBlocksOf, resolverGlyphFontFamilies } from '../resolver-glyph-font-families.ts';
import { documentBytes } from './shape-selection-fixture.ts';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const NUMBERING_REL =
  'http://schemas.openxmlformats.org/officeDocument/2006/relationships/numbering';
const NUMBERING_TYPE =
  'application/vnd.openxmlformats-officedocument.wordprocessingml.numbering+xml';

/** A `w:lvl` (`CT_Lvl`, ECMA-376 Part 1 §17.9.6) with marker faces in `w:rFonts` (`CT_Fonts`, §17.3.2.26). */
const level = (format: string, text: string, fonts = '', depth = 0) =>
  `<w:lvl w:ilvl="${depth}"><w:start w:val="1"/><w:numFmt w:val="${format}"/><w:lvlText w:val="${text}"/>` +
  `<w:lvlJc w:val="left"/>${fonts ? `<w:rPr><w:rFonts ${fonts}/></w:rPr>` : ''}</w:lvl>`;

// `ideographZodiac` (ST_NumberFormat, §17.18.59) writes ideographs for 1 to 12 and digits
// after them, so the East Asian face of a marker depends on its number.
const NUMBERING =
  `<w:numbering xmlns:w="${W}">` +
  `<w:abstractNum w:abstractNumId="0">${level('decimal', '%1.', 'w:ascii="Decimal Face" w:hAnsi="Decimal Face"')}</w:abstractNum>` +
  `<w:abstractNum w:abstractNumId="1">${level('ideographZodiac', '%1')}${level('ideographTraditional', '%2', '', 1)}</w:abstractNum>` +
  `<w:abstractNum w:abstractNumId="2">${level('bullet', '\uF0B7', 'w:ascii="Symbol" w:hAnsi="Symbol"')}</w:abstractNum>` +
  '<w:num w:numId="1"><w:abstractNumId w:val="0"/></w:num>' +
  '<w:num w:numId="2"><w:abstractNumId w:val="1"/></w:num>' +
  '<w:num w:numId="3"><w:abstractNumId w:val="2"/></w:num>' +
  '</w:numbering>';

/** A `w:p` numbered by `w:numPr` (`CT_NumPr`, §17.3.1.19), with a mark face in `w:rPr`. */
const item = (numId: number, mark = '', depth = 0) =>
  `<w:p><w:pPr><w:numPr><w:ilvl w:val="${depth}"/><w:numId w:val="${numId}"/></w:numPr>` +
  `${mark ? `<w:rPr><w:rFonts ${mark}/></w:rPr>` : ''}</w:pPr><w:r><w:t>Item</w:t></w:r></w:p>`;
const plain = '<w:p><w:r><w:t>Plain</w:t></w:r></w:p>';

/** The zodiac list's first 13 items, then one whose number 14 is no ideograph. */
const ZODIAC = item(2).repeat(13) + item(2, 'w:eastAsia="Late EA Face"');

function open(body: string, header?: string): TreeDocxSessionView {
  const files = unzipSync(documentBytes(body, header));
  files['word/numbering.xml'] = strToU8(NUMBERING);
  const rels = 'word/_rels/document.xml.rels';
  files[rels] = strToU8(
    strFromU8(files[rels]!).replace(
      '</Relationships>',
      `<Relationship Id="rIdN" Type="${NUMBERING_REL}" Target="numbering.xml"/></Relationships>`
    )
  );
  const types = '[Content_Types].xml';
  files[types] = strToU8(
    strFromU8(files[types]!).replace(
      '</Types>',
      `<Override PartName="/word/numbering.xml" ContentType="${NUMBERING_TYPE}"/></Types>`
    )
  );
  const opened = openTreeSessionView(zipSync(files));
  if (!opened.ok) throw new Error(opened.reason);
  return opened.session;
}

/** One walk of every story, with the main body cut to its first `limit` blocks. */
function oneWalk(session: TreeDocxSessionView, limit?: number): readonly string[] {
  const main = session.part().root;
  const blocks = bodyBlocksOf(session).slice(0, limit);
  const roots = session.storyParts().map(({ root }) =>
    root === main && limit !== undefined
      ? ({
          ...root,
          children: root.children.map((child) =>
            child.kind === 'body' ? { ...child, children: blocks } : child
          ),
        } as OoxmlElement)
      : root
  );
  return usedNumberingFontFamilies(
    roots,
    session.numberingRoot(),
    session.stylesRoot(),
    session.documentThemeFonts()
  );
}

/** The marker faces at the end of a read's families: they come last. */
const markerFaces = (families: readonly string[], expected: readonly string[]) =>
  families.slice(families.length - expected.length);

describe('list marker faces of a large open', () => {
  test('each prefix continues the list count of the prefix before it', () => {
    const session = open(item(1) + plain + ZODIAC + item(3) + plain);
    // The step at 15 starts with the 14th zodiac item. A count from 1 there drew it as `子`
    // and asked for its East Asian face, which its number 14 never draws in.
    for (const limit of [2, 15, 16, 17]) {
      const expected = oneWalk(session, limit);
      expect(expected).not.toContain('Late EA Face');
      const families = resolverGlyphFontFamilies(session, limit);
      expect(markerFaces(families, expected)).toEqual(expected);
      expect(families).not.toContain('Late EA Face');
    }
  });

  test('the whole read after the prefixes walks only the blocks after them', () => {
    // The zodiac level names no face, so a paragraph mark's `w:rFonts` names the marker's.
    const header = item(2, 'w:ascii="Header Face"') + item(2, 'w:ascii="symbol"');
    const session = open(
      item(1) + plain + ZODIAC + item(3) + item(2, 'w:ascii="Late Face"'),
      header
    );
    const count = bodyBlocksOf(session).length;
    for (const limit of [3, 9, count - 1]) resolverGlyphFontFamilies(session, limit);
    const walks = spyOn(synthesized, 'usedNumberingFontFamilies');
    const continued = spyOn(synthesized, 'continueStoryMarkerFaces');
    try {
      const families = resolverGlyphFontFamilies(session);
      expect(walks).not.toHaveBeenCalled();
      expect(continued).toHaveBeenCalledTimes(1);
      expect(continued.mock.calls[0]![0]).toHaveLength(1);
      const expected = oneWalk(session);
      // One spelling of `Symbol`: the one its first story in the story order gives it.
      expect(expected.filter((family) => family.toLowerCase() === 'symbol')).toHaveLength(1);
      expect(expected).toContain('Header Face');
      expect(expected).toContain('Late Face');
      expect(markerFaces(families, expected)).toEqual(expected);
    } finally {
      walks.mockRestore();
      continued.mockRestore();
    }
  });

  test('an edit invalidates the opening counters', () => {
    const session = open(item(1) + plain + ZODIAC + plain);
    for (const limit of [3, 9]) resolverGlyphFontFamilies(session, limit);
    // Take out two zodiac items: the last one's number falls to 12, an ideograph.
    const [, , zodiacOne, zodiacTwo] = bodyBlocksOf(session);
    expect(
      session.applyTreeOps([
        { op: 'deleteBlock', blockId: zodiacOne!.id },
        { op: 'deleteBlock', blockId: zodiacTwo!.id },
      ]).committed
    ).toBe(true);
    const edited = oneWalk(session);
    expect(edited).toContain('Late EA Face');
    expect(markerFaces(resolverGlyphFontFamilies(session), edited)).toEqual(edited);
  });

  // LISTNUM (§17.16.5.33) in w:instrText (CT_Text, §17.16.23) can
  // select the preceding list even if that item appeared in an earlier step.
  for (const restart of [true, false]) {
    test(`a late LISTNUM field ${restart ? 'restarts level two' : 'advances the list'}`, () => {
      const field =
        '<w:p><w:r><w:fldChar w:fldCharType="begin"/></w:r>' +
        `<w:r><w:instrText xml:space="preserve"> LISTNUM ${restart ? '\\l 1' : ''} </w:instrText></w:r>` +
        '<w:r><w:fldChar w:fldCharType="end"/></w:r></w:p>';
      const earlier = restart ? item(2) + item(2, '', 1).repeat(10) : item(2).repeat(11);
      const body = earlier + field + item(2, 'w:eastAsia="Tail Face"', restart ? 1 : 0) + plain;
      for (const limits of [[11], [11, 13], [11, 12, 13]]) {
        const session = open(body);
        const walks = spyOn(synthesized, 'usedNumberingFontFamilies');
        try {
          for (const limit of limits) {
            const result = resolverGlyphFontFamilies(session, limit);
            expect(result.includes('Tail Face')).toBe(restart && limit >= 13);
          }
          const families = resolverGlyphFontFamilies(session);
          expect(families.includes('Tail Face')).toBe(restart);
          expect(walks).not.toHaveBeenCalled();
          expect(oneWalk(session).includes('Tail Face')).toBe(restart);
        } finally {
          walks.mockRestore();
        }
      }
    });
  }
});
