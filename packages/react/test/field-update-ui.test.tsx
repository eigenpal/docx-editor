// Field update chrome: the context menu rows show at a REF field and run `updateFields`, and
// the notice shows only for a document that asks for a field update on open.

// MUST be first: happy-dom registration happens on import.
import './dom-setup.ts';

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

import { afterEach, expect, test } from 'bun:test';
import { act, cleanup, fireEvent, render } from '@testing-library/react';
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate';
import type { DocxEditorInstance } from '@docx-editor.dev/core/editor';
import { DocxEditorRoot } from '../src/editor/DocxEditorRoot.tsx';
import { DocxEditorViewport } from '../src/editor/DocxEditorViewport.tsx';
import { DocxEditorContent } from '../src/editor/DocxEditorContent.tsx';
import { DocxEditorFieldUpdateNotice } from '../src/editor/DocxEditorFieldUpdateNotice.tsx';
import { ContextMenu } from '../src/editor/contextmenu/index.ts';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const CT = 'http://schemas.openxmlformats.org/package/2006/content-types';
const REL = 'http://schemas.openxmlformats.org/package/2006/relationships';
const OD = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument';
const SETTINGS = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/settings';

function docx(updateFields: boolean): Uint8Array {
  return zipSync({
    '[Content_Types].xml': strToU8(
      `<Types xmlns="${CT}"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>` +
        '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>' +
        '<Override PartName="/word/settings.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.settings+xml"/></Types>'
    ),
    '_rels/.rels': strToU8(
      `<Relationships xmlns="${REL}"><Relationship Id="rId1" Type="${OD}" Target="word/document.xml"/></Relationships>`
    ),
    'word/_rels/document.xml.rels': strToU8(
      `<Relationships xmlns="${REL}"><Relationship Id="rId2" Type="${SETTINGS}" Target="settings.xml"/></Relationships>`
    ),
    'word/settings.xml': strToU8(
      `<w:settings xmlns:w="${W}">${updateFields ? '<w:updateFields w:val="true"/>' : ''}</w:settings>`
    ),
    'word/document.xml': strToU8(
      `<w:document xmlns:w="${W}"><w:body>` +
        '<w:p><w:bookmarkStart w:id="1" w:name="Target"/><w:r><w:t>New title</w:t></w:r><w:bookmarkEnd w:id="1"/></w:p>' +
        '<w:p><w:r><w:t xml:space="preserve">See </w:t></w:r>' +
        '<w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText xml:space="preserve"> REF Target </w:instrText></w:r>' +
        '<w:r><w:fldChar w:fldCharType="separate"/></w:r><w:r><w:t>Old title</w:t></w:r>' +
        '<w:r><w:fldChar w:fldCharType="end"/></w:r></w:p>' +
        '<w:sectPr/></w:body></w:document>'
    ),
  });
}

const t = (key: string): string => key;

async function savedXml(editor: DocxEditorInstance): Promise<string> {
  return strFromU8(unzipSync(new Uint8Array(await editor.save()))['word/document.xml']!);
}

afterEach(() => cleanup());

function mount(updateFields = false) {
  let instance: DocxEditorInstance | null = null;
  const view = render(
    <DocxEditorRoot
      document={docx(updateFields)}
      onReady={(editor) => (instance = editor as DocxEditorInstance)}
    >
      <DocxEditorFieldUpdateNotice t={t} />
      <DocxEditorViewport>
        <DocxEditorContent />
        <ContextMenu t={t} />
      </DocxEditorViewport>
    </DocxEditorRoot>
  );
  return { view, editor: () => instance! };
}

function openAt(view: ReturnType<typeof render>, editor: DocxEditorInstance, index: number) {
  const paragraphId = editor.surface!.session.paragraphIds()[index]!;
  act(() => {
    editor.surface!.setSelection({
      anchor: { paragraphId, offset: 5 },
      head: { paragraphId, offset: 5 },
    });
  });
  act(() => {
    fireEvent.keyDown(view.container.querySelector('.docx-pages')!, { key: 'F10', shiftKey: true });
  });
}

const slots = (view: ReturnType<typeof render>) =>
  [...view.container.querySelectorAll<HTMLElement>('.docx-contextmenu [data-slot]')].map(
    (row) => row.dataset.slot
  );

test('the rows appear only at a field, and Update field writes the computed result', async () => {
  const { view, editor } = mount();
  openAt(view, editor(), 0);
  expect(slots(view)).not.toContain('field.update');
  act(() => {
    fireEvent.keyDown(document, { key: 'Escape' });
  });
  openAt(view, editor(), 1);
  expect(slots(view)).toContain('field.update');
  expect(slots(view)).toContain('field.updateAll');
  act(() => {
    fireEvent.click(
      view.container.querySelector<HTMLElement>('.docx-contextmenu [data-slot="field.update"]')!
    );
  });
  expect(await savedXml(editor())).not.toContain('Old title');
});

test('the notice shows only when the document asks, and Update fields hides it', async () => {
  const quiet = mount(false);
  expect(quiet.view.container.querySelector('.docx-field-update-notice')).toBeNull();
  cleanup();
  const { view, editor } = mount(true);
  const notice = view.container.querySelector<HTMLElement>('.docx-field-update-notice');
  expect(notice?.textContent).toContain('fieldUpdate.message');
  const update = [...notice!.querySelectorAll('button')].find(
    (button) => button.textContent === 'fieldUpdate.update'
  )!;
  act(() => {
    fireEvent.click(update);
  });
  expect(await savedXml(editor())).not.toContain('Old title');
  expect(view.container.querySelector('.docx-field-update-notice')).toBeNull();
});

test('Dismiss hides the notice and changes nothing', async () => {
  const { view, editor } = mount(true);
  const dismiss = [
    ...view.container.querySelectorAll<HTMLElement>('.docx-field-update-notice button'),
  ].find((button) => button.textContent === 'fieldUpdate.dismiss')!;
  act(() => {
    fireEvent.click(dismiss);
  });
  expect(view.container.querySelector('.docx-field-update-notice')).toBeNull();
  expect(await savedXml(editor())).toContain('Old title');
});

test('the notice hides in the viewing mode, where no update can run', async () => {
  const { view, editor } = mount(true);
  expect(view.container.querySelector('.docx-field-update-notice')).not.toBeNull();
  await act(async () => {
    editor().exec({ type: 'setEditingMode', mode: 'viewing' });
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
  expect(view.container.querySelector('.docx-field-update-notice')).toBeNull();
});

test('Dismiss holds for one document, and a new document that asks shows the bar again', async () => {
  const { view, editor } = mount(true);
  const dismiss = [
    ...view.container.querySelectorAll<HTMLElement>('.docx-field-update-notice button'),
  ].find((button) => button.textContent === 'fieldUpdate.dismiss')!;
  act(() => {
    fireEvent.click(dismiss);
  });
  expect(view.container.querySelector('.docx-field-update-notice')).toBeNull();
  await act(async () => {
    await editor().load(docx(true));
    await new Promise((resolve) => setTimeout(resolve, 20));
  });
  expect(view.container.querySelector('.docx-field-update-notice')).not.toBeNull();
});
