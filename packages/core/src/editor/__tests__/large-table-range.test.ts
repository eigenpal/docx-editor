import { GlobalRegistrator } from '@happy-dom/global-registrator';
if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();

import { expect, test } from 'bun:test';
import { serializeOoxmlPart } from '@docx-editor.dev/core/store';
import { mountPaginatedSurface, type PaginatedSurface } from '../paginated-surface.ts';
import { completeProgressiveOpen, progressiveOpenPending } from '../surface-progressive-open.ts';
import { docx } from './paginated-surface-fixtures.ts';

function tableDocument() {
  const p = (text: string) =>
    `<w:p><w:pPr><w:jc w:val="left"/></w:pPr><w:r><w:t>${text}</w:t></w:r></w:p>`;
  const cells = (i: number) => `<w:tc><w:tcPr/>${p('Cell' + i)}</w:tc>`;
  const rows = Array.from(
    { length: 900 },
    (_, i) =>
      '<w:tr>' + Array.from({ length: 5 }, (_, j) => cells(i * 5 + j + 1)).join('') + '</w:tr>'
  );
  return docx(
    p('Start') +
      '<w:tbl><w:tblGrid>' +
      '<w:gridCol w:w="1700"/>'.repeat(5) +
      '</w:tblGrid>' +
      rows.join('') +
      '</w:tbl>' +
      p('Last') +
      '<w:sectPr/>'
  );
}

function withDocument(
  bytes: Uint8Array,
  check: (surface: PaginatedSurface, container: HTMLElement) => void
) {
  const scroller = document.createElement('div');
  scroller.className = 'docx-editor__scroll-container';
  Object.defineProperty(scroller, 'clientHeight', { value: 900 });
  const container = document.createElement('div');
  scroller.append(container);
  document.body.append(scroller);
  const mounted = mountPaginatedSurface(container, bytes, {
    progressiveOpen: true,
  } as Parameters<typeof mountPaginatedSurface>[2]);
  if (!mounted.ok) throw new Error(mounted.reason);
  try {
    completeProgressiveOpen(mounted.surface);
    check(mounted.surface, container);
  } finally {
    mounted.surface.destroy();
    scroller.remove();
  }
}

test('deleting into a long table keeps its grid, properties, and unselected suffix during pagination', () => {
  withDocument(tableDocument(), (surface) => {
    const { session } = surface;
    const ids = session.paragraphIds();
    expect(ids).toHaveLength(4502);
    const original = serializeOoxmlPart(session.part());
    const range = {
      anchor: { paragraphId: ids[0]!, offset: 2 },
      head: { paragraphId: ids[4210]!, offset: 2 },
    };
    surface.setSelection(range);
    surface.deleteBackward();
    const edited = serializeOoxmlPart(session.part());
    expect(progressiveOpenPending(surface)).toBe(true);
    expect(session.paragraphIds()).toEqual(ids);
    expect(edited.match(/<w:tc>/g)).toHaveLength(4500);
    expect(edited.match(/<w:jc /g)).toHaveLength(4502);
    expect(edited).toContain('>St<');
    expect(edited).not.toContain('>Cell4209<');
    expect(edited).toContain('>ll4210<');
    expect(edited).toContain('>Cell4211<');
    const saved = session.save();
    surface.undo();
    expect(progressiveOpenPending(surface)).toBe(false);
    expect(serializeOoxmlPart(session.part())).toBe(original);
    expect(surface.state().selection).toEqual(range);
    surface.redo();
    expect(serializeOoxmlPart(session.part())).toBe(edited);
    surface.selectAll();
    expect(surface.state().selection.head).toEqual({ paragraphId: ids.at(-1), offset: 4 });
    surface.deleteBackward();
    expect(session.bodyText()).toBe('');
    surface.undo();
    expect(serializeOoxmlPart(session.part())).toBe(edited);
    withDocument(saved, (reopened) => {
      expect(serializeOoxmlPart(reopened.session.part())).toBe(edited);
    });
  });
}, 15000);

test('a backward selection of cells replaces only the first selected cell when typing', () => {
  withDocument(tableDocument(), (surface) => {
    const { session } = surface;
    const ids = session.paragraphIds();
    const before = serializeOoxmlPart(session.part());
    surface.setSelection({
      anchor: { paragraphId: ids[4230]!, offset: 3 },
      head: { paragraphId: ids[12]!, offset: 2 },
    });
    surface.type('Z');
    surface.flushPendingInput();
    completeProgressiveOpen(surface);
    expect(session.paragraphIds()).toEqual(ids);
    const edited = session.bodyText();
    expect(edited).toContain('Cell11\nZ\nCell13');
    expect(edited).toContain('\nCell4230\nCell4231');
    expect(edited).toContain('Cell2150');
    surface.undo();
    expect(serializeOoxmlPart(session.part())).toBe(before);
    // Crossing the table boundary changes this into a text selection.
    surface.setSelection({
      anchor: { paragraphId: ids[4230]!, offset: 3 },
      head: { paragraphId: ids[0]!, offset: 2 },
    });
    surface.type('Z');
    surface.flushPendingInput();
    completeProgressiveOpen(surface);
    expect(session.bodyText()).toStartWith('StZ\n\n');
    expect(session.bodyText()).toContain('\nl4230\nCell4231');
    expect(session.bodyText()).not.toContain('Cell2150');
    surface.undo();
    expect(serializeOoxmlPart(session.part())).toBe(before);
  });
}, 15000);

test('typing after a pending format across a table edge gives the same result as separate edits', () => {
  withDocument(tableDocument(), (surface, container) => {
    const { session } = surface;
    const ids = session.paragraphIds();
    const range = {
      anchor: { paragraphId: ids[0]!, offset: 2 },
      head: { paragraphId: ids[4210]!, offset: 2 },
    };
    const original = session.part();
    const key = (key: string) => {
      const event = new KeyboardEvent('keydown', {
        key,
        ctrlKey: key === 'i',
        bubbles: true,
        cancelable: true,
      });
      container.querySelector('.docx-pages')!.dispatchEvent(event);
      expect(event.defaultPrevented).toBe(true);
    };
    surface.setSelection(range);
    key('i');
    expect(session.part() === original).toBe(true);
    key('Backspace');
    expect(session.part() === original).toBe(true);
    expect(container.textContent).not.toContain('Cell1');
    surface.undo();
    surface.enqueueType('Z');
    expect(session.part() === original).toBe(true);
    expect(container.textContent).toContain('StZ');
    surface.flushPendingInput();
    expect(session.bodyText()).toStartWith('StZ\n\n');
    expect(session.bodyText()).toContain('\nll4210\nCell4211');
    const actual = serializeOoxmlPart(session.part());
    surface.undo();
    surface.undo();
    expect(session.part() === original).toBe(true);
    surface.setSelection(range);
    surface.toggleRunProperty('i');
    surface.type('Z');
    surface.flushPendingInput();
    expect(serializeOoxmlPart(session.part()) === actual).toBe(true);
  });
}, 20000);
