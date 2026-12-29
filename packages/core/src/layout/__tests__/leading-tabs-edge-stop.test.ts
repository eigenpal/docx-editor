// The tabs that open a body paragraph (w:tab, CT_Empty, ECMA-376 Part 1 §17.3.3.32) take the
// stops of w:tabs (CT_Tabs, §17.3.1.38) in order. With a center stop and then a right stop at
// the text edge (w:tab, CT_TabStop, §17.3.1.37), each line takes two of them. Tabs after
// visible text keep the last pair together (`trailing-tab-edge-stop.test.ts`).

import { describe, expect, test } from 'bun:test';
import { readOoxmlPart, type OoxmlElement } from '@docx-editor.dev/core/store';
import type { ParagraphFlowOptions } from '../paragraph-flow-options.ts';
import { breakParagraph } from '../paragraph-flow.ts';
import type { Piece } from '../paragraph-piece-metrics.ts';
import { tabPairsOf } from '../paragraph-tab-flow.ts';
import { paragraphTabStops } from '../paragraph-tabs.ts';
import { createFixedMeasurer, layoutSemanticDocument } from '../semantic-layout.ts';
import { linesOf } from '../semantic-records.ts';
import { buildStyleCascadeTable } from '../style-cascade.ts';
import { elevenPointDefaults } from './fixtures/eleven-point-defaults.ts';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const tabs = (count: number) => `<w:r>${'<w:tab/>'.repeat(count)}</w:r>`;
const run = (text: string) => `<w:r><w:t xml:space="preserve">${text}</w:t></w:r>`;
const stops = (center = 4000, right = 8000, extra = '') =>
  `<w:tabs><w:tab w:val="center" w:pos="${center}"/>` +
  `<w:tab w:val="right" w:pos="${right}"${extra}/></w:tabs>`;
const paragraph = (content: string, properties = stops()) =>
  `<w:p><w:pPr>${properties}</w:pPr>${content}</w:p>`;

function partOf(xml: string, name = '/word/document.xml') {
  const read = readOoxmlPart(xml, { name, contentType: 'app/xml' });
  if (!read.ok) throw new Error(read.reason);
  return read.part;
}

interface Setup {
  readonly mode?: number;
  readonly width?: number;
  readonly height?: number;
  readonly charWidth?: number;
  readonly styles?: string;
}

/** The lines that hold a span, on a page that is all text area. */
function linesFor(content: string, setup: Setup = {}) {
  const { mode = 15, width = 400, height = 600, charWidth = 6, styles } = setup;
  const part = partOf(`<w:document xmlns:w="${W}"><w:body>${content}<w:p/></w:body></w:document>`);
  const result = layoutSemanticDocument(part, 1, {
    measurer: createFixedMeasurer(charWidth, 12),
    styleCascade: styles
      ? buildStyleCascadeTable(
          partOf(`<w:styles xmlns:w="${W}">${styles}</w:styles>`, '/word/styles.xml').root
        )
      : elevenPointDefaults(),
    compatibilityMode: mode,
    geometry: { width, height, margin: { top: 0, bottom: 0, left: 0, right: 0 } },
  });
  return linesOf(result).filter((line) => line.spans.length > 0);
}
const textOf = (line: { readonly spans: readonly { readonly text: string }[] }) =>
  line.spans.map((span) => span.text).join('');
const texts = (content: string, setup?: Setup) => linesFor(content, setup).map(textOf);
/** The line index and x of the text after the tabs. */
const label = (content: string, setup?: Setup) => {
  const lines = linesFor(content, setup);
  const line = lines.length - 1;
  return { line, x: lines[line]!.spans.find((span) => span.text !== '\t')!.box.x };
};

describe('tabs that open a body paragraph before a short label', () => {
  test.each([
    [1, ['\tPage'], 188],
    [2, ['\t\tPage'], 376],
    [3, ['\t\t', '\tPage'], 188],
    [4, ['\t\t', '\t\tPage'], 376],
    [5, ['\t\t', '\t\t', '\tPage'], 188],
    [6, ['\t\t', '\t\t', '\t\tPage'], 376],
  ])('%d tabs fill two stops on each line', (count, expected, x) => {
    const content = paragraph(tabs(count) + run('Page'));
    expect(texts(content)).toEqual(expected);
    expect(label(content).x).toBeCloseTo(x, 5);
  });

  test.each([
    [1, 0, 211.32],
    [2, 0, 422.64],
    [3, 1, 211.32],
    [4, 1, 422.64],
    [5, 2, 211.32],
    [6, 2, 422.64],
  ])('%d tabs place a 45.36pt label in a 468pt text area', (count, line, x) => {
    const at = label(paragraph(tabs(count) + run('T00 test'), stops(4680, 9360)), {
      width: 468,
      charWidth: 5.67,
    });
    expect(at.line).toBe(line);
    expect(at.x).toBeCloseTo(x, 5);
  });

  test('the runs that hold the tabs do not matter', () => {
    const styled = '<w:r><w:rPr><w:b/><w:sz w:val="28"/></w:rPr><w:tab/><w:tab/></w:r>';
    const literal = '<w:r><w:t xml:space="preserve">\t\t\t</w:t></w:r>';
    const empty = '<w:r><w:t></w:t></w:r>';
    for (const group of [
      tabs(1).repeat(5),
      tabs(2) + empty + tabs(3),
      styled + tabs(1) + styled,
      literal + tabs(2),
      `${tabs(3)}<w:bookmarkStart w:id="1" w:name="a"/><w:bookmarkEnd w:id="1"/>${tabs(2)}`,
    ])
      expect(texts(paragraph(group + run('Page')))).toEqual(['\t\t', '\t\t', '\tPage']);
    // The label can share the run of the last tab.
    const joined = '<w:r><w:tab/><w:tab/><w:tab/><w:t>Page</w:t></w:r>';
    expect(texts(paragraph(joined))).toEqual(['\t\t', '\tPage']);
  });

  test('stops from a paragraph style apply in the same way', () => {
    const styles =
      '<w:docDefaults><w:rPrDefault><w:rPr><w:sz w:val="22"/></w:rPr></w:rPrDefault></w:docDefaults>' +
      '<w:style w:type="paragraph" w:styleId="Base"><w:pPr>' +
      `${stops()}</w:pPr></w:style>` +
      '<w:style w:type="paragraph" w:styleId="Title"><w:basedOn w:val="Base"/></w:style>';
    const content = paragraph(tabs(5) + run('Page'), '<w:pStyle w:val="Title"/>');
    expect(texts(content, { styles })).toEqual(['\t\t', '\t\t', '\tPage']);
    expect(label(content, { styles }).x).toBeCloseTo(188, 5);
  });

  test('the first stop can be off center', () => {
    for (const center of [2600, 3001, 5333]) {
      const odd = label(paragraph(tabs(3) + run('Page'), stops(center)));
      expect(odd.line).toBe(1);
      expect(odd.x).toBeCloseTo(center / 20 - 12, 5);
      const even = label(paragraph(tabs(4) + run('Page'), stops(center)));
      expect(even.line).toBe(1);
      expect(even.x).toBeCloseTo(376, 5);
    }
  });

  test('the lines stay the same when the paragraph crosses pages', () => {
    const content = paragraph(tabs(7) + run('Page'), '<w:widowControl w:val="0"/>' + stops());
    expect(texts(content, { height: 30 })).toEqual(['\t\t', '\t\t', '\t\t', '\tPage']);
  });
});

describe('rules that opening tabs leave unchanged', () => {
  const pairKept = ['\t', '\t\tPage'];

  test('tabs after visible text keep the last pair together', () => {
    expect(texts(paragraph(run('Short') + tabs(3) + run('Page')))).toEqual(['Short\t', '\t\tPage']);
    // Text between two groups ends the opening tabs, also when it is one space.
    for (const between of ['A', ' '])
      expect(texts(paragraph(tabs(1) + run(between) + tabs(3) + run('Page')))).toEqual([
        '\t' + between,
        '\t',
        '\t\tPage',
      ]);
  });

  test('opening tabs without text keep one line for each pair', () => {
    expect(texts(paragraph(tabs(5)))).toEqual(['\t\t', '\t\t', '\t']);
  });

  test('a leader on either stop keeps its lines', () => {
    const right = stops(4000, 8000, ' w:leader="dot"');
    expect(texts(paragraph(tabs(3) + run('Page'), right))).toEqual(['\t\t', '\tPage']);
  });

  test('a legacy document keeps every tab on the line', () => {
    const content = paragraph(tabs(3) + run('Page'));
    expect(texts(content, { mode: 14 })).toEqual(['\t\t\tPage']);
  });

  test('a table cell and a text frame keep the last pair together', () => {
    const inner = paragraph(tabs(3) + run('Page'), stops(2000, 4000));
    const cell =
      '<w:tbl><w:tblPr><w:tblW w:w="4000" w:type="dxa"/><w:tblLayout w:type="fixed"/><w:tblCellMar>' +
      ['top', 'left', 'bottom', 'right']
        .map((side) => `<w:${side} w:w="0" w:type="dxa"/>`)
        .join('') +
      '</w:tblCellMar></w:tblPr><w:tblGrid><w:gridCol w:w="4000"/></w:tblGrid>' +
      `<w:tr><w:tc>${inner}</w:tc></w:tr></w:tbl>`;
    for (const mode of [14, 15]) expect(texts(cell, { mode })).toEqual(pairKept);
    const frame =
      '<w:framePr w:w="4000" w:wrap="around" w:vAnchor="text" w:hAnchor="margin" w:x="1"/>';
    expect(texts(paragraph(tabs(3) + run('Page'), frame + stops(2000, 4000)))).toEqual(pairKept);
  });
});

describe('a break that continues a paragraph', () => {
  const FLOW: ParagraphFlowOptions = {
    columnBreaksEndColumns: true,
    customStopPastMarginOpensLine: true,
    marginExtent: { left: 0, right: 400 },
  };
  function linesFrom(content: string, startOffset: number, flow = FLOW) {
    const node = (
      partOf(`<w:document xmlns:w="${W}"><w:body>${content}</w:body></w:document>`).root
        .children[0] as OoxmlElement
    ).children[0] as OoxmlElement;
    return breakParagraph(
      node,
      node.id,
      0,
      400,
      createFixedMeasurer(6, 12),
      undefined,
      null,
      [],
      paragraphTabStops(node.children[0]),
      undefined,
      undefined,
      { ...flow, startOffset, tocLinkStyleRanges: undefined }
    ).map(textOf);
  }

  test('sees the same opening tabs from a later line', () => {
    const content = paragraph(tabs(5) + run('Page'));
    expect(linesFrom(content, 0)).toEqual(['\t\t', '\t\t', '\tPage']);
    expect(linesFrom(content, 2)).toEqual(['\t\t', '\tPage']);
  });

  test('sees the visible text before its first tab', () => {
    const content = paragraph(run('Short') + tabs(4) + run('Page'));
    expect(linesFrom(content, 0)).toEqual(['Short\t', '\t', '\t\tPage']);
    expect(linesFrom(content, 6)).toEqual(['\t', '\t\tPage']);
  });

  test('a list item keeps the last pair together', () => {
    const list = { ...FLOW, firstLineAfterLeadingBreaks: true };
    expect(linesFrom(paragraph(tabs(3) + run('Page')), 0, list)).toEqual(['\t', '\t\tPage']);
  });
});

test('many opening tabs are scanned once', () => {
  let reads = 0;
  const count = 2000;
  const pieces = Array.from({ length: count }, (_, start) => ({
    get text() {
      reads += 1;
      return '\t';
    },
    start,
    end: start + 1,
  })) as unknown as Piece[];
  const pairAt = tabPairsOf(pieces, pieces, { columnBreaksEndColumns: true });
  expect(reads).toBe(0);
  for (let index = 0; index < count - 1; index += 1)
    expect(pairAt(index, 1, 0)).toEqual({ start: 0, leading: true });
  expect(pairAt(count - 1, 1, 0)).toBeUndefined();
  expect(reads).toBeLessThan(count * 10);
});
