import { expect, test } from 'bun:test';
import {
  canonicalOoxmlFingerprint,
  readOoxmlPart,
  serializeOoxmlPart,
  WML_NAMESPACE_URI,
  type OoxmlElement,
} from '../package/ooxml-tree.ts';
import { applyTreeOp, validateTreeOp } from '../store/tree-ops.ts';
import { wmlAttributeValue, wmlChildNamed } from '../store/tree-op-table-shared.ts';

const cell = (span = 1) => `<w:tc><w:tcPr><w:gridSpan w:val="${span}"/></w:tcPr><w:p/></w:tc>`;
const row = (content: string) => `<w:tr>${content}</w:tr>`;
const options = {
  name: '/word/document.xml',
  contentType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml',
};
function fixture(widths: number[], rows: string) {
  const grid = widths.map((width) => `<w:gridCol w:w="${width}"/>`).join('');
  const read = readOoxmlPart(
    `<w:document xmlns:w="${WML_NAMESPACE_URI}"><w:body><w:tbl><w:tblPr><w:tblLayout w:type="fixed"/></w:tblPr><w:tblGrid>${grid}</w:tblGrid>${rows}</w:tbl></w:body></w:document>`,
    options
  );
  if (!read.ok) throw new Error(read.reason);
  const part = read.part;
  const table = wmlChildNamed(wmlChildNamed(part.root, 'body')!, 'tbl')!;
  const columns = wmlChildNamed(table, 'tblGrid')!.children;
  const divider = (edge: number, delta: number) => ({
    op: 'setTableColumnWidths' as const,
    tableId: table.id,
    leftGridColumnId: columns[edge - 1]!.id,
    rightGridColumnId: columns[edge]!.id,
    leftWidthTwips: widths[edge - 1]! + delta,
    rightWidthTwips: widths[edge]! - delta,
  });
  return { part, table, columns, divider };
}

function widthOf(node: OoxmlElement, property: string) {
  return Number(wmlAttributeValue(wmlChildNamed(node, property)!, 'w'));
}

test('resize limits protect the entire span and keep its grid columns positive', () => {
  const { part, divider } = fixture([225, 100, 60, 800], row(cell(2) + cell(2)));
  expect(validateTreeOp(part, divider(2, -25))).toBeNull();
  expect(validateTreeOp(part, divider(2, -26))).toBe('invalidArgs');
  expect(validateTreeOp(part, divider(2, 59))).toBeNull();
  expect(validateTreeOp(part, divider(2, 60))).toBe('invalidArgs');
});

test('each row constrains only the dividers at the ends of its cells', () => {
  const { part, divider } = fixture(
    [1600, 125, 155, 900],
    row(cell(2) + cell(2)) + row(cell() + cell(2) + cell())
  );
  // The middle cell in the second row spans the moving edge and keeps its width.
  expect(validateTreeOp(part, divider(2, 130))).toBeNull();
  expect(validateTreeOp(part, divider(1, 124))).toBeNull();
  expect(validateTreeOp(part, divider(1, 125))).toBe('invalidArgs');
});

test('a narrow cell can grow continuously and cannot shrink below a handle width', () => {
  const { part, divider } = fixture([110, 1800], row(cell() + cell()));
  expect(validateTreeOp(part, divider(1, 1))).toBeNull();
  expect(validateTreeOp(part, divider(1, -20))).toBeNull();
  expect(validateTreeOp(part, divider(1, -21))).toBe('invalidArgs');
  const tiny = fixture([50, 410], row(cell() + cell()));
  expect(validateTreeOp(tiny.part, tiny.divider(1, -1))).toBe('invalidArgs');
  expect(validateTreeOp(tiny.part, tiny.divider(1, 1))).toBeNull();
});

test('a resize preserves cell controls and updates the preferred width of a trailing gap', () => {
  const control = `<w:sdt><w:sdtPr><w:tag w:val="field"/></w:sdtPr><w:sdtContent>${cell(2)}</w:sdtContent></w:sdt>`;
  const gap = '<w:trPr><w:gridAfter w:val="1"/><w:wAfter w:w="1600" w:type="dxa"/></w:trPr>';
  const { part, divider } = fixture([1100, 125, 1600], row(control + cell()) + row(gap + cell(2)));
  const applied = applyTreeOp(part, divider(2, 75));
  if (!applied.ok) throw new Error(applied.reason);
  const reopened = readOoxmlPart(serializeOoxmlPart(applied.part), options);
  if (!reopened.ok) throw new Error(reopened.reason);
  expect(canonicalOoxmlFingerprint(reopened.part)).toBe(canonicalOoxmlFingerprint(applied.part));
  const table = wmlChildNamed(wmlChildNamed(reopened.part.root, 'body')!, 'tbl')!;
  const [first, second] = table.children.filter((node) => node.kind === 'tableRow');
  const wrapper = wmlChildNamed(first!, 'sdt')!;
  const tc = wmlChildNamed(wmlChildNamed(wrapper, 'sdtContent')!, 'tc')!;
  expect(widthOf(wmlChildNamed(tc, 'tcPr')!, 'tcW')).toBe(1300);
  expect(widthOf(wmlChildNamed(second!, 'trPr')!, 'wAfter')).toBe(1525);
  expect(widthOf(wmlChildNamed(wmlChildNamed(second!, 'tc')!, 'tcPr')!, 'tcW')).toBe(1300);
  expect(wmlAttributeValue(wmlChildNamed(wmlChildNamed(wrapper, 'sdtPr')!, 'tag')!, 'val')).toBe(
    'field'
  );
});

test('a trailing gap must match the missing grid columns exactly', () => {
  for (const count of ['0', '2', '-1', '1e9']) {
    const { part, divider } = fixture(
      [1000, 1200],
      row(`<w:trPr><w:gridAfter w:val="${count}"/></w:trPr>` + cell())
    );
    expect(validateTreeOp(part, divider(1, 30))).toBe('tree-invariant');
  }
});
