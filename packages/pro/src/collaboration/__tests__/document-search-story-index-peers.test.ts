/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// Find on two peers reads a header or a footer match without a node index of that part.
//
// ECMA-376 Part 1: each w:hdr and w:ftr (CT_HdrFtr, §17.10.4, §17.10.3) is a separate part
// from w:body (CT_Body, §17.2.2). A search on one peer, and a text edit that arrives from the
// other, must not visit every node of a part that this peer never opened. The results must
// still follow each edit, also after a split gives a paragraph an ID that is not a path.

import { afterEach, expect, test } from 'bun:test';
import {
  createDocumentSearch,
  createDocxEditor,
  SEARCH_DEBOUNCE_MS,
} from '@docx-editor.dev/core/editor';
import { nodeIndexTestRecorder } from '../../../../core/src/store/package/ooxml-edit.ts';
import { collaborationModule } from '../collaboration-module.ts';
import { createPeerHarness, R, REL, W, zipDocument, type Peer } from './document-peer-support.ts';

const harness = createPeerHarness('search-story-index-room', { offlineEditing: true });
const mounted: (() => void)[] = [];
afterEach(() => {
  for (const unmount of mounted.splice(0)) unmount();
  harness.cleanup();
});

const TYPE = 'application/vnd.openxmlformats-officedocument.wordprocessingml';
const p = (text: string) => `<w:p><w:r><w:t xml:space="preserve">${text}</w:t></w:r></w:p>`;

function fixture(): Uint8Array {
  return zipDocument(
    p('body term') +
      p('other') +
      '<w:sectPr><w:headerReference w:type="default" r:id="rH"/>' +
      '<w:footerReference w:type="default" r:id="rF"/></w:sectPr>',
    {
      overrides:
        `<Override PartName="/word/header1.xml" ContentType="${TYPE}.header+xml"/>` +
        `<Override PartName="/word/footer1.xml" ContentType="${TYPE}.footer+xml"/>`,
      documentRels:
        `<Relationships xmlns="${REL}">` +
        `<Relationship Id="rH" Type="${R}/header" Target="header1.xml"/>` +
        `<Relationship Id="rF" Type="${R}/footer" Target="footer1.xml"/></Relationships>`,
      extraXml: {
        'word/header1.xml': `<w:hdr xmlns:w="${W}">${p('lead')}${p('head term')}</w:hdr>`,
        'word/footer1.xml': `<w:ftr xmlns:w="${W}">${p('foot 😀 term')}</w:ftr>`,
      },
    }
  );
}

function mount(peer: Peer, author: string) {
  peer.detach();
  const container = document.body.appendChild(document.createElement('div'));
  const editor = createDocxEditor({
    container,
    document: peer.room.document,
    author,
    modules: [collaborationModule({ session: peer.room.session })],
  });
  mounted.push(() => {
    editor.destroy();
    container.remove();
  });
  const search = createDocumentSearch(editor);
  const keys = () =>
    search.getState().matches.map((match) => {
      const scope = match.scope;
      const story = scope?.kind === 'headerFooter' ? scope.rId : (scope?.kind ?? 'body');
      return `${story}|${match.paragraphIndex}|${match.start}`;
    });
  return { editor, search, keys };
}

test('a search and a remote header edit build no node index on the reading peer', async () => {
  const peers = await harness.pair(fixture());
  const alice = mount(peers.alice, 'Alice');
  const bob = mount(peers.bob, 'Bob');
  const sync = async () => {
    peers.alice.room.session.flushPendingJournals();
    peers.bob.room.session.flushPendingJournals();
    await new Promise((resolve) => setTimeout(resolve, SEARCH_DEBOUNCE_MS + 60));
    alice.editor.surface!.layout();
    bob.editor.surface!.layout();
  };
  const both = (want: string[]) => {
    expect(alice.keys()).toEqual(want);
    expect(bob.keys()).toEqual(want);
  };
  const recorder = nodeIndexTestRecorder();
  const before = recorder.completeBuilds;
  alice.search.find('term', { highlight: 'all' });
  bob.search.find('term', { highlight: 'all' });
  both(['body|0|5', 'rH|1|5', 'rF|0|8']);
  expect(recorder.completeBuilds).toBe(before);

  // Alice's edit opens an index for her header. Bob's copy needs none to follow it.
  const inHeader = () =>
    alice.search.getState().matches.find((match) => match.scope?.kind === 'headerFooter')!;
  expect(alice.editor.exec({ type: 'replaceMatch', match: inHeader(), text: 'term term' }).ok).toBe(
    true
  );
  const edited = recorder.completeBuilds;
  // The edit needs an index, so the recorder counts builds on these surfaces.
  expect(edited).toBeGreaterThan(before);
  await sync();
  both(['body|0|5', 'rH|1|5', 'rH|1|10', 'rF|0|8']);
  expect(recorder.completeBuilds).toBe(edited);

  // Concurrent body and header edits, with Alice's new header paragraph.
  peers.pause();
  const at = alice.search.getState().matches.indexOf(inHeader());
  expect(alice.search.goTo(at)).toBe(true);
  expect(alice.editor.exec({ type: 'insertText', text: 'x' }).ok).toBe(true);
  expect(alice.editor.exec({ type: 'splitParagraph' }).ok).toBe(true);
  const start = { paragraphId: bob.editor.surface!.session.paragraphIds()[1]!, offset: 0 };
  bob.editor.exec({ type: 'setSelection', range: { anchor: start, head: start } });
  expect(bob.editor.exec({ type: 'insertText', text: 'term ' }).ok).toBe(true);
  peers.resume();
  await sync();
  const split = ['body|0|5', 'body|1|0', 'rH|2|1', 'rF|0|8'];
  both(split);

  expect(alice.editor.exec({ type: 'undo' }).ok).toBe(true);
  await sync();
  both(['body|0|5', 'body|1|0', 'rH|1|7', 'rF|0|8']);
  expect(alice.editor.exec({ type: 'redo' }).ok).toBe(true);
  await sync();
  both(split);
}, 30_000);
