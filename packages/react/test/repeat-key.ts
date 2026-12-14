import { expect, spyOn } from 'bun:test';
import { flushSync } from 'react-dom';

export function repeatKey(
  container: HTMLElement,
  key: string,
  count: number,
  { inputPending = false, altKey = false } = {}
): Promise<void> {
  const pages = container.querySelector<HTMLElement>('[contenteditable="true"]')!;
  return repeatInput(
    count,
    (i) => {
      pages.dispatchEvent(
        new KeyboardEvent('keydown', {
          key,
          altKey,
          bubbles: true,
          cancelable: true,
          repeat: i > 0,
        })
      );
    },
    { inputPending }
  );
}

/**
 * React's act() would drain lower-priority updates between inputs and hide the
 * failure. Run just the input and the editor's microtask notifications. With
 * input pending, only synchronous listeners run before the next input.
 */
export async function repeatInput(
  count: number,
  dispatch: (index: number) => void,
  { inputPending = false } = {}
): Promise<void> {
  const env = globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean };
  const saved = env.IS_REACT_ACT_ENVIRONMENT;
  const scheduling = Object.getOwnPropertyDescriptor(navigator, 'scheduling');
  // happy-dom can report a failed notification through console.error instead of throwing.
  const errors = spyOn(console, 'error').mockImplementation(() => {});
  try {
    env.IS_REACT_ACT_ENVIRONMENT = false;
    if (inputPending) {
      Object.defineProperty(navigator, 'scheduling', {
        value: { isInputPending: () => true },
        configurable: true,
      });
    }
    for (let i = 0; i < count; i++) {
      flushSync(() => dispatch(i));
      await Promise.resolve();
      flushSync(() => {});
    }
    expect(errors.mock.calls.map((args) => String(args[0]))).toEqual([]);
  } finally {
    errors.mockRestore();
    if (saved === undefined) delete env.IS_REACT_ACT_ENVIRONMENT;
    else env.IS_REACT_ACT_ENVIRONMENT = saved;
    if (inputPending) {
      if (scheduling) Object.defineProperty(navigator, 'scheduling', scheduling);
      else Reflect.deleteProperty(navigator, 'scheduling');
    }
  }
}
