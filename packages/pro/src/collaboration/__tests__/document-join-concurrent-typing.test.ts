/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// A join of two paragraphs (w:p, CT_P, ECMA-376 Part 1 §17.3.1.22), alone or as part of a
// deletion across paragraphs, moves the second paragraph's text into the first. The store
// records which old characters the join moved and which the edit deleted, so the shared text
// holds copies of exactly the moved characters. A collaborator who types in the second
// paragraph at the same time then sees the typing after the character it was typed after,
// also at the end of the paragraph.
//
// Backspace or Delete over a range from inside a paragraph keeps the edge paragraphs apart
// (#2400), so the deletions across paragraphs here type over the range: typing over a range
// deletes it and joins the paragraphs, and the typed `Z` marks the join point.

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

function texts(pkg: OoxmlPackage): string[] {
  const found: string[] = [];
  walk(pkg.parts.get(pkg.mainDocumentPart)!.root, (node) => {
    if (node.kind === 'paragraph') found.push(nodeText(node));
  });
  return found;
}

const reopened = (pkg: OoxmlPackage) => texts(loadPackage(writeOoxmlPackage(pkg)));

type Select = (editor: Editor, a: [number, number], b: [number, number]) => void;

/** Select from `from` to `to` (paragraph index, offset) and delete backward. */
const deleteRange =
  (from: [number, number], to: [number, number]) => (editor: Editor, select: Select) => {
    select(editor, from, to);
    editor.surface!.deleteBackward();
  };

/** Select from `from` to `to` and type `Z` over the range, which joins its paragraphs. */
const typeOverRange =
  (from: [number, number], to: [number, number]) => (editor: Editor, select: Select) => {
    select(editor, from, to);
    editor.surface!.type('Z');
  };

const CASES = [
  {
    name: 'a deletion across two paragraphs, typing at the end of the second',
    body: p('Alpha') + p('Omega'),
    edit: typeOverRange([0, 2], [1, 2]),
    typeAt: [1, 5] as [number, number],
    joined: ['AlZega!'],
  },
  {
    name: 'a deletion across three paragraphs, typing at the end of the last',
    body: p('Alpha') + p('Inside') + p('Omega') + p('Last'),
    edit: typeOverRange([0, 2], [2, 2]),
    typeAt: [2, 5] as [number, number],
    joined: ['AlZega!', 'Last'],
  },
  {
    name: 'a deletion across two paragraphs, typing inside the kept text',
    body: p('Alpha') + p('Omega'),
    edit: typeOverRange([0, 2], [1, 2]),
    typeAt: [1, 3] as [number, number],
    joined: ['AlZe!ga'],
  },
  {
    name: 'Backspace at the start of a paragraph, typing at its end',
    body: p('Alpha') + p('Omega'),
    edit: deleteRange([1, 0], [1, 0]),
    typeAt: [1, 5] as [number, number],
    joined: ['AlphaOmega!'],
  },
  {
    name: 'a deletion that keeps a repeated letter, typing at the end',
    body: p('banana') + p('ana'),
    edit: typeOverRange([0, 3], [1, 0]),
    typeAt: [1, 3] as [number, number],
    joined: ['banZana!'],
  },
];

// Both client orders: the order decides which of two concurrent writes Yjs keeps.
for (const order of [
  { alice: 1, bob: 2 },
  { alice: 2, bob: 1 },
]) {
  describe(`client ids alice ${order.alice}, bob ${order.bob}`, () => {
    const harness = createPeerHarness(
      `join-concurrent-typing-${order.alice}`,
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
      const expectBoth = (expected: string[]) => {
        flush();
        expect(packageFingerprint(alice.surface!.session.currentPackage())).toBe(
          packageFingerprint(bob.surface!.session.currentPackage())
        );
        expect(texts(bob.surface!.session.currentPackage())).toEqual(expected);
      };
      return { pair, alice, bob, flush, expectBoth };
    }

    function select(editor: Editor, from: [number, number], to: [number, number]): void {
      const ids = editor.surface!.session.paragraphIds();
      editor.surface!.setSelection({
        anchor: { paragraphId: ids[from[0]]!, offset: from[1] },
        head: { paragraphId: ids[to[0]]!, offset: to[1] },
      });
    }

    for (const case_ of CASES) {
      test(case_.name, async () => {
        const { pair, alice, bob, flush, expectBoth } = await peers(case_.body);
        const original = texts(alice.surface!.session.currentPackage());
        later();
        // Disconnected, then reconnected: the edits are concurrent.
        pair.pause();
        case_.edit(alice, select);
        select(bob, case_.typeAt, case_.typeAt);
        bob.surface!.type('!');
        flush();
        pair.resume();
        expectBoth(case_.joined);

        // The undo puts the paragraphs back, with the typing where it was typed.
        later();
        expect(alice.exec({ type: 'undo' }).ok).toBe(true);
        const withTyping = original.map((text, index) =>
          index === case_.typeAt[0]
            ? text.slice(0, case_.typeAt[1]) + '!' + text.slice(case_.typeAt[1])
            : text
        );
        expectBoth(withTyping);
        expect(alice.exec({ type: 'redo' }).ok).toBe(true);
        expectBoth(case_.joined);

        const carol = await harness.join(pair.bob, 'carol');
        expect(texts(harness.packageOf(carol))).toEqual(case_.joined);
        expect(reopened(alice.surface!.session.currentPackage())).toEqual(case_.joined);
      });
    }

    test('the peer replaces the start of the joined paragraph while it is joined', async () => {
      const { pair, alice, bob, flush, expectBoth } = await peers(p('Alpha') + p('Omega'));
      later();
      pair.pause();
      select(alice, [1, 0], [1, 0]);
      alice.surface!.deleteBackward();
      select(bob, [1, 0], [1, 2]);
      bob.surface!.type('!');
      flush();
      pair.resume();
      expectBoth(['Alpha!ega']);
      later();
      expect(alice.exec({ type: 'undo' }).ok).toBe(true);
      expectBoth(['Alpha', '!ega']);
      expect(alice.exec({ type: 'redo' }).ok).toBe(true);
      expectBoth(['Alpha!ega']);
      expect(bob.exec({ type: 'undo' }).ok).toBe(true);
      expectBoth(['AlphaOmega']);
      expect(bob.exec({ type: 'redo' }).ok).toBe(true);
      expectBoth(['Alpha!ega']);
      expect(reopened(alice.surface!.session.currentPackage())).toEqual(['Alpha!ega']);
    });

    test('the peer deletes the text the joined paragraph keeps while it is joined', async () => {
      const { pair, alice, bob, flush, expectBoth } = await peers(p('Alpha') + p('Omega'));
      later();
      pair.pause();
      select(alice, [0, 2], [1, 2]);
      alice.surface!.type('Z');
      select(bob, [1, 2], [1, 5]);
      bob.surface!.deleteBackward();
      flush();
      pair.resume();
      expectBoth(['AlZ']);
    });
  });
}
