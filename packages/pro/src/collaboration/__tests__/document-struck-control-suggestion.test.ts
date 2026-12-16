/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// One participant proposes deleting text that holds a whole inline content control (w:sdt,
// CT_SdtRun, ECMA-376 Part 1 §17.5.2.31), so the w:del (§17.13.5.14) goes around the control.
// At the same time the other participant suggests text inside the control. The merge keeps one
// control with its one w:id (§17.5.2.18): the strike becomes a strike of the control's content
// (w:sdtContent, §17.5.2.36), around and beside the suggestion. Reject restores the control and
// accept keeps it with the suggested text. Struck text saves as w:delText (§17.3.3.7). Both
// replicas converge in both client orders, through live decisions, undo, redo, follow-up edits,
// a reconnect, and save and reopen.
import { afterAll, expect, test } from 'bun:test';
import { strFromU8, unzipSync } from 'fflate';
import { GlobalRegistrator } from '@happy-dom/global-registrator';
import { createDocxEditor } from '@docx-editor.dev/core/editor';
import { DocxEditor, type Range, type RequestContext } from '@docx-editor.dev/editor-api/browser';
import { collaborationModule, reviewModule } from '../../index';
import { createPeerHarness, zipDocument, type Peer } from './document-peer-support';
import { packageFingerprint } from './document-support';

const registered = !GlobalRegistrator.isRegistered;
if (registered) GlobalRegistrator.register();
afterAll(() => {
  if (registered) GlobalRegistrator.unregister();
});

const CONTROL_ID = '24784926';
const BODY =
  '<w:p><w:r><w:t xml:space="preserve">Sources (e.g. </w:t></w:r>' +
  `<w:sdt><w:sdtPr><w:id w:val="${CONTROL_ID}"/><w:tag w:val="fill"/><w:showingPlcHdr/><w:text/></w:sdtPr>` +
  '<w:sdtContent><w:r><w:t>SOPs, playbooks</w:t></w:r></w:sdtContent></w:sdt>' +
  '<w:r><w:t>)</w:t></w:r></w:p>' +
  '<w:p><w:r><w:t>Next</w:t></w:r></w:p>';
const ORIGINAL = 'Sources (e.g. SOPs, playbooks)\rNext';

/** Concurrent inserts at one position order by Yjs client id; tests run both orders. */
const ORDERS = { 'Alice first': { alice: 1, bob: 2 }, 'Bob first': { alice: 2, bob: 1 } };
type Order = keyof typeof ORDERS;
type Edit = (c: RequestContext) => Promise<void>;

async function room(order: Order = 'Alice first') {
  const harness = createPeerHarness(
    'struck-control-suggestion',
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
    const runtime = DocxEditor.createBrowser(editor, { author, revisionTextView: 'original' });
    return {
      peer,
      editor,
      runtime,
      close() {
        runtime.dispose();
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
    async concurrently(alice: Edit, bob: Edit) {
      pair.pause();
      await peers[0]!.runtime.run(alice);
      await peers[1]!.runtime.run(bob);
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

const tracked =
  (word: string, change: (range: Range) => void): Edit =>
  async (c) => {
    c.document.changeTrackingMode = 'TrackMineOnly';
    const found = c.document.body.search(word).getFirst();
    await c.sync();
    change(found);
    await c.sync();
  };

/** Alice's edits, each striking the whole control. */
const ALICE = {
  'deletes across the control': tracked('(e.g. SOPs, playbooks)', (range) => range.delete()),
  'replaces the control text': tracked('SOPs, playbooks', (range) =>
    range.insertText('Confluence pages', 'Replace')
  ),
} as const;
type AliceEdit = keyof typeof ALICE;
const ACCEPTED: Record<AliceEdit, string> = {
  'deletes across the control': 'Sources BEN \rNext',
  'replaces the control text': 'Sources (e.g. BEN Confluence pages)\rNext',
};
/** Bob suggests text inside the control. */
const BOB = tracked('playbooks', (range) => range.insertText('BEN ', 'Before'));

async function mainXml(editor: { save(): Promise<ArrayBuffer | Uint8Array> }) {
  return strFromU8(unzipSync(new Uint8Array(await editor.save()))['word/document.xml']!);
}

/** Live text elements inside a deletion: every one breaks §17.3.3.7. */
function liveTextInDeletions(xml: string): string[] {
  return [...xml.matchAll(/<w:del [^>]*>((?:(?!<\/w:del>).)*)<\/w:del>/g)].flatMap((match) =>
    [...match[1]!.matchAll(/<w:t(?:\s[^>]*)?>([^<]*)<\/w:t>/g)].map((text) => text[1]!)
  );
}

const controls = (xml: string) => xml.split(`<w:id w:val="${CONTROL_ID}"/>`).length - 1;

/** Both replicas are ready, hold the same tree, and save one control and valid struck text. */
async function converged(r: Room, expectedControls = 1) {
  for (const { peer } of r.peers) expect(peer.room.session.statusSnapshot().status).toBe('ready');
  const [left, right] = r.peers.map(({ editor }) =>
    packageFingerprint(editor.surface!.session.currentPackage())
  );
  expect(left).toBe(right!);
  for (const { editor } of r.peers) {
    const xml = await mainXml(editor);
    expect(controls(xml)).toBe(expectedControls);
    expect(liveTextInDeletions(xml)).toEqual([]);
  }
}

async function decided(bytes: Uint8Array, action: 'acceptAll' | 'rejectAll') {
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

/** Both peers' saved bytes reopen with one control and decide to the expected texts. */
async function expectDecisions(r: Room, accept: string, reject = ORIGINAL) {
  for (const { editor } of r.peers) {
    const bytes = new Uint8Array(await editor.save());
    expect(await decided(bytes, 'rejectAll')).toBe(reject);
    expect(await decided(bytes, 'acceptAll')).toBe(accept);
  }
}

const body = (r: Room, index: number) => r.peers[index]!.editor.surface!.session.bodyText();

for (const order of Object.keys(ORDERS) as Order[])
  for (const edit of Object.keys(ALICE) as AliceEdit[])
    test(`${order}: Alice ${edit} while Bob suggests text inside the control`, async () => {
      const r = await room(order);
      try {
        await r.concurrently(ALICE[edit], BOB);
        await converged(r);
        const xml = await mainXml(r.peers[0]!.editor);
        // The suggestion sits inside the one control, between the struck pieces of its text.
        expect(xml).toMatch(
          /<w:sdtContent><w:del [^>]*>.*SOPs, .*<w:ins [^>]*>.*BEN .*<w:del [^>]*>.*playbooks.*<\/w:sdtContent>/
        );
        await expectDecisions(r, ACCEPTED[edit]);
      } finally {
        r.close();
      }
    });

test('a whole control struck with no concurrent edit stays inside the deletion', async () => {
  const r = await room();
  try {
    await r.peers[0]!.runtime.run(ALICE['deletes across the control']);
    r.sync();
    await converged(r);
    expect(await mainXml(r.peers[1]!.editor)).toMatch(
      /<w:del [^>]*><w:r><w:delText[^>]*>\(e\.g\. <\/w:delText><\/w:r><w:sdt>/
    );
    await expectDecisions(r, 'Sources \rNext');
  } finally {
    r.close();
  }
});

for (const decider of [0, 1])
  for (const action of ['accept', 'reject'] as const)
    test(`peer ${decider} ${action}s all after the merge, then undoes and redoes it`, async () => {
      const r = await room();
      try {
        await r.concurrently(ALICE['deletes across the control'], BOB);
        const editor = r.peers[decider]!.editor;
        expect(editor.exec({ type: 'resolveAllReviewChanges', action }).ok).toBe(true);
        r.sync();
        await converged(r);
        const after = body(r, 0);
        expect(after).toBe(
          action === 'accept' ? 'Sources BEN \nNext' : 'Sources (e.g. SOPs, playbooks)\nNext'
        );
        expect(body(r, 1)).toBe(after);
        expect(editor.exec({ type: 'undo' }).ok).toBe(true);
        r.sync();
        await converged(r);
        await expectDecisions(r, ACCEPTED['deletes across the control']);
        expect(editor.exec({ type: 'redo' }).ok).toBe(true);
        r.sync();
        await converged(r);
        expect(body(r, 1)).toBe(after);
      } finally {
        r.close();
      }
    });

for (const undoer of [0, 1])
  test(`peer ${undoer} undoes and redoes its own edit after the merge`, async () => {
    const r = await room();
    try {
      await r.concurrently(ALICE['deletes across the control'], BOB);
      const editor = r.peers[undoer]!.editor;
      expect(editor.exec({ type: 'undo' }).ok).toBe(true);
      r.sync();
      await converged(r);
      // Without Bob's suggestion the strike covers the whole control again; without Alice's
      // strike Bob's suggestion stands alone in the control.
      await expectDecisions(
        r,
        undoer === 1 ? 'Sources \rNext' : 'Sources (e.g. SOPs, BEN playbooks)\rNext'
      );
      expect(editor.exec({ type: 'redo' }).ok).toBe(true);
      r.sync();
      await converged(r);
      await expectDecisions(r, ACCEPTED['deletes across the control']);
    } finally {
      r.close();
    }
  });

test('a later suggestion inside the merged control keeps one control', async () => {
  const r = await room();
  try {
    await r.concurrently(ALICE['deletes across the control'], BOB);
    await r.peers[1]!.runtime.run(
      tracked('playbooks', (range) => range.insertText('MORE ', 'Before'))
    );
    r.sync();
    await converged(r);
    await expectDecisions(r, 'Sources BEN MORE \rNext');
  } finally {
    r.close();
  }
});

test('a peer that suggests offline and reconnects converges on one control', async () => {
  const r = await room();
  try {
    r.pair.pause();
    await r.peers[0]!.runtime.run(ALICE['deletes across the control']);
    await r.peers[1]!.runtime.run(BOB);
    r.sync();
    const bob = r.peers.pop()!;
    bob.close();
    const remounted = await r.harness.remount(bob.peer);
    r.peers.push(r.mount(remounted, 'Bob'));
    r.pair.resume();
    r.sync();
    await converged(r);
    await expectDecisions(r, ACCEPTED['deletes across the control']);
  } finally {
    r.close();
  }
});

/** Decides every review card of one author on one peer. */
function decideCards(r: Room, peer: number, author: string, action: 'accept' | 'reject') {
  const editor = r.peers[peer]!.editor;
  const next = () =>
    editor
      .getReviewItems({ pairReplacements: false })
      .find((item) => item.kind === 'revision' && item.author === author)?.key;
  const decide = action === 'accept' ? 'acceptReviewItem' : 'rejectReviewItem';
  let cards = 0;
  for (let key = next(); key !== undefined && cards < 8; key = next(), cards += 1)
    expect(editor[decide](key)).toMatchObject({ ok: true });
  expect(cards).toBeGreaterThan(0);
  r.sync();
}

for (const edit of Object.keys(ALICE) as AliceEdit[]) {
  const struckWhole =
    edit === 'deletes across the control'
      ? 'Sources \rNext'
      : 'Sources (e.g. Confluence pages)\rNext';
  test(`Alice ${edit}: rejecting Bob's suggestion strikes the whole control again`, async () => {
    const r = await room();
    try {
      await r.concurrently(ALICE[edit], BOB);
      decideCards(r, 1, 'Bob', 'reject');
      await converged(r);
      await expectDecisions(r, struckWhole);
    } finally {
      r.close();
    }
  });

  test(`Alice ${edit}: accepting Bob's suggestion keeps it in the control`, async () => {
    const r = await room();
    try {
      await r.concurrently(ALICE[edit], BOB);
      decideCards(r, 0, 'Bob', 'accept');
      await converged(r);
      await expectDecisions(r, ACCEPTED[edit], 'Sources (e.g. SOPs, BEN playbooks)\rNext');
    } finally {
      r.close();
    }
  });

  // Accepting a deletion also removes a suggestion typed into it, with or without a control;
  // the control stays one element.
  test(`Alice ${edit}: accepting only Alice's cards keeps one control`, async () => {
    const r = await room();
    try {
      await r.concurrently(ALICE[edit], BOB);
      decideCards(r, 1, 'Alice', 'accept');
      await converged(r);
      expect(body(r, 0)).not.toContain('SOPs');
    } finally {
      r.close();
    }
  });

  test(`Alice ${edit}: an edit elsewhere in the paragraph, then Bob's undo, strikes the whole control`, async () => {
    const r = await room();
    try {
      await r.concurrently(ALICE[edit], BOB);
      await r.peers[0]!.runtime.run(async (c) => {
        c.document.changeTrackingMode = 'Off';
        c.document.body.paragraphs.getFirst().insertText('Z', 'Start');
        await c.sync();
      });
      r.sync();
      await converged(r);
      expect(r.peers[1]!.editor.exec({ type: 'undo' }).ok).toBe(true);
      r.sync();
      await converged(r);
      await expectDecisions(r, `Z${struckWhole}`, `Z${ORIGINAL}`);
    } finally {
      r.close();
    }
  });
}

test('a property change on a control or a link reaches the peer', async () => {
  const r = await room();
  try {
    await r.peers[0]!.runtime.run(async (c) => {
      c.document.contentControls.getFirst().tag = 'changed';
      const found = c.document.body.search('Next').getFirst();
      await c.sync();
      found.hyperlink = 'https://example.com/next';
      await c.sync();
    });
    r.sync();
    await converged(r);
    for (const { editor } of r.peers) {
      const xml = await mainXml(editor);
      expect(xml).toContain('<w:tag w:val="changed"/>');
      expect(xml).toContain('<w:hyperlink');
    }
  } finally {
    r.close();
  }
});
