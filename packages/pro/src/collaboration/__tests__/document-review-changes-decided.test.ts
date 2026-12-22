/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// `reviewChangesDecided` across two collaborating editors: only the participant who decides, or
// undoes and redoes a decision of their own, hears it. The shared undo history belongs to Yjs,
// which can merge, skip, and keep steps that a local history would not.

import { afterAll, beforeAll, expect, test } from 'bun:test';
import { GlobalRegistrator } from '@happy-dom/global-registrator';
import * as Y from 'yjs';
import { Awareness } from 'y-protocols/awareness';
import { createDocxEditor } from '@docx-editor.dev/core/editor';
import type { ReviewChangesDecidedEvent } from '@docx-editor.dev/core';
import { reviewModule } from '../../review/review-module.ts';
import { collaborationModule } from '../collaboration-module.ts';
import { createDocumentCollaboration } from '../document-session.ts';
import { packageDigest, saveReopenDigest } from './document-support.ts';
import { R, REL, W, zipDocument } from './document-peer-support.ts';

let registeredDom = false;
beforeAll(() => {
  if (typeof document !== 'undefined') return;
  GlobalRegistrator.register();
  registeredDom = true;
});
afterAll(() => {
  if (registeredDom) GlobalRegistrator.unregister();
});

const at = (id: number, author: string) =>
  `w:id="${id}" w:author="${author}" w:date="2026-01-02T03:04:05Z"`;
const run = (text: string) => `<w:r><w:t xml:space="preserve">${text}</w:t></w:r>`;
const fixture = zipDocument(
  `<w:p>${run('Open at ')}<w:ins ${at(1, 'Ada')}>${run('nine')}</w:ins>${run('.')}</w:p>` +
    `<w:p>${run('Bring a ')}<w:del ${at(2, 'Ben')}><w:r><w:delText>hat</w:delText></w:r></w:del><w:ins ${at(3, 'Ben')}>${run('coat')}</w:ins>${run('.')}</w:p>` +
    `<w:p>${run('Notes follow.')}</w:p>`
);

async function peer(name: string, host?: { ydoc: Y.Doc }, input = fixture) {
  const ydoc = new Y.Doc();
  const awareness = new Awareness(ydoc);
  if (host) Y.applyUpdate(ydoc, Y.encodeStateAsUpdate(host.ydoc));
  const room = await createDocumentCollaboration({
    ydoc,
    awareness,
    documentId: 'review-changes-decided',
    identity: { actorId: name, name },
    bootstrap: host ? { kind: 'join' } : { kind: 'create', document: input },
    offlineEditing: true,
  });
  const container = document.createElement('div');
  document.body.append(container);
  const editor = createDocxEditor({
    container,
    document: room.document,
    author: name,
    modules: [reviewModule(), collaborationModule({ session: room.session })],
  });
  const events: ReviewChangesDecidedEvent[] = [];
  editor.on('reviewChangesDecided', (event) => events.push(event));
  return {
    ydoc,
    room,
    editor,
    events,
    close() {
      editor.destroy();
      container.remove();
      room.destroy();
      awareness.destroy();
      ydoc.destroy();
    },
  };
}
type Peer = Awaited<ReturnType<typeof peer>>;

async function pair(check: (a: Peer, b: Peer) => void, input = fixture) {
  const a = await peer('Alice', undefined, input);
  const b = await peer('Bob', a);
  try {
    check(a, b);
  } finally {
    b.close();
    a.close();
  }
}

function sync(a: Peer, b: Peer) {
  a.room.session.flushPendingJournals();
  b.room.session.flushPendingJournals();
  Y.applyUpdate(b.ydoc, Y.encodeStateAsUpdate(a.ydoc, Y.encodeStateVector(b.ydoc)), 'relay');
  Y.applyUpdate(a.ydoc, Y.encodeStateAsUpdate(b.ydoc, Y.encodeStateVector(a.ydoc)), 'relay');
}

const pending = ({ editor }: Peer) => editor.getReviewItems({ placement: false });
const keyOf = (peer: Peer, kind: string) =>
  pending(peer).find(({ item }) => item.kind === 'revision' && item.revisionKind === kind)!.key;
const step = ({ editor }: Peer, type: 'undo' | 'redo') =>
  expect(editor.exec({ type }).ok).toBe(true);

function edit(peer: Peer, paragraph: number, from: number, to: number, text: string) {
  const paragraphId = peer.editor.surface!.session.paragraphIds()[paragraph]!;
  peer.editor.surface!.setSelection({
    anchor: { paragraphId, offset: from },
    head: { paragraphId, offset: to },
  });
  expect(peer.editor.exec({ type: 'replaceText', text }).ok).toBe(true);
}

/** `phase#n text,text`, with `n` numbering the decisions in the order they were made. */
function heard({ events }: Peer): string[] {
  const ids = [...new Set(events.map(({ decisionId }) => decisionId))];
  return events.map(({ decisionId, phase, changes }) =>
    `${phase}#${ids.indexOf(decisionId) + 1} ${changes.map(({ item }) => item.text).join(',')}`.trim()
  );
}

test('only the deciding participant hears a decision, its undo, and its redo', () =>
  pair((a, b) => {
    expect(a.editor.acceptReviewItem(keyOf(a, 'insert')).ok).toBe(true);
    sync(a, b);
    expect(pending(b)).toHaveLength(1);
    step(a, 'undo');
    sync(a, b);
    expect(pending(b)).toHaveLength(2);
    step(a, 'redo');
    sync(a, b);
    expect(heard(a)).toEqual(['decided#1 nine', 'undone#1 nine', 'redone#1 nine']);
    expect(heard(b)).toEqual([]);
    expect(b.editor.exec({ type: 'rejectAllRevisions' }).ok).toBe(true);
    sync(a, b);
    expect(pending(a)).toEqual([]);
    expect(heard(b)).toEqual(['decided#1 coat']);
    expect(heard(a)).toHaveLength(3);
    // The ids of two participants never meet in one log.
    expect(a.events[0]!.decisionId).not.toBe(b.events[0]!.decisionId);
  }));

test('edits by another participant between a decision and its undo do not change the match', () =>
  pair((a, b) => {
    expect(a.editor.acceptReviewItem(keyOf(a, 'insert')).ok).toBe(true);
    expect(a.editor.rejectReviewItem(keyOf(a, 'replace')).ok).toBe(true);
    sync(a, b);
    edit(b, 0, 0, 0, 'Today: ');
    edit(b, 2, 0, 5, 'Remarks');
    sync(a, b);
    expect(heard(a)).toHaveLength(2);
    step(a, 'undo');
    sync(a, b);
    edit(b, 1, 0, 0, 'Please: ');
    sync(a, b);
    step(a, 'undo');
    step(a, 'redo');
    step(a, 'redo');
    sync(a, b);
    expect(heard(a).slice(2)).toEqual([
      'undone#2 coat',
      'undone#1 nine',
      'redone#1 nine',
      'redone#2 coat',
    ]);
    expect(heard(b)).toEqual([]);
  }));

test('typing that shares the undo step with a decision does not hide it', () =>
  pair((a, b) => {
    const historyGroup = a.editor.beginHistoryGroup();
    a.editor.acceptReviewItem(keyOf(a, 'insert'), { historyGroup });
    a.editor.exec({ type: 'insertText', text: '!' }, { historyGroup });
    a.editor.rejectReviewItem(keyOf(a, 'replace'), { historyGroup });
    historyGroup.end();
    sync(a, b);
    step(a, 'undo');
    step(a, 'redo');
    expect(heard(a)).toEqual([
      'decided#1 nine',
      'decided#2 coat',
      'undone#2 coat',
      'undone#1 nine',
      'redone#1 nine',
      'redone#2 coat',
    ]);
    sync(a, b);
    expect(heard(b)).toEqual([]);
  }));

test('a step whose text another participant removed reports nothing, and the decision below it does', () =>
  pair((a, b) => {
    a.editor.acceptReviewItem(keyOf(a, 'insert'));
    a.room.session.flushPendingJournals();
    a.editor.beginHistoryGroup().end(); // Ends the capture, so the typing is its own step.
    edit(a, 2, 0, 0, 'Extra ');
    sync(a, b);
    edit(b, 2, 0, 6, '');
    sync(a, b);
    expect(heard(a)).toEqual(['decided#1 nine']);
    step(a, 'undo');
    expect(heard(a)).toEqual(['decided#1 nine']);
    step(a, 'undo');
    expect(pending(a)).toHaveLength(2);
    expect(heard(a)).toEqual(['decided#1 nine', 'undone#1 nine']);
  }));

test('an undo names no change when another participant removed the text meanwhile', () =>
  pair((a, b) => {
    a.editor.acceptReviewItem(keyOf(a, 'insert'));
    sync(a, b);
    edit(b, 0, 0, 13, 'Closed');
    sync(a, b);
    a.editor.exec({ type: 'undo' });
    sync(a, b);
    expect(pending(a)).toHaveLength(1);
    expect(heard(a)).toEqual(['decided#1 nine', 'undone#1']);
    expect(heard(b)).toEqual([]);
  }));

test('a change that another participant decided first is not reported again', () =>
  pair((a, b) => {
    const key = keyOf(a, 'insert');
    b.editor.rejectReviewItem(keyOf(b, 'insert'));
    sync(a, b);
    expect(a.editor.acceptReviewItem(key).ok).toBe(false);
    expect(heard(a)).toEqual([]);
    expect(heard(b)).toEqual(['decided#1 nine']);
  }));

test('undo and redo distinguish the same revision address in the body and header', () => {
  const input = zipDocument(
    `<w:p>${run('Open at ')}<w:ins ${at(1, 'Ada')}>${run('nine')}</w:ins>${run('.')}</w:p><w:sectPr><w:headerReference w:type="default" r:id="rId1"/></w:sectPr>`,
    {
      overrides:
        '<Override PartName="/word/header1.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.header+xml"/>',
      documentRels: `<Relationships xmlns="${REL}"><Relationship Id="rId1" Type="${R}/header" Target="header1.xml"/></Relationships>`,
      extraXml: {
        'word/header1.xml': `<w:hdr xmlns:w="${W}" xmlns:r="${R}"><w:p><w:ins ${at(1, 'Ada')}>${run('Hours')}</w:ins></w:p></w:hdr>`,
      },
    }
  );
  return pair((a, b) => {
    expect(a.editor.exec({ type: 'acceptAllRevisions' }).ok).toBe(true);
    sync(a, b);
    edit(b, 0, 0, 13, 'Closed');
    sync(a, b);
    step(a, 'undo');
    sync(a, b);
    const restored = packageDigest(a.editor.surface!.session.currentPackage());
    for (const peer of [a, b]) {
      expect(pending(peer)).toMatchObject([{ item: { kind: 'revision', text: 'Hours' } }]);
      expect(saveReopenDigest(peer.editor.surface!.session.currentPackage())).toEqual(restored);
    }
    step(a, 'redo');
    sync(a, b);
    expect(pending(b)).toEqual([]);
    expect(heard(a).slice(1)).toEqual(['undone#1 Hours', 'redone#1 Hours']);
    expect(heard(b)).toEqual([]);
  }, input);
});
