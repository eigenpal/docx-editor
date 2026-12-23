// Count reads of the actual story order. Keep its identity and restore
// every fixture slot even when a check fails. No counters ship in the editor.
import { expect, spyOn } from 'bun:test';
import { createDocxEditor } from '../../packages/core/src/editor/docx-editor.ts';
import { docx } from '../../packages/core/src/editor/__tests__/paginated-surface-fixtures.ts';
import { storyParagraphOrder } from '../../packages/core/src/editor/surface-scope.ts';
import { indexPositions } from '../../packages/core/src/layout/document-order.ts';
import { checked, editorFrameLocations } from './action-evidence.ts';
import { reads as registry } from './read-registry.ts';
import * as tocs from '../../packages/core/src/store/package/toc-detect.ts';

// A w:fldSimple (CT_SimpleField, ECMA-376 Part 1 §17.16.19) holds a
// SEQ field (§17.16.5.56) after the first two characters of its w:p
// (CT_P, §17.3.1.22). Selecting the paragraph need not touch the field.
export function checkSelectionFields(size: number) {
  const plain = '<w:p><w:r><w:t>abc</w:t></w:r></w:p>';
  const last =
    '<w:p><w:r><w:t>xy</w:t></w:r><w:fldSimple w:instr=" SEQ Figure "><w:r><w:t>1</w:t></w:r></w:fldSimple></w:p>';
  const container = document.body.appendChild(document.createElement('div'));
  const editor = createDocxEditor({ container, document: docx(plain.repeat(size - 1) + last) });
  const surface = editor.surface!;
  const ids = storyParagraphOrder(surface.session, { kind: 'body' });
  const originals = [...ids];
  let reads = 0;
  let caller: string | undefined;
  let reader: string | undefined;
  const guard = spyOn(tocs, 'inBodyToc');
  try {
    expect(ids).toHaveLength(size);
    for (let i = 0; i < size; i++) {
      Object.defineProperty(ids, i, {
        configurable: true,
        enumerable: true,
        get() {
          reads++;
          if (reads === 1 || reads === 2) {
            const stack = new Error().stack;
            caller = stack?.match(/packages\/core\/src\/editor\/surface-field-update\.ts:\d+/)?.[0];
            reader = editorFrameLocations(stack)[0];
          }
          return originals[i]!;
        },
      });
    }
    const move = (a: number, b: number, end = 1) => {
      surface.setSelection({
        anchor: { paragraphId: originals[a]!, offset: 1 },
        head: { paragraphId: originals[b]!, offset: end },
      });
    };
    const check = (expected: boolean, limit: number, tocLimit = limit) => {
      reads = 0;
      caller = undefined;
      guard.mockClear();
      expect(surface.fieldUpdateState().atSelection).toBe(expected);
      if (reads > limit)
        throw new Error(
          'editor.selectionFields read ' +
            reads +
            ' story positions (limit ' +
            limit +
            ') at ' +
            (caller ?? registry['editor.selectionFields'].owner)
        );
      expect(reads).toBeLessThanOrEqual(limit);
      expect(guard.mock.calls.length).toBeLessThanOrEqual(tocLimit);
    };
    // Build the position map before counting. A fresh copy inside the
    // action must still exceed the exact number of selected paragraphs.
    indexPositions(ids);
    move(0, size - 5);
    check(false, size - 4, 0);
    expect(reads).toBe(size - 4);
    check(false, 0);
    move(size - 3, size - 2);
    check(false, 2, 0);
    check(false, 0);
    move(0, size - 2);
    check(false, size - 3, 0);
    check(false, 0);
    move(size - 2, 1);
    check(false, 0);
    move(0, size - 1);
    check(false, 1);
    move(0, size - 1, 2);
    check(true, 1);
    expect(guard.mock.calls.length).toBe(1);
    const previous = reads;
    expect(ids[1]).toBe(originals[1]);
    expect(reads).toBe(previous + 1);
    // The limits above cover only the direct query. A snapshot must give the same
    // answer, but it also derives other state that can read the whole selection.
    // Report its reads separately. They have no limit here.
    reads = 0;
    reader = undefined;
    expect(editor.snapshot().fieldUpdate?.atSelection).toBe(true);
    if (reads > 1 && size === 1024 && process.env.npm_lifecycle_event === 'check:reads')
      console.warn(
        `[advisory] first snapshot after selecting ${size} paragraphs · ${reads} story position reads, including ${reader}. The direct field query reads at most 1. This check sets no limit for a snapshot.`
      );
    move(0, size - 2);
    expect(editor.snapshot().fieldUpdate?.atSelection).toBe(false);
    checked('selection-fields-' + size, ['read:snapshot']);
  } finally {
    guard.mockRestore();
    for (let i = 0; i < originals.length; i++)
      Object.defineProperty(ids, i, {
        configurable: true,
        enumerable: true,
        writable: true,
        value: originals[i],
      });
    editor.destroy();
    container.remove();
  }
}
