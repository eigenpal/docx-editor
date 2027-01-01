// The Vue twin of `packages/react/test/link-row-chrome.test.tsx`.

import './dom-setup.ts';
import { afterEach, expect, test } from 'bun:test';
import { createApp, defineComponent, h } from 'vue';
import { strToU8, unzipSync, zipSync } from 'fflate';
import type { DocxEditorInstance } from '@docx-editor.dev/core/editor';
import { DocxEditor } from '../src/components/DocxEditor';
import { DocxEditorRoot } from '../src/editor/DocxEditorRoot';
import { DocxEditorViewport } from '../src/editor/DocxEditorViewport';
import { DocxEditorContent } from '../src/editor/DocxEditorContent';
import { DocxEditorToolbar } from '../src/editor/toolbar';
import { useHyperlinkPopup } from '../src/editor/useHyperlinkPopup';
import { docx, flush } from './helpers/fixtures';

const SOURCE = docx('<w:p><w:r><w:t>Visit example today</w:t></w:r></w:p>');
const PID = '/word/document.xml#0.0.0';
const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const cleanup of cleanups.splice(0)) cleanup();
});

async function mount(hyperlinkPopup: boolean, source = SOURCE) {
  const container = document.createElement('div');
  document.body.append(container);
  let instance: DocxEditorInstance | null = null;
  const app = createApp({
    render: () =>
      h(DocxEditor, {
        document: source,
        hyperlinkPopup,
        onReady: (editor: unknown) => {
          instance = editor as DocxEditorInstance;
        },
      }),
  });
  app.mount(container);
  cleanups.push(() => {
    app.unmount();
    container.remove();
  });
  await flush();
  instance!.surface!.setSelection({
    anchor: { paragraphId: PID, offset: 6 },
    head: { paragraphId: PID, offset: 13 },
  });
  await flush();
  return { container, editor: () => instance! };
}

function located(location: string) {
  const links = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
  const zip = unzipSync(
    docx(
      `<w:p xmlns:r="${links}"><w:hyperlink w:docLocation="${location}" r:id="rId9"><w:r><w:t>Example</w:t></w:r></w:hyperlink></w:p>`
    )
  );
  zip['word/_rels/document.xml.rels'] = strToU8(
    `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId9" Type="${links}/hyperlink" Target="https://example.com" TargetMode="External"/></Relationships>`
  );
  return zipSync(zip);
}

test('loading another location at the same link ID dismisses the old destination', async () => {
  const { container, editor } = await mount(true, located('Totals'));
  const point = { paragraphId: PID, offset: 3 };
  editor().surface!.setSelection({ anchor: point, head: point });
  await flush();
  container.querySelector<HTMLElement>('a.docx-hyperlink')!.click();
  await flush();
  expect(popup(container)).not.toBeNull();
  editor().load(located('Data'));
  await flush();
  expect(editor().query({ type: 'hyperlinkAt' })?.docLocation).toBe('Data');
  expect(popup(container)).toBeNull();
});

test.each(['apply', 'unlink', 'url'])(
  'the old %s action cannot use the next document before the popup rerenders',
  async (action) => {
    const { container, editor } = await mount(true, located('Totals'));
    const requested: unknown[] = [];
    editor().on('hyperlinkNavigate', (event) => {
      event.preventDefault();
      requested.push(event.docLocation);
    });
    const point = { paragraphId: PID, offset: 3 };
    editor().surface!.setSelection({ anchor: point, head: point });
    await flush();
    container.querySelector<HTMLElement>('a.docx-hyperlink')!.click();
    await flush();
    const control = (name: string) =>
      container.querySelector<HTMLElement>(`[data-testid="hyperlink-popup-${name}"]`)!;
    if (action === 'apply') {
      control('edit').click();
      await flush();
      const text = control('text') as HTMLInputElement;
      text.value = 'Draft';
      text.dispatchEvent(new Event('input', { bubbles: true }));
      await flush();
    }
    const button = control(action);
    editor().load(located('Data'));
    button.click();
    await flush();
    expect(editor().surface!.session.bodyText()).toBe('Example');
    expect(editor().query({ type: 'hyperlinkAt' })?.docLocation).toBe('Data');
    expect(requested).toEqual([]);
    expect(popup(container)).toBeNull();
  }
);

test('follow link sends the document location through the same command as a modifier click', async () => {
  const { container, editor } = await mount(true, located('Totals'));
  const requests: unknown[] = [];
  editor().on('hyperlinkNavigate', (event) => {
    event.preventDefault();
    requests.push([event.href, event.docLocation]);
  });
  const point = { paragraphId: PID, offset: 3 };
  editor().surface!.setSelection({ anchor: point, head: point });
  await flush();
  container.querySelector<HTMLElement>('a.docx-hyperlink')!.click();
  await flush();
  expect(requests).toEqual([]);
  const action = container.querySelector<HTMLElement>('[data-testid="hyperlink-popup-url"]')!;
  expect(action.textContent).toBe('https://example.com');
  action.click();
  await flush();
  expect(requests).toEqual([['https://example.com', 'Totals']]);
  expect(container.querySelector('[data-testid="hyperlink-popup"]')).toBeNull();
});

async function openContextMenu(container: HTMLElement): Promise<HTMLElement> {
  container
    .querySelector('.docx-paginated-surface')!
    .dispatchEvent(
      new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 120, clientY: 140 })
    );
  await flush();
  return container.querySelector<HTMLElement>('[role="menu"] [data-slot="text.link"]')!;
}

const toolbarLink = (container: HTMLElement) =>
  container.querySelector<HTMLButtonElement>('.docx-toolbar button[data-slot="text.link"]')!;
const popup = (container: HTMLElement) =>
  container.querySelector('[data-testid="hyperlink-popup"]');

test('with the packaged popover, the row and the button are enabled', async () => {
  const { container } = await mount(true);
  expect(toolbarLink(container).disabled).toBe(false);
  expect((await openContextMenu(container)).getAttribute('aria-disabled')).toBeNull();
});

test('without a link UI, the row and the button are disabled with a reason', async () => {
  const { container } = await mount(false);
  const button = toolbarLink(container);
  expect(button.disabled).toBe(true);
  expect(button.title).toBe("Links can't be added here");
  const row = await openContextMenu(container);
  expect(row.getAttribute('aria-disabled')).toBe('true');
  expect(row.title).toBe("Links can't be added here");
  row.click();
  await flush();
  expect(popup(container)).toBeNull();
});

test("a host's own link UI enables both controls, and they open it", async () => {
  const { container, editor } = await mount(false);
  let requests = 0;
  const unregister = editor().setHyperlinkChrome({ onRequest: () => (requests += 1) });
  await flush();
  const button = toolbarLink(container);
  expect(button.disabled).toBe(false);
  button.click();
  expect(requests).toBe(1);
  const row = await openContextMenu(container);
  expect(row.getAttribute('aria-disabled')).toBeNull();
  row.click();
  await flush();
  expect(requests).toBe(2);
  expect(container.querySelector('[role="menu"].docx-contextmenu')).toBeNull();
  expect(popup(container)).toBeNull();

  unregister();
  await flush();
  expect(toolbarLink(container).disabled).toBe(true);
});

const HostLinkPanel = defineComponent({
  setup() {
    // eslint-disable-next-line react-hooks/rules-of-hooks -- a Vue composable in setup
    const { state } = useHyperlinkPopup();
    return () => h('output', { 'data-testid': 'host-link-panel' }, state.value.mode);
  },
});

test('a host panel that calls useHyperlinkPopup() keeps the controls working', async () => {
  const container = document.createElement('div');
  document.body.append(container);
  let instance: DocxEditorInstance | null = null;
  const app = createApp({
    render: () =>
      h(
        DocxEditorRoot,
        {
          document: SOURCE,
          onReady: (editor: unknown) => {
            instance = editor as DocxEditorInstance;
          },
        },
        {
          default: () => [
            h(
              DocxEditorToolbar,
              { preset: false, overflow: false },
              { default: () => [h(DocxEditorToolbar.Link)] }
            ),
            h(DocxEditorViewport, null, { default: () => h(DocxEditorContent) }),
            h(HostLinkPanel),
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
  instance!.surface!.setSelection({
    anchor: { paragraphId: PID, offset: 6 },
    head: { paragraphId: PID, offset: 13 },
  });
  await flush();
  const button = container.querySelector<HTMLButtonElement>('button[data-slot="text.link"]')!;
  expect(button.disabled).toBe(false);
  button.click();
  await flush();
  expect(container.querySelector('[data-testid="host-link-panel"]')!.textContent).toBe('editing');
});

test('a caret inside a word opens the panel with that word, and Apply links it', async () => {
  const { container, editor } = await mount(true);
  editor().surface!.setSelection({
    anchor: { paragraphId: PID, offset: 8 },
    head: { paragraphId: PID, offset: 8 },
  });
  await flush();
  toolbarLink(container).click();
  await flush();
  const text = container.querySelector<HTMLInputElement>('[data-testid="hyperlink-popup-text"]')!;
  expect(text.value).toBe('example');
  const url = container.querySelector<HTMLInputElement>(
    '[data-testid="hyperlink-popup-url-input"]'
  )!;
  url.value = 'https://example.com';
  url.dispatchEvent(new Event('input', { bubbles: true }));
  await flush();
  container.querySelector<HTMLButtonElement>('[data-testid="hyperlink-popup-apply"]')!.click();
  await flush();
  const [link] = editor().surface!.hyperlinks.linksInCaretParagraph();
  expect(link?.text).toBe('example');
  expect(editor().surface!.session.bodyText()).toBe('Visit example today');
});

/** A keydown with the fields that happy-dom's constructor may leave out. */
function keydown(key: string, init: { isComposing?: boolean; keyCode?: number } = {}) {
  const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true });
  Object.defineProperty(event, 'isComposing', { value: init.isComposing ?? false });
  Object.defineProperty(event, 'keyCode', { value: init.keyCode ?? 0 });
  return event;
}

test('Enter or Escape that an input method owns neither applies nor dismisses the panel', async () => {
  const { container, editor } = await mount(true);
  toolbarLink(container).click();
  await flush();
  const url = container.querySelector<HTMLInputElement>(
    '[data-testid="hyperlink-popup-url-input"]'
  )!;
  url.value = 'https://typed.example';
  url.dispatchEvent(new Event('input', { bubbles: true }));
  // An ordinary key lets the document classify the keys that commit a composition.
  url.dispatchEvent(keydown('Shift'));
  await flush();

  // Enter and Escape during the composition belong to the input method.
  url.dispatchEvent(keydown('Enter', { isComposing: true }));
  url.dispatchEvent(keydown('Escape', { isComposing: true }));
  await flush();
  expect(popup(container)).not.toBeNull();
  // Safari sends the commit Enter after `compositionend`, with keyCode 229.
  url.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true }));
  url.dispatchEvent(keydown('Enter', { keyCode: 229 }));
  await flush();
  expect(popup(container)).not.toBeNull();
  expect(editor().surface!.hyperlinks.linksInCaretParagraph()).toHaveLength(0);

  // The next Enter is the user's own and applies the link.
  url.dispatchEvent(keydown('Enter'));
  await flush();
  expect(popup(container)).toBeNull();
  const [link] = editor().surface!.hyperlinks.linksInCaretParagraph();
  expect(link?.href).toBe('https://typed.example');
});
