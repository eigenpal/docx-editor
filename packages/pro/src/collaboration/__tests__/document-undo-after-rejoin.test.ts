/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// A peer joins two paragraphs (w:p, CT_P, ECMA-376 Part 1 §17.3.1.22), a collaborator types in
// the joined text, and the peer undoes the join: the typed text shows again as text that
// follows a move. Then the peer types `Z` over a range across paragraphs, which deletes the
// range and joins its edge paragraphs, the collaborator types in the joined result, and the
// peer undoes again. Each typed character goes back with the character it was typed after, in
// both client orders, for a late joiner, and in a saved copy. Backspace or Delete over a range
// from inside a paragraph keeps the edge paragraphs apart (#2400), so typing over is the
// gesture that joins.

import { afterEach, describe, expect, setSystemTime, test } from 'bun:test';
import { GlobalRegistrator } from '@happy-dom/global-registrator';
import { createDocxEditor } from '@docx-editor.dev/core/editor';
import { writeOoxmlPackage, type OoxmlPackage } from '@docx-editor.dev/core/store';
import { collaborationModule } from '../collaboration-module.ts';
import { createPeerHarness, nodeText, walk, zipDocument } from './document-peer-support.ts';
import { loadPackage, packageFingerprint } from './document-support.ts';

if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();
type Editor = ReturnType<typeof createDocxEditor>;

let now = 1_800_000_000_000;
/** Move past the shared undo manager's capture window, so the next edit is its own step. */
function later(): void {
  now += 2_000;
  setSystemTime(new Date(now));
}

const p = (text: string) => `<w:p><w:r><w:t xml:space="preserve">${text}</w:t></w:r></w:p>`;

/** The text of each paragraph of the main story. */
function texts(pkg: OoxmlPackage): string[] {
  const found: string[] = [];
  walk(pkg.parts.get(pkg.mainDocumentPart)!.root, (node) => {
    if (node.kind === 'paragraph') found.push(nodeText(node));
  });
  return found;
}

for (const order of [
  { alice: 1, bob: 2 },
  { alice: 2, bob: 1 },
]) {
  describe(`client ids alice ${order.alice}, bob ${order.bob}`, () => {
    const harness = createPeerHarness(
      `undo-after-rejoin-${order.alice}`,
      { offlineEditing: true },
      order
    );
    const editors: Editor[] = [];
    afterEach(() => {
      for (const editor of editors.splice(0)) editor.destroy();
      harness.cleanup();
      setSystemTime();
    });

    async function peers() {
      const pair = await harness.pair(
        zipDocument(`${p('Alpha') + p('Inside') + p('Omega')}<w:sectPr/>`)
      );
      const [alice, bob] = [pair.alice, pair.bob].map((peer) => {
        peer.detach();
        const editor = createDocxEditor({
          container: document.createElement('div'),
          document: peer.room.document,
          modules: [collaborationModule({ session: peer.room.session })],
        });
        editors.push(editor);
        return editor;
      }) as [Editor, Editor];
      const flush = () => {
        pair.alice.room.session.flushPendingJournals();
        pair.bob.room.session.flushPendingJournals();
      };
      /** Both replicas hold the same package, with these paragraphs. */
      const expectBoth = (expected: string[]) => {
        flush();
        expect(packageFingerprint(alice.surface!.session.currentPackage())).toBe(
          packageFingerprint(bob.surface!.session.currentPackage())
        );
        expect(texts(alice.surface!.session.currentPackage())).toEqual(expected);
      };
      /** A late joiner and a saved copy read the same paragraphs. */
      const expectKept = async (expected: string[]) => {
        const carol = await harness.join(pair.bob, 'carol');
        expect(texts(harness.packageOf(carol))).toEqual(expected);
        const saved = writeOoxmlPackage(alice.surface!.session.currentPackage());
        expect(texts(loadPackage(saved))).toEqual(expected);
      };
      const select = (editor: Editor, from: [number, number], to = from) => {
        const ids = editor.surface!.session.paragraphIds();
        editor.surface!.setSelection({
          anchor: { paragraphId: ids[from[0]]!, offset: from[1] },
          head: { paragraphId: ids[to[0]]!, offset: to[1] },
        });
      };
      /** Bob joins the last paragraph into the one before it, Alice types, Bob undoes. */
      const joinTypeUndo = (at: number, char: string, expected: string[]) => {
        later();
        select(bob, [2, 0]);
        bob.surface!.deleteBackward();
        later();
        select(alice, [1, at]);
        alice.surface!.type(char);
        later();
        expect(bob.exec({ type: 'undo' }).ok).toBe(true);
        expectBoth(expected);
      };
      return { pair, alice, bob, flush, expectBoth, expectKept, select, joinTypeUndo };
    }

    test('typing after the joined text goes back with it after a second undo', async () => {
      const { alice, bob, expectBoth, expectKept, select, joinTypeUndo } = await peers();
      joinTypeUndo(11, '!', ['Alpha', 'Inside', 'Omega!']);
      later();
      select(bob, [0, 2], [2, 1]);
      bob.surface!.type('Z');
      expectBoth(['AlZmega!']);
      later();
      select(alice, [0, 8]);
      alice.surface!.type('X');
      expectBoth(['AlZmega!X']);
      later();
      expect(bob.exec({ type: 'undo' }).ok).toBe(true);
      expectBoth(['Alpha', 'Inside', 'Omega!X']);
      // Redo and undo again give the same paragraphs.
      later();
      expect(bob.exec({ type: 'redo' }).ok).toBe(true);
      expectBoth(['AlZmega!X']);
      later();
      expect(bob.exec({ type: 'undo' }).ok).toBe(true);
      expectBoth(['Alpha', 'Inside', 'Omega!X']);
      await expectKept(['Alpha', 'Inside', 'Omega!X']);
    });

    test('the same after an undo, a redo, and an undo of the first join', async () => {
      const { alice, bob, expectBoth, expectKept, select } = await peers();
      later();
      select(bob, [2, 0]);
      bob.surface!.deleteBackward();
      later();
      select(alice, [1, 11]);
      alice.surface!.type('!');
      for (const command of ['undo', 'redo', 'undo'] as const) {
        later();
        expect(bob.exec({ type: command }).ok).toBe(true);
      }
      expectBoth(['Alpha', 'Inside', 'Omega!']);
      later();
      select(bob, [0, 2], [2, 1]);
      bob.surface!.type('Z');
      later();
      select(alice, [0, 8]);
      alice.surface!.type('X');
      later();
      expect(bob.exec({ type: 'undo' }).ok).toBe(true);
      expectBoth(['Alpha', 'Inside', 'Omega!X']);
      await expectKept(['Alpha', 'Inside', 'Omega!X']);
    });

    test('typing after the joined text twice keeps both characters with it', async () => {
      const { expectBoth, expectKept, joinTypeUndo } = await peers();
      joinTypeUndo(11, '!', ['Alpha', 'Inside', 'Omega!']);
      joinTypeUndo(12, '?', ['Alpha', 'Inside', 'Omega!?']);
      expectBoth(['Alpha', 'Inside', 'Omega!?']);
      await expectKept(['Alpha', 'Inside', 'Omega!?']);
    });

    test('a deletion across a character a collaborator typed inside the joined text', async () => {
      const { alice, bob, expectBoth, expectKept, select, joinTypeUndo } = await peers();
      joinTypeUndo(9, '!', ['Alpha', 'Inside', 'Ome!ga']);
      // The deletion takes "O" and keeps "me!ga": the last "a" is Omega's, not Alpha's.
      later();
      select(bob, [0, 2], [2, 1]);
      bob.surface!.type('Z');
      expectBoth(['AlZme!ga']);
      later();
      select(alice, [0, 8]);
      alice.surface!.type('X');
      later();
      expect(bob.exec({ type: 'undo' }).ok).toBe(true);
      expectBoth(['Alpha', 'Inside', 'Ome!gaX']);
      await expectKept(['Alpha', 'Inside', 'Ome!gaX']);
    });

    test('a deletion that takes the typed character too', async () => {
      const { alice, bob, expectBoth, expectKept, select, joinTypeUndo } = await peers();
      joinTypeUndo(9, '!', ['Alpha', 'Inside', 'Ome!ga']);
      later();
      select(bob, [0, 1], [2, 5]);
      bob.surface!.type('Z');
      expectBoth(['AZa']);
      later();
      select(alice, [0, 3]);
      alice.surface!.type('X');
      later();
      expect(bob.exec({ type: 'undo' }).ok).toBe(true);
      expectBoth(['Alpha', 'Inside', 'Ome!gaX']);
      await expectKept(['Alpha', 'Inside', 'Ome!gaX']);
    });

    test('typing at the join point stays, typing after it follows the joined text', async () => {
      const { expectBoth, expectKept, joinTypeUndo } = await peers();
      joinTypeUndo(11, '!', ['Alpha', 'Inside', 'Omega!']);
      joinTypeUndo(6, '?', ['Alpha', 'Inside?', 'Omega!']);
      joinTypeUndo(13, '#', ['Alpha', 'Inside?', 'Omega!#']);
      expectBoth(['Alpha', 'Inside?', 'Omega!#']);
      await expectKept(['Alpha', 'Inside?', 'Omega!#']);
    });

    test('typing and the undo while the replicas are apart', async () => {
      const { pair, alice, bob, flush, expectBoth, expectKept, select, joinTypeUndo } =
        await peers();
      joinTypeUndo(11, '!', ['Alpha', 'Inside', 'Omega!']);
      later();
      select(bob, [0, 2], [2, 1]);
      bob.surface!.type('Z');
      expectBoth(['AlZmega!']);
      pair.pause();
      later();
      select(alice, [0, 8]);
      alice.surface!.type('X');
      later();
      expect(bob.exec({ type: 'undo' }).ok).toBe(true);
      flush();
      pair.resume();
      expectBoth(['Alpha', 'Inside', 'Omega!X']);
      await expectKept(['Alpha', 'Inside', 'Omega!X']);
    });
  });
}
