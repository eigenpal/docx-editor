/* eslint-disable react-hooks/rules-of-hooks -- Vue composables in defineComponent setup */
// The Vue twin of `packages/react/test/paragraph-style-list.test.tsx`: the style list leaves
// out hidden and semi-hidden styles that the selection does not use (#2638).

import './dom-setup.ts';

import { afterEach, expect, test } from 'bun:test';
import { createApp, defineComponent, h } from 'vue';
import { zipSync, strToU8 } from 'fflate';
import { DocxEditorRoot } from '../src/editor/DocxEditorRoot';
import { DocxEditorViewport } from '../src/editor/DocxEditorViewport';
import { DocxEditorContent } from '../src/editor/DocxEditorContent';
import { DocxEditorToolbar } from '../src/editor/toolbar';
import { mountEditorTree } from './helpers/mount';
import { useParagraphStyle } from '../src/editor/toolbar/useParagraphStyle';
import { flush } from './helpers/fixtures.ts';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const CT = 'http://schemas.openxmlformats.org/package/2006/content-types';
const REL = 'http://schemas.openxmlformats.org/package/2006/relationships';
const OD = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument';
const STYLES_REL = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles';

const style = (id: string, name: string, extra = '', attrs = '') =>
  `<w:style w:type="paragraph"${attrs} w:styleId="${id}"><w:name w:val="${name}"/>${extra}</w:style>`;

function source(bodyStyle: string | null, settings = '', tableOnly = false): Uint8Array {
  const pPr = bodyStyle ? `<w:pPr><w:pStyle w:val="${bodyStyle}"/></w:pPr>` : '';
  return zipSync({
    '[Content_Types].xml': strToU8(
      `<Types xmlns="${CT}">` +
        '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
        '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>' +
        '<Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/>' +
        '<Override PartName="/word/settings.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.settings+xml"/></Types>'
    ),
    '_rels/.rels': strToU8(
      `<Relationships xmlns="${REL}"><Relationship Id="rId1" Type="${OD}" Target="word/document.xml"/></Relationships>`
    ),
    'word/_rels/document.xml.rels': strToU8(
      `<Relationships xmlns="${REL}"><Relationship Id="rIdStyles" Type="${STYLES_REL}" Target="styles.xml"/><Relationship Id="prefs" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/settings" Target="settings.xml"/></Relationships>`
    ),
    'word/settings.xml': strToU8(`<w:settings xmlns:w="${W}">${settings}</w:settings>`),
    'word/styles.xml': strToU8(
      `<w:styles xmlns:w="${W}">` +
        '<w:style w:type="table" w:styleId="Grid" w:customStyle="true"><w:name w:val="Grid"/></w:style>' +
        (tableOnly
          ? ''
          : style('FootnoteText', 'footnote text', '<w:semiHidden/><w:unhideWhenUsed/>') +
            style('Internal', 'Internal', '<w:hidden/>') +
            style('Plain', 'Plain', '<w:aliases w:val="Body copy"/>', ' w:customStyle="true"') +
            style('SubHead', 'Sub Head', '<w:uiPriority w:val="2"/><w:qFormat/>') +
            style('Normal', 'Normal', '<w:qFormat/>', ' w:default="1"')) +
        '</w:styles>'
    ),
    'word/document.xml': strToU8(
      `<w:document xmlns:w="${W}"><w:body><w:p>${pPr}<w:r><w:t>hello</w:t></w:r></w:p></w:body></w:document>`
    ),
  });
}

const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const cleanup of cleanups.splice(0)) cleanup();
});

const Probe = defineComponent({
  setup() {
    const { options } = useParagraphStyle();
    return () =>
      h(
        'output',
        { 'data-testid': 'ids' },
        options.value.map((option) => option.styleId).join(',')
      );
  },
});

async function listed(bodyStyle: string | null): Promise<string> {
  const container = document.createElement('div');
  document.body.appendChild(container);
  const app = createApp({
    render: () =>
      h(
        DocxEditorRoot,
        { document: source(bodyStyle) },
        {
          default: () => [
            h(Probe),
            h(DocxEditorViewport, null, { default: () => [h(DocxEditorContent)] }),
          ],
        }
      ),
  });
  app.mount(container);
  cleanups.push(() => {
    app.unmount();
    container.remove();
  });
  await flush();
  return container.querySelector('[data-testid="ids"]')?.textContent ?? '';
}

test('quick styles come first, and hidden and unused semi-hidden styles are left out', async () => {
  expect(await listed(null)).toBe('Normal,SubHead,Plain');
});

test('a semi-hidden style is listed while the selection uses it', async () => {
  expect(await listed('FootnoteText')).toBe('Normal,SubHead,Plain,FootnoteText');
});

test('a hidden style is listed while the selection uses it', async () => {
  expect(await listed('Internal')).toBe('Normal,SubHead,Plain,Internal');
});

test('the picker separates references from choices and resets the document filter when it closes', async () => {
  const bytes = source(
    'SubHead',
    '<w:stylePaneFormatFilter w:customStyles="1" w:alternateStyleNames="1" w:tableStyles="1"/>'
  );
  const { root, trigger, press } = await picker(bytes);
  const items = () => Array.from(root.querySelectorAll<HTMLElement>('.docx-toolbar__style-item'));
  expect(trigger.textContent).toBe('Sub Head');
  await press(trigger);
  expect(items().map((e) => e.textContent)).toEqual(['Body copy']);
  expect(root.querySelector('[aria-disabled="true"]')?.textContent).toContain('Grid');
  await press(root.querySelector<HTMLElement>('.docx-toolbar__style-filter')!);
  expect(items().length).toBeGreaterThan(1);
  await press(trigger);
  await press(trigger);
  expect(items()).toHaveLength(1);
  await press(items()[0]!);
  expect(trigger.textContent).toBe('Body copy');
  expect(root.querySelector('[role="listbox"]')).toBeNull();
});

async function picker(bytes: Uint8Array) {
  const view = mountEditorTree(() => [h(DocxEditorToolbar)], bytes);
  cleanups.push(() => view.unmount());
  await flush();
  const press = async (button: HTMLElement) => {
    button.click();
    await flush();
  };
  const root = view.container.querySelector('[data-slot="styles.style"]')!;
  const trigger = root.querySelector<HTMLElement>('.docx-toolbar__style-trigger')!;
  return { root, trigger, press };
}

test('mixed style types keep the requested order in the menu', async () => {
  const { root, trigger, press } = await picker(
    source(
      null,
      '<w:stylePaneFormatFilter w:tableStyles="1"/><w:stylePaneSortMethod w:val="name"/>'
    )
  );
  await press(trigger);
  const items = Array.from(root.querySelectorAll('[role="option"]'));
  expect(items[0]!.getAttribute('aria-disabled')).toBe('true');
  expect(items[0]!.textContent).toContain('Grid');
  expect(items[1]!.textContent).toContain('Normal');
  await press(items[0] as HTMLElement);
  expect(trigger.getAttribute('aria-expanded')).toBe('true');
});

test('a document with table styles alone can show read-only references', async () => {
  const { root, trigger, press } = await picker(
    source(null, '<w:stylePaneFormatFilter w:tableStyles="1"/>', true)
  );
  expect(trigger.hasAttribute('disabled')).toBe(false);
  await press(trigger);
  expect(root.querySelectorAll('[role="option"]')).toHaveLength(1);
  expect(root.querySelector('[aria-disabled="true"]')?.textContent).toContain('Grid');
  expect(root.querySelector('.docx-toolbar__style-item')).toBeNull();
});
