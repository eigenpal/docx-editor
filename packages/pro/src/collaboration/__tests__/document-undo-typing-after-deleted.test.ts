/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// A deletion across paragraphs (w:p, CT_P, ECMA-376 Part 1 §17.3.1.22) joins the rest of the
// last paragraph into the first. A peer types after the joined text and then deletes the joined
// character that the typing came after. An undo of the join takes the joined text back to its
// own paragraph, and the peer's typing goes with it, to where the deleted character stood.
//
// Backspace or Delete over a range from inside a paragraph keeps the edge paragraphs apart
// (#2400). Typing over the range still deletes it and joins the paragraphs, so the join here
// types `Z` over the range, and `Z` marks the join point.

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

/** The text of each paragraph of the main story, cells included. */
function texts(pkg: OoxmlPackage): string[] {
  const found: string[] = [];
  walk(pkg.parts.get(pkg.mainDocumentPart)!.root, (node) => {
    if (node.kind === 'paragraph') found.push(nodeText(node));
  });
  return found;
}

const reopened = (pkg: OoxmlPackage) => texts(loadPackage(writeOoxmlPackage(pkg)));

// Both client orders: the order decides which of two concurrent writes Yjs keeps.
for (const order of [
  { alice: 1, bob: 2 },
  { alice: 2, bob: 1 },
]) {
  describe(`client ids alice ${order.alice}, bob ${order.bob}`, () => {
    const harness = createPeerHarness(
      `undo-typing-after-deleted-${order.alice}`,
      { offlineEditing: true },
      order
    );
    const editors: Editor[] = [];
    afterEach(() => {
      for (const editor of editors.splice(0)) editor.destroy();
      harness.cleanup();
      setSystemTime();
    });

    async function peers(body: string) {
      const pair = await harness.pair(zipDocument(`${body}<w:sectPr/>`));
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
      const shown = (editor: Editor) => texts(editor.surface!.session.currentPackage());
      /** Both replicas hold the same package, with these paragraphs. */
      const expectBoth = (expected: string[]) => {
        flush();
        expect(packageFingerprint(alice.surface!.session.currentPackage())).toBe(
          packageFingerprint(bob.surface!.session.currentPackage())
        );
        expect(shown(alice)).toEqual(expected);
      };
      /** Edits made while the replicas are disconnected, then synchronized on reconnect. */
      const apart = (edits: () => void) => {
        pair.pause();
        edits();
        flush();
        pair.resume();
        flush();
      };
      return { pair, alice, bob, expectBoth, apart };
    }

    function select(editor: Editor, from: [number, number], to: [number, number]): void {
      const ids = editor.surface!.session.paragraphIds();
      editor.surface!.setSelection({
        anchor: { paragraphId: ids[from[0]]!, offset: from[1] },
        head: { paragraphId: ids[to[0]]!, offset: to[1] },
      });
    }

    // Bob types after the last joined character, then deletes that character. Alice's undo
    // moves the joined text back to its own paragraph: Bob's typing goes with it.
    for (const [name, edits, mid, afterUndo] of [
      [
        'types after a joined character, then deletes it',
        (bob: Editor) => {
          select(bob, [0, 6], [0, 6]);
          bob.surface!.type('!');
          later();
          select(bob, [0, 6], [0, 6]);
          bob.surface!.deleteBackward();
        },
        ['AlZeg!'],
        ['Alpha', 'Inside', 'Omeg!'],
      ],
      [
        'types inside the joined text, then deletes the character before it',
        (bob: Editor) => {
          select(bob, [0, 4], [0, 4]);
          bob.surface!.type('!');
          later();
          select(bob, [0, 3], [0, 4]);
          bob.surface!.deleteBackward();
        },
        ['AlZ!ga'],
        ['Alpha', 'Inside', 'Om!ga'],
      ],
      [
        'types after the joined text, then deletes its last two characters',
        (bob: Editor) => {
          select(bob, [0, 6], [0, 6]);
          bob.surface!.type('!?');
          later();
          select(bob, [0, 4], [0, 6]);
          bob.surface!.deleteBackward();
        },
        ['AlZe!?'],
        ['Alpha', 'Inside', 'Ome!?'],
      ],
    ] as const) {
      test(`a peer ${name}, then the join is undone`, async () => {
        const { alice, bob, expectBoth } = await peers(p('Alpha') + p('Inside') + p('Omega'));
        later();
        select(alice, [0, 2], [2, 2]);
        alice.surface!.type('Z');
        expectBoth(['AlZega']);
        later();
        edits(bob);
        expectBoth([...mid]);
        later();
        expect(alice.exec({ type: 'undo' }).ok).toBe(true);
        expectBoth([...afterUndo]);
        expect(reopened(alice.surface!.session.currentPackage())).toEqual([...afterUndo]);
        later();
        expect(alice.exec({ type: 'redo' }).ok).toBe(true);
        expectBoth([...mid]);
      });
    }

    test('the typing, the deletion, and the undo made while the replicas are apart converge', async () => {
      const { alice, bob, expectBoth, apart } = await peers(p('Alpha') + p('Inside') + p('Omega'));
      later();
      select(alice, [0, 2], [2, 2]);
      alice.surface!.type('Z');
      expectBoth(['AlZega']);
      later();
      apart(() => {
        select(bob, [0, 6], [0, 6]);
        bob.surface!.type('!');
        later();
        select(bob, [0, 6], [0, 6]);
        bob.surface!.deleteBackward();
        later();
        expect(alice.exec({ type: 'undo' }).ok).toBe(true);
      });
      expectBoth(['Alpha', 'Inside', 'Omeg!']);
      expect(reopened(bob.surface!.session.currentPackage())).toEqual(['Alpha', 'Inside', 'Omeg!']);
    });
  });
}
