// The row height of a table cell that ends in a paragraph holding only a legacy checkbox:
// `w:fldChar` (CT_FldChar, ECMA-376 Part 1, §17.16.18) with `w:ffData` (CT_FFData, §17.16.17),
// `w:checkBox` (CT_FFCheckBox, §17.16.7) and a FORMCHECKBOX instruction (§17.16.5.20). A visible
// box sizes the row. Without one, the cell end mark (`w:rPr`, CT_ParaRPr, §17.3.1.29) does.
import { expect, test } from 'bun:test';
import {
  applyTreeOp,
  legacyCheckboxFieldsOf,
  type OoxmlElement,
  type OoxmlParagraphNode,
  type OoxmlPart,
} from '../../store/index.ts';
import { createLayoutSession } from '../layout-session.ts';
import { buildStyleCascadeTable } from '../style-cascade.ts';
import type { TextMeasurer } from '../semantic-records.ts';
import { W, cell, lay, load, read, table } from './table-row-keep-fixtures.ts';

/** Every face is 1.15 em tall, as Liberation Sans is. */
const measurer: TextMeasurer = {
  measure: (text, style) => text.length * style.fontSizePt * 0.5,
  lineMetrics: (style) => ({ height: style.fontSizePt * 1.15, baseline: style.fontSizePt * 0.9 }),
};
const styleCascade = buildStyleCascadeTable(
  read(
    `<w:styles xmlns:w="${W}"><w:style w:type="character" w:styleId="Hide">` +
      '<w:rPr><w:vanish/></w:rPr></w:style></w:styles>',
    '/word/styles.xml'
  ).root
);
const MARK_LINE = 18 * 1.15;
const BOX_LINE = 10 * 1.15;

interface BoxOptions {
  /** `w:size` in half-points; `w:sizeAuto` without it. */
  readonly size?: number;
  readonly fontPt?: number;
  readonly checked?: boolean;
  readonly rPr?: string;
  readonly instruction?: string;
}
const run = (content: string, rPr = '', fontPt = 10) =>
  `<w:r><w:rPr>${rPr}<w:sz w:val="${fontPt * 2}"/></w:rPr>${content}</w:r>`;
const mark = (type: string, content = '') =>
  `<w:fldChar w:fldCharType="${type}">${content}</w:fldChar>`;
const SEPARATE = mark('separate');
const END = mark('end');

/** The runs of one FORMCHECKBOX, as files store it: no result text between the last two. */
function boxRuns(options: BoxOptions = {}): string[] {
  const { size, fontPt, checked, rPr, instruction = ' FORMCHECKBOX ' } = options;
  const state =
    (size === undefined ? '<w:sizeAuto/>' : `<w:size w:val="${size}"/>`) +
    `<w:default w:val="0"/>${checked ? '<w:checked/>' : ''}`;
  const data = `<w:ffData><w:name w:val=""/><w:enabled/><w:checkBox>${state}</w:checkBox></w:ffData>`;
  return [
    mark('begin', data),
    `<w:instrText xml:space="preserve">${instruction}</w:instrText>`,
    SEPARATE,
    END,
  ].map((content) => run(content, rPr, fontPt));
}
const box = (options?: BoxOptions) => boxRuns(options).join('');
const deleted = (runs: string) =>
  `<w:del w:id="1" w:author="A">${runs.replaceAll('w:instrText', 'w:delInstrText')}</w:del>`;
/** Single spacing (`w:spacing`, CT_Spacing, §17.3.1.33), so a row is as tall as its lines. */
const paragraph = (runs: string) =>
  '<w:p><w:pPr><w:spacing w:before="0" w:after="0" w:line="240" w:lineRule="auto"/>' +
  `<w:rPr><w:sz w:val="36"/></w:rPr></w:pPr>${runs}</w:p>`;

/** The other cell never sets the row height: its line is exactly 5pt. */
const LABEL =
  '<w:p><w:pPr><w:spacing w:before="0" w:after="0" w:line="100" w:lineRule="exact"/></w:pPr>' +
  '<w:r><w:t>Label</w:t></w:r></w:p>';
const rowOf = (content: string, trPr = '') =>
  `<w:tr><w:trPr>${trPr}</w:trPr>${cell(LABEL)}${cell(content)}</w:tr>`;
const place = (part: OoxmlPart, mode = 15, extra: object = {}) =>
  lay(part, mode, { measurer, styleCascade, ...extra });
const heightsOf = (result: ReturnType<typeof lay>) =>
  result.pages.flatMap((page) =>
    page.fragments.flatMap((block) =>
      block.kind === 'table' ? block.rows.map((row) => row.box.height) : []
    )
  );
const rowHeight = (content: string, trPr = '', mode = 15) =>
  heightsOf(place(load(table([rowOf(content, trPr)])), mode))[0]!;

for (const mode of [11, 14, 15]) {
  test(`a checkbox alone in a cell sizes its row in mode ${mode}`, () => {
    for (const checked of [false, true]) {
      const auto = box({ checked });
      expect(rowHeight(paragraph(auto), '', mode)).toBeCloseTo(BOX_LINE, 5);
      expect(rowHeight(paragraph(auto + auto), '', mode)).toBeCloseTo(BOX_LINE, 5);
      const explicit = box({ size: 28, checked });
      expect(rowHeight(paragraph(explicit), '', mode)).toBeCloseTo(14 * 1.15, 5);
    }
  });

  test(`a minimum row height holds a smaller checkbox in mode ${mode}`, () => {
    // `w:trHeight` (CT_Height, §17.4.80): 284 twips are 14.2pt, more than the 9.2pt line.
    const minimum = '<w:trHeight w:val="284" w:hRule="atLeast"/>';
    const small = paragraph(box({ fontPt: 8 }));
    expect(rowHeight(small, minimum, mode)).toBeCloseTo(14.2, 5);
    expect(rowHeight(paragraph(''), minimum, mode)).toBeCloseTo(MARK_LINE, 5);
  });
}

test('a checkbox inside an insertion or beside hidden content sizes its row', () => {
  const inserted = `<w:ins w:id="1" w:author="A">${box()}</w:ins>`;
  expect(rowHeight(paragraph(inserted))).toBeCloseTo(BOX_LINE, 5);
  const hidden = box({ rPr: '<w:vanish/>' }) + run('<w:t>Hidden</w:t>', '<w:vanish/>');
  expect(rowHeight(paragraph(hidden + box()))).toBeCloseTo(BOX_LINE, 5);
});

const [BEGIN_RUN, INSTRUCTION_RUN, SEPARATE_RUN, END_RUN] = boxRuns() as [
  string,
  string,
  string,
  string,
];
const hiddenBox = box({ rPr: '<w:vanish/>' });
for (const [name, runs] of [
  ['no runs', ''],
  ['hidden text', run('<w:t>Hidden</w:t>', '<w:vanish/>')],
  ['only a tab', run('<w:tab/>')],
  ['only spaces', run('<w:t xml:space="preserve">  </w:t>')],
  ['a hidden checkbox', hiddenBox],
  ['a checkbox hidden by a character style', box({ rPr: '<w:rStyle w:val="Hide"/>' })],
  ['a deleted checkbox', deleted(box())],
  ['a deleted checkbox and a hidden checkbox', deleted(box()) + hiddenBox],
  ['a checkbox without an end marker', BEGIN_RUN + INSTRUCTION_RUN + SEPARATE_RUN],
  ['a checkbox without form data', run(mark('begin')) + INSTRUCTION_RUN + SEPARATE_RUN + END_RUN],
  ['checkbox data on another field', box({ instruction: ' SET Name 1 ' })],
] as const) {
  test(`a cell paragraph with ${name} takes the mark line`, () => {
    expect(rowHeight(paragraph(runs))).toBeCloseTo(MARK_LINE, 5);
  });
}

test('an empty paragraph after a checkbox paragraph takes the mark line', () => {
  expect(rowHeight(paragraph(box()) + paragraph(''))).toBeCloseTo(BOX_LINE + MARK_LINE, 5);
});

/** The first paragraph below `node` that holds a legacy checkbox. */
function checkboxParagraph(node: OoxmlElement): OoxmlParagraphNode | undefined {
  if (node.kind === 'paragraph') return legacyCheckboxFieldsOf(node).length ? node : undefined;
  for (const child of node.children) {
    const found = child.kind === 'textValue' ? undefined : checkboxParagraph(child);
    if (found) return found;
  }
  return undefined;
}

test('a warm layout follows a toggled and a deleted checkbox', () => {
  const rows = [rowOf(paragraph(box())), rowOf(paragraph('')), rowOf(paragraph(box({ size: 28 })))];
  const original = load(table(rows));
  const session = createLayoutSession();
  /** The warm pages equal a cold layout of the same part. */
  const heights = (part: OoxmlPart) => {
    const warm = place(part, 15, { session });
    expect(warm.pages).toEqual(place(part).pages);
    return heightsOf(warm);
  };
  const expectHeights = (part: OoxmlPart, first: number) => {
    const actual = heights(part);
    expect(actual).toHaveLength(3);
    [first, MARK_LINE, 14 * 1.15].forEach((height, index) =>
      expect(actual[index]!).toBeCloseTo(height, 5)
    );
  };
  expectHeights(original, BOX_LINE);

  const target = checkboxParagraph(original.root)!;
  const field = legacyCheckboxFieldsOf(target)[0]!;
  const toggled = applyTreeOp(original, {
    op: 'setLegacyCheckbox',
    paragraphId: target.id,
    fieldNodeId: field.fieldNodeId,
    checked: true,
  });
  if (!toggled.ok) throw new Error(toggled.reason);
  expectHeights(toggled.part, BOX_LINE);

  const removed = applyTreeOp(toggled.part, {
    op: 'deleteText',
    paragraphId: target.id,
    start: field.start,
    end: field.end,
  });
  if (!removed.ok) throw new Error(removed.reason);
  expectHeights(removed.part, MARK_LINE);
  expectHeights(original, BOX_LINE);
});
