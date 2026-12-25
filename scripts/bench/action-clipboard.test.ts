import { afterAll, afterEach, beforeAll, describe, expect, test } from 'bun:test';
import { checked } from './action-evidence.ts';
import { VIEWING_WRITE_LOCK } from '../../packages/core/src/editor/write-lock.ts';
import { hasEditorClipboardCopy } from '../../packages/core/src/editor/clipboard-editor-copy.ts';
import {
  CLIPBOARD,
  clipboardEvent,
  clipboardLimits,
  closeUnfinished,
  expectFlavours,
  expectNoteFlavours,
  expectViewingRefusal,
  expectWrites,
  lineText,
  mountClipboard,
  noteFixture,
  paintedPages,
  recordClipboard,
  transferFlavours,
} from './action-clipboard-pages.ts';
import { otherPageAdvisory, TEXT, type PageBudget } from './action-gesture-pages.ts';
import { handlerWitness } from './action-handler-witness.ts';

// The clipboard handler (editor/surface-input.ts:createClipboardHandlers)
// runs from real copy, cut, and paste events on the generated fixture in
// action-clipboard-pages.ts. The commands copy, cut, and paste act on the
// same model. Each step checks its handlers, its page reads, and its result.

// A check that times out still fails. This only stops its editor and its clipboard recorder.
afterEach(closeUnfinished);

async function verifyClipboard(pageCount: number, mode: 'edit' | 'view') {
  const { editor, commands, surface, root, size, at, measure, close } = mountClipboard(
    pageCount,
    mode
  );
  const witness = handlerWitness(mode + ' clipboard');
  const advisory = otherPageAdvisory(mode + ' clipboard', pageCount);
  // The commands write the system clipboard through write and ClipboardItem, as in a browser.
  const clipboard = recordClipboard('rich');
  const limits = clipboardLimits(size);
  const lines = Array<string>(size).fill(TEXT);
  // The expected body after one paragraph on the last page changes.
  const change = (from: readonly string[], index: number, text: string) => {
    const next = [...from];
    next[(pageCount - 1) * 8 + index] = text;
    return next;
  };
  const body = () => surface.session.bodyText();
  const revision = () => surface.session.revisionFor({ kind: 'body' });
  const selection = () => surface.state().selection;
  const select = (anchor: ReturnType<typeof at>, head = anchor) => {
    surface.setSelection({ anchor, head });
    witness.expect('set selection', []);
  };
  // Every handler path calls the event's own methods or its transfer.
  function dispatch(event: ClipboardEvent) {
    witness.capture(event, 'preventDefault');
    witness.capture(event.clipboardData!, 'setData');
    witness.capture(event.clipboardData!, 'getData');
    root.dispatchEvent(event);
    // The visible result: a later edit or read flushes queued input too.
    surface.flushPendingInput();
    return event;
  }
  function act(label: string, budget: PageBudget, run: () => unknown, handlers: string[]) {
    const { otherReads } = measure(mode + ' clipboard ' + label, budget, run);
    advisory.add(label, otherReads, (budget.perOtherPage ?? 0) * (pageCount - 1));
    witness.expect(label, handlers);
  }
  const history = (type: 'undo' | 'redo', expected: string[]) => {
    expect(editor.exec({ type }).ok, mode + ' ' + type).toBe(true);
    expect(body()).toBe(expected.join('\n'));
    witness.expect(type, []);
  };

  // A copy reads the drawing selection, even when nothing is selected.
  witness.capture(surface, 'drawingSelectionIntent');
  try {
    editor.focus();
    witness.expect('focus', []);

    // Copy keeps the selection and the model, and writes the selected text.
    select(at(2, 2), at(2, 6));
    let start = revision();
    let event!: ClipboardEvent;
    act('copy', limits.copy, () => (event = dispatch(clipboardEvent('copy'))), [CLIPBOARD]);
    expect(event.defaultPrevented).toBe(true);
    expectFlavours('copy event', transferFlavours(event), 'cdef');
    expect(selection()).toEqual({ anchor: at(2, 2), head: at(2, 6) });
    expect(revision()).toBe(start);
    expect(body()).toBe(lines.join('\n'));

    // Empty: a collapsed caret writes nothing and changes nothing.
    select(at(2, 3));
    act('collapsed copy', limits.collapsedCopy, () => (event = dispatch(clipboardEvent('copy'))), [
      CLIPBOARD,
    ]);
    expect(event.clipboardData!.types).toEqual([]);
    expect(selection()).toEqual({ anchor: at(2, 3), head: at(2, 3) });
    expect(revision()).toBe(start);

    // Empty: a paste with no text and no HTML changes nothing.
    act('empty paste', limits.emptyPaste, () => (event = dispatch(clipboardEvent('paste'))), [
      CLIPBOARD,
    ]);
    expect(event.defaultPrevented).toBe(true);
    expect(selection()).toEqual({ anchor: at(2, 3), head: at(2, 3) });
    expect(revision()).toBe(start);
    expect(body()).toBe(lines.join('\n'));

    if (mode === 'view') {
      select(at(3, 0), at(3, 4));
      // Rejected: viewing refuses the pasted text, and the user sees why.
      expect(surface.state().lastRejection).not.toBe(VIEWING_WRITE_LOCK);
      act(
        'refused paste',
        limits.refusedPaste,
        () => (event = dispatch(clipboardEvent('paste', 'XY'))),
        [CLIPBOARD]
      );
      expect(event.defaultPrevented).toBe(true);
      expectViewingRefusal('refused paste event', surface.state().lastRejection);
      expect(revision()).toBe(start);
      expect(body()).toBe(lines.join('\n'));
      // Rejected: viewing refuses the cut, so it copies nothing either.
      act('refused cut', limits.refusedCut, () => (event = dispatch(clipboardEvent('cut'))), [
        CLIPBOARD,
      ]);
      expect(event.defaultPrevented).toBe(true);
      expect(event.clipboardData!.types).toEqual([]);
      expect(selection()).toEqual({ anchor: at(3, 0), head: at(3, 4) });
      // Rejected: no history step to undo, and no edit after it.
      expect(editor.exec({ type: 'undo' }).ok).toBe(false);
      expect(editor.exec({ type: 'insertText', text: 'Z' }).ok).toBe(false);
      expect(body()).toBe(lines.join('\n'));
      witness.expect('refused edit', []);

      // The copy command works in viewing mode. Cut and paste refuse with the reason.
      act(
        'copy command',
        limits.copyCommand,
        () => expect(commands.exec({ type: 'copy' })).toEqual({ ok: true, changed: false }),
        []
      );
      const refused = { ok: false, code: 'locked', reason: VIEWING_WRITE_LOCK };
      expect(editor.can({ type: 'cut' })).toMatchObject(refused);
      expect(editor.exec({ type: 'cut' })).toMatchObject(refused);
      expect(editor.can({ type: 'paste', text: 'Q' })).toMatchObject(refused);
      expect(editor.exec({ type: 'paste', text: 'Q' })).toMatchObject(refused);
      expect(revision()).toBe(start);
      expect(body()).toBe(lines.join('\n'));
      witness.expect('refused commands', []);
      const written = await clipboard.written();
      expect(written.length, 'one clipboard write, from the copy command').toBe(1);
      expectFlavours('copy command', written[0]!, 'abcd');
      // A menu Paste can use the copy that landed.
      expect(hasEditorClipboardCopy(root)).toBe(true);
      witness.expect('clipboard write', []);
      witness.done();
      advisory.report();
      checked('clipboard-view', [CLIPBOARD, ...commands.routes()], witness.proof(CLIPBOARD));
      return;
    }

    // Paste at a caret that the user placed inserts the text and moves the caret after it.
    select(at(7, 8));
    act(
      'paste at placed caret',
      limits.pasteAtPlacedCaret,
      () => (event = dispatch(clipboardEvent('paste', 'P'))),
      [CLIPBOARD]
    );
    expect(event.defaultPrevented).toBe(true);
    const base = change(lines, 7, TEXT + 'P');
    expect(body()).toBe(base.join('\n'));
    expect(selection()).toEqual({ anchor: at(7, 9), head: at(7, 9) });

    // The witness keeps the first proof, from the copy event. Take it here, so that the cut
    // event supplies its own proof.
    const copyFrames = witness.proof(CLIPBOARD);
    // Cut writes both flavours, deletes the text, and leaves the caret at the cut.
    select(at(3, 0), at(3, 4));
    act('cut', limits.cut, () => (event = dispatch(clipboardEvent('cut'))), [CLIPBOARD]);
    expect(event.defaultPrevented).toBe(true);
    const cut = transferFlavours(event);
    expectFlavours('cut event', cut, 'abcd');
    const afterCut = change(base, 3, 'efgh');
    expect(body()).toBe(afterCut.join('\n'));
    expect(selection()).toEqual({ anchor: at(3, 0), head: at(3, 0) });
    const cutFrames = witness.proof(CLIPBOARD);

    // Paste at the caret that the cut left inserts the text and moves the caret after it.
    act(
      'paste after edit',
      limits.pasteAfterEdit,
      () => (event = dispatch(clipboardEvent('paste', 'XY'))),
      [CLIPBOARD]
    );
    expect(event.defaultPrevented).toBe(true);
    const afterPaste = change(base, 3, 'XYefgh');
    expect(body()).toBe(afterPaste.join('\n'));
    expect(selection()).toEqual({ anchor: at(3, 2), head: at(3, 2) });

    // The cut and each paste are one history step each.
    history('undo', afterCut);
    history('undo', base);
    history('redo', afterCut);
    history('redo', afterPaste);
    // The next edit lands at the restored caret, after the pasted text.
    expect(selection()).toEqual({ anchor: at(3, 2), head: at(3, 2) });
    expect(editor.exec({ type: 'insertText', text: 'Z' })).toMatchObject({
      ok: true,
      changed: true,
    });
    const edited = change(base, 3, 'XYZefgh');
    expect(body()).toBe(edited.join('\n'));
    witness.expect('next edit', []);

    // Use the real HTML from Cut. Different plain text makes a lost fragment visible.
    select(at(6, 2));
    act(
      'paste cut HTML',
      limits.fragmentEvent,
      () => (event = dispatch(clipboardEvent('paste', 'fallback', cut.html!))),
      [CLIPBOARD]
    );
    expect(event.defaultPrevented).toBe(true);
    const withFragment = change(edited, 6, 'ababcdcdefgh');
    expect(body(), 'paste event uses the fragment').toBe(withFragment.join('\n'));
    expect(selection()).toEqual({ anchor: at(6, 6), head: at(6, 6) });
    history('undo', edited);
    history('redo', withFragment);
    history('undo', edited);
    start = revision();

    // The commands copy, cut, and paste act on the same model.
    select(at(4, 0), at(4, 3));
    act(
      'copy command',
      limits.copyCommand,
      () => expect(commands.exec({ type: 'copy' })).toEqual({ ok: true, changed: false }),
      []
    );
    expect(revision()).toBe(start);
    select(at(5, 5), at(5, 8));
    act(
      'cut command',
      limits.cutCommand,
      () => expect(commands.exec({ type: 'cut' })).toMatchObject({ ok: true, changed: true }),
      []
    );
    const cutByCommand = change(edited, 5, 'abcde');
    expect(body()).toBe(cutByCommand.join('\n'));
    expect(selection()).toEqual({ anchor: at(5, 5), head: at(5, 5) });
    act(
      'paste command',
      limits.pasteCommand,
      () =>
        expect(commands.exec({ type: 'paste', text: 'Q' })).toMatchObject({
          ok: true,
          changed: true,
        }),
      []
    );
    const pastedByCommand = change(edited, 5, 'abcdeQ');
    expect(body()).toBe(pastedByCommand.join('\n'));
    expect(selection()).toEqual({ anchor: at(5, 6), head: at(5, 6) });
    // Rejected: a collapsed caret has nothing to copy.
    expect(editor.exec({ type: 'copy' })).toMatchObject({ ok: false, code: 'unsupported' });
    witness.expect('collapsed copy command', []);
    history('undo', cutByCommand);
    history('undo', edited);
    history('redo', cutByCommand);
    // The copy and cut commands wrote both flavours once each. The refused copy wrote nothing.
    const written = await clipboard.written();
    expect(written.length, 'clipboard writes from the copy and cut commands').toBe(2);
    expectFlavours('copy command', written[0]!, 'abc');
    expectFlavours('cut command', written[1]!, 'fgh');
    expect(hasEditorClipboardCopy(root)).toBe(true);
    witness.expect('clipboard write', []);

    act(
      'paste cut HTML command',
      limits.fragmentCommand,
      () =>
        expect(
          commands.exec({ type: 'paste', text: 'fallback', html: written[1]!.html! })
        ).toMatchObject({ ok: true, changed: true }),
      []
    );
    // This cut reaches the end of the paragraph, so its fragment includes the
    // paragraph mark. The paste inserts a new paragraph after the restored text.
    const withMark = [...edited];
    withMark.splice(size - 2, 0, '');
    expect(body(), 'paste command uses the fragment').toBe(withMark.join('\n'));
    const afterMark = { paragraphId: surface.session.paragraphIds()[size - 2]!, offset: 0 };
    expect(selection()).toEqual({ anchor: afterMark, head: afterMark });
    history('undo', cutByCommand);
    history('redo', withMark);

    witness.done();
    advisory.report();
    // Each event proves its own callback and their factory. This check makes no claim for
    // onPaste. The caret checks do.
    checked(
      'clipboard-' + pageCount,
      [CLIPBOARD, CLIPBOARD + '.onCopy', ...commands.routes()],
      copyFrames
    );
    checked('clipboard-cut-' + pageCount, [CLIPBOARD, CLIPBOARD + '.onCut'], cutFrames);
    // Two steps run the paste command. Each one needs its own evidence.
    for (const check of commands.checks('command:paste', pageCount))
      checked(check, ['command:paste']);
  } finally {
    clipboard.restore();
    witness.restore();
    close();
  }
}

test('clipboard read limits on 2 pages', () => verifyClipboard(2, 'edit'));
test('clipboard read limits on 8 pages', () => verifyClipboard(8, 'edit'));
test('clipboard read limits in viewing mode', () => verifyClipboard(2, 'view'));

// The commands write the system clipboard after the command returns. A refused
// write never undoes the edit, and a menu Paste no longer offers the old copy.
test('clipboard commands keep the edit when the browser refuses the write', async () => {
  const { editor, surface, root, at, close } = mountClipboard(2, 'edit');
  const select = (anchor: ReturnType<typeof at>, head: ReturnType<typeof at>) =>
    surface.setSelection({ anchor, head });
  let clipboard = recordClipboard('plain');
  try {
    // Without ClipboardItem, the plain text lands through writeText.
    select(at(4, 0), at(4, 3));
    expect(editor.exec({ type: 'copy' })).toEqual({ ok: true, changed: false });
    expect(await clipboard.written()).toEqual([{ text: 'abc', html: null }]);
    expect(hasEditorClipboardCopy(root)).toBe(true);
    clipboard.restore();

    // Refused: the rich write falls back to plain text, which the browser refuses too.
    clipboard = recordClipboard('rich', true);
    expect(editor.exec({ type: 'copy' })).toEqual({ ok: true, changed: false });
    let written = await clipboard.written();
    expect(written.map((write) => write.html === null)).toEqual([false, true]);
    expectFlavours('refused copy command', written[0]!, 'abc');
    expect(written[1]!.text).toBe('abc');
    expect(hasEditorClipboardCopy(root)).toBe(false);

    // Refused: the cut still deletes the text and stays one history step.
    select(at(5, 5), at(5, 8));
    expect(editor.exec({ type: 'cut' })).toMatchObject({ ok: true, changed: true });
    const lines = Array<string>(16).fill(TEXT);
    lines[13] = 'abcde';
    expect(surface.session.bodyText()).toBe(lines.join('\n'));
    expect(surface.state().selection).toEqual({ anchor: at(5, 5), head: at(5, 5) });
    written = await clipboard.written();
    expect(written.slice(2).map((write) => write.text)).toEqual(['fgh', 'fgh']);
    expect(hasEditorClipboardCopy(root)).toBe(false);
    expect(editor.exec({ type: 'undo' }).ok).toBe(true);
    expect(surface.session.bodyText()).toBe(Array<string>(16).fill(TEXT).join('\n'));
  } finally {
    clipboard.restore();
    close();
  }
});

// 400 paragraphs reach the editor's deferred HTML threshold. The event must
// carry the text immediately. The later ClipboardItem must carry both formats.
test('large copy read limits and deferred HTML', async () => {
  const { editor, root, surface, size, at, close, measure } = mountClipboard(50, 'edit');
  const witness = handlerWitness('large copy');
  const recorder = recordClipboard('rich');
  try {
    editor.focus();
    const start = { paragraphId: surface.session.paragraphIds()[0]!, offset: 0 };
    const selection = { anchor: start, head: at(7, TEXT.length) };
    surface.setSelection(selection);
    const text = Array<string>(size).fill(TEXT).join('\n');
    const event = clipboardEvent('copy');
    witness.capture(event, 'preventDefault');
    witness.capture(event.clipboardData!, 'setData');
    measure('large copy event', clipboardLimits(size).largeCopy, () => root.dispatchEvent(event));
    expect(event.defaultPrevented).toBe(true);
    expect(transferFlavours(event)).toEqual({ text, html: null });
    witness.expect('copy event', [CLIPBOARD]);
    const writes = await recorder.written();
    expect(writes, 'one deferred rich write').toHaveLength(1);
    expectFlavours('deferred copy', writes[0]!, text);
    expect(surface.session.bodyText()).toBe(text);
    expect(surface.state().selection).toEqual(selection);
    witness.done();
    checked('clipboard-large', [CLIPBOARD], witness.proof(CLIPBOARD));
  } finally {
    witness.restore();
    recorder.restore();
    close();
  }
});

// A paragraph with a note number does not take the fast text path. A search of the page list
// for each such paragraph then grows with the notes times the pages. The last 40 paragraphs of
// each fixture have a note, which is more than the 30 line lookups that the engine makes before
// it builds a page index. The other paragraphs are plain. The fast path starts at 400 selected
// paragraphs, so only the large copy uses it. In the small copy, a page search adds one read of
// the first page for each of the 64 paragraphs. In the large copy, it adds one for each of the 40.
const NOTE_COUNT = 40;
// As in an application, the editor paints only the pages in its viewport of 800 px and the next
// page: 0 and 1 of the layout. The selection adds the page of its end. Without a viewport, the
// editor paints every page, and the test DOM walks them to move the selection.
const mountNotes = (pageCount: number) =>
  mountClipboard(pageCount, 'edit', noteFixture(NOTE_COUNT), 800);

/** Copy the whole document two times. A `deferred` copy writes its HTML after the event. */
async function verifyNoteCopies(
  { editor, root, surface, size, at, measure }: ReturnType<typeof mountClipboard>,
  name: string,
  budgets: readonly [first: PageBudget, repeated: PageBudget],
  deferred: boolean
) {
  const witness = handlerWitness(name);
  const recorder = recordClipboard('rich');
  const lastPage = size / 8 - 1;
  try {
    const start = { paragraphId: surface.session.paragraphIds()[0]!, offset: 0 };
    const selection = { anchor: start, head: at(7, lineText(size).length + 1) };
    expect(surface.publishedLayout().pages, 'pages in the layout').toHaveLength(lastPage + 1);
    expect(surface.session.paragraphIds(), 'paragraphs in the model').toHaveLength(size);
    expect(paintedPages(root), 'painted pages').toEqual([0, 1]);
    editor.focus();
    surface.setSelection(selection);
    const painted = [0, 1, lastPage];
    expect(paintedPages(root), 'painted pages with the selection').toEqual(painted);
    const text = Array.from({ length: size }, (_, i) => {
      const note = i + 1 - (size - NOTE_COUNT);
      return lineText(i + 1) + (note > 0 ? note : '');
    }).join('\n');
    for (const [index, budget] of budgets.entries()) {
      const label = ['first ', 'repeated '][index] + name;
      const event = clipboardEvent('copy');
      witness.capture(event, 'preventDefault');
      witness.capture(event.clipboardData!, 'setData');
      expect(document.activeElement, label + ': focus').toBe(root);
      const writes = deferred ? index : 0;
      expect(recorder.started(), label + ': clipboard writes before it').toBe(writes);
      measure(label, budget, () => root.dispatchEvent(event));
      expect(event.defaultPrevented).toBe(true);
      witness.expect(label, [CLIPBOARD]);
      let copied = transferFlavours(event);
      if (deferred) {
        expect(copied, label + ': event').toEqual({ text, html: null });
        // Both copies write the same text. Only the count shows that each has its own write.
        copied = await expectWrites(label, recorder, index + 1);
      }
      expectNoteFlavours(label, copied, size, NOTE_COUNT);
      expect(await recorder.written(), label + ': clipboard writes').toHaveLength(
        deferred ? index + 1 : 0
      );
      expect(surface.state().selection).toEqual(selection);
      expect(paintedPages(root), label + ': painted pages').toEqual(painted);
    }
    witness.done();
    return witness.proof(CLIPBOARD);
  } finally {
    witness.restore();
    recorder.restore();
  }
}

// The document of eight pages is small enough to name a page search even when the large copy
// cannot start, so it runs first. In the large copy, 360 plain paragraphs bring the selection
// to the 400 paragraphs that defer the HTML.
for (const [pageCount, name, check, deferred] of [
  [8, 'copy', 'clipboard-notes', false],
  [50, 'large copy', 'clipboard-large-notes', true],
] as const) {
  describe(`notes on ${pageCount} pages`, () => {
    // The layout is setup, and a hook has its own time limit.
    let mounted: ReturnType<typeof mountNotes> | undefined;
    beforeAll(() => {
      mounted = mountNotes(pageCount);
    });
    afterAll(() => mounted?.close());

    test(`${name} read limits with notes on ${pageCount} pages`, async () => {
      const limits = clipboardLimits(mounted!.size);
      const first = deferred ? limits.largeNoteCopy : limits.noteCopy;
      const budgets = [first, limits.repeatedNoteCopy] as const;
      const proof = await verifyNoteCopies(mounted!, name + ' with notes', budgets, deferred);
      checked(check, [CLIPBOARD], proof);
    });
  });
}
