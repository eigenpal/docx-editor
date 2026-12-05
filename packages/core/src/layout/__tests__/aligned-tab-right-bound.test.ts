// Text aligned at a center, right, or decimal stop (`w:tab` in `w:tabs`, Custom Tab Stop,
// `CT_TabStop`, ECMA-376 Part 1, 17.3.1.37; `ST_TabJc`, 17.18.84) that does not fit around the
// stop inside the line.
//
// The standard states only the alignment at the stop. The aligned text has a bound: the right
// indent (`w:ind`, `CT_Ind`, 17.3.1.12) for a stop before it, the margin for a stop from the
// indent up to the margin. Text that would pass the bound moves back until it ends there. When
// the text does not fit between the pen and the bound, the line keeps the words that fit, and
// the stop aligns those words.

import { describe, expect, test } from 'bun:test';
import { readOoxmlPart } from '@docx-editor.dev/core/store';
import { layoutHeaderFooterStory } from '../hf-layout.ts';
import { caretAt, selectionRects } from '../semantic-interaction.ts';
import { createFixedMeasurer, layoutSemanticDocument } from '../semantic-layout.ts';
import { hitTestSemantic } from '../semantic-point-queries.ts';
import { linesOf, type LineRecord } from '../semantic-records.ts';
import { measureTabSegmentOnLine, type Piece } from '../paragraph-piece-metrics.ts';
import {
  tabDestinationForFlow,
  tabPenPastIndent,
  tabWordBreaksFor,
} from '../paragraph-tab-flow.ts';
import type { ResolvedTabStops, TabStop } from '../paragraph-tabs.ts';
import { EMPTY_TAB_STOPS } from '../paragraph-tabs.ts';
import { DEFAULT_RUN_STYLE } from '../run-style.ts';
import { elevenPointDefaults } from './fixtures/eleven-point-defaults.ts';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const M = 'http://schemas.openxmlformats.org/officeDocument/2006/math';
const measurer = createFixedMeasurer(6, 12);
const run = (text: string, rPr = '') =>
  `<w:r><w:rPr>${rPr}</w:rPr><w:t xml:space="preserve">${text}</w:t></w:r>`;
const tab = '<w:r><w:tab/></w:r>';
const stops = (...list: (readonly [string, number])[]) =>
  `<w:tabs>${list.map(([val, pt]) => `<w:tab w:val="${val}" w:pos="${pt * 20}"/>`).join('')}</w:tabs>`;
/** `count` words of five letters: 30pt each, 6pt spaces, so `36 * count - 6` points wide. */
const words = (count: number) => Array.from({ length: count }, () => 'wwwww').join(' ');
const paragraph = (content: string, pPr = '') => `<w:p><w:pPr>${pPr}</w:pPr>${content}</w:p>`;

/** A body 400pt wide, 6pt per character; default stops every 36pt. */
function layoutBody(body: string, compatibilityMode = 15) {
  const xml = `<w:document xmlns:w="${W}" xmlns:m="${M}"><w:body>${body}</w:body></w:document>`;
  const read = readOoxmlPart(xml, {
    name: '/word/document.xml',
    contentType: 'app/xml',
  });
  if (!read.ok) throw new Error(read.reason);
  return layoutSemanticDocument(read.part, 1, {
    measurer,
    styleCascade: elevenPointDefaults(),
    compatibilityMode,
    geometry: { width: 400, height: 400, margin: { top: 0, bottom: 0, left: 0, right: 0 } },
  });
}
const layout = (content: string, pPr = '', compatibilityMode = 15) =>
  linesOf(layoutBody(paragraph(content, pPr), compatibilityMode)) as LineRecord[];

/** The left and right edge of the visible text after the last tab of a line, and the tab width. */
function aligned(line: LineRecord) {
  const tabIndex = line.spans.findLastIndex((span) => span.text === '\t');
  const text = line.spans.slice(tabIndex + 1).filter((span) => span.text.trim() !== '');
  const last = text.at(-1)!;
  return {
    tab: line.spans[tabIndex]!.box.width,
    left: text[0]!.box.x,
    right: last.box.x + measurer.measure(last.text.trimEnd(), last.style),
  };
}
const texts = (lines: readonly LineRecord[]) =>
  lines.map((line) => line.spans.map((span) => span.text).join(''));
const tabWidth = (line: LineRecord) => line.spans.find((span) => span.text === '\t')!.box.width;
const rtl = (text: string) => run(text, '<w:rtl/><w:szCs w:val="22"/>');
/** `count` right-to-left words of five letters, 30pt each with 6pt spaces. */
const rtlWords = (count: number) => Array.from({ length: count }, () => 'אבגדה').join(' ');
const rtlTab = '<w:r><w:rPr><w:rtl/></w:rPr><w:tab/></w:r>';

/** One table of one cell, 300pt wide, without cell margins. */
const table = (content: string) =>
  '<w:tbl><w:tblPr><w:tblW w:w="6000" w:type="dxa"/><w:tblLayout w:type="fixed"/>' +
  '<w:tblCellMar><w:left w:w="0" w:type="dxa"/><w:right w:w="0" w:type="dxa"/></w:tblCellMar>' +
  '</w:tblPr><w:tblGrid><w:gridCol w:w="6000"/></w:tblGrid><w:tr><w:tc>' +
  `<w:tcPr><w:tcW w:w="6000" w:type="dxa"/></w:tcPr>${content}</w:tc></w:tr></w:tbl><w:p/>`;

describe('text centered on a stop near the right edge', () => {
  test('text that fits around the stop is centered on it', () => {
    const lines = layout(tab + run(words(4)), stops(['center', 300]));
    expect(lines).toHaveLength(1);
    expect(aligned(lines[0]!)).toMatchObject({ left: 231, right: 369 });
  });

  test('text that would pass the right edge ends at the edge and does not wrap', () => {
    // 246pt centered on 300pt would end at 423pt. It moves back and ends at the 400pt edge.
    const lines = layout(tab + run(words(7)), stops(['center', 300]));
    expect(lines).toHaveLength(1);
    expect(aligned(lines[0]!)).toMatchObject({ left: 154, right: 400 });
  });

  test('text before the tab does not change the rule while the text fits after it', () => {
    const lines = layout(run('ab') + tab + run(words(7)), stops(['center', 300]));
    expect(lines).toHaveLength(1);
    expect(aligned(lines[0]!)).toMatchObject({ left: 154, right: 400 });
    // 390pt of text fills the room after the 12pt of text: the tab has no width.
    const full = layout(run('a') + tab + run(words(11)), stops(['center', 300]));
    expect(full).toHaveLength(1);
    expect(aligned(full[0]!)).toMatchObject({ tab: 4, left: 10, right: 400 });
  });

  test('text wider than the room wraps, and the words that stay end at the edge', () => {
    // Twelve words are 426pt. Eleven (390pt) stay: centered on 300pt they would end at 495pt.
    const lines = layout(tab + run(words(12)), stops(['center', 300]));
    expect(texts(lines)).toEqual([`\t${words(11)} `, 'wwwww']);
    expect(aligned(lines[0]!)).toMatchObject({ left: 10, right: 400 });
  });

  test('the words that stay are centered on the stop when they fit around it', () => {
    const lines = layout(tab + run(words(12)), stops(['center', 200]));
    expect(texts(lines)).toEqual([`\t${words(11)} `, 'wwwww']);
    expect(aligned(lines[0]!)).toMatchObject({ left: 5, right: 395 });
  });

  test('a tab after the text at the edge opens the next line and reaches its first stop', () => {
    const lines = layout(
      tab + run(words(7)) + tab + run('end'),
      stops(['center', 300], ['right', 400])
    );
    expect(texts(lines)).toEqual([`\t${words(7)}`, '\tend']);
    expect(aligned(lines[0]!)).toMatchObject({ left: 154, right: 400 });
    expect(aligned(lines[1]!)).toMatchObject({ left: 291, right: 309 });
  });

  test('split runs and a larger run in the text follow the same rule', () => {
    const lines = layout(
      tab + run('wwwww wwwww ') + run('wwwww wwwww ', '<w:i/>') + run(words(3), '<w:b/>'),
      stops(['center', 300])
    );
    expect(lines).toHaveLength(1);
    expect(aligned(lines[0]!)).toMatchObject({ left: 154, right: 400 });
  });
});

describe('text at a right or decimal stop', () => {
  test('a right stop at the edge aligns the words that stay on the line', () => {
    // 12pt of text leaves 388pt. Ten words (354pt) stay and end at the stop.
    const lines = layout(run('ab') + tab + run(words(11)), stops(['right', 400]));
    expect(texts(lines)).toEqual([`ab\t${words(10)} `, 'wwwww']);
    expect(aligned(lines[0]!)).toMatchObject({ left: 46, right: 400 });
  });

  test('text wider than the room before a right stop starts at the pen', () => {
    // 246pt does not fit in the 188pt before the stop: the tab has no width, and nothing wraps.
    const lines = layout(run('ab') + tab + run(words(7)), stops(['right', 200]));
    expect(lines).toHaveLength(1);
    expect(aligned(lines[0]!)).toMatchObject({ tab: 0, left: 12, right: 258 });
  });

  test('text after the decimal character that would pass the edge ends at the edge', () => {
    // The point sits on 300pt for a short text. A long text after the point moves back.
    const short = layout(tab + run('12.5 ww'), stops(['decimal', 300]));
    expect(aligned(short[0]!)).toMatchObject({ left: 288 });
    const long = layout(tab + run(`12.5 ${words(4)}`), stops(['decimal', 300]));
    expect(long).toHaveLength(1);
    expect(aligned(long[0]!)).toMatchObject({ left: 232, right: 400 });
  });

  test('words that fill the line move the decimal character off its stop', () => {
    // The number and ten words (378pt) stay after 12pt of text: they end at the edge, so the
    // number starts at 22pt and not at the 54pt that puts its point on the 60pt stop.
    const lines = layout(run('ab') + tab + run(`1.5 ${words(11)}`), stops(['decimal', 60]));
    expect(texts(lines)).toEqual([`ab\t1.5 ${words(10)} `, 'wwwww']);
    expect(aligned(lines[0]!)).toMatchObject({ left: 22, right: 400 });
  });

  test('a decimal character that wraps away leaves the end of the line on the stop', () => {
    // The 360pt word does not fit after two words, so it and the number open the next line. The
    // two words and the space that hangs after them (72pt) end at the 380pt stop: the words
    // start at 308pt. The same holds for a number without a decimal character that wraps away,
    // and for a text with neither.
    const long = 'w'.repeat(60);
    for (const text of [
      `${words(2)} ${long} 1.5`,
      `${words(2)} ${long} 12`,
      `${words(2)} ${long}`,
    ]) {
      const lines = layout(run('ab') + tab + run(text), stops(['decimal', 380]));
      expect(texts(lines)[0]).toBe(`ab\t${words(2)} `);
      expect(aligned(lines[0]!)).toMatchObject({ tab: 296, left: 308, right: 374 });
    }
  });

  test('the spaces after the words that stay need no room before the edge', () => {
    // After "a", 394pt remain. Eleven words (390pt) fit; the space after them does not, and it
    // hangs at the line end. Centered on 300pt they would end at 501pt, so they end at 400pt.
    const lines = layout(run('a') + tab + run(words(12)), stops(['center', 300]));
    expect(texts(lines)).toEqual([`a\t${words(11)} `, 'wwwww']);
    expect(aligned(lines[0]!)).toMatchObject({ tab: 4, left: 10, right: 400 });
  });

  test('a tab before spaces and a word that does not fit keeps no width', () => {
    // No visible text stays after the tab, so the stop has nothing to align on this line.
    const lines = layout(run('ab') + tab + run(`    ${'w'.repeat(70)}`), stops(['right', 400]));
    expect(lines[0]!.spans.find((span) => span.text === '\t')!.box.width).toBe(0);
  });
});

describe('the bound of the aligned text', () => {
  // The right indent is 50pt: the indent edge is 350pt and the margin is 400pt. Four words
  // are 138pt.
  const indent = '<w:ind w:right="1000"/>';
  const at = (stop: number, mode = 15, alignment = 'center') =>
    layout(tab + run(words(4)), stops([alignment, stop]) + indent, mode);

  test('a stop before the right indent bounds its text at the indent', () => {
    for (const mode of [15, 14]) {
      const lines = at(300, mode);
      expect(lines).toHaveLength(1);
      expect(aligned(lines[0]!)).toMatchObject({ left: 212, right: 350 });
    }
  });

  test('a stop from the right indent up to the margin bounds its text at the margin', () => {
    expect(aligned(at(350)[0]!)).toMatchObject({ left: 262, right: 400 });
    expect(aligned(at(360)[0]!)).toMatchObject({ left: 262, right: 400 });
    expect(aligned(at(400)[0]!)).toMatchObject({ left: 262, right: 400 });
    expect(aligned(at(380, 15, 'right')[0]!)).toMatchObject({ left: 242, right: 380 });
  });

  test('a stop past the margin bounds its text at the right indent', () => {
    expect(aligned(at(450)[0]!)).toMatchObject({ left: 212, right: 350 });
    expect(aligned(at(450, 15, 'right')[0]!)).toMatchObject({ left: 212, right: 350 });
  });

  test('a legacy mode keeps a stop at or past the right indent, and its text has no bound', () => {
    for (const mode of [14, 12]) {
      expect(aligned(at(360, mode)[0]!)).toMatchObject({ left: 291, right: 429 });
      expect(aligned(at(450, mode)[0]!)).toMatchObject({ left: 381, right: 519 });
      expect(aligned(at(450, mode, 'right')[0]!)).toMatchObject({ left: 312, right: 450 });
    }
    // Text wider than the room before a right stop at the edge runs past it on one line.
    const lines = layout(run('ab') + tab + run(words(12)), stops(['right', 400]), 14);
    expect(lines).toHaveLength(1);
    expect(aligned(lines[0]!)).toMatchObject({ tab: 0, left: 12, right: 438 });
  });

  test('a legacy mode keeps later tabs on the line and on the default stops past the edge', () => {
    // The word ends at the 380pt stop, past the 350pt indent edge. The next tab reaches the
    // 396pt default stop, and a third one the 432pt stop past the margin: nothing wraps.
    const stop = stops(['right', 380]) + indent;
    const lines = layout(run('ab') + tab + run('word') + tab + run('more') + tab, stop, 14);
    expect(texts(lines)).toEqual(['ab\tword\tmore\t']);
    const [word, more] = ['word', 'more'].map((text) =>
      lines[0]!.spans.find((span) => span.text === text)!
    );
    expect(word!.box.x + word!.box.width).toBe(380);
    expect(more!.box.x).toBe(396);
    expect(lines[0]!.spans.at(-1)!.box.x + lines[0]!.spans.at(-1)!.box.width).toBe(432);
    // In mode 15 the tab after the word opens the next line.
    expect(layout(run('ab') + tab + run('word') + tab + run('more'), stop).length).toBe(2);
  });

  test('a legacy mode keeps the text after a later tab on one line past the margin', () => {
    // The tab after the word reaches the 396pt default stop. Twenty words (714pt) follow it on
    // the same line and end at 1110pt: the line has no bound, so nothing wraps.
    const lines = layout(
      run('ab') + tab + run('word') + tab + run(words(20)),
      stops(['right', 380]) + indent,
      14
    );
    expect(lines).toHaveLength(1);
    expect(aligned(lines[0]!)).toMatchObject({ left: 396, right: 1110 });
  });

  test('a tab that opens the next line from text past the right indent starts its text at the line start', () => {
    // "word" ends on the 380pt stop, past the 350pt indent edge. The next tab opens the next
    // line. There it has no width, and its text wraps at the indent edge: nine words (318pt).
    for (const alignment of ['right', 'center']) {
      const lines = layout(
        run('ab') + tab + run('word') + tab + run(words(15)),
        stops([alignment, 380]) + indent
      );
      expect(texts(lines)).toEqual(['ab\tword', `\t${words(9)} `, words(6)]);
      expect(aligned(lines[1]!)).toMatchObject({ tab: 0, left: 0, right: 318 });
    }
  });

  test('a tab that opens the next line after text at a stop on the margin reaches that stop', () => {
    // A contents line: the title ends on the 400pt right stop, past the 350pt indent edge. The
    // page number opens the next line and reaches the same stop there.
    const stop = '<w:tabs><w:tab w:val="right" w:leader="dot" w:pos="8000"/></w:tabs>' + indent;
    const lines = layout(run('ab') + tab + run('wwwww wwwww') + tab + run('12'), stop);
    expect(texts(lines)).toEqual(['ab\twwwww wwwww', '\t12']);
    expect(aligned(lines[1]!)).toMatchObject({ tab: 388, left: 388, right: 400 });
  });

  test('a tab that opens the next line after text at a left stop past the indent reaches that stop', () => {
    const lines = layout(
      run('ab') + tab + run('wwww') + tab + run('12'),
      stops(['left', 360]) + indent
    );
    expect(texts(lines)).toEqual(['ab\twwww', '\t12']);
    expect(aligned(lines[1]!)).toMatchObject({ tab: 360, left: 360, right: 372 });
  });

  test('a tab that opens the next line from text that ends at the margin reaches its stop there', () => {
    // Without a right indent, "word" ends at the 400pt margin, not past it. On the next line the
    // tab reaches the 400pt stop, and its text ends at the margin.
    const lines = layout(
      run('ab') + tab + run('word') + tab + run(words(15)),
      stops(['right', 400])
    );
    expect(texts(lines)[1]).toBe(`\t${words(11)} `);
    expect(aligned(lines[1]!)).toMatchObject({ tab: 10, left: 10, right: 400 });
  });

  test('after text past the right indent, a later stop past the margin ends its text at the margin', () => {
    // "aa" centered on the 360pt stop ends at 366pt, past the 350pt indent edge. The 450pt
    // right stop reaches the 400pt margin, and the text after it ends there.
    const stop = stops(['center', 360], ['right', 450]) + indent;
    const lines = layout(tab + run('aa') + tab + run('bbbb'), stop);
    expect(lines).toHaveLength(1);
    expect(aligned(lines[0]!)).toMatchObject({ left: 376, right: 400 });
    // When "aa" ends before the indent edge, a word that does not fit before the edge opens the
    // next line with its tab, and the tab reaches the center stop there.
    const before = stops(['center', 330], ['right', 450]) + indent;
    const wraps = layout(tab + run('aa') + tab + run('bbbbbb'), before);
    expect(texts(wraps)).toEqual(['\taa', '\tbbbbbb']);
    expect(aligned(wraps[1]!)).toMatchObject({ left: 312, right: 348 });
  });

  test('a legacy mode keeps later tabs on the line after a left stop past the margin', () => {
    // The 450pt stop is past the 400pt margin. The next tabs reach the 504pt and 540pt
    // default stops. In mode 15 the stop reaches the margin, and the word wraps.
    const content = run('ab') + tab + run('word') + tab + run('more') + tab + run('z');
    const lines = layout(content, stops(['left', 450]), 14);
    expect(texts(lines)).toEqual(['ab\tword\tmore\tz']);
    const x = (text: string) => lines[0]!.spans.find((span) => span.text === text)!.box.x;
    expect([x('word'), x('more'), x('z')]).toEqual([450, 504, 540]);
    expect(layout(content, stops(['left', 450])).length).toBeGreaterThan(1);
  });

  test('a positional center tab bounds its text at the right indent', () => {
    // The margin center is 200pt. Nine words (318pt) would end at 359pt, past the 350pt indent.
    const ptab = '<w:r><w:ptab w:relativeTo="margin" w:alignment="center" w:leader="none"/></w:r>';
    const lines = layout(run('ab') + ptab + run(words(9)), indent);
    expect(lines).toHaveLength(1);
    expect(aligned(lines[0]!)).toMatchObject({ left: 32, right: 350 });
  });

  test('a positional tab aligns the words that stay on the line in every mode', () => {
    const ptab = '<w:r><w:ptab w:relativeTo="margin" w:alignment="right" w:leader="none"/></w:r>';
    for (const mode of [15, 14]) {
      const lines = layout(run('ab') + ptab + run(words(11)), '', mode);
      expect(texts(lines)).toEqual([`ab\t${words(10)} `, 'wwwww']);
      expect(aligned(lines[0]!)).toMatchObject({ left: 46, right: 400 });
    }
  });

  test('a positional tab behind the pen takes its text to its position on the next line', () => {
    // The left positional tab at 0pt is behind the pen (`ptab`, CT_PTab, ECMA-376 Part 1
    // §17.3.3.23). It does not reach the 200pt center stop: the text after it opens the next
    // line, at 0pt, and the tab there takes no advance.
    const ptab = '<w:r><w:ptab w:relativeTo="margin" w:alignment="left" w:leader="none"/></w:r>';
    const lines = layout(run('a') + ptab + run('wwwww   '), stops(['center', 200]));
    expect(texts(lines)).toEqual(['a', '\twwwww   ']);
    expect(aligned(lines[1]!)).toMatchObject({ tab: 0, left: 0, right: 30 });
  });

  test('a positional tab keeps the further bound of an earlier tab on the line', () => {
    // An earlier tab let the text run to 1000pt. A right positional tab at the 400pt margin
    // bounds only its own text: the line keeps the further point.
    const flow = tabDestinationForFlow(
      EMPTY_TAB_STOPS,
      360,
      350,
      400,
      360,
      350,
      { positionPt: 400, alignment: 'right' },
      { segmentRight: 1000 }
    );
    expect(flow).toMatchObject({ positionPt: 400, bound: 400, segmentRight: 1000 });
  });

  test('a table cell bounds the text at its content edge', () => {
    // The cell is 300pt wide. 246pt centered on 250pt would end at 373pt.
    const lines = linesOf(
      layoutBody(table(paragraph(tab + run(words(7)), stops(['center', 250]))))
    ) as LineRecord[];
    const line = lines.find((candidate) => candidate.spans.some((span) => span.text === '\t'))!;
    expect(texts([line])).toEqual([`\t${words(7)}`]);
    expect(aligned(line)).toMatchObject({ left: 54, right: 300 });
  });

  test('a legacy mode lets text pass the cell edge after a stop at or past it', () => {
    const cellLines = (content: string, pPr: string, mode: number) =>
      (linesOf(layoutBody(table(paragraph(content, pPr)), mode)) as LineRecord[]).filter((line) =>
        line.spans.some((span) => span.text.trim() !== '' || span.text === '\t')
      );
    // Ten words (354pt) after a right stop at the 300pt cell edge stay on one line.
    const wide = cellLines(run('ab') + tab + run(words(10)), stops(['right', 300]), 14);
    expect(wide).toHaveLength(1);
    expect(aligned(wide[0]!)).toMatchObject({ tab: 0, left: 12, right: 366 });
    expect(cellLines(run('ab') + tab + run(words(10)), stops(['right', 300]), 15)).toHaveLength(2);
    // A second tab stays on the line after a stop past the edge. After a stop at the edge it
    // opens the next line, as in every mode.
    expect(cellLines(run('ab') + tab + tab, stops(['right', 320]), 14)).toHaveLength(1);
    expect(cellLines(run('ab') + tab + tab, stops(['right', 300]), 14)).toHaveLength(2);
  });

  test('a header story follows the same rule', () => {
    const read = readOoxmlPart(
      `<w:hdr xmlns:w="${W}">${paragraph(tab + run(words(7)), stops(['center', 300], ['right', 400]))}</w:hdr>`,
      { name: '/word/header1.xml', contentType: 'app/xml' }
    );
    if (!read.ok) throw new Error(read.reason);
    const story = layoutHeaderFooterStory(
      read.part,
      400,
      measurer,
      'test',
      undefined,
      elevenPointDefaults()
    );
    const lines = story.fragments.flatMap((fragment) =>
      fragment.kind === 'paragraph' ? fragment.lines : []
    ) as LineRecord[];
    expect(lines).toHaveLength(1);
    expect(aligned(lines[0]!)).toMatchObject({ left: 154, right: 400 });
  });

  test('a right-to-left paragraph applies the rule from its leading edge', () => {
    const lines = layout(rtlTab + rtl(rtlWords(7)), `<w:bidi/>${stops(['center', 300])}`);
    expect(lines).toHaveLength(1);
    const text = lines[0]!.spans.filter((span) => span.text.trim() !== '');
    // Stops count from the right edge: 246pt centered there would start 23pt left of the box.
    expect(Math.min(...text.map((span) => span.box.x))).toBeCloseTo(0, 4);
    expect(Math.max(...text.map((span) => span.box.x + span.box.width))).toBeCloseTo(246, 4);
    // Twelve words wrap: the eleven that stay (390pt) end at the trailing (left) edge.
    const wrapped = layout(rtlTab + rtl(rtlWords(12)), `<w:bidi/>${stops(['center', 300])}`);
    expect(wrapped).toHaveLength(2);
    const kept = wrapped[0]!.spans.filter((span) => span.text.trim() !== '');
    expect(Math.min(...kept.map((span) => span.box.x))).toBeCloseTo(0, 4);
  });

  test('a right-to-left paragraph bounds its text at the trailing indent, not the margin', () => {
    // The 50pt indent on the trailing (left) side puts the bound 350pt from the leading edge.
    // Nine of twelve words (318pt) stay and end at the indent: the tab is 32pt wide. With the
    // margin as the bound, eleven words would stay and the tab would be 10pt wide.
    const lines = layout(
      rtlTab + rtl(rtlWords(12)),
      `<w:bidi/>${stops(['center', 300])}<w:ind w:right="1000"/>`
    );
    expect(lines).toHaveLength(2);
    expect(tabWidth(lines[0]!)).toBe(32);
    const kept = lines[0]!.spans.filter((span) => span.text.trim() !== '');
    expect(kept).toHaveLength(9);
    expect(Math.min(...kept.map((span) => span.box.x))).toBeCloseTo(50, 4);
  });

  test('a positional tab in a right-to-left paragraph keeps the plain advance', () => {
    // Twelve words do not fit after a positional center or right tab. The tab takes the width
    // that the whole text gives it, which is none, and no bound applies.
    for (const alignment of ['center', 'right']) {
      const ptab =
        '<w:r><w:rPr><w:rtl/></w:rPr>' +
        `<w:ptab w:relativeTo="margin" w:alignment="${alignment}" w:leader="none"/></w:r>`;
      const lines = layout(rtl('אב') + ptab + rtl(rtlWords(12)), '<w:bidi/>');
      expect(lines).toHaveLength(2);
      expect(tabWidth(lines[0]!)).toBe(0);
    }
  });
});

describe('optional hyphens and right-to-left text', () => {
  test('text with an optional hyphen that is too long for the line aligns as a whole', () => {
    // An optional hyphen (`w:softHyphen`, 17.3.3.29) can end the line inside a word, so the
    // words that stay are not measured: the tab width comes from the whole text.
    const text = `<w:r><w:t>${words(6)} ww</w:t><w:softHyphen/><w:t>www ${words(6)}</w:t></w:r>`;
    const lines = layout(tab + text, stops(['center', 300]));
    expect(lines).toHaveLength(2);
    expect(lines[0]!.spans[0]!.box.width).toBe(66);
  });

  test('text with an equation that is too long for the line aligns as a whole', () => {
    // An equation (`m:oMath`) is not measured as a word that stays on the line. The tab width
    // comes from the whole text, 444pt wide (216pt + 12pt equation + 216pt), centered on the 300pt stop.
    const math = '<m:oMath><m:r><m:t>x</m:t></m:r></m:oMath>';
    const lines = layout(
      tab + run(`${words(6)} `) + math + run(` ${words(6)}`),
      stops(['center', 300])
    );
    expect(lines).toHaveLength(2);
    expect(tabWidth(lines[0]!)).toBe(78);
  });

  test('an equation or a placeholder in the text leaves the words that stay unmeasured', () => {
    const piece = (text: string, start: number, extra: Partial<Piece> = {}): Piece => ({
      text,
      start,
      end: start + text.length,
      props: [],
      style: DEFAULT_RUN_STYLE,
      ...extra,
    });
    const head = piece(`\t${words(2)} `, 0);
    const tail = piece(` ${words(2)}`, head.end + 1);
    const placeholder = { element: {} as never, display: 'inline' as const, width: 12, height: 12 };
    const onLine = (pieces: readonly Piece[]) =>
      measureTabSegmentOnLine(pieces, 0, 1, measurer, tabWordBreaksFor(null), 1000);
    expect(onLine([head, tail])).not.toBeNull();
    expect(
      onLine([head, piece('\uFFFC', head.end, { unsupported: placeholder }), tail])
    ).toBeNull();
    expect(onLine([head, piece('x', head.end, { equation: {} as never }), tail])).toBeNull();
  });

  test('a right stop in a right-to-left paragraph ends its text at the stop', () => {
    const extent = (line: LineRecord) => {
      const text = line.spans.filter((span) => span.text.trim() !== '');
      return [
        Math.min(...text.map((span) => span.box.x)),
        Math.max(...text.map((span) => span.box.x + span.box.width)),
      ];
    };
    // The stop is 300pt from the right edge, at x 100. Seven words (246pt) end there.
    const fits = layout(rtlTab + rtl(rtlWords(7)), `<w:bidi/>${stops(['right', 300])}`);
    expect(fits).toHaveLength(1);
    expect(extent(fits[0]!)[0]).toBeCloseTo(100, 4);
    // Twelve words wrap. The eleven that stay (390pt) start at the leading edge.
    const wraps = layout(rtlTab + rtl(rtlWords(12)), `<w:bidi/>${stops(['right', 380])}`);
    expect(wraps).toHaveLength(2);
    expect(extent(wraps[0]!)[0]).toBeCloseTo(10, 4);
    expect(extent(wraps[0]!)[1]).toBeCloseTo(400, 4);
  });

  test('a decimal stop in a right-to-left paragraph aligns text that wraps as a whole', () => {
    const lines = layout(
      rtlTab + rtl(`אב. ${rtlWords(12)}`),
      `<w:bidi/>${stops(['decimal', 300])}`
    );
    expect(lines.length).toBeGreaterThan(1);
    // The tab keeps the width that the whole text gives it, not the words that stay.
    expect(lines[0]!.spans.find((span) => span.text === '\t')!.box.width).toBeCloseTo(288, 4);
  });
});

describe('controls', () => {
  test('a left stop places its text at the stop and wraps at the edge', () => {
    const lines = layout(tab + run(words(7)), stops(['left', 300]));
    expect(texts(lines)).toEqual(['\twwwww wwwww ', `${words(5)}`]);
    expect(aligned(lines[0]!).left).toBe(300);
  });

  test('aligned text that fits keeps its place at each kind of stop', () => {
    expect(
      aligned(layout(run('ab') + tab + run(words(2)), stops(['right', 300]))[0]!)
    ).toMatchObject({ left: 234, right: 300 });
    expect(aligned(layout(run('ab') + tab + run('12.5'), stops(['decimal', 300]))[0]!).left).toBe(
      288
    );
    expect(
      aligned(layout(run('ab') + tab + run(words(2)), stops(['center', 200]))[0]!)
    ).toMatchObject({ left: 167, right: 233 });
  });
});

describe('caret, hit test and selection on text that ends at the edge', () => {
  const result = layoutBody(paragraph(run('ab') + tab + run(words(7)), stops(['center', 300])));
  const line = linesOf(result)[0] as LineRecord;
  const paragraphId = line.range.paragraphId;
  const caretX = (offset: number) => caretAt(result, { paragraphId, offset }, measurer)!.x;

  test('the caret follows the laid-out text on both sides of the tab', () => {
    for (const span of line.spans) {
      if (span.range.start === line.range.end) continue;
      expect(caretX(span.range.start)).toBeCloseTo(line.box.x + span.box.x, 4);
    }
    // After the tab the caret sits at the start of the aligned text; at the end, at the edge.
    expect(caretX(3)).toBeCloseTo(line.box.x + 154, 4);
    expect(caretX(line.range.end)).toBeCloseTo(line.box.x + 400, 4);
  });

  test('a point on a word maps back to that word', () => {
    for (const span of line.spans) {
      if (span.text.trim() === '') continue;
      const hit = hitTestSemantic(result, { x: line.box.x + span.box.x + 2, y: line.box.y + 5 })!;
      expect(hit.position).toEqual({ paragraphId, offset: span.range.start });
    }
  });

  test('a selection of the aligned text covers it up to the edge', () => {
    const rects = selectionRects(
      result,
      { anchor: { paragraphId, offset: 3 }, head: { paragraphId, offset: line.range.end } },
      [paragraphId],
      measurer
    );
    expect(Math.min(...rects.map((rect) => rect.x))).toBeCloseTo(line.box.x + 154, 4);
    expect(Math.max(...rects.map((rect) => rect.x + rect.width))).toBeCloseTo(line.box.x + 400, 4);
  });
});

describe('a tab reopened past the right indent', () => {
  // Content origin 0, right indent edge at 350pt, the line bound (the margin) at 400pt.
  const resolved = (...list: TabStop[]): ResolvedTabStops => ({
    stops: list,
    defaultIntervalPt: 36,
  });
  const reopened = (tabs: ResolvedTabStops, penX = 366) =>
    tabPenPastIndent(tabs, penX, 350, 0, 400);

  test('counts a center, right, or decimal stop between the indent and the margin', () => {
    for (const alignment of ['center', 'right', 'decimal'] as const)
      expect([alignment, reopened(resolved({ positionPt: 360, alignment }))]).toEqual([
        alignment,
        true,
      ]);
  });

  test('does not count a stop before the indent, on the margin, or past the pen', () => {
    expect(reopened(resolved({ positionPt: 100, alignment: 'center' }))).toBe(false);
    expect(reopened(resolved({ positionPt: 400, alignment: 'right' }))).toBe(false);
    expect(reopened(resolved({ positionPt: 380, alignment: 'right' }))).toBe(false);
  });

  test('does not count left stops, numbering stops, a pen at the indent, or a line without a bound', () => {
    expect(reopened(resolved({ positionPt: 360, alignment: 'left' }))).toBe(false);
    expect(reopened(resolved({ positionPt: 360, alignment: 'right', numberingOnly: true }))).toBe(
      false
    );
    expect(reopened(resolved({ positionPt: 360, alignment: 'right' }), 350)).toBe(false);
    expect(
      tabPenPastIndent(resolved({ positionPt: 360, alignment: 'right' }), 366, 350, 0, 0)
    ).toBe(false);
  });
});
