/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// Two collaborating editors. Alice jumps while her editor still lays out its opening.
// Bob opened first and has the full layout. The destination is past the first layout.
//
// ECMA-376 Part 1: w:bookmarkStart (CT_Bookmark, §17.13.6.2) and w:bookmarkEnd
// (CT_MarkupRange, §17.13.6.1) name the destination. A column w:br (CT_Br, §17.3.3.1,
// ST_BrType) starts the target text. A TOC field (§17.16.5.68) has a row without a link.
// A SYMBOL field (§17.16.5.61) in w:fldSimple (CT_SimpleField, §17.16.19) names a font.
// The test holds that font request, so the opening stays pending at a known block.
//
// The in-process relay carries shared edits and participant updates.
// A paused relay and the session transport status model a disconnect and a reconnect.
import { afterEach, expect, test } from 'bun:test';
import { GlobalRegistrator } from '@happy-dom/global-registrator';
import { applyAwarenessUpdate, encodeAwarenessUpdate } from 'y-protocols/awareness';
import { createDocxEditor } from '@docx-editor.dev/core/editor';
import { progressiveOpenPending } from '../../../../core/src/editor/surface-progressive-open.ts';
import { collaborationModule } from '../collaboration-module.ts';
import { createPeerHarness, REL, W, zipDocument, type Peer } from './document-peer-support.ts';
import { packageFingerprint, saveReopenDigest } from './document-support.ts';
import { serializeOoxmlPart } from '../../../../core/src/store/package/ooxml-serialize.ts';

if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();

type Editor = ReturnType<typeof createDocxEditor>;
const editors: Editor[] = [];
const containers: HTMLElement[] = [];
const harnesses: ReturnType<typeof createPeerHarness>[] = [];
afterEach(() => {
  for (const editor of editors.splice(0)) editor.destroy();
  for (const container of containers.splice(0)) container.remove();
  for (const harness of harnesses.splice(0)) harness.cleanup();
});

// A fixed viewport makes the opening paint the visible pages only.
function testViewportHost() {
  const scroller = document.createElement('div');
  scroller.className = 'docx-editor__scroll-container';
  Object.defineProperty(scroller, 'clientHeight', { value: 900 });
  const container = scroller.appendChild(document.createElement('div'));
  return { scroller, container };
}

const STYLE_REL = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles';
const STYLES =
  `<w:styles xmlns:w="${W}">` +
  '<w:style w:type="paragraph" w:styleId="Normal" w:default="1"><w:name w:val="Normal"/></w:style>' +
  '<w:style w:type="paragraph" w:styleId="Heading1"><w:name w:val="heading 1"/></w:style>' +
  '<w:style w:type="paragraph" w:styleId="TOC1"><w:name w:val="toc 1"/></w:style>' +
  '</w:styles>';
const COLUMN = '<w:br w:type="column"/>';
const para = (text: string) => `<w:p><w:r><w:t>${text}</w:t></w:r></w:p>`;
const paras = (from: number, to: number) =>
  Array.from({ length: to - from }, (_, i) => para('Body ' + (from + i))).join('');

// Block indexes. The first opening layout holds 64 blocks. The held font is past them.
const HELD_AT = 70;
const BOOKMARK_AT = 120;
const TARGET_AT = BOOKMARK_AT + 1;
const HEADING_AT = 150;
// A one-cell w:tbl (CT_Tbl, §17.4.37) after the heading section. Its w:tc (CT_Tc, §17.4.65)
// holds two paragraphs, and the bookmark 'Cell' names the second.
const CELL_BEFORE_AT = HEADING_AT + 20;
const CELL_AT = CELL_BEFORE_AT + 1;
const BODY =
  // A TOC row without \h has no w:hyperlink (CT_Hyperlink, §17.16.22).
  '<w:p><w:r><w:fldChar w:fldCharType="begin"/><w:instrText> TOC \\o "1-1" </w:instrText>' +
  '<w:fldChar w:fldCharType="separate"/></w:r></w:p>' +
  '<w:p><w:pPr><w:pStyle w:val="TOC1"/></w:pPr><w:r><w:t>Introduction</w:t></w:r>' +
  '<w:r><w:ptab w:alignment="right" w:relativeTo="margin" w:leader="dot"/></w:r>' +
  '<w:r><w:t>1</w:t></w:r></w:p>' +
  '<w:p><w:r><w:fldChar w:fldCharType="end"/></w:r></w:p>' +
  paras(3, HELD_AT) +
  `<w:p><w:fldSimple w:instr='SYMBOL 74 \\f "Held Face"'><w:r><w:t>J</w:t></w:r></w:fldSimple></w:p>` +
  paras(HELD_AT + 1, BOOKMARK_AT) +
  `<w:p><w:bookmarkStart w:id="1" w:name="Far"/><w:r>${COLUMN}</w:r></w:p>` +
  `<w:p><w:r>${COLUMN}<w:t>Target</w:t></w:r><w:bookmarkEnd w:id="1"/></w:p>` +
  paras(TARGET_AT + 1, HEADING_AT) +
  '<w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr>' +
  `<w:r>${COLUMN}${COLUMN}<w:t>Introduction</w:t></w:r></w:p>` +
  paras(HEADING_AT + 1, HEADING_AT + 20) +
  '<w:tbl><w:tblGrid><w:gridCol w:w="4000"/></w:tblGrid><w:tr><w:tc>' +
  para('Cell before') +
  '<w:p><w:bookmarkStart w:id="2" w:name="Cell"/><w:r><w:t>Cell target</w:t></w:r>' +
  '<w:bookmarkEnd w:id="2"/></w:p></w:tc></w:tr></w:tbl>' +
  para('Tail') +
  '<w:sectPr/>';

/**
 * A custom XML part outside the body. With it the package passes the content size that
 * opens in slices (512 KiB), and the body stays short.
 */
function filler(length: number): string {
  const lines: string[] = [];
  for (let line = 1, total = 0; total < length; line += 1) {
    const text = `<l>filler line ${line} with a little ordinary sentence text.</l>`;
    lines.push(text);
    total += text.length;
  }
  return `<filler>${lines.join('')}</filler>`;
}

const packageOf = (body: string) =>
  zipDocument(body, {
    overrides:
      '<Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/>' +
      '<Override PartName="/customXml/item1.xml" ContentType="application/xml"/>',
    documentRels: `<Relationships xmlns="${REL}"><Relationship Id="rId9" Type="${STYLE_REL}" Target="styles.xml"/></Relationships>`,
    extraXml: { 'word/styles.xml': STYLES, 'customXml/item1.xml': filler(600 * 1024) },
  });
const BYTES = packageOf(BODY);

async function until(check: () => boolean, timeoutMs = 30_000): Promise<void> {
  const start = Date.now();
  while (!check()) {
    if (Date.now() - start > timeoutMs) throw new Error('condition not reached in time');
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

const opened = (editor: Editor) =>
  editor.surface !== null && !progressiveOpenPending(editor.surface);
const text = (editor: Editor) => editor.surface!.session.storyText({ kind: 'body' }) ?? '';
const ids = (editor: Editor) => editor.surface!.session.paragraphIds();
/** The selection head as a host reads it: the read carries the caret over a remote change. */
const head = (editor: Editor) => {
  expect(editor.getSelectionRange()).not.toBeNull();
  return editor.surface!.state().selection.head;
};
/** The selection head as a block index and offset, comparable across replicas. */
const place = (editor: Editor) => ({
  index: ids(editor).indexOf(head(editor).paragraphId),
  offset: head(editor).offset,
});
const laidOut = (editor: Editor, index: number) =>
  JSON.stringify(editor.surface!.layout().pages).includes(`"${ids(editor)[index]!}"`);

/**
 * Bob opens to the end. Alice opens next. Her font resolver holds the SYMBOL face, so her
 * opening stays pending after the first layout.
 */
async function openPair(name: string, bytes: Uint8Array = BYTES) {
  const harness = createPeerHarness(name, { offlineEditing: true });
  harnesses.push(harness);
  const pair = await harness.pair(bytes);
  const started = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const mount = (peer: Peer, hold: boolean) => {
    peer.detach();
    const { scroller, container } = testViewportHost();
    // A connected host lets a click find its paragraph.
    document.body.append(scroller);
    containers.push(scroller);
    const editor = createDocxEditor({
      container,
      document: peer.room.document,
      modules: [collaborationModule({ session: peer.room.session })],
      ...(hold
        ? {
            fonts: async (request: { readonly families: readonly string[] }) => {
              if (request.families.includes('Held Face')) {
                started.resolve();
                await release.promise;
              }
              return undefined;
            },
          }
        : {}),
    });
    editors.push(editor);
    return { editor, container };
  };
  const bob = mount(pair.bob, false);
  await until(() => opened(bob.editor));
  const alice = mount(pair.alice, true);
  await started.promise;
  const flush = () => {
    pair.alice.room.session.flushPendingJournals();
    pair.bob.room.session.flushPendingJournals();
  };
  const converged = () => {
    flush();
    const left = alice.editor.surface!.session.currentPackage();
    const right = bob.editor.surface!.session.currentPackage();
    expect(packageFingerprint(right)).toBe(packageFingerprint(left));
    expect(saveReopenDigest(right)).toEqual(saveReopenDigest(left));
    expect(text(bob.editor)).toBe(text(alice.editor));
  };
  /** Bob receives Alice's presence and resolves her selection head. */
  const aliceSeenByBob = () => {
    applyAwarenessUpdate(
      pair.bob.awareness,
      encodeAwarenessUpdate(pair.alice.awareness, [pair.alice.ydoc.clientID]),
      'test-provider'
    );
    const remote = pair.bob.room.session.remoteSelections();
    expect(remote).toHaveLength(1);
    return {
      index: ids(bob.editor).indexOf(remote[0]!.head.nodeId),
      offset: remote[0]!.head.offset,
    };
  };
  const finishOpening = async () => {
    release.resolve();
    await until(() => opened(alice.editor));
  };
  return { harness, pair, alice, bob, flush, converged, aliceSeenByBob, finishOpening };
}

/** Save `editor`, open the bytes in a new editor, and return the body text. */
async function reopened(editor: Editor): Promise<string> {
  const bytes = new Uint8Array(await editor.save());
  const { scroller, container } = testViewportHost();
  containers.push(scroller);
  const copy = createDocxEditor({ container, document: bytes, fonts: [] });
  editors.push(copy);
  await until(() => opened(copy));
  return text(copy);
}

/**
 * A Ctrl+click on the TOC row in `container`. False when the editor handled it. The caret
 * first goes to the paragraph after the TOC, so the first page is built: pages away from the
 * caret are not, and a caret kept at the heading leaves the TOC page out.
 */
function clickTocRow(editor: Editor, container: HTMLElement): boolean {
  const after = ids(editor)[3]!;
  editor.surface!.setSelection({
    anchor: { paragraphId: after, offset: 0 },
    head: { paragraphId: after, offset: 0 },
  });
  const row = container.querySelector<HTMLElement>(
    `[data-paragraph-id="${ids(editor)[1]!}"][data-docx-read-only]`
  );
  expect(row).not.toBeNull();
  expect(row!.querySelector('a.docx-hyperlink')).toBeNull();
  return row!.dispatchEvent(
    new MouseEvent('click', {
      button: 0,
      detail: 1,
      bubbles: true,
      cancelable: true,
      ctrlKey: true,
    })
  );
}

test('a bookmark jump during opening edits the target text for both participants', async () => {
  const ctx = await openPair('navigation-opening-bookmark');
  const { alice, bob, pair } = ctx;
  try {
    expect(progressiveOpenPending(alice.editor.surface!)).toBe(true);
    expect(laidOut(alice.editor, TARGET_AT)).toBe(false);

    // The first key goes before the target text, after the leading column break.
    expect(alice.editor.surface!.navigation.goToBookmark('Far')).toBe(true);
    expect(progressiveOpenPending(alice.editor.surface!)).toBe(true);
    expect(place(alice.editor)).toEqual({ index: TARGET_AT, offset: 1 });
    // Control: Bob has the full layout, and the same jump selects the same place.
    expect(bob.editor.surface!.navigation.goToBookmark('Far')).toBe(true);
    expect(place(bob.editor)).toEqual({ index: TARGET_AT, offset: 1 });
    const initial = text(bob.editor);

    expect(alice.editor.exec({ type: 'insertText', text: 'Z' }).ok).toBe(true);
    expect(progressiveOpenPending(alice.editor.surface!)).toBe(true);
    ctx.converged();
    expect(text(bob.editor)).toBe(initial.replace('Target', 'ZTarget'));
    expect(ctx.aliceSeenByBob()).toEqual({ index: TARGET_AT, offset: 2 });

    // Concurrent edits: Alice types at her caret, Bob types at the start of the body.
    pair.pause();
    expect(alice.editor.exec({ type: 'insertText', text: 'Y' }).ok).toBe(true);
    const first = ids(bob.editor)[3]!;
    bob.editor.surface!.setSelection({
      anchor: { paragraphId: first, offset: 0 },
      head: { paragraphId: first, offset: 0 },
    });
    expect(bob.editor.exec({ type: 'insertText', text: 'B' }).ok).toBe(true);
    ctx.flush();
    pair.resume();
    ctx.converged();
    expect(text(alice.editor)).toContain('BBody 3');
    expect(text(alice.editor)).toContain('ZYTarget');
    expect(place(alice.editor)).toEqual({ index: TARGET_AT, offset: 3 });

    // Disconnect and reconnect while Alice still opens. Her offline key reaches Bob later.
    pair.pause();
    pair.alice.room.session.setTransportStatus('disconnected', 'transport-disconnected');
    expect(alice.editor.exec({ type: 'insertText', text: 'X' }).ok).toBe(true);
    ctx.flush();
    expect(text(bob.editor)).not.toContain('ZYXTarget');
    pair.alice.room.session.setTransportStatus('ready');
    pair.resume();
    ctx.converged();
    expect(text(bob.editor)).toContain('ZYXTarget');
    expect(ctx.aliceSeenByBob()).toEqual({ index: TARGET_AT, offset: 4 });

    // Undo and redo remove and restore only Alice's last key, for both participants.
    // The caret after undo is checked in the next test.
    expect(alice.editor.exec({ type: 'undo' }).ok).toBe(true);
    ctx.converged();
    expect(text(bob.editor)).toContain('\nZYTarget');
    expect(text(bob.editor)).toContain('BBody 3');
    expect(alice.editor.exec({ type: 'redo' }).ok).toBe(true);
    ctx.converged();
    expect(text(bob.editor)).toContain('ZYXTarget');
    expect(progressiveOpenPending(alice.editor.surface!)).toBe(true);
  } finally {
    await ctx.finishOpening();
  }

  // After the opening, the same jump selects the same place, and the next key lands there.
  expect(alice.editor.surface!.navigation.goToBookmark('Far')).toBe(true);
  expect(place(alice.editor)).toEqual({ index: TARGET_AT, offset: 1 });
  expect(alice.editor.exec({ type: 'insertText', text: 'W' }).ok).toBe(true);
  ctx.converged();
  expect(text(alice.editor)).toContain('BBody 3');
  expect(text(alice.editor)).toContain('WZYXTarget');

  // A participant who joins later converges on the same document.
  const carol = await ctx.harness.join(pair.alice, 'carol');
  expect(packageFingerprint(ctx.harness.packageOf(carol))).toBe(
    packageFingerprint(alice.editor.surface!.session.currentPackage())
  );

  // Both participants save the same text, and a reopen keeps it.
  const saved = await reopened(alice.editor);
  expect(saved).toBe(text(alice.editor));
  expect(await reopened(bob.editor)).toBe(saved);
}, 60_000);

// ECMA-376 Part 1: a block w:customXml (CT_CustomXmlBlock, §17.5.1.6)
// in a w:tc (CT_Tc, §17.4.65) keeps the w:instrText (CT_Text, §17.16.23)
// between w:fldChar begin and separate (CT_FldChar, §17.16.18).
test('a refused jump in a cell keeps the next edit at the shared caret', async () => {
  const field =
    '<w:p><w:r><w:t>Figure </w:t><w:fldChar w:fldCharType="begin"/></w:r></w:p>' +
    '<w:customXml w:element="caption"><w:p><w:bookmarkStart w:id="3" w:name="Code"/>' +
    '<w:r><w:instrText> SEQ Figure </w:instrText></w:r><w:bookmarkEnd w:id="3"/></w:p></w:customXml>' +
    '<w:p><w:r><w:fldChar w:fldCharType="separate"/><w:t>1</w:t>' +
    '<w:fldChar w:fldCharType="end"/></w:r></w:p>';
  const bytes = packageOf(BODY.replace(para('Cell before'), field + para('Cell before')));
  const ctx = await openPair('navigation-opening-field-cell', bytes);
  const { alice, bob, pair } = ctx;
  try {
    const start = { paragraphId: ids(alice.editor)[3]!, offset: 0 };
    alice.editor.surface!.setSelection({ anchor: start, head: start });
    expect(bob.editor.surface!.navigation.goToBookmark('Code')).toBe(false);
    expect(alice.editor.surface!.navigation.goToBookmark('Code')).toBe(false);
    expect(progressiveOpenPending(alice.editor.surface!)).toBe(true);
    expect(head(alice.editor)).toEqual(start);
    expect(text(bob.editor)).toContain('Body 5\n');

    pair.pause();
    expect(alice.editor.exec({ type: 'insertText', text: 'kj' }).ok).toBe(true);
    bobRemoves(bob.editor, 5, 6);
    ctx.flush();
    pair.resume();
    ctx.converged();
    expect(text(bob.editor)).toContain('kjBody 3');
    expect(text(alice.editor)).not.toContain('Body 5\n');
    expect(ctx.aliceSeenByBob()).toEqual({ index: 3, offset: 2 });
    expect(alice.editor.exec({ type: 'undo' }).ok).toBe(true);
    ctx.converged();
    expect(text(bob.editor)).not.toContain('kjBody 3');
    expect(alice.editor.exec({ type: 'redo' }).ok).toBe(true);
    ctx.converged();
    expect(text(bob.editor)).toContain('kjBody 3');
  } finally {
    await ctx.finishOpening();
  }
  expect(alice.editor.surface!.navigation.goToBookmark('Code')).toBe(false);
  expect(await reopened(alice.editor)).toBe(text(bob.editor));
  expect(await reopened(bob.editor)).toBe(text(alice.editor));
}, 60_000);

test('a TOC row jump during opening edits the heading text and survives a concurrent delete', async () => {
  const ctx = await openPair('navigation-opening-toc');
  const { alice, bob, pair } = ctx;
  let initial = '';
  try {
    expect(progressiveOpenPending(alice.editor.surface!)).toBe(true);
    expect(laidOut(alice.editor, HEADING_AT)).toBe(false);

    // The heading starts with two column breaks. The first key goes before its text.
    expect(clickTocRow(alice.editor, alice.container)).toBe(false);
    expect(progressiveOpenPending(alice.editor.surface!)).toBe(true);
    expect(place(alice.editor)).toEqual({ index: HEADING_AT, offset: 2 });
    // Control: the same row in Bob's finished layout selects the same place.
    expect(clickTocRow(bob.editor, bob.container)).toBe(false);
    expect(place(bob.editor)).toEqual({ index: HEADING_AT, offset: 2 });
    initial = text(bob.editor);

    expect(alice.editor.exec({ type: 'insertText', text: 'Z' }).ok).toBe(true);
    ctx.converged();
    // The heading text is the last 'Introduction'. The TOC row text stays the same.
    const at = initial.lastIndexOf('Introduction');
    expect(text(bob.editor)).toBe(initial.slice(0, at) + 'Z' + initial.slice(at));
    expect(ctx.aliceSeenByBob()).toEqual({ index: HEADING_AT, offset: 3 });

    // Bob deletes the paragraph before the heading and the heading, while Alice types in it.
    pair.pause();
    expect(alice.editor.exec({ type: 'insertText', text: 'Y' }).ok).toBe(true);
    const bobIds = ids(bob.editor);
    bob.editor.surface!.setSelection({
      anchor: { paragraphId: bobIds[HEADING_AT - 1]!, offset: 0 },
      head: { paragraphId: bobIds[HEADING_AT + 1]!, offset: 0 },
    });
    expect(bob.editor.surface!.deleteSelection()).toBe(true);
    ctx.flush();
    pair.resume();
    ctx.converged();
    expect(text(bob.editor)).not.toContain('Body ' + (HEADING_AT - 1) + '\n');
    // Alice's caret goes to the start of the paragraph that now follows 'Body 148'.
    expect(place(alice.editor)).toEqual({ index: HEADING_AT - 1, offset: 0 });
    expect(alice.editor.exec({ type: 'insertText', text: 'K' }).ok).toBe(true);
    ctx.converged();
    expect(text(bob.editor)).toContain('Body 148\nKBody ' + (HEADING_AT + 1) + '\n');
    expect(ctx.aliceSeenByBob()).toEqual({ index: HEADING_AT - 1, offset: 1 });
    expect(progressiveOpenPending(alice.editor.surface!)).toBe(true);

    // Bob's undo restores both paragraphs for both participants.
    expect(bob.editor.exec({ type: 'undo' }).ok).toBe(true);
    ctx.converged();
    expect(text(alice.editor)).toContain('Body ' + (HEADING_AT - 1) + '\n');
    expect(text(alice.editor).lastIndexOf('Introduction')).toBeGreaterThan(
      text(alice.editor).indexOf('Target')
    );

    // Alice undoes her keys. Each undo converges, and the original text comes back.
    while (text(alice.editor) !== initial) {
      expect(alice.editor.exec({ type: 'undo' }).ok).toBe(true);
      ctx.converged();
    }
    expect(alice.editor.exec({ type: 'redo' }).ok).toBe(true);
    ctx.converged();
    expect(text(bob.editor)).not.toBe(initial);
    expect(alice.editor.exec({ type: 'undo' }).ok).toBe(true);
    ctx.converged();
    expect(text(bob.editor)).toBe(initial);
  } finally {
    await ctx.finishOpening();
  }

  // After the opening, the same row selects the same place, and the next key lands there.
  expect(clickTocRow(alice.editor, alice.container)).toBe(false);
  expect(place(alice.editor)).toEqual({ index: HEADING_AT, offset: 2 });
  expect(alice.editor.exec({ type: 'insertText', text: 'W' }).ok).toBe(true);
  ctx.converged();
  const at = initial.lastIndexOf('Introduction');
  expect(text(bob.editor)).toBe(initial.slice(0, at) + 'W' + initial.slice(at));

  const saved = await reopened(alice.editor);
  expect(saved).toBe(text(alice.editor));
  expect(await reopened(bob.editor)).toBe(saved);
}, 60_000);

/** Bob deletes from the start of block `from` to the start of block `to`, while paused. */
function bobDeletes(ctx: Awaited<ReturnType<typeof openPair>>, from: number, to: number) {
  ctx.pair.pause();
  bobRemoves(ctx.bob.editor, from, to);
  ctx.flush();
  ctx.pair.resume();
  ctx.converged();
}

/** Bob deletes from the start of block `from` to the start of block `to`. */
function bobRemoves(bob: Editor, from: number, to: number) {
  const bobIds = ids(bob);
  bob.surface!.setSelection({
    anchor: { paragraphId: bobIds[from]!, offset: 0 },
    head: { paragraphId: bobIds[to]!, offset: 0 },
  });
  expect(bob.surface!.deleteSelection()).toBe(true);
}

// A single editor without collaboration has the same undo path. See
// `navigation-during-opening.test.ts` in the core package.
test('undo and redo during opening keep the caret at the jump destination', async () => {
  const ctx = await openPair('navigation-opening-undo-caret');
  const { alice, bob } = ctx;
  let initial = '';
  try {
    expect(alice.editor.surface!.navigation.goToBookmark('Far')).toBe(true);
    initial = text(bob.editor);
    expect(alice.editor.exec({ type: 'insertText', text: 'Z' }).ok).toBe(true);
    ctx.converged();

    // Undo puts the caret back after the leading column break, not at the document start.
    expect(alice.editor.exec({ type: 'undo' }).ok).toBe(true);
    expect(progressiveOpenPending(alice.editor.surface!)).toBe(true);
    expect(place(alice.editor)).toEqual({ index: TARGET_AT, offset: 1 });
    ctx.converged();
    expect(text(bob.editor)).toBe(initial);
    expect(ctx.aliceSeenByBob()).toEqual({ index: TARGET_AT, offset: 1 });

    expect(alice.editor.exec({ type: 'redo' }).ok).toBe(true);
    expect(place(alice.editor)).toEqual({ index: TARGET_AT, offset: 2 });
    ctx.converged();
    expect(text(bob.editor)).toBe(initial.replace('Target', 'ZTarget'));
    expect(ctx.aliceSeenByBob()).toEqual({ index: TARGET_AT, offset: 2 });

    // The next key after an undo lands at the restored caret, for both participants.
    expect(alice.editor.exec({ type: 'undo' }).ok).toBe(true);
    expect(alice.editor.exec({ type: 'insertText', text: 'K' }).ok).toBe(true);
    expect(place(alice.editor)).toEqual({ index: TARGET_AT, offset: 2 });
    ctx.converged();
    expect(text(bob.editor)).toBe(initial.replace('Target', 'KTarget'));
    expect(ctx.aliceSeenByBob()).toEqual({ index: TARGET_AT, offset: 2 });
    expect(progressiveOpenPending(alice.editor.surface!)).toBe(true);
  } finally {
    await ctx.finishOpening();
  }

  expect(place(alice.editor)).toEqual({ index: TARGET_AT, offset: 2 });
  expect(text(alice.editor)).toBe(initial.replace('Target', 'KTarget'));
  const saved = await reopened(alice.editor);
  expect(saved).toBe(text(alice.editor));
  expect(await reopened(bob.editor)).toBe(saved);
}, 60_000);

test('a remote delete during opening moves the caret to the paragraph that follows', async () => {
  const ctx = await openPair('navigation-opening-delete-caret');
  const { alice, bob } = ctx;
  const next = 'Body ' + (HEADING_AT + 1);
  try {
    expect(clickTocRow(alice.editor, alice.container)).toBe(false);
    expect(alice.editor.exec({ type: 'insertText', text: 'Z' }).ok).toBe(true);
    ctx.converged();
    // Bob removes the paragraph before the heading and the heading with Alice's caret.
    bobDeletes(ctx, HEADING_AT - 1, HEADING_AT + 1);
    expect(progressiveOpenPending(alice.editor.surface!)).toBe(true);
    expect(text(alice.editor)).toContain('Body 148\n' + next + '\n');
    expect(place(alice.editor)).toEqual({ index: HEADING_AT - 1, offset: 0 });

    // The next key lands there, and both participants see it.
    expect(alice.editor.exec({ type: 'insertText', text: 'K' }).ok).toBe(true);
    ctx.converged();
    expect(text(bob.editor)).toContain('\nK' + next + '\n');
    expect(ctx.aliceSeenByBob()).toEqual({ index: HEADING_AT - 1, offset: 1 });

    // Undo and redo of that key keep the caret in the same paragraph.
    expect(alice.editor.exec({ type: 'undo' }).ok).toBe(true);
    expect(place(alice.editor)).toEqual({ index: HEADING_AT - 1, offset: 0 });
    ctx.converged();
    expect(text(bob.editor)).toContain('Body 148\n' + next + '\n');
    expect(alice.editor.exec({ type: 'redo' }).ok).toBe(true);
    expect(place(alice.editor)).toEqual({ index: HEADING_AT - 1, offset: 1 });
    ctx.converged();
    expect(text(bob.editor)).toContain('\nK' + next + '\n');
    expect(progressiveOpenPending(alice.editor.surface!)).toBe(true);
  } finally {
    await ctx.finishOpening();
  }

  // After the opening, the caret is still there and the next key lands beside the first.
  expect(place(alice.editor)).toEqual({ index: HEADING_AT - 1, offset: 1 });
  expect(alice.editor.exec({ type: 'insertText', text: 'W' }).ok).toBe(true);
  ctx.converged();
  expect(text(bob.editor)).toContain('\nKW' + next + '\n');
  const saved = await reopened(alice.editor);
  expect(saved).toBe(text(alice.editor));
  expect(await reopened(bob.editor)).toBe(saved);
}, 60_000);

// Bob removes the caret paragraph and 44 paragraphs around it. Alice's caret goes to the
// start of the paragraph that follows the removed ones, as in an opened document. It does not
// go to the first laid-out paragraph: there the read-only TOC row refuses the next key.
test('a wide remote delete during opening moves the caret to the paragraph that follows', async () => {
  const ctx = await openPair('navigation-opening-wide-delete-caret');
  const { alice, bob } = ctx;
  const from = HEADING_AT - 25;
  const last = HEADING_AT + 19;
  try {
    expect(clickTocRow(alice.editor, alice.container)).toBe(false);
    expect(alice.editor.exec({ type: 'insertText', text: 'Z' }).ok).toBe(true);
    ctx.converged();
    bobDeletes(ctx, from, last);
    expect(progressiveOpenPending(alice.editor.surface!)).toBe(true);
    expect(text(alice.editor)).toContain('\nBody ' + (from - 1) + '\nBody ' + last + '\n');
    expect(place(alice.editor)).toEqual({ index: from, offset: 0 });
    expect(ctx.aliceSeenByBob()).toEqual({ index: from, offset: 0 });

    // The next key lands there, for both participants.
    expect(alice.editor.exec({ type: 'insertText', text: 'K' }).ok).toBe(true);
    ctx.converged();
    expect(text(bob.editor)).toContain('\nBody ' + (from - 1) + '\nKBody ' + last + '\n');
    expect(ctx.aliceSeenByBob()).toEqual({ index: from, offset: 1 });

    // Bob's undo restores the paragraphs. Alice's key stays where she typed it.
    expect(bob.editor.exec({ type: 'undo' }).ok).toBe(true);
    ctx.converged();
    expect(text(alice.editor)).toContain('\nBody ' + from + '\n');
    expect(text(alice.editor)).toContain('\nKBody ' + last + '\n');
    expect(progressiveOpenPending(alice.editor.surface!)).toBe(true);
  } finally {
    await ctx.finishOpening();
  }
  expect(ids(alice.editor)).toContain(head(alice.editor).paragraphId);
  ctx.converged();
  const saved = await reopened(alice.editor);
  expect(saved).toBe(text(alice.editor));
  expect(await reopened(bob.editor)).toBe(saved);
}, 60_000);

/** Put `editor`'s caret at `offset` in block `index`. */
function caretAt(editor: Editor, index: number, offset: number) {
  const id = ids(editor)[index]!;
  editor.surface!.setSelection({
    anchor: { paragraphId: id, offset },
    head: { paragraphId: id, offset },
  });
}

// The caret is in a w:tc (CT_Tc, §17.4.65) of a w:tbl (CT_Tbl, §17.4.37) past the first
// layout. A peer's text before the caret and a peer's join of the caret paragraph into the
// paragraph before it move the caret with its characters, as in an opened document.
test('a remote edit and join in a table cell during opening keep the caret on its text', async () => {
  const ctx = await openPair('navigation-opening-table-cell');
  const { alice, bob, pair } = ctx;
  try {
    expect(laidOut(alice.editor, CELL_AT)).toBe(false);
    expect(alice.editor.surface!.navigation.goToBookmark('Cell')).toBe(true);
    expect(progressiveOpenPending(alice.editor.surface!)).toBe(true);
    expect(place(alice.editor)).toEqual({ index: CELL_AT, offset: 0 });
    expect(bob.editor.surface!.navigation.goToBookmark('Cell')).toBe(true);
    expect(place(bob.editor)).toEqual({ index: CELL_AT, offset: 0 });
    expect(alice.editor.exec({ type: 'insertText', text: 'Z' }).ok).toBe(true);
    ctx.converged();

    // Bob types at the start of the cell paragraph while Alice types after her first key.
    pair.pause();
    expect(alice.editor.exec({ type: 'insertText', text: 'Y' }).ok).toBe(true);
    caretAt(bob.editor, CELL_AT, 0);
    expect(bob.editor.exec({ type: 'insertText', text: 'BB' }).ok).toBe(true);
    ctx.flush();
    pair.resume();
    ctx.converged();
    expect(text(bob.editor)).toContain('\nBBZYCell target\n');
    expect(place(alice.editor)).toEqual({ index: CELL_AT, offset: 4 });
    expect(alice.editor.exec({ type: 'insertText', text: 'K' }).ok).toBe(true);
    ctx.converged();
    expect(text(bob.editor)).toContain('\nBBZYKCell target\n');
    expect(ctx.aliceSeenByBob()).toEqual({ index: CELL_AT, offset: 5 });

    // Bob joins the cell paragraph into the paragraph before it.
    const before = 'Cell before'.length;
    const beforeId = ids(bob.editor)[CELL_BEFORE_AT]!;
    bob.editor.surface!.setSelection({
      anchor: { paragraphId: beforeId, offset: before },
      head: { paragraphId: ids(bob.editor)[CELL_AT]!, offset: 0 },
    });
    expect(bob.editor.surface!.deleteSelection()).toBe(true);
    ctx.converged();
    expect(text(bob.editor)).toContain('\nCell beforeBBZYKCell target\n');
    expect(progressiveOpenPending(alice.editor.surface!)).toBe(true);
    expect(place(alice.editor)).toEqual({ index: CELL_BEFORE_AT, offset: before + 5 });
    expect(alice.editor.exec({ type: 'insertText', text: 'Q' }).ok).toBe(true);
    ctx.converged();
    expect(text(bob.editor)).toContain('\nCell beforeBBZYKQCell target\n');
    expect(ctx.aliceSeenByBob()).toEqual({ index: CELL_BEFORE_AT, offset: before + 6 });
    expect(progressiveOpenPending(alice.editor.surface!)).toBe(true);
  } finally {
    await ctx.finishOpening();
  }
  expect(place(alice.editor)).toEqual({ index: CELL_BEFORE_AT, offset: 'Cell before'.length + 6 });
  const saved = await reopened(alice.editor);
  expect(saved).toBe(text(alice.editor));
  expect(await reopened(bob.editor)).toBe(saved);
}, 60_000);

// A peer splits the caret paragraph before the caret: the paragraph keeps its head, and a new
// w:p (CT_P, §17.3.1.22) after it holds the rest. The caret goes with its characters. The
// peer's undo joins them again, and the caret goes back with them.
test('a remote split and its undo during opening move the caret with its text', async () => {
  const ctx = await openPair('navigation-opening-split-caret');
  const { alice, bob } = ctx;
  try {
    expect(alice.editor.surface!.navigation.goToBookmark('Far')).toBe(true);
    expect(alice.editor.exec({ type: 'insertText', text: 'Z' }).ok).toBe(true);
    ctx.converged();
    expect(place(alice.editor)).toEqual({ index: TARGET_AT, offset: 2 });

    // Bob presses Enter after the column break, before Alice's first key. The story text
    // shows a column break as a line break, so the paragraph count shows the split.
    const count = ids(bob.editor).length;
    caretAt(bob.editor, TARGET_AT, 1);
    expect(bob.editor.exec({ type: 'splitParagraph' }).ok).toBe(true);
    ctx.converged();
    expect(ids(alice.editor)).toHaveLength(count + 1);
    expect(text(bob.editor)).toContain('\nZTarget\n');
    expect(progressiveOpenPending(alice.editor.surface!)).toBe(true);
    expect(place(alice.editor)).toEqual({ index: TARGET_AT + 1, offset: 1 });
    expect(alice.editor.exec({ type: 'insertText', text: 'K' }).ok).toBe(true);
    ctx.converged();
    expect(text(bob.editor)).toContain('\nZKTarget\n');
    expect(ctx.aliceSeenByBob()).toEqual({ index: TARGET_AT + 1, offset: 2 });

    // Bob's undo joins the paragraphs again. Alice's caret stays after her keys.
    expect(bob.editor.exec({ type: 'undo' }).ok).toBe(true);
    ctx.converged();
    expect(ids(alice.editor)).toHaveLength(count);
    expect(text(bob.editor)).toContain('ZKTarget\n');
    expect(place(alice.editor)).toEqual({ index: TARGET_AT, offset: 3 });
    expect(alice.editor.exec({ type: 'insertText', text: 'Q' }).ok).toBe(true);
    ctx.converged();
    expect(text(bob.editor)).toContain('ZKQTarget\n');
    expect(progressiveOpenPending(alice.editor.surface!)).toBe(true);
  } finally {
    await ctx.finishOpening();
  }
  expect(place(alice.editor)).toEqual({ index: TARGET_AT, offset: 4 });
  const saved = await reopened(alice.editor);
  expect(saved).toBe(text(alice.editor));
  expect(await reopened(bob.editor)).toBe(saved);
}, 60_000);

// Bob removes the paragraph before the w:tbl (CT_Tbl, §17.4.37) and the table with Alice's
// caret in a cell. Her caret goes to the start of the paragraph after the table.
test('a remote delete of a table during opening moves the caret to the paragraph after it', async () => {
  const ctx = await openPair('navigation-opening-table-delete');
  const { alice, bob } = ctx;
  const before = CELL_BEFORE_AT - 1;
  try {
    expect(alice.editor.surface!.navigation.goToBookmark('Cell')).toBe(true);
    expect(alice.editor.exec({ type: 'insertText', text: 'Z' }).ok).toBe(true);
    ctx.converged();
    bobDeletes(ctx, before, CELL_AT + 1);
    expect(progressiveOpenPending(alice.editor.surface!)).toBe(true);
    expect(text(alice.editor)).not.toContain('Cell before');
    expect(text(alice.editor)).toContain('\nBody ' + (before - 1) + '\nTail');
    expect(place(alice.editor)).toEqual({ index: before, offset: 0 });
    expect(alice.editor.exec({ type: 'insertText', text: 'K' }).ok).toBe(true);
    ctx.converged();
    expect(text(bob.editor)).toContain('\nKTail');
    expect(ctx.aliceSeenByBob()).toEqual({ index: before, offset: 1 });
    expect(progressiveOpenPending(alice.editor.surface!)).toBe(true);
  } finally {
    await ctx.finishOpening();
  }
  const saved = await reopened(alice.editor);
  expect(saved).toBe(text(alice.editor));
  expect(await reopened(bob.editor)).toBe(saved);
}, 60_000);

// A TOC (§17.16.5.68) after the first layout. The end w:fldChar (CT_FldChar, §17.16.18)
// closes the field inside its last row, and that row ends with the page number '1'. The next
// w:p (CT_P, §17.3.1.22) holds only '1', and an empty w:p follows later.
const ROW_AT = BOOKMARK_AT + 1;
const SHORT_AT = ROW_AT + 1;
const EMPTY_AT = SHORT_AT + 3;
const LATE_TOC_BYTES = packageOf(
  paras(0, HELD_AT) +
    `<w:p><w:fldSimple w:instr='SYMBOL 74 \\f "Held Face"'><w:r><w:t>J</w:t></w:r></w:fldSimple></w:p>` +
    paras(HELD_AT + 1, BOOKMARK_AT) +
    '<w:p><w:r><w:fldChar w:fldCharType="begin"/><w:instrText> TOC \\o "1-1" </w:instrText>' +
    '<w:fldChar w:fldCharType="separate"/></w:r></w:p>' +
    '<w:p><w:pPr><w:pStyle w:val="TOC1"/></w:pPr><w:r><w:t>Introduction</w:t></w:r>' +
    '<w:r><w:ptab w:alignment="right" w:relativeTo="margin" w:leader="dot"/></w:r>' +
    '<w:r><w:t>1</w:t></w:r><w:r><w:fldChar w:fldCharType="end"/></w:r></w:p>' +
    '<w:p><w:bookmarkStart w:id="1" w:name="Short"/><w:r><w:t>1</w:t></w:r>' +
    '<w:bookmarkEnd w:id="1"/></w:p>' +
    paras(SHORT_AT + 1, EMPTY_AT) +
    '<w:p/>' +
    paras(EMPTY_AT + 1, EMPTY_AT + 6) +
    '<w:sectPr/>'
);

/** The serialized TOC row: generated content that no participant writes. */
const tocRow = (editor: Editor) => {
  const xml = serializeOoxmlPart(editor.surface!.session.part());
  const start = xml.lastIndexOf('<w:p ', xml.indexOf('<w:pStyle w:val="TOC1"/>'));
  return xml.slice(start, xml.indexOf('</w:p>', start) + '</w:p>'.length);
};

// A peer removes the caret paragraph past the first layout. The paragraph before it already
// ended with the same text, or the removed paragraph was empty, so its end alone does not
// show a join. The caret goes to the start of the next paragraph, as in an opened document.
// It does not go into the TOC row, where the next key would be refused.
test('a remote removal of a short or empty paragraph during opening is not taken for a join', async () => {
  const ctx = await openPair('navigation-opening-short-removal', LATE_TOC_BYTES);
  const { alice, bob, pair } = ctx;
  const row = tocRow(bob.editor);
  const next = 'Body ' + (SHORT_AT + 1);
  try {
    expect(laidOut(alice.editor, SHORT_AT)).toBe(false);
    expect(alice.editor.surface!.navigation.goToBookmark('Short')).toBe(true);
    expect(place(alice.editor)).toEqual({ index: SHORT_AT, offset: 0 });

    // Alice is offline while Bob removes her paragraph. Both reconnect.
    pair.pause();
    pair.alice.room.session.setTransportStatus('disconnected', 'transport-disconnected');
    bobRemoves(bob.editor, SHORT_AT, SHORT_AT + 1);
    ctx.flush();
    pair.alice.room.session.setTransportStatus('ready');
    pair.resume();
    ctx.converged();
    expect(progressiveOpenPending(alice.editor.surface!)).toBe(true);
    expect(text(alice.editor)).toContain('Introduction1\n' + next + '\n');
    expect(place(alice.editor)).toEqual({ index: SHORT_AT, offset: 0 });
    expect(ctx.aliceSeenByBob()).toEqual({ index: SHORT_AT, offset: 0 });

    // The next key lands at the start of the next paragraph, and the TOC row stays as it was.
    expect(alice.editor.exec({ type: 'insertText', text: 'K' }).ok).toBe(true);
    ctx.converged();
    expect(text(bob.editor)).toContain('Introduction1\nK' + next + '\n');
    expect(tocRow(alice.editor)).toBe(row);
    expect(tocRow(bob.editor)).toBe(row);
    expect(ctx.aliceSeenByBob()).toEqual({ index: SHORT_AT, offset: 1 });

    // Undo and redo of that key keep the caret in the same paragraph.
    expect(alice.editor.exec({ type: 'undo' }).ok).toBe(true);
    expect(place(alice.editor)).toEqual({ index: SHORT_AT, offset: 0 });
    ctx.converged();
    expect(alice.editor.exec({ type: 'redo' }).ok).toBe(true);
    expect(place(alice.editor)).toEqual({ index: SHORT_AT, offset: 1 });
    ctx.converged();

    // Bob's undo restores the short paragraph. Alice's key stays where she typed it.
    expect(bob.editor.exec({ type: 'undo' }).ok).toBe(true);
    ctx.converged();
    expect(text(alice.editor)).toContain('Introduction1\n1\nK' + next + '\n');
    expect(tocRow(alice.editor)).toBe(row);

    // An empty paragraph: Alice's caret is in it, and Bob removes it while Alice types
    // before the TOC. The caret goes to the start of the next paragraph.
    const after = 'Body ' + (EMPTY_AT + 1);
    caretAt(alice.editor, EMPTY_AT, 0);
    pair.pause();
    bobRemoves(bob.editor, EMPTY_AT, EMPTY_AT + 1);
    caretAt(alice.editor, 3, 0);
    expect(alice.editor.exec({ type: 'insertText', text: 'A' }).ok).toBe(true);
    caretAt(alice.editor, EMPTY_AT, 0);
    ctx.flush();
    pair.resume();
    ctx.converged();
    expect(text(alice.editor)).toContain('\nABody 3\n');
    expect(text(alice.editor)).toContain('\nBody ' + (EMPTY_AT - 1) + '\n' + after + '\n');
    expect(place(alice.editor)).toEqual({ index: EMPTY_AT, offset: 0 });
    expect(alice.editor.exec({ type: 'insertText', text: 'E' }).ok).toBe(true);
    ctx.converged();
    expect(text(bob.editor)).toContain('\nE' + after + '\n');
    expect(progressiveOpenPending(alice.editor.surface!)).toBe(true);
  } finally {
    await ctx.finishOpening();
  }
  expect(place(alice.editor)).toEqual({ index: EMPTY_AT, offset: 1 });
  expect(tocRow(alice.editor)).toBe(row);
  ctx.converged();
  const saved = await reopened(alice.editor);
  expect(saved).toBe(text(alice.editor));
  expect(await reopened(bob.editor)).toBe(saved);
}, 60_000);

// A w:tab (CT_Empty, ECMA-376 Part 1 §17.3.3.32) has no shared text character
// to carry the caret. Test both sides of the visible opening prefix.
for (const [first, edit, expected] of [
  [5, 1, 'AXlpha\t'],
  [62, 6, 'Alpha\tX'],
  [TARGET_AT + 5, 1, 'AXlpha\t'],
  [TARGET_AT + 6, 6, 'Alpha\tX'],
] as const) {
  test(`a reconnect keeps the caret before the joined tab at paragraph ${first}`, async () => {
    const body = BODY.replace(
      para('Body ' + first) + para('Body ' + (first + 1)),
      '<w:p><w:r><w:t>Alpha</w:t><w:tab/></w:r></w:p><w:p><w:r><w:tab/></w:r></w:p>'
    );
    const ctx = await openPair('navigation-reconnect-tabs-' + first, packageOf(body));
    const { alice, bob, pair } = ctx;
    try {
      expect(laidOut(alice.editor, first + 1)).toBe(first < HELD_AT);
      caretAt(alice.editor, first + 1, 0);
      expect(place(alice.editor)).toEqual({ index: first + 1, offset: 0 });
      pair.pause();
      caretAt(bob.editor, first, edit);
      expect(bob.editor.exec({ type: 'insertText', text: 'X' }).ok).toBe(true);
      const paragraphs = ids(bob.editor);
      bob.editor.surface!.setSelection({
        anchor: { paragraphId: paragraphs[first]!, offset: expected.length },
        head: { paragraphId: paragraphs[first + 1]!, offset: 0 },
      });
      expect(bob.editor.surface!.deleteSelection()).toBe(true);
      ctx.flush();
      pair.resume();
      ctx.converged();
      expect(text(alice.editor)).toContain('\n' + expected + '\t\nBody ' + (first + 2) + '\n');
      expect(place(alice.editor)).toEqual({ index: first, offset: 7 });
      expect(alice.editor.exec({ type: 'insertText', text: 'K' }).ok).toBe(true);
      ctx.converged();
      expect(text(bob.editor)).toContain('\n' + expected + 'K\t\nBody ' + (first + 2) + '\n');
      expect(ctx.aliceSeenByBob()).toEqual({ index: first, offset: 8 });
    } finally {
      await ctx.finishOpening();
    }
    expect(await reopened(alice.editor)).toBe(text(bob.editor));
  }, 60_000);
}

test('a deleted word does not move the caret back to a matching word', async () => {
  const body = BODY.replace(para('Body 5') + para('Body 6'), para('AlphaTail') + para('Tail'));
  const ctx = await openPair('navigation-delete-matching-end', packageOf(body));
  const { alice, bob } = ctx;
  try {
    caretAt(alice.editor, 6, 4);
    bobDeletes(ctx, 6, 7);
    expect(place(alice.editor)).toEqual({ index: 6, offset: 0 });
    expect(alice.editor.exec({ type: 'insertText', text: 'K' }).ok).toBe(true);
    ctx.converged();
    expect(text(bob.editor)).toContain('\nAlphaTail\nKBody 7\n');
  } finally {
    await ctx.finishOpening();
  }
  expect(await reopened(alice.editor)).toBe(text(bob.editor));
}, 60_000);

test('a deletion at the end of the first layout keeps typing in the next paragraph', async () => {
  const ctx = await openPair('navigation-delete-opening-boundary');
  const { alice, bob } = ctx;
  try {
    expect(laidOut(alice.editor, 63)).toBe(true);
    expect(laidOut(alice.editor, 64)).toBe(false);
    caretAt(alice.editor, 63, 0);
    bobDeletes(ctx, 63, 64);
    expect(place(alice.editor)).toEqual({ index: 63, offset: 0 });
    expect(alice.editor.exec({ type: 'insertText', text: 'K' }).ok).toBe(true);
    ctx.converged();
    expect(text(bob.editor)).toContain('\nBody 62\nKBody 64\n');
    expect(ctx.aliceSeenByBob()).toEqual({ index: 63, offset: 1 });
    expect(progressiveOpenPending(alice.editor.surface!)).toBe(true);
  } finally {
    await ctx.finishOpening();
  }
  expect(place(alice.editor)).toEqual({ index: 63, offset: 1 });
  expect(await reopened(alice.editor)).toBe(text(bob.editor));
}, 60_000);
