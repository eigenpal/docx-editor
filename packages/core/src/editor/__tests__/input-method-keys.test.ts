// `isComposingKeyEvent`: the keys that an input method owns, for dialog and widget inputs.
//
// A key during a composition belongs to the input method. Safari sends the key that commits
// a composition after `compositionend`, with `keyCode` 229 and `isComposing` false: a commit
// Enter, Escape, Backspace, or Delete is the input method's, and a commit Tab still acts.

import { GlobalRegistrator } from '@happy-dom/global-registrator';
if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();

import { afterEach, beforeAll, expect, test } from 'bun:test';
import { isComposingKeyEvent, trackInputMethodCommits } from '../input-method-keys.ts';

let input: HTMLInputElement;
beforeAll(() => trackInputMethodCommits(document));
afterEach(() => input?.remove());

function field(): HTMLInputElement {
  input = document.createElement('input');
  document.body.append(input);
  return input;
}

function compositionEnd(target: HTMLElement): number {
  const event = new CompositionEvent('compositionend', { bubbles: true });
  target.dispatchEvent(event);
  return event.timeStamp;
}

/** Dispatch a keydown and answer what the helper says about it inside a handler. */
function press(
  target: HTMLElement,
  fields: { key: string; keyCode: number; isComposing?: boolean; timeStamp?: number }
): boolean {
  const event = new KeyboardEvent('keydown', { key: fields.key, bubbles: true, cancelable: true });
  for (const [name, value] of Object.entries({ isComposing: false, ...fields }))
    Object.defineProperty(event, name, { value, configurable: true });
  let owned = false;
  const listener = (seen: Event): void => {
    owned = isComposingKeyEvent(seen as KeyboardEvent);
  };
  target.addEventListener('keydown', listener);
  target.dispatchEvent(event);
  target.removeEventListener('keydown', listener);
  return owned;
}

test('a key during a composition is the input method’s', () => {
  expect(press(field(), { key: 'Enter', keyCode: 229, isComposing: true })).toBe(true);
});

test('an ordinary Enter or Escape is the page’s', () => {
  const target = field();
  expect(press(target, { key: 'Enter', keyCode: 13 })).toBe(false);
  expect(press(target, { key: 'Escape', keyCode: 27 })).toBe(false);
});

test('the Enter, Escape, Backspace, or Delete that commits after compositionend is owned', () => {
  const target = field();
  for (const key of ['Enter', 'Escape', 'Backspace', 'Delete']) {
    compositionEnd(target);
    expect(press(target, { key, keyCode: 229 })).toBe(true);
  }
});

test('only the first key after compositionend can be the commit key', () => {
  const target = field();
  compositionEnd(target);
  expect(press(target, { key: 'Enter', keyCode: 229 })).toBe(true);
  expect(press(target, { key: 'Enter', keyCode: 229 })).toBe(false);
});

test('a commit Tab or arrow key still does its own action', () => {
  const target = field();
  compositionEnd(target);
  expect(press(target, { key: 'Tab', keyCode: 229 })).toBe(false);
  compositionEnd(target);
  expect(press(target, { key: 'ArrowLeft', keyCode: 229 })).toBe(false);
});

test('a keyCode 229 key long after the composition, or with none before it, is the page’s', () => {
  const target = field();
  const ended = compositionEnd(target);
  expect(press(target, { key: 'Enter', keyCode: 229, timeStamp: ended + 600 })).toBe(false);
  expect(press(target, { key: 'Enter', keyCode: 229 })).toBe(false);
});

test('a capture listener on the document already sees the commit key classified', () => {
  const target = field();
  let owned: boolean | undefined;
  const listener = (event: KeyboardEvent): void => {
    owned = isComposingKeyEvent(event);
  };
  document.addEventListener('keydown', listener, true);
  try {
    compositionEnd(target);
    const event = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true });
    Object.defineProperty(event, 'keyCode', { value: 229 });
    target.dispatchEvent(event);
  } finally {
    document.removeEventListener('keydown', listener, true);
  }
  expect(owned).toBe(true);
});
