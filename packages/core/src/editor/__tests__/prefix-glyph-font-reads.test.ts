// The glyph faces of a growing body prefix, read step by step during a large open, match a
// one-shot scan of the same prefix in every step: growing, repeated, shrinking, and after edits.

import { describe, expect, spyOn, test } from 'bun:test';
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate';
import { openTreeSessionView } from '../../binding/tree-session.ts';
import type { TreeDocxSessionView } from '../../binding/tree-session-contract.ts';
import * as eastAsian from '../../layout/east-asian-font-families.ts';
import { eastAsianLanguageFontFamilies } from '../../layout/east-asian-font-families.ts';
import * as synthesized from '../../layout/synthesized-font-families.ts';
import { symbolFieldFontFamilies } from '../../layout/synthesized-font-families.ts';
import type { OoxmlElement } from '../../store/package/ooxml-tree.ts';
import { bodyBlocksOf, resolverGlyphFontFamilies } from '../resolver-glyph-font-families.ts';
import { documentBytes } from './shape-selection-fixture.ts';

/** A run whose East Asian text draws in `face` (`w:rFonts`, `CT_Fonts`, ECMA-376 Part 1 §17.3.2.26). */
const eastAsianRun = (face: string, text = '中文') =>
  `<w:r><w:rPr><w:rFonts w:eastAsia="${face}"/></w:rPr><w:t>${text}</w:t></w:r>`;
/** A run that `w:lang` (`CT_Language`, §17.3.2.20) marks East Asian, with `face` in `w:rFonts`. */
const languageRun = (face: string) =>
  `<w:r><w:rPr><w:rFonts w:eastAsia="${face}" w:hint="eastAsia"/><w:lang w:eastAsia="ja-JP"/></w:rPr><w:t>§ é</w:t></w:r>`;
/** A simple SYMBOL field (§17.16.5.61, `w:fldSimple`, `CT_SimpleField`, §17.16.19) in `face`. */
const simpleField = (face: string) =>
  `<w:fldSimple w:instr='SYMBOL 74 \\f "${face}"'><w:r><w:t>J</w:t></w:r></w:fldSimple>`;
const p = (content: string) => `<w:p>${content}</w:p>`;
const plain = (index: number) => p(`<w:r><w:t>Plain paragraph ${index}.</w:t></w:r>`);

const BODY = [
  plain(0),
  p(eastAsianRun('EA Face')),
  p(simpleField('Field Face')),
  plain(1),
  // A complex SYMBOL field (w:fldChar, CT_FldChar, §17.16.18; w:instrText, CT_Text, §17.16.23) that
  // begins in one paragraph and ends in the next.
  p(
    '<w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText xml:space="preserve">SYMBOL 70 \\f "Split Face"</w:instrText></w:r>'
  ),
  p('<w:r><w:fldChar w:fldCharType="end"/></w:r><w:r><w:t>after</w:t></w:r>'),
  // Nested block content controls (w:sdt, CT_SdtBlock, §17.5.2.29) stand for their blocks.
  `<w:sdt><w:sdtContent><w:sdt><w:sdtContent>${p(eastAsianRun('ea face'))}${p(simpleField('FIELD FACE'))}</w:sdtContent></w:sdt></w:sdtContent></w:sdt>`,
  p(languageRun('Lang Face')),
  `<w:tbl><w:tblPr/><w:tblGrid><w:gridCol/></w:tblGrid><w:tr><w:tc>${p(eastAsianRun('Cell Face'))}</w:tc></w:tr><w:tr><w:tc>${p(simpleField('Cell Field'))}</w:tc></w:tr></w:tbl>`,
  plain(2),
  p(eastAsianRun('Header Face')),
  p(simpleField('header field')),
  p(eastAsianRun('EA Face') + simpleField('Late Field')),
  plain(3),
].join('');
const HEADER = p(eastAsianRun('Header Face') + simpleField('Header Field'));

function open(): TreeDocxSessionView {
  const opened = openTreeSessionView(documentBytes(BODY, HEADER));
  if (!opened.ok) throw new Error(opened.reason);
  return opened.session;
}

/** A one-shot scan of every story, with the main body cut to its first `limit` blocks. */
function expected(session: TreeDocxSessionView, limit: number): readonly string[] {
  const main = session.part().root;
  const blocks = bodyBlocksOf(session).slice(0, limit);
  const roots = session.storyParts().map(({ root }) =>
    root === main
      ? ({
          ...root,
          children: root.children.map((child) =>
            child.kind === 'body' ? { ...child, children: blocks } : child
          ),
        } as OoxmlElement)
      : root
  );
  return [
    ...eastAsianLanguageFontFamilies(roots, session.stylesRoot(), session.documentThemeFonts()),
    ...symbolFieldFontFamilies(roots),
  ];
}

describe('glyph faces of a growing body prefix', () => {
  test('each step matches a one-shot scan of its prefix, in order and spelling', () => {
    const session = open();
    const count = bodyBlocksOf(session).length;
    expect(count).toBeGreaterThan(12);
    for (const limit of [1, 2, 3, 5, 5, 8, 4, 9, 11, 12, count - 1, 2, count - 1]) {
      expect(resolverGlyphFontFamilies(session, limit)).toEqual(expected(session, limit));
    }
    // The header keeps its own spelling until a body block with another spelling joins.
    expect(resolverGlyphFontFamilies(session, 1)).toContain('Header Field');
    expect(resolverGlyphFontFamilies(session, count - 1)).toContain('header field');
    expect(resolverGlyphFontFamilies(session, count - 1)).not.toContain('Header Field');
    // A field split across paragraphs reads the same in a prefix and in the whole document.
    expect(resolverGlyphFontFamilies(session, count - 1).includes('Split Face')).toBe(
      resolverGlyphFontFamilies(session).includes('Split Face')
    );
  });

  test('a main part with an element before the body keeps the same story order', () => {
    // w:background (CT_Background, ECMA-376 Part 1 §17.2.1) comes before w:body.
    const files = unzipSync(documentBytes(BODY, HEADER));
    const key = 'word/document.xml';
    files[key] = strToU8(
      strFromU8(files[key]!).replace('<w:body>', '<w:background w:color="DAEFF2"/><w:body>')
    );
    const opened = openTreeSessionView(zipSync(files));
    if (!opened.ok) throw new Error(opened.reason);
    const { session } = opened;
    for (const limit of [2, 6, 9, 12, 4]) {
      expect(resolverGlyphFontFamilies(session, limit)).toEqual(expected(session, limit));
    }
  });

  test('a growing step scans only the blocks it adds', () => {
    const session = open();
    const original = eastAsian.createEastAsianLanguageFontScanner;
    const rootsRead: number[] = [];
    const scanner = spyOn(eastAsian, 'createEastAsianLanguageFontScanner').mockImplementation(
      () => {
        const scan = original();
        const counted: typeof scan = Object.assign(
          (...args: Parameters<typeof scan>) => {
            rootsRead.push(args[0].length);
            return scan(...args);
          },
          { warmTableRows: scan.warmTableRows }
        );
        return counted;
      }
    );
    const scans = spyOn(synthesized, 'symbolFieldFontFamilies');
    try {
      resolverGlyphFontFamilies(session, 3);
      rootsRead.length = 0;
      scans.mockClear();
      resolverGlyphFontFamilies(session, 7);
      resolverGlyphFontFamilies(session, 9);
      // Each step reads its new blocks once: a rescan of the whole prefix made the opening
      // quadratic in the number of body blocks.
      expect(rootsRead).toEqual([4, 2]);
      expect(scans.mock.calls.map(([roots]) => roots.length)).toEqual([4, 2]);
    } finally {
      scanner.mockRestore();
      scans.mockRestore();
    }
  });

  test('an edit starts a new read, and later steps grow from it', () => {
    const session = open();
    for (const limit of [2, 6]) resolverGlyphFontFamilies(session, limit);
    const target = bodyBlocksOf(session)[1]!;
    const result = session.applyTreeOps([
      { op: 'insertText', paragraphId: target.id, offset: 0, text: '漢字' },
    ]);
    expect(result.committed).toBe(true);
    const count = bodyBlocksOf(session).length;
    for (const limit of [6, 9, count - 1]) {
      expect(resolverGlyphFontFamilies(session, limit)).toEqual(expected(session, limit));
    }
  });
});
