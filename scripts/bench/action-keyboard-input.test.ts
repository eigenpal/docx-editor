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

const DOWN = 'handler:paginated-surface.ts:onKeyDown';
const DISPATCH = 'handler:paginated-surface.ts:dispatchKeyDown';
const KEY = 'handler:surface-input.ts:createKeyDownHandler';
const INPUT = 'handler:paginated-surface.ts:onBeforeInput';
const TEXT_INPUT = 'handler:surface-input.ts:createBeforeInputHandler';
const CHORD = 'handler:surface-direction-chord.ts:createDirectionChordHandler';
const ARROWS = [DOWN, DISPATCH, KEY];
// Limit reads of the selected page and each other page separately.
// Viewing can check the selected paragraph's format once without changing it.
const directionLimits = {
  edit: { 2: [24, 14], 1: [23, 13] },
  view: { 2: [7, 5], 1: [1, 0] },
} as const;
type Witness = ReturnType<typeof handlerWitness>;

// Capture the access in the outer listener as well as the command it dispatches.
// Preserve the live cancelled state. The browser can read it after preventDefault().
function arrow(witness: Witness, key: 'ArrowLeft' | 'ArrowRight') {
  const event = new KeyboardEvent('keydown', {
    key,
    bubbles: true,
    cancelable: true,
    shiftKey: key === 'ArrowRight',
  });
  const status = { read: () => Reflect.get(KeyboardEvent.prototype, 'defaultPrevented', event) };
  witness.capture(status, 'read');
  Object.defineProperty(event, 'defaultPrevented', { get: () => status.read() });
  witness.capture(event, 'preventDefault');
  return event;
}

function replacement(witness: Witness) {
  const event = new InputEvent('beforeinput', {
    bubbles: true,
    cancelable: true,
    inputType: 'insertText',
    data: 'X',
  });
  const value = event.inputType;
  const type = { read: () => value };
  witness.capture(type, 'read');
  Object.defineProperty(event, 'inputType', { get: () => type.read() });
  return event;
}

function shift(type: 'keydown' | 'keyup', location: 1 | 2) {
  const event = new KeyboardEvent(type, { bubbles: true, cancelable: true, key: 'Shift' });
  // happy-dom does not keep every KeyboardEventInit field.
  for (const [name, value] of Object.entries({
    ctrlKey: true,
    location,
    shiftKey: type === 'keydown',
  }))
    Object.defineProperty(event, name, { value, configurable: true });
  return event;
}

function verify(pageCount: number, mode: 'edit' | 'view') {
  const size = pageCount * 8;
  // Each w:p (CT_P, ECMA-376 Part 1 §17.3.1.22) has a w:r (CT_R, §17.3.2.25)
  // with w:t (CT_Text, §17.3.3.31). The last w:bidi (CT_OnOff, §17.3.1.6)
  // enables the direction chord. The selected paragraph starts left to right.
  const bytes = pageFixture(size, '<w:p><w:pPr><w:bidi/></w:pPr><w:r><w:t>RTL</w:t></w:r></w:p>');
  const container = document.body.appendChild(document.createElement('div'));
  const editor = createDocxEditor({ container, document: bytes, mode, fonts: [] });
  const witness = handlerWitness(mode + ' keyboard');
  const advisory = otherPageAdvisory(mode + ' keyboard', pageCount);
  const surface = editor.surface!;
  const root = container.querySelector<HTMLElement>('.docx-pages')!;
  const body = () => surface.session.bodyText();
  const ids = surface.session.paragraphIds();
  const index = size - 4;
  const target = pageCount - 1;
  const at = (offset: number) => ({ paragraphId: ids[index]!, offset });
  const selection = (anchor: number, head = anchor) => ({ anchor: at(anchor), head: at(head) });
  const model = () => storyParagraphOrder(surface.session, { kind: 'body' });
  const published = {
    layout: () => surface.publishedLayout(),
    display: (layout: unknown) =>
      documentOrder(layout as ReturnType<typeof surface.publishedLayout>),
    model,
    modelKey: () => surface.session.part().root,
  };
  let maxIdReads = 0;
  function act(label: string, budget: PageBudget, handlers: string[], run: () => void) {
    const layout = published.layout();
    const watch = monitorPages(
      'keyboard-input',
      layout.pages,
      documentOrder(layout),
      model(),
      published
    );
    try {
      const maxOtherReads = (budget.perOtherPage ?? 0) * target;
      const { otherReads, ids: measured } = watch.measure(
        mode + ' keyboard ' + label,
        { targetPage: target, ...budget, maxOtherReads },
        run
      );
      if (handlers.includes(CHORD)) maxIdReads = Math.max(maxIdReads, measured.displayIds);
      advisory.add(label, otherReads, maxOtherReads);
    } finally {
      watch.close();
    }
    witness.expect(label, handlers);
  }
  const edit = mode === 'edit';
  const lines = Array<string>(size).fill(TEXT).concat('RTL');
  const original = lines.join('\n');
  try {
    editor.focus();
    surface.setSelection(selection(4));
    expect(surface.layout().pages).toHaveLength(pageCount);
    expect(body()).toBe(original);
    const revision = surface.session.revisionFor({ kind: 'body' });
    witness.capture(surface, 'navigate');
    witness.capture(surface, 'setParagraphProperties');

    const left = arrow(witness, 'ArrowLeft');
    act('Left', edit ? { targetReads: 19 } : {}, ARROWS, () => {
      root.dispatchEvent(left);
      expect(left.defaultPrevented).toBe(edit);
    });
    const start = edit ? 3 : 4;
    expect(surface.state().selection).toEqual(selection(start));

    const right = arrow(witness, 'ArrowRight');
    act('Shift+Right', { targetReads: edit ? 11 : 19, perOtherPage: 1 }, ARROWS, () => {
      root.dispatchEvent(right);
      expect(right.defaultPrevented).toBe(true);
    });
    expect(surface.state().selection).toEqual(selection(start, start + 1));
    expect(surface.session.revisionFor({ kind: 'body' })).toBe(revision);

    const input = replacement(witness);
    act(
      'replace',
      { targetReads: edit ? 24 : 6, perOtherPage: edit ? 13 : 4, displayIds: 1 },
      [INPUT, TEXT_INPUT],
      () => {
        root.dispatchEvent(input);
        surface.flushPendingInput();
        expect(input.defaultPrevented).toBe(true);
      }
    );
    if (edit) lines[index] = 'abcXefgh';
    const after = lines.join('\n');
    expect(body()).toBe(after);
    const finalSelection = edit ? selection(4) : selection(4, 5);
    expect(surface.state().selection).toEqual(finalSelection);

    for (const location of [2, 1] as const) {
      const rtl = location === 2;
      const [targetReads, perOtherPage] = directionLimits[mode][location];
      // Two searches through the endpoint and two single-ID slices.
      // An indexed lookup needs only the two slices.
      const budget = { targetReads, perOtherPage, displayIds: 2 * (index + 1) + 2 };
      act(rtl ? 'Ctrl+Right Shift' : 'Ctrl+Left Shift', budget, [CHORD], () => {
        root.dispatchEvent(shift('keydown', location));
        root.dispatchEvent(shift('keyup', location));
        surface.flushPendingInput();
      });
      expect(editor.snapshot().formatting?.direction).toBe(edit && rtl ? 'rtl' : 'ltr');
      expect(surface.state().selection).toEqual(finalSelection);
      expect(body()).toBe(after);
    }
    if (edit) {
      for (const direction of ['rtl', 'ltr'] as const) {
        expect(editor.exec({ type: 'undo' }).ok).toBe(true);
        expect(editor.snapshot().formatting?.direction).toBe(direction);
        expect(body()).toBe(after);
      }
      expect(editor.exec({ type: 'undo' }).ok).toBe(true);
      expect(body()).toBe(original);
      for (const direction of ['ltr', 'rtl', 'ltr'] as const) {
        expect(editor.exec({ type: 'redo' }).ok).toBe(true);
        expect(editor.snapshot().formatting?.direction).toBe(direction);
        expect(body()).toBe(after);
      }
    } else expect(surface.session.revisionFor({ kind: 'body' })).toBe(revision);
    witness.done();
    advisory.report();
    if (maxIdReads > 2 && process.env.npm_lifecycle_event === 'check:reads')
      console.warn(
        '[advisory] ' +
          mode +
          ' keyboard · ' +
          pageCount +
          ' pages · Ctrl+Shift · ' +
          maxIdReads +
          ' paragraph ID reads · target 2 · bun test ./scripts/bench/action-keyboard-input.test.ts'
      );
  } finally {
    witness.restore();
    editor.destroy();
    container.remove();
  }
  return witness;
}

function record(suffix: string, witness: Witness) {
  for (const [name, route] of [
    ['keydown', DOWN],
    ['dispatch', DISPATCH],
    ['arrow', KEY],
    ['beforeinput', INPUT],
    ['direction', CHORD],
  ] as const) {
    checked('keyboard-' + name + '-' + suffix, [route], witness.proof(route));
  }
}

for (const count of [2, 8])
  test('keyboard input read limits on ' + count + ' pages', () =>
    record(String(count), verify(count, 'edit'))
  );
test('keyboard input read limits in viewing mode', () => record('view', verify(2, 'view')));
