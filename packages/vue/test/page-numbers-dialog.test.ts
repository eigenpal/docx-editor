// The Vue twin of `packages/react/test/page-numbers-dialog.test.tsx`: the Insert menu opens the
// dialog, the form seeds from the selection's section, and Apply writes one setPageNumbering
// command with the changed fields.

import './dom-setup.ts';

import { afterEach, expect, test } from 'bun:test';
import { h, nextTick } from 'vue';
import { zipSync, strToU8 } from 'fflate';
import { DocxEditorMenu } from '../src/editor/menu';
import { mountEditorTree } from './helpers/mount';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const CT = 'http://schemas.openxmlformats.org/package/2006/content-types';
const REL = 'http://schemas.openxmlformats.org/package/2006/relationships';
const OD = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument';
const SECT = '<w:pgSz w:w="12240" w:h="15840"/>';

const TWO_SECTIONS = zipSync({
  '[Content_Types].xml': strToU8(
    `<Types xmlns="${CT}"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>` +
      '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>'
  ),
  '_rels/.rels': strToU8(
    `<Relationships xmlns="${REL}"><Relationship Id="rId1" Type="${OD}" Target="word/document.xml"/></Relationships>`
  ),
  'word/document.xml': strToU8(
    `<w:document xmlns:w="${W}"><w:body>` +
      `<w:p><w:pPr><w:sectPr>${SECT}</w:sectPr></w:pPr><w:r><w:t>Cover</w:t></w:r></w:p>` +
      '<w:p><w:r><w:t>Body</w:t></w:r></w:p>' +
      `<w:sectPr>${SECT}<w:pgNumType w:fmt="upperRoman"/></w:sectPr></w:body></w:document>`
  ),
});

async function flush(): Promise<void> {
  await nextTick();
  for (let i = 0; i < 10; i++) await new Promise((r) => queueMicrotask(r));
  await new Promise((r) => setTimeout(r, 150));
}

afterEach(() => {
  document.body.innerHTML = '';
});

const dialog = () => document.querySelector('[data-docx-dialog="pageNumbers"]');

test('the Insert menu opens the dialog, and Apply restarts the section in one undo step', async () => {
  const view = mountEditorTree(() => h(DocxEditorMenu), TWO_SECTIONS);
  await flush();
  const editor = view.editor();
  const paragraphId = editor.surface!.session.paragraphIds()[1]!;
  editor.surface!.setSelection({
    anchor: { paragraphId, offset: 0 },
    head: { paragraphId, offset: 0 },
  });
  await flush();
  const trigger = view.container.querySelector(
    '[data-menu="insert"] .docx-menubar__trigger'
  ) as HTMLButtonElement;
  trigger.focus();
  trigger.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
  await flush();
  expect(view.container.querySelector('[data-slot="insert.header"]')).not.toBeNull();
  expect(view.container.querySelector('[data-slot="insert.footer"]')).not.toBeNull();
  const row = view.container.querySelector('[data-slot="insert.pageNumbers"]') as HTMLElement;
  expect(row.getAttribute('aria-disabled')).not.toBe('true');
  row.click();
  await flush();
  expect(dialog()).not.toBeNull();
  const format = dialog()!.querySelector('select') as HTMLSelectElement;
  expect(format.value).toBe('upperRoman');
  format.value = 'lowerRoman';
  format.dispatchEvent(new Event('change', { bubbles: true }));
  const radios = dialog()!.querySelectorAll<HTMLInputElement>('input[type="radio"]');
  expect(radios[0]!.checked).toBe(true);
  radios[1]!.click();
  await flush();
  const apply = [...dialog()!.querySelectorAll('button')].find(
    (node) => node.textContent?.trim() === 'Apply'
  ) as HTMLButtonElement;
  apply.click();
  await flush();
  expect(dialog()).toBeNull();
  expect(editor.snapshot().pageSetup).toMatchObject({
    pageNumberFormat: 'lowerRoman',
    pageNumberStart: 1,
  });
  editor.exec({ type: 'undo' });
  expect(editor.snapshot().pageSetup?.pageNumberStart).toBeUndefined();
});
