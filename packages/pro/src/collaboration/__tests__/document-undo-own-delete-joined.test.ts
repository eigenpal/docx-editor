/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// A peer deletes across paragraphs (w:p, CT_P, ECMA-376 Part 1 §17.3.1.22), a collaborator
// deletes characters in the joined text, and the peer undoes its deletion. Then the collaborator
// undoes its own deletion: each character goes back where it was deleted, in the paragraph the
// first undo restored, not at the join point. In both client orders, for a late joiner, and in a
// saved copy.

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
      `undo-own-delete-joined-${order.alice}`,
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

    test('a collaborator undoes a deletion at the end of the joined text', async () => {
      const { alice, bob, expectBoth, expectKept, select } = await peers();
      later();
      select(alice, [0, 2], [2, 2]);
      alice.surface!.deleteBackward();
      expectBoth(['Alega']);
      later();
      select(bob, [0, 5]);
      bob.surface!.deleteBackward();
      expectBoth(['Aleg']);
      later();
      expect(alice.exec({ type: 'undo' }).ok).toBe(true);
      expectBoth(['Alpha', 'Inside', 'Omeg']);
      later();
      expect(bob.exec({ type: 'undo' }).ok).toBe(true);
      expectBoth(['Alpha', 'Inside', 'Omega']);
      await expectKept(['Alpha', 'Inside', 'Omega']);
    });

    test('a collaborator undoes a deletion inside the joined text', async () => {
      const { alice, bob, expectBoth, expectKept, select } = await peers();
      later();
      select(alice, [0, 2], [2, 2]);
      alice.surface!.deleteBackward();
      expectBoth(['Alega']);
      later();
      select(bob, [0, 3]);
      bob.surface!.deleteBackward();
      expectBoth(['Alga']);
      later();
      expect(alice.exec({ type: 'undo' }).ok).toBe(true);
      expectBoth(['Alpha', 'Inside', 'Omga']);
      later();
      expect(bob.exec({ type: 'undo' }).ok).toBe(true);
      expectBoth(['Alpha', 'Inside', 'Omega']);
      await expectKept(['Alpha', 'Inside', 'Omega']);
    });

    test('a collaborator undoes a deletion that spans the join point', async () => {
      const { alice, bob, expectBoth, expectKept, select } = await peers();
      later();
      select(alice, [0, 2], [2, 2]);
      alice.surface!.deleteBackward();
      expectBoth(['Alega']);
      later();
      select(bob, [0, 1], [0, 3]);
      bob.surface!.deleteBackward();
      expectBoth(['Aga']);
      later();
      expect(alice.exec({ type: 'undo' }).ok).toBe(true);
      later();
      expect(bob.exec({ type: 'undo' }).ok).toBe(true);
      expectBoth(['Alpha', 'Inside', 'Omega']);
      await expectKept(['Alpha', 'Inside', 'Omega']);
    });

    test('the collaborator undoes first, then the peer', async () => {
      const { alice, bob, expectBoth, select } = await peers();
      later();
      select(alice, [0, 2], [2, 2]);
      alice.surface!.deleteBackward();
      later();
      select(bob, [0, 5]);
      bob.surface!.deleteBackward();
      later();
      expect(bob.exec({ type: 'undo' }).ok).toBe(true);
      expectBoth(['Alega']);
      later();
      expect(alice.exec({ type: 'undo' }).ok).toBe(true);
      expectBoth(['Alpha', 'Inside', 'Omega']);
    });

    test('a redo of the collaborator deletes the same character again', async () => {
      const { alice, bob, expectBoth, select } = await peers();
      later();
      select(alice, [0, 2], [2, 2]);
      alice.surface!.deleteBackward();
      later();
      select(bob, [0, 5]);
      bob.surface!.deleteBackward();
      later();
      expect(alice.exec({ type: 'undo' }).ok).toBe(true);
      later();
      expect(bob.exec({ type: 'undo' }).ok).toBe(true);
      expectBoth(['Alpha', 'Inside', 'Omega']);
      later();
      expect(bob.exec({ type: 'redo' }).ok).toBe(true);
      expectBoth(['Alpha', 'Inside', 'Omeg']);
    });
    test('a redo of the join takes the character back to the joined text', async () => {
      const { alice, bob, expectBoth, expectKept, select } = await peers();
      later();
      select(alice, [0, 2], [2, 2]);
      alice.surface!.deleteBackward();
      later();
      select(bob, [0, 5]);
      bob.surface!.deleteBackward();
      later();
      expect(alice.exec({ type: 'undo' }).ok).toBe(true);
      later();
      expect(bob.exec({ type: 'undo' }).ok).toBe(true);
      expectBoth(['Alpha', 'Inside', 'Omega']);
      later();
      expect(alice.exec({ type: 'redo' }).ok).toBe(true);
      expectBoth(['Alega']);
      await expectKept(['Alega']);
    });

    test('typing after the character it put back goes with that character', async () => {
      const { alice, bob, expectBoth, expectKept, select } = await peers();
      later();
      select(alice, [0, 2], [2, 2]);
      alice.surface!.deleteBackward();
      later();
      select(bob, [0, 5]);
      bob.surface!.deleteBackward();
      later();
      expect(bob.exec({ type: 'undo' }).ok).toBe(true);
      later();
      select(bob, [0, 5]);
      bob.surface!.type('!');
      expectBoth(['Alega!']);
      later();
      expect(alice.exec({ type: 'undo' }).ok).toBe(true);
      expectBoth(['Alpha', 'Inside', 'Omega!']);
      await expectKept(['Alpha', 'Inside', 'Omega!']);
    });

    test('both undos while the replicas are apart', async () => {
      const { pair, alice, bob, flush, expectBoth, expectKept, select } = await peers();
      later();
      select(alice, [0, 2], [2, 2]);
      alice.surface!.deleteBackward();
      later();
      select(bob, [0, 5]);
      bob.surface!.deleteBackward();
      expectBoth(['Aleg']);
      pair.pause();
      later();
      expect(alice.exec({ type: 'undo' }).ok).toBe(true);
      later();
      expect(bob.exec({ type: 'undo' }).ok).toBe(true);
      flush();
      pair.resume();
      expectBoth(['Alpha', 'Inside', 'Omega']);
      await expectKept(['Alpha', 'Inside', 'Omega']);
    });
  });
}
