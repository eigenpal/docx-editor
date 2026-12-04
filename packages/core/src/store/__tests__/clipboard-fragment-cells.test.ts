// A rich paste over a cell rectangle (`FragmentPasteInput.cells`; `w:tc`, ECMA-376 Part 1
// §17.4.65): each target takes the fragment paragraph of its row as runs, in one transaction,
// and the copies share the fragment insert budget.

import { describe, expect, test } from 'bun:test';
import { writeOoxmlPackage } from '../package/ooxml-package.ts';
import { paragraphTextOf } from '../store/tree-ops.ts';
import {
  bodyOf,
  buildPackage,
  openStore,
  paragraphIdsUnder,
} from './clipboard-fragment-fixtures.ts';

const p = (text: string) => `<w:p><w:r><w:t>${text}</w:t></w:r></w:p>`;

function hostStore() {
  const target = buildPackage(p('C1') + p('C2') + p('C3'));
  const store = openStore(target);
  const ids = paragraphIdsUnder(bodyOf(store.currentPackage().parts.get(target.mainDocumentPart)!));
  return { store, ids, main: target.mainDocumentPart };
}

const texts = (
  store: ReturnType<typeof hostStore>['store'],
  main: string,
  ids: readonly string[]
) => ids.map((id) => paragraphTextOf(store.currentPackage().parts.get(main)!, id));

describe('fragment paste into cells', () => {
  test('each target takes the paragraph of its row, repeating, in one undo step', () => {
    const { store, ids, main } = hostStore();
    const fragment = writeOoxmlPackage(buildPackage(p('R1') + p('R2')));
    const pasted = store.applyFragmentPaste(
      { kind: 'body' },
      {
        paragraphId: ids[0]!,
        offset: 0,
        fragmentBytes: fragment,
        lastMarkCovered: false,
        cells: [
          { paragraphId: ids[0]!, offset: 0, row: 0 },
          { paragraphId: ids[1]!, offset: 2, row: 1 },
          { paragraphId: ids[2]!, offset: 0, row: 2 },
        ],
      }
    );
    expect(pasted.ok).toBe(true);
    expect(texts(store, main, ids)).toEqual(['R1C1', 'C2R2', 'R1C3']);
    expect(store.undo()).toBeTruthy();
    expect(texts(store, main, ids)).toEqual(['C1', 'C2', 'C3']);
  });

  test('a fragment with a table refuses and changes nothing', () => {
    const { store, ids, main } = hostStore();
    const table =
      '<w:tbl><w:tblGrid><w:gridCol w:w="2000"/></w:tblGrid><w:tr><w:tc>' +
      p('T') +
      '</w:tc></w:tr></w:tbl>';
    const pasted = store.applyFragmentPaste(
      { kind: 'body' },
      {
        paragraphId: ids[0]!,
        offset: 0,
        fragmentBytes: writeOoxmlPackage(buildPackage(table + p('x'))),
        lastMarkCovered: false,
        cells: [{ paragraphId: ids[0]!, offset: 0, row: 0 }],
      }
    );
    expect(pasted.ok).toBe(false);
    if (!pasted.ok) expect(pasted.detail).toBe('fragment-cells:blocks');
    expect(texts(store, main, ids)).toEqual(['C1', 'C2', 'C3']);
  });

  test('copies past the insert budget refuse and change nothing', () => {
    const { store, ids, main } = hostStore();
    // About 180,000 nodes in one paragraph: within the budget once, past it three times.
    const runs = Array.from({ length: 60_000 }, () => '<w:r><w:t>a</w:t></w:r>').join('');
    const pasted = store.applyFragmentPaste(
      { kind: 'body' },
      {
        paragraphId: ids[0]!,
        offset: 0,
        fragmentBytes: writeOoxmlPackage(buildPackage(`<w:p>${runs}</w:p>`)),
        lastMarkCovered: false,
        cells: ids.map((paragraphId) => ({ paragraphId, offset: 0, row: 0 })),
      }
    );
    expect(pasted.ok).toBe(false);
    if (!pasted.ok) expect(pasted.detail).toBe('fragment-over-budget');
    expect(texts(store, main, ids)).toEqual(['C1', 'C2', 'C3']);
  });
});
