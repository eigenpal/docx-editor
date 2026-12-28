import { describe, expect, test } from 'bun:test';
import { applyTreeOp, readOoxmlPart, revisionItemsOf, serializeOoxmlPart } from '../index.ts';
import { planRevisionBatch } from '../store/revision-batch.ts';

// A decision that removes every cell of a grid column removes the column (ECMA-376 Part 1
// §17.4.16). A rejected `w:cellIns` (§17.13.5.2) leaves the other cells as they were before it. An
// accepted `w:cellDel` (§17.13.5.1) keeps the width of the table.

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
let nextId = 1;
const mark = (name: string, extra = '') => `<w:${name} w:id="${nextId++}" w:author="Ada"${extra}/>`;
const cell = (text: string, width: number, pr = '', after = '') =>
  `<w:tc><w:tcPr><w:tcW w:w="${width}" w:type="dxa"/>${pr}${after}</w:tcPr><w:p><w:r><w:t>${text}</w:t></w:r></w:p></w:tc>`;
const row = (cells: string, pr = '') =>
  `<w:tr>${pr ? `<w:trPr>${pr}</w:trPr>` : ''}${cells}</w:tr>`;
const table = (rows: string, widths: number[], change = '') =>
  `<w:tbl><w:tblPr/><w:tblGrid>${widths.map((w) => `<w:gridCol w:w="${w}"/>`).join('')}${change}</w:tblGrid>${rows}</w:tbl>`;
const span = (value: number) => `<w:gridSpan w:val="${value}"/>`;

function resolved(body: string, action: 'accept' | 'reject') {
  const read = readOoxmlPart(
    `<w:document xmlns:w="${W}"><w:body>${body}<w:p/></w:body></w:document>`,
    { name: '/word/document.xml', contentType: 'app/xml' }
  );
  if (!read.ok) throw new Error(read.reason);
  const batch = planRevisionBatch(read.part, action);
  expect(batch.result.skipped).toEqual([]);
  const result = applyTreeOp(read.part, batch.ops[0]!);
  if (!result.ok) throw new Error(result.reason);
  expect(revisionItemsOf(result.part)).toHaveLength(batch.result.remaining);
  return serializeOoxmlPart(result.part);
}

const grid = (xml: string) =>
  [...xml.matchAll(/<w:gridCol w:w="(\d+)"/g)].map((match) => Number(match[1]));
/** Each row as `text:width` or `text:width/span`. */
const shape = (xml: string) =>
  xml.match(/<w:tr>.*?<\/w:tr>/g)!.map((text) =>
    text.match(/<w:tc>.*?<\/w:tc>/g)!.map((tc) => {
      const at = /<w:gridSpan w:val="(\d+)"/.exec(tc)?.[1];
      const width = /<w:tcW [^>]*w:w="(\d+)"/.exec(tc)?.[1];
      return `${/<w:t>(.*?)<\/w:t>/.exec(tc)?.[1]}:${width}${at ? `/${at}` : ''}`;
    })
  );

describe('rejecting an insertion takes whole columns back', () => {
  const gone = (text: string, width: number, pr = '') => cell(text, width, pr, mark('cellIns'));

  test('two columns side by side go together', () => {
    const xml = resolved(
      table(
        row(cell('a', 1000) + gone('x', 2000) + gone('y', 2500) + cell('b', 3000)) +
          row(cell('c', 1000) + gone('x', 2000) + gone('y', 2500) + cell('d', 3000)),
        [1000, 2000, 2500, 3000]
      ),
      'reject'
    );
    expect(grid(xml)).toEqual([1000, 3000]);
    expect(shape(xml)).toEqual([
      ['a:1000', 'b:3000'],
      ['c:1000', 'd:3000'],
    ]);
  });

  test('a merged cell and the cells below it go together', () => {
    const xml = resolved(
      table(
        row(cell('a', 1000) + gone('x', 4500, span(2)) + cell('b', 3000)) +
          row(cell('c', 1000) + gone('x', 2000) + gone('y', 2500) + cell('d', 3000)),
        [1000, 2000, 2500, 3000]
      ),
      'reject'
    );
    expect(grid(xml)).toEqual([1000, 3000]);
    expect(shape(xml)).toEqual([
      ['a:1000', 'b:3000'],
      ['c:1000', 'd:3000'],
    ]);
  });

  test('a cell that stays under a removed merged cell keeps all of its columns', () => {
    const xml = resolved(
      table(
        row(cell('a', 1000) + gone('x', 4500, span(2)) + cell('b', 3000)) +
          row(cell('c', 1000) + gone('x', 2000) + cell('kept', 2500) + cell('d', 3000)),
        [1000, 2000, 2500, 3000]
      ),
      'reject'
    );
    expect(shape(xml)).toEqual([
      ['a:5500/2', 'b:3000'],
      ['c:3000', 'kept:2500', 'd:3000'],
    ]);
  });

  test('a column beside a merged cell leaves the merged cell as it is', () => {
    const xml = resolved(
      table(
        row(cell('wide', 3000, span(2)) + gone('x', 2000)) +
          row(cell('a', 1000) + cell('b', 2000) + gone('x', 2000)),
        [1000, 2000, 2000]
      ),
      'reject'
    );
    expect(grid(xml)).toEqual([1000, 2000]);
    expect(shape(xml)).toEqual([['wide:3000/2'], ['a:1000', 'b:2000']]);
  });

  test('a row that ends before the column does not hold it', () => {
    const xml = resolved(
      table(
        row(cell('a', 1000) + cell('b', 2000) + gone('x', 3000)) + row(cell('short', 1000)),
        [1000, 2000, 3000]
      ),
      'reject'
    );
    expect(grid(xml)).toEqual([1000, 2000]);
    expect(shape(xml)).toEqual([['a:1000', 'b:2000'], ['short:1000']]);
  });

  test('a row that skips the column holds it', () => {
    const xml = resolved(
      table(
        row(cell('a', 1000) + gone('x', 2000)) +
          row(cell('b', 1000), '<w:gridAfter w:val="1"/><w:wAfter w:w="2000" w:type="dxa"/>'),
        [1000, 2000]
      ),
      'reject'
    );
    expect(grid(xml)).toEqual([1000, 2000]);
    expect(shape(xml)).toEqual([['a:3000/2'], ['b:1000']]);
  });

  test('vertical merges beside and in the column stay whole', () => {
    const merged = (value: string) => `<w:vMerge w:val="${value}"/>`;
    const xml = resolved(
      table(
        row(gone('x', 1000, merged('restart')) + cell('a', 2000, merged('restart'))) +
          row(gone('x', 1000, merged('continue')) + cell('b', 2000, merged('continue'))),
        [1000, 2000]
      ),
      'reject'
    );
    expect(shape(xml)).toEqual([['a:2000'], ['b:2000']]);
    expect(xml.match(/<w:vMerge [^>]*>/g)).toEqual([
      '<w:vMerge w:val="restart"/>',
      '<w:vMerge w:val="continue"/>',
    ]);
  });

  test('a row the same decision removes does not hold the column', () => {
    const rowMark = mark('ins');
    const xml = resolved(
      table(
        row(cell('a', 1000) + gone('x', 2000)) +
          row(cell('whole', 1000) + cell('row', 2000), rowMark) +
          row(cell('b', 1000) + gone('x', 2000)),
        [1000, 2000]
      ),
      'reject'
    );
    expect(grid(xml)).toEqual([1000]);
    expect(shape(xml)).toEqual([['a:1000'], ['b:1000']]);
  });

  test('pending shading beside the column does not change what goes', () => {
    const other = `<w:tcPrChange w:id="90" w:author="Grace"><w:tcPr><w:tcW w:w="1000" w:type="dxa"/></w:tcPr></w:tcPrChange>`;
    const body = table(
      row(cell('a', 1000, '<w:shd w:val="clear" w:fill="FF0000"/>', other) + gone('x', 2000)) +
        row(cell('b', 1000) + gone('x', 2000)),
      [1000, 2000]
    );
    const xml = resolved(body, 'reject');
    expect(grid(xml)).toEqual([1000]);
    expect(shape(xml)).toEqual([['a:1000'], ['b:1000']]);
  });

  test('a span no grid column holds does not run past the grid', () => {
    const xml = resolved(
      table(row(cell('a', 1000) + gone('x', 2000, span(2_000_000_000))), [1000, 2000]),
      'reject'
    );
    expect(xml).not.toContain('>x<');
  });
});

describe('accepting a deletion leaves the space of the columns to a neighbour', () => {
  const gone = (text: string, width: number, pr = '') => cell(text, width, pr, mark('cellDel'));

  test('the cell before them, or the first one after them', () => {
    const middle = table(
      row(cell('a', 1000) + gone('x', 2000) + gone('y', 2500) + cell('b', 3000)) +
        row(cell('c', 1000) + gone('x', 2000) + gone('y', 2500) + cell('d', 3000)),
      [1000, 2000, 2500, 3000]
    );
    expect(shape(resolved(middle, 'accept'))).toEqual([
      ['a:5500', 'b:3000'],
      ['c:5500', 'd:3000'],
    ]);
    expect(grid(resolved(middle, 'accept'))).toEqual([5500, 3000]);
    const first = table(
      row(gone('x', 1000) + cell('a', 2000)) + row(gone('y', 1000) + cell('b', 2000)),
      [1000, 2000]
    );
    expect(shape(resolved(first, 'accept'))).toEqual([['a:3000'], ['b:3000']]);
    expect(grid(resolved(first, 'accept'))).toEqual([3000]);
  });

  test('a merged cell beside them', () => {
    const xml = resolved(
      table(
        row(cell('wide', 3000, span(2)) + gone('x', 2000)) +
          row(cell('a', 1000) + cell('b', 2000) + gone('x', 2000)),
        [1000, 2000, 2000]
      ),
      'accept'
    );
    expect(grid(xml)).toEqual([1000, 4000]);
    expect(shape(xml)).toEqual([['wide:5000/2'], ['a:1000', 'b:4000']]);
  });
});

test('a rejected grid change restores its own grid and no neighbour grows', () => {
  const change = `<w:tblGridChange w:id="80"><w:tblGrid><w:gridCol w:w="1500"/><w:gridCol w:w="1500"/></w:tblGrid></w:tblGridChange>`;
  const inserted = () => cell('x', 1000, '', mark('cellIns'));
  const xml = resolved(
    table(
      row(cell('a', 1000) + inserted() + cell('b', 1000)) +
        row(cell('c', 1000) + inserted() + cell('d', 1000)),
      [1000, 1000, 1000],
      change
    ),
    'reject'
  );
  expect(grid(xml)).toHaveLength(2);
  expect(shape(xml)).toEqual([
    ['a:1000', 'b:1000'],
    ['c:1000', 'd:1000'],
  ]);
});
