/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// One participant proposes deleting a range that holds an inline content control whole, so the
// control goes inside one w:del. At the same time the other participant types inside the
// control, as ordinary text or as a suggestion. The typed text stays in the one control and
// joins the proposed deletion: a reject restores it in the control, an accept removes it with
// the control. The control never splits into copies with one w:id. Both replicas converge in
// either client order, through live decisions on either peer, undo and redo on either peer,
// a reconnect, a range across paragraphs, and save and reopen.
import { afterAll, expect, test } from 'bun:test';
import { strFromU8, unzipSync } from 'fflate';
import { GlobalRegistrator } from '@happy-dom/global-registrator';
import { createBrowserAutomationHost, createDocxEditor } from '@docx-editor.dev/core/editor';
import { DocxEditor, type RequestContext } from '@docx-editor.dev/editor-api/browser';
import { collaborationModule, reviewModule } from '../../index';
import { createPeerHarness, zipDocument, type Peer } from './document-peer-support';
import { packageFingerprint } from './document-support';

const registered = !GlobalRegistrator.isRegistered;
if (registered) GlobalRegistrator.register();
afterAll(() => {
  if (registered) GlobalRegistrator.unregister();
});

/** "Head " [5,11) "Clause" " tail", then a second paragraph. */
const CONTROL =
  '<w:sdt><w:sdtPr><w:tag w:val="demo"/><w:id w:val="7"/></w:sdtPr>' +
  '<w:sdtContent><w:r><w:t>Clause</w:t></w:r></w:sdtContent></w:sdt>';
const BODY =
  '<w:p><w:r><w:t xml:space="preserve">Head </w:t></w:r>' +
  CONTROL +
  '<w:r><w:t xml:space="preserve"> tail</w:t></w:r></w:p>' +
  '<w:p><w:r><w:t>Next words</w:t></w:r></w:p>';

/** Concurrent inserts at one position order by Yjs client id; tests run both orders. */
const ORDERS = { 'Alice first': { alice: 1, bob: 2 }, 'Bob first': { alice: 2, bob: 1 } };
type Order = keyof typeof ORDERS;
type Editor = ReturnType<typeof createDocxEditor>;

async function room(order: Order = 'Alice first') {
  const harness = createPeerHarness(
    'struck-control-concurrent-edit',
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
      fonts: [],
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
    /** Alice proposes, Bob edits before he receives it, then the two sync. */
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

function select(editor: Editor, paragraph: number, from: number, to = from) {
  const paragraphId = editor.surface!.session.paragraphIds()[paragraph]!;
  editor.surface!.setSelection({
    anchor: { paragraphId, offset: from },
    head: { paragraphId, offset: to },
  });
}

/** In suggesting mode, delete "d Clause t": the range holds the whole control. */
function suggestDeletion(editor: Editor) {
  expect(editor.exec({ type: 'setEditingMode', mode: 'suggesting' }).ok).toBe(true);
  select(editor, 0, 3, 13);
  editor.surface!.deleteBackward();
}

/** A tracked deletion from (first, start) to (last, end) through the automation host. */
function automationDeletion(first: number, start: number, last: number, end: number) {
  return (editor: Editor) => {
    const host = createBrowserAutomationHost(editor);
    const handle = (response: { results: readonly unknown[] }) =>
      (response.results[0] as { value: { handle: never } }).value.handle;
    const doc = handle(host.execute({ operations: [{ op: 'getDocument' }] }));
    const body = handle(host.execute({ operations: [{ op: 'getBody', document: doc }] }));
    const listed = host.execute({ operations: [{ op: 'getParagraphs', body }] }).results[0];
    const paragraphs = (listed as unknown as { value: { handles: never[] } }).value.handles;
    const response = host.execute({
      operations: [
        { op: 'setChangeTrackingMode', mode: 'TrackMineOnly', author: 'Alice' },
        {
          op: 'replaceSpan',
          span: {
            start: { paragraph: paragraphs[first]!, offset: start },
            end: { paragraph: paragraphs[last]!, offset: end },
          },
          text: '',
        },
      ],
    });
    expect(response.ok).toBe(true);
  };
}

/** Bob types "XYZ" inside the control, after "Cla", as ordinary text or as a suggestion. */
const typeInControl = (suggesting: boolean) => (editor: Editor) => {
  if (suggesting) expect(editor.exec({ type: 'setEditingMode', mode: 'suggesting' }).ok).toBe(true);
  select(editor, 0, 8);
  editor.surface!.type('XYZ');
};

async function mainXml(editor: { save(): Promise<ArrayBuffer | Uint8Array> }) {
  return strFromU8(unzipSync(new Uint8Array(await editor.save()))['word/document.xml']!);
}

/** Every control in the saved part, by its w:id: one control never shows twice. */
function controlIds(xml: string): string[] {
  return [...xml.matchAll(/<w:sdtPr>.*?<w:id w:val="(\d+)"\/>/g)].map((match) => match[1]!);
}

/** Both replicas are ready, hold the same tree, and save one copy of the control. */
async function converged(r: Room, controls = 1) {
  for (const { peer } of r.peers) expect(peer.room.session.statusSnapshot().status).toBe('ready');
  const [left, right] = r.peers.map(({ editor }) =>
    packageFingerprint(editor.surface!.session.currentPackage())
  );
  expect(left).toBe(right!);
  for (const { editor } of r.peers) {
    const ids = controlIds(await mainXml(editor));
    expect(ids).toHaveLength(controls);
    expect(new Set(ids).size).toBe(ids.length);
  }
}

const text = async (c: RequestContext) => {
  c.document.body.load('text');
  await c.sync();
  return c.document.body.text;
};

async function decided(bytes: Uint8Array, action: 'acceptAll' | 'rejectAll') {
  const reopened = await DocxEditor.createServer(bytes);
  try {
    return await reopened.run(async (c) => {
      c.document.body.revisions[action]();
      await c.sync();
      return {
        text: await text(c),
        ids: controlIds(strFromU8(unzipSync(await reopened.save())['word/document.xml']!)),
      };
    });
  } finally {
    reopened.dispose();
  }
}

/**
 * Both peers' saved bytes decide, after a reopen, to these texts. A reject keeps the one
 * control; an accept removes it unless `kept`.
 */
async function expectDecisions(r: Room, reject: string, accept: string, kept = false) {
  for (const { editor } of r.peers) {
    const bytes = new Uint8Array(await editor.save());
    expect(await decided(bytes, 'rejectAll')).toEqual({ text: reject, ids: ['7'] });
    expect(await decided(bytes, 'acceptAll')).toEqual({ text: accept, ids: kept ? ['7'] : [] });
  }
}

const REJECTED = 'Head ClaXYZuse tail\rNext words';
const ACCEPTED = 'Heaail\rNext words';

for (const order of Object.keys(ORDERS) as Order[])
  for (const suggesting of [false, true])
    for (const [lane, propose] of [
      ['suggesting mode', suggestDeletion],
      ['automation', automationDeletion(0, 3, 0, 13)],
    ] as const)
      test(`${order}, ${lane}: text a peer ${suggesting ? 'suggests' : 'types'} inside a control struck whole stays in one control`, async () => {
        const r = await room(order);
        try {
          await r.concurrently(propose, typeInControl(suggesting));
          await converged(r);
          const xml = await mainXml(r.peers[1]!.editor);
          // The control stays inside the one deletion, with the typed text in it.
          expect(xml).toMatch(/<w:del [^>]*>(?:(?!<\/w:del>).)*<w:sdt>(?:(?!<\/w:del>).)*XYZ/);
          await expectDecisions(
            r,
            suggesting ? 'Head Clause tail\rNext words' : REJECTED,
            ACCEPTED
          );
        } finally {
          r.close();
        }
      });

for (const decider of [0, 1])
  for (const action of ['acceptAll', 'rejectAll'] as const)
    test(`peer ${decider} decides (${action}) a struck control a peer typed in`, async () => {
      const r = await room();
      try {
        await r.concurrently(suggestDeletion, typeInControl(false));
        await r.peers[decider]!.runtime.run(async (c) => {
          c.document.body.revisions[action]();
          await c.sync();
        });
        r.sync();
        await converged(r, action === 'acceptAll' ? 0 : 1);
        for (const { runtime } of r.peers)
          await runtime.run(async (c) => {
            expect(await text(c)).toBe(action === 'acceptAll' ? ACCEPTED : REJECTED);
          });
        // The decision undoes on the peer that made it, back to one struck control. An undo
        // of an accept in a room also brings back the struck text beside the control, but not
        // as struck text: a limit of undoing an accept, with or without the typing.
        expect(r.peers[decider]!.editor.exec({ type: 'undo' }).ok).toBe(true);
        r.sync();
        await converged(r);
        if (action === 'rejectAll') await expectDecisions(r, REJECTED, ACCEPTED);
        else expect(await mainXml(r.peers[0]!.editor)).toMatch(/<w:del [^>]*><w:sdt>.*ClaXYZuse/);
      } finally {
        r.close();
      }
    });

for (const undoer of [0, 1])
  test(`peer ${undoer} undoes and redoes its edit beside the other's`, async () => {
    const r = await room();
    try {
      await r.concurrently(suggestDeletion, typeInControl(false));
      const editor = r.peers[undoer]!.editor;
      expect(editor.exec({ type: 'undo' }).ok).toBe(true);
      r.sync();
      await converged(r);
      // Without the deletion the typing stays as typed; without the typing the deletion stays.
      if (undoer === 0) await expectDecisions(r, REJECTED, REJECTED, true);
      else await expectDecisions(r, 'Head Clause tail\rNext words', ACCEPTED);
      expect(editor.exec({ type: 'redo' }).ok).toBe(true);
      r.sync();
      await converged(r);
      await expectDecisions(r, REJECTED, ACCEPTED);
    } finally {
      r.close();
    }
  });

test('a peer that types in the control offline and reconnects converges', async () => {
  const r = await room();
  try {
    r.pair.pause();
    suggestDeletion(r.peers[0]!.editor);
    typeInControl(false)(r.peers[1]!.editor);
    r.sync();
    // Bob's session closes with his typing held back, then reconnects on the same replica.
    const bob = r.peers.pop()!;
    bob.close();
    const remounted = await r.harness.remount(bob.peer);
    r.peers.push(r.mount(remounted, 'Bob'));
    r.pair.resume();
    r.sync();
    await converged(r);
    await expectDecisions(r, REJECTED, ACCEPTED);
  } finally {
    r.close();
  }
});

test('a deletion across paragraphs that holds the control whole keeps one control', async () => {
  const r = await room();
  try {
    await r.concurrently((editor) => {
      expect(editor.exec({ type: 'setEditingMode', mode: 'suggesting' }).ok).toBe(true);
      const [first, second] = editor.surface!.session.paragraphIds();
      editor.surface!.setSelection({
        anchor: { paragraphId: first!, offset: 3 },
        head: { paragraphId: second!, offset: 5 },
      });
      editor.surface!.deleteBackward();
    }, typeInControl(false));
    await converged(r);
    await expectDecisions(r, REJECTED, 'Heawords');
  } finally {
    r.close();
  }
});

test('typing inside a control struck from inside stays out of the strike', async () => {
  const r = await room();
  try {
    // The range is the control's content alone, so the strike goes inside the control.
    await r.concurrently((editor) => {
      expect(editor.exec({ type: 'setEditingMode', mode: 'suggesting' }).ok).toBe(true);
      select(editor, 0, 5, 11);
      editor.surface!.deleteBackward();
    }, typeInControl(false));
    await converged(r);
    await expectDecisions(r, REJECTED, 'Head XYZ tail\rNext words', true);
  } finally {
    r.close();
  }
});
