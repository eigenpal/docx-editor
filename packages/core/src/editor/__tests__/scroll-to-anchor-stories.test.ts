import { afterEach, describe, expect, test } from 'bun:test';
import { strToU8, unzipSync, zipSync } from 'fflate';
import { caretAt } from '../../layout/semantic-interaction.ts';
import { HEADER_R_ID, FOOTNOTE_SCOPE_ID, storyParityDocx } from './story-parity-fixture.ts';
import {
  anchorDocx,
  FILLER,
  mountAnchorEditor,
  replacePart,
  TARGET_ID,
  W14,
} from './scroll-to-anchor-fixture.ts';

const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const cleanup of cleanups.splice(0).reverse()) cleanup();
});

function mount(...args: Parameters<typeof mountAnchorEditor>) {
  const mounted = mountAnchorEditor(...args);
  cleanups.push(mounted.destroy);
  return mounted;
}

function withTarget(bytes: Uint8Array, part: string) {
  return replacePart(bytes, part, (xml) =>
    xml.replace(
      '<w:p><w:r><w:t>Beta',
      `<w:p xmlns:w14="${W14}" w14:paraId="${TARGET_ID}"><w:r><w:t>Beta`
    )
  );
}

function storyDocument(part: string) {
  return withTarget(
    replacePart(storyParityDocx(), 'word/document.xml', (xml) =>
      xml.replace('<w:body>', `<w:body>${FILLER}`)
    ),
    part
  );
}

/**
 * Top of the painted line that holds the target, in scroller pixels, from the inline positions of
 * the line and its parents. It uses no lookup of the engine, so a wrong story box cannot agree
 * with itself.
 */
function paintedTop(host: HTMLElement, pageIndex: number, paragraphId: string): number {
  const line = host.querySelector<HTMLElement>(
    `.docx-page[data-page-index="${pageIndex}"] [data-paragraph-id="${paragraphId}"] .docx-line`
  );
  expect(line?.textContent).toContain('Beta');
  let top = 0;
  let element: HTMLElement | null = line;
  for (; element; element = element.parentElement) {
    // A line inside a snapped paragraph is laid out larger, then scaled back.
    const snap = Number(
      element.parentElement?.closest<HTMLElement>('[data-docx-scaled]')?.dataset.docxScaled ?? 1
    );
    top += (Number.parseFloat(element.style.top) || 0) / snap;
    if (element.classList.contains('docx-page')) break;
  }
  expect(element).not.toBeNull();
  return top;
}

describe('scrollToAnchor across document regions', () => {
  for (const part of ['header1.xml', 'footer1.xml', 'footnotes.xml', 'endnotes.xml']) {
    test(`reveals unopened ${part} without changing editing scope`, () => {
      const { editor, scroller, host } = mount(storyDocument(`word/${part}`));
      const surface = editor.surface!;
      const selection = surface.state().selection;
      const snapshot = editor.snapshot();
      const paragraphId = surface.session.nodeIdOf(TARGET_ID)!;
      expect(paragraphId).toBeTruthy();
      scroller.scrollTop = 50_000;
      expect(editor.scrollToAnchor({ paraId: TARGET_ID, search: 'Beta' })).toBe(true);
      expect(scroller.scrollTop).toBeLessThan(50_000);
      const layout = surface.layout();
      const caret = caretAt(layout, { paragraphId, offset: 0 })!;
      expect(caret).not.toBeNull();
      const page = layout.pages.find((page) => page.index === caret.pageIndex)!;
      const scale = (editor.getZoom() * 96) / 72;
      const top = paintedTop(host, page.index, paragraphId);
      const height = caret.height * scale;
      expect(top).toBeGreaterThanOrEqual(scroller.scrollTop);
      expect(top + height).toBeLessThanOrEqual(scroller.scrollTop + scroller.clientHeight);
      // At the start of the view, a position measured from the wrong box is wrong by its distance.
      expect(editor.scrollToAnchor({ paraId: TARGET_ID, search: 'Beta' }, { block: 'start' })).toBe(
        true
      );
      expect(paintedTop(host, page.index, paragraphId) - scroller.scrollTop).toBeCloseTo(24, 3);
      expect(surface.activeScope()).toEqual({ kind: 'body' });
      expect(surface.state().selection).toEqual(selection);
      expect(editor.snapshot().canUndo).toBe(snapshot.canUndo);
      if (part === 'header1.xml' || part === 'footer1.xml') expect(caret.pageIndex).toBe(0);
      // The painted line is in its own region of the page: above the body text, below it, or in
      // the note area.
      const bodyTop = page.contentBox.y * scale;
      const bodyBottom = (page.contentBox.y + page.contentBox.height) * scale;
      if (part === 'header1.xml') expect(top + height).toBeLessThanOrEqual(bodyTop);
      else if (part === 'footer1.xml') expect(top).toBeGreaterThan(bodyBottom);
      else {
        const area = (part === 'footnotes.xml' ? page.footnotes : page.endnotes)!.box;
        expect(top).toBeGreaterThanOrEqual(area.y * scale);
        expect(top + height).toBeLessThanOrEqual((area.y + area.height) * scale + 0.01);
      }
    });
  }

  for (const scope of ['header', 'note'] as const) {
    test(`reveals body content while preserving an open ${scope}`, () => {
      const { editor } = mount(storyDocument('word/document.xml'));
      const surface = editor.surface!;
      const entered =
        scope === 'header'
          ? surface.enterHeaderFooter({ rId: HEADER_R_ID })
          : surface.enterNote(FOOTNOTE_SCOPE_ID);
      expect(entered).toBe(true);
      const before = surface.state().selection;
      const activeScope = surface.activeScope();
      expect(editor.scrollToAnchor({ paraId: TARGET_ID })).toBe(true);
      expect(surface.activeScope()).toEqual(activeScope);
      expect(surface.state().selection).toEqual(before);
    });
  }

  test('refuses an ambiguous paraId without choosing another region', () => {
    const bytes = withTarget(storyDocument('word/header1.xml'), 'word/footer1.xml');
    const { editor, scroller, scrollCalls } = mount(bytes);
    const surface = editor.surface!;
    expect(surface.session.paragraphAnchors().ambiguousParaIds.has(TARGET_ID)).toBe(true);
    scroller.scrollTop = 500;
    const selection = surface.state().selection;
    expect(editor.scrollToAnchor({ paraId: TARGET_ID })).toBe(false);
    expect(scrollCalls()).toBe(0);
    expect(scroller.scrollTop).toBe(500);
    expect(surface.state().selection).toEqual(selection);
  });

  test('refuses a header that has no laid-out occurrence', () => {
    const bytes = replacePart(storyDocument('word/header1.xml'), 'word/document.xml', (xml) =>
      xml.replace(/<w:headerReference[^>]*\/>/, '')
    );
    const { editor, scrollCalls } = mount(bytes);
    expect(editor.scrollToAnchor({ paraId: TARGET_ID })).toBe(false);
    expect(scrollCalls()).toBe(0);
  });

  test('resolves against a pending replacement document', () => {
    const { editor, scroller } = mount(storyParityDocx());
    const parts = unzipSync(anchorDocx());
    // Force deferred opening without creating a large layout.
    parts['word/filler.bin'] = strToU8(
      Array.from(
        { length: 30_000 },
        (_, i) => `Filler line ${i} carrying ordinary sentence text.\n`
      ).join('')
    );
    parts['[Content_Types].xml'] = strToU8(
      new TextDecoder()
        .decode(parts['[Content_Types].xml'])
        .replace(
          '</Types>',
          '<Default Extension="bin" ContentType="application/octet-stream"/></Types>'
        )
    );
    editor.load(zipSync(parts));
    expect(editor.snapshot().isOpening).toBe(true);
    expect(editor.scrollToAnchor({ paraId: TARGET_ID })).toBe(true);
    expect(editor.snapshot().isOpening).toBe(false);
    expect(scroller.scrollTop).toBeGreaterThan(0);
  });
});
