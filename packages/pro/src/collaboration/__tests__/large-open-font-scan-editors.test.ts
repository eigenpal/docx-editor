/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// A large open reads its later font families while its pages lay out. Two collaborating
// editors edit while one of them still lays out its opening: the edits converge, undo, and
// survive save and reopen, and the face of a late block is asked for before the opening ends.
// A deletion of the block a waiting slice cuts at, and of a late face's block, converges too.
import { afterEach, expect, test } from 'bun:test';
import { GlobalRegistrator } from '@happy-dom/global-registrator';
import { createDocxEditor } from '@docx-editor.dev/core/editor';
import { bodyBlocksOf } from '../../../../core/src/editor/resolver-glyph-font-families.ts';
import {
  nextPrefixLimit,
  PROGRESSIVE_OPEN_FIRST_BLOCKS,
  progressiveOpenPending,
} from '../../../../core/src/editor/surface-progressive-open.ts';
import { collaborationModule } from '../collaboration-module.ts';
import { createPeerHarness, zipDocument } from './document-peer-support.ts';
import { packageFingerprint, saveReopenDigest } from './document-support.ts';

if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();
const harness = createPeerHarness('large-open-font-scan-room', { offlineEditing: true });
type Editor = ReturnType<typeof createDocxEditor>;
const editors: Editor[] = [];
afterEach(() => {
  for (const editor of editors.splice(0)) editor.destroy();
  harness.cleanup();
});

const plain = (index: number) =>
  `<w:p><w:r><w:t>Paragraph ${index} with a little ordinary sentence text to fill the body.</w:t></w:r></w:p>`;
/** A SYMBOL field (ECMA-376 Part 1 §17.16.5.61) whose `\f` switch names the font `face`. */
const symbolField = (face: string) =>
  `<w:p><w:fldSimple w:instr='SYMBOL 74 \\f "${face}"'><w:r><w:t>J</w:t></w:r></w:fldSimple></w:p>`;
const range = (from: number, to: number) =>
  Array.from({ length: to - from }, (_, index) => plain(from + index)).join('');
/** Past the content size at which an open prepares in steps and lays out in slices. */
const BODY = range(0, 3000) + symbolField('Late Face') + range(3000, 6000) + '<w:sectPr/>';

async function until(check: () => boolean, timeoutMs = 60_000): Promise<void> {
  const start = Date.now();
  while (!check()) {
    if (Date.now() - start > timeoutMs) throw new Error('condition not reached in time');
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

function select(editor: Editor, index: number, offset: number): void {
  const paragraphId = editor.surface!.session.paragraphIds()[index]!;
  editor.surface!.setSelection({
    anchor: { paragraphId, offset },
    head: { paragraphId, offset },
  });
}

/** One font request of Alice's: its families, and whether and how far her opening had laid out. */
type Asked = { families: readonly string[]; opening: boolean; pages: number };

const opened = (editor: Editor) =>
  editor.surface !== null && !progressiveOpenPending(editor.surface);

/**
 * Alice and Bob open `body` in collaborating editors. Alice's font resolver records each request
 * with how far her opening had laid out, and waits for `hold`. With `bobFirst`, Bob's
 * opening ends before Alice's begins.
 */
async function openPair(
  body: string,
  options: { hold?: (families: readonly string[]) => Promise<void>; bobFirst?: boolean } = {}
) {
  const peers = await harness.pair(zipDocument(body));
  const asked: Asked[] = [];
  const open = (peer: typeof peers.alice, index: number) => {
    peer.detach();
    const editor: Editor = createDocxEditor({
      container: document.createElement('div'),
      document: peer.room.document,
      modules: [collaborationModule({ session: peer.room.session })],
      ...(index === 0
        ? {
            fonts: async (request: { readonly families: readonly string[] }) => {
              const surface = editor.surface;
              asked.push({
                families: request.families,
                opening: surface !== null && progressiveOpenPending(surface),
                pages: surface?.state().pageCount ?? 0,
              });
              await options.hold?.(request.families);
              return undefined;
            },
          }
        : {}),
    });
    editors.push(editor);
    return editor;
  };
  let bob: Editor | undefined;
  if (options.bobFirst) {
    const first = open(peers.bob, 1);
    await until(() => opened(first));
    bob = first;
  }
  const alice = open(peers.alice, 0);
  bob ??= open(peers.bob, 1);
  const converged = () => {
    peers.alice.room.session.flushPendingJournals();
    peers.bob.room.session.flushPendingJournals();
    const left = alice.surface!.session.currentPackage();
    const right = bob.surface!.session.currentPackage();
    expect(packageFingerprint(right)).toBe(packageFingerprint(left));
    expect(saveReopenDigest(right)).toEqual(saveReopenDigest(left));
  };
  return { alice, bob, asked, converged };
}

function bodyText(editor: Editor): string {
  return JSON.stringify(
    editor.surface!.session.part().root.children.find((child) => child.kind === 'body')
  );
}

test('edits during an opening font scan converge, undo, and survive reopen', async () => {
  // Bob opens first: a surface still opening refuses a deletion past the blocks it laid out.
  const { alice, bob, asked, converged } = await openPair(BODY, { bobFirst: true });

  // Alice still lays out her opening, with the late face not read yet.
  await until(() => alice.surface !== null && progressiveOpenPending(alice.surface));
  expect(asked.some((entry) => entry.families.includes('Late Face'))).toBe(false);

  // Both type near the top, and Bob deletes a later paragraph that Alice's scan has not read.
  select(alice, 0, 0);
  expect(alice.exec({ type: 'insertText', text: 'Alice ' }).ok).toBe(true);
  select(bob, 1, 0);
  expect(bob.exec({ type: 'insertText', text: 'Bob ' }).ok).toBe(true);
  const later = bob.surface!.session.paragraphIds()[4500]!;
  bob.surface!.setSelection({
    anchor: { paragraphId: later, offset: 0 },
    head: { paragraphId: bob.surface!.session.paragraphIds()[4501]!, offset: 0 },
  });
  const count = bob.surface!.session.paragraphIds().length;
  expect(bob.surface!.deleteSelection()).toBe(true);
  expect(progressiveOpenPending(alice.surface!)).toBe(true);
  converged();
  expect(alice.surface!.session.paragraphIds()).toHaveLength(count - 1);

  // The opening ends. The slice before the late face's block asked for it, while later pages
  // were still to lay out: not only the read of the whole body at the end of the opening.
  await until(() => opened(alice) && opened(bob));
  const lateId = `"${alice.surface!.session.paragraphIds()[3000]!}"`;
  const latePage = alice
    .surface!.layout()
    .pages.findIndex((page) => JSON.stringify(page).includes(lateId));
  expect(latePage).toBeGreaterThan(0);
  const late = asked.filter((entry) => entry.families.includes('Late Face'));
  expect(late.some((entry) => entry.opening && entry.pages <= latePage)).toBe(true);
  converged();
  for (const editor of [alice, bob]) {
    expect(bodyText(editor)).toContain('Alice Paragraph 0');
    expect(bodyText(editor)).toContain('Bob Paragraph 1');
  }

  // Undo and redo on each side converge too.
  expect(bob.exec({ type: 'undo' }).ok).toBe(true);
  expect(alice.exec({ type: 'undo' }).ok).toBe(true);
  converged();
  expect(alice.exec({ type: 'redo' }).ok).toBe(true);
  converged();
}, 120_000);

test('deleting the cut of a waiting slice and a late face block converges and survives reopen', async () => {
  const heldAt = 1500;
  const lateAt = 3001;
  const body =
    range(0, heldAt) +
    symbolField('Held Face') +
    range(heldAt, 3000) +
    symbolField('Late Face') +
    range(3000, 6000) +
    '<w:sectPr/>';
  let release: () => void = () => undefined;
  const held = new Promise<void>((resolve) => (release = resolve));
  let holding = false;
  const { alice, bob, asked, converged } = await openPair(body, {
    bobFirst: true,
    hold: (families) => {
      if (!families.includes('Held Face')) return Promise.resolve();
      holding = true;
      return held;
    },
  });
  try {
    // Alice's slice that reads the held face's block waits for its answer.
    await until(() => holding);
    expect(progressiveOpenPending(alice.surface!)).toBe(true);
    // The steps depend on the content alone: the waiting slice cuts at the first step past the
    // held face's block.
    const blocks = bodyBlocksOf(alice.surface!.session);
    let cut = PROGRESSIVE_OPEN_FIRST_BLOCKS;
    while (cut <= heldAt) cut = nextPrefixLimit(cut, blocks.length, (index) => blocks[index]);
    expect(cut).toBeLessThan(lateAt);

    // Bob deletes from inside the paragraph before the cut to the start of the paragraph after
    // the late face: the cut block and the late face's block are gone when the slice goes on.
    const ids = bob.surface!.session.paragraphIds();
    const removed = [ids[cut]!, ids[lateAt]!];
    bob.surface!.setSelection({
      anchor: { paragraphId: ids[cut - 2]!, offset: 5 },
      head: { paragraphId: ids[lateAt + 1]!, offset: 0 },
    });
    expect(bob.surface!.deleteSelection()).toBe(true);
    converged();
    for (const id of removed) expect(alice.surface!.session.paragraphIds()).not.toContain(id);
    expect(progressiveOpenPending(alice.surface!)).toBe(true);

    // The slice goes on over the shorter body, and the opening ends.
    release();
    await until(() => opened(alice) && opened(bob));
    converged();
    for (const editor of [alice, bob]) {
      expect(bodyText(editor)).not.toContain('Late Face');
      expect(bodyText(editor)).toContain(`Paragraph ${lateAt}`);
    }
    // The deleted late face is never asked for.
    expect(asked.some((entry) => entry.families.includes('Late Face'))).toBe(false);

    // Bob undoes the deletion and both editors converge on the restored body.
    expect(bob.exec({ type: 'undo' }).ok).toBe(true);
    converged();
    expect(bodyText(alice)).toContain('Late Face');
    expect(alice.exec({ type: 'insertText', text: 'Alice ' }).ok).toBe(true);
    converged();
  } finally {
    release();
  }
}, 120_000);
