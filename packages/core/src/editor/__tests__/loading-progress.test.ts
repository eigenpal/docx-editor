// `snapshot().loadingProgress`: how far a long document has loaded. A loading bar reads it, so it
// starts above zero as soon as the editor gets the document, moves forward only, counts text and
// not blocks once pages show, and ends with `null` and a notification.

import { GlobalRegistrator } from '@happy-dom/global-registrator';
if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();

import { afterEach, describe, expect, test } from 'bun:test';
import { strToU8, zipSync } from 'fflate';
import { loadingProgressOf, preparingProgress } from '../docx-editor-loading-progress.ts';
import { createOpenScheduler } from '../docx-editor-open-scheduler.ts';
import { createDocxEditor } from '../docx-editor.ts';
import { createDocumentRefresh } from '../document-refresh.ts';
import { mountPaginatedSurface, type PaginatedSurface } from '../paginated-surface.ts';
import {
  completeProgressiveOpen,
  continueProgressiveOpen,
  progressiveOpenPending,
  progressiveOpenProgress,
  registerProgressiveOpen,
} from '../surface-progressive-open.ts';
import { refreshFixture } from './document-refresh-fixture.ts';
import { docx, paragraph } from './paginated-surface-fixtures.ts';

type Editor = ReturnType<typeof createDocxEditor>;

const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const cleanup of cleanups.splice(0)) cleanup();
});

const LINE = 'A line of ordinary text in a long document. ';
const lines = (count: number, text = LINE) =>
  Array.from({ length: count }, (_, index) => paragraph(`${text} ${index}`)).join('');

/** A file large enough that the editor mounts it behind a painted frame. */
function longDocx(): Uint8Array {
  const filler: string[] = [];
  for (let total = 0; total < 700 * 1024; total += filler.at(-1)!.length)
    filler.push(`<l>filler line ${filler.length} carrying a little ordinary sentence text.</l>`);
  const main = `<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${lines(900)}<w:sectPr/></w:body></w:document>`;
  const rel = 'http://schemas.openxmlformats.org/package/2006/relationships';
  const office = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
  return zipSync({
    '[Content_Types].xml': strToU8(
      '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>'
    ),
    '_rels/.rels': strToU8(
      `<Relationships xmlns="${rel}"><Relationship Id="rId1" Type="${office}/officeDocument" Target="word/document.xml"/></Relationships>`
    ),
    'word/document.xml': strToU8(main),
    'customXml/item1.xml': strToU8(`<filler>${filler.join('')}</filler>`),
  });
}

function slicedMount(body: string): PaginatedSurface {
  const mounted = mountPaginatedSurface(document.createElement('div'), docx(body), {
    progressiveOpen: true,
  } as Parameters<typeof mountPaginatedSurface>[2]);
  if (!mounted.ok) throw new Error(mounted.reason);
  cleanups.push(() => mounted.surface.destroy());
  expect(progressiveOpenPending(mounted.surface)).toBe(true);
  return mounted.surface;
}

/** Every progress value of a sliced open, one per slice, up to its end. */
function slices(surface: PaginatedSurface, between = (_slice: number) => {}): (number | null)[] {
  const values = [progressiveOpenProgress(surface)];
  for (let slice = 0; !continueProgressiveOpen(surface, 0); slice += 1) {
    values.push(progressiveOpenProgress(surface));
    between(slice);
  }
  return [...values, progressiveOpenProgress(surface)];
}

/** What a host reads at each notification, as a loading bar does. */
function heard(editor: Editor): (number | null)[] {
  const values: (number | null)[] = [];
  const record = () => values.push(editor.snapshot().loadingProgress ?? null);
  editor.on('change', record);
  editor.on('selectionChange', record);
  return values;
}

function openLong(): Editor {
  const editor = createDocxEditor({ document: longDocx(), fonts: [] });
  cleanups.push(() => editor.destroy());
  return editor;
}

async function until(check: () => boolean, timeoutMs = 20000): Promise<void> {
  const start = Date.now();
  while (!check()) {
    if (Date.now() - start > timeoutMs) throw new Error('condition not reached in time');
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

function expectForward(values: readonly (number | null)[]): void {
  const numbers = values.filter((value) => value !== null);
  expect(numbers).toEqual([...numbers].sort((a, b) => a - b));
  for (const value of numbers) {
    expect(value).toBeGreaterThanOrEqual(0);
    expect(value).toBeLessThanOrEqual(1);
  }
}

describe('the progress of a long open', () => {
  test('moves forward to the last page, then is null', () => {
    const values = slices(slicedMount(lines(900, LINE.repeat(8))));
    expectForward(values);
    expect(values[0]).toBe(0);
    expect(new Set(values).size).toBeGreaterThan(4);
    expect(values.at(-1)).toBeNull();
  }, 60_000);

  test('measures text, so a long table counts for what it holds', () => {
    const row = `<w:tr><w:tc><w:tcPr><w:tcW w:w="5000" w:type="dxa"/></w:tcPr>${paragraph(LINE)}</w:tc></w:tr>`;
    const table = `<w:tbl><w:tblPr/><w:tblGrid><w:gridCol w:w="5000"/></w:tblGrid>${row.repeat(900)}</w:tbl>`;
    const surface = slicedMount(lines(100) + table + paragraph('End'));
    const values = slices(surface).filter((value) => value !== null && value < 1);
    // The paragraphs are almost every block and a tenth of the text.
    expect(Math.max(...values.map(Number))).toBeLessThan(0.2);
  }, 60_000);

  test('does not go back when an edit adds paragraphs', () => {
    const surface = slicedMount(lines(900, LINE.repeat(8)));
    const before = surface.session.paragraphIds().length;
    const values = slices(surface, (slice) => {
      if (slice > 4) return;
      surface.type(LINE.repeat(40));
      surface.splitParagraph();
    });
    expect(surface.session.paragraphIds().length).toBeGreaterThan(before);
    expectForward(values);
    expect(values.at(-1)).toBeNull();
  }, 60_000);

  test('is null on a surface that is not opening', () => {
    const mounted = mountPaginatedSurface(document.createElement('div'), docx(lines(3)));
    if (!mounted.ok) throw new Error(mounted.reason);
    cleanups.push(() => mounted.surface.destroy());
    expect(progressiveOpenProgress(mounted.surface)).toBeNull();
    expect(progressiveOpenProgress(null)).toBeNull();
  });
});

describe('the progress before the first pages', () => {
  const waiting = (progress: number) => ({
    progress: () => progress,
    isWaitingForMount: () => true,
  });
  const idle = { progress: () => null, isWaitingForMount: () => false };

  test('starts above zero, slows down, and stays below the first pages', () => {
    const values = [0, 40, 200, 1000, 5000, 600_000].map(preparingProgress);
    expect(values[0]).toBeGreaterThan(0);
    expect(values).toEqual([...new Set(values)].sort((a, b) => a - b));
    const surface = slicedMount(lines(900, LINE.repeat(8)));
    const firstPages = loadingProgressOf(idle, surface)!;
    expect(values.at(-1)).toBeLessThanOrEqual(firstPages);
    while (!continueProgressiveOpen(surface, 0))
      expect(loadingProgressOf(idle, surface)).toBeGreaterThanOrEqual(firstPages);
    expect(loadingProgressOf(idle, surface)).toBeNull();
  }, 60_000);

  test('a document that waits for its mount counts, not the pages still on screen', () => {
    const surface = slicedMount(lines(900, LINE.repeat(8)));
    for (let slice = 0; slice < 8; slice += 1) continueProgressiveOpen(surface, 0);
    expect(loadingProgressOf(idle, surface)).toBeGreaterThan(0.1);
    expect(loadingProgressOf(waiting(0.02), surface)).toBe(0.02);
  }, 60_000);

  test('moves while the mount waits for fonts, and stops with the wait', async () => {
    const values: (number | null)[] = [];
    let mounted = 0;
    const record = () => values.push(scheduler.progress());
    const scheduler = createOpenScheduler({
      mount: () => (mounted = values.length),
      prepare: () => new Promise((resolve) => setTimeout(resolve, 450)),
      scheduled: record,
      progressed: record,
    });
    scheduler.schedule(longDocx());
    await until(() => !scheduler.isScheduled());
    // The start, and more than one report during the wait.
    expect(mounted).toBeGreaterThan(2);
    expectForward(values);
    expect(values.at(-1)).toBeNull();
    const reports = values.length;
    await new Promise((resolve) => setTimeout(resolve, 250));
    expect(values.length).toBe(reports);
  });
});

describe('snapshot().loadingProgress', () => {
  test('a host hears it from the start of the load to null at the end', async () => {
    const editor = openLong();
    const values = heard(editor);
    expect(editor.snapshot().loadingProgress).toBeNull();
    editor.attach(document.createElement('div'));
    // At once, before the first frame: nothing is read yet.
    const start = preparingProgress(0);
    expect(values).toContain(start);
    expect(editor.snapshot()).toMatchObject({ isOpening: true, loadingProgress: start });
    const opening: (number | null)[] = [];
    editor.on('selectionChange', () => {
      if (editor.snapshot().isOpening) opening.push(editor.snapshot().loadingProgress ?? null);
    });
    await until(() => editor.surface !== null && !progressiveOpenPending(editor.surface));
    await until(() => values.at(-1) === null);
    // It moves while the document is read, and never leaves the host without a value.
    expect(new Set(opening).size).toBeGreaterThan(1);
    expect(opening).not.toContain(null);
    expectForward(values);
    // A later read agrees with the last notification.
    expect(editor.snapshot()).toMatchObject({ isOpening: false, loadingProgress: null });
  }, 60_000);

  test('ends when a reader of the whole document finishes the open early', async () => {
    const editor = openLong();
    const values = heard(editor);
    let finished = false;
    editor.on('selectionChange', () => {
      const surface = editor.surface;
      if (finished || !surface || !progressiveOpenPending(surface)) return;
      finished = true;
      completeProgressiveOpen(surface);
    });
    editor.attach(document.createElement('div'));
    await until(() => finished);
    await until(() => values.at(-1) === null);
    expect(editor.snapshot().loadingProgress).toBeNull();
  }, 60_000);

  test('a new document ends the progress of the previous one', async () => {
    const editor = openLong();
    const values = heard(editor);
    let replaced = false;
    editor.on('selectionChange', () => {
      if (replaced || !editor.surface || editor.snapshot().loadingProgress == null) return;
      replaced = true;
      queueMicrotask(() => editor.load(docx(paragraph('Small'))));
    });
    editor.attach(document.createElement('div'));
    await until(() => replaced && values.at(-1) === null);
    expect(editor.surface!.session.paragraphIds()).toHaveLength(1);
    expect(editor.snapshot().loadingProgress).toBeNull();
  }, 60_000);

  test('an observer can replace a document that is still being read', async () => {
    const editor = openLong();
    const values = heard(editor);
    const start = preparingProgress(0);
    let replaced = false;
    editor.on('selectionChange', () => {
      // A later report than the first, so a read step is what told it.
      if (replaced || (editor.snapshot().loadingProgress ?? 0) <= start) return;
      replaced = true;
      editor.load(docx(paragraph('Small')));
    });
    editor.attach(document.createElement('div'));
    await until(() => replaced);
    expect(editor.surface!.session.paragraphIds()).toHaveLength(1);
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(editor.surface!.session.paragraphIds()).toHaveLength(1);
    expect(values.at(-1)).toBeNull();
  }, 60_000);

  test('each long document starts again, also over an open one', async () => {
    const editor = openLong();
    const values = heard(editor);
    const ended = () =>
      editor.surface !== null && !progressiveOpenPending(editor.surface) && values.at(-1) === null;
    editor.attach(document.createElement('div'));
    await until(ended);
    values.length = 0;
    editor.load(longDocx());
    expect(editor.snapshot()).toMatchObject({
      isOpening: true,
      loadingProgress: preparingProgress(0),
    });
    await until(ended);
    expect(values.find((value) => value !== null)).toBe(preparingProgress(0));
    expectForward(values);
  }, 60_000);

  test('a refresh of a large document reports it, with the old pages on screen', async () => {
    const editor = createDocxEditor({ document: refreshFixture(), fonts: [] });
    cleanups.push(() => editor.destroy());
    editor.attach(document.createElement('div'));
    const refresh = createDocumentRefresh(editor);
    const submission = await refresh.capture();
    const before = editor.surface;
    const values = heard(editor);
    const shown: (number | null)[] = [];
    editor.on('selectionChange', () => {
      if (editor.surface === before) shown.push(editor.snapshot().loadingProgress ?? null);
    });
    const bytes = refreshFixture(1, true);
    expect(await refresh.applyUpdate({ submission, sequence: 1, bytes })).toMatchObject({
      ok: true,
    });
    expect(shown).toContain(preparingProgress(0));
    expectForward(values);
    expect(editor.snapshot().loadingProgress).toBeNull();
    await until(() => values.at(-1) === null);
  }, 60_000);

  test('ends with the failure of a large file that does not open', async () => {
    const broken = longDocx();
    // The directory at the end still tells the size; the parts do not unpack.
    broken.fill(0, 40, broken.length >> 1);
    const editor = createDocxEditor({ document: broken, fonts: [] });
    cleanups.push(() => editor.destroy());
    const values = heard(editor);
    editor.attach(document.createElement('div'));
    expect(editor.snapshot().loadingProgress).toBe(preparingProgress(0));
    await until(() => editor.snapshot().openFailure != null);
    await until(() => values.at(-1) === null);
    expect(editor.snapshot()).toMatchObject({ isOpening: false, loadingProgress: null });
    // The next document starts again, without the failure.
    editor.load(longDocx());
    expect(editor.snapshot()).toMatchObject({
      openFailure: null,
      loadingProgress: preparingProgress(0),
    });
  }, 60_000);

  test('ends when the container goes before the first page', () => {
    const editor = openLong();
    editor.attach(document.createElement('div'));
    expect(editor.snapshot().loadingProgress).not.toBeNull();
    editor.detach();
    expect(editor.snapshot().loadingProgress).toBeNull();
  });

  test('ends when a later step fails, with the failure', async () => {
    const editor = openLong();
    const values = heard(editor);
    // Keeps the error of the failed task, which a browser reports as uncaught.
    const errors: unknown[] = [];
    const view = window as unknown as { scheduler?: unknown };
    const scheduler = view.scheduler;
    cleanups.push(() => void (view.scheduler = scheduler));
    view.scheduler = {
      postTask: async (run: () => void) => {
        await new Promise((resolve) => setTimeout(resolve, 0));
        try {
          run();
        } catch (error) {
          errors.push(error);
        }
      },
    };
    let broken = false;
    editor.on('selectionChange', () => {
      if (broken || !editor.surface || editor.snapshot().loadingProgress == null) return;
      broken = true;
      registerProgressiveOpen(editor.surface!, () => {
        throw new Error('layout');
      });
    });
    editor.attach(document.createElement('div'));
    await until(() => editor.snapshot().openFailure != null);
    expect(editor.snapshot().loadingProgress).toBeNull();
    await until(() => values.at(-1) === null && errors.length === 1);
  }, 60_000);

  test('a small document never reports it', () => {
    const editor = createDocxEditor({ document: docx(lines(3)), fonts: [] });
    cleanups.push(() => editor.destroy());
    const values = heard(editor);
    editor.attach(document.createElement('div'));
    expect(editor.snapshot().loadingProgress).toBeNull();
    expect(values.every((value) => value === null)).toBe(true);
  });
});
