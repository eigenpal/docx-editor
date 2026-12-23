/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// Bob removes a paragraph that a range of Alice names, while her editor still opens the document
// in parts. Her next key must not replace a range that she did not select. ECMA-376 Part 1:
// w:body (CT_Body, §17.2.2), w:p (CT_P, §17.3.1.22). The held SYMBOL font (§17.16.5.61) keeps
// her opening pending. The in-process relay carries the edits of two real sessions.
import { afterEach, expect, spyOn, test } from 'bun:test';
import { GlobalRegistrator } from '@happy-dom/global-registrator';
import { createDocxEditor } from '@docx-editor.dev/core/editor';
import {
  completeProgressiveOpen,
  progressiveOpenPending,
} from '../../../../core/src/editor/surface-progressive-open.ts';
import { reviewModule } from '../../review/review-module.ts';
import { collaborationModule } from '../collaboration-module.ts';
import { createPeerHarness, zipDocument, type Peer } from './document-peer-support.ts';
import { packageFingerprint, saveReopenDigest } from './document-support.ts';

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

const HELD_AT = 70;
const para = (text: string) => `<w:p><w:r><w:t>${text}</w:t></w:r></w:p>`;
const BYTES = zipDocument(
  Array.from({ length: 140 }, (_, i) =>
    i === HELD_AT
      ? `<w:p><w:fldSimple w:instr='SYMBOL 74 \\f "Held Face"'><w:r><w:t>J</w:t></w:r></w:fldSimple></w:p>`
      : para('Body ' + i)
  ).join('') + '<w:sectPr/>',
  {
    overrides: '<Override PartName="/customXml/item1.xml" ContentType="application/xml"/>',
    // Outside the body: the package passes the content size that opens in parts.
    extraXml: {
      'customXml/item1.xml': `<filler>${'<l>filler line with a little ordinary sentence text.</l>'.repeat(11_000)}</filler>`,
    },
  }
);

async function until(check: () => boolean): Promise<void> {
  const start = Date.now();
  while (!check()) {
    if (Date.now() - start > 30_000) throw new Error('condition not reached in time');
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}
const at = (paragraphId: string, offset: number) => ({ paragraphId, offset });
const ids = (editor: Editor) => editor.surface!.session.paragraphIds();
const lines = (editor: Editor) =>
  (editor.surface!.session.storyText({ kind: 'body' }) ?? '').split('\n');

/** Bob has every page. Alice's opening waits for the held font. */
async function openPair(name: string, review = false) {
  const harness = createPeerHarness(name, { offlineEditing: true });
  harnesses.push(harness);
  const pair = await harness.pair(BYTES);
  const started = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const mount = (peer: Peer, hold: boolean) => {
    peer.detach();
    const container = document.body.appendChild(document.createElement('div'));
    containers.push(container);
    const editor = createDocxEditor({
      container,
      document: peer.room.document,
      modules: [
        ...(review ? [reviewModule()] : []),
        collaborationModule({ session: peer.room.session }),
      ],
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
    return editor;
  };
  const bob = mount(pair.bob, false);
  await until(() => bob.surface !== null && !progressiveOpenPending(bob.surface));
  const alice = mount(pair.alice, true);
  await started.promise;
  alice.focus();
  const converged = () => {
    pair.alice.room.session.flushPendingJournals();
    pair.bob.room.session.flushPendingJournals();
    const left = alice.surface!.session.currentPackage();
    const right = bob.surface!.session.currentPackage();
    expect(packageFingerprint(right)).toBe(packageFingerprint(left));
    expect(saveReopenDigest(right)).toEqual(saveReopenDigest(left));
    expect(lines(bob)).toEqual(lines(alice));
  };
  /** Bob removes the blocks from `from` up to `to`. */
  const bobRemoves = (from: number, to: number) => {
    const ops = ids(bob)
      .slice(from, to)
      .map((blockId) => ({ op: 'deleteBlock' as const, blockId }));
    expect(bob.surface!.applyAutomationOps(() => ops).committed).toBe(true);
    converged();
  };
  /** Bob replaces every paragraph. The split moves the text to a new one, the only one that stays. */
  const bobReplacesAll = () => {
    const old = ids(bob);
    expect(
      bob.surface!.applyAutomationOps(() => [
        { op: 'splitParagraph', paragraphId: old[0]!, offset: 0 },
        ...old.map((blockId) => ({ op: 'deleteBlock' as const, blockId })),
      ]).committed
    ).toBe(true);
    converged();
    expect(lines(alice)).toEqual(['Body 0']);
  };
  const session = pair.alice.room.session;
  return { alice, bob, session, converged, bobRemoves, bobReplacesAll };
}

/** Alice's edit, with each finished prefix of her opening on the screen first. */
function edit(alice: Editor, run: () => void): number {
  const surface = alice.surface!;
  let time = performance.now();
  let last = surface.publishedLayout();
  let shown = 0;
  const clock = spyOn(performance, 'now').mockImplementation(() => {
    const layout = surface.publishedLayout();
    if (layout !== last && progressiveOpenPending(surface)) shown += 1;
    last = layout;
    return (time += 1000);
  });
  try {
    run();
    completeProgressiveOpen(surface);
  } finally {
    clock.mockRestore();
  }
  return shown;
}
const press = (editor: Editor, data: string) => {
  editor
    .surface!.hostElement()
    .querySelector('.docx-pages')!
    .dispatchEvent(
      new InputEvent('beforeinput', {
        inputType: 'insertText',
        data,
        bubbles: true,
        cancelable: true,
      })
    );
  editor.surface!.flushPendingInput();
};
async function reopened(editor: Editor): Promise<string[]> {
  const container = document.body.appendChild(document.createElement('div'));
  containers.push(container);
  const document_ = new Uint8Array((await editor.save()) as ArrayBuffer);
  const copy = createDocxEditor({ container, document: document_, fonts: [] });
  editors.push(copy);
  await until(() => copy.surface !== null);
  completeProgressiveOpen(copy.surface!);
  return lines(copy);
}

for (const by of ['command', 'keyboard'] as const)
  test(`a kept range is refused after a peer removes its end, and ${by} text goes to the caret`, async () => {
    const { alice, bob, converged, bobRemoves } = await openPair('stale-range-' + by);
    const aliceIds = ids(alice);
    const kept = { anchor: at(aliceIds[118]!, 1), head: at(aliceIds[120]!, 2) };
    expect(alice.exec({ type: 'setSelection', range: kept }).ok).toBe(true);
    const caret = { anchor: at(aliceIds[2]!, 0), head: at(aliceIds[2]!, 0) };
    alice.surface!.setSelection(caret);
    bobRemoves(120, 121);
    const before = lines(alice);
    expect(before).toHaveLength(139);

    expect(alice.exec({ type: 'setSelection', range: kept })).toEqual({
      ok: false,
      code: 'notFound',
      reason: 'the paragraph was not found',
    });
    expect(progressiveOpenPending(alice.surface!)).toBe(true);
    const shown = edit(alice, () =>
      by === 'command' ? void alice.exec({ type: 'insertText', text: 'Q' }) : press(alice, 'Q')
    );
    expect(shown).toBeGreaterThan(0);
    const after = before.map((line, at) => (at === 2 ? 'QBody 2' : line));
    expect(lines(alice)).toEqual(after);
    converged();
    expect(await reopened(alice)).toEqual(after);
    expect(await reopened(bob)).toEqual(after);
    // Alice's undo takes back her key alone. Bob's removal stays.
    expect(alice.exec({ type: 'undo' }).ok).toBe(true);
    converged();
    expect(lines(bob)).toEqual(before);
    expect(alice.exec({ type: 'redo' }).ok).toBe(true);
    converged();
    expect(lines(bob)).toEqual(after);
  }, 30_000);

for (const removed of ['head', 'anchor'] as const)
  test(`a peer that removes the ${removed} of a live range leaves a range beside it`, async () => {
    const { alice, bob, converged, bobRemoves } = await openPair('live-range-' + removed);
    const aliceIds = ids(alice);
    const range = { anchor: at(aliceIds[118]!, 1), head: at(aliceIds[120]!, 2) };
    expect(alice.exec({ type: 'setSelection', range }).ok).toBe(true);
    const gone = removed === 'head' ? 120 : 118;
    bobRemoves(gone, gone + 1);
    const before = lines(alice);
    const shown = edit(alice, () => press(alice, 'Q'));
    expect(shown).toBeGreaterThan(0);
    // The end moves to the start of the paragraph after the removed one.
    const after =
      removed === 'head'
        ? [...before.slice(0, 118), 'BQBody 121', ...before.slice(121)]
        : [...before.slice(0, 118), 'Qdy 120', ...before.slice(120)];
    expect(lines(alice)).toEqual(after);
    converged();
    expect(await reopened(bob)).toEqual(after);
  }, 30_000);

test('a peer edit elsewhere does not give a missing end a place', async () => {
  const { alice, bob, converged, bobRemoves } = await openPair('stale-range-elsewhere');
  const range = { anchor: at(ids(alice)[90]!, 1), head: at('missing', 1) };
  alice.surface!.setSelection(range);
  bobRemoves(130, 131);
  const before = lines(alice);
  const shown = edit(alice, () => press(alice, 'Q'));
  expect(shown).toBeGreaterThan(0);
  expect(alice.surface!.state().selection).toEqual(range);
  expect(lines(alice)).toEqual(before);
  converged();
  expect(lines(bob)).toEqual(before);
}, 30_000);

// An end finds its place by the text near it from offset 4 on. No end may take a place in the new body
// while the other end does not.
for (const [from, to, start, end] of [
  [118, 120, 2, 4],
  [120, 118, 2, 4],
  [120, 118, 4, 2],
  [118, 120, 4, 6],
  [2, 120, 2, 4],
  [120, 120, 2, 4],
  [120, 120, 4, 4],
  [120, 120, 3, 3],
] as const)
  test(`a selection from ${from}:${start} to ${to}:${end} becomes a caret when a peer replaces every paragraph`, async () => {
    const { alice, bob, converged, bobReplacesAll } = await openPair(
      `stale-new-body-${from}-${to}-${start}-${end}`
    );
    const range = { anchor: at(ids(alice)[from]!, start), head: at(ids(alice)[to]!, end) };
    expect(alice.exec({ type: 'setSelection', range }).ok).toBe(true);
    bobReplacesAll();
    // Nobody selected the new text, so the key replaces none of it.
    edit(alice, () => press(alice, 'Q'));
    expect(lines(alice)).toEqual(['QBody 0']);
    converged();
    expect(await reopened(alice)).toEqual(['QBody 0']);
    expect(await reopened(bob)).toEqual(['QBody 0']);
    expect(alice.exec({ type: 'undo' }).ok).toBe(true);
    converged();
    expect(lines(bob)).toEqual(['Body 0']);
  }, 30_000);

// A local commit that no page shows yet leaves no text to place an end by. If the session carried
// no selection either, the ends stay as they are. The key is refused, and no text is lost.
for (const removed of ['the head', 'every paragraph'] as const)
  test(`without a carried selection, a peer that removes ${removed} leaves the ends, and text is refused`, async () => {
    const pair = await openPair('stale-no-carry-' + removed.replace(' ', '-'));
    const { alice, bob, session, converged } = pair;
    const carry = spyOn(session, 'remoteSelectionMove').mockReturnValue(null);
    const aliceIds = ids(alice);
    const range = { anchor: at(aliceIds[118]!, 1), head: at(aliceIds[120]!, 2) };
    expect(alice.exec({ type: 'setSelection', range }).ok).toBe(true);
    alice.surface!.session.applyTreeOps([{ op: 'deleteBlock', blockId: aliceIds[130]! }]);
    if (removed === 'the head') pair.bobRemoves(120, 121);
    else pair.bobReplacesAll();
    const before = lines(alice);
    edit(alice, () => press(alice, 'Q'));
    expect(carry).toHaveBeenCalled();
    expect(alice.surface!.state().selection).toEqual(range);
    expect(alice.surface!.state().lastRejection).not.toBeNull();
    expect(lines(alice)).toEqual(before);
    converged();
    expect(await reopened(alice)).toEqual(before);
    expect(await reopened(bob)).toEqual(before);
  }, 30_000);

// A comment draft pins its range (commentRangeStart and commentRangeEnd, CT_MarkupRange,
// §§17.13.4.4 and 17.13.4.3). Nobody selected the new text, so the pin covers none of it.
for (const [start, end] of [
  [2, 4],
  [4, 6],
] as const)
  test(`a comment draft from ${start} to ${end} is refused after a peer replaces every paragraph`, async () => {
    const pair = await openPair(`stale-draft-${start}-${end}`, true);
    const { alice, bob, converged } = pair;
    const range = { anchor: at(ids(alice)[118]!, start), head: at(ids(alice)[120]!, end) };
    expect(alice.exec({ type: 'setSelection', range }).ok).toBe(true);
    const pin = alice.retainSelection()!;
    pair.bobReplacesAll();
    edit(alice, () => {});
    const first = at(ids(alice)[0]!, 0);
    expect(alice.surface!.retainedSelection()).toEqual({ anchor: first, head: first });
    const comment = { type: 'addComment', text: 'Note', author: 'Ada' } as const;
    expect(alice.exec(comment)).toEqual({
      ok: false,
      code: 'invalidArgs',
      reason: 'a comment needs a selected range',
    });
    alice.releaseSelection(pin);
    converged();
    for (const editor of [alice, bob]) {
      expect(await reopened(editor)).toEqual(['Body 0']);
      expect(editor.surface!.session.currentPackage().parts.has('/word/comments.xml')).toBe(false);
    }
  }, 30_000);
