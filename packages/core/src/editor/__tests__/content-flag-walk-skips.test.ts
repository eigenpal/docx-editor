// LISTNUM, text box, and symbol face scans can reuse the paragraph content flags.
// Check both the reads they skip and the content they must still find.

import { describe, expect, test } from 'bun:test';
import {
  collectSymbolFontFamilies,
  collectUnmappedSymbolFaces,
} from '../../binding/document-catalog.ts';
import { openTreeSessionView } from '../../binding/tree-session.ts';
import { listNumFieldsOf } from '../../layout/field-listnum-scan.ts';
import { hostedTextboxContents } from '../../layout/textbox-story-layout.ts';
import type { OoxmlElement } from '../../store/package/ooxml-tree.ts';
import {
  PARAGRAPH_FLAG_NODE_LIMIT,
  paragraphContentFlags,
} from '../../store/package/paragraph-content-flags.ts';
import { documentBytes } from './shape-selection-fixture.ts';

const WPS_URI = 'http://schemas.microsoft.com/office/word/2010/wordprocessingShape';

/** The body blocks of a generated document. */
function blocksOf(body: string): readonly OoxmlElement[] {
  const opened = openTreeSessionView(documentBytes(body));
  if (!opened.ok) throw new Error(opened.reason);
  const main = opened.session.part().root.children.find((child) => child.kind === 'body');
  if (main?.kind !== 'body') throw new Error('Missing body');
  return main.children;
}

/**
 * A mutable copy of `paragraph` whose descendants count each read of their children. The
 * paragraph's own reads do not count: a caller may check its width before it walks.
 */
function counted(paragraph: OoxmlElement): { node: OoxmlElement; reads: () => number } {
  let reads = 0;
  const wrap = (node: OoxmlElement, top: boolean): OoxmlElement => {
    const children = node.children.map((child) =>
      child.kind === 'textValue' ? child : wrap(child, false)
    );
    return new Proxy(
      { ...node, children },
      {
        get(target, key, receiver) {
          if (key === 'children' && !top) reads += 1;
          return Reflect.get(target, key, receiver);
        },
      }
    ) as OoxmlElement;
  };
  const node = wrap(structuredClone(paragraph), true);
  // The opening's East Asian pass computes the flags of every paragraph first.
  paragraphContentFlags(node);
  reads = 0;
  return { node, reads: () => reads };
}

const symbolsOf = (paragraph: OoxmlElement) => {
  const root = { ...paragraph, localName: 'body', children: [paragraph] } as OoxmlElement;
  return [collectSymbolFontFamilies([root]), collectUnmappedSymbolFaces([root])];
};

const tracked =
  '<w:p><w:pPr><w:rPr><w:ins w:id="1" w:author="A" w:date="2026-01-01T00:00:00Z"/></w:rPr></w:pPr>' +
  '<w:ins w:id="2" w:author="A" w:date="2026-01-01T00:00:00Z"><w:r><w:rPr>' +
  '<w:rFonts w:ascii="Face A" w:eastAsia="Face EA"/><w:lang w:eastAsia="ja-JP"/></w:rPr>' +
  '<w:t>Tracked 日本語</w:t></w:r></w:ins>' +
  '<w:del w:id="3" w:author="B" w:date="2026-01-01T00:00:00Z"><w:r><w:delText>gone</w:delText></w:r></w:del></w:p>';

describe('field, text box, and symbol reads after a paragraph scan', () => {
  test('a tracked paragraph with no field, text box, or symbol', () => {
    const [paragraph] = blocksOf(tracked);
    const { node, reads } = counted(paragraph!);
    expect(listNumFieldsOf(node)).toEqual([]);
    expect(hostedTextboxContents(node).contents).toEqual([]);
    expect(symbolsOf(node)).toEqual([[], []]);
    expect(reads()).toBe(0);
  });

  test('a partial scan cannot hide a late field, text box, or symbol', () => {
    const prefix = '<w:r/>'.repeat(PARAGRAPH_FLAG_NODE_LIMIT);
    // Each run adds three flag visits (including the text value) and two field visits.
    // Exceed the shared limit while the field reader can still reach the field.
    const text = '<w:r><w:t>A</w:t></w:r>'.repeat(Math.ceil(PARAGRAPH_FLAG_NODE_LIMIT / 3));
    const [empty, late] = blocksOf(
      '<w:p>' +
        prefix +
        '</w:p><w:p>' +
        text +
        '<w:fldSimple w:instr=" LISTNUM "><w:r><w:t>1</w:t></w:r></w:fldSimple>' +
        '<w:r><w:sym w:font="Late Sym" w:char="F04A"/></w:r>' +
        '<w:r><w:customWrap><w:txbxContent/></w:customWrap></w:r></w:p>'
    );
    const exact = counted(empty!);
    expect(listNumFieldsOf(exact.node)).toHaveLength(0);
    expect(hostedTextboxContents(exact.node)).toEqual({ contents: [], truncated: false });
    expect(symbolsOf(exact.node)).toEqual([[], []]);
    expect(exact.reads()).toBe(0);
    expect(listNumFieldsOf(late!)).toHaveLength(1);
    expect(hostedTextboxContents(late!).contents).toHaveLength(1);
    expect(symbolsOf(late!)).toEqual([['Late Sym'], ['Late Sym']]);
  });

  test('the text box scan still reports truncation on an oversized paragraph', () => {
    const [oversized] = blocksOf('<w:p>' + '<w:r/>'.repeat(20_000) + '</w:p>');
    // The reader saw every element of the first one, so its answer is complete.
    expect(hostedTextboxContents(oversized!)).toEqual({ contents: [], truncated: false });
    expect(hostedTextboxContents(structuredClone(oversized!))).toEqual({
      contents: [],
      truncated: true,
    });
  });

  test('a wide paragraph needs no symbol reads even when its runs have separate font caches', () => {
    const [paragraph] = blocksOf('<w:p>' + '<w:r><w:t>abc</w:t></w:r>'.repeat(64) + '</w:p>');
    const { node, reads } = counted(paragraph!);
    expect(symbolsOf(node)).toEqual([[], []]);
    expect(reads()).toBe(0);
  });

  // LISTNUM (ECMA-376 Part 1 §17.16.5.33) in w:fldSimple (CT_SimpleField, §17.16.19) and in a
  // complex field of w:fldChar (CT_FldChar, §17.16.18) still reads; a deleted one still does not count.
  test('a paragraph with a field is still read, with the same LISTNUM fields', () => {
    const [simple, complex] = blocksOf(
      '<w:p><w:fldSimple w:instr=" LISTNUM \\l 2 "><w:r><w:t>1)</w:t></w:r></w:fldSimple></w:p>' +
        '<w:p><w:r><w:fldChar w:fldCharType="begin"/></w:r>' +
        '<w:r><w:instrText xml:space="preserve"> LISTNUM NumberDefault </w:instrText></w:r>' +
        '<w:r><w:fldChar w:fldCharType="end"/></w:r>' +
        '<w:del w:id="9" w:author="B"><w:r><w:fldChar w:fldCharType="begin"/></w:r>' +
        '<w:r><w:delInstrText> LISTNUM </w:delInstrText></w:r><w:r><w:fldChar w:fldCharType="end"/></w:r></w:del></w:p>'
    );
    for (const [paragraph, level] of [
      // Zero-based: `\l 2` is the second level.
      [simple!, 1],
      [complex!, null],
    ] as const) {
      const { node, reads } = counted(paragraph);
      const fields = listNumFieldsOf(node);
      // A w:fldSimple directly in the paragraph is found without a read below it.
      if (paragraph === complex) expect(reads()).toBeGreaterThan(0);
      expect(fields).toHaveLength(1);
      expect(fields[0]!.spec.level).toBe(level);
    }
  });

  // w:txbxContent (CT_TxbxContent, §20.4.2.38) in a DrawingML shape, in a VML shape, and
  // empty in an unknown wrapper: the scan still finds each one.
  test('a paragraph with a text box is still read, with the same contents', () => {
    const numbered =
      '<w:p><w:pPr><w:numPr><w:ilvl w:val="0"/><w:numId w:val="1"/></w:numPr></w:pPr>' +
      '<w:r><w:t>In the box</w:t></w:r></w:p>';
    const paragraphs = blocksOf(
      `<w:p><w:r><w:drawing><wp:inline><wp:extent cx="914400" cy="457200"/><wp:docPr id="1" name="Box"/>` +
        `<a:graphic><a:graphicData uri="${WPS_URI}"><wps:wsp><wps:spPr/><wps:txbx><w:txbxContent>${numbered}` +
        '</w:txbxContent></wps:txbx><wps:bodyPr/></wps:wsp></a:graphicData></a:graphic></wp:inline></w:drawing></w:r></w:p>' +
        '<w:p><w:r><w:pict><v:shape xmlns:v="urn:schemas-microsoft-com:vml"><v:textbox>' +
        `<w:txbxContent>${numbered}</w:txbxContent></v:textbox></v:shape></w:pict></w:r></w:p>` +
        '<w:p><w:r><w:customWrap><w:txbxContent/></w:customWrap><w:t>odd</w:t></w:r></w:p>'
    );
    for (const paragraph of paragraphs) {
      const { node, reads } = counted(paragraph);
      const scan = hostedTextboxContents(node);
      expect(reads()).toBeGreaterThan(0);
      expect(scan.contents).toHaveLength(1);
      expect(scan.contents[0]).toMatchObject({ localName: 'txbxContent' });
    }
  });

  // w:sym (CT_Sym, §17.3.3.30): a hidden glyph (w:vanish, §17.3.2.41) names its face but no
  // missing glyph.
  test('a paragraph with a symbol is still read, with the same faces', () => {
    const [paragraph] = blocksOf(
      '<w:p><w:r><w:rPr><w:vanish/></w:rPr><w:sym w:font="Hidden Sym" w:char="F04C"/></w:r>' +
        '<w:r><w:sym w:font="Shown Sym" w:char="F04A"/></w:r></w:p>'
    );
    const { node, reads } = counted(paragraph!);
    expect(symbolsOf(node)).toEqual([['Hidden Sym', 'Shown Sym'], ['Shown Sym']]);
    expect(reads()).toBeGreaterThan(0);
  });

  test('a table walks only the cell paragraphs that hold a symbol', () => {
    const cell = (inner: string) => `<w:tc><w:tcPr/>${inner}</w:tc>`;
    const [table] = blocksOf(
      '<w:tbl><w:tblPr/><w:tblGrid><w:gridCol w:w="2000"/><w:gridCol w:w="2000"/></w:tblGrid><w:tr>' +
        cell(tracked) +
        cell('<w:p><w:r><w:sym w:font="Cell Sym" w:char="F04A"/></w:r></w:p>') +
        '</w:tr></w:tbl>'
    );
    expect(symbolsOf(table!)).toEqual([['Cell Sym'], ['Cell Sym']]);
  });
});
