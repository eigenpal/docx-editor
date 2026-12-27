import { expect, test } from 'bun:test';
import { closeUnfinished, mountClipboard, recordClipboard } from './action-clipboard-pages.ts';
import { handlerWitness } from './action-handler-witness.ts';

// A clipboard check that times out leaves its editor and its clipboard recorder open. These
// tests leave them open on purpose. Nothing here waits, so the order of tasks cannot matter.

const SELECTION = 'handler:surface-selection-sync.ts:onSelectionChange';
const clipboardNow = () => Object.getOwnPropertyDescriptor(navigator, 'clipboard');

/** Put the document selection outside the editors, and check which handlers answer a change. */
function watchSelection() {
  // With the selection outside its pages, an editor writes none of its own at mount. Its
  // handler then reads the document selection on the next event instead of ignoring an echo.
  const outside = document.body.appendChild(document.createElement('p'));
  outside.textContent = 'outside';
  document.getSelection()!.setBaseAndExtent(outside.firstChild!, 0, outside.firstChild!, 3);
  return {
    expect(label: string, handlers: string[]) {
      const witness = handlerWitness('cleanup');
      witness.capture(document, 'getSelection');
      try {
        document.dispatchEvent(new Event('selectionchange'));
        witness.expect(label, handlers);
      } finally {
        witness.restore();
      }
    },
    close() {
      document.getSelection()!.removeAllRanges();
      outside.remove();
    },
  };
}

test('cleanup closes the editor and the recorder that a check left open, each time', () => {
  const own = clipboardNow();
  const selection = watchSelection();
  try {
    for (const round of ['first', 'second']) {
      const { root } = mountClipboard(2, 'edit');
      recordClipboard('rich');
      selection.expect(round + ' open editor', [SELECTION]);
      expect(clipboardNow()).not.toEqual(own);

      closeUnfinished();
      expect(root.isConnected).toBe(false);
      selection.expect(round + ' closed editor', []);
      expect(clipboardNow()).toEqual(own);
    }
  } finally {
    selection.close();
    closeUnfinished();
  }
});

test('a late finally block leaves the next check alone', () => {
  const own = clipboardNow();
  const selection = watchSelection();
  try {
    const late = mountClipboard(2, 'edit');
    const lateRecorder = recordClipboard('rich');
    closeUnfinished();

    const next = mountClipboard(2, 'edit');
    const nextRecorder = recordClipboard('plain');
    const installed = navigator.clipboard;
    // The timed-out check continues now and reaches its own `finally` block.
    lateRecorder.restore();
    late.close();
    expect(navigator.clipboard).toBe(installed);
    expect(next.root.isConnected).toBe(true);
    selection.expect('next editor', [SELECTION]);

    // The next check still closes its own editor and recorder.
    nextRecorder.restore();
    next.close();
    expect(clipboardNow()).toEqual(own);
    expect(next.root.isConnected).toBe(false);
    selection.expect('no editor', []);
  } finally {
    selection.close();
    closeUnfinished();
  }
});

test('cleanup tries every step and reports each failure', () => {
  const own = clipboardNow();
  const selection = watchSelection();
  const mountFailing = (reason: string) => {
    const mounted = mountClipboard(2, 'edit');
    const destroy = mounted.editor.destroy;
    mounted.editor.destroy = () => {
      destroy.call(mounted.editor);
      throw new Error(reason);
    };
    // The real destroy() empties this container. Only the cleanup step removes it.
    return mounted.root.closest('body > div')!;
  };
  const failure = () => {
    try {
      closeUnfinished();
    } catch (error) {
      return error;
    }
    return undefined;
  };
  try {
    // The recorder is the older step, so it runs after the failure.
    recordClipboard('rich');
    const one = mountFailing('one');
    expect(one.isConnected).toBe(true);
    expect(failure()).toEqual(new Error('one'));
    expect(one.isConnected).toBe(false);
    expect(clipboardNow()).toEqual(own);

    recordClipboard('rich');
    const older = mountFailing('older');
    const newer = mountFailing('newer');
    const both = failure() as AggregateError;
    expect(both).toBeInstanceOf(AggregateError);
    expect(both.errors).toEqual([new Error('newer'), new Error('older')]);
    expect(both.message).toBe('Cleanup failed: Error: newer; Error: older');
    expect([older.isConnected, newer.isConnected]).toEqual([false, false]);
    expect(clipboardNow()).toEqual(own);
    selection.expect('no editor', []);
    // A failed step does not run again.
    expect(failure()).toBeUndefined();
  } finally {
    selection.close();
    closeUnfinished();
  }
});
