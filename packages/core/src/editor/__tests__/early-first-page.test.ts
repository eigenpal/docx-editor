// A very long document shows its first page while the rest of it still reads. That page is for
// reading: the editor still opens, and every way to end or overtake the open ends the page too.

import { GlobalRegistrator } from '@happy-dom/global-registrator';
if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();

import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { strFromU8, unzipSync } from 'fflate';
import { setDocumentPrefixMinCharsForTest } from '../../store/package/document-prefix.ts';
import { setSteppedPartReadForTest } from '../../store/package/ooxml-part-steps.ts';
import { createDocxEditor, type DocxEditorInstance } from '../docx-editor.ts';
import { queueTask } from '../sliced-steps.ts';
import { stubCollaborationModule, stubCollaborationSession } from './collaboration-test-module.ts';
import { docx } from './paginated-surface-fixtures.ts';
import { docx as withSettings } from './replace-all-matches-fixture.ts';
import { collectReviewItems } from '../../store/index.ts';
import type { EditorDiagnostic } from '../../contracts/diagnostics.ts';

const restores: (() => void)[] = [];
beforeAll(() => {
  restores.push(setSteppedPartReadForTest(0, 2_000), setDocumentPrefixMinCharsForTest(100_000));
});
afterAll(() => restores.forEach((restore) => restore()));

/** The revision marks of a paragraph (ST_LongHexNumber, ECMA-376 Part 1 §17.18.50). */
const RSIDS = ['rsidR', 'rsidRDefault', 'rsidP'].map((name) => ` w:${name}="00A1B2C3"`).join('');
const paragraphs = (count: number, name: string) =>
  Array.from(
    { length: count },
    (_, index) =>
      `<w:p${RSIDS}><w:r w:rsidRPr="00A1B2C3"><w:t>${name} paragraph ${index} of a long document</w:t></w:r></w:p>`
  ).join('');
/**
 * More than the 256 KiB of XML from which a document opens in steps. The revision marks give
 * that size with few pages: these tests have no viewport, so an open builds every page.
 */
const PARAGRAPHS = 1_700;
const longDocument = (name = 'Body', end = '') =>
  docx(paragraphs(PARAGRAPHS, name) + end + '<w:sectPr/>');

/** Checks between the tasks of the open, which run ahead of timers. */
async function until(check: () => boolean, timeoutMs = 4_000): Promise<void> {
  const start = Date.now();
  while (!check()) {
    if (Date.now() - start > timeoutMs) throw new Error('condition not reached in time');
    await new Promise<void>((resolve) => queueTask(resolve, window));
  }
}

const textOf = (container: HTMLElement) => container.textContent ?? '';
const showsEarly = (editor: DocxEditorInstance, container: HTMLElement) =>
  editor.surface === null && textOf(container).includes('paragraph 0');

async function opened(
  options: Partial<Parameters<typeof createDocxEditor>[0]> = {},
  name = 'Body'
): Promise<{ editor: DocxEditorInstance; container: HTMLElement }> {
  const container = options.container ?? document.createElement('div');
  if (!container.isConnected) document.body.append(container);
  const editor = createDocxEditor({
    document: longDocument(name),
    fonts: [],
    ...options,
    container,
  });
  await until(() => showsEarly(editor, container));
  return { editor, container };
}

function close({ editor, container }: { editor: DocxEditorInstance; container: HTMLElement }) {
  editor.destroy();
  expect(container.childElementCount).toBe(0);
  container.remove();
}

describe('the first page of a very long document', () => {
  test('shows for reading while the editor opens, then becomes the document', async () => {
    const page = await opened();
    const { editor, container } = page;
    expect(editor.snapshot().isOpening).toBe(true);
    expect(container.children.length).toBeGreaterThan(0);
    const layers = [...container.children];
    const indicator = container.querySelector('.docx-opening-indicator')!;
    // The indicator says that the document opens, and a host can put a button in it.
    expect(layers.filter((layer) => !layer.hasAttribute('inert'))).toEqual([indicator]);
    const early = [...container.querySelectorAll('[data-paragraph-id]')]
      .slice(0, 20)
      .map((node) => node.textContent);

    await until(() => !editor.snapshot().isOpening);
    expect(editor.surface).not.toBeNull();
    expect(container.querySelector('[inert]')).toBeNull();
    const pages = [...container.querySelectorAll('[data-paragraph-id]')];
    expect(pages.slice(0, 20).map((node) => node.textContent)).toEqual(early);
    expect(editor.surface!.session.bodyText()).toContain(`Body paragraph ${PARAGRAPHS - 1} `);
    close(page);
  });

  test('is the first page that the open reports', async () => {
    const events: EditorDiagnostic[] = [];
    const start = performance.now();
    const page = await opened({
      modules: [{ id: 'test-telemetry', onDiagnostic: (event) => events.push(event) }],
    });
    const shownMs = performance.now() - start;
    await until(() => events.some((event) => event.kind === 'document.open'));
    const open = events.find((event) => event.kind === 'document.open');
    if (open?.kind !== 'document.open' || open.outcome !== 'opened') throw new Error('no open');
    expect(open.firstPageMs).toBeLessThanOrEqual(Math.ceil(shownMs));
    close(page);
  });

  test('gives way to the document when a caller needs it at once', async () => {
    const page = await opened();
    const saved = await page.editor.save();
    const main = strFromU8(unzipSync(new Uint8Array(saved))['word/document.xml']!);
    // The whole document, not the blocks of the page.
    expect(main).toContain(`Body paragraph ${PARAGRAPHS - 1} `);
    expect(page.container.querySelector('[inert]')).toBeNull();
    close(page);
  });

  test('keeps its size when the last section has other pages', async () => {
    // The first w:sectPr (CT_SectPr, ECMA-376 Part 1 §17.6.18) comes long after the first page.
    const size = (width: number, height: number) =>
      `<w:sectPr><w:pgSz w:w="${width}" w:h="${height}"/></w:sectPr>`;
    const container = document.createElement('div');
    const editor = createDocxEditor({
      document: docx(
        paragraphs(PARAGRAPHS, 'Body') +
          `<w:p><w:pPr>${size(12240, 15840)}</w:pPr></w:p>` +
          paragraphs(50, 'Appendix') +
          size(15840, 12240)
      ),
      container,
      fonts: [],
    });
    const widths = new Set<string>();
    let early = false;
    await until(() => {
      early ||= showsEarly(editor, container);
      const page = container.querySelector<HTMLElement>('.docx-page');
      if (page) widths.add(page.style.width);
      return editor.surface !== null && !editor.snapshot().isOpening;
    });
    expect(early).toBe(true);
    expect([...widths]).toEqual(['816px']);
    editor.destroy();
  });

  test('hides the tracked changes that the file hides', async () => {
    // w:revisionView (CT_TrackChangesView, ECMA-376 Part 1 §17.15.1.69).
    const change =
      '<w:p><w:r><w:t xml:space="preserve">At </w:t></w:r>' +
      '<w:del w:id="1" w:author="Jo"><w:r><w:delText>nine</w:delText></w:r></w:del>' +
      '<w:ins w:id="2" w:author="Jo"><w:r><w:t>ten</w:t></w:r></w:ins></w:p>';
    const body = change + paragraphs(PARAGRAPHS, 'Body') + '<w:sectPr/>';
    for (const [setting, text] of [
      ['<w:revisionView w:insDel="0"/>', 'At ten'],
      ['<w:revisionView w:insDel="1"/>', 'At nineten'],
    ] as const) {
      const page = await opened({
        document: withSettings(body, setting),
        modules: [
          {
            id: 'review',
            review: {
              displayModes: ['all-markup', 'proposed', 'original'],
              collectReviewItems,
              revisionItemsOfParagraph: () => [],
            },
          },
        ],
      });
      const first = () => page.container.querySelector('[data-paragraph-id]')!.textContent;
      expect(first()).toBe(text);
      await until(() => !page.editor.snapshot().isOpening);
      expect(first()).toBe(text);
      close(page);
    }
  });

  test('ends when another document loads', async () => {
    const page = await opened();
    page.editor.load(longDocument('Second'));
    expect(textOf(page.container)).not.toContain('Body paragraph');
    await until(() => !page.editor.snapshot().isOpening);
    expect(textOf(page.container)).toContain('Second paragraph 0');
    expect(textOf(page.container)).not.toContain('Body paragraph');
    close(page);
  });

  test('ends when the editor leaves its element, and the document opens in the next one', async () => {
    const page = await opened();
    page.editor.detach();
    expect(page.container.childElementCount).toBe(0);
    const next = document.createElement('div');
    page.editor.attach(next);
    await until(() => page.editor.surface !== null && !page.editor.snapshot().isOpening);
    expect(textOf(next)).toContain('Body paragraph 0');
    expect(page.container.childElementCount).toBe(0);
    page.editor.destroy();
    page.container.remove();
  });

  test('ends with the editor', async () => {
    close(await opened());
  });

  test('ends when the rest of the document cannot be read', async () => {
    const container = document.createElement('div');
    const editor = createDocxEditor({
      document: longDocument('Body', '<w:p></w:r>'),
      container,
      fonts: [],
    });
    await until(() => showsEarly(editor, container));
    await until(() => !editor.snapshot().isOpening);
    expect(editor.surface).toBeNull();
    expect(textOf(container)).not.toContain('Body paragraph');
    // Nothing shows, so the element has no size of a page either.
    expect(container.getAttribute('style') ?? '').toBe('');
    editor.destroy();
  });

  test('shows the opening indicator that a host sets while the page shows', async () => {
    const page = await opened();
    const published: (HTMLElement | null)[] = [];
    page.editor.setOpeningIndicatorHost({ publish: (element) => published.push(element) });
    expect(published).toHaveLength(1);
    expect(page.container.contains(published[0]!)).toBe(true);
    // It moves below the pages of the document, and goes when the last one is laid out.
    await until(() => published.at(-1) === null);
    expect(page.editor.surface).not.toBeNull();
    close(page);
  });

  test('does not show in a room, whose document other people edit meanwhile', async () => {
    const container = document.createElement('div');
    const editor = createDocxEditor({
      document: longDocument(),
      container,
      fonts: [],
      modules: [stubCollaborationModule(stubCollaborationSession())],
    });
    let shown = false;
    await until(() => {
      shown ||= showsEarly(editor, container);
      return editor.surface !== null;
    });
    expect(shown).toBe(false);
    editor.destroy();
  });

  test('asks for its fonts before the rest is read, and the document lays out once', async () => {
    const requests: (readonly string[])[] = [];
    const page = await opened({
      fonts: (request) => {
        requests.push(request.families);
        return { sources: [] };
      },
    });
    const early = requests.length;
    expect(early).toBeGreaterThan(0);
    await until(() => !page.editor.snapshot().isOpening);
    expect(requests).toHaveLength(early);
    expect(page.editor.surface!.state().perf.fullPasses).toBe(1);
    close(page);
  });

  test('leaves the first keys to the document, which opens with its caret', async () => {
    getSelection()!.removeAllRanges();
    const page = await opened();
    // The page writes the browser's selection at its mount, as each document does.
    expect(page.container.contains(getSelection()!.anchorNode)).toBe(true);
    // A browser moves the selection to the parent of an element that goes away.
    const replaceChildren = page.container.replaceChildren.bind(page.container);
    page.container.replaceChildren = (...nodes) => {
      const held = page.container.contains(getSelection()!.anchorNode);
      replaceChildren(...nodes);
      if (held) getSelection()!.collapse(page.container, 0);
    };
    await until(() => !page.editor.snapshot().isOpening);
    const pages = page.container.querySelector('.docx-pages')!;
    expect(pages.contains(getSelection()!.anchorNode)).toBe(true);
    close(page);
  });

  test('leaves the selection of the host where it is', async () => {
    const text = document.createElement('p');
    text.textContent = 'A selection outside the editor';
    document.body.append(text);
    const page = await opened();
    getSelection()!.collapse(text.firstChild, 3);
    await until(() => !page.editor.snapshot().isOpening);
    expect(getSelection()!.anchorNode).toBe(text.firstChild);
    expect(getSelection()!.anchorOffset).toBe(3);
    close(page);
    text.remove();
  });

  /** A scroller around the editor that keeps its offset inside its content, as a browser does. */
  function scrolled() {
    const scroller = document.createElement('div');
    scroller.className = 'docx-editor__scroll-container';
    const container = document.createElement('div');
    scroller.append(container);
    document.body.append(scroller);
    const height = () =>
      Math.max(0, ...['height', 'minHeight'].map((name) => parseFloat(container.style[name]) || 0));
    let top = 0;
    const clamp = () => (top = Math.min(top, height()));
    Object.defineProperty(container, 'offsetHeight', { get: height });
    Object.defineProperty(scroller, 'scrollTop', { get: clamp, set: (next) => (top = next) });
    const replaceChildren = container.replaceChildren.bind(container);
    container.replaceChildren = (...nodes) => (replaceChildren(...nodes), void clamp());
    return { scroller, container };
  }

  test('keeps the place the reader scrolled to', async () => {
    const { scroller, container } = scrolled();
    const page = await opened({ container });
    scroller.scrollTop = 120;
    await until(() => page.editor.surface !== null);
    expect(scroller.scrollTop).toBe(120);
    expect(container.style.minHeight).toBe('');
    close(page);
    scroller.remove();
  });

  test('keeps the place a host scrolls to when it hears of the document', async () => {
    const { scroller, container } = scrolled();
    const page = await opened({ container });
    page.editor.on('change', ({ source }) => {
      if (source === 'load') scroller.scrollTop = 300;
    });
    await until(() => !page.editor.snapshot().isOpening);
    expect(scroller.scrollTop).toBe(300);
    close(page);
    scroller.remove();
  });
});
