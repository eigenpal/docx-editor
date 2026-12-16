/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// One participant proposes deleting "d Clause t" in "Head Clause tail". At the same time the
// other participant writes inside that range: a suggestion, typing in another format, or a
// format change. Every character that stays in the proposed deletion must save as deleted
// text (w:delText inside w:del, ECMA-376 Part 1 §17.3.3.7 and §17.13.5.14), on both replicas,
// in both client orders, through decisions on either peer, undo and redo, and a reconnect.
import { afterAll, expect, test } from 'bun:test';
import { strFromU8, unzipSync } from 'fflate';
import { GlobalRegistrator } from '@happy-dom/global-registrator';
import { createDocxEditor } from '@docx-editor.dev/core/editor';
import { serializeOoxmlPart } from '@docx-editor.dev/core/store';
import { DocxEditor } from '@docx-editor.dev/editor-api/browser';
import { collaborationModule, reviewModule } from '../../index';
import { createPeerHarness, zipDocument, type Peer } from './document-peer-support';
import { packageFingerprint } from './document-support';

const registered = !GlobalRegistrator.isRegistered;
if (registered) GlobalRegistrator.register();
afterAll(() => {
  if (registered) GlobalRegistrator.unregister();
});

const BODY = '<w:p><w:r><w:t xml:space="preserve">Head Clause tail</w:t></w:r></w:p>';
/** Concurrent inserts at one position order by Yjs client id; tests run both orders. */
const ORDERS = { 'Alice first': { alice: 1, bob: 2 }, 'Bob first': { alice: 2, bob: 1 } };
type Order = keyof typeof ORDERS;
type Editor = ReturnType<typeof createDocxEditor>;

async function room(order: Order) {
  const harness = createPeerHarness(
    'suggestion-in-concurrent-strike',
    { offlineEditing: true },
    ORDERS[order]
  );
  const pair = await harness.pair(zipDocument(BODY));
  const mount = (peer: Peer, author: string) => {
    peer.detach();
    const container = document.createElement('div');
    document.body.appendChild(container);
    const editor = createDocxEditor({
      author,
      container,
      document: peer.room.document,
      modules: [reviewModule(), collaborationModule({ session: peer.room.session })],
    });
    return {
      peer,
      editor,
      close() {
        editor.destroy();
        container.remove();
      },
    };
  };
  const peers = [mount(pair.alice, 'Alice'), mount(pair.bob, 'Bob')];
  const sync = () => {
    for (const { peer } of peers) peer.room.session.flushPendingJournals();
  };
  return {
    pair,
    harness,
    peers,
    mount,
    sync,
    editor: (index: number) => peers[index]!.editor,
    async concurrently(alice: (editor: Editor) => void, bob: (editor: Editor) => void) {
      pair.pause();
      alice(peers[0]!.editor);
      bob(peers[1]!.editor);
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

function select(editor: Editor, from: number, to = from) {
  const paragraphId = editor.surface!.session.paragraphIds()[0]!;
  editor.surface!.setSelection({
    anchor: { paragraphId, offset: from },
    head: { paragraphId, offset: to },
  });
}

/** Alice proposes deleting "d Clause t". */
function proposeDeletion(editor: Editor) {
  expect(editor.exec({ type: 'setEditingMode', mode: 'suggesting' }).ok).toBe(true);
  select(editor, 3, 13);
  editor.surface!.deleteBackward();
}

/** What Bob does inside the range at the same time. */
const BOB = {
  suggests: (editor: Editor) => {
    expect(editor.exec({ type: 'setEditingMode', mode: 'suggesting' }).ok).toBe(true);
    select(editor, 8);
    editor.surface!.type('XYZ');
  },
  'types bold text': (editor: Editor) => {
    select(editor, 8);
    expect(editor.exec({ type: 'toggleMark', mark: 'bold' }).ok).toBe(true);
    editor.surface!.type('XYZ');
  },
  'bolds a word': (editor: Editor) => {
    select(editor, 8, 11);
    expect(editor.exec({ type: 'toggleMark', mark: 'bold' }).ok).toBe(true);
  },
} as const;
type Action = keyof typeof BOB;

async function mainXml(editor: { save(): Promise<ArrayBuffer | Uint8Array> }) {
  return strFromU8(unzipSync(new Uint8Array(await editor.save()))['word/document.xml']!);
}

/** Live text elements inside a deletion: every one breaks §17.3.3.7. */
function liveTextInDeletions(xml: string): string[] {
  return [...xml.matchAll(/<w:del [^>]*>((?:(?!<\/w:del>).)*)<\/w:del>/g)].flatMap((match) =>
    [...match[1]!.matchAll(/<w:t(?:\s[^>]*)?>([^<]*)<\/w:t>/g)].map((text) => text[1]!)
  );
}

/** Both replicas are ready, hold the same tree, and save only deleted text in deletions. */
async function converged(r: Room) {
  for (const { peer } of r.peers) expect(peer.room.session.statusSnapshot().status).toBe('ready');
  const [left, right] = r.peers.map(({ editor }) =>
    packageFingerprint(editor.surface!.session.currentPackage())
  );
  expect(left).toBe(right!);
  for (const { editor } of r.peers) expect(liveTextInDeletions(await mainXml(editor))).toEqual([]);
}

async function decidedAfterReopen(bytes: Uint8Array, action: 'acceptAll' | 'rejectAll') {
  const reopened = await DocxEditor.createServer(bytes);
  try {
    return await reopened.run(async (c) => {
      c.document.body.revisions[action]();
      await c.sync();
      c.document.body.load('text');
      await c.sync();
      return c.document.body.text;
    });
  } finally {
    reopened.dispose();
  }
}

/** Texts after accepting and rejecting everything, on both peers' saved bytes. */
const OUTCOMES: Record<Action, { accept: string; reject: string }> = {
  suggests: { accept: 'HeaXYZail', reject: 'Head Clause tail' },
  'types bold text': { accept: 'HeaXYZail', reject: 'Head ClaXYZuse tail' },
  'bolds a word': { accept: 'Heaail', reject: 'Head Clause tail' },
};

async function expectOutcomes(r: Room, action: Action) {
  for (const { editor } of r.peers) {
    const bytes = new Uint8Array(await editor.save());
    expect(liveTextInDeletions(await mainXml(editor))).toEqual([]);
    expect(await decidedAfterReopen(bytes, 'acceptAll')).toBe(OUTCOMES[action].accept);
    expect(await decidedAfterReopen(bytes, 'rejectAll')).toBe(OUTCOMES[action].reject);
  }
}

const authors = (editor: Editor) =>
  editor
    .getTrackedChanges()
    .map((change) => `${change.kind}:${change.author}`)
    .sort();

for (const order of Object.keys(ORDERS) as Order[])
  for (const action of Object.keys(BOB) as Action[])
    test(`${order}: Bob ${action} inside text Alice proposes deleting`, async () => {
      const r = await room(order);
      try {
        await r.concurrently(proposeDeletion, BOB[action]);
        await converged(r);
        if (action === 'suggests') {
          for (const { editor } of r.peers)
            expect([...new Set(authors(editor))]).toEqual(['delete:Alice', 'insert:Bob']);
        }
        await expectOutcomes(r, action);
      } finally {
        r.close();
      }
    });

const body = (editor: Editor) => editor.surface!.session.bodyText();

for (const decider of [0, 1])
  for (const kind of ['delete', 'insert'] as const)
    for (const action of ['acceptRevision', 'rejectRevision'] as const)
      test(`peer ${decider} ${action === 'acceptRevision' ? 'accepts' : 'rejects'} the ${kind}, then undoes and redoes it`, async () => {
        const r = await room('Alice first');
        try {
          await r.concurrently(proposeDeletion, BOB.suggests);
          const editor = r.editor(decider);
          // A suggestion inside the deletion splits it in two cards; each card is decided.
          const label = kind === 'delete' ? 'Alice' : 'Bob';
          const next = () =>
            editor
              .getReviewItems({ pairReplacements: false })
              .find((item) => item.kind === 'revision' && item.author === label)?.key;
          const decide = action === 'acceptRevision' ? 'acceptReviewItem' : 'rejectReviewItem';
          let cards = 0;
          for (let key = next(); key !== undefined && cards < 4; key = next(), cards += 1)
            expect(editor[decide](key)).toMatchObject({ ok: true });
          expect(cards).toBeGreaterThan(0);
          expect(next()).toBeUndefined();
          r.sync();
          await converged(r);
          const decided = body(r.editor(0));
          expect(body(r.editor(1))).toBe(decided);
          expect(editor.exec({ type: 'undo' }).ok).toBe(true);
          r.sync();
          await converged(r);
          expect(editor.exec({ type: 'redo' }).ok).toBe(true);
          r.sync();
          await converged(r);
          expect(body(r.editor(1))).toBe(decided);
        } finally {
          r.close();
        }
      });

for (const undoer of [0, 1])
  test(`peer ${undoer} undoes and redoes its own edit beside the other's`, async () => {
    const r = await room('Alice first');
    try {
      await r.concurrently(proposeDeletion, BOB.suggests);
      const editor = r.editor(undoer);
      expect(editor.exec({ type: 'undo' }).ok).toBe(true);
      r.sync();
      await converged(r);
      expect(editor.exec({ type: 'redo' }).ok).toBe(true);
      r.sync();
      await converged(r);
      await expectOutcomes(r, 'suggests');
    } finally {
      r.close();
    }
  });

test('a peer that suggests offline and reconnects converges', async () => {
  const r = await room('Alice first');
  try {
    r.pair.pause();
    proposeDeletion(r.editor(0));
    BOB.suggests(r.editor(1));
    r.sync();
    const bob = r.peers.pop()!;
    bob.close();
    const remounted = await r.harness.remount(bob.peer);
    r.peers.push(r.mount(remounted, 'Bob'));
    r.pair.resume();
    r.sync();
    await converged(r);
    await expectOutcomes(r, 'suggests');
  } finally {
    r.close();
  }
});

for (const order of Object.keys(ORDERS) as Order[])
  test(`${order}: a reject while a peer formats the struck text leaves no deleted text outside a deletion`, async () => {
    const r = await room(order);
    try {
      proposeDeletion(r.editor(0));
      r.sync();
      await r.concurrently((editor) => {
        expect(editor.exec({ type: 'resolveAllReviewChanges', action: 'reject' }).ok).toBe(true);
      }, BOB['bolds a word']);
      await converged(r);
      for (const { editor } of r.peers) {
        const xml = await mainXml(editor);
        expect(xml).not.toContain('<w:del ');
        expect(xml).not.toContain('delText');
      }
    } finally {
      r.close();
    }
  });

test('a file with deleted text outside a deletion, or live text inside one, saves valid text', async () => {
  const deletion = 'w:id="1" w:author="Ann" w:date="2020-01-01T00:00:00Z"';
  const harness = createPeerHarness(
    'suggestion-in-concurrent-strike-file',
    {},
    ORDERS['Alice first']
  );
  try {
    const pair = await harness.pair(
      zipDocument(
        '<w:p><w:r><w:t xml:space="preserve">ab </w:t></w:r><w:r><w:delText>gone</w:delText></w:r>' +
          `<w:del ${deletion}><w:r><w:t>kept</w:t></w:r></w:del></w:p>`
      )
    );
    const xml = serializeOoxmlPart(
      harness.packageOf(pair.bob).parts.get(harness.packageOf(pair.bob).mainDocumentPart)!
    );
    harness.expectConverged(pair.alice, pair.bob);
    expect(liveTextInDeletions(xml)).toEqual([]);
    expect(xml).toContain('<w:r><w:t>gone</w:t></w:r>');
    expect(xml).toContain('<w:delText>kept</w:delText>');
  } finally {
    harness.cleanup();
  }
});
