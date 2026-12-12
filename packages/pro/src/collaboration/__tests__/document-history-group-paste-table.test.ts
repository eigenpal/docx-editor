/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// A split, a paste and a table insertion in one history group, in a real collaboration room
// (issue #2246). The grouped edits replicate to the peer, one undo takes the whole group back
// on both participants, and redo applies it again. A peer's concurrent typing and deletion
// stay, and the result survives save and reopen.
import { afterEach, expect, test } from 'bun:test';
import { GlobalRegistrator } from '@happy-dom/global-registrator';
import { createDocxEditor } from '@docx-editor.dev/core/editor';
import { strFromU8, unzipSync } from 'fflate';
import type { EditorCommand } from '@docx-editor.dev/core/contracts/editor';
import { collaborationModule, reviewModule } from '../../index';
import { createPeerHarness, walk } from './document-peer-support';
import { docx } from '../../../../core/src/editor/__tests__/paginated-surface-fixtures.ts';
import {
  HEADER_R_ID,
  storyParityDocx,
} from '../../../../core/src/editor/__tests__/story-parity-fixture.ts';

if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();
type Editor = ReturnType<typeof createDocxEditor>;
const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const cleanup of cleanups.splice(0).reverse()) cleanup();
});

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

async function room() {
  const harness = createPeerHarness('history-group-paste-table', { offlineEditing: true });
  cleanups.push(() => harness.cleanup());
  const pair = await harness.pair(docx('<w:p><w:r><w:t>helloworld</w:t></w:r></w:p><w:sectPr/>'));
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

const text = (editor: Editor) => editor.surface!.session.bodyText();

/** Tables and cells in the body, so a table insertion is visible beside the text. */
function tables(editor: Editor): { tables: number; cells: number } {
  let tableCount = 0;
  let cells = 0;
  walk(editor.surface!.session.part().root, (node) => {
    if (node.kind === 'textValue') return;
    if (node.localName === 'tbl') tableCount += 1;
    if (node.localName === 'tc') cells += 1;
  });
  return { tables: tableCount, cells };
}

function caretAt(editor: Editor, paragraph: number, offset: number): void {
  const surface = editor.surface!;
  const paragraphId = surface.session.paragraphIds()[paragraph]!;
  surface.setSelection({ anchor: { paragraphId, offset }, head: { paragraphId, offset } });
}

const GROUPED: readonly EditorCommand[] = [
  { type: 'splitParagraph' },
  { type: 'paste', text: 'one\ntwo', html: '<p>one</p><p>two</p>' },
  { type: 'insertTable', rows: 2, cols: 2 },
];

function runGroup(editor: Editor, commands: readonly EditorCommand[]): string[] {
  const group = editor.beginHistoryGroup();
  const kinds = commands.map((command) => {
    const result = editor.exec(command, { historyGroup: group });
    if (!result.ok) throw new Error(`${command.type}: ${result.reason}`);
    return result.history?.kind ?? 'missing';
  });
  group.end();
  return kinds;
}

test('a grouped split, rich paste and table replicate, and one undo takes them back', async () => {
  const r = await room();
  caretAt(r.alice, 0, 5);
  expect(runGroup(r.alice, GROUPED)).toEqual(['started', 'extended', 'extended']);
  r.sync();
  const grouped = text(r.alice);
  // The table splits the paragraph at the caret, after the pasted "two".
  expect(grouped).toBe('hello\none\ntwo\n\n\n\n\nworld');
  expect(text(r.bob)).toBe(grouped);
  expect(tables(r.bob)).toEqual({ tables: 1, cells: 4 });

  expect(r.alice.exec({ type: 'undo' }).ok).toBe(true);
  r.sync();
  expect(text(r.alice)).toBe('helloworld');
  expect(text(r.bob)).toBe('helloworld');
  expect(tables(r.bob)).toEqual({ tables: 0, cells: 0 });
  expect(r.alice.snapshot().canUndo).toBe(false);
  // The caret goes back to where the group started.
  const start = r.alice.surface!.state().selection.head;
  expect(start).toEqual({ paragraphId: r.alice.surface!.session.paragraphIds()[0]!, offset: 5 });

  expect(r.alice.exec({ type: 'redo' }).ok).toBe(true);
  r.sync();
  expect(text(r.alice)).toBe(grouped);
  expect(text(r.bob)).toBe(grouped);
  expect(tables(r.bob)).toEqual({ tables: 1, cells: 4 });

  const reopened = createDocxEditor({
    container: globalThis.document.createElement('div'),
    document: new Uint8Array(await r.bob.save()),
  });
  try {
    expect(text(reopened)).toBe(grouped);
    expect(tables(reopened)).toEqual({ tables: 1, cells: 4 });
  } finally {
    reopened.destroy();
  }
});

test('concurrent peer typing and deletion stay when the group is undone', async () => {
  const r = await room();
  r.pair.pause();
  caretAt(r.alice, 0, 5);
  expect(
    runGroup(r.alice, [{ type: 'splitParagraph' }, { type: 'paste', text: 'pasted' }])
  ).toEqual(['started', 'extended']);
  // Bob types at the start and deletes "or" from the paragraph Alice splits.
  caretAt(r.bob, 0, 0);
  r.bob.surface!.type('Bob ');
  const bobParagraph = r.bob.surface!.session.paragraphIds()[0]!;
  r.bob.surface!.setSelection({
    anchor: { paragraphId: bobParagraph, offset: 10 },
    head: { paragraphId: bobParagraph, offset: 12 },
  });
  r.bob.surface!.deleteSelection();
  r.sync();
  r.pair.resume();
  r.sync();
  expect(text(r.alice)).toBe(text(r.bob));
  expect(text(r.alice)).toContain('pasted');
  expect(text(r.alice)).toContain('Bob ');

  expect(r.alice.exec({ type: 'undo' }).ok).toBe(true);
  r.sync();
  expect(text(r.alice)).toBe('Bob hellowld');
  expect(text(r.bob)).toBe(text(r.alice));

  expect(r.alice.exec({ type: 'redo' }).ok).toBe(true);
  r.sync();
  expect(text(r.alice)).toBe(text(r.bob));
  expect(text(r.alice)).toContain('pasted');
});

test('a peer edit between grouped frames does not split the local group', async () => {
  const r = await room();
  caretAt(r.alice, 0, 5);
  const group = r.alice.beginHistoryGroup();
  expect(r.alice.exec({ type: 'splitParagraph' }, { historyGroup: group })).toMatchObject({
    ok: true,
    history: { kind: 'started' },
  });
  r.sync();
  caretAt(r.bob, 0, 0);
  r.bob.surface!.type('B');
  r.sync();
  expect(
    r.alice.exec({ type: 'insertTable', rows: 1, cols: 2 }, { historyGroup: group })
  ).toMatchObject({ ok: true, history: { kind: 'extended' } });
  group.end();
  r.sync();
  expect(tables(r.bob)).toEqual({ tables: 1, cells: 2 });
  expect(r.alice.exec({ type: 'undo' }).ok).toBe(true);
  r.sync();
  expect(text(r.alice)).toBe('Bhelloworld');
  expect(text(r.bob)).toBe('Bhelloworld');
  expect(tables(r.bob)).toEqual({ tables: 0, cells: 0 });
});

test('a peer deleting inside a grouped rich paste converges through undo and redo', async () => {
  const r = await room();
  caretAt(r.alice, 0, 5);
  const rich = { type: 'paste', text: 'one\ntwo', html: '<p><b>one</b></p><p>two</p>' } as const;
  expect(runGroup(r.alice, [{ type: 'splitParagraph' }, rich])).toEqual(['started', 'extended']);
  r.sync();
  r.pair.pause();
  const ids = r.bob.surface!.session.paragraphIds();
  r.bob.surface!.setSelection({
    anchor: { paragraphId: ids[1]!, offset: 0 },
    head: { paragraphId: ids[1]!, offset: 2 },
  });
  r.bob.surface!.deleteSelection();
  caretAt(r.bob, 0, 0);
  r.bob.surface!.type('Z');
  caretAt(r.alice, 0, 0);
  r.alice.surface!.type('Q');
  r.sync();
  r.pair.resume();
  r.sync();
  expect(text(r.alice)).toBe('ZQhello\ne\ntwoworld');
  expect(text(r.bob)).toBe(text(r.alice));
  r.alice.exec({ type: 'undo' });
  r.sync();
  expect(text(r.bob)).toBe('Zhello\ne\ntwoworld');
  r.alice.exec({ type: 'undo' });
  r.sync();
  expect(text(r.alice)).toBe('Zhelloworld');
  expect(text(r.bob)).toBe('Zhelloworld');
  expect(r.alice.snapshot().canUndo).toBe(false);
  r.alice.exec({ type: 'redo' });
  r.sync();
  expect(text(r.alice)).toBe('Zhello\ne\ntwoworld');
  expect(text(r.bob)).toBe(text(r.alice));
});

test('two quick ungrouped rich pastes are two shared undo steps', async () => {
  const r = await room();
  caretAt(r.alice, 0, 5);
  expect(r.alice.exec({ type: 'paste', text: 'A', html: '<p><b>A</b></p>' }).ok).toBe(true);
  expect(r.alice.exec({ type: 'paste', text: 'B', html: '<p><b>B</b></p>' }).ok).toBe(true);
  r.sync();
  expect(text(r.bob)).toBe('helloABworld');
  r.alice.exec({ type: 'undo' });
  r.sync();
  expect(text(r.alice)).toBe('helloAworld');
  expect(text(r.bob)).toBe('helloAworld');
  r.alice.exec({ type: 'undo' });
  r.sync();
  expect(text(r.bob)).toBe('helloworld');
});

async function storyRoom() {
  const harness = createPeerHarness('history-group-paste-story', { offlineEditing: true });
  cleanups.push(() => harness.cleanup());
  const pair = await harness.pair(storyParityDocx());
  pair.alice.detach();
  pair.bob.detach();
  const alice = mount(pair.alice.room.document, { session: pair.alice.room.session });
  const bob = mount(pair.bob.room.document, { session: pair.bob.room.session });
  const sync = () => {
    pair.alice.room.session.flushPendingJournals();
    pair.bob.room.session.flushPendingJournals();
  };
  return { alice, bob, sync };
}

/** The saved header's paragraphs, as text joined by `|`. */
async function headerText(editor: Editor): Promise<string> {
  const xml = strFromU8(unzipSync(new Uint8Array(await editor.save()))['word/header1.xml']!);
  return (xml.match(/<w:p[ >][\s\S]*?<\/w:p>/g) ?? [])
    .map((paragraph) =>
      [...paragraph.matchAll(/<w:t(?: [^>]*)?>([^<]*)<\/w:t>/g)].map((run) => run[1]).join('')
    )
    .join('|');
}

test('a grouped split and paste in a header replicate and undo as one step', async () => {
  const r = await storyRoom();
  expect(r.alice.surface!.enterHeaderFooter({ rId: HEADER_R_ID })).toBe(true);
  expect(r.bob.surface!.enterHeaderFooter({ rId: HEADER_R_ID })).toBe(true);
  const original = await headerText(r.alice);
  const beta = r.alice.findMatches('Beta').find((match) => match.scope?.kind === 'headerFooter')!;
  r.alice.surface!.setSelection({
    anchor: { paragraphId: beta.blockId, offset: 2 },
    head: { paragraphId: beta.blockId, offset: 2 },
  });
  const rich = { type: 'paste', text: 'one\ntwo', html: '<p>one</p><p>two</p>' } as const;
  expect(runGroup(r.alice, [{ type: 'splitParagraph' }, rich])).toEqual(['started', 'extended']);
  r.sync();
  expect(await headerText(r.alice)).toContain('Be|one|twota');
  expect(await headerText(r.bob)).toBe(await headerText(r.alice));
  expect(r.alice.exec({ type: 'undo' }).ok).toBe(true);
  r.sync();
  expect(await headerText(r.alice)).toBe(original);
  expect(await headerText(r.bob)).toBe(original);
});

test('a grouped split and chart paste replicate and undo as one step', async () => {
  const r = await room();
  caretAt(r.alice, 0, 5);
  expect(r.alice.exec({ type: 'insertChart', chartType: 'columnClustered' }).ok).toBe(true);
  const flavours = r.alice.surface!.copyFlavours();
  expect(flavours.html).toContain('data-docx-editor-chart=');
  r.sync();
  const charts = (editor: Editor) =>
    [...editor.surface!.session.currentPackage().parts.keys()].filter((name) =>
      /^\/word\/charts\/chart\d+\.xml$/.test(name)
    ).length;
  const before = text(r.bob);
  caretAt(r.alice, 0, 2);
  expect(
    runGroup(r.alice, [
      { type: 'splitParagraph' },
      { type: 'paste', text: flavours.text, html: flavours.html! },
    ])
  ).toEqual(['started', 'extended']);
  r.sync();
  expect(charts(r.bob)).toBe(2);
  expect(text(r.bob)).toBe(text(r.alice));
  expect(r.alice.exec({ type: 'undo' }).ok).toBe(true);
  r.sync();
  expect(charts(r.alice)).toBe(1);
  expect(charts(r.bob)).toBe(1);
  expect(text(r.bob)).toBe(before);
  expect(text(r.alice)).toBe(before);
});

test('grouped edits made while offline replicate on reconnect and undo as one step', async () => {
  const r = await room();
  r.pair.pause();
  caretAt(r.alice, 0, 5);
  expect(runGroup(r.alice, GROUPED)).toEqual(['started', 'extended', 'extended']);
  caretAt(r.bob, 0, 10);
  r.bob.surface!.type('!');
  r.sync();
  r.pair.resume();
  r.sync();
  expect(text(r.alice)).toBe(text(r.bob));
  expect(text(r.alice)).toContain('world!');
  expect(tables(r.bob)).toEqual({ tables: 1, cells: 4 });
  expect(r.alice.exec({ type: 'undo' }).ok).toBe(true);
  r.sync();
  expect(text(r.alice)).toBe('helloworld!');
  expect(text(r.bob)).toBe('helloworld!');
  expect(tables(r.bob)).toEqual({ tables: 0, cells: 0 });
  expect(r.alice.surface!.state().selection.head.offset).toBe(5);
  expect(r.alice.exec({ type: 'redo' }).ok).toBe(true);
  r.sync();
  expect(text(r.bob)).toBe(text(r.alice));
  expect(tables(r.bob)).toEqual({ tables: 1, cells: 4 });
});

test('a grouped split and table in a header replicate and undo as one step', async () => {
  const r = await storyRoom();
  expect(r.alice.surface!.enterHeaderFooter({ rId: HEADER_R_ID })).toBe(true);
  const original = await headerText(r.alice);
  const beta = r.alice.findMatches('Beta').find((match) => match.scope?.kind === 'headerFooter')!;
  r.alice.surface!.setSelection({
    anchor: { paragraphId: beta.blockId, offset: 2 },
    head: { paragraphId: beta.blockId, offset: 2 },
  });
  expect(
    runGroup(r.alice, [{ type: 'splitParagraph' }, { type: 'insertTable', rows: 1, cols: 2 }])
  ).toEqual(['started', 'extended']);
  r.sync();
  const headerTables = async (editor: Editor) =>
    (
      strFromU8(unzipSync(new Uint8Array(await editor.save()))['word/header1.xml']!).match(
        /<w:tbl>/g
      ) ?? []
    ).length;
  expect(await headerTables(r.bob)).toBe(1);
  expect(await headerText(r.bob)).toBe(await headerText(r.alice));
  expect(r.alice.exec({ type: 'undo' }).ok).toBe(true);
  r.sync();
  expect(await headerTables(r.bob)).toBe(0);
  expect(await headerText(r.alice)).toBe(original);
  expect(await headerText(r.bob)).toBe(original);
});
