/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// A deletion across paragraphs (w:p, CT_P, ECMA-376 Part 1 §17.3.1.22) deletes the end of the
// first paragraph, joins the last paragraph's rest into it, and removes the paragraphs between.
// An undo in a collaboration session puts the deleted text back where it was: the end of the
// first paragraph, not after the copies of the joined text that the same undo removes.
//
// Backspace or Delete over a range from inside a paragraph keeps the edge paragraphs apart
// (#2400). Typing over the range still deletes it and joins the paragraphs, so the joining
// edits here type `Z` over the range, and `Z` marks the join point.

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
const table = (text: string) =>
  '<w:tbl><w:tblPr/><w:tblGrid><w:gridCol w:w="2000"/></w:tblGrid>' +
  `<w:tr><w:tc><w:tcPr/>${p(text)}</w:tc></w:tr></w:tbl>`;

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
      `undo-cross-paragraph-delete-${order.alice}`,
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

    test('undo and redo of a deletion across three paragraphs', async () => {
      const { pair, alice, expectBoth } = await peers(p('Alpha') + p('Inside') + p('Omega'));
      later();
      select(alice, [0, 2], [2, 2]);
      alice.surface!.type('Z');
      expectBoth(['AlZega']);
      later();
      expect(alice.exec({ type: 'undo' }).ok).toBe(true);
      expectBoth(['Alpha', 'Inside', 'Omega']);
      expect(alice.exec({ type: 'redo' }).ok).toBe(true);
      expectBoth(['AlZega']);
      expect(alice.exec({ type: 'undo' }).ok).toBe(true);
      expectBoth(['Alpha', 'Inside', 'Omega']);
      // A replica that joins later and a saved copy read the same paragraphs.
      const carol = await harness.join(pair.bob, 'carol');
      expect(texts(harness.packageOf(carol))).toEqual(['Alpha', 'Inside', 'Omega']);
      expect(reopened(alice.surface!.session.currentPackage())).toEqual([
        'Alpha',
        'Inside',
        'Omega',
      ]);
    });

    for (const [name, edit] of [
      [
        'Delete forward',
        (editor: Editor) => {
          select(editor, [1, 2], [0, 4]);
          editor.surface!.deleteForward();
        },
      ],
      [
        'typing over the selection',
        (editor: Editor) => {
          select(editor, [0, 2], [1, 2]);
          editor.surface!.type('Z');
        },
      ],
    ] as const) {
      test(`undo of ${name} across two paragraphs`, async () => {
        const { alice, expectBoth } = await peers(p('Alpha') + p('Omega'));
        later();
        edit(alice);
        later();
        expect(alice.exec({ type: 'undo' }).ok).toBe(true);
        expectBoth(['Alpha', 'Omega']);
      });
    }

    test('undo of a deletion across a table', async () => {
      const { alice, expectBoth } = await peers(p('Alpha') + table('Cell') + p('Omega'));
      later();
      select(alice, [0, 2], [2, 2]);
      alice.surface!.type('Z');
      expectBoth(['AlZega']);
      later();
      expect(alice.exec({ type: 'undo' }).ok).toBe(true);
      expectBoth(['Alpha', 'Cell', 'Omega']);
    });

    test('a peer types in the deleted text, then the deletion is undone', async () => {
      const { alice, bob, expectBoth, apart } = await peers(p('Alpha') + p('Inside') + p('Omega'));
      later();
      apart(() => {
        select(alice, [0, 2], [2, 2]);
        alice.surface!.type('Z');
        select(bob, [1, 3], [1, 3]);
        bob.surface!.type('X');
      });
      expectBoth(['AlZega']);
      later();
      expect(alice.exec({ type: 'undo' }).ok).toBe(true);
      expectBoth(['Alpha', 'InsXide', 'Omega']);
      expect(alice.exec({ type: 'redo' }).ok).toBe(true);
      expectBoth(['AlZega']);
    });

    // A peer edits the joined text, or types at the join point, while the deletion is undone.
    // The peer's edit stays with the characters it was made next to: Omega's text goes back to
    // the restored last paragraph, and typing after "Al" stays in the first paragraph.
    for (const [name, edit, expected, redone] of [
      [
        'types at the end of the joined text',
        (bob: Editor) => {
          select(bob, [0, 6], [0, 6]);
          bob.surface!.type('!');
        },
        ['Alpha', 'Inside', 'Omega!'],
        ['AlZega!'],
      ],
      [
        'types inside the joined text',
        (bob: Editor) => {
          select(bob, [0, 4], [0, 4]);
          bob.surface!.type('X');
        },
        ['Alpha', 'Inside', 'OmeXga'],
        ['AlZeXga'],
      ],
      [
        'deletes in the joined text',
        (bob: Editor) => {
          select(bob, [0, 3], [0, 5]);
          bob.surface!.deleteBackward();
        },
        ['Alpha', 'Inside', 'Oma'],
        ['AlZa'],
      ],
      [
        'types at the join point',
        (bob: Editor) => {
          select(bob, [0, 2], [0, 2]);
          bob.surface!.type('X');
        },
        ['AlXpha', 'Inside', 'Omega'],
        ['AlXZega'],
      ],
    ] as const) {
      test(`a peer ${name} while the deletion is undone`, async () => {
        const { pair, alice, bob, expectBoth, apart } = await peers(
          p('Alpha') + p('Inside') + p('Omega')
        );
        later();
        select(alice, [0, 2], [2, 2]);
        alice.surface!.type('Z');
        expectBoth(['AlZega']);
        later();
        apart(() => {
          expect(alice.exec({ type: 'undo' }).ok).toBe(true);
          edit(bob);
        });
        expectBoth([...expected]);
        const carol = await harness.join(pair.bob, 'carol');
        expect(texts(harness.packageOf(carol))).toEqual([...expected]);
        expect(reopened(bob.surface!.session.currentPackage())).toEqual([...expected]);
        later();
        expect(alice.exec({ type: 'redo' }).ok).toBe(true);
        expectBoth([...redone]);
        later();
        expect(bob.exec({ type: 'undo' }).ok).toBe(true);
        expectBoth(['AlZega']);
      });
    }

    test('the undo and a peer edit made while disconnected converge on reconnect', async () => {
      const { pair, alice, bob, expectBoth, apart } = await peers(
        p('Alpha') + p('Inside') + p('Omega') + p('Last')
      );
      later();
      select(alice, [0, 2], [2, 2]);
      alice.surface!.type('Z');
      expectBoth(['AlZega', 'Last']);
      later();
      apart(() => {
        expect(alice.exec({ type: 'undo' }).ok).toBe(true);
        select(bob, [1, 4], [1, 4]);
        bob.surface!.type('?');
      });
      const expected = ['Alpha', 'Inside', 'Omega', 'Last?'];
      expectBoth(expected);
      const carol = await harness.join(pair.bob, 'carol');
      expect(texts(harness.packageOf(carol))).toEqual(expected);
      expect(reopened(bob.surface!.session.currentPackage())).toEqual(expected);
    });
  });
}
