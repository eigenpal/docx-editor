/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// Alice types or deletes over a range of plain w:p (CT_P, ECMA-376 Part 1 §17.3.1.22) that her
// opening has not laid out yet, while Bob edits inside that range. Her editor plans the edit
// from the store order without laying out the rest of the body. The editors converge, undo and
// redo converge, and the result survives save and reopen.
import { afterEach, expect, test } from 'bun:test';
import { GlobalRegistrator } from '@happy-dom/global-registrator';
import { createDocxEditor } from '@docx-editor.dev/core/editor';
import { documentOrder } from '../../../../core/src/layout/document-order.ts';
import { progressiveOpenPending } from '../../../../core/src/editor/surface-progressive-open.ts';
import { collaborationModule } from '../collaboration-module.ts';
import { reviewModule } from '../../review/review-module.ts';
import { createPeerHarness, zipDocument } from './document-peer-support.ts';
import { packageFingerprint, saveReopenDigest } from './document-support.ts';

if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();
const harness = createPeerHarness('progressive-range-edit-room', { offlineEditing: true });
type Editor = ReturnType<typeof createDocxEditor>;
const editors: Editor[] = [];
afterEach(async () => {
  for (const editor of editors.splice(0)) editor.destroy();
  harness.cleanup();
  // The editors' containers are not in the document, so the DOM selection keeps a range in a
  // destroyed editor's pages, and with it every painted page, into the next test.
  document.getSelection()?.removeAllRanges();
  // End the job: until then, WeakRef targets (ECMA-262 AddToKeptObjects) and queued timers of
  // the destroyed editors still hold them, and a collection keeps about 1 GiB.
  await new Promise((resolve) => setTimeout(resolve, 10));
  // Each test leaves about 1 GiB of destroyed editors. Without a collection here the heap grew
  // to 3.8 GiB over three tests before the engine collected it.
  Bun.gc(true);
});

const SENTENCES = ' with a little ordinary sentence text to fill the body.'.repeat(20);
const plain = (index: number) => `<w:p><w:r><w:t>Paragraph ${index}${SENTENCES}</w:t></w:r></w:p>`;
/** A SYMBOL field (§17.16.5.61) whose font request holds Alice's opening. */
const symbolField = (face: string) =>
  `<w:p><w:fldSimple w:instr='SYMBOL 74 \\f "${face}"'><w:r><w:t>J</w:t></w:r></w:fldSimple></w:p>`;
const range = (from: number, to: number) =>
  Array.from({ length: to - from }, (_, index) => plain(from + index)).join('');
const HELD_AT = 100;
const BODY = range(0, HELD_AT) + symbolField('Held Face') + range(HELD_AT + 1, 260) + '<w:sectPr/>';
/** The range Alice edits: past the field, and past her laid-out prefix. */
const FROM = 140;
const TO = 250;

/** A large custom XML part makes the open prepare in steps and lay out in slices. */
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

/** With `review`, the editors keep the All Markup view, which shows every revision. */
async function openPair(review = false) {
  const started = Promise.withResolvers<void>();
  const resume = Promise.withResolvers<void>();
  const peers = await harness.pair(
    zipDocument(BODY, {
      overrides: '<Override PartName="/customXml/item1.xml" ContentType="application/xml"/>',
      extraXml: { 'customXml/item1.xml': filler(300 * 1024) },
    })
  );
  const open = (peer: typeof peers.alice, hold: boolean) => {
    peer.detach();
    const editor: Editor = createDocxEditor({
      container: document.createElement('div'),
      document: peer.room.document,
      author: hold ? 'Alice' : 'Bob',
      modules: [
        ...(review ? [reviewModule()] : []),
        collaborationModule({ session: peer.room.session }),
      ],
      ...(hold
        ? {
            fonts: async (request: { readonly families: readonly string[] }) => {
              if (request.families.includes('Held Face')) {
                started.resolve();
                await resume.promise;
              }
              return undefined;
            },
          }
        : {}),
    });
    editors.push(editor);
    return editor;
  };
  const bob = open(peers.bob, false);
  await until(() => bob.surface !== null && !progressiveOpenPending(bob.surface));
  const alice = open(peers.alice, true);
  await started.promise;
  const converged = () => {
    peers.alice.room.session.flushPendingJournals();
    peers.bob.room.session.flushPendingJournals();
    const left = alice.surface!.session.currentPackage();
    const right = bob.surface!.session.currentPackage();
    expect(packageFingerprint(right)).toBe(packageFingerprint(left));
    expect(saveReopenDigest(right)).toEqual(saveReopenDigest(left));
  };
  return { alice, bob, converged, release: resume.resolve, peers };
}

for (const edit of ['type', 'backspace'] as const) {
  test(`a ${edit} over a range past the opening prefix converges with a peer edit inside it`, async () => {
    const { alice, bob, converged, release, peers } = await openPair();
    try {
      const surface = alice.surface!;
      expect(progressiveOpenPending(surface)).toBe(true);
      const ids = surface.session.paragraphIds();
      const laidOut = new Set(documentOrder(surface.layout()));
      expect(laidOut.has(ids[FROM]!)).toBe(false);
      const count = ids.length;

      // Bob types inside the range first, and Alice receives it.
      const inside = bob.surface!.session.paragraphIds()[200]!;
      bob.surface!.setSelection({
        anchor: { paragraphId: inside, offset: 0 },
        head: { paragraphId: inside, offset: 0 },
      });
      bob.surface!.type('Bob ');
      converged();

      // Then both edit at once: Alice over the range, Bob inside it again.
      peers.pause();
      surface.setSelection({
        anchor: { paragraphId: ids[TO]!, offset: 4 },
        head: { paragraphId: ids[FROM]!, offset: 3 },
      });
      if (edit === 'type') surface.type('X');
      else surface.deleteBackward();
      // The edit did not lay out the rest of the body.
      expect(progressiveOpenPending(surface)).toBe(true);
      const text = surface.session.bodyText().split('\n');
      if (edit === 'type') {
        expect(surface.session.paragraphIds()).toHaveLength(count - (TO - FROM));
        expect(text[FROM]).toBe(`ParXgraph ${TO}${SENTENCES}`);
      } else {
        // Removal keeps the first and last paragraphs apart.
        expect(surface.session.paragraphIds()).toHaveLength(count - (TO - FROM - 1));
        expect(text[FROM]).toBe('Par');
        expect(text[FROM + 1]).toBe(`graph ${TO}${SENTENCES}`);
      }
      const late = bob.surface!.session.paragraphIds()[180]!;
      bob.surface!.setSelection({
        anchor: { paragraphId: late, offset: 0 },
        head: { paragraphId: late, offset: 0 },
      });
      bob.surface!.type('Late ');
      peers.resume();
      converged();

      expect(alice.exec({ type: 'undo' }).ok).toBe(true);
      converged();
      expect(alice.exec({ type: 'redo' }).ok).toBe(true);
      converged();
    } finally {
      release();
    }
    await until(
      () =>
        alice.surface !== null &&
        !progressiveOpenPending(alice.surface) &&
        bob.surface !== null &&
        !progressiveOpenPending(bob.surface)
    );
    converged();
  }, 60_000);
}

// A collapsed caret in a plain w:p past Alice's prefix edits its model text without laying out
// the rest of the body, while Bob types at the start of the same w:p.
const CARET_EDITS = {
  type: `ParXagraph ${FROM}`,
  backspace: `Paagraph ${FROM}`,
  delete: `Pargraph ${FROM}`,
} as const;
for (const [edit, expected] of Object.entries(CARET_EDITS)) {
  test(`a caret ${edit} past the opening prefix converges with a peer edit in its paragraph`, async () => {
    const { alice, bob, converged, release, peers } = await openPair();
    try {
      const surface = alice.surface!;
      const id = surface.session.paragraphIds()[FROM]!;
      expect(new Set(documentOrder(surface.layout())).has(id)).toBe(false);
      peers.pause();
      surface.setSelection({
        anchor: { paragraphId: id, offset: 3 },
        head: { paragraphId: id, offset: 3 },
      });
      if (edit === 'type') surface.type('X');
      else if (edit === 'backspace') surface.deleteBackward();
      else surface.deleteForward();
      expect(progressiveOpenPending(surface)).toBe(true);
      expect(surface.session.bodyText().split('\n')[FROM]).toBe(`${expected}${SENTENCES}`);
      bob.surface!.setSelection({
        anchor: { paragraphId: id, offset: 0 },
        head: { paragraphId: id, offset: 0 },
      });
      bob.surface!.type('Bob ');
      peers.resume();
      converged();
      expect(surface.session.bodyText().split('\n')[FROM]).toBe(`Bob ${expected}${SENTENCES}`);
      expect(alice.exec({ type: 'undo' }).ok).toBe(true);
      converged();
      expect(surface.session.bodyText().split('\n')[FROM]).toBe(
        `Bob Paragraph ${FROM}${SENTENCES}`
      );
      expect(alice.exec({ type: 'redo' }).ok).toBe(true);
      converged();
    } finally {
      release();
    }
  }, 60_000);
}

// Suggesting keystrokes at a caret past Alice's prefix: the first one writes w:ins or w:del
// (§17.13.5.18, §17.13.5.14), and the later ones read that tracked text from the model without
// laying out the rest of the body, while Bob types at the start of the same w:p.
test('repeated Suggesting keystrokes past the opening prefix converge with a peer edit', async () => {
  const { alice, bob, converged, release, peers } = await openPair(true);
  try {
    const surface = alice.surface!;
    surface.setEditingMode('suggest');
    const id = surface.session.paragraphIds()[FROM]!;
    expect(new Set(documentOrder(surface.layout())).has(id)).toBe(false);
    peers.pause();
    const caret = { paragraphId: id, offset: 9 };
    surface.setSelection({ anchor: caret, head: caret });
    surface.type('X');
    surface.type('Y');
    surface.deleteBackward();
    surface.deleteBackward();
    surface.deleteBackward();
    surface.deleteForward();
    surface.type('Z');
    surface.flushPendingInput();
    expect(progressiveOpenPending(surface)).toBe(true);
    const row = () => surface.session.bodyText().split('\n')[FROM]!;
    // X and Y were Alice's own insertions, so Backspace removes them. The struck "ph" and " "
    // stay in the model text, and Z goes past the deletion.
    expect(row()).toBe(`ParagraphZ ${FROM}${SENTENCES}`);
    bob.surface!.setSelection({
      anchor: { paragraphId: id, offset: 0 },
      head: { paragraphId: id, offset: 0 },
    });
    bob.surface!.type('Bob ');
    peers.resume();
    converged();
    expect(row()).toBe(`Bob ParagraphZ ${FROM}${SENTENCES}`);
    for (let step = 0; step < 6; step += 1) alice.exec({ type: 'undo' });
    converged();
    expect(row()).toBe(`Bob Paragraph ${FROM}${SENTENCES}`);
    for (let step = 0; step < 6; step += 1) alice.exec({ type: 'redo' });
    converged();
    expect(row()).toBe(`Bob ParagraphZ ${FROM}${SENTENCES}`);
  } finally {
    release();
  }
}, 60_000);

// Left needs the destination paragraph even while a later font is pending.
test('a concurrent edit preserves the character selected after two Left keys during opening', async () => {
  const { alice, bob, converged, release, peers } = await openPair();
  try {
    const surface = alice.surface!;
    const id = surface.session.paragraphIds()[FROM]!;
    const caret = { paragraphId: id, offset: 6 };
    const start = { paragraphId: id, offset: 0 };
    const row = () => surface.session.bodyText().split('\n')[FROM];
    surface.setSelection({ anchor: caret, head: caret });
    expect(documentOrder(surface.layout())).not.toContain(id);
    expect(progressiveOpenPending(surface)).toBe(true);
    peers.pause();
    surface.navigate('left');
    surface.navigate('left');
    expect(progressiveOpenPending(surface)).toBe(true);
    expect(documentOrder(surface.layout())).toContain(id);
    expect(surface.state().selection.head).toEqual({ paragraphId: id, offset: 4 });
    surface.deleteBackward();
    expect(row()).toBe(`Pargraph ${FROM}${SENTENCES}`);
    bob.surface!.setSelection({ anchor: start, head: start });
    bob.surface!.type('Bob ');
    peers.resume();
    converged();
    expect(row()).toBe(`Bob Pargraph ${FROM}${SENTENCES}`);
    // A public selection read first carries the caret over the peer's insertion.
    expect(alice.getSelectionRange()).not.toBeNull();
    expect(surface.state().selection.head).toEqual({ paragraphId: id, offset: 7 });
    expect(alice.exec({ type: 'undo' }).ok).toBe(true);
    converged();
    expect(row()).toBe(`Bob Paragraph ${FROM}${SENTENCES}`);
    expect(alice.exec({ type: 'redo' }).ok).toBe(true);
    converged();
    expect(row()).toBe(`Bob Pargraph ${FROM}${SENTENCES}`);
  } finally {
    release();
  }
}, 60_000);
