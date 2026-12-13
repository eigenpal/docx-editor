import { expect, test } from 'bun:test';
import { readOoxmlPart, serializeOoxmlPart } from '@docx-editor.dev/core/store';
import { caretAt } from '../semantic-interaction.ts';
import {
  createFixedMeasurer,
  createLayoutSession,
  layoutSemanticDocument,
} from '../semantic-layout.ts';

const record = '<w:lastRenderedPageBreak/>';
const next = (run: string) => `<w:p><w:r>${run}<w:t>Next</w:t></w:r></w:p>`;
const text = '<w:p><w:r><w:t>Line</w:t></w:r></w:p>';
const table = (first: string) =>
  '<w:tbl><w:tblGrid><w:gridCol w:w="3000"/></w:tblGrid>' +
  `<w:tr><w:tc>${first}</w:tc></w:tr></w:tbl>`;
const measurer = createFixedMeasurer(5, 12);
function read(content: string) {
  const part = readOoxmlPart(
    '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">' +
      `<w:body>${text}${text}${content}</w:body></w:document>`,
    { name: '/word/document.xml', contentType: 'application/xml' }
  );
  if (!part.ok) throw Error(part.reason);
  return part.part;
}
const options = (bodyHeight = 26, bottom = 16) => ({
  measurer,
  geometry: {
    width: 220,
    height: bodyHeight + 10 + bottom,
    margin: { top: 10, left: 10, right: 10, bottom },
  },
});

test.each([false, true])(
  'a bare mark stays selectable at the margin before recorded text (table=%s)',
  (inTable) => {
    const source = read('<w:p/>' + (inTable ? table(next(record)) : next(record)));
    const xml = serializeOoxmlPart(source);
    const layout = layoutSemanticDocument(source, 1, options());
    expect(layout.pages).toHaveLength(2);
    const [first, second] = layout.pages;
    const mark = first!.fragments[2];
    if (mark?.kind !== 'paragraph') throw Error('Expected the trailing mark on the first page');
    expect(mark.outOfFlow).toBe(true);
    expect(mark.box.y).toBeCloseTo(first!.fragments[1]!.box.y + first!.fragments[1]!.box.height);
    const caret = caretAt(layout, { paragraphId: mark.paragraphId, offset: 0 });
    expect(caret?.pageIndex).toBe(0);
    expect(caret?.height).toBeGreaterThan(0);
    expect(second!.fragments[0]!.kind).toBe(inTable ? 'table' : 'paragraph');
    expect(second!.fragments[0]!.box.y).toBe(0);
    expect(serializeOoxmlPart(source)).toBe(xml);
  }
);

test('a saved position never forces a break or puts a caret off the sheet', () => {
  const source = read('<w:p/>' + next(record));
  expect(layoutSemanticDocument(source, 1, options(100)).pages).toHaveLength(1);
  expect(layoutSemanticDocument(source, 1, options(26, 0)).pages[0]!.fragments).toHaveLength(2);
});

test.each([
  ['no record', '<w:p/>', next('')],
  [
    'explicit page start',
    '<w:p/>',
    next(record).replace('<w:p>', '<w:p><w:pPr><w:pageBreakBefore/></w:pPr>'),
  ],
  ['record after text', '<w:p/>', next('<w:t>A</w:t>' + record)],
  ['record before a line break', '<w:p/>', next(record + '<w:br/>')],
  ['empty text run', '<w:p><w:r><w:t/></w:r></w:p>', next(record)],
  [
    'hanging indent',
    '<w:p><w:pPr><w:ind w:left="720" w:hanging="360"/></w:pPr></w:p>',
    next(record),
  ],
  [
    'shaded paragraph',
    '<w:p><w:pPr><w:shd w:val="clear" w:fill="CCCCCC"/></w:pPr></w:p>',
    next(record),
  ],
  ['space', '<w:p><w:r><w:t xml:space="preserve"> </w:t></w:r></w:p>', next(record)],
])('keeps the normal fit rule for %s', (_, mark, following) => {
  const layout = layoutSemanticDocument(read(mark + following), 1, options());
  expect(layout.pages[0]!.fragments).toHaveLength(2);
  expect(layout.pages[1]!.fragments[0]!.kind).toBe('paragraph');
});

test.each([false, true])(
  'reconsiders the preceding mark when the next run changes (table=%s)',
  (inTable) => {
    const session = createLayoutSession();
    for (const [revision, run] of ['', record, record + '<w:br/>', record, ''].entries()) {
      const source = read('<w:p/>' + (inTable ? table(next(run)) : next(run)));
      const warm = layoutSemanticDocument(source, revision, { ...options(), session });
      expect(warm.pages).toEqual(layoutSemanticDocument(source, revision, options()).pages);
    }
  }
);

test('typing into the empty paragraph moves its caret and text to the next page', () => {
  const session = createLayoutSession();
  const first = layoutSemanticDocument(read('<w:p/>' + next(record)), 1, { ...options(), session });
  const mark = first.pages[0]!.fragments[2]!;
  if (mark.kind !== 'paragraph') throw Error('Expected the trailing mark');
  const changed = read('<w:p><w:r><w:t>Typed</w:t></w:r></w:p>' + next(record));
  const result = layoutSemanticDocument(changed, 2, { ...options(), session });
  expect(result.pages).toEqual(layoutSemanticDocument(changed, 2, options()).pages);
  expect(caretAt(result, { paragraphId: mark.paragraphId, offset: 5 })?.pageIndex).toBe(1);
  const typed = result.pages[1]!.fragments[0]!;
  if (typed.kind !== 'paragraph') throw Error('Expected the edited paragraph');
  expect(typed.lines[0]!.spans[0]!.text).toBe('Typed');
});
