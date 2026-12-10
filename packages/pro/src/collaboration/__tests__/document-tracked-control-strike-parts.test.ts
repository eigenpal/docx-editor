/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// A tracked deletion inside one paragraph over a whole inline content control, in a room.
//
// A control that holds one end of a bookmark (`w:bookmarkStart`, ECMA-376 Part 1, 17.13.6.2)
// is struck from inside, so Accept on either peer keeps both ends. A control that holds an
// `sdtLocked` control (`w:lock`, 17.5.2.23) refuses the deletion on the proposing peer and
// changes nothing on either. Both replicas converge through concurrent typing, undo, redo,
// and save and reopen.
import { afterAll, expect, test } from 'bun:test';
import { strFromU8, unzipSync } from 'fflate';
import { GlobalRegistrator } from '@happy-dom/global-registrator';
import { createDocxEditor } from '@docx-editor.dev/core/editor';
import { canonicalOoxmlFingerprint, readOoxmlPackage } from '@docx-editor.dev/core/store';
import {
  DocxEditor,
  DocxEditorError,
  type RequestContext,
} from '@docx-editor.dev/editor-api/browser';
import { collaborationModule, reviewModule } from '../../index';
import { createPeerHarness, zipDocument, type Peer } from './document-peer-support';

const registered = !GlobalRegistrator.isRegistered;
if (registered) GlobalRegistrator.register();
afterAll(() => {
  if (registered) GlobalRegistrator.unregister();
});

const run = (text: string) => `<w:r><w:t xml:space="preserve">${text}</w:t></w:r>`;
const BOOKMARKED =
  `<w:p>${run('He')}<w:sdt><w:sdtPr/><w:sdtContent><w:bookmarkStart w:id="1" w:name="mark"/>` +
  `${run('Control')}</w:sdtContent></w:sdt>${run(' Ta')}<w:bookmarkEnd w:id="1"/>${run('il')}</w:p>` +
  `<w:p>${run('Other')}</w:p>`;
const LOCKED_BOOKMARKED = BOOKMARKED.replace(
  '<w:sdtPr/>',
  '<w:sdtPr><w:lock w:val="contentLocked"/></w:sdtPr>'
);
const NESTED =
  `<w:p>${run('ab')}<w:sdt><w:sdtPr/><w:sdtContent>${run('Outer ')}` +
  `<w:sdt><w:sdtPr><w:lock w:val="sdtLocked"/></w:sdtPr><w:sdtContent>${run('Inner')}` +
  `</w:sdtContent></w:sdt></w:sdtContent></w:sdt>${run('cd')}</w:p>` +
  `<w:p>${run('Other')}</w:p>`;
/** A `w:sdt` inside a `w:del`, with no `w:del` closed between them. */
const STRUCK_WHOLE = /<w:del [^>]*>(?:(?!<\/w:del>).)*<w:sdt>/;

async function room(body: string) {
  const harness = createPeerHarness('tracked-control-strike-parts', { offlineEditing: true });
  const pair = await harness.pair(zipDocument(body));
  const mount = (peer: Peer, author: string) => {
    peer.detach();
    const container = document.createElement('div');
    document.body.appendChild(container);
    const editor = createDocxEditor({
      container,
      document: peer.room.document,
      modules: [reviewModule(), collaborationModule({ session: peer.room.session })],
    });
    const runtime = DocxEditor.createBrowser(editor, { author, revisionTextView: 'original' });
    return {
      editor,
      runtime,
      peer,
      close() {
        runtime.dispose();
        editor.destroy();
        container.remove();
      },
    };
  };
  const peers = [mount(pair.alice, 'Alice'), mount(pair.bob, 'Bob')] as const;
  const sync = () => {
    for (const { peer } of peers) peer.room.session.flushPendingJournals();
  };
  return {
    pair,
    peers,
    sync,
    close() {
      for (const peer of peers) peer.close();
      harness.cleanup();
    },
  };
}
type Room = Awaited<ReturnType<typeof room>>;
type Edit = (c: RequestContext) => Promise<void>;

async function mainXml(editor: { save(): Promise<ArrayBuffer | Uint8Array> }) {
  const xml = strFromU8(unzipSync(new Uint8Array(await editor.save()))['word/document.xml']!);
  return xml.slice(xml.indexOf('<w:body>'), xml.indexOf('</w:body>'));
}

/** Both replicas are ready and hold the same canonical tree. Answers its fingerprint. */
async function converged(r: Room): Promise<string> {
  const prints: string[] = [];
  for (const { peer, editor } of r.peers) {
    expect(peer.room.session.statusSnapshot().status).toBe('ready');
    const loaded = readOoxmlPackage(new Uint8Array(await editor.save()));
    if (!loaded.ok) throw new Error(loaded.reason);
    prints.push(
      canonicalOoxmlFingerprint(loaded.package.parts.get(loaded.package.mainDocumentPart)!)
    );
  }
  expect(prints[0]).toBe(prints[1]);
  return prints[0]!;
}

/** A tracked deletion of the first paragraph's text, from its first word through its last. */
const strikeFirstParagraph =
  (from: string, to: string): Edit =>
  async (c) => {
    c.document.changeTrackingMode = 'TrackMineOnly';
    const range = c.document.body
      .search(from)
      .getFirst()
      .expandTo(c.document.body.search(to).getFirst());
    range.delete();
    await c.sync();
  };

const typeAtEnd =
  (index: number, words: string): Edit =>
  async (c) => {
    const paragraphs = c.document.body.paragraphs;
    paragraphs.load('items');
    await c.sync();
    paragraphs.items[index]!.insertText(words, 'End');
    await c.sync();
  };

const decideAll =
  (action: 'acceptAll' | 'rejectAll'): Edit =>
  async (c) => {
    c.document.body.revisions[action]();
    await c.sync();
  };

async function reopenedXml(bytes: Uint8Array, action: 'acceptAll' | 'rejectAll') {
  const reopened = await DocxEditor.createServer(bytes);
  try {
    await reopened.run(decideAll(action));
    return await mainXml(reopened);
  } finally {
    reopened.dispose();
  }
}

for (const [decision, kept] of [
  ['acceptAll', false],
  ['rejectAll', true],
] as const) {
  test(`a control with a bookmark start is struck from inside; ${decision} on the other peer keeps both ends`, async () => {
    const r = await room(BOOKMARKED);
    try {
      r.pair.pause();
      await r.peers[0].runtime.run(strikeFirstParagraph('He', 'Tail'));
      await r.peers[1].runtime.run(typeAtEnd(0, '!'));
      r.sync();
      r.pair.resume();
      r.sync();
      await converged(r);
      const struck = await mainXml(r.peers[1].editor);
      expect(struck).not.toMatch(STRUCK_WHOLE);
      expect(struck).toContain('!');

      await r.peers[1].runtime.run(decideAll(decision));
      r.sync();
      await converged(r);
      const xml = await mainXml(r.peers[0].editor);
      expect(xml).toContain('<w:bookmarkStart w:id="1" w:name="mark"/>');
      expect(xml).toContain('<w:bookmarkEnd w:id="1"/>');
      expect(xml.includes('Control')).toBe(kept);
      expect(xml).toContain('!');
    } finally {
      r.close();
    }
  });
}

test('a peer typing inside the control struck from inside converges, and its text survives reject', async () => {
  const r = await room(BOOKMARKED);
  try {
    r.pair.pause();
    await r.peers[0].runtime.run(strikeFirstParagraph('He', 'Tail'));
    await r.peers[1].runtime.run(async (c) => {
      c.document.body.search('Control').getFirst().insertText('Z', 'End');
      await c.sync();
    });
    r.sync();
    r.pair.resume();
    r.sync();
    await converged(r);
    await r.peers[1].runtime.run(decideAll('rejectAll'));
    r.sync();
    await converged(r);
    const xml = await mainXml(r.peers[0].editor);
    expect(xml).toContain('Z');
    expect(xml.match(/<w:sdt>/g)).toHaveLength(1);
    expect(xml).toContain('<w:bookmarkStart w:id="1" w:name="mark"/>');
  } finally {
    r.close();
  }
});

test('undo and redo of the strike converge, and the saved bytes decide with both ends kept', async () => {
  const r = await room(BOOKMARKED);
  try {
    const original = await converged(r);
    await r.peers[0].runtime.run(strikeFirstParagraph('He', 'Tail'));
    r.sync();
    const struck = await converged(r);
    expect(struck).not.toBe(original);
    expect(r.peers[0].editor.exec({ type: 'undo' }).ok).toBe(true);
    r.sync();
    expect(await converged(r)).toBe(original);
    expect(r.peers[0].editor.exec({ type: 'redo' }).ok).toBe(true);
    r.sync();
    expect(await converged(r)).toBe(struck);

    for (const { editor } of r.peers) {
      const bytes = new Uint8Array(await editor.save());
      for (const action of ['acceptAll', 'rejectAll'] as const) {
        const xml = await reopenedXml(bytes, action);
        expect(xml).toContain('<w:bookmarkStart w:id="1" w:name="mark"/>');
        expect(xml).toContain('<w:bookmarkEnd w:id="1"/>');
      }
    }
  } finally {
    r.close();
  }
});

test('a control with an sdtLocked control refuses the strike, and a concurrent edit converges', async () => {
  const r = await room(NESTED);
  try {
    const original = await mainXml(r.peers[0].editor);
    let refusal: unknown = null;
    try {
      await r.peers[0].runtime.run(strikeFirstParagraph('ab', 'cd'));
    } catch (error) {
      refusal = error;
    }
    expect(refusal).toBeInstanceOf(DocxEditorError);
    expect((refusal as DocxEditorError).code).toBe('GeneralException');
    expect((refusal as DocxEditorError).debugInfo?.innerError?.code).toBe('edit.protected-content');
    r.sync();
    await converged(r);
    expect(await mainXml(r.peers[1].editor)).toBe(original);

    await r.peers[1].runtime.run(typeAtEnd(0, '!'));
    r.sync();
    await converged(r);
    const xml = await mainXml(r.peers[0].editor);
    expect(xml).not.toContain('<w:del ');
    expect(xml).toContain('<w:lock w:val="sdtLocked"/>');
  } finally {
    r.close();
  }
});

test('a contentLocked control with a bookmark start refuses the strike with edit.unsupported-content', async () => {
  const r = await room(LOCKED_BOOKMARKED);
  try {
    const original = await mainXml(r.peers[0].editor);
    let refusal: unknown = null;
    try {
      await r.peers[0].runtime.run(strikeFirstParagraph('He', 'Tail'));
    } catch (error) {
      refusal = error;
    }
    expect(refusal).toBeInstanceOf(DocxEditorError);
    expect((refusal as DocxEditorError).debugInfo?.innerError?.code).toBe(
      'edit.unsupported-content'
    );
    r.sync();
    await converged(r);
    expect(await mainXml(r.peers[1].editor)).toBe(original);
  } finally {
    r.close();
  }
});
