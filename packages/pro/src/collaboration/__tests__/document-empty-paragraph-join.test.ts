/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// Text typed into an empty paragraph while a peer joins that paragraph into the one before it
// (#2947). The join moves no character of the empty paragraph, so typed text has nothing to
// follow. The joining edit names the paragraph it joined into, and the typed text shows at its
// end on every replica: for a join by deletion, and for the rejection of an inserted paragraph
// mark (w:pPr/w:rPr/w:ins, CT_TrackChange, ECMA-376 Part 1 §17.13.5.20), also before a table.
import { afterAll, expect, test } from 'bun:test';
import { NODE_JOINED_AFTER_FIELD, PACKAGE_NODES_KEY } from '../document/schema';
import * as Y from 'yjs';
import { GlobalRegistrator } from '@happy-dom/global-registrator';
import { createDocxEditor, type DocxEditorInstance } from '@docx-editor.dev/core/editor';
import { canonicalOoxmlFingerprint, readOoxmlPackage } from '@docx-editor.dev/core/store';
import { collaborationModule, reviewModule } from '../../index';
import { createPeerHarness, zipDocument, type Peer } from './document-peer-support';

const registered = !GlobalRegistrator.isRegistered;
if (registered) GlobalRegistrator.register();
afterAll(() => {
  if (registered) GlobalRegistrator.unregister();
});

const run = (text: string) => `<w:r><w:t xml:space="preserve">${text}</w:t></w:r>`;
const paragraphs = (texts: readonly string[]) =>
  texts.map((text) => (text ? `<w:p>${run(text)}</w:p>` : '<w:p/>')).join('');

const ORDERS = {
  'Alice first': { alice: 1, bob: 2, carol: 3 },
  'Bob first': { alice: 2, bob: 1, carol: 3 },
};
type Order = keyof typeof ORDERS;

const lines = (editor: DocxEditorInstance) => editor.surface!.session.bodyText().split('\n');
const queue = (editor: DocxEditorInstance) =>
  editor.getReviewItems({ placement: false }).filter((entry) => entry.item.kind === 'revision');

async function room(order: Order, texts: readonly string[], withCarol = false) {
  const harness = createPeerHarness(
    'empty-paragraph-join',
    { offlineEditing: true },
    ORDERS[order]
  );
  const pair = await harness.pair(zipDocument(paragraphs(texts)));
  const mount = (peer: Peer, author: string) => {
    peer.detach();
    const container = document.createElement('div');
    document.body.appendChild(container);
    const editor = createDocxEditor({
      container,
      author,
      document: peer.room.document,
      fonts: [],
      modules: [reviewModule(), collaborationModule({ session: peer.room.session })],
    });
    return {
      editor,
      close() {
        editor.destroy();
        container.remove();
      },
    };
  };
  // Carol joins with no relay: her updates go out only when the test delivers them.
  const carolPeer = withCarol ? await harness.joinDetached(pair.alice, 'carol') : null;
  const peers = [
    mount(pair.alice, 'Alice'),
    mount(pair.bob, 'Bob'),
    ...(carolPeer ? [mount(carolPeer, 'Carol')] : []),
  ];
  const all = [pair.alice, pair.bob, ...(carolPeer ? [carolPeer] : [])];
  const sync = () => {
    for (const peer of all) peer.room.session.flushPendingJournals();
  };
  return {
    alice: peers[0]!.editor,
    bob: peers[1]!.editor,
    carol: peers[2]?.editor,
    aliceDoc: pair.alice.ydoc,
    /** A participant who joins now, from Alice's state. */
    async late() {
      const peer = await harness.joinDetached(pair.alice, 'dave');
      const mounted = mount(peer, 'Dave');
      peers.push(mounted);
      return mounted.editor;
    },
    /** Carol reconnects: she and the others exchange everything they hold. */
    deliverCarol() {
      if (!carolPeer) return;
      for (const other of [pair.alice, pair.bob]) {
        Y.applyUpdate(other.ydoc, Y.encodeStateAsUpdate(carolPeer.ydoc), 'relay');
        Y.applyUpdate(carolPeer.ydoc, Y.encodeStateAsUpdate(other.ydoc), 'relay');
      }
    },
    sync,
    /** Alice and Bob act while disconnected, then reconnect. */
    concurrently(alice: () => void, bob: () => void) {
      pair.pause();
      alice();
      bob();
      sync();
      pair.resume();
      sync();
    },
    close() {
      for (const peer of peers) peer.close();
      harness.cleanup();
    },
  };
}
type Room = Awaited<ReturnType<typeof room>>;

async function savedXml(editor: DocxEditorInstance): Promise<string> {
  const loaded = readOoxmlPackage(new Uint8Array(await editor.save()));
  if (!loaded.ok) throw new Error(loaded.reason);
  return canonicalOoxmlFingerprint(loaded.package.parts.get(loaded.package.mainDocumentPart)!);
}

/** Both replicas save the same document. Answers its paragraphs. */
async function converged(r: Room): Promise<string[]> {
  expect(await savedXml(r.alice)).toBe(await savedXml(r.bob));
  expect(lines(r.alice)).toEqual(lines(r.bob));
  return lines(r.alice);
}

const caret = (editor: DocxEditorInstance, index: number, offset: number) => {
  const paragraphId = editor.surface!.session.paragraphIds()[index]!;
  editor.surface!.setSelection({ anchor: { paragraphId, offset }, head: { paragraphId, offset } });
};
const typeAt = (editor: DocxEditorInstance, index: number, offset: number, text: string) => {
  caret(editor, index, offset);
  expect(editor.exec({ type: 'insertText', text }).ok).toBe(true);
};
/** Delete the break between paragraph `index` and the one after it, as Backspace there does. */
const joinAfter = (editor: DocxEditorInstance, index: number) => {
  const ids = editor.surface!.session.paragraphIds();
  const end = lines(editor)[index]!.length;
  editor.surface!.setSelection({
    anchor: { paragraphId: ids[index]!, offset: end },
    head: { paragraphId: ids[index + 1]!, offset: 0 },
  });
  expect(editor.exec({ type: 'deleteText' }).ok).toBe(true);
};

/** Undo and redo Bob's join; both replicas follow, and redo shows the text again. */
async function undoRedo(r: Room, undone: string[], joined: string[]) {
  expect(r.bob.exec({ type: 'undo' }).ok).toBe(true);
  r.sync();
  expect(await converged(r)).toEqual(undone);
  expect(r.bob.exec({ type: 'redo' }).ok).toBe(true);
  r.sync();
  expect(await converged(r)).toEqual(joined);
}

for (const order of Object.keys(ORDERS) as Order[]) {
  test(`${order}: text typed into an empty paragraph a peer deletes the break before shows`, async () => {
    const r = await room(order, ['First', 'Second', '', 'Third']);
    try {
      r.concurrently(
        () => typeAt(r.alice, 2, 0, 'X'),
        () => joinAfter(r.bob, 1)
      );
      expect(await converged(r)).toEqual(['First', 'SecondX', 'Third']);
      await undoRedo(r, ['First', 'Second', 'X', 'Third'], ['First', 'SecondX', 'Third']);
    } finally {
      r.close();
    }
  });

  test(`${order}: text typed into an empty paragraph a peer backspaces into the one before shows`, async () => {
    const r = await room(order, ['First', 'Second', '', 'Third']);
    try {
      r.concurrently(
        () => typeAt(r.alice, 2, 0, 'X'),
        () => {
          caret(r.bob, 2, 0);
          r.bob.surface!.deleteBackward();
        }
      );
      expect(await converged(r)).toEqual(['First', 'SecondX', 'Third']);
      await undoRedo(r, ['First', 'Second', 'X', 'Third'], ['First', 'SecondX', 'Third']);
    } finally {
      r.close();
    }
  });

  // An undo of the join puts typed text back only while no one edited it where the join put
  // it: an edit there makes it that paragraph's own text, which stays.
  for (const [label, edit, edited] of [
    ['before the joined paragraph', (r: Room) => typeAt(r.alice, 0, 0, '!'), '!AXY'],
    ['inside the typed text', (r: Room) => typeAt(r.alice, 0, 2, '!'), 'AX!Y'],
  ] as const)
    for (const concurrent of [false, true])
      test(`${order}: an edit ${label} keeps the typed text there through undo${concurrent ? ', made while the undo is under way' : ''}`, async () => {
        const r = await room(order, ['A', '', 'D']);
        try {
          r.concurrently(
            () => typeAt(r.alice, 1, 0, 'XY'),
            () => joinAfter(r.bob, 0)
          );
          expect(await converged(r)).toEqual(['AXY', 'D']);
          const undo = () => expect(r.bob.exec({ type: 'undo' }).ok).toBe(true);
          if (concurrent) r.concurrently(() => edit(r), undo);
          else {
            edit(r);
            r.sync();
            undo();
            r.sync();
          }
          expect(await converged(r)).toEqual([edited, '', 'D']);
          expect(r.bob.exec({ type: 'redo' }).ok).toBe(true);
          r.sync();
          expect(await converged(r)).toEqual([edited, 'D']);
        } finally {
          r.close();
        }
      });

  test(`${order}: a later join of the next paragraph adds its text after the typed text`, async () => {
    const r = await room(order, ['A', '', 'B', 'D']);
    try {
      r.concurrently(
        () => typeAt(r.alice, 1, 0, 'XY'),
        () => {
          joinAfter(r.bob, 0);
          joinAfter(r.bob, 0);
        }
      );
      expect(await converged(r)).toEqual(['AXYB', 'D']);
      await undoRedo(r, ['AXY', 'B', 'D'], ['AXYB', 'D']);
    } finally {
      r.close();
    }
  });

  test(`${order}: a later join of the paragraph that shows the typed text takes it along`, async () => {
    const r = await room(order, ['A', 'B', '', 'D']);
    try {
      r.concurrently(
        () => typeAt(r.alice, 2, 0, 'X'),
        () => {
          joinAfter(r.bob, 1);
          joinAfter(r.bob, 0);
        }
      );
      expect(await converged(r)).toEqual(['ABX', 'D']);
    } finally {
      r.close();
    }
  });

  test(`${order}: joins by two participants keep the order of text a third typed offline`, async () => {
    const r = await room(order, ['A', '', '', 'D'], true);
    try {
      const carol = r.carol!;
      typeAt(carol, 1, 0, 'X');
      typeAt(carol, 2, 0, 'Y');
      r.sync();
      joinAfter(r.alice, 0);
      r.sync();
      joinAfter(r.bob, 0);
      r.sync();
      r.deliverCarol();
      r.sync();
      expect(await converged(r)).toEqual(['AXY', 'D']);
      expect(lines(carol)).toEqual(['AXY', 'D']);
    } finally {
      r.close();
    }
  });

  test(`${order}: text typed into two empty paragraphs a peer joins one by one keeps its order`, async () => {
    const before = Array.from({ length: 8 }, () => 'P');
    const r = await room(order, [...before, 'A', '', '', 'D']);
    try {
      r.concurrently(
        () => {
          typeAt(r.alice, 9, 0, 'X');
          typeAt(r.alice, 10, 0, 'Y');
        },
        () => {
          joinAfter(r.bob, 8);
          joinAfter(r.bob, 8);
        }
      );
      expect(await converged(r)).toEqual([...before, 'AXY', 'D']);
    } finally {
      r.close();
    }
  });

  test(`${order}: text typed into a paragraph a peer joins still follows its text`, async () => {
    const r = await room(order, ['First', 'Second', 'Third']);
    try {
      r.concurrently(
        () => typeAt(r.alice, 2, 'Third'.length, '!'),
        () => joinAfter(r.bob, 1)
      );
      expect(await converged(r)).toEqual(['First', 'SecondThird!']);
    } finally {
      r.close();
    }
  });

  test(`${order}: text typed into an empty paragraph whose inserted break a peer rejects shows`, async () => {
    const r = await room(order, ['First', 'Second', 'Third']);
    try {
      expect(r.alice.setEditingMode('suggesting').ok).toBe(true);
      caret(r.alice, 1, 'Second'.length);
      expect(r.alice.exec({ type: 'splitParagraph' }).ok).toBe(true);
      expect(r.alice.setEditingMode('editing').ok).toBe(true);
      r.sync();
      const key = queue(r.bob)[0]!.key;
      r.concurrently(
        () => typeAt(r.alice, 2, 0, 'X'),
        () => expect(r.bob.rejectReviewItem(key).ok).toBe(true)
      );
      expect(await converged(r)).toEqual(['First', 'SecondX', 'Third']);
      await undoRedo(r, ['First', 'Second', 'X', 'Third'], ['First', 'SecondX', 'Third']);
    } finally {
      r.close();
    }
  });

  test(`${order}: text typed after a suggested table a peer rejects shows`, async () => {
    const r = await room(order, ['First', 'Second', 'Third']);
    try {
      expect(r.alice.setEditingMode('suggesting').ok).toBe(true);
      caret(r.alice, 1, 'Second'.length);
      const html = '<p>A sentence.</p><table><tbody><tr><td>Cell</td></tr></tbody></table>';
      expect(r.alice.exec({ type: 'paste', html, text: 'A sentence.\nCell' }).ok).toBe(true);
      expect(r.alice.setEditingMode('editing').ok).toBe(true);
      r.sync();
      // First, the sentence, the cell, the paragraph after the table, Third.
      expect(lines(r.alice)).toEqual(['First', 'SecondA sentence.', 'Cell', '', 'Third']);
      r.concurrently(
        () => typeAt(r.alice, 3, 0, 'X'),
        () => expect(r.bob.exec({ type: 'rejectAllRevisions' }).ok).toBe(true)
      );
      expect(await converged(r)).toEqual(['First', 'SecondX', 'Third']);
    } finally {
      r.close();
    }
  });

  // Round 5 review findings.
  test(`${order}: an undo of one of two identical joins keeps the other join's typed text`, async () => {
    const r = await room(order, ['P', 'A', '', 'D'], true);
    try {
      typeAt(r.carol!, 2, 0, 'X');
      r.concurrently(
        () => joinAfter(r.alice, 1),
        () => joinAfter(r.bob, 1)
      );
      joinAfter(r.alice, 0);
      r.sync();
      r.deliverCarol();
      r.sync();
      expect(await converged(r)).toEqual(['PAX', 'D']);
      await undoRedo(r, ['PAX', 'D'], ['PAX', 'D']);
    } finally {
      r.close();
    }
  });

  test(`${order}: a change to a join's anchor alone shows the same text on every replica`, async () => {
    const r = await room(order, ['A', '', 'D']);
    try {
      r.concurrently(
        () => typeAt(r.alice, 1, 0, 'X'),
        () => {
          joinAfter(r.bob, 0);
          joinAfter(r.bob, 0);
        }
      );
      expect(await converged(r)).toEqual(['AXD']);
      const nodes = r.aliceDoc.getMap(PACKAGE_NODES_KEY);
      let changed = 0;
      r.aliceDoc.transact(() => {
        nodes.forEach((record) => {
          if (!(record instanceof Y.Map) || !record.has(NODE_JOINED_AFTER_FIELD)) return;
          record.set(NODE_JOINED_AFTER_FIELD, 'oops');
          changed += 1;
        });
      });
      expect(changed).toBe(1);
      r.sync();
      const shown = await converged(r);
      const late = await r.late();
      expect(lines(late)).toEqual(shown);
      expect(await savedXml(late)).toBe(await savedXml(r.alice));
    } finally {
      r.close();
    }
  });

  test(`${order}: joins into an empty paragraph keep the order of text a third typed offline`, async () => {
    const r = await room(order, ['P', '', '', '', 'D'], true);
    try {
      const carol = r.carol!;
      typeAt(carol, 2, 0, 'X');
      typeAt(carol, 3, 0, 'Y');
      caret(r.alice, 2, 0);
      r.alice.surface!.deleteBackward();
      r.sync();
      caret(r.bob, 2, 0);
      r.bob.surface!.deleteBackward();
      r.sync();
      r.deliverCarol();
      r.sync();
      expect(await converged(r)).toEqual(['P', 'XY', 'D']);
      expect(lines(carol)).toEqual(['P', 'XY', 'D']);
    } finally {
      r.close();
    }
  });

  test(`${order}: text typed into a joined paragraph shows before text a later join adds`, async () => {
    const r = await room(order, ['P', 'A', '', 'D'], true);
    try {
      typeAt(r.carol!, 2, 0, 'X');
      r.concurrently(
        () => joinAfter(r.alice, 0),
        () => {
          joinAfter(r.bob, 1);
          joinAfter(r.bob, 1);
        }
      );
      r.deliverCarol();
      r.sync();
      expect(await converged(r)).toEqual(['PAXD']);
    } finally {
      r.close();
    }
  });
}
