import { expect, test } from 'bun:test';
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
const COMMIT = { targetReads: 25, perOtherPage: 14 };
const JOIN = { targetReads: 34, perOtherPage: 16, displayIds: 8 };
const CANCEL = { targetReads: 10, perOtherPage: 3 };
const REFUSED = { targetReads: 15, perOtherPage: 7 };
// A start that lands queued typing before the input method takes the page.
const FLUSHED_START = { targetReads: 22, perOtherPage: 13 };
// A queued break reads the model order once. It also adds a page. That
// page exists only after the commit, so its share of the total is smaller.
const breakBudget = (pageCount: number) => ({
  targetReads: 39,
  perOtherPage: 28,
  maxOtherReads: 28 * (pageCount - 1) + 22,
  modelIds: pageCount * 8,
});

async function verifyComposition(pageCount: number, mode: 'edit' | 'view') {
  const size = pageCount * 8;
  const container = document.body.appendChild(document.createElement('div'));
  const editor = createDocxEditor({ container, document: pageFixture(size), mode, fonts: [] });
  const witness = handlerWitness(mode + ' composition');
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
  function act(label: string, budget: PageBudget, run: () => unknown, handlers: string[]) {
    const layout = surface.publishedLayout();
    const watch = monitorPages(
      'composition',
      layout.pages,
      documentOrder(layout),
      modelOrder(),
      published
    );
    try {
      // Without a break, the total is the sum of the limits on all other pages.
      const maxOtherReads = budget.maxOtherReads ?? (budget.perOtherPage ?? 0) * (pageCount - 1);
      const { otherReads } = watch.measure(
        mode + ' composition ' + label,
        { targetPage: target, ...budget, maxOtherReads },
        run
      );
      advisory.add(label, otherReads, maxOtherReads);
    } finally {
      watch.close();
    }
    witness.expect(label, handlers);
  }
  // compositionend and the flush that a later edit or read would do: the visible result.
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
      expect(span(2).textContent).toBe(TEXT);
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
    const tail = surface.session.paragraphIds()[target * 8 + 9]!;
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
    expect(body()).toBe(lines.join('\n'));
    expect(revision()).toBe(initial);
    // Rejected: a selection change during the composition does not move the model.
    // Wait past the echo window of the programmatic selection first. The handler
    // returns before any captured call, so the kept selection is the result check.
    await new Promise((resolve) => setTimeout(resolve, 0));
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
    expect(surface.state().selection).toEqual({ anchor: at(5, 3), head: at(5, 3) });
    history('undo', committed.join('\n'));
    history('redo', joined.join('\n'));
    witness.expect('join history', []);

    witness.done();
    advisory.report();
    return witness;
  } finally {
    witness.restore();
    editor.destroy();
    container.remove();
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

// The commit reads grow with the page count. This case is too slow for every
// check:reads run, so its name does not match the 'read limits' filter.
test('composition page reads on 128 pages', async () =>
  record('128', await verifyComposition(128, 'edit')));
