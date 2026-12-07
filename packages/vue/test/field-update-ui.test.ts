// Field update chrome, the twin of the React adapter's test: the context menu rows show at a
// REF field and run `updateFields`, and the notice shows only for a document that asks for a
// field update on open.

import './dom-setup.ts';

import { afterEach, expect, test } from 'bun:test';
import { createApp, h } from 'vue';
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate';
import type { Editor } from '@docx-editor.dev/core/contracts/editor';
import type { DocxEditorInstance } from '@docx-editor.dev/core/editor';
import { DocxEditorRoot } from '../src/editor/DocxEditorRoot';
import { DocxEditorViewport } from '../src/editor/DocxEditorViewport';
import { DocxEditorContent } from '../src/editor/DocxEditorContent';
import { DocxEditorFieldUpdateNotice } from '../src/editor/DocxEditorFieldUpdateNotice';
import { DocxEditorContextMenu } from '../src/editor/contextmenu/index.ts';
import { docx, flush } from './helpers/fixtures.ts';

const BODY =
  '<w:p><w:bookmarkStart w:id="1" w:name="Target"/><w:r><w:t>New title</w:t></w:r><w:bookmarkEnd w:id="1"/></w:p>' +
  '<w:p><w:r><w:t xml:space="preserve">See </w:t></w:r>' +
  '<w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText xml:space="preserve"> REF Target </w:instrText></w:r>' +
  '<w:r><w:fldChar w:fldCharType="separate"/></w:r><w:r><w:t>Old title</w:t></w:r>' +
  '<w:r><w:fldChar w:fldCharType="end"/></w:r></w:p><w:sectPr/>';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const REL = 'http://schemas.openxmlformats.org/package/2006/relationships';
const SETTINGS = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/settings';

/** The same body, with `w:updateFields` in the settings part. */
function asking(): Uint8Array {
  const files = unzipSync(docx(BODY));
  files['[Content_Types].xml'] = strToU8(
    strFromU8(files['[Content_Types].xml']!).replace(
      '</Types>',
      '<Override PartName="/word/settings.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.settings+xml"/></Types>'
    )
  );
  files['word/_rels/document.xml.rels'] = strToU8(
    `<Relationships xmlns="${REL}"><Relationship Id="rId2" Type="${SETTINGS}" Target="settings.xml"/></Relationships>`
  );
  files['word/settings.xml'] = strToU8(
    `<w:settings xmlns:w="${W}"><w:updateFields w:val="true"/></w:settings>`
  );
  return zipSync(files);
}

const t = (key: string): string => key;

afterEach(() => {
  document.body.innerHTML = '';
});

async function mount(bytes: Uint8Array) {
  const container = document.createElement('div');
  document.body.appendChild(container);
  const ready: DocxEditorInstance[] = [];
  createApp({
    render: () =>
      h(
        DocxEditorRoot,
        { document: bytes, onReady: (editor: Editor) => ready.push(editor as DocxEditorInstance) },
        {
          default: () => [
            h(DocxEditorFieldUpdateNotice, { t }),
            h(DocxEditorViewport, null, {
              default: () => [h(DocxEditorContent), h(DocxEditorContextMenu, { t })],
            }),
          ],
        }
      ),
  }).mount(container);
  await flush();
  return { container, editor: () => ready.at(-1)! };
}

async function openAt(container: HTMLElement, editor: DocxEditorInstance, index: number) {
  const blockId = editor.surface!.session.paragraphIds()[index]!;
  const at = { blockId, offset: 5 };
  expect(editor.exec({ type: 'setSelection', range: { anchor: at, head: at } }).ok).toBe(true);
  await flush();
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

async function savedXml(editor: DocxEditorInstance): Promise<string> {
  return strFromU8(unzipSync(new Uint8Array(await editor.save()))['word/document.xml']!);
}

test('the rows appear only at a field, and Update field writes the computed result', async () => {
  const { container, editor } = await mount(docx(BODY));
  expect(container.querySelector('.docx-field-update-notice')).toBeNull();
  await openAt(container, editor(), 0);
  expect(slots(container)).not.toContain('field.update');
  document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
  await flush();
  await openAt(container, editor(), 1);
  expect(slots(container)).toContain('field.update');
  expect(slots(container)).toContain('field.updateAll');
  container.querySelector<HTMLElement>('.docx-contextmenu [data-slot="field.update"]')!.click();
  await flush();
  expect(await savedXml(editor())).not.toContain('Old title');
});

test('the notice shows when the document asks, and Update fields hides it', async () => {
  const { container, editor } = await mount(asking());
  const notice = container.querySelector<HTMLElement>('.docx-field-update-notice');
  expect(notice?.textContent).toContain('fieldUpdate.message');
  [...notice!.querySelectorAll('button')]
    .find((button) => button.textContent === 'fieldUpdate.update')!
    .click();
  await flush();
  expect(await savedXml(editor())).not.toContain('Old title');
  expect(container.querySelector('.docx-field-update-notice')).toBeNull();
});

test('Dismiss hides the notice and changes nothing', async () => {
  const { container, editor } = await mount(asking());
  [...container.querySelectorAll<HTMLElement>('.docx-field-update-notice button')]
    .find((button) => button.textContent === 'fieldUpdate.dismiss')!
    .click();
  await flush();
  expect(container.querySelector('.docx-field-update-notice')).toBeNull();
  expect(await savedXml(editor())).toContain('Old title');
});

test('Dismiss holds for one document, and a new document that asks shows the bar again', async () => {
  const { container, editor } = await mount(asking());
  [...container.querySelectorAll<HTMLElement>('.docx-field-update-notice button')]
    .find((button) => button.textContent === 'fieldUpdate.dismiss')!
    .click();
  await flush();
  expect(container.querySelector('.docx-field-update-notice')).toBeNull();
  await editor().load(asking());
  await flush();
  await new Promise((resolve) => setTimeout(resolve, 20));
  await flush();
  expect(container.querySelector('.docx-field-update-notice')).not.toBeNull();
});
