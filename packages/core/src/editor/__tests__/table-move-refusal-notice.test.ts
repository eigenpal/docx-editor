// A refused table move shows its reason in the refusal notice, not only in the live region.
//
// A row grip drag, a grip Up or Down key, the grip menu, and the row-move chord apply a table
// command plan with no command caller. The editor must fire `refusal` once for each refused
// move, so the packaged `DocxEditor.RefusalNotice` shows it, and announce the reason once.
//
// The table has a vertical merge (`w:vMerge`, CT_VMerge, ECMA-376 §17.4.84) over two rows
// (`w:tr`, CT_Row, §17.4.78). A move of one of its rows would split the merge.
//
// Collaboration: a refused move commits no operation, so no peer sees it. The notice is local.

import { GlobalRegistrator } from '@happy-dom/global-registrator';
if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();

import { afterEach, describe, expect, test } from 'bun:test';
import { en, isApplePlatform } from '@docx-editor.dev/i18n';
import type { EditorRefusalEvent } from '../../contracts/editor.ts';
import { paragraphTextFromLayout } from '../../layout/semantic-interaction.ts';
import { tableInteractionIndex } from '../../layout/semantic-table-interaction.ts';
import { createDocxEditor } from '../docx-editor.ts';
import { EDITOR_ANNOUNCER_CLASS } from '../editor-announcer.ts';
import { startEditorNotices } from '../editor-refusal-notices.ts';
import { READ_ONLY_WRITE_LOCK } from '../write-lock.ts';
import type { PaginatedSurface } from '../paginated-surface-contract.ts';
import { mountPaginatedSurface } from '../paginated-surface.ts';
import { createTableChromeRefusal } from '../surface-table-chrome-refusal.ts';
import { createTableKeyRefusalFeedback } from '../surface-table-key-refusal.ts';
import { MOVE_COLUMN_INTO_MERGE, MOVE_ROWS_SPLIT_MERGE } from '../table-move-plan.ts';
import { docx, paragraph as p } from './paginated-surface-fixtures.ts';

const tc = (text: string, tcPr = '') =>
  `<w:tc>${tcPr ? `<w:tcPr>${tcPr}</w:tcPr>` : ''}${p(text)}</w:tc>`;
const tr = (cells: string) => `<w:tr>${cells}</w:tr>`;
const GRID = '<w:tblGrid><w:gridCol w:w="3000"/><w:gridCol w:w="3000"/></w:tblGrid>';
const MERGED =
  `<w:tbl>${GRID}` +
  tr(tc('A1') + tc('A2')) +
  tr(tc('B1', '<w:vMerge w:val="restart"/>') + tc('B2')) +
  tr(tc('', '<w:vMerge/>') + tc('C2')) +
  tr(tc('D1') + tc('D2')) +
  '</w:tbl>';
const BODY = p('before') + MERGED + p('after');
const SPLIT_MESSAGE = en.disabledReason.rowsSplitMerge;

const opened: (() => void)[] = [];
afterEach(() => {
  document.getSelection()?.removeAllRanges();
  for (const close of opened.splice(0)) close();
});

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

function pointer(target: Element, type: string, clientY: number): void {
  target.dispatchEvent(
    new PointerEvent(type, {
      bubbles: true,
      cancelable: true,
      button: 0,
      pointerId: 9,
      pointerType: 'mouse',
      clientX: 80,
      clientY,
    })
  );
}

/** Sheet y of the top edge of the row whose second cell reads `text`. */
function rowTop(surface: PaginatedSurface, text: string): number {
  const occ = tableInteractionIndex(surface.layout()).occurrences.find((candidate) => {
    const block = candidate.row.cells.at(-1)!.blocks[0]!;
    return (
      block.kind === 'paragraph' &&
      paragraphTextFromLayout(surface.layout(), block.paragraphId) === text
    );
  })!;
  return occ.pageContentBox.y + occ.row.box.y;
}

/** Wires the page geometry and the helpers that both mounts share. */
function helpers(container: HTMLElement, surface: PaginatedSurface) {
  const pages = container.querySelector<HTMLElement>('.docx-pages')!;
  Object.defineProperty(pages, 'getBoundingClientRect', {
    configurable: true,
    value: () => ({ left: 0, top: 0, right: 1000, bottom: 1000, width: 1000, height: 1000 }),
  });
  const caretIn = (text: string) => {
    const paragraphId = surface.session
      .paragraphIds()
      .find((id) => paragraphTextFromLayout(surface.layout(), id) === text)!;
    surface.setSelection({ anchor: { paragraphId, offset: 0 }, head: { paragraphId, offset: 0 } });
  };
  const grip = () => container.querySelector<HTMLButtonElement>('.docx-table-row-handle')!;
  const announcers = () => container.querySelectorAll(`.${EDITOR_ANNOUNCER_CLASS}`);
  const announced = () =>
    [...announcers()].map((region) => region.textContent ?? '').filter((text) => text !== '');
  const chord = (key: 'ArrowUp' | 'ArrowDown') =>
    pages.dispatchEvent(
      new KeyboardEvent('keydown', {
        key,
        bubbles: true,
        cancelable: true,
        shiftKey: true,
        ...(isApplePlatform() ? { ctrlKey: true } : { altKey: true }),
      })
    );
  return { pages, caretIn, grip, announced, chord };
}

function mountEditor() {
  const container = document.createElement('div');
  document.body.append(container);
  // Zoom 0.75 paints one pixel per point, so the pointer helpers use sheet coordinates.
  const editor = createDocxEditor({ container, author: 'Mover', zoom: 0.75 });
  editor.load(docx(BODY));
  const refusals: EditorRefusalEvent[] = [];
  const stop = editor.on('refusal', (event) => refusals.push(event));
  opened.push(() => {
    stop();
    editor.destroy();
    container.remove();
  });
  const surface = editor.surface!;
  return { editor, surface, refusals, ...helpers(container, surface) };
}

const SPLIT_REFUSAL: EditorRefusalEvent = { reason: MOVE_ROWS_SPLIT_MERGE, source: 'input' };

describe('a refused table move in the editor', () => {
  test('a grip drag that would split a merge fires the refusal and announces it once', async () => {
    const m = mountEditor();
    m.caretIn('C2');
    const revision = m.surface.session.packageRevision();
    const below = rowTop(m.surface, 'D2') + 30;
    pointer(m.grip(), 'pointerdown', 300);
    pointer(m.grip(), 'pointermove', 320);
    pointer(m.grip(), 'pointermove', below);
    pointer(m.grip(), 'pointerup', below);
    expect(m.surface.session.packageRevision()).toBe(revision);
    expect(m.refusals).toEqual([SPLIT_REFUSAL]);
    expect(m.editor.snapshot().lastRejection).toBe(MOVE_ROWS_SPLIT_MERGE);
    await wait(80);
    expect(m.announced()).toEqual([SPLIT_MESSAGE]);
  });

  test('Down on the focused grip of a merged row fires the refusal', async () => {
    const m = mountEditor();
    m.caretIn('C2');
    const revision = m.surface.session.packageRevision();
    const grip = m.grip();
    grip.focus();
    grip.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));
    expect(m.surface.session.packageRevision()).toBe(revision);
    expect(m.refusals).toEqual([SPLIT_REFUSAL]);
    await wait(80);
    expect(m.announced()).toEqual([SPLIT_MESSAGE]);
  });

  test('the row-move chord in a merged row fires the refusal once and announces it once', async () => {
    const m = mountEditor();
    m.caretIn('C2');
    const revision = m.surface.session.packageRevision();
    m.chord('ArrowDown');
    expect(m.surface.session.packageRevision()).toBe(revision);
    expect(m.refusals).toEqual([SPLIT_REFUSAL]);
    await wait(80);
    expect(m.announced()).toEqual([SPLIT_MESSAGE]);
  });

  test('Up on the focused table handle at the document start fires the refusal once', async () => {
    const container = document.createElement('div');
    document.body.append(container);
    const editor = createDocxEditor({ container, author: 'Mover', zoom: 0.75 });
    editor.load(docx(MERGED + p('after')));
    const refusals: EditorRefusalEvent[] = [];
    const stop = editor.on('refusal', (event) => refusals.push(event));
    opened.push(() => {
      stop();
      editor.destroy();
      container.remove();
    });
    const surface = editor.surface!;
    const m = helpers(container, surface);
    m.caretIn('A2');
    const handle = container.querySelector<HTMLButtonElement>('.docx-table-select-handle')!;
    handle.focus();
    const revision = surface.session.packageRevision();
    handle.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true }));
    expect(surface.session.packageRevision()).toBe(revision);
    expect(refusals).toHaveLength(1);
    expect(refusals[0]!.source).toBe('input');
    await wait(80);
    expect(m.announced()).toHaveLength(1);
  });

  test('the row-move command from a host menu fires the refusal', () => {
    const m = mountEditor();
    m.caretIn('C2');
    const result = m.editor.exec({ type: 'moveRow', direction: 'down' });
    expect(result.ok && result.changed).toBe(false);
    expect(m.refusals.map((refusal) => refusal.reason)).toEqual([MOVE_ROWS_SPLIT_MERGE]);
  });
});

describe('a refused table move on a bare surface', () => {
  test('a grip drag still announces the reason itself', async () => {
    const container = document.createElement('div');
    document.body.append(container);
    const result = mountPaginatedSurface(container, docx(BODY), { scale: 1, author: 'Mover' });
    if (!result.ok) throw new Error(result.reason);
    const surface = result.surface;
    opened.push(() => {
      surface.destroy();
      container.remove();
    });
    const m = helpers(container, surface);
    m.caretIn('C2');
    const below = rowTop(surface, 'D2') + 30;
    pointer(m.grip(), 'pointerdown', 300);
    pointer(m.grip(), 'pointermove', 320);
    pointer(m.grip(), 'pointermove', below);
    pointer(m.grip(), 'pointerup', below);
    expect(surface.state().lastRejection).toBe(MOVE_ROWS_SPLIT_MERGE);
    await wait(80);
    expect(m.announced()).toEqual([SPLIT_MESSAGE]);
  });
});

describe('the table refusal routes', () => {
  const host = () => {
    const container = document.createElement('div');
    document.body.append(container);
    opened.push(() => container.remove());
    return container;
  };
  const regionText = (container: HTMLElement) =>
    container.querySelector(`.${EDITOR_ANNOUNCER_CLASS}`)?.textContent ?? '';

  test('a chrome refusal goes to the owner notice and is not announced again', async () => {
    const container = host();
    const published: string[] = [];
    const notified: string[] = [];
    const refusal = createTableChromeRefusal(() => container, {
      publish: (reason) => void published.push(reason),
      translate: () => undefined,
      notify: (reason) => void notified.push(reason),
    });
    const refused = { ok: false as const, reason: MOVE_COLUMN_INTO_MERGE };
    refusal.report(refused, refused);
    expect(published).toEqual([MOVE_COLUMN_INTO_MERGE]);
    expect(notified).toEqual([MOVE_COLUMN_INTO_MERGE]);
    await wait(80);
    expect(regionText(container)).toBe('');
    refusal.dispose();
  });

  test('under a write lock, a refusal with another reason is announced and fires no event', async () => {
    const container = host();
    const events: EditorRefusalEvent[] = [];
    let count = 0;
    const surface = {
      refusalCount: () => count,
      refusalSince: () => null,
      hostElement: () => container,
      session: { editable: true },
    } as unknown as PaginatedSurface;
    const notices = startEditorNotices(
      { translate: () => undefined },
      { onStateTick: () => () => {}, emitRefusal: (event) => events.push(event) },
      // A host in viewing mode sets the read-only write lock.
      () => ({ container: null, surface, hostMode: 'view', editingMode: 'editing' }),
      { automating: () => false }
    );
    notices.watch(
      {
        exec: () => ({ ok: true, changed: true }),
        getDocumentHandle: () => ({ revision: 1 }),
      } as never,
      () => surface
    );
    count += 1;
    notices.report(READ_ONLY_WRITE_LOCK);
    count += 1;
    notices.report(MOVE_ROWS_SPLIT_MERGE);
    await wait(80);
    expect(events).toEqual([]);
    expect(regionText(container)).toBe(SPLIT_MESSAGE);
    notices.stop();
  });

  test('a key refusal goes to the owner notice and is not announced again', async () => {
    const container = host();
    const notified: string[] = [];
    const feedback = createTableKeyRefusalFeedback(container, {
      publish: () => {},
      translate: () => undefined,
      notify: (reason) => void notified.push(reason),
    });
    feedback.report({ reason: MOVE_ROWS_SPLIT_MERGE, published: true });
    expect(notified).toEqual([MOVE_ROWS_SPLIT_MERGE]);
    await wait(80);
    expect(regionText(container)).toBe('');
    feedback.dispose();
  });
});
