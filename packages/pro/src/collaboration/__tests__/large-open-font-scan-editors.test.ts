/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// A large open reads its later font families while its pages lay out. Two collaborating
// editors edit while one of them still lays out its opening: the edits converge, undo, and
// survive save and reopen, and the face of a late block is asked for before the opening ends.
// A deletion of the block a waiting slice cuts at, and of a late face's block, converges too.
import {
  expectWindowedPaint,
  testViewportHost,
} from '../../../../core/src/editor/__tests__/large-surface-cleanup.ts';
import { afterEach, expect, test } from 'bun:test';
import { GlobalRegistrator } from '@happy-dom/global-registrator';
import { createDocxEditor } from '@docx-editor.dev/core/editor';
import { documentOrder } from '../../../../core/src/layout/document-order.ts';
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

/**
 * About 1,100 characters of text. An opening slice lays out about 60,000 characters, so it
 * holds about 55 of these paragraphs, and a body of a few hundred has several slices.
 */
const SENTENCES = ' with a little ordinary sentence text to fill the body.'.repeat(20);
const plain = (index: number) => `<w:p><w:r><w:t>Paragraph ${index}${SENTENCES}</w:t></w:r></w:p>`;
/** A SYMBOL field (ECMA-376 Part 1 §17.16.5.61) whose `\f` switch names the font `face`. */
const symbolField = (face: string) =>
  `<w:p><w:fldSimple w:instr='SYMBOL 74 \\f "${face}"'><w:r><w:t>J</w:t></w:r></w:fldSimple></w:p>`;
const range = (from: number, to: number) =>
  Array.from({ length: to - from }, (_, index) => plain(from + index)).join('');
/** Body paragraphs, and the index of the late face's block, in the third slice after the mount. */
const PARAGRAPHS = 260;
const LATE_AT = 180;
const BODY =
  range(0, 100) +
  symbolField('Held Face') +
  range(101, LATE_AT) +
  symbolField('Late Face') +
  range(LATE_AT, PARAGRAPHS) +
  '<w:sectPr/>';

/**
 * About `length` characters of a custom XML part. With the body it passes the content size
 * (512 KiB) at which an open prepares in steps and lays out in slices. A part outside the body
 * costs no layout, so the test stays short.
 */
function filler(length: number): string {
  const lines: string[] = [];
  for (let line = 1, total = 0; total < length; line += 1) {
    const text = `<l>filler line ${line} carrying a little ordinary sentence text.</l>`;
    lines.push(text);
    total += text.length;
  }
  return `<filler>${lines.join('')}</filler>`;
}

async function until(check: () => boolean, timeoutMs = 60_000): Promise<void> {
  const start = Date.now();
  while (!check()) {
    if (Date.now() - start > timeoutMs) throw new Error('condition not reached in time');
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

/** Pause the opening at a known block so concurrent edits do not depend on host timing. */
function holdFontScan(face = 'Held Face') {
  const started = Promise.withResolvers<void>();
  const resume = Promise.withResolvers<void>();
  return {
    started: started.promise,
    release: resume.resolve,
    hold: async (families: readonly string[]) => {
      if (families.includes(face)) {
        started.resolve();
        await resume.promise;
      }
    },
  };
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
  const peers = await harness.pair(
    zipDocument(body, {
      overrides: '<Override PartName="/customXml/item1.xml" ContentType="application/xml"/>',
      extraXml: { 'customXml/item1.xml': filler(300 * 1024) },
    })
  );
  const asked: Asked[] = [];
  const containers: HTMLElement[] = [];
  const open = (peer: typeof peers.alice, index: number) => {
    peer.detach();
    // The font scan must still reach a w:fldSimple (CT_SimpleField,
    // §17.16.19) even when its page lies outside the paint window.
    const { container } = testViewportHost();
    containers.push(container);
    const editor: Editor = createDocxEditor({
      container,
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
  return { alice, bob, asked, converged, containers };
}

function bodyText(editor: Editor): string {
  return JSON.stringify(
    editor.surface!.session.part().root.children.find((child) => child.kind === 'body')
  );
}

test('edits during an opening font scan converge, undo, and survive reopen', async () => {
  // Bob opens first: a surface still opening refuses a deletion past the blocks it laid out.
  const scan = holdFontScan();
  const { alice, bob, asked, converged, containers } = await openPair(BODY, {
    bobFirst: true,
    hold: scan.hold,
  });

  try {
    // Alice still lays out her opening, with the late face not read yet.
    await scan.started;
    expect(progressiveOpenPending(alice.surface!)).toBe(true);
    expect(asked.some((entry) => entry.families.includes('Late Face'))).toBe(false);

    // Both type near the top, and Bob deletes a later paragraph that Alice's scan has not read.
    select(alice, 0, 0);
    expect(alice.exec({ type: 'insertText', text: 'Alice ' }).ok).toBe(true);
    select(bob, 1, 0);
    expect(bob.exec({ type: 'insertText', text: 'Bob ' }).ok).toBe(true);
    const later = bob.surface!.session.paragraphIds()[230]!;
    bob.surface!.setSelection({
      anchor: { paragraphId: later, offset: 0 },
      head: { paragraphId: bob.surface!.session.paragraphIds()[231]!, offset: 0 },
    });
    const count = bob.surface!.session.paragraphIds().length;
    expect(bob.surface!.deleteSelection()).toBe(true);
    expect(progressiveOpenPending(alice.surface!)).toBe(true);
    converged();
    expect(alice.surface!.session.paragraphIds()).toHaveLength(count - 1);
  } finally {
    scan.release();
  }

  // The opening ends. The slice before the late face's block asked for it, while later pages
  // were still to lay out: not only the read of the whole body at the end of the opening.
  await until(() => opened(alice) && opened(bob));
  for (const container of containers) expectWindowedPaint(container);
  const lateId = `"${alice.surface!.session.paragraphIds()[LATE_AT]!}"`;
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
}, 60_000);

test('deleting the cut of a waiting slice and a late face block converges and survives reopen', async () => {
  const heldAt = 100;
  const lateAt = LATE_AT + 1;
  const body =
    range(0, heldAt) +
    symbolField('Held Face') +
    range(heldAt, LATE_AT) +
    symbolField('Late Face') +
    range(LATE_AT, PARAGRAPHS) +
    '<w:sectPr/>';
  const scan = holdFontScan();
  const { alice, bob, asked, converged, containers } = await openPair(body, {
    bobFirst: true,
    hold: scan.hold,
  });
  try {
    await scan.started;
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
    scan.release();
    await until(() => opened(alice) && opened(bob));
    for (const container of containers) expectWindowedPaint(container);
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
    scan.release();
  }
}, 60_000);

// A later w:p (CT_P, ECMA-376 Part 1 §17.3.1.22) becomes editable before the
// opening asks for the face beyond it. The two waits fix the order of the edits.
test('a peer edits the paragraph on the new caret page before the next font arrives', async () => {
  const first = holdFontScan();
  const next = holdFontScan('Late Face');
  const { alice, bob, converged } = await openPair(BODY, {
    bobFirst: true,
    hold: async (families) => {
      await first.hold(families);
      await next.hold(families);
    },
  });
  const index = 145;
  try {
    await first.started;
    const surface = alice.surface!;
    const id = surface.session.paragraphIds()[index]!;
    expect(documentOrder(surface.layout())).not.toContain(id);
    select(alice, index, 0);
    expect(alice.exec({ type: 'insertText', text: 'Alice ' }).ok).toBe(true);
    first.release();
    await next.started;
    expect(progressiveOpenPending(surface)).toBe(true);
    const order = documentOrder(surface.layout());
    expect(order.at(-1)).toBe(id);
    select(bob, index, 6);
    expect(bob.exec({ type: 'insertText', text: 'Bob ' }).ok).toBe(true);
    expect(progressiveOpenPending(surface)).toBe(true);
    converged();
    expect(bodyText(alice)).toContain('Alice Bob Paragraph');
    expect(bob.exec({ type: 'undo' }).ok).toBe(true);
    converged();
    expect(bob.exec({ type: 'redo' }).ok).toBe(true);
    converged();
  } finally {
    first.release();
    next.release();
  }
  await until(() => opened(alice) && opened(bob));
  converged();
  expect(bodyText(bob)).toContain('Alice Bob Paragraph');
}, 60_000);
