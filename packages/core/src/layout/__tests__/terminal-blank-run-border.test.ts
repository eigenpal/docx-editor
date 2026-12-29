// A character border (`w:bdr`, CT_Border, ECMA-376 Part 1, 17.3.2.4) around only U+0020 spaces
// at the end of a paragraph draws nothing and takes no room. The clause does not state this; it
// is an observed rule. Every other bordered passage keeps its strokes, height, and side gaps.

import { describe, expect, test } from 'bun:test';
import { readOoxmlPart } from '@docx-editor.dev/core/store';
import { caretAt } from '../semantic-interaction.ts';
import { runBorderStrokesForLine } from '../run-border-strokes.ts';
import { createLayoutSession, layoutSemanticDocument } from '../semantic-layout.ts';
import { paragraphFragmentsOf, type TextMeasurer } from '../semantic-records.ts';

/** Each character advances 5pt; a line is 11.5pt high. */
const measurer: TextMeasurer = {
  measure: (text) => text.length * 5,
  lineMetrics: () => ({ height: 11.5, baseline: 9 }),
};
const border = (attributes = 'w:sz="4" w:space="0" w:color="auto"') =>
  `<w:bdr w:val="single" ${attributes}/>`;
const text = (value: string) => `<w:t xml:space="preserve">${value}</w:t>`;
const run = (value: string, props = '') => `<w:r><w:rPr>${props}</w:rPr>${text(value)}</w:r>`;

function partOf(body: string) {
  const read = readOoxmlPart(
    `<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${body}</w:body></w:document>`,
    { name: '/word/document.xml', contentType: 'app/xml' }
  );
  if (!read.ok) throw new Error(read.reason);
  return read.part;
}
const options = {
  measurer,
  geometry: { width: 200, height: 400, margin: { left: 0, right: 0, top: 0, bottom: 0 } },
};
const layoutOf = (runs: string, props = '') =>
  layoutSemanticDocument(
    partOf(`<w:p><w:pPr>${props}</w:pPr>${runs}</w:p><w:p>${run('Next')}</w:p>`),
    1,
    options
  );

/** The strokes of the first paragraph, its lines, and where the next paragraph starts. */
function placed(runs: string, props = '') {
  const layout = layoutOf(runs, props);
  const [paragraph, next] = paragraphFragmentsOf(layout.pages[0]!);
  const { paragraphId, lines } = paragraph!;
  const length = lines.at(-1)!.range.end;
  return {
    strokes: lines.flatMap((line) => runBorderStrokesForLine(line)).length,
    geometry: {
      lines: lines.map((line) => ({
        height: line.box.height,
        baseline: line.baseline,
        spans: line.spans.map((span) => [span.text, span.range.start, span.box.x, span.box.width]),
      })),
      nextTop: next!.box.y,
      carets: Array.from({ length: length + 1 }, (_, offset) => {
        const caret = caretAt(layout, { paragraphId, offset })!;
        return [caret.x, caret.y, caret.height];
      }),
    },
  };
}

describe('a border around only spaces at the paragraph end', () => {
  const shadow = border('w:sz="4" w:space="0" w:color="auto" w:shadow="1"');
  const blue = border('w:sz="4" w:space="0" w:color="0000FF"');
  const cases: readonly (readonly [string, string, string?])[] = [
    ['a paragraph of 12 spaces', run(' '.repeat(12), border())],
    ['two spaces with a shadowed border after a heading', run('Heading') + run('  ', shadow)],
    ['five spaces after a label', run('Label:') + run('     ', border())],
    [
      'spaces in two runs with one border',
      run('Label:') + run('  ', border()) + run('  ', `<w:b/>${border()}`),
    ],
    ['a right-aligned label', run('Label:') + run('     ', border()), '<w:jc w:val="right"/>'],
    ['a centered label', run('Label:') + run('     ', border()), '<w:jc w:val="center"/>'],
  ];
  for (const [name, runs, props] of cases) {
    test(`${name}: no strokes, height, or side room`, () => {
      const blank = placed(runs, props);
      const plain = placed(runs.replace(/<w:bdr [^>]*>/g, ''), props);
      expect(blank.strokes).toBe(0);
      expect(blank.geometry).toEqual(plain.geometry);
      expect(blank.geometry.nextTop).toBe(11.5);
    });
  }

  test('text with another border before the spaces keeps its own box only', () => {
    const { strokes, geometry } = placed(run('Label', blue) + run('   ', border()));
    expect(strokes).toBe(4);
    // The label opens after 0.5pt; the spaces follow its closing side, with no side of their own.
    expect(geometry.lines[0]!.spans.map((span) => span[2])).toEqual([0.5, 26, 31, 36]);
  });

  test('typing after the spaces restores the border, as a warm layout and a cold one agree', () => {
    const session = createLayoutSession();
    const body = (tail: string) =>
      partOf(
        `<w:p>${run('Label:') + run('     ', border()) + tail}</w:p><w:p>${run('Next')}</w:p>`
      );
    const strokes = [body(''), body(run('x')), body('')].map((part, index) => {
      const warm = layoutSemanticDocument(part, index + 1, { ...options, session });
      expect(warm.pages).toEqual(layoutSemanticDocument(part, index + 1, options).pages);
      return runBorderStrokesForLine(paragraphFragmentsOf(warm.pages[0]!)[0]!.lines[0]!).length;
    });
    expect(strokes).toEqual([0, 4, 0]);
  });
});

describe('borders that stay', () => {
  test('spaces before other text keep the height and both side gaps', () => {
    const { strokes, geometry } = placed(
      run('Value - $ ') + run(' '.repeat(25), border('w:sz="8"')) + run(' or ')
    );
    expect(strokes).toBe(4);
    const [line] = geometry.lines;
    expect(line!.height).toBe(13.5);
    expect(geometry.nextTop).toBe(13.5);
    const [spaces] = line!.spans.filter((span) => span[1] === 10);
    expect(spaces![2]).toBe(50 + 1);
    const after = line!.spans.filter((span) => (span[1] as number) >= 35);
    expect(after[0]![2]).toBe(51 + 125 + 1);
  });

  const kept: readonly (readonly [string, string, string?])[] = [
    ['text and spaces in one run', run('box   ', border())],
    ['spaces that join bordered text', run('box', border()) + run('   ', border())],
    [
      'spaces that join bordered text across hidden text',
      run('box', border()) + run('xx', '<w:vanish/>') + run('   ', border()),
    ],
    ['a no-break space', run('Label:') + run(' \u00a0', border())],
    ['a no-break space before the spaces', run('\u00a0', border()) + run('  ', border())],
    ['an ideographic space', run('Label:') + run('\u3000', border())],
    ['a tab', run('Label:') + `<w:r><w:rPr>${border()}</w:rPr><w:tab/>${text('  ')}</w:r>`],
    ['spaces before a break', run('  ', border()) + '<w:r><w:br/></w:r>'],
    ['a right-to-left paragraph', run('Label:') + run('   ', border()), '<w:bidi/>'],
    ['a right-to-left run', run('Label:') + run('   ', `<w:rtl/>${border()}`)],
  ];
  for (const [name, runs, props] of kept) {
    test(name, () => {
      const { strokes, geometry } = placed(runs, props);
      expect(strokes).toBe(4);
      expect(geometry.lines[0]!.height).toBe(12.5);
    });
  }

  test('a field result of only spaces', () => {
    const { strokes, geometry } = placed(
      run('Label:') + `<w:fldSimple w:instr=" AUTHOR ">${run('   ', border())}</w:fldSimple>`
    );
    expect(strokes).toBeGreaterThan(0);
    expect(geometry.lines[0]!.height).toBe(12.5);
  });
});
