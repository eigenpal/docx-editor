// Opening a LARGE document yields one painted frame before the blocking mount.
//
// What these tests pin down: a document past the yield threshold mounts behind
// `requestAnimationFrame` + a task, and `snapshot().isOpening` is true for exactly that
// window while `isLoading` stays false (the gate-safe flag must not flicker); the
// previous document is released when the new one starts opening; `save`/`exec` inside the window
// flush the scheduled mount instead of refusing; detach hands the scheduled document to
// the next attach; destroy cancels it; and a SMALL document keeps the synchronous path,
// because every existing synchronous caller depends on it.

import { GlobalRegistrator } from '@happy-dom/global-registrator';
if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();

import { describe, expect, test } from 'bun:test';
import { zipSync, unzipSync, strFromU8, strToU8 } from 'fflate';
import { createDocxEditor } from '../docx-editor.ts';
import { createDocumentRefresh } from '../document-refresh.ts';
import { continueOpeningLayout, moveOpeningLayout } from '../docx-editor-opening-layout.ts';
import {
  completeProgressiveOpen,
  continueProgressiveOpen,
  progressiveOpenPending,
  registerProgressiveOpen,
} from '../surface-progressive-open.ts';
import { mountPaginatedSurface } from '../paginated-surface.ts';
import { laidOutFontFacesOf, updateSurfaceMeasurement } from '../surface-measurement.ts';
import { createFixedMeasurer } from '../../layout/fixed-measurer.ts';
import { trackedDocx } from './paginated-surface-fixtures.ts';
import { stubReviewModule } from './review-test-module.ts';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const CT = 'http://schemas.openxmlformats.org/package/2006/content-types';
const REL = 'http://schemas.openxmlformats.org/package/2006/relationships';
const OD = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument';

/**
 * Deterministic high-entropy bytes (xorshift32). Deflate cannot compress them, so a
 * filler PART pushes the ZIPPED size past the yield threshold without a body large
 * enough to make the mount itself slow in the test.
 */
function incompressible(length: number): Uint8Array {
  const bytes = new Uint8Array(length);
  let state = 0x9e3779b9;
  for (let i = 0; i < length; i += 1) {
    state ^= state << 13;
    state ^= state >>> 17;
    state ^= state << 5;
    bytes[i] = state & 0xff;
  }
  return bytes;
}

function docx(body: string, filler?: Uint8Array): Uint8Array {
  const fillerDefault = filler
    ? '<Default Extension="bin" ContentType="application/octet-stream"/>'
    : '';
  return zipSync({
    '[Content_Types].xml': strToU8(
      `<Types xmlns="${CT}"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>${fillerDefault}` +
        '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>'
    ),
    '_rels/.rels': strToU8(
      `<Relationships xmlns="${REL}"><Relationship Id="rId1" Type="${OD}" Target="word/document.xml"/></Relationships>`
    ),
    'word/document.xml': strToU8(
      `<w:document xmlns:w="${W}"><w:body>${body}</w:body></w:document>`
    ),
    ...(filler ? { 'word/media/filler.bin': filler } : {}),
  });
}

const p = (text: string) => `<w:p><w:r><w:t>${text}</w:t></w:r></w:p>`;

/**
 * ~`length` bytes of numbered text: zips well (like real WordprocessingML, ~10–20×)
 * while staying far under the 200× per-entry zip-bomb ratio cap that plain zero-fill
 * trips — the parse must ACCEPT these fixtures, not refuse them.
 */
function compressibleText(length: number): string {
  const lines: string[] = [];
  let total = 0;
  for (let line = 1; total < length; line += 1) {
    const text = `filler line ${line} carrying a little ordinary sentence text.\n`;
    lines.push(text);
    total += text.length;
  }
  return lines.join('').slice(0, length);
}

/**
 * The shape that motivated the content-size measure: a text-heavy document. It zips
 * SMALL but its UNCOMPRESSED entries cross the threshold, exactly like a 200-page
 * tracked-changes file that zips under 90 KiB.
 */
const LARGE = docx(p('large document body'), strToU8(compressibleText(1024 * 1024)));
/** Past the threshold ZIPPED as well — the shortcut branch of `shouldYield`. */
const LARGE_ZIPPED = docx(p('large zipped body'), incompressible(600 * 1024));
const SMALL = docx(p('small document body'));

async function until(check: () => boolean, timeoutMs = 3000): Promise<void> {
  const start = Date.now();
  while (!check()) {
    if (Date.now() - start > timeoutMs) throw new Error('condition not reached in time');
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

describe('deferred open of a large document', () => {
  test('a medium media part alone keeps a short document synchronous', () => {
    const bytes = docx(p('short body'), incompressible(300 * 1024));
    const container = document.createElement('div');
    const editor = createDocxEditor({ container, document: bytes });
    try {
      expect(editor.snapshot().isOpening).toBe(false);
      expect(container.textContent).toContain('short body');
    } finally {
      editor.destroy();
    }
  });

  // The scheduler checks the main part's byte count. Pad it with an XML comment
  // so a synchronous save has little text to lay out, even on a busy runner.
  // Keep enough paragraphs to require a second layout pass and more pages.
  const mediumText = docx(
    Array.from({ length: 128 }, (_, index) => p(`Paragraph ${index}.`)).join('') +
      `<!--${compressibleText(256 * 1024)}-->`
  );

  test('a second editor that flushes the same bytes uses its own review model', async () => {
    let reads = 0;
    const module = stubReviewModule();
    const second = createDocxEditor({
      document: mediumText,
      fonts: [],
      modules: [
        {
          ...module,
          review: {
            ...module.review!,
            collectReviewItems: () => {
              reads++;
              return [];
            },
          },
        },
      ],
    });
    let saving: ReturnType<typeof second.save> | undefined;
    const first = createDocxEditor({
      container: document.createElement('div'),
      document: mediumText,
      fonts: () => {
        // The first session exists, but its surface has not mounted yet.
        if (!saving) {
          second.attach(document.createElement('div'));
          saving = second.save();
        }
        return { sources: [] };
      },
    });
    try {
      await until(() => !!saving && !!first.surface);
      await saving;
      second.surface!.session.reviewItems();
      expect(reads).toBeGreaterThan(0);
      expect(first.surface!.session).not.toBe(second.surface!.session);
    } finally {
      first.destroy();
      second.destroy();
    }
  });

  for (const [mode, expected] of [
    ['view', 'viewing'],
    ['suggesting', 'suggesting'],
  ] as const) {
    test(`a scheduled mount applies ${mode} before the first editable frame`, async () => {
      const container = document.createElement('div');
      const editor = createDocxEditor({
        container,
        document: mediumText,
        fonts: [],
        author: 'Editor',
        modules: [stubReviewModule()],
      });
      try {
        expect(editor.snapshot().isOpening).toBe(true);
        editor.setMode(mode);
        // A save or command would flush the open and skip the ordinary mount path.
        await until(() => !editor.snapshot().isOpening);
        expect(editor.getEditingMode()).toBe(expected);
        expect(editor.snapshot().editable).toBe(mode !== 'view');
        expect(container.querySelector('.docx-pages[contenteditable="true"]') !== null).toBe(
          mode !== 'view'
        );
      } finally {
        editor.destroy();
      }
    });
  }

  test('Select All can finish layout during refresh without leaving writes blocked', async () => {
    const container = document.createElement('div');
    const editor = createDocxEditor({ container, document: SMALL, fonts: [] });
    const refresh = createDocumentRefresh(editor);
    try {
      const submission = await refresh.capture();
      let selected = false;
      editor.on('change', (change) => {
        if (change.source !== 'refresh') return;
        // After the mount returns, before the next layout task.
        queueMicrotask(() => {
          if (!editor.surface || !progressiveOpenPending(editor.surface)) return;
          container.querySelector('.docx-pages')!.dispatchEvent(
            new KeyboardEvent('keydown', {
              key: 'a',
              ctrlKey: true,
              bubbles: true,
              cancelable: true,
            })
          );
          selected = !progressiveOpenPending(editor.surface);
        });
      });
      const applying = refresh.applyUpdate({ submission, sequence: 1, bytes: mediumText });
      await until(() => refresh.snapshot().phase === 'complete');
      expect((await applying).ok).toBe(true);
      expect(selected).toBe(true);
      expect(editor.exec({ type: 'insertText', text: 'After refresh' }).ok).toBe(true);
    } finally {
      editor.destroy();
    }
  });

  test('a medium text document accepts edits before all its pages are ready', async () => {
    const bytes = mediumText;
    const xmlSize = unzipSync(bytes)['word/document.xml']!.byteLength;
    expect(xmlSize).toBeGreaterThan(256 * 1024);
    expect(xmlSize).toBeLessThan(512 * 1024);
    const container = document.createElement('div');
    const editor = createDocxEditor({ container, document: bytes });
    try {
      expect(editor.snapshot().isOpening).toBe(true);
      let firstPages = 0;
      const record = () => {
        if (firstPages || editor.snapshot().isOpening || !editor.surface) return;
        if (!progressiveOpenPending(editor.surface)) return;
        const paragraphId = container
          .querySelector('[data-paragraph-id]')
          ?.getAttribute('data-paragraph-id');
        if (!paragraphId) return;
        firstPages = editor.snapshot().page.total;
        const at = { paragraphId, offset: 0 };
        editor.surface.setSelection({ anchor: at, head: at });
        editor.surface.type('Edited ');
      };
      editor.on('change', record);
      editor.on('selectionChange', record);
      await until(() => editor.surface !== null && !progressiveOpenPending(editor.surface));
      expect(firstPages).toBeGreaterThan(0);
      expect(editor.snapshot().page.total).toBeGreaterThan(firstPages);
      expect(container.textContent).toContain('Edited Paragraph 0.');
    } finally {
      editor.destroy();
    }
  });

  test('a font update drops an unfinished opening pass before measuring more text', () => {
    const scroller = document.createElement('div');
    scroller.className = 'docx-editor__scroll-container';
    const container = document.createElement('div');
    scroller.append(container);
    let calls = 0;
    const fallback = createFixedMeasurer();
    const mounted = mountPaginatedSurface(container, mediumText, {
      progressiveOpen: true,
      producer: 'fallback',
      measurer: {
        ...fallback,
        measure: (...args: Parameters<typeof fallback.measure>) => {
          calls += 1;
          return fallback.measure(...args);
        },
      },
    } as Parameters<typeof mountPaginatedSurface>[2]);
    if (!mounted.ok) throw new Error(mounted.reason);
    const { surface } = mounted;
    try {
      expect(continueProgressiveOpen(surface, 0)).toBe(false);
      const paused = calls;
      laidOutFontFacesOf(surface);
      expect(calls).toBe(paused);
      updateSurfaceMeasurement(surface, {
        measurer: createFixedMeasurer(7, 17),
        producer: 'active',
      });
      completeProgressiveOpen(surface);
      expect(calls).toBe(paused);
      expect(surface.layout().pages.length).toBeGreaterThan(2);
      expect(progressiveOpenPending(surface)).toBe(false);
    } finally {
      surface.destroy();
    }
  });

  test('saving an early page break updates a reference to a later bookmark', async () => {
    // The w:br (CT_Br, §17.3.3.1) ends the cover. The opening prefix stops
    // before w:bookmarkStart (CT_Bookmark, §17.13.6.2) on the second page.
    const bytes = docx(
      p('Cover') +
        '<w:p><w:r><w:fldChar w:fldCharType="begin"/></w:r>' +
        '<w:r><w:instrText> PAGEREF target </w:instrText></w:r>' +
        '<w:r><w:fldChar w:fldCharType="separate"/></w:r><w:r><w:t>2</w:t></w:r>' +
        '<w:r><w:fldChar w:fldCharType="end"/></w:r></w:p>' +
        '<w:p><w:r><w:br w:type="page"/></w:r></w:p>' +
        p('Body').repeat(20) +
        '<w:p><w:bookmarkStart w:id="1" w:name="target"/><w:r><w:t>Target</w:t></w:r>' +
        '<w:bookmarkEnd w:id="1"/></w:p>' +
        `<!--${compressibleText(256 * 1024)}-->`
    );
    const container = document.createElement('div');
    const editor = createDocxEditor({ container, document: bytes, fonts: [] });
    try {
      let saving: ReturnType<typeof editor.save> | undefined;
      let edited = false;
      let stillOpening = false;
      const edit = () => {
        if (edited || editor.snapshot().isOpening || !editor.surface) return;
        if (!progressiveOpenPending(editor.surface)) return;
        edited = true;
        const paragraphId = editor.surface.session.paragraphIds()[0]!;
        const at = { paragraphId, offset: 5 };
        editor.surface.setSelection({ anchor: at, head: at });
        editor.exec({ type: 'insertBreak', kind: 'page' });
        stillOpening = progressiveOpenPending(editor.surface);
        saving = editor.save();
      };
      editor.on('change', edit);
      editor.on('selectionChange', edit);
      await until(() => !!saving);
      const saved = unzipSync(new Uint8Array(await saving!));
      expect(stillOpening).toBe(true);
      expect(strFromU8(saved['word/document.xml']!)).toContain('<w:t>3</w:t>');
    } finally {
      editor.destroy();
    }
  });

  for (const failure of ['throw', 'reject']) {
    test(`remaining layout can continue if a window cannot accept a task (${failure})`, async () => {
      const surface = {};
      let completed = 0;
      const view = {
        scheduler: {
          postTask() {
            const error = new Error('window closed before dispatch');
            if (failure === 'throw') throw error;
            return Promise.reject(error);
          },
        },
        setTimeout,
      } as unknown as Window;
      registerProgressiveOpen(surface, () => true);
      continueOpeningLayout(surface, {
        current: () => surface,
        view: () => view,
        slice: (run) => run(),
        settled: () => completed++,
      });
      await until(() => !progressiveOpenPending(surface));
      expect(completed).toBe(1);
    });
  }

  test('a queued slice follows the pages when the old window drops or delays its task', () => {
    const surface = {};
    const tasks: Array<() => void> = [];
    const host = () =>
      ({
        scheduler: {
          postTask(run: () => void) {
            tasks.push(run);
            return new Promise<never>(() => {});
          },
        },
      }) as unknown as Window;
    let view = host();
    let completed = 0;
    registerProgressiveOpen(surface, () => true);
    continueOpeningLayout(surface, {
      current: () => surface,
      view: () => view,
      slice: (run) => run(),
      settled: () => completed++,
    });
    const previous = tasks.shift()!;
    view = host();
    moveOpeningLayout(surface, view);
    moveOpeningLayout(surface, view);
    expect(tasks).toHaveLength(1);
    tasks.shift()!();
    expect(completed).toBe(1);
    previous();
    expect(completed).toBe(1);
  });

  test('remaining layout yields to input and stops when the surface changes', () => {
    const surface = {};
    let active: object | null = surface;
    const tasks: Array<() => void> = [];
    const view = {
      scheduler: {
        postTask(run: () => void, options: { priority: string }) {
          expect(options.priority).toBe('background');
          tasks.push(run);
          return Promise.resolve();
        },
      },
    } as unknown as Window;
    let count = 0;
    registerProgressiveOpen(surface, (budget) => {
      expect(budget).toBeLessThan(8);
      return ++count === 2;
    });
    continueOpeningLayout(surface, {
      current: () => active,
      view: () => view,
      slice: (run) => run(),
      settled: () => {
        throw new Error('The previous surface must not publish a layout');
      },
    });
    expect(count).toBe(0);
    tasks.shift()!();
    expect(count).toBe(1);
    active = null;
    tasks.shift()!();
    expect(count).toBe(1);
    expect(tasks).toHaveLength(0);
  });

  test('a text-heavy document defers on its CONTENT size, not its zipped size', async () => {
    // The regression this pins: a long tracked-changes document zips far under any
    // sensible zipped-size threshold, and the open froze with no loading state.
    expect(LARGE.byteLength).toBeLessThan(512 * 1024);
    const editor = createDocxEditor({ document: LARGE });
    const container = document.createElement('div');
    editor.attach(container);
    expect(editor.snapshot().isOpening).toBe(true);
    await until(() => editor.surface !== null);
    editor.destroy();
  });

  test('a document past the threshold ZIPPED defers too', async () => {
    expect(LARGE_ZIPPED.byteLength).toBeGreaterThanOrEqual(512 * 1024);
    const editor = createDocxEditor({ document: LARGE_ZIPPED });
    const container = document.createElement('div');
    editor.attach(container);
    expect(editor.snapshot().isOpening).toBe(true);
    await until(() => editor.surface !== null);
    expect(container.textContent).toContain('large zipped body');
    editor.destroy();
  });

  test('a small document still mounts synchronously', () => {
    const container = document.createElement('div');
    const editor = createDocxEditor({ container, document: SMALL });
    expect(editor.surface).not.toBeNull();
    expect(editor.snapshot().isOpening).toBe(false);
    editor.destroy();
  });

  test('attach schedules the mount: isOpening holds the window, isLoading stays false', async () => {
    const editor = createDocxEditor({ document: LARGE });
    const container = document.createElement('div');
    editor.attach(container);

    expect(editor.surface).toBeNull();
    expect(editor.snapshot().isOpening).toBe(true);
    // The gate-safe flag must not flicker: a host gating its mount point on it would
    // unmount the container the scheduled mount needs.
    expect(editor.snapshot().isLoading).toBe(false);

    await until(() => editor.surface !== null);
    expect(editor.snapshot().isOpening).toBe(false);
    expect(container.textContent).toContain('large document body');
    editor.destroy();
  });

  test('load() over a mounted document releases the old one at once', async () => {
    const container = document.createElement('div');
    const editor = createDocxEditor({ container, document: SMALL });
    let selectionEvents = 0;
    editor.on('selectionChange', () => {
      selectionEvents += 1;
    });
    const oldPageSetup = editor.snapshot().pageSetup;
    expect(oldPageSetup).not.toBeNull();

    editor.load(LARGE);
    // The old document is gone at once: no stale pages, chrome state or memory under the
    // loading screen. The overlay state says what is happening.
    expect(editor.snapshot().isOpening).toBe(true);
    expect(editor.snapshot().isLoading).toBe(false);
    expect(editor.surface).toBeNull();
    expect(container.textContent).not.toContain('small document body');
    // Scheduling emitted, so a subscribed host re-reads and shows its overlay.
    expect(selectionEvents).toBeGreaterThan(0);
    // The rulers and the loading page keep the old page geometry until the new one mounts.
    expect(editor.snapshot().pageSetup).toEqual(oldPageSetup);
    expect(editor.getPageSetup()).toBeNull();

    // The text shows under the opening preview first; wait for the open to finish.
    await until(
      () =>
        container.textContent?.includes('large document body') === true &&
        !editor.snapshot().isOpening
    );
    expect(editor.snapshot().pageSetup).toEqual(editor.getPageSetup());
    editor.destroy();
  });

  test('load() closes the previous comments pane before it shows the overlay', async () => {
    const container = document.createElement('div');
    const editor = createDocxEditor({
      container,
      document: SMALL,
      modules: [stubReviewModule()],
    });
    editor.exec({ type: 'toggleReviewPane' });
    expect(editor.isReviewPaneOpen()).toBe(true);

    editor.load(LARGE);

    expect(editor.snapshot().isOpening).toBe(true);
    expect(editor.isReviewPaneOpen()).toBe(false);
    await until(() => editor.surface?.session.bodyText().includes('large document body') === true);
    expect(editor.isReviewPaneOpen()).toBe(false);
    editor.destroy();
  });

  test('save() inside the window flushes the scheduled mount and answers the new document', async () => {
    const container = document.createElement('div');
    const editor = createDocxEditor({ container, document: SMALL });
    editor.load(LARGE);
    expect(editor.snapshot().isOpening).toBe(true);

    const buffer = await editor.save();
    expect(editor.snapshot().isOpening).toBe(false);
    expect(container.textContent).toContain('large document body');
    expect(buffer.byteLength).toBeGreaterThan(0);
    editor.destroy();
  });

  test('exec inside the window flushes the scheduled mount first', () => {
    const editor = createDocxEditor({ document: LARGE });
    const container = document.createElement('div');
    editor.attach(container);
    expect(editor.surface).toBeNull();

    editor.exec({ type: 'setEditingMode', mode: 'viewing' });
    expect(editor.surface).not.toBeNull();
    expect(editor.snapshot().isOpening).toBe(false);
    editor.destroy();
  });

  test('scrollToPage inside the window flushes the scheduled mount and lands', () => {
    const editor = createDocxEditor({ document: LARGE });
    const container = document.createElement('div');
    editor.attach(container);
    expect(editor.snapshot().isOpening).toBe(true);

    // A host's onReady-style scroll must address the just-loaded document. The reveal
    // itself needs real scroller geometry this bare container does not have; what this
    // pins is the flush — the call finds a MOUNTED document, not the yield window.
    editor.scrollToPage(1);
    expect(editor.surface).not.toBeNull();
    expect(editor.snapshot().isOpening).toBe(false);
    editor.destroy();
  });

  test('detach inside the window hands the scheduled document to the next attach', async () => {
    const container = document.createElement('div');
    const editor = createDocxEditor({ container, document: SMALL });
    editor.load(LARGE);
    expect(editor.snapshot().isOpening).toBe(true);

    editor.detach();
    expect(editor.snapshot().isOpening).toBe(false);
    // The scheduled document outranks the bytes saved off the old surface.
    const next = document.createElement('div');
    editor.attach(next);
    await until(() => next.textContent?.includes('large document body') === true);
    editor.destroy();
  });

  test('destroy inside the window cancels the scheduled mount', async () => {
    const editor = createDocxEditor({ document: LARGE });
    const container = document.createElement('div');
    editor.attach(container);
    expect(editor.snapshot().isOpening).toBe(true);

    editor.destroy();
    // Give the cancelled frame/task time to (not) fire.
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(editor.surface).toBeNull();
    expect(container.textContent ?? '').not.toContain('large document body');
  });
});

describe('host configuration during a deferred replacement', () => {
  test('uses incoming protection after a host leaves viewing', async () => {
    const container = document.createElement('div');
    const editor = createDocxEditor({
      container,
      mode: 'view',
      document: trackedDocx('<w:documentProtection w:edit="trackedChanges" w:enforcement="1"/>'),
    });
    try {
      editor.load(LARGE);
      expect(editor.snapshot().isOpening).toBe(true);
      editor.setMode('edit');
      expect(editor.snapshot().isOpening).toBe(true);
      expect(editor.getEditingMode()).toBe('viewing');
      await editor.save();
      expect(editor.surface!.session.bodyText()).toBe('large document body');
      expect(editor.snapshot().parseError).toBeNull();
      expect(editor.getEditingMode()).toBe('editing');
      expect(editor.snapshot().lastRejection).toBeNull();
    } finally {
      editor.destroy();
    }
  });

  test('does not adopt tracking from the previous document when an author arrives', async () => {
    const editor = createDocxEditor({
      container: document.createElement('div'),
      document: trackedDocx(),
      modules: [stubReviewModule()],
    });
    try {
      editor.load(LARGE);
      expect(editor.snapshot().isOpening).toBe(true);
      editor.setAuthor('Ada');
      expect(editor.snapshot().isOpening).toBe(true);
      expect(editor.getEditingMode()).toBe('editing');
      await editor.save();
      expect(editor.surface!.session.bodyText()).toBe('large document body');
      expect(editor.getEditingMode()).toBe('editing');
      expect(editor.snapshot().lastRejection).toBeNull();
    } finally {
      editor.destroy();
    }
  });

  test('preserves the incoming document protection refusal after resolving host intent', async () => {
    const editor = createDocxEditor({
      container: document.createElement('div'),
      document: SMALL,
      mode: 'view',
    });
    const protectedReplacement = zipSync({
      ...unzipSync(LARGE),
      ...unzipSync(
        trackedDocx('<w:documentProtection w:edit="trackedChanges" w:enforcement="1"/>')
      ),
    });
    try {
      editor.load(protectedReplacement);
      expect(editor.snapshot().isOpening).toBe(true);
      editor.setMode('edit');
      await editor.save();
      expect(editor.snapshot().parseError).toBeNull();
      expect(editor.getEditingMode()).toBe('viewing');
      expect(editor.snapshot().lastRejection).toBe(
        'this document permits editing only as tracked changes'
      );
    } finally {
      editor.destroy();
    }
  });

  test('keeps pending host intent across detach and attach', async () => {
    const editor = createDocxEditor({
      container: document.createElement('div'),
      document: SMALL,
      mode: 'view',
    });
    try {
      editor.load(LARGE);
      editor.setMode('edit');
      editor.detach();
      editor.attach(document.createElement('div'));
      await editor.save();
      expect(editor.surface!.session.bodyText()).toBe('large document body');
      expect(editor.getEditingMode()).toBe('editing');
    } finally {
      editor.destroy();
    }
  });

  test('a reader choice while detached replaces queued host intent', async () => {
    const editor = createDocxEditor({
      container: document.createElement('div'),
      document: SMALL,
      mode: 'view',
    });
    try {
      editor.load(LARGE);
      editor.setMode('edit');
      editor.detach();
      expect(editor.setEditingMode('viewing').ok).toBe(true);
      editor.attach(document.createElement('div'));
      await editor.save();
      expect(editor.getEditingMode()).toBe('viewing');
    } finally {
      editor.destroy();
    }
  });

  test('a completed suggesting request while detached replaces queued host intent', async () => {
    const editor = createDocxEditor({
      container: document.createElement('div'),
      document: SMALL,
      mode: 'view',
      modules: [stubReviewModule()],
    });
    try {
      editor.load(LARGE);
      editor.setMode('edit');
      editor.detach();
      expect(editor.setEditingMode('suggesting').ok).toBe(false);
      editor.setAuthor('Ada');
      editor.attach(document.createElement('div'));
      await editor.save();
      expect(editor.getEditingMode()).toBe('suggesting');
    } finally {
      editor.destroy();
    }
  });

  test('an author update preserves a pending release of the host viewing lock', async () => {
    const editor = createDocxEditor({
      container: document.createElement('div'),
      document: SMALL,
      mode: 'view',
    });
    try {
      editor.load(LARGE);
      editor.setMode(undefined);
      editor.setAuthor('Ada');
      await editor.save();
      expect(editor.getEditingMode()).toBe('editing');
      expect(editor.snapshot().lastRejection).toBeNull();
    } finally {
      editor.destroy();
    }
  });

  test('resolves the latest configuration against a superseding document', async () => {
    const editor = createDocxEditor({
      container: document.createElement('div'),
      document: trackedDocx(),
      modules: [stubReviewModule()],
    });
    try {
      editor.load(LARGE);
      editor.setAuthor('Ada');
      editor.setMode('view');
      editor.setMode('suggesting');
      editor.setAuthor(undefined);
      editor.setMode('edit');
      editor.setAuthor('Grace');
      editor.load(SMALL);
      expect(editor.surface!.session.bodyText()).toBe('small document body');
      expect(editor.getEditingMode()).toBe('editing');
      expect(editor.snapshot().lastRejection).toBeNull();
    } finally {
      editor.destroy();
    }
  });
});
