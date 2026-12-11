// The numbering rows in the context menu, the twin of the React adapter's test: present on a
// numbered list item, absent elsewhere, and acting through the engine.

import './dom-setup.ts';

import { afterEach, expect, test } from 'bun:test';
import { createApp, defineComponent, h, ref, type VNode } from 'vue';
import type { Editor } from '@docx-editor.dev/core/contracts/editor';
import type { DocxEditorInstance } from '@docx-editor.dev/core/editor';
import { DocxEditorRoot } from '../src/editor/DocxEditorRoot';
import { DocxEditorViewport } from '../src/editor/DocxEditorViewport';
import { DocxEditorContent } from '../src/editor/DocxEditorContent';
import { DocxEditorContextMenu } from '../src/editor/contextmenu/index.ts';
import {
  DocxEditorNumberingValueDialog,
  useNumberingValueDialog,
} from '../src/editor/DocxEditorNumberingValue';
import { docx, flush } from './helpers/fixtures.ts';
import { strFromU8, unzipSync } from 'fflate';

const PARAGRAPHS = docx(
  ['One', 'Two', 'Three', 'Plain']
    .map((text) => `<w:p><w:r><w:t>${text}</w:t></w:r></w:p>`)
    .join('')
);

const t = (key: string): string => key;

afterEach(() => {
  document.body.innerHTML = '';
});

async function mount(extra?: () => VNode | null) {
  const container = document.createElement('div');
  document.body.appendChild(container);
  const ready: DocxEditorInstance[] = [];
  createApp({
    render: () =>
      h(
        DocxEditorRoot,
        {
          document: PARAGRAPHS,
          onReady: (editor: Editor) => ready.push(editor as DocxEditorInstance),
        },
        {
          default: () =>
            h(DocxEditorViewport, null, {
              default: () => [
                h(DocxEditorContent),
                h(DocxEditorContextMenu, { t }),
                extra?.() ?? null,
              ],
            }),
        }
      ),
  }).mount(container);
  await flush();
  return { container, editor: () => ready.at(-1)! };
}

async function select(editor: DocxEditorInstance, from: number, to = from) {
  const ids = editor.surface!.session.paragraphIds();
  const range = {
    anchor: { blockId: ids[from]!, offset: 1 },
    head: { blockId: ids[to]!, offset: 1 },
  };
  expect(editor.exec({ type: 'setSelection', range }).ok).toBe(true);
  await flush();
}

/** Put the caret in paragraph `index`, then open the menu from the keyboard, which keeps it. */
async function openAt(container: HTMLElement, editor: DocxEditorInstance, index: number) {
  await select(editor, index);
  container
    .querySelector('.docx-paginated-surface')!
    .dispatchEvent(
      new MouseEvent('contextmenu', { bubbles: true, cancelable: true, button: -1, clientX: 0 })
    );
  await flush();
}

const slots = (container: HTMLElement) =>
  [...container.querySelectorAll<HTMLElement>('.docx-contextmenu [data-slot]')].map(
    (row) => row.dataset.slot
  );
const row = (container: HTMLElement, slot: string) =>
  container.querySelector<HTMLElement>(`.docx-contextmenu [data-slot="${slot}"]`)!;
const markers = (editor: DocxEditorInstance) =>
  editor
    .surface!.layout()
    .pages.flatMap((page) => page.fragments)
    .flatMap((fragment) => (fragment.kind === 'paragraph' ? [fragment.marker?.text ?? null] : []));

test('the rows appear only on a numbered list item, and act through the engine', async () => {
  const { container, editor } = await mount();
  await select(editor(), 0, 2);
  expect(editor().exec({ type: 'toggleList', kind: 'ordered' }).ok).toBe(true);
  await flush();
  expect(markers(editor())).toEqual(['1.', '2.', '3.', null]);

  await openAt(container, editor(), 3);
  expect(slots(container)).not.toContain('list.restartNumbering');
  document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
  await flush();

  await openAt(container, editor(), 1);
  expect(slots(container)).toContain('list.restartNumbering');
  expect(slots(container)).toContain('list.continueNumbering');
  // Item two is not the first of its list, so it has nothing to continue.
  expect(row(container, 'list.continueNumbering').getAttribute('aria-disabled')).toBe('true');
  row(container, 'list.restartNumbering').click();
  await flush();
  expect(markers(editor())).toEqual(['1.', '1.', '2.', null]);

  await openAt(container, editor(), 1);
  expect(row(container, 'list.restartNumbering').getAttribute('aria-disabled')).toBe('true');
  row(container, 'list.continueNumbering').click();
  await flush();
  expect(markers(editor())).toEqual(['1.', '2.', '3.', null]);
});

const dialog = () => document.querySelector<HTMLElement>('[data-docx-dialog="numberingValue"]');
const valueInput = () =>
  dialog()!.querySelector<HTMLInputElement>('[data-docx-field="value"] input')!;
const modeInput = (mode: string) =>
  dialog()!.querySelector<HTMLInputElement>(`input[type="radio"][value="${mode}"]`)!;
const apply = () => dialog()!.querySelector<HTMLButtonElement>('[data-docx-part="apply"]')!;
async function typeValue(text: string) {
  valueInput().value = text;
  valueInput().dispatchEvent(new Event('input', { bubbles: true }));
  await flush();
}

test('Set numbering value restarts or continues the list at a typed number', async () => {
  const { container, editor } = await mount();
  await select(editor(), 0, 2);
  expect(editor().exec({ type: 'toggleList', kind: 'ordered' }).ok).toBe(true);
  await select(editor(), 2);
  expect(editor().exec({ type: 'restartListNumbering' }).ok).toBe(true);
  await flush();
  expect(markers(editor())).toEqual(['1.', '2.', '1.', null]);

  await openAt(container, editor(), 2);
  expect(slots(container)).toContain('list.setNumberingValue');
  row(container, 'list.setNumberingValue').click();
  await flush();
  expect(dialog()).not.toBeNull();
  // A new list at the item's own number, which is where it already starts: OK only closes.
  expect(modeInput('restart').checked).toBe(true);
  expect(valueInput().value).toBe('1');
  expect(apply().disabled).toBe(false);
  expect(dialog()!.querySelector('[data-docx-part="error"]')!.textContent).toBe('');
  // Continue offers the next number of the earlier list, and refuses a lower one.
  modeInput('continue').click();
  await flush();
  expect(valueInput().value).toBe('3');
  expect(apply().disabled).toBe(false);
  await typeValue('2');
  expect(apply().disabled).toBe(true);
  expect(dialog()!.querySelector('[data-docx-part="error"]')!.textContent).toBe(
    'Enter a whole number from 3 to 9999'
  );
  await typeValue('6');
  expect(dialog()!.querySelector('[data-docx-part="preview"]')!.textContent).toBe('Preview: 6.');
  apply().click();
  await flush();
  expect(dialog()).toBeNull();
  expect(markers(editor())).toEqual(['1.', '2.', '6.', null]);
  editor().exec({ type: 'undo' });
  await flush();
  expect(markers(editor())).toEqual(['1.', '2.', '1.', null]);

  // Start new list at 4 on the second item, which has no earlier list to continue.
  await openAt(container, editor(), 1);
  row(container, 'list.setNumberingValue').click();
  await flush();
  expect(modeInput('continue').disabled).toBe(true);
  await typeValue('4');
  apply().click();
  await flush();
  expect(markers(editor())).toEqual(['1.', '4.', '1.', null]);
});

test('the dialog closes when an edit takes the caret off the item', async () => {
  const { container, editor } = await mount();
  await select(editor(), 0, 2);
  expect(editor().exec({ type: 'toggleList', kind: 'ordered' }).ok).toBe(true);
  await openAt(container, editor(), 1);
  row(container, 'list.setNumberingValue').click();
  await flush();
  expect(dialog()).not.toBeNull();
  // A remote edit or a host call moves the caret to another item: OK must not act there.
  await select(editor(), 2);
  await flush();
  expect(dialog()).toBeNull();
  expect(markers(editor())).toEqual(['1.', '2.', '3.', null]);
});

/** An ordered list of three items, with the dialog open on item two. */
async function openDialogOnSecondItem() {
  const mounted = await mount();
  await select(mounted.editor(), 0, 2);
  expect(mounted.editor().exec({ type: 'toggleList', kind: 'ordered' }).ok).toBe(true);
  await openAt(mounted.container, mounted.editor(), 1);
  row(mounted.container, 'list.setNumberingValue').click();
  await flush();
  expect(dialog()).not.toBeNull();
  return mounted;
}

const key = (target: HTMLElement, name: string) =>
  target.dispatchEvent(
    new KeyboardEvent('keydown', { key: name, bubbles: true, cancelable: true })
  );

test('Enter in the value field applies the typed number', async () => {
  const { editor } = await openDialogOnSecondItem();
  expect(document.activeElement).toBe(valueInput());
  expect(dialog()!.querySelector('fieldset')!.getAttribute('aria-label')).toBe(
    'How to number the item'
  );
  await typeValue('5');
  key(valueInput(), 'Enter');
  await flush();
  expect(dialog()).toBeNull();
  expect(markers(editor())).toEqual(['1.', '5.', '6.', null]);
});

test('Escape cancels, and the focus returns to the document', async () => {
  const { container, editor } = await openDialogOnSecondItem();
  await typeValue('5');
  key(valueInput(), 'Escape');
  await flush();
  expect(dialog()).toBeNull();
  expect(markers(editor())).toEqual(['1.', '2.', '3.', null]);
  expect(container.querySelector('.docx-pages')!.contains(document.activeElement)).toBe(true);
});

const numCount = (editor: DocxEditorInstance) =>
  strFromU8(unzipSync(editor.surface!.session.save())['word/numbering.xml']!).match(/<w:num /g)
    ?.length ?? 0;

test('OK on the unchanged draft only closes, and writes no list', async () => {
  const { editor } = await openDialogOnSecondItem();
  const before = numCount(editor());
  expect(valueInput().value).toBe('2');
  // The item's own number typed back keeps the item as it is too.
  await typeValue('5');
  await typeValue('2');
  expect(apply().disabled).toBe(false);
  apply().click();
  await flush();
  expect(dialog()).toBeNull();
  expect(markers(editor())).toEqual(['1.', '2.', '3.', null]);
  expect(numCount(editor())).toBe(before);
  // The last undo step is still the list the test made.
  editor().exec({ type: 'undo' });
  await flush();
  expect(markers(editor())).toEqual([null, null, null, null]);
});

test('the reason of a disabled continue shows on hover or focus, and stays described', async () => {
  await openDialogOnSecondItem();
  const hint = dialog()!.querySelector<HTMLElement>('[data-docx-part="hint"]')!;
  expect(modeInput('continue').disabled).toBe(true);
  expect(modeInput('continue').getAttribute('aria-describedby')).toBe(hint.id);
  expect(hint.classList.contains('docx-dialog__hint--on-focus')).toBe(true);
  expect(hint.textContent).not.toBe('');
});

test('Enter on the unchanged draft only closes, and the draft follows a renumber', async () => {
  const { editor } = await openDialogOnSecondItem();
  const before = numCount(editor());
  // Another edit restarts the list at the item: the untouched draft shows the new number.
  expect(editor().exec({ type: 'restartListNumbering', startAt: 8 }).ok).toBe(true);
  await flush();
  expect(markers(editor())).toEqual(['1.', '8.', '9.', null]);
  expect(valueInput().value).toBe('8');
  key(valueInput(), 'Enter');
  await flush();
  expect(dialog()).toBeNull();
  expect(markers(editor())).toEqual(['1.', '8.', '9.', null]);
  expect(numCount(editor())).toBe(before + 1);
});

test('a refused OK keeps its reason until the item changes', async () => {
  const { editor } = await openDialogOnSecondItem();
  const surface = editor().surface!;
  const restart = surface.restartListNumbering.bind(surface);
  // A refusal that only the write finds: a continue on a later item publishes its reason.
  surface.restartListNumbering = () => surface.continueListNumbering(1);
  await typeValue('5');
  apply().click();
  await flush();
  const error = () => dialog()!.querySelector('[data-docx-part="error"]')!.textContent;
  expect(dialog()).not.toBeNull();
  expect(error()).not.toBe('');
  surface.restartListNumbering = restart;
  // Another edit renumbers the item: the old reason no longer stands.
  expect(editor().exec({ type: 'restartListNumbering', startAt: 8 }).ok).toBe(true);
  await flush();
  expect(error()).toBe('');
});

test('a continue past 9999 shows a read-only field with its reason', async () => {
  const { container, editor } = await mount();
  await select(editor(), 0, 2);
  expect(editor().exec({ type: 'toggleList', kind: 'ordered' }).ok).toBe(true);
  await select(editor(), 0);
  expect(editor().exec({ type: 'restartListNumbering', startAt: 9999 }).ok).toBe(true);
  await select(editor(), 2);
  expect(editor().exec({ type: 'restartListNumbering', startAt: 1 }).ok).toBe(true);
  await flush();
  expect(markers(editor())).toEqual(['9999.', '10000.', '1.', null]);
  await openAt(container, editor(), 2);
  row(container, 'list.setNumberingValue').click();
  await flush();
  modeInput('continue').click();
  await flush();
  expect(valueInput().value).toBe('10001');
  expect(valueInput().readOnly).toBe(true);
  const hint = dialog()!.querySelector<HTMLElement>(
    '[data-docx-field="value"] + [data-docx-part="hint"]'
  )!;
  expect(valueInput().getAttribute('aria-describedby')).toContain(hint.id);
  expect(hint.textContent).toBe(
    'Past 9999, the list continues only at the next number of the earlier list'
  );
  apply().click();
  await flush();
  expect(markers(editor())).toEqual(['9999.', '10000.', '10001.', null]);
});

test('a failed OK without a reason still says that it failed', async () => {
  const { editor } = await openDialogOnSecondItem();
  editor().exec = () => ({ ok: false, code: 'unsupported' }) as never;
  await typeValue('5');
  apply().click();
  await flush();
  expect(dialog()).not.toBeNull();
  expect(dialog()!.querySelector('[data-docx-part="error"]')!.textContent).toBe(
    'The number could not be set'
  );
});

const DraftProbe = defineComponent({
  setup() {
    const dialog = useNumberingValueDialog();
    return () => [
      h('output', { 'data-probe': 'fixed' }, String(dialog.fixed.value)),
      h('output', { 'data-probe': 'unchanged' }, String(dialog.unchanged.value)),
      h(
        'button',
        { 'data-probe': 'continue', onClick: () => dialog.setValue('mode', 'continue') },
        'continue'
      ),
    ];
  },
});

test('a custom part reads fixed: false on restart, true on a continue past 9999', async () => {
  const open = ref(false);
  const { editor } = await mount(() =>
    open.value
      ? h(
          DocxEditorNumberingValueDialog,
          { open: true, onClose: () => (open.value = false) },
          {
            default: () =>
              h(
                DocxEditorNumberingValueDialog.Field,
                { name: 'mode' },
                { default: () => h(DraftProbe) }
              ),
          }
        )
      : null
  );
  await select(editor(), 0, 2);
  expect(editor().exec({ type: 'toggleList', kind: 'ordered' }).ok).toBe(true);
  await select(editor(), 0);
  expect(editor().exec({ type: 'restartListNumbering', startAt: 9999 }).ok).toBe(true);
  await select(editor(), 2);
  expect(editor().exec({ type: 'restartListNumbering', startAt: 1 }).ok).toBe(true);
  open.value = true;
  await flush();
  const read = (name: string) => document.querySelector(`[data-probe="${name}"]`)!.textContent;
  expect(read('fixed')).toBe('false');
  expect(read('unchanged')).toBe('true');
  document.querySelector<HTMLElement>('[data-probe="continue"]')!.click();
  await flush();
  expect(read('fixed')).toBe('true');
  expect(read('unchanged')).toBe('false');
});
