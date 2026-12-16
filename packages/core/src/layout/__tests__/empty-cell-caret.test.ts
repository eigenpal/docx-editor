import { describe, expect, test } from 'bun:test';
import { readOoxmlPart } from '@docx-editor.dev/core/store';
import { hitTestPage } from '../semantic-hit-test.ts';
import { caretAt } from '../semantic-interaction.ts';
import { createFixedMeasurer, layoutSemanticDocument } from '../semantic-layout.ts';
import { paragraphFragmentsOf } from '../semantic-records.ts';
import { elevenPointDefaults } from './fixtures/eleven-point-defaults.ts';

const measurer = createFixedMeasurer(6, 14);
const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';

function firstCell(
  props: string,
  {
    text = '',
    offset = text.length,
    width = 1600,
    tableProps = '',
    cellProps = '',
    rowProps = '',
    nextRow = '',
  } = {}
) {
  const next = 4000 - width;
  const xml =
    `<w:document xmlns:w="${W}"><w:body><w:tbl>` +
    `<w:tblPr><w:tblW w:type="dxa" w:w="4000"/>${tableProps}</w:tblPr>` +
    `<w:tblGrid><w:gridCol w:w="${width}"/><w:gridCol w:w="${next}"/></w:tblGrid>` +
    `<w:tr>${rowProps}<w:tc><w:tcPr><w:tcW w:w="${width}" w:type="dxa"/>${cellProps}</w:tcPr>` +
    `<w:p><w:pPr>${props}</w:pPr>${text ? `<w:r><w:t>${text}</w:t></w:r>` : ''}</w:p></w:tc>` +
    `<w:tc><w:tcPr><w:tcW w:w="${next}" w:type="dxa"/></w:tcPr><w:p><w:r><w:t>Next</w:t></w:r></w:p></w:tc>` +
    `</w:tr>${nextRow}</w:tbl></w:body></w:document>`;
  const parsed = readOoxmlPart(xml, { name: '/word/document.xml', contentType: 'app/xml' });
  if (!parsed.ok) throw new Error(parsed.reason);
  const layout = layoutSemanticDocument(parsed.part, 1, {
    measurer,
    styleCascade: elevenPointDefaults(),
  });
  const { paragraphId } = paragraphFragmentsOf(layout.pages[0]!)[0]!;
  const position = { paragraphId, offset };
  const caret = caretAt(layout, position, measurer)!;
  const hit = (x: number, y: number) => hitTestPage(layout, 0, { x, y })!;
  return { position, caret, hit };
}

const fixed = '<w:tblLayout w:type="fixed"/>';
const sideMargins = (left: number, right: number) =>
  `<w:left w:type="dxa" w:w="${left}"/><w:right w:type="dxa" w:w="${right}"/>`;

describe('empty cell caret placement', () => {
  test.each([
    ['a left indent past the cell', '<w:ind w:left="1440"/>', 19],
    ['a first line past the cell', '<w:ind w:firstLine="1440"/>', 19],
    ['a left indent on the divider', '<w:ind w:left="400"/>', 19],
    ['a first line on the divider', '<w:ind w:firstLine="400"/>', 19],
    ['a right-aligned mark', '<w:jc w:val="right"/>', 19],
    ['a left indent just inside the cell', '<w:ind w:left="399"/>', 19.95],
    ['a negative indent', '<w:ind w:left="-180"/>', 0],
  ] as const)('a click on the caret stays in its empty cell with %s', (_title, props, x) => {
    const { caret, position, hit } = firstCell(props, {
      width: 400,
      tableProps: `<w:tblCellMar>${sideMargins(0, 0)}</w:tblCellMar>`,
    });
    expect(caret.x).toBeCloseTo(x, 5);
    expect(hit(caret.x, caret.y + caret.height / 2).position).toEqual(position);
    expect(hit(10, caret.y + caret.height / 2).caret.x).toBe(caret.x);
  });

  test.each([
    ['fixed', '<w:ind w:left="-180"/>', 540],
    ['autofit', '<w:bidi/><w:ind w:start="1440"/>', 540],
    ['fixed', '<w:ind w:left="10"/>', 390],
  ] as const)('a narrow %s cell keeps the caret inside with %s', (type, props, margin) => {
    const { caret, position, hit } = firstCell(props, {
      width: 400,
      tableProps: `<w:tblLayout w:type="${type}"/><w:tblCellMar>${sideMargins(margin, 0)}</w:tblCellMar>`,
    });
    expect(hit(caret.x, caret.y + caret.height / 2).position).toEqual(position);
  });

  test.each([
    ['left', 18, 0],
    ['right', 62, 1],
  ] as const)('a negative %s indent keeps the caret in the margin while typing', (side, x, end) => {
    for (const text of ['', 'a']) {
      const { caret, position, hit } = firstCell(
        `<w:ind w:${side}="-360"/><w:jc w:val="${side}"/>`,
        {
          text,
          offset: text ? end : 0,
          tableProps: fixed + `<w:tblCellMar><w:${side} w:type="dxa" w:w="720"/></w:tblCellMar>`,
        }
      );
      expect(caret.x).toBeCloseTo(x, 5);
      expect(hit(caret.x, caret.y + caret.height / 2).position).toEqual(position);
    }
  });

  test.each(['tbRl', 'btLr'])(
    'vertical %s text can start in a margin without moving the caret',
    (direction) => {
      for (const text of ['', 'a']) {
        const { caret, position, hit } = firstCell('<w:ind w:right="-360"/><w:jc w:val="right"/>', {
          text,
          tableProps:
            fixed +
            '<w:tblCellMar><w:top w:type="dxa" w:w="720"/><w:bottom w:type="dxa" w:w="720"/></w:tblCellMar>',
          cellProps: `<w:textDirection w:val="${direction}"/>`,
          rowProps: '<w:trPr><w:trHeight w:hRule="exact" w:val="1800"/></w:trPr>',
          nextRow: '<w:tr><w:tc><w:p/></w:tc><w:tc><w:p/></w:tc></w:tr>',
        });
        expect(caret.y).toBeCloseTo(direction === 'tbRl' ? 108 : 18, 5);
        expect(hit(caret.x + caret.height / 2, caret.y).position).toEqual(position);
      }
    }
  );

  test.each(['default', 'table', 'cell'])(
    'a right-aligned caret keeps the margin from %s settings when typing',
    (source) => {
      const margins = sideMargins(108, 108);
      const tableMargins = source === 'table' ? `<w:tblCellMar>${margins}</w:tblCellMar>` : '';
      const cellMargins = source === 'cell' ? `<w:tcMar>${margins}</w:tcMar>` : '';
      for (const text of ['', 'A']) {
        const { caret, position, hit } = firstCell('<w:jc w:val="right"/>', {
          text,
          tableProps: tableMargins,
          cellProps: cellMargins,
        });
        expect(caret.x).toBeCloseTo(source === 'default' ? 79.5 : 74.6, 5);
        expect(hit(caret.x, caret.y + caret.height / 2).position).toEqual(position);
      }
    }
  );
});
