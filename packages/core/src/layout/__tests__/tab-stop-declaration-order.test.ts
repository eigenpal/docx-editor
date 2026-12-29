// The order of the stops in one `w:tabs` (CT_Tabs, ECMA-376 Part 1 §17.3.1.38) decides which
// `w:tab` stops (CT_TabStop, §17.3.1.37) a tab character (`w:tab`, CT_Empty, §17.3.3.32) can
// reach. A stop at or before an earlier stop of the same element adds nothing. `clear`
// (ST_TabJc, §17.18.84) removes inherited stops only and does not count as an earlier stop.
// A stop that repeats a stop of the style (`w:style`, CT_Style, §17.7.4.17) keeps that stop
// and does not count as an earlier stop either.

import { describe, expect, test } from 'bun:test';
import { readOoxmlPart } from '@docx-editor.dev/core/store';
import { cascadedTabStops, MAX_TAB_STOPS, paragraphTabStops } from '../paragraph-tabs.ts';
import { createFixedMeasurer, layoutSemanticDocument } from '../semantic-layout.ts';
import { linesOf } from '../semantic-records.ts';
import { buildStyleCascadeTable } from '../style-cascade.ts';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const tab = (val: string, pos: number | string, leader = '') =>
  `<w:tab w:val="${val}" w:pos="${pos}"${leader && ` w:leader="${leader}"`}/>`;

const STOPS: Readonly<Record<string, string>> = {
  L: tab('left', 1471),
  C: tab('center', 4680),
  R: tab('right', 9360),
  A: tab('left', 4680),
  B: tab('left', 2820),
  D: tab('decimal', 2820),
  X: tab('clear', 4680),
  Y: tab('clear', 9360),
};
/** The `w:tab` elements that a word such as `CRL` names, in that order. */
const named = (order: string) => [...order].map((name) => STOPS[name]!).join('');

function read(name: string, xml: string) {
  const result = readOoxmlPart(xml, { name, contentType: 'app/xml' });
  if (!result.ok) throw new Error(result.reason);
  return result.part;
}

const paragraph = (stops: string, content: string, style = '') =>
  `<w:p><w:pPr>${style}<w:tabs>${stops}</w:tabs></w:pPr><w:r>${content}</w:r></w:p>`;
const documentOf = (body: string) =>
  read('/word/document.xml', `<w:document xmlns:w="${W}"><w:body>${body}</w:body></w:document>`);

const propertiesOf = (stops: string) =>
  documentOf(paragraph(stops, '')).root.children[0]!.children[0]!.children[0]!;
const resolved = (...levels: readonly string[]) => cascadedTabStops(levels.map(propertiesOf)).stops;
const positions = (...levels: readonly string[]) =>
  resolved(...levels).map((stop) => [stop.alignment, Math.round(stop.positionPt * 20)]);

const DEFAULTS =
  '<w:docDefaults><w:rPrDefault><w:rPr><w:sz w:val="22"/></w:rPr></w:rPrDefault></w:docDefaults>';
/** A 468pt text area, with 6pt for each 11pt character. */
function layoutOf(body: string, compatibilityMode = 14, styles = '') {
  return layoutSemanticDocument(documentOf(body), 1, {
    measurer: createFixedMeasurer(6, 12),
    compatibilityMode,
    styleCascade: buildStyleCascadeTable(
      read('/word/styles.xml', `<w:styles xmlns:w="${W}">${DEFAULTS}${styles}</w:styles>`).root
    ),
    geometry: { width: 468, height: 400, margin: { top: 0, bottom: 0, left: 0, right: 0 } },
  });
}
const spansOf = (...args: Parameters<typeof layoutOf>) =>
  linesOf(layoutOf(...args)).flatMap((line) => line.spans);
const startOf = (stops: string, content: string, mode?: number) =>
  spansOf(paragraph(stops, content), mode).find((span) => span.text === 'Hi')!.box.x;

describe('stops of one declaration', () => {
  const EQUIVALENTS = [
    ['CRL', 'CR'],
    ['CLR', 'CR'],
    ['LRC', 'LR'],
    ['RLC', 'R'],
    ['RCL', 'R'],
    ['CL', 'C'],
    ['CAB', 'C'],
    ['ACB', 'A'],
    ['LCAR', 'LCR'],
    ['LCXAR', 'LCR'],
    ['LAXCR', 'LAR'],
  ] as const;

  test.each(EQUIVALENTS)('%s resolves and lays out like %s', (order, same) => {
    expect(resolved(named(order))).toEqual(resolved(named(same)));
    expect(paragraphTabStops(propertiesOf(named(order)))).toEqual(
      paragraphTabStops(propertiesOf(named(same)))
    );
    for (const mode of [11, 14, 15])
      for (const tabs of [1, 2, 3]) {
        const content = '<w:tab/>'.repeat(tabs) + '<w:t>Hi</w:t>';
        const boxes = (stops: string) =>
          linesOf(layoutOf(paragraph(named(stops), content), mode)).map((line) =>
            line.spans.map((span) => [span.text, span.box])
          );
        expect(boxes(order)).toEqual(boxes(same));
      }
  });

  test.each([
    // The 12pt text ends at the right stop, 468pt.
    ['CRL', 456],
    ['CLR', 456],
    ['LRC', 456],
    ['CR', 456],
    // It centers on the center stop, 234pt.
    ['LCR', 228],
    ['LCAR', 228],
    ['LCXAR', 228],
    // It starts at the left stop.
    ['LAXCR', 234],
    // It starts at the first default stop past the only custom stop.
    ['CL', 252],
    ['C', 252],
    ['CAB', 252],
    ['ACB', 252],
  ])('two tabs with %s start the text at %dpt', (order, x) => {
    for (const mode of [11, 14, 15])
      expect(startOf(named(order), '<w:tab/><w:tab/><w:t>Hi</w:t>', mode)).toBeCloseTo(x, 6);
  });

  test('a skipped stop does not lend its leader or alignment', () => {
    const content = '<w:tab/><w:t>Hi</w:t>';
    const skipped = tab('center', 4680, 'hyphen') + tab('right', 4680, 'dot');
    expect(resolved(skipped)).toEqual([{ positionPt: 234, alignment: 'center', leader: 'hyphen' }]);
    expect(spansOf(paragraph(skipped, content))[0]!.tabLeader).toBe('hyphen');
    expect(
      spansOf(paragraph(named('C') + tab('left', 1471, 'dot'), content))[0]!.tabLeader
    ).toBeUndefined();
  });

  test('strict alignment names follow the same order', () => {
    expect(positions(tab('end', 9360) + tab('start', 1471))).toEqual([['right', 9360]]);
  });
});

describe('stops of several declarations', () => {
  test('the order counts inside each declaration only', () => {
    // The paragraph can add a stop before the stops of its style.
    expect(positions(named('CR'), named('L'))).toEqual([
      ['left', 1471],
      ['center', 4680],
      ['right', 9360],
    ]);
  });

  test('a skipped stop leaves the inherited stop at its position', () => {
    const inherited = tab('right', 1471, 'dot');
    expect(resolved(inherited, named('CRL'))).toEqual([
      { positionPt: 73.55, alignment: 'right', leader: 'dot' },
      { positionPt: 234, alignment: 'center' },
      { positionPt: 468, alignment: 'right' },
    ]);
    // The first tab of the paragraph still reaches the stop of the style.
    const spans = spansOf(
      paragraph(named('CRL'), '<w:tab/><w:t>Hi</w:t>', '<w:pStyle w:val="S"/>'),
      14,
      `<w:style w:type="paragraph" w:styleId="S"><w:pPr><w:tabs>${inherited}</w:tabs></w:pPr></w:style>`
    );
    expect(spans[0]!.tabLeader).toBe('dot');
    expect(spans[1]!.box.x).toBeCloseTo(73.55 - 12, 6);
  });

  test('an added stop replaces the inherited stop and its leader', () => {
    expect(resolved(tab('right', 4680, 'dot'), named('C'))).toEqual([
      { positionPt: 234, alignment: 'center' },
    ]);
  });

  test('a clear removes an inherited stop anywhere in the declaration', () => {
    expect(positions(named('LC'), tab('clear', 4680) + named('L'))).toEqual([['left', 1471]]);
    // After a later stop, and before an earlier one.
    expect(positions(named('LC'), named('R') + tab('clear', 1471))).toEqual([
      ['center', 4680],
      ['right', 9360],
    ]);
    expect(positions(named('CR'), tab('clear', 9360) + named('L'))).toEqual([
      ['left', 1471],
      ['center', 4680],
    ]);
  });

  test('a clear does not remove the stop that replaced the inherited one', () => {
    expect(positions(named('A'), named('CX'))).toEqual([['center', 4680]]);
    expect(positions(named('A'), named('XC'))).toEqual([['center', 4680]]);
    // It still counts as an earlier clear, so the clear of L is late.
    expect(positions(named('LA'), named('CX') + tab('clear', 1471))).toEqual([
      ['left', 1471],
      ['center', 4680],
    ]);
  });
});

describe('stops that repeat an inherited stop', () => {
  const styleOf = (id: string, stops: string, basedOn = '') =>
    `<w:style w:type="paragraph" w:styleId="${id}">${basedOn && `<w:basedOn w:val="${basedOn}"/>`}` +
    `<w:pPr><w:tabs>${stops}</w:tabs></w:pPr></w:style>`;

  test.each([
    // The repeats of C and R do not count as earlier stops, so L is in order.
    ['CR', 'CRL', 'LCR'],
    ['CR', 'RL', 'LCR'],
    ['CR', 'CL', 'LCR'],
    // R passes C, so C is not a repeat. L is then late.
    ['CR', 'RCL', 'CR'],
    // The first B repeats, D replaces it, and the last B is late.
    ['LBR', 'BDB', 'LDR'],
    ['LBR', 'BD', 'LDR'],
    ['LBR', 'DB', 'LDR'],
    // One inherited stop is repeated once. The second B is an addition, so D is late.
    ['LBR', 'BBD', 'LBR'],
    // Another alignment at the position is a replacement, and L is then late.
    ['AR', 'CL', 'CR'],
    // A stop with no inherited equal counts, whatever repeats before it.
    ['C', 'CRL', 'CR'],
    ['LR', 'CRL', 'LCR'],
    // A repeat protects its position from a clear on either side.
    ['C', 'XC', 'C'],
    ['C', 'CX', 'C'],
    ['CR', 'XCL', 'LCR'],
    // A clear before an earlier clear is late.
    ['CR', 'YXL', 'LC'],
    ['CR', 'YX', 'C'],
    ['CR', 'XYL', 'L'],
    // The clear of a repeated stop does not count as an earlier clear.
    ['CR', 'RYX', 'R'],
  ])('%s with %s resolves and lays out like %s', (inherited, direct, same) => {
    expect(resolved(named(inherited), named(direct))).toEqual(resolved(named(same)));
    for (const mode of [14, 15])
      for (const tabs of [1, 2, 3]) {
        const content = '<w:tab/>'.repeat(tabs) + '<w:t>Hi</w:t>';
        const boxes = (...args: Parameters<typeof layoutOf>) =>
          linesOf(layoutOf(...args)).map((line) => line.spans.map((span) => [span.text, span.box]));
        expect(
          boxes(
            paragraph(named(direct), content, '<w:pStyle w:val="S"/>'),
            mode,
            styleOf('S', named(inherited))
          )
        ).toEqual(boxes(paragraph(named(same), content), mode));
      }
  });

  test('a repeat needs the same leader', () => {
    const dotted = tab('center', 4680, 'dot');
    // The leader differs, so the center stop is a replacement and L is late.
    expect(resolved(dotted, named('CL'))).toEqual([{ positionPt: 234, alignment: 'center' }]);
    expect(resolved(dotted, dotted + named('L'))).toEqual([
      { positionPt: 73.55, alignment: 'left' },
      { positionPt: 234, alignment: 'center', leader: 'dot' },
    ]);
    // `none` is the same as no leader.
    expect(positions(named('C'), tab('center', 4680, 'none') + named('L'))).toEqual([
      ['left', 1471],
      ['center', 4680],
    ]);
  });

  test('strict and transitional names of one alignment repeat each other', () => {
    expect(positions(named('R'), tab('end', 9360) + tab('start', 1471))).toEqual([
      ['left', 1471],
      ['right', 9360],
    ]);
  });

  test('each declaration compares with all declarations before it', () => {
    expect(resolved(named('C'), named('R'), named('CRL'))).toEqual(resolved(named('LCR')));
    // The middle declaration clears C, so the last C is an addition and L is late.
    expect(resolved(named('CR'), named('X'), named('CL'))).toEqual(resolved(named('CR')));
    // A style compares with the style that it is based on.
    const styles = styleOf('Base', named('CR')) + styleOf('S', named('CRL'), 'Base');
    const spans = spansOf(
      '<w:p><w:pPr><w:pStyle w:val="S"/></w:pPr><w:r><w:tab/><w:t>Hi</w:t></w:r></w:p>',
      15,
      styles
    );
    expect(spans.find((span) => span.text === 'Hi')!.box.x).toBeCloseTo(73.55, 6);
  });

  test('signed and numbering stops keep their clears and replacements', () => {
    const signed = tab('left', -100);
    expect(positions(signed + named('C'), named('X') + tab('clear', -100))).toEqual([]);
    const number = tab('num', 1080);
    expect(positions(number + named('C'), named('X') + tab('clear', 1080))).toEqual([]);
    expect(positions(named('R'), named('Y') + number + tab('clear', 1080))).toEqual([]);
    // A left stop replaces a numbering stop. It does not repeat it.
    expect(resolved(number, tab('left', 1080))).toEqual([{ positionPt: 54, alignment: 'left' }]);
    // A numbering stop between the equal stops makes the second one an ordinary addition.
    expect(resolved(named('C'), tab('num', 4680) + named('C'))).toEqual(resolved(named('C')));
    expect(positions(named('C'), named('C') + tab('num', 4680) + named('X'))).toEqual([]);
  });
});

describe('stops that the order does not cover', () => {
  test('signed stops stay available and do not skip later stops', () => {
    expect(positions(named('L') + tab('left', -100) + tab('right', -720) + named('C'))).toEqual([
      ['right', -720],
      ['left', -100],
      ['left', 1471],
      ['center', 4680],
    ]);
    // At one signed position the last stop still wins, and a clear still removes it.
    const twice = tab('left', -100) + tab('right', -100);
    expect(positions(twice)).toEqual([['right', -100]]);
    expect(positions(twice + tab('clear', -100))).toEqual([]);
  });

  test('numbering stops neither skip a stop nor get skipped', () => {
    expect(resolved(named('C') + tab('num', 1080))).toEqual([
      { positionPt: 54, alignment: 'left', numberingOnly: true },
      { positionPt: 234, alignment: 'center' },
    ]);
    expect(positions(tab('num', 9360) + named('L'))).toEqual([
      ['left', 1471],
      ['left', 9360],
    ]);
  });

  test('bar, unknown, and unreadable stops do not skip later stops', () => {
    for (const ignored of [tab('bar', 9360), tab('other', 9360), tab('left', 'far')])
      expect(positions(ignored + named('L'))).toEqual([['left', 1471]]);
  });

  test('a clamped position does not skip later stops', () => {
    expect(positions(tab('left', 999999999) + named('L'))).toEqual([
      ['left', 1471],
      ['left', 31680],
    ]);
  });

  test('the number of stops stays bounded in either order', () => {
    const many = Array.from({ length: MAX_TAB_STOPS * 3 }, (_, i) => tab('left', (i + 1) * 20));
    expect(resolved(many.join(''))).toHaveLength(MAX_TAB_STOPS);
    expect(resolved(many.reverse().join(''))).toHaveLength(1);
  });
});
