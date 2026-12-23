import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createDocxEditor } from '../../packages/core/src/editor/docx-editor.ts';
import { storyParagraphOrder } from '../../packages/core/src/editor/surface-scope.ts';
import { documentOrder } from '../../packages/core/src/layout/document-order.ts';
import { FIELD_BUDGET, mountFieldBox } from './action-context-menu.ts';
import { runCases } from './action-coverage.ts';
import { checked } from './action-evidence.ts';
import { monitorPages, otherPageAdvisory, pageFixture } from './action-gesture-pages.ts';
import { handlerAttribution } from './action-handler-frames.ts';
import { handlerWitness } from './action-handler-witness.ts';
import handlers from './action-handlers.json';

// Negative controls for the gesture and composition checks. Each one injects
// a fault into a real editor run and expects the check to fail.
const DOWN = 'handler:surface-pointer.ts:onPointerDown';
const UP = 'handler:surface-pointer.ts:onPointerUp';
const SURFACE_START = 'handler:paginated-surface.ts:onCompositionStart';
const SYNC_START = 'handler:surface-selection-sync.ts:onCompositionStart';
const SYNC_END = 'handler:surface-selection-sync.ts:onCompositionEnd';
const SURFACE_END = 'handler:paginated-surface.ts:onCompositionEndThenBreak';
const source = (name: string) => readFileSync('packages/core/src/editor/' + name, 'utf8');

function mount(pageCount = 2) {
  const container = document.body.appendChild(document.createElement('div'));
  const editor = createDocxEditor({ container, document: pageFixture(pageCount * 8), fonts: [] });
  const surface = editor.surface!;
  const root = container.querySelector<HTMLElement>('.docx-pages')!;
  Object.defineProperty(root, 'getBoundingClientRect', {
    configurable: true,
    value: () => ({ left: 0, top: 0, x: 0, y: 0, right: 1000, bottom: 1000 }),
  });
  const layout = surface.layout();
  const page = layout.pages.at(-1)!;
  const y = (row: number) => {
    const fragment = page.fragments[row]!;
    return (page.contentBox.y + fragment.box.y + fragment.box.height / 2) * (96 / 72);
  };
  const x = (page.contentBox.x + 1) * (96 / 72);
  const pointer = (type: string, row = 2) =>
    new PointerEvent(type, {
      bubbles: true,
      cancelable: true,
      button: 0,
      pointerId: 1,
      pointerType: 'mouse',
      clientX: x,
      clientY: y(row),
    });
  const close = () => {
    editor.destroy();
    container.remove();
  };
  return { editor, surface, root, layout, pointer, close };
}

test('a step fails on a missing, a wrong, or an extra handler', () => {
  const { editor, root, pointer, close } = mount();
  const witness = handlerWitness();
  try {
    witness.capture(root, 'setPointerCapture');
    witness.capture(root, 'releasePointerCapture');
    editor.focus();
    root.dispatchEvent(pointer('pointerdown'));
    // Wrong: a press does not witness the release handler.
    expect(() => witness.expect('press', [UP])).toThrow();
    root.dispatchEvent(pointer('pointerdown'));
    // Extra: a press that the step does not expect.
    expect(() => witness.expect('press', [])).toThrow();
    // Missing: no handler ran in this step.
    expect(() => witness.expect('nothing', [DOWN])).toThrow();
    document.dispatchEvent(pointer('pointerup'));
    // Unchecked: a capture without an asserted step.
    expect(() => witness.done()).toThrow(/unchecked handler steps/);
  } finally {
    witness.restore();
    close();
  }
});

test('a capture gives credit only to the registered handler that it reached', () => {
  const { editor, root, pointer, close } = mount();
  const witness = handlerWitness();
  try {
    witness.capture(root, 'setPointerCapture');
    editor.focus();
    root.dispatchEvent(pointer('pointerdown'));
    witness.expect('press', [DOWN]);
    // No step expected the release handler, so there is no proof for it.
    expect(() => witness.proof(UP)).toThrow(/No verified step/);
    const frames = witness.proof(DOWN);
    // The same frames give no credit to another handler or to an unregistered one.
    const real = handlerAttribution(handlers, source);
    expect(real.witnessedRoutes([UP], frames)).toEqual([]);
    const unregistered = handlerAttribution(
      { ...handlers, 'surface-pointer.ts': ['onPointerUp'] },
      source
    );
    expect([...unregistered.witnessedHandlers(frames)]).toEqual([]);
    // A proof is single use, and a frozen capture is accepted only once.
    expect(() => witness.proof(DOWN)).toThrow(/No verified step/);
    checked('injected-pointer-down', [DOWN], frames);
    expect(() => checked('injected-pointer-down-again', [DOWN], frames)).toThrow(
      /fresh editorFrames/
    );
  } finally {
    witness.restore();
    close();
  }
});

test('the coverage runner refuses a capture claimed for another handler', () => {
  const { editor, root, pointer, close } = mount();
  const witness = handlerWitness();
  const dir = mkdtempSync(join(tmpdir(), 'gesture-run-'));
  try {
    witness.capture(root, 'setPointerCapture');
    editor.focus();
    root.dispatchEvent(pointer('pointerdown'));
    witness.expect('press', [DOWN]);
    const frames = witness.proof(DOWN);
    const { results, missing } = runCases(dir, ['reads'], (_, output) =>
      writeFileSync(
        join(output, 'results'),
        [
          { action: 'down', routes: [DOWN], frames },
          { action: 'up', routes: [UP], frames },
        ]
          .map((row) => JSON.stringify(row))
          .join('\n')
      )
    );
    expect([...results.get('reads')!.get('down')!]).toEqual([DOWN]);
    expect([...results.get('reads')!.get('up')!]).toEqual([]);
    expect(missing).toEqual([
      'No frame for ' +
        UP +
        ' in reads check up. Pass editorFrames() from a spy reached by this handler to checked().',
    ]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
    witness.restore();
    close();
  }
});

test('a capture witnesses only its innermost handler', () => {
  const container = document.body.appendChild(document.createElement('div'));
  const editor = createDocxEditor({
    container,
    document: pageFixture(16),
    mode: 'view',
    fonts: [],
  });
  const root = container.querySelector<HTMLElement>('.docx-pages')!;
  const witness = handlerWitness('view');
  try {
    witness.capture(document, 'getSelection');
    editor.focus();
    const span = root.querySelector<HTMLElement>('[data-paragraph-id][data-start]')!;
    const paragraphId = span.dataset.paragraphId!;
    editor.surface!.setSelection({
      anchor: { paragraphId, offset: 3 },
      head: { paragraphId, offset: 3 },
    });
    // The outer start handler reaches getSelection only through the sync
    // handler, so its own code is not witnessed.
    root.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }));
    expect(() => witness.expect('start', [SURFACE_START, SYNC_START])).toThrow(/view start/);
    // The refused end reaches getSelection through both end handlers. The
    // wrapper only calls the sync handler, and it queues no break.
    span.textContent = 'abc中defgh';
    const end = new CompositionEvent('compositionend', { bubbles: true });
    Object.defineProperty(end, 'data', { value: '中' });
    root.dispatchEvent(end);
    editor.surface!.flushPendingInput();
    witness.expect('end', [SYNC_END]);
    expect(() => witness.proof(SURFACE_END)).toThrow(/No verified step has a separate capture/);
    expect(witness.proof(SYNC_END).length).toBeGreaterThan(0);
  } finally {
    witness.restore();
    editor.destroy();
    container.remove();
  }
});

test('the page monitor fails on reads of another page, repeated reads, and order scans', () => {
  const { editor, surface, root, layout, pointer, close } = mount();
  const pages = layout.pages;
  const order = documentOrder(layout);
  const model = storyParagraphOrder(surface.session, { kind: 'body' });
  const watch = monitorPages('gesture-witness', pages, order, model);
  const capture = root.setPointerCapture;
  // The press calls this method. The injected reads run inside the real handler.
  let inject = () => {};
  root.setPointerCapture = function (this: HTMLElement, id: number) {
    inject();
    return capture.call(this, id);
  };
  // A new row for each press and a release after it: no multi-click.
  let row = 0;
  const press = () => root.dispatchEvent(pointer('pointerdown', ++row));
  const release = () => document.dispatchEvent(pointer('pointerup', row));
  // The pinned page limits of a press in editing mode on two pages. A press on
  // another row can rank the order up to nine times (editor/surface-text-drag.ts).
  const budget = {
    targetPage: 1,
    targetReads: 23,
    perOtherPage: 8,
    maxOtherReads: 8,
    displayIds: 9 * 16,
  };
  const measure = (label: string) => {
    try {
      return watch.measure(label, budget, press);
    } finally {
      release();
    }
  };
  try {
    editor.focus();
    const control = measure('control');
    expect(control.hits[0]).toBeGreaterThan(0);
    expect(control.hits[1]).toBeGreaterThan(0);
    // Each fault adds one more read than the limit, so it fails whatever the
    // editor reads. The report names the handler line that made the reads.
    const caller = /\n {2}9 × packages\/core\/src\/editor\/surface-pointer\.ts:\d+\n/;
    // Wrong area: another page.
    inject = () => void Array.from({ length: 9 }, () => pages[0]);
    expect(() => measure('other page')).toThrow(/page\[0\] = \d+ \(limit 8\)\. Reads by line:/);
    expect(() => measure('other page')).toThrow(caller);
    expect(() => measure('other page')).toThrow(
      'bun test ./scripts/bench/action-gesture-witness.test.ts'
    );
    // Duplicate: the target page.
    inject = () => void Array.from({ length: 24 }, () => pages[1]);
    expect(() => measure('target page')).toThrow(/page\[1\] = \d+ \(limit 23\)/);
    // Order scan: ten more full scans of the paragraph order.
    inject = () => void Array.from({ length: 10 }, () => Array.from(order));
    expect(() => measure('order')).toThrow(/displayIds = \d+ \(limit 144\)/);
    inject = () => {};
    measure('after');
  } finally {
    watch.close();
    root.setPointerCapture = capture;
    close();
  }
});

test('a page budget must bound the total when it permits reads on other pages', () => {
  const pages = Array.from({ length: 8 }, (_, i) => i);
  const watch = monitorPages('gesture-witness', pages, [], []);
  try {
    const budget = { targetPage: 7, targetReads: 2, perOtherPage: 8 };
    for (const maxOtherReads of [undefined, NaN, Infinity, -1, 0.5]) {
      expect(() => watch.measure('move', { ...budget, maxOtherReads }, () => pages[0])).toThrow(
        'move needs a total limit for reads outside the target page'
      );
    }
    // A zero per-page limit already rules out all reads on other pages.
    expect(watch.measure('release', { ...budget, perOtherPage: 0 }, () => pages[7]).result).toBe(7);
  } finally {
    watch.close();
  }
});

test('a press fails on extra reads spread across pages below every page limit', () => {
  const { editor, root, layout, pointer, close } = mount(8);
  const pages = layout.pages;
  const watch = monitorPages('gesture-witness', pages, documentOrder(layout), []);
  const capture = root.setPointerCapture;
  let extra = false;
  root.setPointerCapture = function (this: HTMLElement, id: number) {
    // The binary search visits pages 3, 5, and 6 on its way to page 7.
    if (extra) for (const index of [0, 1, 2, 4]) void pages[index];
    return capture.call(this, id);
  };
  let row = 0;
  const measure = (maxOtherReads = 7 * 8) => {
    row++;
    try {
      return watch.measure(
        'sparse press',
        {
          targetPage: 7,
          targetReads: 23,
          perOtherPage: 8,
          displayIds: 9 * 64,
          maxOtherReads,
        },
        () => root.dispatchEvent(pointer('pointerdown', row))
      );
    } finally {
      document.dispatchEvent(pointer('pointerup', row));
    }
  };
  try {
    editor.focus();
    const before = measure();
    extra = true;
    const after = measure();
    expect(after.otherReads).toBe(before.otherReads + 4);
    const fault = () => measure(before.otherReads);
    expect(fault).toThrow(
      'otherReads = ' + after.otherReads + ' (limit ' + before.otherReads + ')'
    );
    expect(fault).toThrow(/4 × packages\/core\/src\/editor\/surface-pointer\.ts:\d+/);
    expect(fault).toThrow('bun test ./scripts/bench/action-gesture-witness.test.ts');
    extra = false;
    measure(before.otherReads);
  } finally {
    root.setPointerCapture = capture;
    watch.close();
    close();
  }
});

test('the page monitor counts reads of a layout that the step publishes', () => {
  const { editor, surface, root, close } = mount();
  const model = () => storyParagraphOrder(surface.session, { kind: 'body' });
  const published = {
    layout: () => surface.publishedLayout(),
    display: (layout: unknown) =>
      documentOrder(layout as ReturnType<typeof surface.publishedLayout>),
    model,
    modelKey: () => surface.session.part().root,
  };
  const getSelection = document.getSelection;
  let start: unknown;
  let scans = 0;
  // A real commit reaches getSelection after it publishes its layout. Then
  // the injected scans read every page of the new layout.
  document.getSelection = function (this: Document) {
    const layout = surface.publishedLayout();
    if (layout !== start)
      for (let i = 0; i < scans; i++) for (const page of layout.pages) void page.fragments;
    return getSelection.call(this);
  };
  const ids = surface.session.paragraphIds();
  let row = 8;
  // Commit 'x' at the start of the next row on the last page.
  function commit(label: string, follow: boolean, injected: number) {
    const layout = surface.publishedLayout();
    const watch = monitorPages(
      'gesture-witness',
      layout.pages,
      documentOrder(layout),
      model(),
      follow ? published : undefined
    );
    const id = ids[++row]!;
    surface.setSelection({
      anchor: { paragraphId: id, offset: 0 },
      head: { paragraphId: id, offset: 0 },
    });
    try {
      return watch.measure(
        label,
        { targetPage: 1, targetReads: 1000, perOtherPage: 30, maxOtherReads: 30 },
        () => {
          start = layout;
          scans = injected;
          root.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }));
          const span = [...root.querySelectorAll<HTMLElement>('[data-paragraph-id]')].find(
            (element) => element.dataset.paragraphId === id
          )!;
          span.textContent = 'x' + span.textContent;
          const end = new CompositionEvent('compositionend', { bubbles: true });
          Object.defineProperty(end, 'data', { value: 'x' });
          root.dispatchEvent(end);
          surface.flushPendingInput();
        }
      );
    } finally {
      scans = 0;
      watch.close();
      expect(surface.session.bodyText().split('\n')[row]).toBe('xabcdefgh');
    }
  }
  try {
    editor.focus();
    // Control: the commit stays within the limits and publishes a layout.
    const control = commit('control', true, 0);
    expect(surface.publishedLayout()).not.toBe(start);
    expect(control.hits[0]).toBeGreaterThan(0);
    // Without following, 50 scans of the published layout pass unseen.
    expect(commit('unfollowed', false, 50).hits[0]).toBeLessThanOrEqual(30);
    // With following, the same scans fail the limit of the other page.
    expect(() => commit('followed', true, 50)).toThrow(/page\[0\] = \d+ \(limit 30\)/);
    // A cached order that the monitor did not watch fails the step.
    published.display = (layout) => [
      ...documentOrder(layout as ReturnType<typeof surface.publishedLayout>),
    ];
    expect(() => commit('copied order', true, 0)).toThrow(
      /cached a layout paragraph order that the monitor did not watch/
    );
  } finally {
    document.getSelection = getSelection;
    close();
  }
});

type FieldBox = ReturnType<typeof mountFieldBox>;

/** Right-click the field in a new editor. The fault runs once, inside the handler. */
function rightClickField(follow: boolean, fault?: (box: FieldBox) => void) {
  const getSelection = document.getSelection;
  const box = mountFieldBox();
  let faults = 0;
  try {
    box.editor.focus();
    const watch = box.watch('gesture-witness', follow);
    box.press();
    // The handler writes the native selection after the box opens.
    document.getSelection = function (this: Document) {
      if (fault && box.boxPages.length && !faults++) fault(box);
      return getSelection.call(this);
    };
    return watch.measure('context menu field', FIELD_BUDGET, box.menu).otherReads;
  } finally {
    document.getSelection = getSelection;
    box.destroy();
    expect(faults > 0).toBe(!!fault);
  }
}

test('the context menu limits fail on one more scan of the text box layout', () => {
  // Read only the pages of the open box.
  const scan = ({ boxPages }: FieldBox) => {
    for (const page of boxPages.at(-1)!) void page;
  };
  const limit = FIELD_BUDGET.maxOtherReads!;
  expect(rightClickField(true)).toBe(limit);
  expect(() => rightClickField(true, scan)).toThrow(`otherReads = ${limit + 7} (limit ${limit})`);
  // Without the layout of the open box, the monitor misses its reads and the scan.
  const unfollowed = rightClickField(false);
  expect(unfollowed).toBeLessThan(limit);
  expect(rightClickField(false, scan)).toBe(unfollowed);
});

test('the context menu check fails on a new paragraph order', () => {
  // The editor keeps the orders of eight stories. Push out the order of this
  // document with eight other roots, so that the next read builds a new one.
  const rebuild = ({ surface }: FieldBox) => {
    type Session = Parameters<typeof storyParagraphOrder>[0];
    for (let i = 0; i < 8; i++) {
      const other = { part: () => ({ root: {} }), paragraphIdsIn: () => [] };
      storyParagraphOrder(other as unknown as Session, { kind: 'body' });
    }
    storyParagraphOrder(surface.session, { kind: 'body' });
  };
  expect(() => rightClickField(true, rebuild)).toThrow(
    'The step cached a model paragraph order that the monitor did not watch.'
  );
});

test('the advisory reports counted reads outside the target, even on sparse pages', () => {
  const pages = Array.from({ length: 128 }, (_, i) => i);
  const watch = monitorPages('gesture-witness', pages, [], []);
  const advisory = otherPageAdvisory('pointer', pages.length);
  try {
    const budget = { targetPage: 127, targetReads: 2, perOtherPage: 8, maxOtherReads: 4 };
    expect(advisory.summary()).toBeUndefined();
    const { otherReads } = watch.measure('move', budget, () => [
      pages[6],
      pages[127],
      pages[127],
      pages[3],
      pages[6],
    ]);
    expect(otherReads).toBe(3);
    advisory.add('move', otherReads, 4);
    advisory.add('move', 2);
    expect(advisory.summary()).toContain('128 pages · reads outside the target page · move 3/4 ·');
  } finally {
    watch.close();
  }
});
