import { TreeDocumentStore } from '../../store/store/tree-store.ts';
import { expect, test } from 'bun:test';
import { collectDocumentFonts } from '../../binding/document-catalog.ts';
import { documentFontSubstitutionPlan } from '../../layout/document-font-substitution.ts';
import { bodyOf, buildPackage } from '../../store/__tests__/clipboard-fragment-fixtures.ts';
import {
  budgetedNoteScanMemoStats,
  collectNoteReferences,
  createNoteReferenceScanBudget,
} from '../../store/package/note-references.ts';
import { knownOpeningRow, openingRow, OPENING_ROW_LIMIT } from '../../store/package/opening-row.ts';
import { W14_NAMESPACE_URI } from '../../store/package/ooxml-shared.ts';
import { usedParaIds } from '../../store/package/para-id.ts';
import { bodyBlockWeight } from '../surface-progressive-open.ts';

const run = (name: string, text: string) =>
  `<w:r><w:rPr><w:rFonts w:ascii="${name}"/></w:rPr><w:t>${text}</w:t></w:r>`;
const cell = (content: string) => `<w:tc><w:p>${content}</w:p></w:tc>`;

function sample(cells: string, tail = '') {
  const pkg = buildPackage(
    `<w:tbl xmlns:w14="${W14_NAMESPACE_URI}"><w:tr>${cells}</w:tr></w:tbl>${tail}`
  );
  const part = pkg.parts.get(pkg.mainDocumentPart)!;
  const table = bodyOf(part).children[0]!;
  if (table.kind !== 'table') throw new Error('Missing table');
  const row = table.children.find((child) => child.kind === 'tableRow');
  if (!row || row.kind !== 'tableRow') throw new Error('Missing row');
  const view = {
    currentPackage: () => pkg,
    stylesRoot: () => null,
    documentThemeFonts: () => ({ major: null, minor: null }),
  };
  return { part, table, row, view };
}

test('the script scan supplies one row to the picker, opening steps and paragraph ids', () => {
  const cells =
    '<w:tc w14:paraId="123456ab"><w:p w14:paraId="0000000e">' +
    run('Sample Face', 'A😀') +
    run('sample face', '123') +
    '</w:p></w:tc><w:tc><w:p w14:paraId="ffffffff"/></w:tc>';
  const { part, table, row, view } = sample(cells);
  const slow = sample(cells);
  expect(knownOpeningRow(row)).toBeUndefined();
  const plan = documentFontSubstitutionPlan(view, ['Sample Face']);
  expect(plan.fallbacks.has('sample face')).toBe(true);
  const summary = knownOpeningRow(row);
  expect(summary).toBeTruthy();
  expect(summary?.fontVisits).toBe(13);
  expect(summary?.textLength).toBe(6);
  expect(bodyBlockWeight(table)).toBe(bodyBlockWeight(slow.table));
  expect(collectDocumentFonts([part.root])).toEqual(['Sample Face']);
  expect(collectDocumentFonts([part.root])).toEqual(collectDocumentFonts([slow.part.root]));
  expect([...usedParaIds(part.root)]).toEqual(['123456AB', '0000000E']);
  expect(openingRow(row)).toBe(summary);
  const changed = sample(cell(run('Replacement', 'B')));
  expect(changed.row.id).toBe(row.id);
  expect(knownOpeningRow(changed.row)).toBeUndefined();
  expect(openingRow(changed.row)?.textLength).toBe(1);
  expect(collectDocumentFonts([changed.part.root])).toEqual(['Replacement']);
});

test('a note-free row saves layout work without changing the charge for a later scan', () => {
  const plain = cell(run('Sample', 'Body'));
  const ref = '<w:r><w:footnoteReference w:id="7"/></w:r>';
  for (const tail of ['', `<w:p>${ref}</w:p>`]) {
    const { part, row } = sample(plain, tail);
    expect(openingRow(row)?.hasNote).toBe(false);
    expect(collectNoteReferences(part).map((hit) => hit.noteId)).toEqual(tail ? [7] : []);
    const repeated = collectNoteReferences(part);
    expect(collectNoteReferences(part)).toBe(repeated);
    for (const limit of [1, 5, 8, 20]) {
      const warm = createNoteReferenceScanBudget(limit);
      const cold = createNoteReferenceScanBudget(limit);
      expect(collectNoteReferences(part, { budget: warm })).toEqual(
        collectNoteReferences(sample(plain, tail).part, { budget: cold })
      );
      expect(warm).toEqual(cold);
    }
  }
  const edited = sample(cell(ref));
  expect(openingRow(edited.row)?.hasNote).toBe(true);
  expect(collectNoteReferences(edited.part).map((hit) => hit.noteId)).toEqual([7]);
});

test('nested, oversized and symbol rows retain their independent walks', () => {
  for (const content of [
    '<w:tc><w:tbl><w:tr><w:tc><w:p/></w:tc></w:tr></w:tbl><w:p/></w:tc>',
    cell('<w:r><w:sym w:font="Sample" w:char="002A"/></w:r>'),
    '<w:tc>' + '<w:p/>'.repeat(OPENING_ROW_LIMIT) + '</w:tc>',
  ]) {
    const { row, part, table } = sample(content + cell(run('Last', 'tail')));
    expect(openingRow(row)).toBeNull();
    expect(collectDocumentFonts([part.root])).toEqual(['Last']);
    expect(bodyBlockWeight(table)).toBe(5);
  }
});

test('ordinary typing keeps the uncharged note result inside and after a table', () => {
  const { part, row } = sample(
    cell(run('Body', 'Cell')),
    '<w:p><w:r><w:t>After</w:t></w:r></w:p>' +
      '<w:p><w:r><w:t>Note</w:t><w:footnoteReference w:id="9"/></w:r></w:p>'
  );
  const store = new TreeDocumentStore(part);
  expect(openingRow(row)?.hasNote).toBe(false);
  const body = bodyOf(part);
  const first = collectNoteReferences(store.part);
  expect(first.map((hit) => hit.noteId)).toEqual([9]);
  const insert = (paragraphId: string) => {
    expect(
      store.transact((tx) => {
        tx.apply({ op: 'insertText', paragraphId, offset: 1, text: 'XY' });
      }).ok
    ).toBe(true);
  };
  for (const paragraph of [body.children[1]!, row.children[0]!.children[0]!]) {
    insert(paragraph.id);
    const before = budgetedNoteScanMemoStats.budgetFreeRootReuses;
    expect(collectNoteReferences(store.part)).toEqual(first);
    expect(budgetedNoteScanMemoStats.budgetFreeRootReuses).toBe(before + 1);
  }
  insert(body.children[2]!.id);
  expect(collectNoteReferences(store.part)[0]!.atomOffset).toBe(first[0]!.atomOffset + 2);
  const warm = createNoteReferenceScanBudget();
  const cold = createNoteReferenceScanBudget();
  expect(collectNoteReferences(store.part, { budget: warm })).toEqual(
    collectNoteReferences(structuredClone(store.part), { budget: cold })
  );
  expect(warm).toEqual(cold);
});
