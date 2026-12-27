// A range with one end that names no paragraph, while a large document opens in parts.
//
// The opening shows a prefix of w:body (CT_Body, ECMA-376 Part 1 §17.2.2) and lays out the rest
// later. Each prefix used to move the missing end to the first w:p (CT_P, §17.3.1.22), so the
// next key replaced everything from the start of the document to the valid end.

import { GlobalRegistrator } from '@happy-dom/global-registrator';
if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();

import { afterEach, describe, expect, spyOn, test } from 'bun:test';
import { createDocxEditor, type DocxEditorInstance } from '../docx-editor.ts';
import type { PaginatedSurface } from '../paginated-surface-contract.ts';
import { STALE_CARET_REFUSAL } from '../surface-committed-caret.ts';
import { completeProgressiveOpen, progressiveOpenPending } from '../surface-progressive-open.ts';
import {
  closeStaleSelectionEditors,
  idsIn,
  openPending,
  watchPrefixes,
} from './stale-selection-fixture.ts';

const copies: DocxEditorInstance[] = [];
afterEach(() => {
  closeStaleSelectionEditors();
  for (const copy of copies.splice(0)) copy.destroy();
});

// The reason names the target of the command. The caret itself is still in the document.
const GONE = { ok: false, code: 'notFound', reason: 'the paragraph was not found' } as const;
const at = (paragraphId: string, offset: number) => ({ paragraphId, offset });
const lines = (surface: PaginatedSurface) =>
  (surface.session.storyText({ kind: 'body' }) ?? '').split('\n');
const keys = {
  command: (editor: DocxEditorInstance, text: string) =>
    void editor.exec({ type: 'insertText', text }),
  keyboard: (editor: DocxEditorInstance, text: string) => {
    editor
      .surface!.hostElement()
      .querySelector('.docx-pages')!
      .dispatchEvent(
        new InputEvent('beforeinput', {
          inputType: 'insertText',
          data: text,
          bubbles: true,
          cancelable: true,
        })
      );
    editor.surface!.flushPendingInput();
  },
};
/** Save, open the bytes in another editor, and read its body. */
async function reopened(editor: DocxEditorInstance): Promise<string[]> {
  const copy = createDocxEditor({
    container: document.createElement('div'),
    document: new Uint8Array((await editor.save()) as ArrayBuffer),
    fonts: [],
  }) as DocxEditorInstance;
  copies.push(copy);
  while (!copy.surface) await new Promise((resolve) => setTimeout(resolve, 2));
  completeProgressiveOpen(copy.surface);
  expect(idsIn(copy.surface, '/word/document.xml')).toHaveLength(
    lines(copy.surface).length + 1 // The paragraph in the text box.
  );
  return lines(copy.surface);
}

// 2 is on the first screen. 120 is past it, and past the pending part.
for (const [index, missing, by] of [
  [2, 'head', 'command'],
  [2, 'anchor', 'keyboard'],
  [120, 'head', 'keyboard'],
  [120, 'anchor', 'command'],
] as const)
  test(`a missing ${missing} with paragraph ${index} is refused, and ${by} text replaces only the earlier range`, async () => {
    const { editor, surface, scroller } = await openPending();
    const ids = surface.session.paragraphIds();
    const earlier = { anchor: at(ids[3]!, 1), head: at(ids[5]!, 2) };
    surface.setSelection(earlier);
    const before = lines(surface);
    const layout = surface.publishedLayout();
    const { canUndo, revision } = surface.state();
    scroller.scrollTop = 40;

    const valid = at(ids[index]!, 1);
    const bad = at('missing', 1);
    const range = missing === 'head' ? { anchor: valid, head: bad } : { anchor: bad, head: valid };
    expect(editor.exec({ type: 'setSelection', range })).toEqual(GONE);
    expect(surface.state()).toMatchObject({ selection: earlier, canUndo, revision });
    expect(surface.activeScope()).toEqual({ kind: 'body' });
    expect(scroller.scrollTop).toBe(40);
    // The refusal lays out nothing.
    expect(surface.publishedLayout()).toBe(layout);
    expect(progressiveOpenPending(surface)).toBe(true);

    const watch = watchPrefixes(surface);
    try {
      keys[by](editor, 'Q');
      completeProgressiveOpen(surface);
    } finally {
      watch.stop();
    }
    expect(watch.shown).toBeGreaterThan(0);
    const after = [...before.slice(0, 3), 'BQdy 5', ...before.slice(6)];
    expect(lines(surface)).toEqual(after);
    expect(await reopened(editor)).toEqual(after);
    expect(editor.exec({ type: 'undo' }).ok).toBe(true);
    expect(lines(surface)).toEqual(before);
    expect(editor.exec({ type: 'redo' }).ok).toBe(true);
    expect(lines(surface)).toEqual(after);
  });

// `surface.setSelection` takes any ids. The edit is refused, as on a document with all its pages.
describe('a missing end set directly on the surface', () => {
  const edits: Record<string, (editor: DocxEditorInstance, surface: PaginatedSurface) => void> = {
    'the insertText command': (editor) => keys.command(editor, 'Q'),
    'keyboard text': (editor) => keys.keyboard(editor, 'Q'),
    Backspace: (_, surface) => surface.deleteBackward(),
    'keyboard text after the opening finished': (editor, surface) => {
      completeProgressiveOpen(surface);
      keys.keyboard(editor, 'Q');
    },
  };
  for (const [name, edit] of Object.entries(edits))
    for (const index of [2, 120])
      test(`${name} keeps the text from the start to paragraph ${index}`, async () => {
        const { editor, surface } = await openPending();
        const before = lines(surface);
        const range = {
          anchor: at(surface.session.paragraphIds()[index]!, 1),
          head: at('missing', 1),
        };
        surface.setSelection(range);
        const watch = watchPrefixes(surface);
        try {
          edit(editor, surface);
        } finally {
          watch.stop();
        }
        // A prefix showed before the edit planned its range.
        expect(watch.shown).toBeGreaterThan(0);
        expect(surface.state().selection).toEqual(range);
        expect(surface.state().lastRejection).not.toBeNull();
        expect(lines(surface)).toEqual(before);
        expect(await reopened(editor)).toEqual(before);
      });

  // The anchor names nothing, so no range is replaced. The two deletions still edit at the head.
  for (const [name, after] of [
    ['deleteBackward', 'ody 120'],
    ['deleteForward', 'Bdy 120'],
    ['type', 'Body 120'],
  ] as const)
    test(`${name} with a missing anchor changes nothing outside the text at the head`, async () => {
      const { editor, surface } = await openPending();
      const before = lines(surface);
      const head = at(surface.session.paragraphIds()[120]!, 1);
      surface.setSelection({ anchor: at('missing', 1), head });
      const watch = watchPrefixes(surface);
      try {
        surface[name]('Q');
        completeProgressiveOpen(surface);
      } finally {
        watch.stop();
      }
      expect(watch.shown).toBeGreaterThan(0);
      const expected = before.map((line, index) => (index === 120 ? after : line));
      expect(lines(surface)).toEqual(expected);
      expect(await reopened(editor)).toEqual(expected);
    });

  test('Backspace with a missing anchor joins only the paragraph of the head to the one before', async () => {
    const { editor, surface } = await openPending();
    const before = lines(surface);
    const head = at(surface.session.paragraphIds()[120]!, 0);
    surface.setSelection({ anchor: at('missing', 1), head });
    const watch = watchPrefixes(surface);
    try {
      surface.deleteBackward();
      completeProgressiveOpen(surface);
    } finally {
      watch.stop();
    }
    expect(watch.shown).toBeGreaterThan(0);
    const expected = [...before.slice(0, 119), 'Body 119Body 120', ...before.slice(121)];
    expect(lines(surface)).toEqual(expected);
    expect(await reopened(editor)).toEqual(expected);
  });

  test('a missing caret refuses text, and the document start stays as it was', async () => {
    const { editor, surface } = await openPending();
    const before = lines(surface);
    surface.setSelection({ anchor: at('missing', 1), head: at('missing', 1) });
    const watch = watchPrefixes(surface);
    try {
      expect(editor.exec({ type: 'insertText', text: 'Q' })).toEqual({
        ok: false,
        code: 'notFound',
        reason: STALE_CARET_REFUSAL,
      });
    } finally {
      watch.stop();
    }
    expect(watch.shown).toBeGreaterThan(0);
    expect(lines(surface)).toEqual(before);
  });
});

test('a range past the first screen is valid, and text replaces exactly that range', async () => {
  for (const by of ['command', 'keyboard'] as const) {
    const { editor, surface } = await openPending();
    const ids = surface.session.paragraphIds();
    const before = lines(surface);
    const range = { anchor: at(ids[122]!, 2), head: at(ids[120]!, 1) };
    expect(editor.exec({ type: 'setSelection', range })).toEqual({ ok: true, changed: false });
    expect(surface.state().selection).toEqual(range);
    keys[by](editor, 'Q');
    const after = [...before.slice(0, 120), 'BQdy 122', ...before.slice(123)];
    expect(lines(surface)).toEqual(after);
    expect(await reopened(editor)).toEqual(after);
  }
}, 20_000);

test('a kept range is refused after an edit removes one of its paragraphs', async () => {
  const { editor, surface } = await openPending();
  const ids = surface.session.paragraphIds();
  const range = { anchor: at(ids[118]!, 1), head: at(ids[120]!, 2) };
  expect(editor.exec({ type: 'setSelection', range }).ok).toBe(true);
  const kept = editor.getSelectionRange()!;
  const caret = { anchor: at(ids[2]!, 0), head: at(ids[2]!, 0) };
  surface.setSelection(caret);
  surface.session.applyTreeOps([{ op: 'deleteBlock', blockId: ids[120]! }]);
  const before = lines(surface);
  expect(editor.exec({ type: 'setSelection', range: kept })).toEqual(GONE);
  expect(surface.state().selection).toEqual(caret);
  keys.command(editor, 'Q');
  expect(lines(surface)).toEqual(before.map((line, at) => (at === 2 ? 'QBody 2' : line)));
});

test('buffered text that removes the target lands first, and the move is refused', async () => {
  const { editor, surface } = await openPending();
  const ids = surface.session.paragraphIds();
  const before = lines(surface);
  surface.setSelection({ anchor: at(ids[3]!, 1), head: at(ids[5]!, 2) });
  surface.enqueueType('Q');
  const target = at(ids[4]!, 1);
  expect(editor.exec({ type: 'setSelection', range: { anchor: target, head: target } })).toEqual(
    GONE
  );
  expect(lines(surface)).toEqual([...before.slice(0, 3), 'BQdy 5', ...before.slice(6)]);
  expect(surface.state().selection.head).toEqual(at(ids[3]!, 2));
});

test('a listener that throws on buffered text does not stop the move', async () => {
  const { editor, surface } = await openPending();
  const ids = surface.session.paragraphIds();
  const before = lines(surface);
  surface.setSelection({ anchor: at(ids[3]!, 0), head: at(ids[3]!, 0) });
  surface.enqueueType('Q');
  const failure = new Error('host listener failed');
  let armed = true;
  editor.on('change', () => {
    if (!armed) return;
    armed = false;
    throw failure;
  });
  // The error reports after the command, as it does for a move that lands the text itself.
  const reported: (() => void)[] = [];
  const later = spyOn(globalThis, 'queueMicrotask').mockImplementation((run) => {
    reported.push(run);
  });
  const range = { anchor: at(ids[5]!, 1), head: at(ids[5]!, 2) };
  try {
    expect(editor.exec({ type: 'setSelection', range })).toEqual({ ok: true, changed: false });
  } finally {
    later.mockRestore();
  }
  expect(surface.state().selection).toEqual(range);
  expect(lines(surface)).toEqual(before.map((line, index) => (index === 3 ? 'QBody 3' : line)));
  const errors = reported.map((run) => {
    try {
      return run();
    } catch (error) {
      return error;
    }
  });
  expect(errors.filter((error) => error === failure)).toHaveLength(1);
});

test('the current position keeps buffered text in the buffer', async () => {
  const { editor, surface } = await openPending();
  const caret = at(surface.session.paragraphIds()[2]!, 4);
  surface.setSelection({ anchor: caret, head: caret });
  const { revision } = surface.state();
  surface.enqueueType('Q');
  const range = { anchor: caret, head: caret };
  expect(editor.exec({ type: 'setSelection', range })).toEqual({ ok: true, changed: false });
  expect(surface.state().revision).toBe(revision);
  surface.enqueueType('R');
  surface.flushPendingInput();
  expect(lines(surface)[2]).toBe('BodyQR 2');
});

describe('the paragraph an end names', () => {
  const collapsed = (paragraphId: string) => ({
    anchor: at(paragraphId, 0),
    head: at(paragraphId, 0),
  });
  test('must be in a story that a page can show', async () => {
    const { editor, surface } = await openPending();
    const kept = surface.state().selection;
    for (const paragraphId of [
      idsIn(surface, '/word/comments.xml')[0]!,
      idsIn(surface, '/word/header2.xml')[0]!,
      idsIn(surface, '/word/document.xml', 'run')[0]!,
      '/word/none.xml#0.0',
    ]) {
      expect(editor.exec({ type: 'setSelection', range: collapsed(paragraphId) })).toEqual(GONE);
      expect(surface.state().selection).toEqual(kept);
    }
  });
  test('can be in the body, a header, a note, or a text box', async () => {
    const { editor, surface } = await openPending();
    const boxed = idsIn(surface, '/word/document.xml')[1]!;
    for (const [paragraphId, kind] of [
      [idsIn(surface, '/word/header1.xml')[0]!, 'headerFooter'],
      [idsIn(surface, '/word/footnotes.xml')[1]!, 'note'],
      [surface.session.paragraphIds()[120]!, 'body'],
      [boxed, 'frame'],
    ] as const) {
      expect(editor.exec({ type: 'setSelection', range: collapsed(paragraphId) }).ok).toBe(true);
      expect(surface.activeScope().kind).toBe(kind);
      expect(surface.state().selection.head.paragraphId).toBe(paragraphId);
    }
  });
  test('a refusal keeps the open header, and other refusals keep their codes', async () => {
    const { editor, surface } = await openPending();
    const body = surface.session.paragraphIds()[2]!;
    const header = idsIn(surface, '/word/header1.xml')[0]!;
    expect(editor.exec({ type: 'setSelection', range: collapsed(header) }).ok).toBe(true);
    const scope = surface.activeScope();
    const select = (anchor: unknown, head: unknown) =>
      editor.exec({ type: 'setSelection', range: { anchor, head } } as never);
    expect(select(at(body, 0), at('/word/document.xml#gone', 0))).toEqual(GONE);
    expect(select(at(header, 0), at('/word/header1.xml#gone', 0))).toEqual(GONE);
    expect(select(at(body, 0), at(header, 0))).toMatchObject({ code: 'unsupported' });
    expect(select({ offset: 0 }, at(body, 0))).toMatchObject({ code: 'invalidArgs' });
    const far = idsIn(surface, '/word/footnotes.xml')[2]!;
    expect(select(at(far, 0), at(far, 0))).toMatchObject({ reason: 'that note is not laid out' });
    expect(editor.exec({ type: 'setSelection', anchor: { paraId: '0BADF00D' } })).toMatchObject({
      code: 'notFound',
      reason: "no paragraph with paraId '0BADF00D'",
    });
    expect(surface.activeScope()).toEqual(scope);
    expect(surface.state().selection).toEqual(collapsed(header));
  });
  test('is missing in a box, a header, or a note once an edit removed it', async () => {
    const { editor, surface } = await openPending();
    const body = surface.session.paragraphIds()[2]!;
    const box = idsIn(surface, '/word/document.xml')[1]!;
    const header = idsIn(surface, '/word/header1.xml')[0]!;
    const note = idsIn(surface, '/word/footnotes.xml')[1]!;
    const select = (anchor: string, head: string) =>
      editor.exec({ type: 'setSelection', range: { anchor: at(anchor, 0), head: at(head, 0) } });
    for (const home of [box, header, note]) {
      expect(select(home, home).ok).toBe(true);
      surface.splitParagraph();
      const removed = surface.state().selection.head.paragraphId;
      expect(removed).not.toBe(home);
      expect(select(home, removed)).toEqual({ ok: true, changed: false });
      expect(select(removed, removed)).toEqual({ ok: true, changed: false });
      surface.deleteBackward();
      const { selection } = surface.state();
      const scope = surface.activeScope();
      // An id from a shared edit names no part.
      for (const gone of [removed, 'shared-id-of-a-removed-paragraph']) {
        expect(select(home, gone)).toEqual(GONE);
        expect(select(gone, home)).toEqual(GONE);
      }
      expect(select(home, body)).toMatchObject({ code: 'unsupported' });
      expect(select(body, home)).toMatchObject({ code: 'unsupported' });
      expect(surface.activeScope()).toEqual(scope);
      expect(surface.state().selection).toEqual(selection);
    }
  });
});
