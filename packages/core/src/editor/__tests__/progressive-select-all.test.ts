import { GlobalRegistrator } from '@happy-dom/global-registrator';
if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();

import { afterEach, expect, test } from 'bun:test';
import { serializeOoxmlPart } from '@docx-editor.dev/core/store';
import { mountPaginatedSurface, type PaginatedSurface } from '../paginated-surface.ts';
import {
  completeProgressiveOpen,
  continueProgressiveOpen,
  progressiveOpenPending,
} from '../surface-progressive-open.ts';
import { docx } from './paginated-surface-fixtures.ts';

let surface: PaginatedSurface;
let scroller: HTMLElement;
function open(last = '') {
  scroller = document.createElement('div');
  scroller.className = 'docx-editor__scroll-container';
  const container = document.createElement('div');
  scroller.append(container);
  document.body.append(scroller);
  const paragraphs = Array.from(
    { length: 128 },
    (_, i) => `<w:p><w:pPr><w:pageBreakBefore/></w:pPr><w:r><w:t>Line ${i}</w:t></w:r></w:p>`
  ).join('');
  const end = last ? `<w:p><w:r><w:t>${last}</w:t></w:r></w:p>` : '<w:p/>';
  const mounted = mountPaginatedSurface(container, docx(paragraphs + end + '<w:sectPr/>'), {
    progressiveOpen: true,
  } as Parameters<typeof mountPaginatedSurface>[2]);
  if (!mounted.ok) throw new Error(mounted.reason);
  surface = mounted.surface;
  expect(progressiveOpenPending(surface)).toBe(true);
  const ids = surface.session.paragraphIds();
  const expected = {
    anchor: { paragraphId: ids[0], offset: 0 },
    head: { paragraphId: ids.at(-1), offset: last.length },
  };
  surface.selectAll();
  expect(surface.state().selection).toEqual(expected);
  expect(progressiveOpenPending(surface)).toBe(true);
  return expected;
}

afterEach(() => {
  surface.destroy();
  scroller.remove();
});

test('the native echo and a later paint keep unplaced paragraphs in Select All', async () => {
  const selection = open();
  const before = serializeOoxmlPart(surface.session.part());
  await new Promise((resolve) => setTimeout(resolve, 10));
  document.dispatchEvent(new Event('selectionchange'));
  continueProgressiveOpen(surface, 0);
  expect(surface.state().selection).toEqual(selection);
  surface.deleteBackward();
  expect(surface.session.bodyText()).toBe('');
  expect(surface.session.paragraphIds()).toEqual([selection.head.paragraphId!]);
  completeProgressiveOpen(surface);
  surface.undo();
  expect(progressiveOpenPending(surface)).toBe(true);
  expect(surface.state().selection).toEqual(selection);
  expect(serializeOoxmlPart(surface.session.part())).toBe(before);
  completeProgressiveOpen(surface);
  expect(surface.state().selection).toEqual(selection);
  expect(surface.selectedText()).toContain('Line 127');
  surface.redo();
  expect(surface.session.bodyText()).toBe('');
});

test('Select All includes the unplaced text of a nonempty last paragraph', () => {
  const selection = open('Last line 😀');
  const before = serializeOoxmlPart(surface.session.part());
  surface.deleteBackward();
  expect(surface.session.bodyText()).toBe('');
  expect(surface.session.paragraphIds()).toEqual([selection.head.paragraphId!]);
  surface.undo();
  completeProgressiveOpen(surface);
  expect(surface.state().selection).toEqual(selection);
  expect(surface.selectedText()).toEndWith('Last line 😀');
  expect(serializeOoxmlPart(surface.session.part())).toBe(before);
});

test('copy and replace use the whole selection during opening', () => {
  open();
  expect(surface.copyFlavours().text).toContain('Line 127');
  surface.deleteForward();
  expect(surface.session.bodyText()).toBe('');
});

test('typing over the opening selection replaces the last page too', () => {
  open();
  surface.type('replacement');
  expect(surface.session.bodyText()).toBe('replacement');
});

test('a format command applies to unplaced lines as well as visible lines', () => {
  open();
  expect(surface.setRunProperty('b')).toBeNull();
  const xml = serializeOoxmlPart(surface.session.part());
  expect(xml.match(/<w:r><w:rPr><w:b\b/g)).toHaveLength(128);
});

test('a later caret replaces the pending selection and deletes only one character', () => {
  const { anchor } = open();
  const at = { paragraphId: anchor.paragraphId!, offset: 1 };
  surface.setSelection({ anchor: at, head: at });
  surface.deleteBackward();
  expect(surface.session.bodyText()).toStartWith('ine 0\n');
  expect(surface.session.bodyText()).toEndWith('Line 127\n');
  expect(progressiveOpenPending(surface)).toBe(true);
});
