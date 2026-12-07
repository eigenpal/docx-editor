// The numbering rows in the context menu: present on a numbered list item, absent elsewhere,
// and acting through the engine's `restartListNumbering` and `continueListNumbering`.

// MUST be first: happy-dom registration happens on import.
import './dom-setup.ts';

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

import { afterEach, expect, test } from 'bun:test';
import { useState, type ReactNode } from 'react';
import { act, cleanup, fireEvent, render } from '@testing-library/react';
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate';
import type { DocxEditorInstance } from '@docx-editor.dev/core/editor';
import { DocxEditorRoot } from '../src/editor/DocxEditorRoot.tsx';
import { DocxEditorViewport } from '../src/editor/DocxEditorViewport.tsx';
import { DocxEditorContent } from '../src/editor/DocxEditorContent.tsx';
import { ContextMenu } from '../src/editor/contextmenu/index.ts';
import {
  DocxEditorNumberingValueDialog,
  useNumberingValueDialog,
} from '../src/editor/DocxEditorNumberingValue.tsx';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const CT = 'http://schemas.openxmlformats.org/package/2006/content-types';
const REL = 'http://schemas.openxmlformats.org/package/2006/relationships';
const OD = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument';

const PARAGRAPHS = zipSync({
  '[Content_Types].xml': strToU8(
    `<Types xmlns="${CT}"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>` +
      '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>'
  ),
  '_rels/.rels': strToU8(
    `<Relationships xmlns="${REL}"><Relationship Id="rId1" Type="${OD}" Target="word/document.xml"/></Relationships>`
  ),
  'word/document.xml': strToU8(
    `<w:document xmlns:w="${W}"><w:body>` +
      ['One', 'Two', 'Three', 'Plain']
        .map((text) => `<w:p><w:r><w:t>${text}</w:t></w:r></w:p>`)
        .join('') +
      '</w:body></w:document>'
  ),
});

const t = (key: string): string => key;

afterEach(() => cleanup());

function mount(extra?: ReactNode) {
  let instance: DocxEditorInstance | null = null;
  const view = render(
    <DocxEditorRoot
      document={PARAGRAPHS}
      onReady={(editor) => (instance = editor as DocxEditorInstance)}
    >
      <DocxEditorViewport>
        <DocxEditorContent />
        <ContextMenu t={t} />
        {extra}
      </DocxEditorViewport>
    </DocxEditorRoot>
  );
  return { view, editor: () => instance! };
}

function select(editor: DocxEditorInstance, from: number, to = from) {
  const ids = editor.surface!.session.paragraphIds();
  act(() => {
    editor.surface!.setSelection({
      anchor: { paragraphId: ids[from]!, offset: 1 },
      head: { paragraphId: ids[to]!, offset: 1 },
    });
  });
}

/** Put the caret in paragraph `index` and open the menu from the keyboard, which keeps it. */
function openAt(view: ReturnType<typeof render>, editor: DocxEditorInstance, index: number) {
  select(editor, index);
  act(() => {
    fireEvent.keyDown(view.container.querySelector('.docx-pages')!, { key: 'F10', shiftKey: true });
  });
}

const slots = (view: ReturnType<typeof render>) =>
  [...view.container.querySelectorAll<HTMLElement>('.docx-contextmenu [data-slot]')].map(
    (row) => row.dataset.slot
  );
const row = (view: ReturnType<typeof render>, slot: string) =>
  view.container.querySelector<HTMLElement>(`.docx-contextmenu [data-slot="${slot}"]`)!;
const markers = (editor: DocxEditorInstance) =>
  editor
    .surface!.layout()
    .pages.flatMap((page) => page.fragments)
    .flatMap((fragment) => (fragment.kind === 'paragraph' ? [fragment.marker?.text ?? null] : []));

test('the rows appear only on a numbered list item, and act through the engine', () => {
  const { view, editor } = mount();
  select(editor(), 0, 2);
  act(() => {
    expect(editor().exec({ type: 'toggleList', kind: 'ordered' }).ok).toBe(true);
  });
  expect(markers(editor())).toEqual(['1.', '2.', '3.', null]);

  openAt(view, editor(), 3);
  expect(slots(view)).not.toContain('list.restartNumbering');
  act(() => {
    fireEvent.keyDown(document, { key: 'Escape' });
  });

  openAt(view, editor(), 1);
  expect(slots(view)).toContain('list.restartNumbering');
  expect(slots(view)).toContain('list.continueNumbering');
  expect(row(view, 'list.restartNumbering').textContent).toContain('contextMenu.restartNumbering');
  // Item two is not the first of its list, so it has nothing to continue.
  expect(row(view, 'list.continueNumbering').getAttribute('aria-disabled')).toBe('true');
  act(() => {
    fireEvent.click(row(view, 'list.restartNumbering'));
  });
  expect(markers(editor())).toEqual(['1.', '1.', '2.', null]);

  openAt(view, editor(), 1);
  expect(row(view, 'list.restartNumbering').getAttribute('aria-disabled')).toBe('true');
  act(() => {
    fireEvent.click(row(view, 'list.continueNumbering'));
  });
  expect(markers(editor())).toEqual(['1.', '2.', '3.', null]);
});

const dialog = () => document.querySelector<HTMLElement>('[data-docx-dialog="numberingValue"]');
const valueInput = () =>
  dialog()!.querySelector<HTMLInputElement>('[data-docx-field="value"] input')!;
const modeInput = (mode: string) =>
  dialog()!.querySelector<HTMLInputElement>(`input[type="radio"][value="${mode}"]`)!;
const apply = () => dialog()!.querySelector<HTMLButtonElement>('[data-docx-part="apply"]')!;

test('Set numbering value restarts or continues the list at a typed number', () => {
  const { view, editor } = mount();
  select(editor(), 0, 2);
  act(() => {
    expect(editor().exec({ type: 'toggleList', kind: 'ordered' }).ok).toBe(true);
  });
  // A second list after a plain paragraph: restart item three, so 1, 2 then 1.
  select(editor(), 2);
  act(() => {
    expect(editor().exec({ type: 'restartListNumbering' }).ok).toBe(true);
  });
  expect(markers(editor())).toEqual(['1.', '2.', '1.', null]);

  openAt(view, editor(), 2);
  expect(slots(view)).toContain('list.setNumberingValue');
  act(() => {
    fireEvent.click(row(view, 'list.setNumberingValue'));
  });
  expect(dialog()).not.toBeNull();
  // A new list at the item's own number, which is where it already starts: OK only closes.
  expect(modeInput('restart').checked).toBe(true);
  expect(valueInput().value).toBe('1');
  expect(apply().disabled).toBe(false);
  expect(dialog()!.querySelector('[data-docx-part="error"]')!.textContent).toBe('');
  // Continue offers the next number of the earlier list, and refuses a lower one.
  act(() => {
    fireEvent.click(modeInput('continue'));
  });
  expect(valueInput().value).toBe('3');
  expect(apply().disabled).toBe(false);
  act(() => {
    fireEvent.change(valueInput(), { target: { value: '2' } });
  });
  expect(apply().disabled).toBe(true);
  expect(dialog()!.querySelector('[data-docx-part="error"]')!.textContent).toBe(
    'Enter a whole number from 3 to 9999'
  );
  act(() => {
    fireEvent.change(valueInput(), { target: { value: '6' } });
  });
  expect(dialog()!.querySelector('[data-docx-part="preview"]')!.textContent).toBe('Preview: 6.');
  act(() => {
    fireEvent.click(apply());
  });
  expect(dialog()).toBeNull();
  expect(markers(editor())).toEqual(['1.', '2.', '6.', null]);
  act(() => {
    editor().exec({ type: 'undo' });
  });
  expect(markers(editor())).toEqual(['1.', '2.', '1.', null]);

  // Start new list at 4 on the second item.
  openAt(view, editor(), 1);
  act(() => {
    fireEvent.click(row(view, 'list.setNumberingValue'));
  });
  expect(modeInput('continue').disabled).toBe(true);
  act(() => {
    fireEvent.change(valueInput(), { target: { value: '4' } });
  });
  act(() => {
    fireEvent.click(apply());
  });
  expect(markers(editor())).toEqual(['1.', '4.', '1.', null]);
});

test('the dialog closes when an edit takes the caret off the item', async () => {
  const { view, editor } = mount();
  select(editor(), 0, 2);
  act(() => {
    expect(editor().exec({ type: 'toggleList', kind: 'ordered' }).ok).toBe(true);
  });
  openAt(view, editor(), 1);
  act(() => {
    fireEvent.click(row(view, 'list.setNumberingValue'));
  });
  expect(dialog()).not.toBeNull();
  // A remote edit or a host call moves the caret to another item: OK must not act there.
  select(editor(), 2);
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 20));
  });
  expect(dialog()).toBeNull();
  expect(markers(editor())).toEqual(['1.', '2.', '3.', null]);
});

/** An ordered list of three items, with the dialog open on item two. */
function openDialogOnSecondItem() {
  const mounted = mount();
  select(mounted.editor(), 0, 2);
  act(() => {
    expect(mounted.editor().exec({ type: 'toggleList', kind: 'ordered' }).ok).toBe(true);
  });
  openAt(mounted.view, mounted.editor(), 1);
  act(() => {
    fireEvent.click(row(mounted.view, 'list.setNumberingValue'));
  });
  expect(dialog()).not.toBeNull();
  return mounted;
}

test('Enter in the value field applies the typed number', () => {
  const { editor } = openDialogOnSecondItem();
  expect(document.activeElement).toBe(valueInput());
  expect(dialog()!.querySelector('fieldset')!.getAttribute('aria-label')).toBe(
    'How to number the item'
  );
  act(() => {
    fireEvent.change(valueInput(), { target: { value: '5' } });
  });
  act(() => {
    fireEvent.keyDown(valueInput(), { key: 'Enter' });
  });
  expect(dialog()).toBeNull();
  expect(markers(editor())).toEqual(['1.', '5.', '6.', null]);
});

test('Escape cancels, and the focus returns to the document', () => {
  const { view, editor } = openDialogOnSecondItem();
  act(() => {
    fireEvent.change(valueInput(), { target: { value: '5' } });
  });
  act(() => {
    fireEvent.keyDown(valueInput(), { key: 'Escape' });
  });
  expect(dialog()).toBeNull();
  expect(markers(editor())).toEqual(['1.', '2.', '3.', null]);
  expect(view.container.querySelector('.docx-pages')!.contains(document.activeElement)).toBe(true);
});

const numCount = (editor: DocxEditorInstance) =>
  strFromU8(unzipSync(editor.surface!.session.save())['word/numbering.xml']!).match(/<w:num /g)
    ?.length ?? 0;

test('OK on the unchanged draft only closes, and writes no list', () => {
  const { editor } = openDialogOnSecondItem();
  const before = numCount(editor());
  expect(valueInput().value).toBe('2');
  // The item's own number typed back keeps the item as it is too.
  act(() => {
    fireEvent.change(valueInput(), { target: { value: '5' } });
  });
  act(() => {
    fireEvent.change(valueInput(), { target: { value: '2' } });
  });
  expect(apply().disabled).toBe(false);
  act(() => {
    fireEvent.click(apply());
  });
  expect(dialog()).toBeNull();
  expect(markers(editor())).toEqual(['1.', '2.', '3.', null]);
  expect(numCount(editor())).toBe(before);
  // The last undo step is still the list the test made.
  act(() => {
    editor().exec({ type: 'undo' });
  });
  expect(markers(editor())).toEqual([null, null, null, null]);
});

test('the reason of a disabled continue shows on hover or focus, and stays described', () => {
  openDialogOnSecondItem();
  const hint = dialog()!.querySelector<HTMLElement>('[data-docx-part="hint"]')!;
  expect(modeInput('continue').disabled).toBe(true);
  expect(modeInput('continue').getAttribute('aria-describedby')).toBe(hint.id);
  expect(hint.classList.contains('docx-dialog__hint--on-focus')).toBe(true);
  expect(hint.textContent).not.toBe('');
});

test('Enter on the unchanged draft only closes, and the draft follows a renumber', async () => {
  const { editor } = openDialogOnSecondItem();
  const before = numCount(editor());
  // Another edit restarts the list at the item: the untouched draft shows the new number.
  act(() => {
    expect(editor().exec({ type: 'restartListNumbering', startAt: 8 }).ok).toBe(true);
  });
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 20));
  });
  expect(markers(editor())).toEqual(['1.', '8.', '9.', null]);
  expect(valueInput().value).toBe('8');
  act(() => {
    fireEvent.keyDown(valueInput(), { key: 'Enter' });
  });
  expect(dialog()).toBeNull();
  expect(markers(editor())).toEqual(['1.', '8.', '9.', null]);
  expect(numCount(editor())).toBe(before + 1);
});

test('a refused OK keeps its reason until the item changes', async () => {
  const { editor } = openDialogOnSecondItem();
  const surface = editor().surface!;
  const restart = surface.restartListNumbering.bind(surface);
  // A refusal that only the write finds: a continue on a later item publishes its reason.
  surface.restartListNumbering = () => surface.continueListNumbering(1);
  act(() => {
    fireEvent.change(valueInput(), { target: { value: '5' } });
  });
  act(() => {
    fireEvent.click(apply());
  });
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 20));
  });
  const error = () => dialog()!.querySelector('[data-docx-part="error"]')!.textContent;
  expect(dialog()).not.toBeNull();
  expect(error()).not.toBe('');
  surface.restartListNumbering = restart;
  // Another edit renumbers the item: the old reason no longer stands.
  act(() => {
    expect(editor().exec({ type: 'restartListNumbering', startAt: 8 }).ok).toBe(true);
  });
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 20));
  });
  expect(error()).toBe('');
});

test('a continue past 9999 shows a read-only field with its reason', () => {
  const { view, editor } = mount();
  select(editor(), 0, 2);
  act(() => {
    expect(editor().exec({ type: 'toggleList', kind: 'ordered' }).ok).toBe(true);
  });
  select(editor(), 0);
  act(() => {
    expect(editor().exec({ type: 'restartListNumbering', startAt: 9999 }).ok).toBe(true);
  });
  select(editor(), 2);
  act(() => {
    expect(editor().exec({ type: 'restartListNumbering', startAt: 1 }).ok).toBe(true);
  });
  expect(markers(editor())).toEqual(['9999.', '10000.', '1.', null]);
  openAt(view, editor(), 2);
  act(() => {
    fireEvent.click(row(view, 'list.setNumberingValue'));
  });
  act(() => {
    fireEvent.click(modeInput('continue'));
  });
  expect(valueInput().value).toBe('10001');
  expect(valueInput().readOnly).toBe(true);
  const hint = dialog()!.querySelector<HTMLElement>(
    '[data-docx-field="value"] + [data-docx-part="hint"]'
  )!;
  expect(valueInput().getAttribute('aria-describedby')).toContain(hint.id);
  expect(hint.textContent).toBe(
    'Past 9999, the list continues only at the next number of the earlier list'
  );
  act(() => {
    fireEvent.click(apply());
  });
  expect(markers(editor())).toEqual(['9999.', '10000.', '10001.', null]);
});

function DraftProbe() {
  const dialog = useNumberingValueDialog();
  return (
    <>
      <output data-probe="fixed">{String(dialog.fixed)}</output>
      <output data-probe="unchanged">{String(dialog.unchanged)}</output>
      <button data-probe="continue" onClick={() => dialog.setValue('mode', 'continue')}>
        continue
      </button>
    </>
  );
}

let showProbeDialog: (open: boolean) => void = () => {};

function LateDialog() {
  const [open, setOpen] = useState(false);
  showProbeDialog = setOpen;
  return open ? (
    <DocxEditorNumberingValueDialog open onClose={() => setOpen(false)}>
      <DocxEditorNumberingValueDialog.Field name="mode">
        <DraftProbe />
      </DocxEditorNumberingValueDialog.Field>
    </DocxEditorNumberingValueDialog>
  ) : null;
}

test('a custom part reads fixed: false on restart, true on a continue past 9999', () => {
  const { editor } = mount(<LateDialog />);
  select(editor(), 0, 2);
  act(() => {
    expect(editor().exec({ type: 'toggleList', kind: 'ordered' }).ok).toBe(true);
  });
  select(editor(), 0);
  act(() => {
    expect(editor().exec({ type: 'restartListNumbering', startAt: 9999 }).ok).toBe(true);
  });
  select(editor(), 2);
  act(() => {
    expect(editor().exec({ type: 'restartListNumbering', startAt: 1 }).ok).toBe(true);
  });
  act(() => showProbeDialog(true));
  const read = (name: string) => document.querySelector(`[data-probe="${name}"]`)!.textContent;
  expect(read('fixed')).toBe('false');
  expect(read('unchanged')).toBe('true');
  act(() => {
    fireEvent.click(document.querySelector('[data-probe="continue"]')!);
  });
  expect(read('fixed')).toBe('true');
  expect(read('unchanged')).toBe('false');
});

test('a failed OK without a reason still says that it failed', () => {
  const { editor } = openDialogOnSecondItem();
  editor().exec = () => ({ ok: false, code: 'unsupported' }) as never;
  act(() => {
    fireEvent.change(valueInput(), { target: { value: '5' } });
  });
  act(() => {
    fireEvent.click(apply());
  });
  expect(dialog()).not.toBeNull();
  expect(dialog()!.querySelector('[data-docx-part="error"]')!.textContent).toBe(
    'The number could not be set'
  );
});
