import { afterEach, expect, test } from 'bun:test';
import { createDocxEditor } from '../../packages/core/src/editor/docx-editor.ts';
import { storyParagraphOrder } from '../../packages/core/src/editor/surface-scope.ts';
import { documentOrder } from '../../packages/core/src/layout/document-order.ts';
import { checked } from './action-evidence.ts';
import {
  monitorPages,
  otherPageAdvisory,
  pageFixture,
  TEXT,
  type PageBudget,
} from './action-gesture-pages.ts';
import { handlerWitness } from './action-handler-witness.ts';

// The fixture is eight one-line w:p (CT_P, §17.3.1.22) per page, each with the
// w:t (CT_Text, §17.3.3.31) "abcdefgh". The expected text comes from this
// fixture and from the composed strings.
const SURFACE_START = 'handler:paginated-surface.ts:onCompositionStart';
const SYNC_START = 'handler:surface-selection-sync.ts:onCompositionStart';
const SYNC_END = 'handler:surface-selection-sync.ts:onCompositionEnd';
// The registered callback that afterCompositionEnd returns. It calls the sync
// handler, then inserts a page break that a Ctrl+Enter during the composition
// queued. A capture witnesses only its innermost handler, so the outer start
// and end handlers each need a capture from their own code.
const SURFACE_END = 'handler:paginated-surface.ts:onCompositionEndThenBreak';

// The test DOM ignores `data` in the CompositionEvent init dictionary.
function compositionEnd(data: string) {
  const event = new CompositionEvent('compositionend', { bubbles: true });
  Object.defineProperty(event, 'data', { value: data, configurable: true });
  return event;
}

// The limits cover cached layouts and paragraph orders. The monitor
// starts at the first lookup of each layout and the insertion of each
// order. A start without queued typing reads no page or paragraph order.
//
// `passes` and `addedPageReads` give the exact net total for all other pages.
// Each page limit leaves room above the reads, so one more scan can stay below it.
// An added read and a removed read can cancel out. The total can't show that.
interface StepBudget extends Omit<PageBudget, 'maxOtherReads'> {
  /** Reads of each page that exists before the step, except the target page. */
  passes?: number;
  /** Reads of the page that the step adds. */
  addedPageReads?: number;
}
const COMMIT: StepBudget = { targetReads: 25, perOtherPage: 14, passes: 5 };
const JOIN: StepBudget = { targetReads: 34, perOtherPage: 16, passes: 7, displayIds: 8 };
const CANCEL: StepBudget = { targetReads: 10, perOtherPage: 3, passes: 2 };
const REFUSED: StepBudget = { targetReads: 15, perOtherPage: 7, passes: 4 };
// A start that lands queued typing before the input method takes the page.
const FLUSHED_START: StepBudget = { targetReads: 22, perOtherPage: 13, passes: 5 };
// A queued break reads the model order once. It also adds a page.
const breakBudget = (pageCount: number): StepBudget => ({
  targetReads: 39,
  perOtherPage: 28,
  passes: 12,
  addedPageReads: 15,
  modelIds: pageCount * 8,
});

// When a check times out, the runner starts the next test before the `finally`
// block of that check. Until its editor and its selection hook are gone, they
// also act in the later tests of this file and of other files.
let closeRunning: (() => void) | undefined;
afterEach(() => closeRunning?.());

// The control limits only the total. Normal work can exceed any other limit.
const NO_LIMIT = Number.MAX_SAFE_INTEGER;
const TOTAL_ONLY: PageBudget = {
  targetReads: NO_LIMIT,
  perOtherPage: NO_LIMIT,
  displayIds: NO_LIMIT,
  modelIds: NO_LIMIT,
};

/**
 * `control` checks the monitored total alone. The first run with an empty map
 * records the reads of each step. The next run with that map adds one scan of
 * the published pages to each step, and only the recorded total must refuse it.
 */
async function verifyComposition(
  pageCount: number,
  mode: 'edit' | 'view',
  control?: Map<string, number>
) {
  const scanning = !!control?.size;
  const size = pageCount * 8;
  const container = document.body.appendChild(document.createElement('div'));
  const editor = createDocxEditor({ container, document: pageFixture(size), mode, fonts: [] });
  const witness = handlerWitness(mode + ' composition');
  let open = true;
  const close = () => {
    if (!open) return;
    open = false;
    witness.restore();
    editor.destroy();
    container.remove();
  };
  closeRunning = close;
  const advisory = otherPageAdvisory(mode + ' composition', pageCount);
  const surface = editor.surface!;
  const root = container.querySelector<HTMLElement>('.docx-pages')!;
  witness.capture(document, 'getSelection');
  const ids = surface.session.paragraphIds();
  const body = () => surface.session.bodyText();
  const lines = Array<string>(size).fill(TEXT);
  expect(body()).toBe(lines.join('\n'));
  const target = pageCount - 1;
  const id = (index: number) => ids[target * 8 + index]!;
  const at = (index: number, offset: number) => ({ paragraphId: id(index), offset });
  const span = (index: number) =>
    [...root.querySelectorAll<HTMLElement>('[data-paragraph-id][data-start]')].find(
      (element) => element.dataset.paragraphId === id(index)
    )!;
  // The input method writes the painted DOM. The surface reads it back at the end.
  const write = (index: number, text: string) => (span(index).textContent = text);
  // The painted text of each w:p from the target page on. The range of a painted run
  // covers its text. It does not cover text that only the input method wrote.
  const painted = () => {
    const from = surface.session.paragraphIds().slice(target * 8);
    const text = new Map(from.map((key) => [key, '']));
    for (const page of [...root.children].slice(target))
      for (const element of page.querySelectorAll<HTMLElement>('[data-paragraph-id][data-start]')) {
        const { paragraphId, start, end } = element.dataset;
        const before = text.get(paragraphId!);
        if (before === undefined) continue;
        const after = before + element.textContent;
        expect([Number(start), Number(end)], 'the painted range of a run').toEqual([
          before.length,
          after.length,
        ]);
        text.set(paragraphId!, after);
      }
    return [...text.values()];
  };
  const revision = () => surface.session.revisionFor({ kind: 'body' });
  const modelOrder = () => storyParagraphOrder(surface.session, { kind: 'body' });
  // A commit publishes a new layout and new orders. Watch the ones that the
  // step starts from and the ones that it publishes.
  // publishedLayout() does not flush: queued typing stays queued until the step.
  const published = {
    layout: () => surface.publishedLayout(),
    display: (layout: unknown) =>
      documentOrder(layout as ReturnType<typeof surface.publishedLayout>),
    model: modelOrder,
    modelKey: () => surface.session.part().root,
  };
  function act(label: string, budget: StepBudget, run: () => unknown, handlers: string[]) {
    const { passes = 0, addedPageReads = 0, ...limits } = budget;
    const layout = surface.publishedLayout();
    const watch = monitorPages(
      'composition',
      layout.pages,
      documentOrder(layout),
      modelOrder(),
      published
    );
    try {
      const total = passes * (pageCount - 1) + addedPageReads;
      const name = mode + ' composition ' + label;
      const measure = (caps: PageBudget, maxOtherReads: number, step = run) =>
        watch.measure(name, { targetPage: target, ...caps, maxOtherReads }, step).otherReads;
      if (scanning) {
        const recorded = control!.get(label)!;
        let scanned = 0;
        let failure = 'no failure';
        try {
          measure(TOTAL_ONLY, recorded, () => {
            run();
            surface.publishedLayout().pages.forEach((_, i) => (scanned += i === target ? 0 : 1));
          });
        } catch (error) {
          failure = (error as Error).message;
        }
        expect(scanned, name + ': the added scan must read other pages').toBeGreaterThan(0);
        // The whole report, without the reads of the editor. The scan has its own line.
        expect(failure.split('\n').filter((line) => !/^  \d+ × packages\//.test(line))).toEqual([
          `Unexpected work during ${name} (${pageCount} pages)`,
          `otherReads = ${recorded + scanned} (limit ${recorded}). Reads outside the target by line:`,
          `  ${scanned} × unknown`,
          'Reproduce with bun test ./scripts/bench/action-composition.test.ts',
        ]);
      } else if (control) {
        control.set(label, measure(TOTAL_ONLY, NO_LIMIT));
      } else {
        let otherReads: number;
        try {
          otherReads = measure(limits, total);
        } catch (error) {
          if (error instanceof Error && error.message.startsWith('Unexpected work'))
            error.message +=
              '\nCompare these lines with main, and remove the extra scan. ' +
              'To list the lines on main, see scripts/bench/README.md.';
          throw error;
        }
        expect(
          otherReads,
          `${name}: reads of other pages fell from ${total} to ${otherReads}. ` +
            'Run bun test ./scripts/bench/action-composition.test.ts to check 128 pages. ' +
            'Then lower passes or addedPageReads for this step'
        ).toBe(total);
        advisory.add(label, otherReads, total);
      }
    } finally {
      watch.close();
    }
    witness.expect(label, handlers);
  }
  // compositionend and the flush that a later edit or read would do: the visible result.
  // This does not show that the editor schedules the commit by itself. For that, see
  // packages/core/src/editor/__tests__/composition-commit-queue.test.ts.
  const finish = (data: string) => {
    root.dispatchEvent(compositionEnd(data));
    surface.flushPendingInput();
  };
  const start = () =>
    root.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }));
  const select = (anchor: ReturnType<typeof at>, head = anchor) => {
    surface.setSelection({ anchor, head });
    witness.expect('set selection', []);
  };
  const history = (type: 'undo' | 'redo', expected: string) => {
    expect(editor.exec({ type }).ok).toBe(true);
    expect(body()).toBe(expected);
  };

  try {
    editor.focus();
    witness.expect('focus', []);
    if (mode === 'view') {
      // Rejected: the viewing mode refuses the composed text and repaints the original.
      select(at(2, 3));
      const before = revision();
      act('refused start', {}, start, [SYNC_START]);
      write(2, 'abc中defgh');
      // The refused end calls the sync handler only: the wrapper queues no break.
      act('refused end', REFUSED, () => finish('中'), [SYNC_END]);
      expect(revision()).toBe(before);
      expect(body()).toBe(lines.join('\n'));
      expect(surface.state().lastRejection).not.toBeNull();
      expect(painted()).toEqual(lines.slice(target * 8));
      // Rejected: no history step to undo or redo.
      for (const type of ['undo', 'redo'] as const) {
        const result = editor.exec({ type });
        expect(result.ok && result.changed).toBe(false);
        expect(body()).toBe(lines.join('\n'));
      }
      witness.expect('history', []);
      witness.done();
      advisory.report();
      return witness;
    }

    // Typing queues until the next flush. The start lands it before the input
    // method takes the page, so the outer start handler paints.
    select(at(7, 3));
    const typed = revision();
    root.dispatchEvent(
      new InputEvent('beforeinput', {
        bubbles: true,
        cancelable: true,
        inputType: 'insertText',
        data: 'x',
      })
    );
    witness.expect('type', []);
    expect(revision()).toBe(typed);
    act('flushed start', FLUSHED_START, start, [SURFACE_START, SYNC_START]);
    const withX = lines.slice();
    withX[target * 8 + 7] = 'abcxdefgh';
    expect(body()).toBe(withX.join('\n'));
    expect(painted()).toEqual(withX.slice(target * 8));
    // Ctrl+Enter during the composition: the input method owns the key, so the
    // break waits for the commit (surface-composition-page-break.ts).
    write(7, 'abcx中defgh');
    const chord = new KeyboardEvent('keydown', { bubbles: true, cancelable: true, key: 'Enter' });
    for (const [name, value] of Object.entries({ keyCode: 229, isComposing: true, ctrlKey: true }))
      Object.defineProperty(chord, name, { value, configurable: true });
    act('Ctrl+Enter', {}, () => root.dispatchEvent(chord), []);
    expect(chord.defaultPrevented).toBe(false);
    expect(body()).toBe(withX.join('\n'));
    // The commit lands the composed text. Then the break takes a paragraph of
    // its own, between the text and the tail, and the caret starts the tail.
    act('end with break', breakBudget(pageCount), () => finish('中'), [SYNC_END, SURFACE_END]);
    const broken = withX.slice();
    broken.splice(target * 8 + 7, 1, 'abcx中', '\f', 'defgh');
    expect(body()).toBe(broken.join('\n'));
    expect(painted()).toEqual(broken.slice(target * 8));
    // The break adds exactly one page, and the tail is on it.
    const tail = surface.session.paragraphIds()[target * 8 + 9]!;
    const sheets = [...root.querySelectorAll<HTMLElement>(':scope > [data-page-index]')];
    expect(sheets.length).toBe(pageCount + 1);
    expect(surface.publishedLayout().pages.length).toBe(pageCount + 1);
    expect(sheets[pageCount]!.textContent).toBe('defgh');
    expect(sheets[pageCount]!.querySelector(`[data-paragraph-id="${tail}"]`)).not.toBeNull();
    expect(surface.state().selection).toEqual({
      anchor: { paragraphId: tail, offset: 0 },
      head: { paragraphId: tail, offset: 0 },
    });
    // The typing, the composition, and the break are three history steps.
    const composed = withX.slice();
    composed[target * 8 + 7] = 'abcx中defgh';
    history('undo', composed.join('\n'));
    history('redo', broken.join('\n'));
    history('undo', composed.join('\n'));
    history('undo', withX.join('\n'));
    history('undo', lines.join('\n'));
    witness.expect('break history', []);

    // Commit: the model keeps its text until compositionend. The page shows the marked text.
    select(at(2, 3));
    const initial = revision();
    act('start', {}, start, [SYNC_START]);
    write(2, 'abc中defgh');
    write(2, 'abc中文defgh');
    expect(span(2).textContent).toBe('abc中文defgh');
    expect(painted).toThrow('the painted range of a run');
    expect(body()).toBe(lines.join('\n'));
    expect(revision()).toBe(initial);
    // Rejected: a selection change during the composition does not move the model.
    // Wait past the echo window of the programmatic selection first. The handler
    // returns before any captured call, so the kept selection is the result check.
    await new Promise((resolve) => setTimeout(resolve, 0));
    if (!open) throw new Error('This check timed out, and its editor is closed.');
    witness.expect('echo window', []);
    act(
      'selection during composition',
      {},
      () => {
        document.getSelection()!.collapse(span(5).firstChild!, 1);
        document.dispatchEvent(new Event('selectionchange'));
      },
      []
    );
    expect(surface.state().selection).toEqual({ anchor: at(2, 3), head: at(2, 3) });
    act('end', COMMIT, () => finish('中文'), [SYNC_END]);
    const committed = lines.slice();
    committed[target * 8 + 2] = 'abc中文defgh';
    expect(body()).toBe(committed.join('\n'));
    expect(painted()).toEqual(committed.slice(target * 8));
    expect(surface.state().selection).toEqual({ anchor: at(2, 5), head: at(2, 5) });
    // One composition is one history step.
    history('undo', lines.join('\n'));
    history('redo', committed.join('\n'));
    witness.expect('commit history', []);

    // Cancelled: the input method removes its marked text and ends with no data.
    select(at(4, 2));
    const kept = revision();
    act('cancel start', {}, start, [SYNC_START]);
    write(4, 'ab中cdefgh');
    write(4, TEXT);
    act('cancel end', CANCEL, () => finish(''), [SYNC_END]);
    expect(revision()).toBe(kept);
    expect(body()).toBe(committed.join('\n'));
    expect(span(4).textContent).toBe(TEXT);
    expect(surface.state().selection).toEqual({ anchor: at(4, 2), head: at(4, 2) });
    // The cancel adds no history step: Undo removes the committed composition.
    history('undo', lines.join('\n'));
    history('redo', committed.join('\n'));
    witness.expect('cancel history', []);

    // Across two paragraphs, the composed string from the event replaces the selection.
    select(at(5, 2), at(6, 4));
    act('join start', {}, start, [SYNC_START]);
    act('join end', JOIN, () => finish('X'), [SYNC_END]);
    const joined = committed.slice();
    joined.splice(target * 8 + 5, 2, 'abXefgh');
    expect(body()).toBe(joined.join('\n'));
    expect(painted()).toEqual(joined.slice(target * 8));
    expect(surface.state().selection).toEqual({ anchor: at(5, 3), head: at(5, 3) });
    history('undo', committed.join('\n'));
    history('redo', joined.join('\n'));
    witness.expect('join history', []);

    witness.done();
    advisory.report();
    return witness;
  } finally {
    close();
  }
}

// Each check gets one frozen capture from a step that expected its handler.
// Viewing mode refuses typing and the break, so the outer handlers have no
// capture from their own code there.
function record(suffix: string, witness: ReturnType<typeof handlerWitness>) {
  checked('composition-sync-start-' + suffix, [SYNC_START], witness.proof(SYNC_START));
  checked('composition-sync-end-' + suffix, [SYNC_END], witness.proof(SYNC_END));
  if (suffix === 'view') return;
  checked(
    'composition-surface-start-' + suffix,
    [SURFACE_START, 'command:undo', 'command:redo'],
    witness.proof(SURFACE_START)
  );
  checked('composition-surface-end-' + suffix, [SURFACE_END], witness.proof(SURFACE_END));
}

test('composition read limits on 2 pages', async () =>
  record('2', await verifyComposition(2, 'edit')));

test('composition read limits in viewing mode', async () =>
  record('view', await verifyComposition(2, 'view')));

// This control records its own totals and ignores the page and order limits. A
// change in the work of a step fails the checks above, not this control.
test('composition read limits refuse one more scan of the pages', async () => {
  for (const mode of ['edit', 'view'] as const) {
    const reads = new Map<string, number>();
    await verifyComposition(2, mode, reads);
    await verifyComposition(2, mode, reads);
  }
});

// The commit reads grow with the page count. This case is too slow for every
// check:reads run, so its name does not match the 'read limits' filter.
test('composition page reads on 128 pages', async () =>
  record('128', await verifyComposition(128, 'edit')));
