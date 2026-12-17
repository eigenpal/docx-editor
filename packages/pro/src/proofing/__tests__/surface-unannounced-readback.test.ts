/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// The readback lane against a painted paragraph: an edit that the browser wrote into the page
// with no `beforeinput` reaches the model through the host's typing path, and the surface's
// own edits are left alone.

import { afterEach, describe, expect, test } from 'bun:test';
import type { ProofingSelection } from '@docx-editor.dev/core/editor';
import { bindUnannouncedInputReadback } from '../surface-unannounced-input.ts';

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** Pages with one paragraph of two spans, and a host that records what the lane does. */
function mount(model = 'I will recieve it') {
  let text = model;
  let selection: ProofingSelection = {
    anchor: { paragraphId: 'p1', offset: text.length },
    head: { paragraphId: 'p1', offset: text.length },
  };
  let typing = false;
  let removedRun: ProofingSelection | undefined;
  const calls: string[] = [];
  const pages = document.createElement('div');
  pages.className = 'docx-pages';
  pages.contentEditable = 'true';
  const fragment = document.createElement('div');
  fragment.className = 'docx-paragraph-fragment';
  fragment.dataset.paragraphId = 'p1';
  const paint = (): void => {
    fragment.replaceChildren();
    const cut = Math.min(7, text.length);
    for (const [start, end] of [
      [0, cut],
      [cut, text.length],
    ] as const) {
      const span = document.createElement('span');
      span.dataset.paragraphId = 'p1';
      span.dataset.start = String(start);
      span.dataset.end = String(end);
      span.textContent = text.slice(start, end);
      fragment.append(span);
    }
  };
  paint();
  pages.append(fragment);
  document.body.append(pages);
  const range = (): [number, number] => {
    const a = selection.anchor.offset;
    const b = selection.head.offset;
    return [Math.min(a, b), Math.max(a, b)];
  };
  const lane = bindUnannouncedInputReadback({
    pages,
    textOf: () => text,
    selection: () => selection,
    setSelection: (next) => {
      selection = next;
      calls.push(`select ${next.anchor.offset}-${next.head.offset}`);
    },
    type: (value) => {
      const [from, to] = range();
      text = text.slice(0, from) + value + text.slice(to);
      calls.push(`type ${value}`);
    },
    deleteSelection: () => {
      const [from, to] = range();
      text = text.slice(0, from) + text.slice(to);
      calls.push('delete');
    },
    repaint: () => {
      paint();
      calls.push('repaint');
    },
    around: (_event, run) => run(),
    paintedText: () => fragment.textContent,
    typingPending: (range) => {
      removedRun = range;
      return typing;
    },
  });
  /** Write `value` into the second span, put the caret after it, and fire `input`. */
  const write = (
    value: string,
    init: InputEventInit = { inputType: 'insertText', data: value }
  ) => {
    const span = fragment.lastElementChild!;
    span.textContent = value;
    document.getSelection()!.collapse(span.firstChild!, value.length);
    pages.dispatchEvent(new InputEvent('input', init));
  };
  return {
    pages,
    calls,
    lane,
    write,
    text: () => text,
    removedRun: () => removedRun,
    select: (next: ProofingSelection) => (selection = next),
    setTyping: (on: boolean) => (typing = on),
  };
}

let mounted: ReturnType<typeof mount> | null = null;
afterEach(() => {
  mounted?.lane.destroy();
  mounted?.pages.remove();
  mounted = null;
});

describe('bindUnannouncedInputReadback', () => {
  // ECMA-376 Part 1 §17.3.2.25 w:r (CT_R), §17.3.3.31 w:t (CT_Text).
  // A browser can move the replacement outside the painted paragraph.
  for (const variant of [
    'exact',
    'empty caret',
    'old text',
    'wrong end',
    'other line',
    'extra removal',
    'wrong word',
  ]) {
    test(`matches a removed run to the original text and the inserted word: ${variant}`, () => {
      mounted = mount('I will recieve');
      mounted.setTyping(true);
      const line = mounted.pages.firstElementChild as HTMLElement;
      const span = line.lastElementChild as HTMLElement;
      if (variant === 'empty caret') {
        const caret = document.createElement('div');
        mounted.pages.append(caret);
        caret.remove();
      }
      if (variant === 'old text') span.firstChild!.nodeValue = 'another';
      if (variant === 'wrong end') span.dataset.end = '15';
      if (variant === 'other line') line.dataset.paragraphId = 'p2';
      if (variant === 'extra removal') line.firstElementChild!.remove();
      span.firstChild!.remove();
      span.remove();
      const loose = document.createTextNode(variant === 'wrong word' ? 'unknown' : 'receive');
      mounted.pages.prepend(loose);
      document.getSelection()!.collapse(loose, 7);
      mounted.pages.dispatchEvent(
        new InputEvent('input', { inputType: 'insertText', data: 'receive' })
      );
      const range = {
        anchor: { paragraphId: 'p1', offset: 7 },
        head: { paragraphId: 'p1', offset: 14 },
      };
      expect(mounted.removedRun()).toEqual(
        variant === 'exact' || variant === 'empty caret' ? range : undefined
      );
      expect(mounted.calls).toEqual(['repaint']);
      expect(mounted.text()).toBe('I will recieve');
    });
  }

  for (const [previous, start, end] of [
    ['same word', 7, 14],
    ['different word', 2, 6],
    ['caret', 2, 2],
    ['whole paragraph', 0, 14],
    ['unknown target', 2, 6],
  ] as const) {
    test(`a loose word with no pending paint and a selection on ${previous}`, () => {
      mounted = mount('I will recieve');
      mounted.select({
        anchor: { paragraphId: 'p1', offset: start },
        head: { paragraphId: 'p1', offset: end },
      });
      if (previous !== 'unknown target') {
        const span = mounted.pages.querySelector('[data-start="7"]')!;
        span.firstChild!.remove();
        span.remove();
      }
      const loose = document.createTextNode('receive');
      mounted.pages.prepend(loose);
      document.getSelection()!.collapse(loose, 7);
      mounted.pages.dispatchEvent(
        new InputEvent('input', { inputType: 'insertText', data: 'receive' })
      );
      if (previous === 'unknown target') {
        expect(mounted.calls).toEqual(['repaint']);
        expect(mounted.text()).toBe('I will recieve');
      } else {
        expect(mounted.calls).toEqual(['select 7-14', 'type receive', 'repaint']);
        expect(mounted.text()).toBe('I will receive');
      }
    });
  }

  test('reads back a write with no beforeinput as typing over the whole fixed word', () => {
    mounted = mount();
    mounted.write('receive it', { inputType: 'insertText', data: 'receive' });
    expect(mounted.calls).toEqual(['select 7-14', 'type receive']);
    expect(mounted.text()).toBe('I will receive it');
  });

  test('a synthetic input with no type grows the edit to whole words', () => {
    mounted = mount();
    mounted.write('receive it', {});
    expect(mounted.calls).toEqual(['select 7-14', 'type receive']);
    expect(mounted.text()).toBe('I will receive it');
  });

  test('leaves the surface own edit alone: a let-through beforeinput', () => {
    mounted = mount();
    mounted.pages.dispatchEvent(
      new InputEvent('beforeinput', { inputType: 'insertText', data: 'x', cancelable: true })
    );
    mounted.write('recieve itx', { inputType: 'insertText', data: 'x' });
    expect(mounted.calls).toEqual([]);
  });

  test('a prevented edit that the browser also wrote is the surface own, not a second edit', () => {
    mounted = mount();
    const before = new InputEvent('beforeinput', {
      inputType: 'deleteContentBackward',
      cancelable: true,
    });
    before.preventDefault();
    mounted.pages.dispatchEvent(before);
    mounted.write('recieve i', { inputType: 'deleteContentBackward' });
    expect(mounted.calls).toEqual([]);
    expect(mounted.text()).toBe('I will recieve it');
  });

  test('a beforeinput is forgotten after its task', async () => {
    mounted = mount();
    mounted.pages.dispatchEvent(
      new InputEvent('beforeinput', { inputType: 'insertText', data: 'x', cancelable: true })
    );
    await sleep(10);
    mounted.write('receive it', { inputType: 'insertText', data: 'receive' });
    expect(mounted.text()).toBe('I will receive it');
  });

  test('drops the write while typed text is still buffered', () => {
    mounted = mount();
    mounted.setTyping(true);
    mounted.write('receive it', { inputType: 'insertText', data: 'receive' });
    expect(mounted.calls).toEqual(['repaint']);
    expect(mounted.text()).toBe('I will recieve it');
  });

  test('the fallback does not replace a model range wider than the fix', () => {
    mounted = mount();
    mounted.select({
      anchor: { paragraphId: 'p1', offset: 7 },
      head: { paragraphId: 'p1', offset: 17 },
    });
    // The write leaves the painted text unchanged, so the readback sees nothing.
    mounted.write('recieve it', { inputType: 'insertText', data: 'receive' });
    expect(mounted.calls).toEqual(['repaint']);
    expect(mounted.text()).toBe('I will recieve it');
  });

  test('a correction without a text change cannot replace a selection in another run', () => {
    // ECMA-376 Part 1 §17.3.2.25 w:r (CT_R) and §17.3.3.31 w:t (CT_Text).
    mounted = mount();
    mounted.select({
      anchor: { paragraphId: 'p1', offset: 2 },
      head: { paragraphId: 'p1', offset: 6 },
    });
    mounted.write('recieve it', { inputType: 'insertText', data: 'receive' });
    expect(mounted.calls).toEqual(['repaint']);
    expect(mounted.text()).toBe('I will recieve it');
  });

  test('the fallback types the fix over the word that the extension selected', () => {
    mounted = mount();
    mounted.select({
      anchor: { paragraphId: 'p1', offset: 7 },
      head: { paragraphId: 'p1', offset: 14 },
    });
    mounted.write('recieve it', { inputType: 'insertText', data: 'receive' });
    expect(mounted.calls).toEqual(['type receive', 'repaint']);
    expect(mounted.text()).toBe('I will receive it');
  });

  test('after a prevented edit, a different write in the same task is still read back', () => {
    mounted = mount();
    const before = new InputEvent('beforeinput', {
      inputType: 'insertText',
      data: 'x',
      cancelable: true,
    });
    before.preventDefault();
    mounted.pages.dispatchEvent(before);
    mounted.write('receive it', { inputType: 'insertText', data: 'receive' });
    expect(mounted.text()).toBe('I will receive it');
  });

  test('a prevented insertion that reached the page while typing is buffered is repainted', () => {
    mounted = mount();
    mounted.setTyping(true);
    const before = new InputEvent('beforeinput', {
      inputType: 'insertText',
      data: 'x',
      cancelable: true,
    });
    before.preventDefault();
    mounted.pages.dispatchEvent(before);
    mounted.write('recieve itx', { inputType: 'insertText', data: 'x' });
    expect(mounted.calls).toEqual(['repaint']);
    expect(mounted.text()).toBe('I will recieve it');
  });

  test('ignores input from a form control in the pages', () => {
    mounted = mount();
    const input = document.createElement('input');
    mounted.pages.append(input);
    input.dispatchEvent(
      new InputEvent('input', { bubbles: true, inputType: 'insertText', data: 'x' })
    );
    expect(mounted.calls).toEqual([]);
  });
});
