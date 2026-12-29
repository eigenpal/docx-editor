// The final empty paragraph (w:p, CT_P, ECMA-376 Part 1 §17.3.1.22) of a cell (w:tc, CT_Tc,
// §17.4.65) holds only the cell end mark. A list (w:numPr, CT_NumPr, §17.3.1.19) gives it a
// marker and an indent (w:ind, CT_Ind, §17.3.1.12), but no content. AutoFit (w:tblLayout,
// CT_TblLayoutType, §17.4.52; ST_TblLayoutType, §17.18.87) sizes a column for its content.

import { describe, expect, test } from 'bun:test';
import { readOoxmlPart, type OoxmlPart } from '../../store/package/ooxml-tree.ts';
import { buildNumberingIndex } from '../numbering-index.ts';
import {
  createFixedMeasurer,
  createLayoutSession,
  layoutSemanticDocument,
} from '../semantic-layout.ts';
import type { SemanticLayout, TableFragmentRecord } from '../semantic-records.ts';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
/** The left and right cell margins together: 43 twips each. An empty automatic column keeps these. */
const MARGINS = 4.3;

function part(xml: string, name = '/word/document.xml'): OoxmlPart {
  const read = readOoxmlPart(xml, { name, contentType: 'app/xml' });
  if (!read.ok) throw new Error(read.reason);
  return read.part;
}

interface Level {
  readonly left?: number;
  readonly hanging?: number;
  readonly start?: number;
  readonly bullet?: boolean;
}
const numbering = ({ left = 360, hanging = 360, start = 1, bullet = false }: Level = {}) =>
  buildNumberingIndex(
    part(
      `<w:numbering xmlns:w="${W}"><w:abstractNum w:abstractNumId="1"><w:lvl w:ilvl="0">` +
        `<w:start w:val="${start}"/><w:numFmt w:val="${bullet ? 'bullet' : 'decimal'}"/>` +
        `<w:lvlText w:val="${bullet ? '-' : '%1.'}"/>` +
        `<w:pPr><w:ind w:left="${left}" w:hanging="${hanging}"/></w:pPr></w:lvl></w:abstractNum>` +
        '<w:num w:numId="1"><w:abstractNumId w:val="1"/></w:num></w:numbering>',
      '/word/numbering.xml'
    ).root
  );

/** At 11 pt each character is 6 pt wide. */
const run = (text: string) =>
  `<w:r><w:rPr><w:sz w:val="22"/></w:rPr><w:t xml:space="preserve">${text}</w:t></w:r>`;
const plain = (content = '') => `<w:p>${content}</w:p>`;
const item = (content = '') =>
  `<w:p><w:pPr><w:numPr><w:ilvl w:val="0"/><w:numId w:val="1"/></w:numPr></w:pPr>${content}</w:p>`;
const cell = (content: string, properties = '') =>
  `<w:tc><w:tcPr><w:tcW w:w="0" w:type="auto"/>${properties}</w:tcPr>${content}</w:tc>`;
const row = (first: string) => `<w:tr>${cell(first)}${cell(plain(run('Text')))}</w:tr>`;
const documentOf = (rows: string, { grid = [419, 8941], fixed = false } = {}) =>
  part(
    `<w:document xmlns:w="${W}"><w:body><w:tbl><w:tblPr><w:tblW w:w="0" w:type="auto"/>` +
      `<w:tblLayout w:type="${fixed ? 'fixed' : 'autofit'}"/><w:tblCellMar>` +
      '<w:left w:w="43" w:type="dxa"/><w:right w:w="43" w:type="dxa"/></w:tblCellMar></w:tblPr>' +
      `<w:tblGrid>${grid.map((width) => `<w:gridCol w:w="${width}"/>`).join('')}</w:tblGrid>` +
      `${rows}</w:tbl><w:p/><w:sectPr/></w:body></w:document>`
  );

const tableOf = (layout: SemanticLayout) =>
  layout.pages[0]!.fragments.find(
    (fragment): fragment is TableFragmentRecord => fragment.kind === 'table'
  )!;
function layoutOf(input: OoxmlPart, compatibilityMode = 15, level: Level = {}) {
  return tableOf(
    layoutSemanticDocument(input, 1, {
      measurer: createFixedMeasurer(6, 14),
      numberingIndex: numbering(level),
      compatibilityMode,
    })
  );
}
const widthOf = (table: TableFragmentRecord) => table.rows.at(-1)!.cells[0]!.box.width;
const markersOf = (table: TableFragmentRecord) =>
  table.rows.flatMap((placed) =>
    placed.cells[0]!.blocks.map((block) =>
      block.kind === 'paragraph' ? block.marker?.text : undefined
    )
  );

describe.each([14, 15])('a final empty numbered paragraph in mode %i', (mode) => {
  test.each<[string, Level]>([
    ['a hanging marker', {}],
    ['no indent', { left: 0, hanging: 0 }],
    ['a half-width indent', { left: 180, hanging: 180 }],
    ['a wide hanging indent', { left: 1440, hanging: 1440 }],
    ['an indent past its marker', { left: 720 }],
    ['a longer number', { start: 100 }],
    ['a bullet', { bullet: true }],
  ])('leaves only the cell margins with %s', (_name, level) => {
    const table = layoutOf(documentOf(row(item()) + row(plain())), mode, level);
    const unnumbered = layoutOf(documentOf(row(plain()) + row(plain())), mode, level);
    expect(widthOf(table)).toBeCloseTo(MARGINS, 6);
    expect(table.rows.map((placed) => placed.cells.map((c) => c.box.x))).toEqual(
      unnumbered.rows.map((placed) => placed.cells.map((c) => c.box.x))
    );
    expect(markersOf(table)).toEqual([
      level.bullet ? '-' : level.start === 100 ? '100.' : '1.',
      undefined,
    ]);
  });

  test('leaves the width to the text in another row', () => {
    const width = (first: string) =>
      widthOf(layoutOf(documentOf(row(first) + row(plain(run('1000.')))), mode));
    expect(width(item())).toBeCloseTo(30 + MARGINS, 6);
    expect(width(item())).toBe(width(plain()));
  });

  test('keeps the list indent for text, a preserved space, and an earlier paragraph', () => {
    const width = (first: string) =>
      widthOf(layoutOf(documentOf(row(first) + row(plain())), mode, { left: 720 }));
    expect(width(item(run('X')))).toBeCloseTo(36 + 6 + MARGINS, 6);
    expect(width(item(run(' ')))).toBeCloseTo(36 + MARGINS, 6);
    expect(width(item() + plain())).toBeCloseTo(36 + MARGINS, 6);
    expect(width(item() + item())).toBeCloseTo(36 + MARGINS, 6);
    expect(width(plain() + item())).toBeCloseTo(MARGINS, 6);
  });

  test('adds no width to a merged cell', () => {
    const widths = (first: string) =>
      layoutOf(
        documentOf(
          `<w:tr>${cell(first, '<w:gridSpan w:val="2"/>')}${cell(plain())}</w:tr>` +
            `<w:tr>${cell(plain())}${cell(plain())}${cell(plain())}</w:tr>`,
          { grid: [300, 300, 6000] }
        ),
        mode,
        { left: 1440 }
      ).rows[1]!.cells.map((placed) => placed.box.width);
    expect(widths(item())).toEqual(widths(plain()));
    expect(widths(item(run('X')))[0]).toBeGreaterThan(widths(plain())[0]!);
  });

  test('keeps a fixed column as it is', () => {
    const width = (first: string) =>
      widthOf(layoutOf(documentOf(row(first) + row(plain()), { fixed: true }), mode));
    expect(width(item())).toBe(width(plain()));
    expect(width(item(run('X')))).toBe(width(plain()));
  });
});

test('an update reuses no width when the empty item stops or starts being last', () => {
  const measurer = createFixedMeasurer(6, 14);
  const session = createLayoutSession();
  const numberingIndex = numbering({ left: 720 });
  let revision = 0;
  const pass = (input: OoxmlPart) =>
    widthOf(
      tableOf(
        layoutSemanticDocument(input, ++revision, {
          measurer,
          session,
          numberingIndex,
          compatibilityMode: 15,
          projectionEpoch: 'same',
          projectionTokenForTable: () => '',
          projectionTokenForParagraph: () => '',
        })
      )
    );
  // Both documents share the paragraph node of the empty item. Only its place in the cell changes.
  const followed = documentOf(row(item() + plain()) + row(plain()));
  const withoutFollower = (() => {
    let cut = false;
    const visit = (node: OoxmlPart['root']): OoxmlPart['root'] => {
      const children = node.children.map((child) =>
        child.kind === 'textValue' ? child : visit(child as OoxmlPart['root'])
      );
      if (node.localName === 'tc' && !cut) {
        cut = true;
        return { ...node, children: children.slice(0, -1) } as OoxmlPart['root'];
      }
      return children.some((child, index) => child !== node.children[index])
        ? ({ ...node, children } as OoxmlPart['root'])
        : node;
    };
    return { ...followed, root: visit(followed.root) };
  })();
  for (let round = 0; round < 2; round += 1) {
    expect(pass(followed)).toBeCloseTo(36 + MARGINS, 6);
    expect(pass(withoutFollower)).toBeCloseTo(MARGINS, 6);
  }
});
