// The Vue twin of `packages/react/test/delete-cells-dialog.test.tsx`: Backspace over a block
// of selected cells opens the Delete cells dialog, OK deletes the chosen rows or columns,
// Escape changes nothing, and `popups.deleteCells: false` leaves Backspace to clear the cells.

import './dom-setup.ts';

import { afterEach, describe, expect, test } from 'bun:test';
import { createApp, h } from 'vue';
import type { Editor } from '@docx-editor.dev/core/contracts/editor';
import type { DocxEditorInstance } from '@docx-editor.dev/core/editor';
import { DocxEditorRoot } from '../src/editor/DocxEditorRoot';
import { DocxEditorViewport } from '../src/editor/DocxEditorViewport';
import { DocxEditorContent } from '../src/editor/DocxEditorContent';
import { docx, flush } from './helpers/fixtures.ts';

const p = (text: string) => `<w:p><w:r><w:t>${text}</w:t></w:r></w:p>`;
const row = (r: number) => `<w:tr><w:tc>${p(`R${r}C1`)}</w:tc><w:tc>${p(`R${r}C2`)}</w:tc></w:tr>`;
// A last row with one cell across both columns: the first column cannot shift up over it.
const WIDE_ROW = `<w:tr><w:tc><w:tcPr><w:gridSpan w:val="2"/></w:tcPr>${p('Wide')}</w:tc></w:tr>`;
const source = (extraRows = '') =>
  docx(
    '<w:tbl><w:tblGrid><w:gridCol w:w="3000"/><w:gridCol w:w="3000"/></w:tblGrid>' +
      `${row(1)}${row(2)}${row(3)}${extraRows}</w:tbl>${p('After')}`
  );

const unmounts: (() => void)[] = [];
afterEach(() => unmounts.splice(0).forEach((unmount) => unmount()));

async function mount(popups?: { deleteCells?: false }, extraRows = '') {
  const container = document.createElement('div');
  document.body.appendChild(container);
  const ready: DocxEditorInstance[] = [];
  const app = createApp({
    render: () =>
      h(
        DocxEditorRoot,
        {
          document: source(extraRows),
          ...(popups ? { popups } : {}),
          onReady: (editor: Editor) => {
            ready.push(editor as DocxEditorInstance);
          },
        },
        {
          default: () => h(DocxEditorViewport, null, { default: () => [h(DocxEditorContent)] }),
        }
      ),
  });
  app.mount(container);
  unmounts.push(() => {
    app.unmount();
    container.remove();
  });
  await flush();
  const editor = () => ready.at(-1)!;
  const surface = editor().surface!;
  const [r1c1, , r2c1] = surface.session.paragraphIds();
  surface.setSelection({
    anchor: { paragraphId: r1c1!, offset: 1 },
    head: { paragraphId: r2c1!, offset: 1 },
  });
  await flush();
  container
    .querySelector('.docx-pages')!
    .dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Backspace', bubbles: true, cancelable: true })
    );
  await flush();
  const dialog = () =>
    document.querySelector<HTMLDialogElement>('[data-docx-dialog="deleteCells"]');
  return { editor, dialog };
}

describe('Delete cells dialog (Vue)', () => {
  test('opens with four options, Shift cells left chosen, and OK shifts the cells left', async () => {
    const { editor, dialog } = await mount();
    const panel = dialog();
    expect(panel).not.toBeNull();
    expect(panel!.getAttribute('aria-label')).toBe('Delete cells');
    const radios = [...panel!.querySelectorAll<HTMLInputElement>('input[type="radio"]')];
    expect(radios.map((radio) => radio.value)).toEqual([
      'shiftLeft',
      'shiftUp',
      'deleteRows',
      'deleteColumns',
    ]);
    expect(radios.map((radio) => radio.checked)).toEqual([true, false, false, false]);
    expect(
      [...panel!.querySelectorAll('[data-docx-part="field"]')].map((label) => label.textContent)
    ).toEqual(['Shift cells left', 'Shift cells up', 'Delete entire row', 'Delete entire column']);
    panel!.querySelector<HTMLButtonElement>('[data-docx-part="apply"]')!.click();
    await flush();
    expect(dialog()).toBeNull();
    expect(editor().findMatches('R1C1')).toHaveLength(0);
    expect(editor().findMatches('R1C2')).toHaveLength(1);
    expect(editor().findMatches('R3C1')).toHaveLength(1);
  });

  test('an option the editor cannot run shows disabled, with the reason', async () => {
    const { dialog } = await mount(undefined, WIDE_ROW);
    const panel = dialog()!;
    const radios = [...panel.querySelectorAll<HTMLInputElement>('input[type="radio"]')];
    expect(radios.map((radio) => radio.value)).toEqual([
      'shiftLeft',
      'shiftUp',
      'deleteRows',
      'deleteColumns',
    ]);
    expect(radios.map((radio) => radio.disabled)).toEqual([false, true, false, false]);
    expect(radios[0]!.checked).toBe(true);
    const hints = [...panel.querySelectorAll('[data-docx-part="hint"]')];
    expect(hints.map((hint) => hint.textContent)).toEqual([
      'These cells cannot shift, because a merged cell or an uneven row is in the way.',
    ]);
    expect(radios[1]!.getAttribute('aria-describedby')).toBe(hints[0]!.id);
    expect(radios[0]!.hasAttribute('aria-describedby')).toBe(false);
  });

  test('Delete entire column chosen and confirmed with Enter', async () => {
    const { editor, dialog } = await mount();
    const panel = dialog()!;
    panel.querySelector<HTMLInputElement>('input[value="deleteColumns"]')!.click();
    await flush();
    panel.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    await flush();
    expect(dialog()).toBeNull();
    expect(editor().findMatches('R3C1')).toHaveLength(0);
    expect(editor().findMatches('R3C2')).toHaveLength(1);
  });

  test('Escape closes the dialog and changes nothing', async () => {
    const { editor, dialog } = await mount();
    dialog()!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    await flush();
    expect(dialog()).toBeNull();
    expect(editor().findMatches('R1C1')).toHaveLength(1);
  });

  test('a disabled popup leaves Backspace to clear the cells', async () => {
    const { editor, dialog } = await mount({ deleteCells: false });
    expect(dialog()).toBeNull();
    expect(editor().findMatches('R1C1')).toHaveLength(0);
    expect(editor().findMatches('R1C2')).toHaveLength(1);
  });
});
