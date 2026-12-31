// The Replace field of the Find panel: Ctrl+H (Cmd+Shift+H on macOS) opens it, Replace and
// Replace all change the document through the shared search session, and viewing mode has no
// Replace at all. The React twin is `packages/react/test/navigation-find-replace.test.tsx`.

import './dom-setup.ts';

import { afterEach, describe, expect, test } from 'bun:test';
import { h, nextTick } from 'vue';
import { zipSync, strToU8 } from 'fflate';
import { DocxEditorNavigation } from '../src/editor/navigation';
import { flush, mountEditorTree, type MountedEditor } from './helpers/mount';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const CT = 'http://schemas.openxmlformats.org/package/2006/content-types';
const REL = 'http://schemas.openxmlformats.org/package/2006/relationships';
const OD = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument';

function docx(body: string): Uint8Array {
  return zipSync({
    '[Content_Types].xml': strToU8(
      `<Types xmlns="${CT}">` +
        '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
        '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>' +
        '</Types>'
    ),
    '_rels/.rels': strToU8(
      `<Relationships xmlns="${REL}"><Relationship Id="rId1" Type="${OD}" Target="word/document.xml"/></Relationships>`
    ),
    'word/document.xml': strToU8(
      `<w:document xmlns:w="${W}"><w:body>${body}</w:body></w:document>`
    ),
  });
}

const p = (text: string) => `<w:p><w:r><w:t xml:space="preserve">${text}</w:t></w:r></w:p>`;
const SOURCE = docx(p('Supplier pays Supplier.') + p('The Supplier signs.'));
const FIELD_SOURCE = docx(
  '<w:p><w:fldSimple w:instr=" DOCPROPERTY Client "><w:r><w:t>Supplier</w:t></w:r>' +
    '<w:r><w:sym w:font="Wingdings" w:char="F04A"/></w:r></w:fldSimple></w:p>'
);
const FIELD_REASON =
  "This match is in a field that also holds an object, such as a picture, so it wasn't replaced. Edit the field instead.";
const FIND_QUERY = '[data-docx-nav-panel="find"] .docx-nav__search-input';

const mounted: MountedEditor[] = [];
afterEach(() => {
  for (const view of mounted.splice(0)) view.unmount();
});

function mountPane(
  props: Record<string, unknown> = {},
  rootProps: Record<string, unknown> = {},
  source: Uint8Array = SOURCE
): MountedEditor {
  const view = mountEditorTree(
    () => [],
    source,
    () => [h(DocxEditorNavigation, props)],
    undefined,
    rootProps
  );
  mounted.push(view);
  return view;
}

async function chord(target: Element, init: KeyboardEventInit) {
  const event = new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init });
  target.dispatchEvent(event);
  await nextTick();
  await nextTick();
  return event;
}

async function onApplePlatform(body: () => Promise<void>) {
  Object.defineProperty(navigator, 'platform', { configurable: true, value: 'MacIntel' });
  try {
    await body();
  } finally {
    delete (navigator as unknown as { platform?: string }).platform;
  }
}

async function type(input: HTMLInputElement, value: string) {
  input.value = value;
  input.dispatchEvent(new Event('input', { bubbles: true }));
  await flush();
}

const q = (root: ParentNode, selector: string) => root.querySelector(selector) as HTMLElement;
const pageText = (root: ParentNode) =>
  [...root.querySelectorAll('[data-paragraph-id]')].map((node) => node.textContent).join('|');

describe('Find panel Replace', () => {
  test('says why a match in a field with an object is not replaced', async () => {
    const view = mountPane({ defaultOpen: true, defaultTab: 'find' }, {}, FIELD_SOURCE);
    await flush();
    const input = q(view.container, FIND_QUERY) as HTMLInputElement;
    await type(input, 'Supplier');
    await chord(input, { key: 'h', ctrlKey: true });
    await flush();
    // The first press can only go to the match.
    for (let press = 0; press < 2; press += 1) {
      q(view.container, '.docx-nav__replace-button').click();
      await flush();
    }
    expect(q(view.container, '.docx-nav__replace-status').textContent).toBe(FIELD_REASON);
    expect(pageText(view.container)).toContain('Supplier');
  });

  test('Ctrl+H opens Find with the Replace field and focuses the query when it is empty', async () => {
    const view = mountPane();
    await flush();
    const scroller = q(view.container, '.docx-editor__scroll-container');
    expect((await chord(scroller, { key: 'h', ctrlKey: true })).defaultPrevented).toBe(true);
    await flush();
    expect(q(view.container, '.docx-nav').getAttribute('data-open')).toBe('true');
    expect(q(view.container, '.docx-nav__replace-toggle').getAttribute('aria-expanded')).toBe(
      'true'
    );
    expect(q(view.container, '.docx-nav__replace-input')).not.toBeNull();
    expect(document.activeElement).toBe(q(view.container, FIND_QUERY));
  });

  test('Ctrl+H with a query focuses the Replace field', async () => {
    const view = mountPane({ defaultOpen: true, defaultTab: 'find' });
    await flush();
    const input = q(view.container, FIND_QUERY) as HTMLInputElement;
    await type(input, 'Supplier');
    await chord(input, { key: 'h', ctrlKey: true });
    await flush();
    expect(document.activeElement).toBe(q(view.container, '.docx-nav__replace-input'));
    // A second press with the field already on screen focuses it again.
    input.focus();
    await chord(input, { key: 'h', ctrlKey: true });
    expect(document.activeElement).toBe(q(view.container, '.docx-nav__replace-input'));
  });

  test('takes Cmd+Shift+H on Apple platforms and leaves Cmd+H to the system', async () => {
    const view = mountPane();
    await flush();
    const scroller = q(view.container, '.docx-editor__scroll-container');
    await onApplePlatform(async () => {
      expect((await chord(scroller, { key: 'h', metaKey: true })).defaultPrevented).toBe(false);
      // Ctrl+H deletes backward in macOS text.
      expect((await chord(scroller, { key: 'h', ctrlKey: true })).defaultPrevented).toBe(false);
      const replace = await chord(scroller, { key: 'h', metaKey: true, shiftKey: true });
      expect(replace.defaultPrevented).toBe(true);
    });
    await flush();
    expect(q(view.container, '.docx-nav__replace-input')).not.toBeNull();
  });

  test('findShortcut={false} leaves Ctrl+H to the browser', async () => {
    const view = mountPane({ findShortcut: false });
    await flush();
    const scroller = q(view.container, '.docx-editor__scroll-container');
    expect((await chord(scroller, { key: 'h', ctrlKey: true })).defaultPrevented).toBe(false);
    expect(q(view.container, '.docx-nav').getAttribute('data-open')).toBe('false');
  });

  test('Replace and Replace all change the document and report the count', async () => {
    const view = mountPane({ defaultOpen: true, defaultTab: 'find' });
    await flush();
    q(view.container, '.docx-nav__replace-toggle').click();
    await flush();
    await type(q(view.container, FIND_QUERY) as HTMLInputElement, 'Supplier');
    await type(q(view.container, '.docx-nav__replace-input') as HTMLInputElement, 'Vendor');
    const [replace, replaceAll] = [
      ...view.container.querySelectorAll<HTMLButtonElement>('.docx-nav__replace-button'),
    ];
    // The first Replace goes to a match; the second replaces it.
    replace!.click();
    await flush();
    expect(pageText(view.container)).toContain('Supplier pays Supplier.');
    replace!.click();
    await flush();
    expect(pageText(view.container)).toContain('Vendor pays Supplier.');
    replaceAll!.click();
    await flush();
    expect(pageText(view.container)).toContain('Vendor pays Vendor.');
    expect(pageText(view.container)).toContain('The Vendor signs.');
    expect(q(view.container, '.docx-nav__replace-status').textContent).toBe('Replaced 2 matches.');
    expect(replace!.disabled).toBe(true);
    // Undo changes the document, so the status no longer describes it.
    view.editor().exec({ type: 'undo' });
    await flush();
    expect(q(view.container, '.docx-nav__replace-status').textContent).toBe('');
    expect(pageText(view.container)).toContain('Vendor pays Supplier.');
  });

  test('a query of spaces can be replaced', async () => {
    const view = mountPane({ defaultOpen: true, defaultTab: 'find' });
    await flush();
    q(view.container, '.docx-nav__replace-toggle').click();
    await flush();
    await type(q(view.container, FIND_QUERY) as HTMLInputElement, ' ');
    const replaceAll = view.container.querySelectorAll<HTMLButtonElement>(
      '.docx-nav__replace-button'
    )[1]!;
    expect(replaceAll.disabled).toBe(false);
    replaceAll.click();
    await flush();
    expect(pageText(view.container)).toContain('Supplierpays');
  });

  test('viewing mode shows no Replace', async () => {
    const view = mountPane({ defaultOpen: true, defaultTab: 'find' }, { mode: 'view' });
    await flush();
    expect(q(view.container, '.docx-nav__replace-toggle')).toBeNull();
    await chord(q(view.container, '.docx-editor__scroll-container'), { key: 'h', ctrlKey: true });
    await flush();
    expect(q(view.container, '.docx-nav__replace-input')).toBeNull();
    expect(document.activeElement).toBe(q(view.container, FIND_QUERY));
  });
});
