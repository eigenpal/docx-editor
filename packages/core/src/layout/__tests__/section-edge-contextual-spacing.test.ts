// `w:contextualSpacing` (CT_OnOff, ECMA-376 Part 1 §17.3.1.9) across a section boundary. The
// property compares the `w:pStyle` (CT_String, §17.3.1.27) of neighbouring paragraphs, and a
// `w:sectPr` (CT_SectPr, §17.6.17 and §17.6.18) does not stop the comparison, whatever its
// `w:type` (CT_SectType, §17.6.22). The paragraph that holds the section mark is the neighbour
// of the first paragraph of the next section, in the body or in a table's first cell.

import { describe, expect, test } from 'bun:test';
import {
  readOoxmlPart,
  WML_NAMESPACE_URI,
  type OoxmlElement,
  type OoxmlNode,
  type OoxmlPart,
  type OoxmlProperty,
} from '@docx-editor.dev/core/store';
import { applyTreeOp } from '../../store/store/tree-ops.ts';
import type { TreeDocOp } from '../../store/store/tree-op-types.ts';
import { resolveListAutoSpacing } from '../list-auto-spacing.ts';
import { resolveSectionEdges } from '../section-edge-neighbours.ts';
import {
  createFixedMeasurer,
  createLayoutSession,
  layoutSemanticDocument,
} from '../semantic-layout.ts';
import type { BlockFragmentRecord, SemanticLayout } from '../semantic-records.ts';
import { buildStyleCascadeTable } from '../style-cascade.ts';

const W = WML_NAMESPACE_URI;
/** The height of one 11pt line, in points, at the single spacing `styleCascade` asks for. */
const LINE = 14;
const measurer = createFixedMeasurer(6, LINE);

function read(xml: string, name: string): OoxmlPart {
  const result = readOoxmlPart(xml, { name, contentType: 'app/xml' });
  if (!result.ok) throw new Error(result.reason);
  return result.part;
}

const CS = '<w:contextualSpacing/>';
const style = (id: string, pPr = '', basedOn = 'Normal') =>
  `<w:style w:type="paragraph" w:styleId="${id}"><w:name w:val="${id}"/>` +
  `<w:basedOn w:val="${basedOn}"/><w:pPr>${pPr}</w:pPr></w:style>`;
// The application chooses the line spacing when `w:pPrDefault` (CT_PPrDefault, §17.7.5.3) is
// absent. The fixture states single spacing: `w:line` 240 with the `w:lineRule` `auto`
// (CT_Spacing, §17.3.1.33, and ST_LineSpacingRule, §17.18.48).
const SINGLE_SPACING =
  '<w:docDefaults><w:pPrDefault><w:pPr><w:spacing w:line="240" w:lineRule="auto"/></w:pPr>' +
  '</w:pPrDefault></w:docDefaults>';
const styleCascade = buildStyleCascadeTable(
  read(
    `<w:styles xmlns:w="${W}">${SINGLE_SPACING}` +
      '<w:style w:type="paragraph" w:default="1" w:styleId="Normal">' +
      '<w:name w:val="Normal"/></w:style>' +
      style('Item', CS) +
      style('Other', CS) +
      style('Child', '', 'Item') +
      style('Plain') +
      '</w:styles>',
    '/word/styles.xml'
  ).root
);

interface Para {
  /** Style id; `''` for a paragraph with no `w:pStyle`. */
  readonly style: string;
  readonly before?: number;
  readonly after?: number;
  /** Direct `w:contextualSpacing`; absent when only the style decides. */
  readonly on?: boolean;
}

const SIZED = '<w:rPr><w:sz w:val="22"/></w:rPr>';

function paragraph(text: string, para: Para, sectPr = ''): string {
  const flag = para.on === undefined ? '' : `<w:contextualSpacing w:val="${para.on ? 1 : 0}"/>`;
  return (
    `<w:p><w:pPr>${para.style ? `<w:pStyle w:val="${para.style}"/>` : ''}` +
    `<w:spacing w:before="${(para.before ?? 0) * 20}" w:after="${(para.after ?? 0) * 20}"/>` +
    `${flag}${SIZED}${sectPr}</w:pPr>` +
    `${text ? `<w:r>${SIZED}<w:t>${text}</w:t></w:r>` : ''}</w:p>`
  );
}

/** Rows of cells, each cell already in paragraph XML. */
const table = (...rows: readonly (readonly string[])[]) =>
  '<w:tbl><w:tblPr><w:tblW w:w="4000" w:type="dxa"/><w:tblLayout w:type="fixed"/></w:tblPr>' +
  `<w:tblGrid>${'<w:gridCol w:w="2000"/>'.repeat(rows[0]!.length)}</w:tblGrid>` +
  rows
    .map(
      (cells) =>
        `<w:tr>${cells
          .map((cell) => `<w:tc><w:tcPr><w:tcW w:w="2000" w:type="dxa"/></w:tcPr>${cell}</w:tc>`)
          .join('')}</w:tr>`
    )
    .join('') +
  '</w:tbl>';

type Break = 'continuous' | 'nextPage';
/** 300pt wide and 600pt high sheets with 10pt margins. */
const sect = (type: Break) =>
  `<w:sectPr><w:type w:val="${type}"/><w:pgSz w:w="6000" w:h="12000"/>` +
  '<w:pgMar w:top="200" w:right="200" w:bottom="200" w:left="200" ' +
  'w:header="0" w:footer="0" w:gutter="0"/></w:sectPr>';

const load = (body: string) =>
  read(`<w:document xmlns:w="${W}"><w:body>${body}</w:body></w:document>`, '/word/document.xml');

let revision = 0;
const lay = (part: OoxmlPart, session?: ReturnType<typeof createLayoutSession>) =>
  layoutSemanticDocument(part, ++revision, {
    measurer,
    styleCascade,
    ...(session ? { session } : {}),
  });

interface PlacedLine {
  readonly page: number;
  readonly text: string;
  readonly y: number;
}

/** Every line of the body and of the table cells, in document order. */
function placedLines(layout: SemanticLayout): PlacedLine[] {
  const placed: PlacedLine[] = [];
  const visit = (page: number, blocks: readonly BlockFragmentRecord[]) => {
    for (const block of blocks) {
      if (block.kind === 'table') {
        for (const row of block.rows) for (const cell of row.cells) visit(page, cell.blocks);
      } else if (block.kind === 'paragraph') {
        for (const line of block.lines) {
          const text = line.spans.map((span) => span.text).join('');
          placed.push({ page, text, y: Math.round(line.box.y * 100) / 100 });
        }
      }
    }
  };
  layout.pages.forEach((page, index) => visit(index, page.fragments));
  return placed;
}

function topOf(layout: SemanticLayout, text: string): number {
  const line = placedLines(layout).find((candidate) => candidate.text === text);
  if (!line) throw new Error(`No line reads ${text}`);
  return line.y;
}

interface Story {
  readonly lead: Para;
  readonly target: Para;
  /** False for an empty paragraph that holds only the section mark. */
  readonly visible?: boolean;
  /** The kind of section that `target` opens; `null` keeps one section. */
  readonly type?: Break | null;
  readonly inTable?: boolean;
  /** A table right above the paragraph that ends the first section. */
  readonly prior?: boolean;
}

function story({
  lead,
  target,
  visible = true,
  type = 'continuous',
  inTable = true,
  prior = false,
}: Story): OoxmlPart {
  const plain = { style: 'Plain' };
  const opening = paragraph('target', target);
  return load(
    paragraph('heading', plain) +
      (prior ? table([paragraph('prior', plain)]) : '') +
      paragraph(visible ? 'lead' : '', lead, type ? sect(type) : '') +
      (inTable
        ? table(
            // `second` and `right` keep their space: the paragraph before has another style.
            [
              opening + paragraph('second', { style: 'Other', before: 12 }),
              paragraph('right', { style: 'Item', before: 12 }),
            ],
            [paragraph('below', { style: 'Item', before: 12 }), paragraph('last', plain)]
          )
        : opening) +
      paragraph('end', plain) +
      sect(type ?? 'continuous')
  );
}

/** How much higher `text` sits than after a first section that ends in another style. */
function drop(options: Story, text = 'target'): number {
  const control = lay(story({ ...options, lead: { ...options.lead, style: 'Other' } }));
  return topOf(control, text) - topOf(lay(story(options)), text);
}

const ITEM: Para = { style: 'Item' };
const SPACED: Para = { style: 'Item', before: 12 };

describe('contextual spacing between the last and the first paragraph of two sections', () => {
  for (const type of ['continuous', 'nextPage'] as const) {
    for (const inTable of [true, false]) {
      for (const visible of [true, false]) {
        const where = `${inTable ? 'a table' : 'a paragraph'} after ${visible ? 'text' : 'an empty mark'}, ${type}`;
        test(`drops the space before: ${where}`, () => {
          expect(drop({ lead: ITEM, target: SPACED, type, inTable, visible })).toBe(12);
          expect(drop({ lead: ITEM, target: SPACED, type, inTable, visible, prior: true })).toBe(
            12
          );
        });
      }
    }
  }

  test('drops the space after of the paragraph that ends the section', () => {
    for (const inTable of [true, false]) {
      expect(drop({ lead: { style: 'Item', after: 12 }, target: ITEM, inTable })).toBe(12);
    }
  });

  test('keeps the space when only a direct property or the style id differs', () => {
    for (const inTable of [true, false]) {
      // The style does not ask for it, or the paragraph turns it off.
      const plain: Para = { style: 'Plain', before: 12 };
      expect(drop({ lead: { style: 'Plain' }, target: plain, inTable })).toBe(0);
      expect(drop({ lead: ITEM, target: { ...SPACED, on: false }, inTable })).toBe(0);
      // A style based on the other one is another style.
      expect(drop({ lead: ITEM, target: { ...SPACED, style: 'Child' }, inTable })).toBe(0);
    }
  });

  test('reads a direct property, an inherited one, and the implicit default style', () => {
    for (const inTable of [true, false]) {
      const inherited: Para = { style: 'Child', before: 12 };
      expect(drop({ lead: { style: 'Child' }, target: inherited, inTable })).toBe(12);
      const direct: Para = { style: 'Plain', before: 12, on: true };
      expect(drop({ lead: { style: 'Plain' }, target: direct, inTable })).toBe(12);
      const unnamed: Para = { style: '', before: 12, on: true };
      expect(drop({ lead: { style: '' }, target: unnamed, inTable })).toBe(12);
      expect(drop({ lead: { style: 'Normal' }, target: unnamed, inTable })).toBe(12);
    }
  });

  test('moves no other cell, and keeps every other paragraph spaced', () => {
    const options: Story = { lead: ITEM, target: SPACED };
    // The cell beside the first cell starts at the row top in both layouts.
    expect(drop(options, 'right')).toBe(0);
    const layout = lay(story(options));
    expect(topOf(layout, 'right') - topOf(layout, 'target')).toBe(12);
    // The next paragraph of the first cell keeps its 12pt.
    expect(topOf(layout, 'second') - topOf(layout, 'target')).toBe(LINE + 12);
    // A later row compares with the row above it, not with the section before the table.
    const below = topOf(layout, 'below') - topOf(layout, 'last');
    expect(below).toBe(12);
  });

  test('gives the same result as one section', () => {
    for (const inTable of [true, false]) {
      for (const style of ['Item', 'Other']) {
        const options: Story = { lead: { style }, target: SPACED, inTable };
        const split = lay(story(options));
        const whole = lay(story({ ...options, type: null }));
        const gap = (layout: SemanticLayout) => topOf(layout, 'target') - topOf(layout, 'lead');
        expect(gap(split)).toBe(gap(whole));
        expect(gap(split)).toBe(style === 'Item' ? LINE : LINE + 12);
      }
    }
  });

  test('subtracts the space after it removes from the next space before', () => {
    // The 10pt after goes, and 2pt of the 12pt before is left, as inside one section.
    // In a table, the 10pt goes too, but the first cell keeps its own 12pt.
    const lead: Para = { style: 'Item', after: 10 };
    const target: Para = { ...SPACED, on: false };
    for (const [inTable, left] of [
      [false, 2],
      [true, 12],
    ] as const) {
      for (const type of ['continuous', null] as const) {
        const layout = lay(story({ lead, target, inTable, type }));
        expect(topOf(layout, 'target') - topOf(layout, 'lead')).toBe(LINE + left);
      }
    }
  });

  test('adds up over many sections', () => {
    const chain = (style: string) => {
      let body = paragraph('heading', { style: 'Plain' });
      for (let index = 0; index < 6; index += 1) {
        body +=
          paragraph('', { style }, sect('continuous')) +
          table([paragraph(`target ${index}`, { style: 'Item', before: 2 })]);
      }
      return lay(load(body + paragraph('end', { style: 'Plain' }) + sect('continuous')));
    };
    expect(topOf(chain('Other'), 'end') - topOf(chain('Item'), 'end')).toBe(12);
  });
});

test('a list does not continue across a section edge', () => {
  const auto: OoxmlProperty = {
    localName: 'spacing',
    attributes: { before: '100', beforeAutospacing: '1', after: '100', afterAutospacing: '1' },
  };
  const item = () => ({
    kind: 'paragraph' as const,
    props: [auto],
    spacing: { before: 14, after: 14 },
    contextualSpacing: false,
    styleId: 'Item',
    listItem: { numId: '1' },
  });
  const edge = { kind: 'edge', style: 'Item', contextualAfter: 0 } as const;
  const edges = { before: edge, after: edge };
  expect(resolveListAutoSpacing([item(), item()], 12, undefined, true, edges)).toEqual(
    resolveListAutoSpacing([item(), item()])
  );
});

/** The paragraphs of the body and of its tables, in document order. */
function paragraphsOf(node: OoxmlNode): OoxmlElement[] {
  if (node.kind === 'textValue') return [];
  if (node.kind === 'paragraph') return [node];
  return node.children.flatMap(paragraphsOf);
}

/** Two sections. The second one opens with `opening`, and the lead is paragraph 1. */
const twoSections = (type: Break, opening: string) =>
  load(
    paragraph('heading', { style: 'Plain' }) +
      paragraph('lead', { style: 'Item', after: 6 }, sect(type)) +
      opening +
      paragraph('end', { style: 'Plain' }) +
      sect(type)
  );
const LEAD = 1;
const TARGET = 2;

/** A table that runs over several pages. Its first cell compares with the lead. */
const longTable = table(
  ...Array.from({ length: 120 }, (_, row) => [
    paragraph(row === 0 ? 'target' : `row ${row}`, row === 0 ? SPACED : { style: 'Plain' }),
    paragraph(`side ${row}`, { style: 'Plain' }),
  ])
);

function apply(part: OoxmlPart, op: TreeDocOp): OoxmlPart {
  const result = applyTreeOp(part, op);
  if (!result.ok) throw new Error(result.reason);
  return result.part;
}

/** `part` with the style and the spacing of one paragraph replaced. */
const restyled = (part: OoxmlPart, index: number, para: Para) =>
  apply(part, {
    op: 'setParagraphProperties',
    paragraphId: paragraphsOf(part.root)[index]!.id,
    properties: [
      { localName: 'pStyle', attributes: { val: para.style } },
      {
        localName: 'spacing',
        attributes: {
          before: String((para.before ?? 0) * 20),
          after: String((para.after ?? 0) * 20),
        },
      },
    ],
  });

describe('contextual spacing across a section edge after an edit', () => {
  for (const type of ['continuous', 'nextPage'] as const) {
    for (const [name, opening] of [
      ['a paragraph', paragraph('target', SPACED)],
      ['a table over several pages', longTable],
    ] as const) {
      test(`an edit in either section matches a new layout: ${name}, ${type}`, () => {
        const session = createLayoutSession();
        const original = twoSections(type, opening);
        const opened = lay(original, session);
        const check = (part: OoxmlPart) => {
          const warm = lay(part, session);
          expect(placedLines(warm)).toEqual(placedLines(lay(part)));
          return warm;
        };
        // The lead leaves the style. Nothing in the second section changed, but its first
        // paragraph gets its 12pt back. In a continuous section the lead gets its 6pt back too.
        const other = restyled(original, LEAD, { style: 'Other', after: 6 });
        const moved = topOf(check(other), 'target') - topOf(opened, 'target');
        expect(moved).toBeGreaterThan(0);
        // The first paragraph follows it into the other style, and both spaces go again.
        const joined = restyled(other, TARGET, { style: 'Other', before: 12 });
        expect(topOf(check(joined), 'target')).toBe(topOf(opened, 'target'));
        // Spacing alone, on each side.
        check(restyled(other, LEAD, { style: 'Other', after: 18 }));
        check(restyled(other, TARGET, { style: 'Item', before: 30 }));
        // Undo gives back the earlier nodes.
        check(other);
        expect(placedLines(check(original))).toEqual(placedLines(opened));
      });
    }
  }

  test('typing at the end of one section keeps the pages of the next', () => {
    const session = createLayoutSession();
    const part = twoSections('nextPage', longTable);
    const before = lay(part, session);
    const typed = apply(part, {
      op: 'insertText',
      paragraphId: paragraphsOf(part.root)[LEAD]!.id,
      offset: 4,
      text: 'er',
    });
    const after = lay(typed, session);
    expect(before.pages.length).toBeGreaterThan(2);
    expect(topOf(after, 'leader')).toBe(topOf(before, 'lead'));
    before.pages.slice(1).forEach((page, index) => expect(after.pages[index + 1]).toBe(page));
  });

  test('equal neighbours give the same edges object', () => {
    const blocks = (style: string) =>
      paragraphsOf(load(paragraph('one', { style, after: 6 }) + paragraph('two', SPACED)).root);
    const edgesOf = (style: string, previous?: ReturnType<typeof resolveSectionEdges>) => {
      const [before, first] = blocks(style);
      const sectionNeighbours = { before, after: undefined, beforeLineUnitPt: undefined };
      return resolveSectionEdges(first, { sectionNeighbours, styleCascade }, previous);
    };
    const first = edgesOf('Item');
    expect(first).toEqual({ before: { kind: 'edge', style: 'Item', contextualAfter: 6 } });
    expect(edgesOf('Item', first)).toBe(first);
    expect(edgesOf('Other', first)).toEqual({
      before: { kind: 'edge', style: 'Other', contextualAfter: 0 },
    });
  });
});
