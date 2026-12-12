/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// A tracked deletion strikes an inline content control whole: w:del > w:sdt. A participant who
// types with the caret inside that control gets the text beside the deletion, as from any
// struck text, never inside the deleted control. Both replicas converge through concurrent
// decisions on the deletion, undo and redo, a reconnect, and save and reopen.
import { afterAll, expect, test } from 'bun:test';
import { strFromU8, unzipSync } from 'fflate';
import { GlobalRegistrator } from '@happy-dom/global-registrator';
import { createDocxEditor } from '@docx-editor.dev/core/editor';
import { collaborationModule, reviewModule } from '../../index';
import { createPeerHarness, zipDocument, type Peer } from './document-peer-support';
import { packageFingerprint } from './document-support';

const registered = !GlobalRegistrator.isRegistered;
if (registered) GlobalRegistrator.register();
afterAll(() => {
  if (registered) GlobalRegistrator.unregister();
});

/** "Head " [5,14) struck control "ClaXYZuse" " tail". */
const BODY =
  '<w:p><w:r><w:t xml:space="preserve">Head </w:t></w:r>' +
  '<w:del w:id="7" w:author="Carol" w:date="2026-03-26T11:00:00Z">' +
  '<w:sdt><w:sdtPr><w:tag w:val="demo"/><w:id w:val="9"/></w:sdtPr><w:sdtContent>' +
  '<w:r><w:delText>ClaXYZuse</w:delText></w:r></w:sdtContent></w:sdt></w:del>' +
  '<w:r><w:t xml:space="preserve"> tail</w:t></w:r></w:p>';

type Editor = ReturnType<typeof createDocxEditor>;

async function room() {
  const harness = createPeerHarness('struck-control-typing', { offlineEditing: true });
  const pair = await harness.pair(zipDocument(BODY));
  const containers: HTMLElement[] = [];
  const mount = (peer: Peer, author: string): Editor => {
    peer.detach();
    const container = document.createElement('div');
    document.body.appendChild(container);
    containers.push(container);
    return createDocxEditor({
      author,
      container,
      fonts: [],
      document: peer.room.document,
      modules: [reviewModule(), collaborationModule({ session: peer.room.session })],
    });
  };
  const alice = mount(pair.alice, 'Alice');
  const bob = mount(pair.bob, 'Bob');
  const sync = () => {
    pair.alice.room.session.flushPendingJournals();
    pair.bob.room.session.flushPendingJournals();
  };
  return {
    pair,
    alice,
    bob,
    sync,
    close() {
      alice.destroy();
      bob.destroy();
      for (const container of containers) container.remove();
      harness.cleanup();
    },
  };
}

function caret(editor: Editor, offset: number): void {
  const paragraphId = editor.surface!.session.paragraphIds()[0]!;
  editor.surface!.setSelection({
    anchor: { paragraphId, offset },
    head: { paragraphId, offset },
  });
}

function text(editor: Editor): string {
  return editor.surface!.session.bodyText();
}

async function markup(editor: Editor): Promise<string> {
  return strFromU8(unzipSync(new Uint8Array(await editor.save()))['word/document.xml']!);
}

/** The typed text sits outside the deletion, and the struck control keeps only struck text. */
function expectBesideDeletion(xml: string, typed: string): void {
  const deletion = /<w:del\b[^>]*>(.*?)<\/w:del>/.exec(xml)?.[1] ?? '';
  expect(deletion).toContain('<w:delText>ClaXYZuse</w:delText>');
  expect(deletion).not.toMatch(/<w:t[ >]/);
  expect(deletion).not.toContain('<w:ins');
  expect(xml).toContain(typed);
  expect(xml.match(/<w:sdt>/g)?.length).toBe(1);
}

function expectConverged(r: Awaited<ReturnType<typeof room>>): void {
  r.sync();
  expect(text(r.alice)).toBe(text(r.bob));
  expect(packageFingerprint(r.alice.surface!.session.currentPackage())).toBe(
    packageFingerprint(r.bob.surface!.session.currentPackage())
  );
}

for (const mode of ['editing', 'suggesting'] as const) {
  test(`${mode}: typing inside a struck control lands after the deletion on both peers`, async () => {
    const r = await room();
    try {
      if (mode === 'suggesting') {
        expect(r.bob.exec({ type: 'setEditingMode', mode: 'suggesting' }).ok).toBe(true);
      }
      caret(r.bob, 11);
      r.bob.surface!.type('W');
      expectConverged(r);
      expect(text(r.alice)).toBe('Head ClaXYZuseW tail');
      for (const editor of [r.alice, r.bob]) expectBesideDeletion(await markup(editor), 'W');
      if (mode === 'suggesting') {
        expect(await markup(r.alice)).toMatch(
          /<\/w:del><w:ins [^>]*w:author="Bob"[^>]*><w:r><w:t>W/
        );
      }

      // Undo and redo on the typing peer converge too.
      r.bob.surface!.undo();
      expectConverged(r);
      expect(text(r.alice)).toBe('Head ClaXYZuse tail');
      r.bob.surface!.redo();
      expectConverged(r);
      expect(text(r.alice)).toBe('Head ClaXYZuseW tail');

      // Save and reopen keeps the typed text outside the deleted control.
      const reopened = createDocxEditor({
        author: 'Dana',
        container: document.body.appendChild(document.createElement('div')),
        fonts: [],
        document: new Uint8Array(await r.alice.save()),
      });
      try {
        expect(text(reopened)).toBe('Head ClaXYZuseW tail');
        expectBesideDeletion(await markup(reopened), 'W');
      } finally {
        reopened.destroy();
      }
    } finally {
      r.close();
    }
  });
}

for (const decision of ['accept', 'reject'] as const) {
  test(`typing inside the struck control while the other peer ${decision}s the deletion converges`, async () => {
    const r = await room();
    try {
      r.pair.pause();
      caret(r.bob, 11);
      r.bob.surface!.type('W');
      const decided = r.alice.exec({
        type: decision === 'accept' ? 'acceptAllRevisions' : 'rejectAllRevisions',
      });
      expect(decided.ok).toBe(true);
      r.sync();
      r.pair.resume();
      expectConverged(r);
      // The typed text never joined the deletion, so the decision on it leaves the text alone.
      expect(text(r.alice)).toBe(decision === 'accept' ? 'Head W tail' : 'Head ClaXYZuseW tail');
      expect(await markup(r.alice)).not.toMatch(/<w:del\b/);
    } finally {
      r.close();
    }
  });
}

test('typing inside the struck control while offline converges after reconnect', async () => {
  const r = await room();
  try {
    r.pair.pause();
    caret(r.bob, 8);
    r.bob.surface!.type('W');
    caret(r.alice, 2);
    r.alice.surface!.type('A');
    r.sync();
    r.pair.resume();
    expectConverged(r);
    expect(text(r.alice)).toBe('HeAad ClaXYZuseW tail');
    expectBesideDeletion(await markup(r.bob), 'W');
  } finally {
    r.close();
  }
});
