/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
import { afterEach, expect, test } from 'bun:test';
import { GlobalRegistrator } from '@happy-dom/global-registrator';
import { createDocxEditor } from '@docx-editor.dev/core/editor';
import { strFromU8, unzipSync } from 'fflate';
import { applyAwarenessUpdate, encodeAwarenessUpdate } from 'y-protocols/awareness';
import { reviewModule } from '../../review/review-module.ts';
import { collaborationModule } from '../collaboration-module.ts';
import { createPeerHarness, type Peer, R, REL, W, zipDocument } from './document-peer-support.ts';

if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();
const harness = createPeerHarness('block-comments', { offlineEditing: true });
type Editor = ReturnType<typeof createDocxEditor>;
const editors: Editor[] = [];

afterEach(() => {
  for (const editor of editors.splice(0)) editor.destroy();
  harness.cleanup();
});

const paragraph = (s: string) => `<w:p><w:r><w:t>${s}</w:t></w:r></w:p>`;
const source = zipDocument(
  paragraph('Before') +
    '<w:commentRangeStart w:id="7" w:displacedByCustomXml="next"/>' +
    `<w:customXml w:element="hours">${paragraph('north gate')}</w:customXml>` +
    '<w:commentRangeEnd w:id="7" w:displacedByCustomXml="prev"/>' +
    '<w:p><w:r><w:commentReference w:id="7"/><w:t>After</w:t></w:r></w:p>',
  {
    overrides:
      '<Override PartName="/word/comments.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.comments+xml"/>',
    documentRels: `<Relationships xmlns="${REL}"><Relationship Id="review" Type="${R}/comments" Target="comments.xml"/></Relationships>`,
    extraXml: {
      'word/comments.xml': `<w:comments xmlns:w="${W}"><w:comment w:author="Sam" w:id="7">${paragraph('Check hours')}</w:comment></w:comments>`,
    },
  }
);

function open(peer: Peer) {
  peer.detach();
  const editor = createDocxEditor({
    container: document.createElement('div'),
    fonts: [],
    document: peer.room.document,
    modules: [reviewModule(), collaborationModule({ session: peer.room.session })],
  });
  editors.push(editor);
  return editor;
}

function checkRange(editor: Editor, text: string) {
  const surface = editor.surface!;
  surface.layout();
  const paragraphId = surface.session.paragraphIds()[1]!;
  expect(surface.session.bodyText()).toBe('Before\n' + text + '\nAfter');
  const cards = editor.getReviewItems();
  expect(cards).toHaveLength(1);
  const card = cards[0]!;
  expect(card.item).toMatchObject({
    kind: 'comment',
    id: '7',
    orphaned: false,
    range: {
      start: { paragraphId, offset: 0 },
      end: { paragraphId, offset: text.length },
    },
  });
  expect(editor.setActiveReviewItem(card.key).ok).toBe(true);
}

async function saved(editor: Editor, text: string) {
  checkRange(editor, text);
  const bytes = await editor.save();
  const reopened = createDocxEditor({
    container: document.createElement('div'),
    fonts: [],
    document: bytes,
    modules: [reviewModule()],
  });
  try {
    checkRange(reopened, text);
  } finally {
    reopened.destroy();
  }
  const xml = strFromU8(unzipSync(new Uint8Array(bytes))['word/document.xml']!);
  expect(xml).toContain('w:displacedByCustomXml="next"');
  expect(xml).toContain('w:displacedByCustomXml="prev"');
  return xml;
}

test('a comment around custom XML follows concurrent edits, undo, redo, and a new connection', async () => {
  const peers = await harness.pair(source);
  const alice = open(peers.alice);
  const bob = open(peers.bob);
  const verify = async (text: string) => {
    peers.alice.room.session.flushPendingJournals();
    peers.bob.room.session.flushPendingJournals();
    const xml = await saved(alice, text);
    expect(await saved(bob, text)).toBe(xml);
    return xml;
  };
  await verify('north gate');
  const paragraphId = alice.surface!.session.paragraphIds()[1]!;
  alice.surface!.setSelection({
    anchor: { paragraphId, offset: 1 },
    head: { paragraphId, offset: 2 },
  });
  applyAwarenessUpdate(
    peers.bob.awareness,
    encodeAwarenessUpdate(peers.alice.awareness, [peers.alice.ydoc.clientID]),
    'test'
  );
  const remote = peers.bob.room.session.remoteSelections()[0]!;
  const nodeId = bob.surface!.session.paragraphIds()[1]!;
  expect(remote.anchor).toMatchObject({ nodeId, offset: 1 });
  expect(remote.head).toMatchObject({ nodeId, offset: 2 });
  peers.pause();
  alice.surface!.deleteForward();
  const end = { paragraphId: nodeId, offset: 10 };
  bob.surface!.setSelection({ anchor: end, head: end });
  bob.surface!.type('s');
  peers.resume();
  await verify('nrth gates');
  expect(alice.exec({ type: 'undo' }).ok).toBe(true);
  await verify('north gates');
  expect(alice.exec({ type: 'redo' }).ok).toBe(true);
  const xml = await verify('nrth gates');
  const joining = open(await harness.join(peers.alice, 'joining'));
  expect(await saved(joining, 'nrth gates')).toBe(xml);
});
