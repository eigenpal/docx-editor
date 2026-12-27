import { describe, expect, test } from 'bun:test';
import {
  applyTreeOp,
  readOoxmlPart,
  revisionItemsOf,
  reviewItemKey,
  serializeOoxmlPart,
} from '../index.ts';
import { planRevisionBatch } from '../store/revision-batch.ts';

const FIRST = '2026-03-01T10:00:00Z';
const LATER = '2026-05-01T10:00:00Z';
let nextId = 1;
const run = (text: string) => `<w:r><w:t xml:space="preserve">${text}</w:t></w:r>`;
const ins = (author: string, date: string, text: string) =>
  `<w:ins w:id="${nextId++}" w:author="${author}" w:date="${date}">${run(text)}</w:ins>`;
const del = (author: string, date: string, text: string) =>
  `<w:del w:id="${nextId++}" w:author="${author}" w:date="${date}"><w:r><w:delText xml:space="preserve">${text}</w:delText></w:r></w:del>`;
const mark = (kind: 'ins' | 'del', author: string, date: string) =>
  `<w:rPr><w:${kind} w:id="${nextId++}" w:author="${author}" w:date="${date}"/></w:rPr>`;
const paragraph = (body: string, properties = '') =>
  `<w:p><w:pPr>${properties}</w:pPr>${body}</w:p>`;
const alignment = (author: string, date: string, value: string) =>
  `<w:jc w:val="${value}"/><w:pPrChange w:id="${nextId++}" w:author="${author}" w:date="${date}"><w:pPr/></w:pPrChange>`;

function part(...paragraphs: string[]) {
  const result = readOoxmlPart(
    `<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${paragraphs.join('')}</w:body></w:document>`,
    { name: '/word/document.xml', contentType: 'app/xml' }
  );
  if (!result.ok) throw new Error(result.reason);
  return result.part;
}

describe('edits joined through a tracked paragraph mark', () => {
  test('one decision for text, mark and the next leading insertion months apart', () => {
    const items = revisionItemsOf(
      part(
        paragraph(run('one ') + ins('Ada', FIRST, 'two'), mark('ins', 'Ada', FIRST)),
        paragraph(ins('Ada', LATER, 'three') + run(' four'))
      )
    );
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({ revisionKind: 'insert', text: 'two\nthree' });
  });

  test('one decision when the text before the mark has another date', () => {
    const items = revisionItemsOf(
      part(
        paragraph(run('one ') + ins('Ada', LATER, 'two'), mark('ins', 'Ada', FIRST)),
        paragraph(run('x'))
      )
    );
    expect(items.map((item) => item.revisionKind)).toEqual(['insert']);
  });

  test('one decision for a deleted mark and the next leading deletion months apart', () => {
    const items = revisionItemsOf(
      part(
        paragraph(run('one ') + del('Ada', FIRST, 'two'), mark('del', 'Ada', FIRST)),
        paragraph(del('Ada', LATER, 'three') + run(' four'))
      )
    );
    expect(items.map((item) => item.revisionKind)).toEqual(['delete']);
  });

  test('another author still separates the edits', () => {
    const items = revisionItemsOf(
      part(
        paragraph(run('one ') + ins('Ada', FIRST, 'two'), mark('ins', 'Ada', FIRST)),
        paragraph(ins('Grace', FIRST, 'three') + run(' four'))
      )
    );
    expect(items.map((item) => item.author)).toEqual(['Ada', 'Grace']);
  });

  test('an untracked mark still separates the edits', () => {
    const items = revisionItemsOf(
      part(paragraph(run('one ') + ins('Ada', FIRST, 'two')), paragraph(ins('Ada', FIRST, 'three')))
    );
    expect(items).toHaveLength(2);
  });
});

describe('changes beside a tracked table', () => {
  const cell = (content: string) => `<w:tc>${content}</w:tc>`;
  const trackedRow = (cells: string, kind: 'ins' | 'del') =>
    `<w:tr><w:trPr><w:${kind} w:id="${nextId++}" w:author="Ada"/></w:trPr>${cells}</w:tr>`;
  const row = (label: string, kind: 'ins' | 'del') => trackedRow(cell(paragraph(run(label))), kind);
  const table = (rows: string) =>
    '<w:tbl><w:tblPr/><w:tblGrid><w:gridCol w:w="4000"/></w:tblGrid>' + rows + '</w:tbl>';
  const field = (result: string) =>
    '<w:r><w:fldChar w:fldCharType="begin"/></w:r>' +
    '<w:r><w:instrText xml:space="preserve"> PAGE </w:instrText></w:r>' +
    '<w:r><w:fldChar w:fldCharType="separate"/></w:r>' +
    result +
    '<w:r><w:fldChar w:fldCharType="end"/></w:r>';
  const control = (content: string, properties = '<w:lock w:val="sdtContentLocked"/>') =>
    `<w:sdt><w:sdtPr><w:id w:val="1000"/>${properties}</w:sdtPr>` +
    `<w:sdtContent>${content}</w:sdtContent></w:sdt>`;

  test('a change after the field end can still join the mark and the table', () => {
    const source = part(
      paragraph(
        field(ins('Ada', FIRST, '1')) + ins('Ada', FIRST, 'Suffix'),
        mark('ins', 'Ada', FIRST)
      ),
      table(row('Cell', 'ins')),
      paragraph(run('After'))
    );
    expect(revisionItemsOf(source).map((item) => item.text)).toEqual(['1', 'Suffix\nCell']);
  });

  test('the mark before an unchanged field start stays separate from the result', () => {
    const source = part(
      table(row('Cell', 'ins')),
      paragraph(ins('Ada', FIRST, 'Suffix'), mark('ins', 'Ada', FIRST)),
      paragraph(field(ins('Ada', FIRST, '1')))
    );
    expect(revisionItemsOf(source).map((item) => item.text)).toEqual(['Cell\nSuffix\n', '1']);
  });

  test('an unlocked inline control in a cell permits a table decision with the next text', () => {
    const source = part(
      table(trackedRow(cell(paragraph(control(run('Cell'), ''))), 'ins')),
      paragraph(ins('Ada', FIRST, 'After'))
    );
    expect(revisionItemsOf(source).map((item) => item.text)).toEqual(['Cell\nAfter']);
  });

  for (const kind of ['ins', 'del'] as const) {
    const change = kind === 'ins' ? ins : del;
    const remove = kind === 'ins' ? 'reject' : 'accept';
    test(`${remove} the table and its mark without changing the preceding field result`, () => {
      const source = part(
        paragraph(run('A') + field(change('Ada', FIRST, '1')), mark(kind, 'Ada', FIRST)),
        table(row('Cell', kind)),
        paragraph(run('After'))
      );
      const items = revisionItemsOf(source);
      const decision = items.find((item) => item.structuralChanges)!;
      expect(decision.addresses).toHaveLength(2);
      const plan = planRevisionBatch(source, remove, [reviewItemKey(decision)]);
      expect(plan.result.skipped).toEqual([]);
      expect(plan.ops).toHaveLength(1);
      const result = applyTreeOp(source, plan.ops[0]!);
      if (!result.ok) throw new Error(result.reason);
      const xml = serializeOoxmlPart(result.part);
      expect(xml).toContain('PAGE');
      expect(xml).toContain('After');
      expect(xml).not.toContain('Cell');
      expect(revisionItemsOf(result.part).map((item) => item.text)).toEqual(['1']);
    });

    for (const side of ['before', 'after'])
      for (const position of ['first', 'last'])
        test(`${remove} a table with a locked ${position} change ${side} it`, () => {
          const locked =
            kind === 'ins' ? run('Protected') : '<w:r><w:delText>Protected</w:delText></w:r>';
          const guarded = `<w:${kind} w:id="${nextId++}" w:author="Ada">${control(locked)}</w:${kind}>`;
          const plain = change('Ada', FIRST, 'Plain');
          const changes = position === 'first' ? guarded + plain : plain + guarded;
          const rows = table(row('Cell', kind));
          const source =
            side === 'before'
              ? part(paragraph(changes, mark(kind, 'Ada', FIRST)), rows, paragraph(''))
              : part(paragraph(''), rows, paragraph(changes));
          const decision = revisionItemsOf(source).find((item) => item.structuralChanges)!;
          const plan = planRevisionBatch(source, remove, [reviewItemKey(decision)]);
          expect(plan.result.skipped).toEqual([]);
          expect(plan.ops).toHaveLength(1);
          const result = applyTreeOp(source, plan.ops[0]!);
          if (!result.ok) throw new Error(result.reason);
          const xml = serializeOoxmlPart(result.part);
          expect(xml).not.toContain('Cell');
          expect(xml).toContain('Protected');
          expect(xml).toContain('Plain');
          expect(xml).toContain('sdtContentLocked');
        });

    const text = run('Protected');
    const nested = table(`<w:tr>${cell(paragraph(text))}</w:tr>`);
    const protectedRow = {
      'locked row': () => control(row('Protected', kind)),
      'locked cell': () => trackedRow(control(cell(paragraph(text))), kind),
      'locked paragraph': () => trackedRow(cell(control(paragraph(text))), kind),
      'locked run': () => trackedRow(cell(paragraph(control(text))), kind),
      'bound run': () =>
        trackedRow(
          cell(
            paragraph(
              control(
                text,
                '<w:dataBinding w:xpath="/entry" w:storeItemID="{00000000-0000-0000-0000-000000000001}"/>'
              )
            )
          ),
          kind
        ),
      'retained nested table': () =>
        trackedRow(cell(paragraph(run('Start')) + nested + paragraph(run('End'))), kind),
    };
    for (const [label, create] of Object.entries(protectedRow))
      for (const position of ['first', 'last'])
        test(`${remove} text after a table with a ${label} in the ${position} row`, () => {
          const plain = row('Plain', kind);
          const protectedPart = create();
          const source = part(
            paragraph(''),
            table(position === 'first' ? protectedPart + plain : plain + protectedPart),
            paragraph(change('Ada', FIRST, 'After'))
          );
          const items = revisionItemsOf(source);
          expect(items).toHaveLength(2);
          const plan = planRevisionBatch(source, remove, [reviewItemKey(items[1]!)]);
          expect(plan.result.skipped).toEqual([]);
          expect(plan.ops).toHaveLength(1);
          const result = applyTreeOp(source, plan.ops[0]!);
          if (!result.ok) throw new Error(result.reason);
          const xml = serializeOoxmlPart(result.part);
          expect(xml).not.toContain('After');
          expect(xml).toContain('Plain');
          expect(xml).toContain('Protected');
          expect(revisionItemsOf(result.part)[0]!.addresses).toHaveLength(2);
        });
  }
});

describe('paragraph-property changes on consecutive paragraphs', () => {
  test('one decision for the same change by one author, whatever the dates', () => {
    const items = revisionItemsOf(
      part(
        paragraph(run('one'), alignment('Ada', FIRST, 'center')),
        paragraph(run('two'), alignment('Ada', LATER, 'center')),
        paragraph(run('three'), alignment('Ada', FIRST, 'center'))
      )
    );
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({ revisionKind: 'format', formattingKind: 'pPrChange' });
    expect(items[0]!.ranges).toHaveLength(3);
    expect(items[0]!.addresses).toHaveLength(3);
  });

  for (const [name, second] of [
    ['another author', paragraph(run('two'), alignment('Grace', FIRST, 'center'))],
    ['another value', paragraph(run('two'), alignment('Ada', FIRST, 'right'))],
  ] as const) {
    test(`${name} keeps two decisions`, () => {
      const items = revisionItemsOf(
        part(paragraph(run('one'), alignment('Ada', FIRST, 'center')), second)
      );
      expect(items).toHaveLength(2);
    });
  }

  test('a paragraph between them keeps two decisions', () => {
    const items = revisionItemsOf(
      part(
        paragraph(run('one'), alignment('Ada', FIRST, 'center')),
        paragraph(run('between')),
        paragraph(run('two'), alignment('Ada', FIRST, 'center'))
      )
    );
    expect(items).toHaveLength(2);
  });

  for (const action of ['accept', 'reject'] as const) {
    test(`${action} of the joined decision resolves every paragraph`, () => {
      const source = part(
        paragraph(run('one'), alignment('Ada', FIRST, 'center')),
        paragraph(run('two'), alignment('Ada', LATER, 'center'))
      );
      const [item] = revisionItemsOf(source);
      const plan = planRevisionBatch(source, action, [reviewItemKey(item!)]);
      expect(plan.result.resolved).toHaveLength(1);
      expect(plan.ops).toHaveLength(1);
      const applied = applyTreeOp(source, plan.ops[0]!);
      if (!applied.ok) throw new Error(applied.reason);
      const xml = serializeOoxmlPart(applied.part);
      expect(xml).not.toContain('pPrChange');
      expect(xml.split('w:val="center"').length - 1).toBe(action === 'accept' ? 2 : 0);
    });
  }
});
