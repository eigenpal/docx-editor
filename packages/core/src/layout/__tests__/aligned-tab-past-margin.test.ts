// Text after a tab at a center, right, or decimal stop past the margin (`w:tab` in `w:tabs`,
// Custom Tab Stop, `CT_TabStop`, ECMA-376 Part 1, 17.3.1.37; `ST_TabJc`, 17.18.84), when another
// tab (`w:tab`, Tab Character, `CT_Empty`, 17.3.3.32) ends that text.
//
// In compatibility mode 15 the text is aligned at the stop itself, and the part past its bound
// (the right indent, `w:ind`, `CT_Ind`, 17.3.1.12) wraps. When no word fits, the tab keeps a line
// to itself and its text starts the next line. The standard does not state this layout rule.
//
// Collaboration: the rule is layout only. It adds no store operation and no shared state, so the
// live-session test below (incremental layout equals the same bytes opened again) covers it.

import { GlobalRegistrator } from '@happy-dom/global-registrator';
if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();

import { afterEach, describe, expect, test } from 'bun:test';
import { strToU8, zipSync } from 'fflate';
import { readOoxmlPart } from '@docx-editor.dev/core/store';
import { createDocxEditor, type DocxEditorInstance } from '../../editor/docx-editor.ts';
import { layoutHeaderFooterStory } from '../hf-layout.ts';
import { caretAt, selectionRects } from '../semantic-interaction.ts';
import { createFixedMeasurer, layoutSemanticDocument } from '../semantic-layout.ts';
import { hitTestSemantic } from '../semantic-point-queries.ts';
import { linesOf, type LineRecord } from '../semantic-records.ts';
import { layoutContext, load, squareAnchorAtLeft } from './anchored-drawing-test-fixtures.ts';
import { elevenPointDefaults } from './fixtures/eleven-point-defaults.ts';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const M = 'http://schemas.openxmlformats.org/officeDocument/2006/math';
const measurer = createFixedMeasurer(6, 12);
/** Runs for `text`, with a `w:tab` for each tab character and a `w:br` for each line feed. */
const runs = (text: string) =>
  text
    .split(/(\t|\n)/)
    .map((part) =>
      part === '\t'
        ? '<w:r><w:tab/></w:r>'
        : part === '\n'
          ? '<w:r><w:br/></w:r>'
          : part
            ? `<w:r><w:t xml:space="preserve">${part}</w:t></w:r>`
            : ''
    )
    .join('');
const stops = (...list: (readonly [string, number, string?])[]) =>
  `<w:tabs>${list
    .map(
      ([val, pt, leader]) =>
        `<w:tab w:val="${val}" w:pos="${pt * 20}"${leader ? ` w:leader="${leader}"` : ''}/>`
    )
    .join('')}</w:tabs>`;
/** `count` words of five letters: 30pt each, 6pt spaces, so `36 * count - 6` points wide. */
const words = (count: number) => Array.from({ length: count }, () => 'wwwww').join(' ');
const paragraph = (content: string, pPr = '') => `<w:p><w:pPr>${pPr}</w:pPr>${content}</w:p>`;

/** A body 400pt wide, 6pt per character; default stops every 36pt. */
function layoutBody(body: string, compatibilityMode = 15) {
  const xml = `<w:document xmlns:w="${W}" xmlns:m="${M}"><w:body>${body}</w:body></w:document>`;
  const read = readOoxmlPart(xml, { name: '/word/document.xml', contentType: 'app/xml' });
  if (!read.ok) throw new Error(read.reason);
  return layoutSemanticDocument(read.part, 1, {
    measurer,
    styleCascade: elevenPointDefaults(),
    compatibilityMode,
    geometry: { width: 400, height: 400, margin: { top: 0, bottom: 0, left: 0, right: 0 } },
  });
}

// The right indent is 50pt: the indent edge is 350pt and the margin is 400pt. The stop at 450pt
// lies past the margin.
const indent = '<w:ind w:right="1000"/>';
const pastMargin = (alignment = 'right') => stops([alignment, 450]) + indent;
const layout = (text: string, pPr = pastMargin(), compatibilityMode = 15) =>
  linesOf(layoutBody(paragraph(runs(text), pPr), compatibilityMode)) as LineRecord[];
const texts = (lines: readonly LineRecord[]) =>
  lines.map((line) => line.spans.map((span) => span.text).join(''));
/** The left and right edge of the visible text after the last tab of a line. */
function aligned(line: LineRecord) {
  const tabIndex = line.spans.findLastIndex((span) => span.text === '\t');
  const text = line.spans.slice(tabIndex + 1).filter((span) => span.text.trim() !== '');
  const last = text.at(-1)!;
  return {
    left: text[0]!.box.x,
    right: last.box.x + measurer.measure(last.text.trimEnd(), last.style),
  };
}

describe('a tab at a stop past the margin before another tab', () => {
  test('the tab keeps a line to itself, and its text starts the next line', () => {
    for (const alignment of ['right', 'center', 'decimal']) {
      const lines = layout('ab\tword\tmore', pastMargin(alignment));
      expect(texts(lines)).toEqual(['ab', '\t', 'word\tmore']);
      // The tab reaches the stop. The text after the last tab ends at the indent edge.
      expect(lines[1]!.spans[0]!.box).toMatchObject({ x: 0, width: 450 });
      if (alignment === 'right') expect(aligned(lines[2]!)).toEqual({ left: 326, right: 350 });
    }
  });

  test('each tab before another tab keeps a line alone; the last tab stays with its text', () => {
    expect(texts(layout('\t\t'))).toEqual(['\t', '\t']);
    expect(texts(layout('ab\t\t'))).toEqual(['ab', '\t', '\t']);
    expect(texts(layout('ab\tword\t'))).toEqual(['ab', '\t', 'word\t']);
    expect(texts(layout('ab\tword\t\t'))).toEqual(['ab', '\t', 'word', '\t', '\t']);
    const last = layout('ab\t\tword');
    expect(texts(last)).toEqual(['ab', '\t', '\tword']);
    expect(aligned(last[2]!)).toEqual({ left: 326, right: 350 });
  });

  test('a tab after text near the bound opens the next line when its text keeps a line alone there', () => {
    // Nine words and "ww" end at 336pt; "word" does not fit before the 350pt indent edge.
    for (const alignment of ['right', 'center']) {
      const lines = layout(`${words(9)} ww\tword\tmore`, pastMargin(alignment));
      expect(texts(lines)).toEqual([`${words(9)} ww`, '\t', 'word\tmore']);
    }
  });

  test('the tab that opens the next line reaches the first stop there', () => {
    const lines = layout('ab\tx\ty\tz', stops(['right', 200], ['right', 450]) + indent);
    expect(texts(lines)).toEqual(['ab\tx', '\ty\tz']);
    expect(aligned(lines[1]!)).toEqual({ left: 344, right: 350 });
    expect(lines[1]!.spans.find((span) => span.text === 'y')!.box.x).toBe(194);
  });

  test('the words that fit before the bound stay on the line and end there', () => {
    // Six words (210pt) aligned at the 450pt stop start at 240pt. Three of them (102pt) lie
    // before the 350pt indent edge: they stay and end at the edge. The others wrap.
    const lines = layout(`ab\t${words(6)}\tmore`);
    expect(texts(lines)).toEqual([`ab\t${words(3)} `, `${words(3)}\tmore`]);
    expect(aligned(lines[0]!)).toEqual({ left: 248, right: 350 });
    expect(aligned(lines[1]!)).toEqual({ left: 326, right: 350 });
  });

  test('a decimal point, a positional tab, and two stops past the margin follow the rule', () => {
    // The decimal point aligns at the 450pt stop, past the indent edge: no word fits.
    const decimal = layout(`ab\tw.w ${words(5)}\tmore`, pastMargin('decimal'));
    expect(texts(decimal)).toEqual(['ab', '\t', `w.w ${words(5)}\tmore`]);
    // A positional tab after the text ends it as a tab does.
    const ptab = '<w:r><w:ptab w:relativeTo="margin" w:alignment="right" w:leader="none"/></w:r>';
    const positional = linesOf(
      layoutBody(paragraph(runs('ab\tword') + ptab + runs('more'), pastMargin()))
    ) as LineRecord[];
    expect(texts(positional)).toEqual(['ab', '\t', 'word\tmore']);
    // Each later tab reaches the next stop past the margin and keeps a line alone too.
    const two = stops(['right', 420], ['right', 450]) + indent;
    expect(texts(layout('ab\tword\tmore\tz', two))).toEqual(['ab', '\t', 'word', '\t', 'more\tz']);
  });

  test('a tab leader fills the line of the tab up to the stop', () => {
    const lines = layout('ab\tword\tmore', stops(['right', 450, 'dot']) + indent);
    expect(lines[1]!.spans[0]).toMatchObject({ text: '\t', tabLeader: 'dot' });
    expect(lines[1]!.spans[0]!.box.width).toBe(450);
    // A left stop past the margin keeps its own rule: its lone tab reaches only the margin.
    const left = layout('ab\tword\tmore', stops(['left', 450, 'dot']) + indent);
    expect(left[1]!.spans[0]!.box.width).toBe(400);
  });

  test('a center stop aligns the text at the stop before it cuts it at the bound', () => {
    // Eight words (282pt) centered on the 450pt stop start at 309pt. One word lies before the
    // 350pt indent edge.
    const lines = layout(`ab\t${words(8)}\tmore`, pastMargin('center'));
    expect(texts(lines)).toEqual(['ab\twwwww ', `${words(7)}\tmore`]);
    expect(aligned(lines[0]!)).toEqual({ left: 320, right: 350 });
  });

  test('a justified paragraph wraps at the same words', () => {
    const justified = pastMargin() + '<w:jc w:val="both"/>';
    expect(texts(layout('ab\tword\tmore', justified))).toEqual(['ab', '\t', 'word\tmore']);
    const lines = layout(`ab\t${words(6)}\tmore`, justified);
    expect(texts(lines)).toEqual([`ab\t${words(3)} `, `${words(3)}\tmore`]);
    expect(aligned(lines[0]!).right).toBe(350);
  });

  test('a table cell bounds the stop at its content edge', () => {
    // One cell of 300pt without cell margins; the stop at 340pt lies past its edge.
    const table =
      '<w:tbl><w:tblPr><w:tblW w:w="6000" w:type="dxa"/><w:tblLayout w:type="fixed"/>' +
      '<w:tblCellMar><w:left w:w="0" w:type="dxa"/><w:right w:w="0" w:type="dxa"/></w:tblCellMar>' +
      '</w:tblPr><w:tblGrid><w:gridCol w:w="6000"/></w:tblGrid><w:tr><w:tc>' +
      `<w:tcPr><w:tcW w:w="6000" w:type="dxa"/></w:tcPr>${paragraph(runs('ab\tword\tmore'), stops(['right', 340]))}` +
      '</w:tc></w:tr></w:tbl><w:p/>';
    const lines = (linesOf(layoutBody(table)) as LineRecord[]).filter((line) =>
      line.spans.some((span) => span.text !== '')
    );
    expect(texts(lines)).toEqual(['ab', '\t', 'word\tmore']);
    expect(aligned(lines[2]!)).toEqual({ left: 276, right: 300 });
  });

  test('a header story follows the same rule', () => {
    const read = readOoxmlPart(
      `<w:hdr xmlns:w="${W}">${paragraph(runs('ab\tword\tmore'), pastMargin())}</w:hdr>`,
      { name: '/word/header1.xml', contentType: 'app/xml' }
    );
    if (!read.ok) throw new Error(read.reason);
    // Only the cascade and the story inputs (compatibility mode 15) are set. The page context,
    // tab, revision, drawing, and document arguments between them keep their defaults.
    const story = layoutHeaderFooterStory(
      read.part,
      400,
      measurer,
      'test',
      undefined,
      elevenPointDefaults(),
      undefined, // pageContext
      undefined, // maxPageContextEntries
      undefined, // defaultTabStopPt
      undefined, // displayMode
      undefined, // inlineDrawingLayout
      undefined, // drawingTokenForParagraph
      undefined, // drawingLayoutToken
      undefined, // sectionPageContext
      undefined, // documentProperties
      { compatibilityMode: 15 }
    );
    const lines = story.fragments.flatMap((fragment) =>
      fragment.kind === 'paragraph' ? fragment.lines : []
    ) as LineRecord[];
    expect(texts(lines)).toEqual(['ab', '\t', 'word\tmore']);
  });
});

describe('controls: the bound rule stays', () => {
  test('for text that ends at the paragraph end or at a line break', () => {
    for (const text of ['ab\tword', 'ab\tword\nmore']) {
      const lines = layout(text);
      expect(texts(lines)[0]!.trimEnd()).toBe('ab\tword');
      expect(aligned(lines[0]!)).toEqual({ left: 326, right: 350 });
    }
    expect(texts(layout('ab\t'))).toEqual(['ab\t']);
  });

  test('for text that does not fit between the pen and the bound', () => {
    // Ten words (354pt) after a pen at 12pt pass the 350pt edge: nine stay, as before.
    const lines = layout(`ab\t${words(10)}\tmore`);
    expect(texts(lines)).toEqual([`ab\t${words(9)} `, `wwwww\tmore`]);
    expect(aligned(lines[0]!)).toEqual({ left: 32, right: 350 });
  });

  test('for a stop on the margin, and a left stop past it keeps its own rule', () => {
    expect(texts(layout('ab\tword\tmore', stops(['right', 400]) + indent))[0]).toBe('ab\tword');
    // A left stop past the margin opens the next line for each tab, whatever ends its text.
    const left = stops(['left', 450]) + indent;
    expect(texts(layout('ab\tword\tmore', left))).toEqual(['ab', '\t', 'word', '\t', 'more']);
  });

  test('for text with an equation or an optional hyphen, which the words that stay cannot measure', () => {
    const math = '<m:oMath><m:r><m:t>x</m:t></m:r></m:oMath>';
    const hyphen = '<w:r><w:softHyphen/></w:r>';
    for (const inside of [math, hyphen]) {
      const content = runs('ab\twor') + inside + runs('d\tmore');
      const lines = linesOf(layoutBody(paragraph(content, pastMargin()))) as LineRecord[];
      expect(texts(lines)[0]!.startsWith('ab\t')).toBe(true);
    }
  });

  test('for a positional tab and a right-to-left paragraph', () => {
    const ptab = '<w:r><w:ptab w:relativeTo="margin" w:alignment="right" w:leader="none"/></w:r>';
    const positional = linesOf(
      layoutBody(paragraph(runs('ab') + ptab + runs('word\tmore'), pastMargin()))
    ) as LineRecord[];
    expect(texts(positional)[0]).toBe('ab\tword');
    // Right-to-left: two lines, the first holds the text before the second tab.
    const rtlRun = (text: string) =>
      `<w:r><w:rPr><w:rtl/></w:rPr><w:t xml:space="preserve">${text}</w:t></w:r>`;
    const rtlTab = '<w:r><w:rPr><w:rtl/></w:rPr><w:tab/></w:r>';
    const rtl = linesOf(
      layoutBody(
        paragraph(
          rtlRun('אב') + rtlTab + rtlRun('גדהו') + rtlTab + rtlRun('זח'),
          `<w:bidi/>${pastMargin()}`
        )
      )
    ) as LineRecord[];
    expect(texts(rtl)).toEqual(['אב\tגדהו', '\tזח']);
  });

  test('for a line beside a wrapping object', () => {
    // A 468pt column with a 144pt picture at its left edge; the stop at 500pt is past the margin.
    const xml = squareAnchorAtLeft({ text: 'X' })
      .replace(
        '<w:p><w:r><w:drawing>',
        `<w:p><w:pPr>${stops(['right', 500])}</w:pPr><w:r><w:drawing>`
      )
      .replace('<w:r><w:t>X</w:t></w:r>', runs('ab\tword\tmore'));
    const part = load(xml);
    const lines = linesOf(
      layoutSemanticDocument(part, 1, {
        measurer,
        inlineDrawingLayout: layoutContext(part),
        compatibilityMode: 15,
      })
    ) as LineRecord[];
    expect(texts(lines)[0]).toBe('ab\tword');
  });

  test('in a legacy mode, which keeps the stop and the text on one line', () => {
    for (const mode of [14, 12]) {
      const lines = layout('ab\tword\tmore', pastMargin(), mode);
      expect(texts(lines)).toEqual(['ab\tword\tmore']);
      expect(lines[0]!.spans.find((span) => span.text === 'word')!.box.x).toBe(426);
    }
  });
});

describe('caret, hit test and selection on the line of the tab', () => {
  const result = layoutBody(paragraph(runs('ab\tword\tmore'), pastMargin()));
  const lines = linesOf(result) as LineRecord[];
  const paragraphId = lines[0]!.range.paragraphId;
  const caret = (offset: number) => caretAt(result, { paragraphId, offset }, measurer)!;

  test('the caret before the tab starts its line, and the caret after it starts the text', () => {
    expect(caret(2)).toMatchObject({ x: 0, lineId: lines[1]!.id });
    expect(caret(3)).toMatchObject({ x: 0, lineId: lines[2]!.id });
    expect(caret(8).x).toBe(326);
  });

  test('a point on the line of the tab maps to the tab', () => {
    const y = lines[1]!.box.y + 5;
    expect(hitTestSemantic(result, { x: 100, y })!.position).toEqual({ paragraphId, offset: 2 });
    expect(hitTestSemantic(result, { x: 300, y })!.position).toEqual({ paragraphId, offset: 3 });
  });

  test('a selection covers the tab up to its stop', () => {
    const rects = selectionRects(
      result,
      { anchor: { paragraphId, offset: 2 }, head: { paragraphId, offset: 3 } },
      [paragraphId],
      measurer
    );
    expect(rects.map(({ x, width }) => ({ x, width }))).toEqual([{ x: 0, width: 450 }]);
  });
});

describe('a tab at a stop past the margin in a live session', () => {
  const CT = 'http://schemas.openxmlformats.org/package/2006/content-types';
  const REL = 'http://schemas.openxmlformats.org/package/2006/relationships';
  const OD = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument';
  // Letter page, 1in margins: the 468pt measure, a 90pt right indent (edge 378pt), stop 500pt.
  const BODY =
    `<w:p><w:pPr>${stops(['right', 500])}<w:ind w:right="1800"/></w:pPr>${runs('Ab\tword\tmore')}</w:p>` +
    '<w:sectPr><w:pgSz w:w="12240" w:h="15840"/>' +
    '<w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440"/></w:sectPr>';
  const SETTINGS = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/settings';
  const docx = (body: string) =>
    zipSync({
      '[Content_Types].xml': strToU8(
        `<Types xmlns="${CT}">` +
          '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
          '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>' +
          '<Override PartName="/word/settings.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.settings+xml"/>' +
          '</Types>'
      ),
      '_rels/.rels': strToU8(
        `<Relationships xmlns="${REL}"><Relationship Id="rId1" Type="${OD}" Target="word/document.xml"/></Relationships>`
      ),
      'word/_rels/document.xml.rels': strToU8(
        `<Relationships xmlns="${REL}"><Relationship Id="rId1" Type="${SETTINGS}" Target="settings.xml"/></Relationships>`
      ),
      'word/document.xml': strToU8(
        `<w:document xmlns:w="${W}"><w:body>${body}</w:body></w:document>`
      ),
      'word/settings.xml': strToU8(
        `<w:settings xmlns:w="${W}"><w:compat><w:compatSetting w:name="compatibilityMode" ` +
          'w:uri="http://schemas.microsoft.com/office/word" w:val="15"/></w:compat></w:settings>'
      ),
    });
  const open: DocxEditorInstance[] = [];
  afterEach(() => {
    for (const editor of open.splice(0)) editor.destroy();
  });
  const mount = (bytes: Uint8Array) => {
    const editor = createDocxEditor({ container: document.createElement('div'), document: bytes });
    open.push(editor);
    if (!editor.surface) throw new Error('surface failed to mount');
    return editor;
  };
  const placed = (editor: DocxEditorInstance) =>
    linesOf(editor.surface!.layout()).map((line) =>
      line.spans.map((span) => [span.text, Math.round(span.box.x * 1000)] as const)
    );

  // Typing after the first tab turns "word" into a text wide enough that its first words stay
  // on the line of the tab.
  for (const [name, offset, typed] of [
    ['before the tab', 2, 'xy'],
    ['after the tab', 3, `${words(9)} `],
  ] as const) {
    test(`typing ${name} equals the same bytes opened again, and undo restores it`, async () => {
      const editor = mount(docx(BODY));
      const original = placed(editor);
      expect(original.map((line) => line.map(([text]) => text).join(''))).toEqual([
        'Ab',
        '\t',
        'word\tmore',
      ]);
      const surface = editor.surface!;
      const position = { paragraphId: surface.session.paragraphIds()[0]!, offset };
      surface.setSelection({ anchor: position, head: position });
      surface.type(typed);
      const incremental = placed(editor);
      expect(incremental).not.toEqual(original);
      expect(incremental).toEqual(placed(mount(new Uint8Array(await editor.save()))));
      surface.undo();
      expect(placed(editor)).toEqual(original);
    });
  }
});
