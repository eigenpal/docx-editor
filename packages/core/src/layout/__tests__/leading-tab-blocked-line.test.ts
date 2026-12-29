// A paragraph of ordinary tabs (`w:tab`, Tab Character, `CT_Empty`, ECMA-376 Part 1, 17.3.3.32)
// and plain spaces, without a first-line indent, where floating tables (`w:tblpPr`, `CT_TblPPr`,
// 17.4.57) block the whole line. The line moves to the first height with a passage, as the line
// of a blank paragraph does. The standard does not state this. The positions are captured output
// for compatibility modes 14 and 15.

import { describe, expect, test } from 'bun:test';
import { readOoxmlPart, type OoxmlPart } from '../../store/index.ts';
import { createParagraphLayoutCache } from '../layout-cache.ts';
import { clearLineForTabWord } from '../leading-tab-word.ts';
import type { PendingLine } from '../paragraph-flow.ts';
import type { Piece } from '../paragraph-piece-metrics.ts';
import type { TabContext } from '../paragraph-tab-flow.ts';
import {
  createFixedMeasurer,
  createLayoutSession,
  layoutSemanticDocument,
} from '../semantic-layout.ts';
import { elevenPointDefaults } from './fixtures/eleven-point-defaults.ts';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const MARGIN = 36;
const TAB = '<w:r><w:tab/></w:r>';
const SPACE_TEXT = '<w:t xml:space="preserve">   </w:t>';
const SPACES = `<w:r>${SPACE_TEXT}</w:r>`;
const text = (value: string) => `<w:r><w:t xml:space="preserve">${value}</w:t></w:r>`;

/** Left stops every 36pt. */
const STOPS = `<w:tabs>${Array.from(
  { length: 14 },
  (_, index) => `<w:tab w:val="left" w:pos="${(index + 1) * 720}"/>`
).join('')}</w:tabs>`;

const paragraph = (content = '', { height = 11.5, pPr = '', tabs = STOPS } = {}) =>
  `<w:p><w:pPr>${tabs}<w:spacing w:before="0" w:after="0" w:line="${height * 20}" ` +
  `w:lineRule="exact"/>${pPr}</w:pPr>${content}</w:p>`;

const table = (width: number, height: number, position = '') =>
  `<w:tbl><w:tblPr>${position}<w:tblW w:w="${width * 20}" w:type="dxa"/>` +
  '<w:tblLayout w:type="fixed"/><w:tblCellMar><w:left w:w="0" w:type="dxa"/>' +
  '<w:right w:w="0" w:type="dxa"/></w:tblCellMar></w:tblPr>' +
  `<w:tblGrid><w:gridCol w:w="${width * 20}"/></w:tblGrid>` +
  `<w:tr><w:trPr><w:trHeight w:val="${height * 20}" w:hRule="exact"/></w:trPr>` +
  `<w:tc><w:tcPr><w:tcW w:w="${width * 20}" w:type="dxa"/></w:tcPr><w:p/></w:tc></w:tr></w:tbl>`;

const floating = (width: number, top: number, bottom: number, side: 'left' | 'right') =>
  table(
    width,
    bottom - top,
    '<w:tblpPr w:leftFromText="180" w:rightFromText="180" w:vertAnchor="page" ' +
      `w:horzAnchor="margin" ${side === 'left' ? 'w:tblpX="0"' : 'w:tblpXSpec="right"'} ` +
      `w:tblpY="${top * 20}"/>`
  );

interface Shape {
  readonly tested: string;
  /** The top of the two upper tables. */
  readonly top?: number;
  readonly leftWidth?: number;
  readonly lowerTable?: boolean;
}

function part({ tested, top = 92, leftWidth = 329.4, lowerTable = true }: Shape): OoxmlPart {
  const read = readOoxmlPart(
    `<w:document xmlns:w="${W}"><w:body>${table(540, 52)}` +
      floating(leftWidth, top, 272, 'left') +
      floating(200.4, top, 150, 'right') +
      (lowerTable ? floating(200.4, 169, 253, 'right') : '') +
      tested +
      paragraph().repeat(3) +
      paragraph('', { height: 14 }) +
      paragraph(text('S0'), { height: 14 }) +
      '</w:body></w:document>',
    { name: '/word/document.xml', contentType: 'app/xml' }
  );
  if (!read.ok) throw new Error(read.reason);
  return read.part;
}

const options = (compatibilityMode = 15) => ({
  measurer: createFixedMeasurer(6, 12),
  styleCascade: elevenPointDefaults(),
  geometry: {
    width: 612,
    height: 792,
    margin: { top: MARGIN, right: MARGIN, bottom: MARGIN, left: MARGIN },
  },
  compatibilityMode,
});

/** The page tops of the tested paragraph's lines, and of the line that holds `S0`. */
function tops(shape: Shape, mode?: number) {
  const layout = layoutSemanticDocument(part(shape), 0, options(mode));
  const paragraphs = layout.pages[0]!.fragments.filter((fragment) => fragment.kind === 'paragraph');
  const pageTops = (index: number) =>
    paragraphs.at(index)!.lines.map((line) => Math.round((line.box.y + MARGIN) * 10) / 10);
  return { tested: pageTops(0), last: pageTops(-1)[0]! };
}

/** Below the upper tables. The five lines after it start below the lower table. */
const MOVED = { tested: [150], last: 301.5 };
/** At its place in the text, over the tables. The lines after it end one line higher. */
const KEPT = { tested: [88], last: 290 };

const PTAB = '<w:r><w:ptab w:relativeTo="margin" w:alignment="right" w:leader="none"/></w:r>';
const contents = [
  ['one tab', TAB],
  ['two tabs', TAB + TAB],
  ['a tab before spaces', TAB + SPACES],
  ['spaces between tabs', TAB + SPACES + TAB],
  ['tabs and spaces in one run', `<w:r><w:tab/>${SPACE_TEXT}<w:tab/></w:r>`],
  ['hidden text', TAB + SPACES + TAB + '<w:r><w:rPr><w:vanish/></w:rPr><w:t>x</w:t></w:r>'],
] as const;

for (const mode of [14, 15])
  describe(`floating tables that block the whole line in mode ${mode}`, () => {
    test('move a blank paragraph', () => {
      expect(tops({ tested: paragraph() }, mode)).toEqual(MOVED);
    });
    for (const [name, content] of contents)
      test(`move a paragraph with ${name} to the same place`, () => {
        expect(tops({ tested: paragraph(content) }, mode)).toEqual(MOVED);
      });
    test('block a line that only its lower edge crosses', () => {
      expect(tops({ tested: paragraph(TAB), top: 96 }, mode)).toEqual(MOVED);
    });
    test('leave a line that fits above them', () => {
      expect(tops({ tested: paragraph(TAB + SPACES + TAB), top: 104 }, mode)).toEqual(KEPT);
    });
    test('move the line without a table below it', () => {
      expect(tops({ tested: paragraph(TAB), lowerTable: false }, mode)).toEqual({
        tested: [150],
        last: 210,
      });
    });
    test('keep the line beside a passage between them', () => {
      for (const content of [TAB, TAB + SPACES + TAB])
        expect(tops({ tested: paragraph(content), leftWidth: 279 }, mode)).toEqual({
          tested: [88],
          last: 148,
        });
    });
  });

describe('other lines keep their place', () => {
  const cases = [
    ['a positional tab', paragraph(TAB + PTAB)],
    [
      'a space from a field',
      paragraph(`${TAB}<w:fldSimple w:instr="REF a">${text(' ')}</w:fldSimple>`),
    ],
    ['a hanging indent', paragraph(TAB, { pPr: '<w:ind w:left="720" w:hanging="720"/>' })],
  ] as const;
  for (const [name, tested] of cases)
    test(name, () => {
      expect(tops({ tested })).toEqual(KEPT);
    });

  test('a tab before a line break', () => {
    expect(tops({ tested: paragraph(`${TAB}<w:r><w:br/></w:r>`) }).tested).toEqual([88, 99.5]);
  });

  test('a tab before spaces and a word that moves alone', () => {
    expect(tops({ tested: paragraph(TAB + SPACES + text('Text')) }).tested).toEqual([88, 150]);
  });

  test('a later line of tabs', () => {
    // Two tabs take the center and right stops, so the third opens a second line.
    const tabs =
      '<w:tabs><w:tab w:val="center" w:pos="5400"/><w:tab w:val="right" w:pos="10800"/></w:tabs>';
    const tested = paragraph(TAB.repeat(3), { tabs });
    expect(tops({ tested, top: 104 }).tested).toEqual([88, 99.5]);
  });
});

test('a paragraph edit gives the same warm and cold layout', () => {
  const sources = [TAB, TAB + SPACES, TAB + SPACES + text('Text'), TAB + SPACES + TAB, ''].map(
    (content) => part({ tested: paragraph(content) })
  );
  const session = createLayoutSession();
  const cache = createParagraphLayoutCache<readonly PendingLine[]>();
  for (const [revision, source] of sources.entries()) {
    const warm = layoutSemanticDocument(source, revision, { ...options(), session, cache });
    expect(warm.pages).toEqual(layoutSemanticDocument(source, revision, options()).pages);
  }
});

describe('the check for a paragraph without visible content', () => {
  /** Pieces of the given texts, with the number of pieces read. */
  function check(texts: readonly string[], lead = 0, first = true) {
    let reads = 0;
    let tablesOnly: boolean | undefined;
    const pieces = texts.map((value) => ({
      get text() {
        reads += 1;
        return value;
      },
    })) as unknown as Piece[];
    const box = { height: 12, baseline: 9 };
    clearLineForTabWord(
      {} as TabContext,
      { width: 0, choppable: true, parts: [] },
      { origin: lead, lead, room: 100 },
      true,
      {
        pieces: first ? pieces : null,
        tabBox: box,
        measurer: createFixedMeasurer(6, 12),
        probe: { setMetrics: () => {}, height: () => box.height },
        skip: (_height, holds, tables) => {
          tablesOnly = tables;
          return !holds([]);
        },
      }
    );
    return { tablesOnly, reads };
  }

  test('tests only floating tables', () => {
    expect(check(['\t', '   ', '\t']).tablesOnly).toBe(true);
    expect(check(['\t', '\t'], 36).tablesOnly).toBe(true);
  });

  test('stops at the first visible piece', () => {
    const { tablesOnly, reads } = check(['\t', '  Text', ...Array<string>(1000).fill(' ')]);
    expect(tablesOnly).toBeUndefined();
    expect(reads).toBeLessThan(6);
  });

  test('excludes objects, no-break spaces, later lines, and spaces after an indent', () => {
    for (const other of ['\uFFFC', '\u00a0', '\u2002', '\n', ''])
      expect(check(['\t', other]).tablesOnly).toBeUndefined();
    expect(check(['\t'], 0, false)).toEqual({ tablesOnly: undefined, reads: 0 });
    expect(check(['\t', ' '], 36).tablesOnly).toBeUndefined();
  });
});
