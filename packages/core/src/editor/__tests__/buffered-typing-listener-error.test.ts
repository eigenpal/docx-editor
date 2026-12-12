// A host callback that throws while buffered typing lands (#2683). An error after the commit
// fails the call once and keeps the keys typed once. An error before the commit keeps the
// keys for the next flush. Typed keys become run text: ECMA-376 Part 1 §17.3.3.31 `t`
// (`CT_Text`) in §17.3.2.25 `r` (`CT_R`).

import { GlobalRegistrator } from '@happy-dom/global-registrator';
if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();

import { expect, test } from 'bun:test';
import { createDocxEditor, type DocxEditorInstance } from '../docx-editor.ts';
import { mountPaginatedSurface, type PaginatedSurface } from '../paginated-surface.ts';
import { docx, paragraph, putCaret } from './paginated-surface-fixtures.ts';

const HOST_ERROR = new Error('host listener failed');

/** Runs `run` and returns what it threw, or `undefined`. */
function thrownBy(run: () => void): unknown {
  try {
    run();
  } catch (error) {
    return error;
  }
  return undefined;
}

/** After the failed flush: no second copy, the caret after the keys, one undo step, saved. */
async function expectTypedOnce(surface: PaginatedSurface, reopen: (bytes: Uint8Array) => string) {
  expect(surface.session.bodyText()).toBe('Sharedab');
  expect(surface.state().selection.head.offset).toBe(8);
  surface.flushPendingInput();
  expect(surface.session.bodyText()).toBe('Sharedab');
  // Later keys follow the first ones, in the same typing run.
  surface.enqueueType('c');
  surface.flushPendingInput();
  expect(surface.session.bodyText()).toBe('Sharedabc');
  expect(reopen(new Uint8Array(await surface.save()))).toBe('Sharedabc');
  surface.undo();
  expect(surface.session.bodyText()).toBe('Shared');
  surface.redo();
  expect(surface.session.bodyText()).toBe('Sharedabc');
}

function reopenedText(bytes: Uint8Array): string {
  const result = mountPaginatedSurface(document.createElement('div'), bytes, { scale: 1 });
  if (!result.ok) throw new Error(result.reason);
  try {
    return result.surface.session.bodyText();
  } finally {
    result.surface.destroy();
  }
}

for (const hook of ['onChange', 'onEdit'] as const) {
  test(`a surface ${hook} that throws after buffered keys commit types them once`, async () => {
    let armed = false;
    let calls = 0;
    const result = mountPaginatedSurface(document.createElement('div'), docx(paragraph('Shared')), {
      scale: 1,
      [hook]: () => {
        calls += 1;
        if (!armed) return;
        armed = false;
        throw HOST_ERROR;
      },
    });
    if (!result.ok) throw new Error(result.reason);
    const surface = result.surface;
    try {
      putCaret(surface, 6);
      surface.enqueueType('ab');
      armed = true;
      calls = 0;
      expect(thrownBy(() => surface.flushPendingInput())).toBe(HOST_ERROR);
      expect(calls).toBeGreaterThan(0);
      await expectTypedOnce(surface, reopenedText);
    } finally {
      surface.destroy();
    }
  });
}

test('an editor change listener that throws after buffered keys commit types them once', async () => {
  const container = document.createElement('div');
  document.body.append(container);
  const editor = createDocxEditor({
    document: docx(paragraph('Shared')),
    container,
  }) as DocxEditorInstance;
  try {
    const surface = editor.surface!;
    putCaret(surface, 6);
    let armed = true;
    const heard: number[] = [];
    editor.on('change', (change) => {
      heard.push(change.revision);
      if (!armed) return;
      armed = false;
      throw HOST_ERROR;
    });
    surface.enqueueType('ab');
    const before = surface.session.packageRevision();
    expect(thrownBy(() => surface.flushPendingInput())).toBe(HOST_ERROR);
    // The listener heard the commit once, after it completed.
    expect(heard).toEqual([surface.session.packageRevision()]);
    expect(heard[0]).toBeGreaterThan(before);
    await expectTypedOnce(surface, reopenedText);
  } finally {
    editor.destroy();
    container.remove();
  }
});

test('an editor change listener that throws on undo keeps undo and redo whole', () => {
  const container = document.createElement('div');
  document.body.append(container);
  const editor = createDocxEditor({
    document: docx(paragraph('Shared')),
    container,
  }) as DocxEditorInstance;
  try {
    const surface = editor.surface!;
    putCaret(surface, 6);
    surface.enqueueType('ab');
    surface.flushPendingInput();
    let armed = true;
    editor.on('change', () => {
      if (!armed) return;
      armed = false;
      throw HOST_ERROR;
    });
    expect(thrownBy(() => surface.undo())).toBe(HOST_ERROR);
    expect(surface.session.bodyText()).toBe('Shared');
    expect(surface.state().selection.head.offset).toBe(6);
    surface.redo();
    expect(surface.session.bodyText()).toBe('Sharedab');
    expect(surface.state().selection.head.offset).toBe(8);
  } finally {
    editor.destroy();
    container.remove();
  }
});

test('a commit that fails before it lands keeps the buffered keys for the next flush', () => {
  const result = mountPaginatedSurface(document.createElement('div'), docx(paragraph('Shared')), {
    scale: 1,
  });
  if (!result.ok) throw new Error(result.reason);
  const surface = result.surface;
  try {
    putCaret(surface, 6);
    const session = surface.session as { applyTreeOps: (...args: unknown[]) => unknown };
    const apply = session.applyTreeOps;
    let failures = 1;
    session.applyTreeOps = function (...args: unknown[]) {
      if (failures > 0) {
        failures -= 1;
        throw HOST_ERROR;
      }
      return apply.apply(this, args);
    };
    surface.enqueueType('ab');
    expect(thrownBy(() => surface.flushPendingInput())).toBe(HOST_ERROR);
    expect(surface.session.bodyText()).toBe('Shared');
    // Keys typed after the failure follow the kept ones.
    surface.enqueueType('c');
    surface.flushPendingInput();
    expect(surface.session.bodyText()).toBe('Sharedabc');
    expect(surface.state().selection.head.offset).toBe(9);
  } finally {
    surface.destroy();
  }
});

// A command flushes buffered keys before it edits. The keys' listener error waits for the
// command, which still runs. Enter splits the paragraph: §17.3.1.22 `p` (`CT_P`).
const COMMANDS = {
  splitParagraph: { command: { type: 'splitParagraph' }, texts: ['headab', 'tail', 'other'] },
  insertText: { command: { type: 'insertText', text: 'Z' }, texts: ['headabZtail', 'other'] },
} as const;

for (const [name, { command, texts }] of Object.entries(COMMANDS)) {
  test(`a change listener that throws on buffered keys keeps a later ${name}`, () => {
    const container = document.createElement('div');
    document.body.append(container);
    const editor = createDocxEditor({
      document: docx(paragraph('headtail') + paragraph('other')),
      container,
    }) as DocxEditorInstance;
    try {
      const surface = editor.surface!;
      const [match] = editor.findMatches('headtail');
      const caret = { paragraphId: match!.blockId, offset: 4 };
      expect(editor.exec({ type: 'setSelection', range: { anchor: caret, head: caret } }).ok).toBe(
        true
      );
      surface.enqueueType('ab');
      let armed = true;
      const heard: number[] = [];
      editor.on('change', (change) => {
        heard.push(change.revision);
        if (!armed) return;
        armed = false;
        throw HOST_ERROR;
      });
      // Each commit lists only its own paragraphs, and every listed id reads back at once.
      const unread: string[] = [];
      const events: number[] = [];
      editor.on('paragraphsChange', (event) => {
        events.push(event.revision);
        for (const id of [...event.added, ...event.changed]) {
          if (!editor.getParagraphText(id)) unread.push(id);
        }
      });
      expect(thrownBy(() => editor.exec(command))).toBe(HOST_ERROR);
      expect(editor.getParagraphs().map((p) => p.text)).toEqual([...texts]);
      expect(heard).toHaveLength(2);
      expect(events).toEqual(heard);
      expect(unread).toEqual([]);
      // Typing continues after the command.
      surface.enqueueType('c');
      surface.flushPendingInput();
      expect(
        editor
          .getParagraphs()
          .map((p) => p.text)
          .join('|')
      ).toContain('c');
      while (surface.session.bodyText() !== 'headtail\nother') {
        expect(editor.exec({ type: 'undo' }).ok).toBe(true);
      }
      expect(editor.getParagraphs().map((p) => p.text)).toEqual(['headtail', 'other']);
    } finally {
      editor.destroy();
      container.remove();
    }
  });
}

test('a surface onEdit that throws on buffered keys keeps a later Enter', () => {
  let armed = false;
  const result = mountPaginatedSurface(
    document.createElement('div'),
    docx(paragraph('headtail') + paragraph('other')),
    {
      scale: 1,
      onEdit: () => {
        if (!armed) return;
        armed = false;
        throw HOST_ERROR;
      },
    }
  );
  if (!result.ok) throw new Error(result.reason);
  const surface = result.surface;
  try {
    putCaret(surface, 4);
    surface.enqueueType('ab');
    armed = true;
    expect(thrownBy(() => surface.splitParagraph())).toBe(HOST_ERROR);
    expect(surface.session.bodyText()).toBe('headab\ntail\nother');
    expect(surface.state().selection.head.offset).toBe(0);
    surface.enqueueType('c');
    surface.flushPendingInput();
    expect(surface.session.bodyText()).toBe('headab\nctail\nother');
  } finally {
    surface.destroy();
  }
});

for (const direction of ['undo', 'redo'] as const) {
  test(`a surface onEdit that throws on ${direction} keeps the caret, and typing continues`, async () => {
    let armed = false;
    const result = mountPaginatedSurface(document.createElement('div'), docx(paragraph('Shared')), {
      scale: 1,
      onEdit: () => {
        if (!armed) return;
        armed = false;
        throw HOST_ERROR;
      },
    });
    if (!result.ok) throw new Error(result.reason);
    const surface = result.surface;
    try {
      putCaret(surface, 6);
      surface.enqueueType('abcd');
      surface.flushPendingInput();
      if (direction === 'redo') surface.undo();
      armed = true;
      expect(thrownBy(() => surface[direction]())).toBe(HOST_ERROR);
      const text = direction === 'undo' ? 'Shared' : 'Sharedabcd';
      expect(surface.session.bodyText()).toBe(text);
      expect(surface.state().selection.head.offset).toBe(text.length);
      surface.enqueueType('Z');
      surface.flushPendingInput();
      expect(surface.session.bodyText()).toBe(`${text}Z`);
      expect(reopenedText(new Uint8Array(await surface.save()))).toBe(`${text}Z`);
    } finally {
      surface.destroy();
    }
  });
}
