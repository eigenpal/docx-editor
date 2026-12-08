/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// A drag that moves selected text, in a real collaboration room (issue #2615).
//
// The move is a removal and a paste in one history group. A peer that edits the source or the
// drop point meanwhile keeps its edit, both participants converge, one undo takes the move
// back on both, and redo and a save and reopen keep it.
// A drag of whole paragraphs is linked as a cut and the paste of it, so text a peer types in
// the dragged paragraphs follows them, in both client orders.
import { afterEach, expect, test } from 'bun:test';
import { GlobalRegistrator } from '@happy-dom/global-registrator';
import { createDocxEditor } from '@docx-editor.dev/core/editor';
import { DocxEditor as ServerDocxEditor } from '@docx-editor.dev/editor-api';
import { collaborationModule, reviewModule } from '../../index';
import { createPeerHarness } from './document-peer-support';
import { docx } from '../../../../core/src/editor/__tests__/paginated-surface-fixtures.ts';
import { moveSelectedText } from '../../../../core/src/editor/surface-text-move.ts';
import { linkCut } from '../../../../core/src/editor/clipboard-cut-link.ts';

if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();
type Editor = ReturnType<typeof createDocxEditor>;
const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const cleanup of cleanups.splice(0).reverse()) cleanup();
});

const BODY =
  '<w:p><w:r><w:rPr><w:b/></w:rPr><w:t xml:space="preserve">bold </w:t></w:r>' +
  '<w:r><w:t>first</w:t></w:r></w:p><w:p><w:r><w:t>second</w:t></w:r></w:p><w:sectPr/>';

function mount(document: Uint8Array, collaboration: Parameters<typeof collaborationModule>[0]) {
  const container = globalThis.document.createElement('div');
  globalThis.document.body.append(container);
  const editor = createDocxEditor({
    container,
    document,
    author: 'Writer',
    modules: [reviewModule(), collaborationModule(collaboration)],
  });
  cleanups.push(() => {
    editor.destroy();
    container.remove();
  });
  return editor;
}

async function room(name: string, body = BODY, order?: { alice: number; bob: number }) {
  const harness = createPeerHarness(name, { offlineEditing: true }, order);
  cleanups.push(() => harness.cleanup());
  const pair = await harness.pair(docx(body));
  pair.alice.detach();
  pair.bob.detach();
  const alice = mount(pair.alice.room.document, { session: pair.alice.room.session });
  const bob = mount(pair.bob.room.document, { session: pair.bob.room.session });
  const sync = () => {
    pair.alice.room.session.flushPendingJournals();
    pair.bob.room.session.flushPendingJournals();
  };
  return { pair, alice, bob, sync };
}

const surfaceOf = (editor: Editor) => editor.surface!;
const text = (editor: Editor) => surfaceOf(editor).session.bodyText();
const id = (editor: Editor, index: number) => surfaceOf(editor).session.paragraphIds()[index]!;

function select(editor: Editor, index: number, from: number, to: number): void {
  const paragraphId = id(editor, index);
  surfaceOf(editor).setSelection({
    anchor: { paragraphId, offset: from },
    head: { paragraphId, offset: to },
  });
}

function caret(editor: Editor, index: number, offset: number): void {
  select(editor, index, offset, offset);
}

/** Alice drags "bold " from the first paragraph to the end of the second. */
function dragBold(editor: Editor) {
  const surface = surfaceOf(editor);
  select(editor, 0, 0, 5);
  return moveSelectedText(
    {
      surface,
      paragraphOrder: () => surface.session.paragraphIds(),
      copy: () => surface.copyFlavours(),
    },
    { paragraphId: id(editor, 1), offset: 6 },
    false
  );
}

async function reopenedText(bytes: ArrayBuffer): Promise<string> {
  const reopened = await ServerDocxEditor.createServer(new Uint8Array(bytes));
  try {
    return await reopened.run(async (context) => {
      const body = context.document.body;
      body.load('text');
      await context.sync();
      return body.text.replace(/\r/g, '\n').trim();
    });
  } finally {
    reopened.dispose();
  }
}

test('a move converges while the peer types at the source', async () => {
  const r = await room('text-drag-source');
  r.pair.pause();
  expect(dragBold(r.alice).ok).toBe(true);
  caret(r.bob, 0, 7);
  surfaceOf(r.bob).type('X');
  r.sync();
  r.pair.resume();
  r.sync();
  expect(text(r.alice)).toBe('fiXrst\nsecondbold ');
  expect(text(r.bob)).toBe(text(r.alice));
  // The moved run keeps its bold run property on both participants.
  for (const editor of [r.alice, r.bob]) {
    const bold = surfaceOf(editor).session.part();
    expect(JSON.stringify(bold.root)).toContain('"localName":"b"');
  }
  expect(await reopenedText(await r.bob.save())).toBe('fiXrst\nsecondbold');
});

test('a move converges while the peer types at the drop point', async () => {
  const r = await room('text-drag-target');
  r.pair.pause();
  expect(dragBold(r.alice).ok).toBe(true);
  caret(r.bob, 1, 3);
  surfaceOf(r.bob).type('Y');
  r.sync();
  r.pair.resume();
  r.sync();
  expect(text(r.alice)).toBe('first\nsecYondbold ');
  expect(text(r.bob)).toBe(text(r.alice));
});

test('one undo takes the move back on both participants, and redo repeats it', async () => {
  const r = await room('text-drag-undo');
  expect(dragBold(r.alice).ok).toBe(true);
  r.sync();
  expect(text(r.bob)).toBe('first\nsecondbold ');
  expect(r.alice.exec({ type: 'undo' }).ok).toBe(true);
  r.sync();
  expect(text(r.alice)).toBe('bold first\nsecond');
  expect(text(r.bob)).toBe(text(r.alice));
  expect(r.alice.exec({ type: 'redo' }).ok).toBe(true);
  r.sync();
  expect(text(r.alice)).toBe('first\nsecondbold ');
  expect(text(r.bob)).toBe(text(r.alice));
});

test('a move converges while the peer deletes the moved text', async () => {
  const r = await room('text-drag-delete');
  r.pair.pause();
  expect(dragBold(r.alice).ok).toBe(true);
  select(r.bob, 0, 0, 5);
  surfaceOf(r.bob).deleteSelection();
  r.sync();
  r.pair.resume();
  r.sync();
  // Both removals of the source agree; the moved copy at the drop point stays.
  expect(text(r.alice)).toBe('first\nsecondbold ');
  expect(text(r.bob)).toBe(text(r.alice));
  expect(r.alice.exec({ type: 'undo' }).ok).toBe(true);
  r.sync();
  expect(text(r.bob)).toBe(text(r.alice));
  expect(text(r.alice)).not.toContain('secondbold');
});

test('undo of the move keeps the peer edit made after it', async () => {
  const r = await room('text-drag-undo-peer');
  expect(dragBold(r.alice).ok).toBe(true);
  r.sync();
  caret(r.bob, 1, 0);
  surfaceOf(r.bob).type('Z');
  r.sync();
  expect(r.alice.exec({ type: 'undo' }).ok).toBe(true);
  r.sync();
  expect(text(r.alice)).toBe('bold first\nZsecond');
  expect(text(r.bob)).toBe(text(r.alice));
});

test('a whole paragraph moves below the next one while the peer types in it', async () => {
  const r = await room('text-drag-paragraph');
  r.pair.pause();
  const surface = surfaceOf(r.alice);
  select(r.alice, 0, 0, 10);
  const moved = moveSelectedText(
    {
      surface,
      paragraphOrder: () => surface.session.paragraphIds(),
      copy: () => surface.copyFlavours(),
    },
    { paragraphId: id(r.alice, 1), offset: 6 },
    false
  );
  expect(moved.ok).toBe(true);
  expect(text(r.alice)).toBe('second\nbold first');
  caret(r.bob, 1, 6);
  surfaceOf(r.bob).type('!');
  r.sync();
  r.pair.resume();
  r.sync();
  expect(text(r.bob)).toBe(text(r.alice));
  expect(text(r.alice)).toBe('second!\nbold first');
  expect(r.alice.exec({ type: 'undo' }).ok).toBe(true);
  r.sync();
  expect(text(r.alice)).toBe('bold first\nsecond!');
  expect(text(r.bob)).toBe(text(r.alice));
});

const THREE =
  '<w:p><w:r><w:t>one</w:t></w:r></w:p><w:p><w:r><w:t>two</w:t></w:r></w:p>' +
  '<w:p><w:r><w:t>three</w:t></w:r></w:p><w:sectPr/>';

/** Alice moves the range from (p1, o1) to (p2, o2) to the drop point (p3, o3). */
function moveRange(
  editor: Editor,
  range: [number, number, number, number],
  drop: [number, number]
) {
  const surface = surfaceOf(editor);
  surface.setSelection({
    anchor: { paragraphId: id(editor, range[0]), offset: range[1] },
    head: { paragraphId: id(editor, range[2]), offset: range[3] },
  });
  return moveSelectedText(
    {
      surface,
      paragraphOrder: () => surface.session.paragraphIds(),
      copy: () => surface.copyFlavours(),
    },
    { paragraphId: id(editor, drop[0]), offset: drop[1] },
    false
  );
}

test('a partial move joins the leftover paragraphs while the peer types in one of them', async () => {
  const r = await room('text-drag-join', THREE);
  r.pair.pause();
  // "ne" and "tw" move to the end of "three"; the leftover "o" and "o" join into "oo".
  expect(moveRange(r.alice, [0, 1, 1, 2], [2, 5]).ok).toBe(true);
  expect(text(r.alice)).toBe('oo\nthreene\ntw');
  caret(r.bob, 1, 3);
  surfaceOf(r.bob).type('Q');
  r.sync();
  r.pair.resume();
  r.sync();
  expect(text(r.alice)).toBe('ooQ\nthreene\ntw');
  expect(text(r.bob)).toBe(text(r.alice));
  expect(r.alice.exec({ type: 'undo' }).ok).toBe(true);
  r.sync();
  expect(text(r.alice)).toBe('one\ntwoQ\nthree');
  expect(text(r.bob)).toBe(text(r.alice));
  expect(r.alice.exec({ type: 'redo' }).ok).toBe(true);
  r.sync();
  expect(text(r.alice)).toBe('ooQ\nthreene\ntw');
  expect(text(r.bob)).toBe(text(r.alice));
});

test('the last two paragraphs move up while the peer edits the paragraph before them', async () => {
  const r = await room('text-drag-last', THREE);
  r.pair.pause();
  expect(moveRange(r.alice, [1, 0, 2, 5], [0, 0]).ok).toBe(true);
  expect(text(r.alice)).toBe('two\nthree\none');
  caret(r.bob, 0, 3);
  surfaceOf(r.bob).type('W');
  r.sync();
  r.pair.resume();
  r.sync();
  expect(text(r.alice)).toBe('two\nthree\noneW');
  expect(text(r.bob)).toBe(text(r.alice));
  expect(r.alice.exec({ type: 'undo' }).ok).toBe(true);
  r.sync();
  expect(text(r.alice)).toBe('oneW\ntwo\nthree');
  expect(text(r.bob)).toBe(text(r.alice));
  expect(r.alice.exec({ type: 'redo' }).ok).toBe(true);
  r.sync();
  expect(text(r.alice)).toBe('two\nthree\noneW');
  expect(text(r.bob)).toBe(text(r.alice));
  expect(await reopenedText(await r.bob.save())).toBe('two\nthree\noneW');
});

/** How many shared-state updates `run` makes on `editor`'s replica. */
function updatesOf(peer: { readonly ydoc: { on: Function; off: Function } }, run: () => void) {
  let updates = 0;
  const count = () => void (updates += 1);
  peer.ydoc.on('update', count);
  try {
    run();
  } finally {
    peer.ydoc.off('update', count);
  }
  return updates;
}

test('a move inside one paragraph keeps a peer keystroke beside the moved text', async () => {
  const r = await room('text-drag-one-paragraph');
  r.pair.pause();
  // In a room a move stays two writes, the cut and the paste, so the peer's "X" stays in "first".
  const updates = updatesOf(r.pair.alice, () => {
    expect(moveRange(r.alice, [0, 0, 0, 5], [0, 10]).ok).toBe(true);
  });
  expect(updates).toBe(2);
  expect(text(r.alice)).toBe('firstbold \nsecond');
  caret(r.bob, 0, 7);
  surfaceOf(r.bob).type('X');
  r.sync();
  r.pair.resume();
  r.sync();
  expect(text(r.alice)).toBe('fiXrstbold \nsecond');
  expect(text(r.bob)).toBe(text(r.alice));
  expect(r.alice.exec({ type: 'undo' }).ok).toBe(true);
  r.sync();
  expect(text(r.alice)).toBe('bold fiXrst\nsecond');
  expect(text(r.bob)).toBe(text(r.alice));
  expect(r.alice.exec({ type: 'redo' }).ok).toBe(true);
  r.sync();
  expect(text(r.alice)).toBe('fiXrstbold \nsecond');
  expect(text(r.bob)).toBe(text(r.alice));
});

test('a copy is one update and converges while the peer types at the drop point', async () => {
  const r = await room('text-drag-copy');
  r.pair.pause();
  const surface = surfaceOf(r.alice);
  select(r.alice, 0, 0, 5);
  const updates = updatesOf(r.pair.alice, () => {
    const copied = moveSelectedText(
      {
        surface,
        paragraphOrder: () => surface.session.paragraphIds(),
        copy: () => surface.copyFlavours(),
      },
      { paragraphId: id(r.alice, 1), offset: 6 },
      true
    );
    expect(copied).toEqual({ ok: true, outcome: 'copied' });
  });
  expect(updates).toBe(1);
  caret(r.bob, 1, 3);
  surfaceOf(r.bob).type('Y');
  r.sync();
  r.pair.resume();
  r.sync();
  expect(text(r.alice)).toBe('bold first\nsecYondbold ');
  expect(text(r.bob)).toBe(text(r.alice));
  expect(r.alice.exec({ type: 'undo' }).ok).toBe(true);
  r.sync();
  expect(text(r.alice)).toBe('bold first\nsecYond');
  expect(text(r.bob)).toBe(text(r.alice));
  expect(await reopenedText(await r.bob.save())).toBe('bold first\nsecYond');
});

test('a moved word keeps one space at both places and converges with a peer keystroke', async () => {
  const r = await room(
    'text-drag-word-spacing',
    '<w:p><w:r><w:t>Apple Mango Banana Kiwi Cherry.</w:t></w:r></w:p><w:sectPr/>'
  );
  r.pair.pause();
  // "Mango" without its spaces lands before "Kiwi": the removal takes one space, the landing adds one.
  expect(moveRange(r.alice, [0, 6, 0, 11], [0, 19]).ok).toBe(true);
  expect(text(r.alice)).toBe('Apple Banana Mango Kiwi Cherry.');
  expect(surfaceOf(r.alice).selectedText()).toBe('Mango');
  caret(r.bob, 0, 14);
  surfaceOf(r.bob).type('X');
  r.sync();
  r.pair.resume();
  r.sync();
  expect(text(r.alice)).toBe('Apple BaXnana Mango Kiwi Cherry.');
  expect(text(r.bob)).toBe(text(r.alice));
  expect(r.alice.exec({ type: 'undo' }).ok).toBe(true);
  r.sync();
  expect(text(r.alice)).toBe('Apple Mango BaXnana Kiwi Cherry.');
  expect(text(r.bob)).toBe(text(r.alice));
  expect(r.alice.exec({ type: 'redo' }).ok).toBe(true);
  r.sync();
  expect(text(r.alice)).toBe('Apple BaXnana Mango Kiwi Cherry.');
  expect(text(r.bob)).toBe(text(r.alice));
  expect(await reopenedText(await r.bob.save())).toBe('Apple BaXnana Mango Kiwi Cherry.');
});

// A drag of whole paragraphs (`w:p`, CT_P, ECMA-376 Part 1 §17.3.1.22) moves their text. Text a
// peer types anywhere in the dragged paragraphs while the move travels follows the moved copy.
const FOUR_BODY = THREE.replace('<w:sectPr/>', '<w:p><w:r><w:t>four</w:t></w:r></w:p><w:sectPr/>');

for (const order of [
  { alice: 1, bob: 2 },
  { alice: 2, bob: 1 },
]) {
  const ids = `client ids alice ${order.alice}, bob ${order.bob}`;

  test(`${ids}: typing in a dragged paragraph follows it`, async () => {
    const r = await room(`text-drag-whole-${order.alice}`, BODY, order);
    r.pair.pause();
    expect(moveRange(r.alice, [0, 0, 0, 10], [1, 6]).ok).toBe(true);
    expect(text(r.alice)).toBe('second\nbold first');
    // At the start, inside the bold run, inside the plain run, and at the end.
    caret(r.bob, 0, 0);
    surfaceOf(r.bob).type('>');
    caret(r.bob, 0, 3);
    surfaceOf(r.bob).type('B');
    caret(r.bob, 0, 9);
    surfaceOf(r.bob).type('X');
    caret(r.bob, 0, 13);
    surfaceOf(r.bob).type('!');
    expect(text(r.bob)).toBe('>boBld fiXrst!\nsecond');
    r.sync();
    r.pair.resume();
    r.sync();
    const moved = 'second\n>boBld fiXrst!';
    expect(text(r.alice)).toBe(moved);
    expect(text(r.bob)).toBe(moved);
    expect(await reopenedText(await r.alice.save())).toBe(moved);
    expect(await reopenedText(await r.bob.save())).toBe(moved);
    // Undo puts the paragraph back with the typing, and redo moves it again with the typing.
    expect(r.alice.exec({ type: 'undo' }).ok).toBe(true);
    r.sync();
    expect(text(r.alice)).toBe('>boBld fiXrst!\nsecond');
    expect(text(r.bob)).toBe(text(r.alice));
    expect(r.alice.exec({ type: 'redo' }).ok).toBe(true);
    r.sync();
    expect(text(r.alice)).toBe(moved);
    expect(text(r.bob)).toBe(moved);
    expect(await reopenedText(await r.bob.save())).toBe(moved);
  });

  test(`${ids}: typing in two dragged paragraphs follows them up`, async () => {
    const r = await room(`text-drag-whole-two-${order.alice}`, FOUR_BODY, order);
    r.pair.pause();
    // "two" and "three" move above "one".
    expect(moveRange(r.alice, [1, 0, 2, 5], [0, 0]).ok).toBe(true);
    expect(text(r.alice)).toBe('two\nthree\none\nfour');
    caret(r.bob, 1, 1);
    surfaceOf(r.bob).type('W');
    caret(r.bob, 2, 0);
    surfaceOf(r.bob).type('T');
    r.sync();
    r.pair.resume();
    r.sync();
    const moved = 'tWwo\nTthree\none\nfour';
    expect(text(r.alice)).toBe(moved);
    expect(text(r.bob)).toBe(moved);
    expect(r.alice.exec({ type: 'undo' }).ok).toBe(true);
    r.sync();
    expect(text(r.alice)).toBe('one\ntWwo\nTthree\nfour');
    expect(text(r.bob)).toBe(text(r.alice));
    expect(r.alice.exec({ type: 'redo' }).ok).toBe(true);
    r.sync();
    expect(text(r.bob)).toBe(moved);
    expect(await reopenedText(await r.bob.save())).toBe(moved);
  });

  test(`${ids}: the peer undoes typing in a dragged paragraph`, async () => {
    const r = await room(`text-drag-whole-peer-undo-${order.alice}`, BODY, order);
    r.pair.pause();
    expect(moveRange(r.alice, [0, 0, 0, 10], [1, 6]).ok).toBe(true);
    caret(r.bob, 0, 7);
    surfaceOf(r.bob).type('X');
    r.sync();
    r.pair.resume();
    r.sync();
    expect(text(r.alice)).toBe('second\nbold fiXrst');
    expect(r.bob.exec({ type: 'undo' }).ok).toBe(true);
    r.sync();
    expect(text(r.alice)).toBe('second\nbold first');
    expect(text(r.bob)).toBe(text(r.alice));
  });

  test(`${ids}: the peer deletes a dragged paragraph while it travels`, async () => {
    const r = await room(`text-drag-whole-delete-${order.alice}`, THREE, order);
    r.pair.pause();
    expect(moveRange(r.alice, [0, 0, 0, 3], [2, 5]).ok).toBe(true);
    expect(text(r.alice)).toBe('two\nthree\none');
    select(r.bob, 0, 1, 3);
    surfaceOf(r.bob).deleteSelection();
    r.sync();
    r.pair.resume();
    r.sync();
    expect(text(r.bob)).toBe(text(r.alice));
    expect(text(r.alice)).toBe('two\nthree\no');
    expect(await reopenedText(await r.bob.save())).toBe('two\nthree\no');
  });
}

test('typing after the move goes into the moved paragraph', async () => {
  const r = await room('text-drag-whole-after');
  expect(moveRange(r.alice, [0, 0, 0, 10], [1, 6]).ok).toBe(true);
  r.sync();
  caret(r.bob, 1, 10);
  surfaceOf(r.bob).type('.');
  r.sync();
  expect(text(r.alice)).toBe('second\nbold first.');
  expect(text(r.bob)).toBe(text(r.alice));
});

test('a dragged paragraph copy does not take typing in the original', async () => {
  const r = await room('text-drag-whole-copy');
  r.pair.pause();
  const surface = surfaceOf(r.alice);
  select(r.alice, 0, 0, 10);
  const copied = moveSelectedText(
    {
      surface,
      paragraphOrder: () => surface.session.paragraphIds(),
      copy: () => surface.copyFlavours(),
    },
    { paragraphId: id(r.alice, 1), offset: 6 },
    true
  );
  expect(copied).toEqual({ ok: true, outcome: 'copied' });
  caret(r.bob, 0, 7);
  surfaceOf(r.bob).type('X');
  r.sync();
  r.pair.resume();
  r.sync();
  expect(text(r.alice)).toBe('bold fiXrst\nsecond\nbold first');
  expect(text(r.bob)).toBe(text(r.alice));
});

test('a drag between a cut and its paste keeps the cut linked', async () => {
  const r = await room('text-drag-between-cut-paste', FOUR_BODY);
  r.pair.pause();
  const surface = surfaceOf(r.alice);
  // Alice cuts "one" with its paragraph mark, as the cut command does.
  surface.setSelection({
    anchor: { paragraphId: id(r.alice, 0), offset: 0 },
    head: { paragraphId: id(r.alice, 1), offset: 0 },
  });
  const cut = linkCut(surface.session, surface.copyFlavours());
  expect(cut.remove(() => surface.deleteSelection({ cut: true }))).toBe(true);
  // She drags "two" below "three", then pastes the cut before "four".
  expect(moveRange(r.alice, [0, 0, 0, 3], [1, 5]).ok).toBe(true);
  caret(r.alice, 2, 0);
  expect(surface.pasteRich(cut.flavours.text, cut.flavours.html)).toBe(true);
  expect(text(r.alice)).toBe('three\ntwo\none\nfour');
  caret(r.bob, 0, 1);
  surfaceOf(r.bob).type('O');
  caret(r.bob, 1, 1);
  surfaceOf(r.bob).type('T');
  r.sync();
  r.pair.resume();
  r.sync();
  expect(text(r.alice)).toBe('three\ntTwo\noOne\nfour');
  expect(text(r.bob)).toBe(text(r.alice));
  expect(await reopenedText(await r.bob.save())).toBe('three\ntTwo\noOne\nfour');
});
