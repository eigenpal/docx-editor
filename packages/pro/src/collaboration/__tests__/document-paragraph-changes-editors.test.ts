/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// `paragraphsChange` on collaborating editors. A peer's edit reaches the other editor as a
// `remote` event, and a host that re-reads only the listed paragraphs holds the same text as
// a full read, through splits, merges, undo, concurrent edits and a reconnect.
import { afterEach, expect, spyOn, test } from 'bun:test';
import { GlobalRegistrator } from '@happy-dom/global-registrator';
import type { ParagraphsChangeEvent } from '@docx-editor.dev/core/contracts/editor';
import { createDocxEditor } from '@docx-editor.dev/core/editor';
import { collaborationModule } from '../collaboration-module.ts';
import { writeOoxmlPackage } from '@docx-editor.dev/core/store';
import { createPeerHarness, nodeText, zipDocument } from './document-peer-support.ts';
import { loadPackage, packageFingerprint, saveReopenDigest } from './document-support.ts';
import { DocumentRegistry } from '../document/registry.ts';
import {
  FOOTER_R_ID,
  HEADER_R_ID,
  storyParityDocx,
} from '../../../../core/src/editor/__tests__/story-parity-fixture.ts';

if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();
const harness = createPeerHarness('paragraph-changes-room', { offlineEditing: true });
type Editor = ReturnType<typeof createDocxEditor>;
const editors: { editor: Editor; container: HTMLElement }[] = [];
afterEach(() => {
  for (const { editor, container } of editors.splice(0)) {
    editor.destroy();
    container.remove();
  }
  harness.cleanup();
});

const BODY =
  '<w:p><w:r><w:t xml:space="preserve">First line here.</w:t></w:r></w:p>' +
  '<w:p><w:r><w:t xml:space="preserve">Second line here.</w:t></w:r></w:p>' +
  '<w:p><w:r><w:t xml:space="preserve">Third line here.</w:t></w:r></w:p><w:sectPr/>';

/** A host that keeps one checked text per paragraph and re-reads only what events list. */
function follow(editor: Editor) {
  const events: ParagraphsChangeEvent[] = [];
  const checked = new Map(editor.getParagraphs().map((p) => [p.blockId, p.acceptedText]));
  editor.on('paragraphsChange', (event) => {
    events.push(event);
    for (const id of event.deleted) checked.delete(id);
    for (const id of [...event.added, ...event.changed]) {
      const paragraph = editor.getParagraphText(id);
      expect(paragraph).not.toBeNull();
      checked.set(id, paragraph!.acceptedText);
    }
  });
  return {
    events,
    /** The followed texts equal a full read of the document. */
    expectCurrent() {
      const full = new Map(editor.getParagraphs().map((p) => [p.blockId, p.acceptedText]));
      expect(checked).toEqual(full);
    },
  };
}

function mount(
  document_: Uint8Array,
  session: Parameters<typeof collaborationModule>[0]['session']
) {
  const container = document.createElement('div');
  document.body.append(container);
  const editor = createDocxEditor({
    container,
    document: document_,
    modules: [collaborationModule({ session })],
  });
  editors.push({ editor, container });
  return { editor, container, ...follow(editor) };
}

async function pair(
  document_ = zipDocument(BODY),
  prepare?: (peers: Awaited<ReturnType<typeof harness.pair>>) => void
) {
  const peers = await harness.pair(document_);
  prepare?.(peers);
  const [alice, bob] = [peers.alice, peers.bob].map((peer) => {
    peer.detach();
    return mount(peer.room.document, peer.room.session);
  }) as [ReturnType<typeof mount>, ReturnType<typeof mount>];
  function sync() {
    peers.alice.room.session.flushPendingJournals();
    peers.bob.room.session.flushPendingJournals();
  }
  function converged() {
    sync();
    alice.editor.surface!.layout();
    bob.editor.surface!.layout();
    const left = alice.editor.surface!.session.currentPackage();
    const right = bob.editor.surface!.session.currentPackage();
    expect(packageFingerprint(right)).toBe(packageFingerprint(left));
    expect(saveReopenDigest(right)).toEqual(saveReopenDigest(left));
    alice.expectCurrent();
    bob.expectCurrent();
  }
  return { alice, bob, sync, converged, pause: peers.pause, resume: peers.resume };
}

function caret(editor: Editor, text: string, offset: number): string {
  const match = editor.findMatches(text)[0]!;
  const at = { paragraphId: match.blockId, offset: match.start + offset };
  expect(editor.exec({ type: 'setSelection', range: { anchor: at, head: at } }).ok).toBe(true);
  return match.blockId;
}

const ids = (editor: Editor) => editor.getParagraphs().map((p) => p.blockId);

test('a peer types: the other editor gets a remote change for that paragraph', async () => {
  const { alice, bob, converged } = await pair();
  const second = alice.editor.findMatches('Second')[0]!.blockId;
  caret(bob.editor, 'Second', 6);
  expect(bob.editor.exec({ type: 'insertText', text: 'X' }).ok).toBe(true);
  converged();
  expect(bob.events.at(-1)).toMatchObject({ source: 'local' });
  const remote = alice.events.filter((event) => event.source === 'remote');
  expect(remote.length).toBeGreaterThan(0);
  expect(remote.flatMap((event) => event.changed)).toContain(second);
  expect(remote.flatMap((event) => [...event.added, ...event.deleted])).toEqual([]);
  expect(alice.events.every((event) => event.source === 'remote')).toBe(true);
});

test('an edit from a remote change listener retains both paragraph notifications', async () => {
  const { alice, bob, converged } = await pair();
  const first = alice.editor.findMatches('First')[0]!.blockId;
  const second = alice.editor.findMatches('Second')[0]!.blockId;
  let edited = false;
  let accepted = false;
  alice.editor.on('change', () => {
    if (edited) return;
    edited = true;
    accepted = alice.editor.exec({
      type: 'replaceAcceptedText',
      match: { blockId: first, start: 0, length: 5, expectedText: 'First' },
      text: 'Opening',
    }).ok;
  });
  caret(bob.editor, 'Second', 6);
  expect(bob.editor.exec({ type: 'insertText', text: 'X' }).ok).toBe(true);
  converged();
  expect(accepted).toBe(true);
  const remote = alice.events.filter((event) => event.source === 'remote');
  const local = alice.events.filter((event) => event.source === 'local');
  expect(remote.flatMap((event) => event.changed)).toContain(second);
  expect(local.flatMap((event) => event.changed)).toContain(first);
  expect(remote[0]!.revision).toBeLessThan(local[0]!.revision);
});

test('a first replacement removes story paragraphs from both followed views', async () => {
  const { alice, bob, converged } = await pair(storyParityDocx());
  const before = new Set(ids(alice.editor));
  expect(bob.editor.exec({ type: 'replaceDocument', docx: zipDocument(BODY) }).ok).toBe(true);
  converged();
  const after = new Set(ids(alice.editor));
  const removed = [...before].filter((id) => !after.has(id));
  expect(removed.length).toBeGreaterThan(0);
  for (const peer of [alice, bob]) {
    expect(new Set(peer.events.flatMap((event) => event.deleted))).toEqual(new Set(removed));
  }
  expect(bob.editor.exec({ type: 'undo' }).ok).toBe(true);
  converged();
  expect(bob.editor.exec({ type: 'redo' }).ok).toBe(true);
  converged();
});

type Pair = Awaited<ReturnType<typeof pair>>;

function restore({ alice, converged }: Pair) {
  expect(alice.editor.exec({ type: 'replaceDocument', docx: zipDocument(BODY) }).ok).toBe(true);
  converged();
  expect(alice.editor.exec({ type: 'undo' }).ok).toBe(true);
  converged();
  // Prime the history check before the edit. Undo also restores the
  // original letters, so the unedited replacement must remain available.
  expect(alice.editor.can({ type: 'redo' }).ok).toBe(true);
}

function checkReplacement({ alice, bob, converged }: Pair, name: string) {
  expect(bob.editor.exec({ type: 'insertText', text: 'Review' }).ok).toBe(true);
  converged();
  for (const peer of [alice, bob]) expect(peer.editor.findMatches('Review')).toHaveLength(1);
  expect(alice.editor.can({ type: 'redo' }).ok).toBe(false);
  expect(alice.editor.exec({ type: 'redo' }).ok).toBe(false);
  converged();
  for (const peer of [alice, bob]) {
    expect(peer.editor.findMatches('Review')).toHaveLength(1);
    const bytes = writeOoxmlPackage(peer.editor.surface!.session.currentPackage());
    expect(nodeText(loadPackage(bytes).parts.get(name)!.root).split('Review')).toHaveLength(2);
  }
  expect(bob.editor.exec({ type: 'undo' }).ok).toBe(true);
  converged();
  expect(alice.editor.exec({ type: 'redo' }).ok).toBe(true);
  converged();
  expect(bob.editor.findMatches('First line here.')).toHaveLength(1);
}

// A document replacement can remove the complete w:footnotes
// (CT_Footnotes, §17.11.15) or w:endnotes (CT_Endnotes, §17.11.8) part.
// The same edit can remove w:hdr (§17.10.4) or w:ftr (§17.10.3),
// both CT_HdrFtr, linked by w:headerReference (§17.10.5) and
// w:footerReference (§17.10.2), both CT_HdrFtrRef.
for (const kind of ['footnote', 'endnote', 'header', 'footer'] as const) {
  test(`redo of replacement preserves text received in a restored ${kind}`, async () => {
    const peers = await pair(storyParityDocx());
    restore(peers);
    const surface = peers.bob.editor.surface!;
    const margin = kind === 'header' || kind === 'footer';
    if (margin) {
      const rId = kind === 'header' ? HEADER_R_ID : FOOTER_R_ID;
      expect(surface.enterHeaderFooter({ rId })).toBe(true);
    } else {
      expect(surface.enterNote(kind + ':1')).toBe(true);
    }
    checkReplacement(peers, '/word/' + kind + (margin ? '1' : 's') + '.xml');
  });
}

// Both peers create the first w:footnote (CT_FtnEdn, §17.11.10).
// Only one stored root wins. The visible part contains both notes.
test('redo of replacement checks both notes after concurrent first insertions', async () => {
  const peers = await pair();
  const { alice, bob, pause, resume, sync, converged } = peers;
  pause();
  for (const [peer, at, text] of [
    [alice, 'First', 'NoteA'],
    [bob, 'Second', 'NoteB'],
  ] as const) {
    caret(peer.editor, at, 3);
    expect(peer.editor.exec({ type: 'insertNote', noteKind: 'footnote' }).ok).toBe(true);
    expect(peer.editor.exec({ type: 'insertText', text }).ok).toBe(true);
    sync();
  }
  resume();
  converged();
  restore(peers);
  const name = '/word/footnotes.xml';
  for (const target of ['NoteA', 'NoteB']) {
    const surface = bob.editor.surface!;
    const note = surface.session
      .currentPackage()
      .parts.get(name)!
      .root.children.find((node) => nodeText(node).includes(target));
    if (!note || note.kind !== 'note') throw new Error('missing ' + target);
    const id = note.attributes.find((a) => a.localName === 'id')!.value;
    expect(surface.enterNote('footnote:' + id)).toBe(true);
    caret(bob.editor, target, 2);
    checkReplacement(peers, name);
    if (target === 'NoteA') {
      expect(alice.editor.exec({ type: 'undo' }).ok).toBe(true);
      converged();
      expect(alice.editor.can({ type: 'redo' }).ok).toBe(true);
    }
  }
});

// Removing w:sdt (CT_SdtBlock, §17.5.2.29) preserves the w:p
// (CT_P, §17.3.1.22) that a peer added inside it while disconnected.
function disconnectedHeader() {
  const scope = { kind: 'headerFooter', rId: HEADER_R_ID } as const;
  return pair(storyParityDocx(), ({ alice, bob, pause }) => {
    const control = alice.store
      .partFor(scope)!
      .root.children.find((n) => n.kind !== 'textValue' && n.localName === 'sdt')!;
    pause();
    harness.apply(
      alice,
      [{ op: 'removeContentControl', controlId: control.id, keepContent: true }],
      scope
    );
    harness.apply(
      bob,
      [{ op: 'splitParagraph', paragraphId: harness.paragraphIdAt(bob, 4, scope), offset: 7 }],
      scope
    );
    harness.apply(
      bob,
      [
        {
          op: 'insertText',
          paragraphId: harness.paragraphIdAt(bob, 5, scope),
          offset: 0,
          text: 'New',
        },
      ],
      scope
    );
  });
}

test('redo of replacement checks a header paragraph shown after removing a control', async () => {
  const peers = await disconnectedHeader();
  peers.resume();
  restore(peers);
  const editor = peers.bob.editor;
  expect(editor.surface!.enterHeaderFooter({ rId: HEADER_R_ID })).toBe(true);
  caret(editor, 'New', 1);
  checkReplacement(peers, '/word/header1.xml');
});

test('redo of replacement checks a recovered header paragraph delivered after undo', async () => {
  const { alice, bob, sync, resume, converged } = await disconnectedHeader();
  expect(alice.editor.exec({ type: 'replaceDocument', docx: zipDocument(BODY) }).ok).toBe(true);
  sync();
  expect(alice.editor.exec({ type: 'undo' }).ok).toBe(true);
  sync();
  expect(alice.editor.can({ type: 'redo' }).ok).toBe(true);
  resume();
  converged();
  for (const peer of [alice, bob]) expect(peer.editor.findMatches('New')).toHaveLength(1);
  expect(alice.editor.can({ type: 'redo' }).ok).toBe(false);
  expect(alice.editor.exec({ type: 'redo' }).ok).toBe(false);
  converged();
  for (const peer of [alice, bob]) {
    const bytes = writeOoxmlPackage(peer.editor.surface!.session.currentPackage());
    const header = loadPackage(bytes).parts.get('/word/header1.xml')!;
    expect(nodeText(header.root).split('New')).toHaveLength(2);
  }
});

test('an edit outside a restored note does not read the note again on redo', async () => {
  const { alice, bob, converged } = await pair(storyParityDocx());
  expect(alice.editor.exec({ type: 'replaceDocument', docx: zipDocument(BODY) }).ok).toBe(true);
  converged();
  expect(alice.editor.exec({ type: 'undo' }).ok).toBe(true);
  converged();
  const session = alice.editor.surface!.session;
  const root = session.currentPackage().parts.get('/word/footnotes.xml')!.root.id;
  const reads = spyOn(DocumentRegistry.prototype, 'nodeShape');
  const visits = () => reads.mock.calls.filter(([id]) => id === root).length;
  try {
    expect(alice.editor.can({ type: 'redo' }).ok).toBe(true);
    reads.mockClear();
    caret(bob.editor, 'Beta', 1);
    expect(bob.editor.exec({ type: 'insertText', text: 'K' }).ok).toBe(true);
    converged();
    alice.editor.snapshot();
    alice.editor.can({ type: 'redo' });
    expect(visits()).toBe(0);
    expect(bob.editor.exec({ type: 'undo' }).ok).toBe(true);
    converged();
    expect(bob.editor.surface!.enterNote('footnote:1')).toBe(true);
    expect(bob.editor.exec({ type: 'insertText', text: 'K' }).ok).toBe(true);
    converged();
    expect(alice.editor.can({ type: 'redo' }).ok).toBe(false);
    expect(visits()).toBeGreaterThan(0);
  } finally {
    reads.mockRestore();
  }
});

test('remote split, merge, undo and redo keep the followed paragraphs current', async () => {
  const { alice, bob, converged } = await pair();
  caret(bob.editor, 'Second line', 6);
  expect(bob.editor.exec({ type: 'splitParagraph' }).ok).toBe(true);
  converged();
  expect(ids(alice.editor)).toHaveLength(4);
  const added = alice.events.flatMap((event) => event.added);
  expect(added.length).toBe(1);
  expect(ids(alice.editor)).toContain(added[0]!);

  // Bob merges the split back by deleting across the boundary, then undoes and redoes it.
  const head = bob.editor.findMatches('Second')[0]!;
  const tail = bob.editor.findMatches(' line here.')[1]!;
  expect(
    bob.editor.exec({
      type: 'setSelection',
      range: {
        anchor: { paragraphId: head.blockId, offset: 6 },
        head: { paragraphId: tail.blockId, offset: 0 },
      },
    }).ok
  ).toBe(true);
  expect(bob.editor.exec({ type: 'deleteText' }).ok).toBe(true);
  converged();
  expect(ids(alice.editor)).toHaveLength(3);
  expect(alice.events.flatMap((event) => event.deleted).length).toBeGreaterThan(0);

  expect(bob.editor.exec({ type: 'undo' }).ok).toBe(true);
  expect(bob.events.at(-1)!.source).toBe('local');
  converged();
  expect(ids(alice.editor)).toHaveLength(4);
  expect(bob.editor.exec({ type: 'redo' }).ok).toBe(true);
  converged();
  expect(ids(alice.editor)).toHaveLength(3);
  expect(alice.events.every((event) => event.source === 'remote')).toBe(true);
});

test('concurrent edits and a deletion during a disconnect converge after reconnect', async () => {
  const { alice, bob, sync, converged, pause, resume } = await pair();
  pause();
  // Alice types in the third paragraph while Bob deletes the second one and edits the first.
  caret(alice.editor, 'Third', 5);
  expect(alice.editor.exec({ type: 'insertText', text: ' typed' }).ok).toBe(true);
  caret(alice.editor, 'Second', 0);
  expect(alice.editor.exec({ type: 'insertText', text: 'Alice ' }).ok).toBe(true);
  const first = bob.editor.findMatches('First line here.')[0]!;
  const second = bob.editor.findMatches('Second line here.')[0]!;
  expect(
    bob.editor.exec({
      type: 'setSelection',
      range: {
        anchor: { paragraphId: first.blockId, offset: first.length },
        head: { paragraphId: second.blockId, offset: second.length },
      },
    }).ok
  ).toBe(true);
  expect(bob.editor.exec({ type: 'deleteText' }).ok).toBe(true);
  caret(bob.editor, 'First', 0);
  expect(bob.editor.exec({ type: 'insertText', text: 'Bob ' }).ok).toBe(true);
  sync();
  resume();
  converged();
  expect(alice.events.some((event) => event.source === 'remote')).toBe(true);
  expect(bob.events.some((event) => event.source === 'remote')).toBe(true);
  // A local undo after the reconnect is local on its own editor and remote on the other.
  const before = alice.events.length;
  expect(alice.editor.exec({ type: 'undo' }).ok).toBe(true);
  expect(alice.events.slice(before).every((event) => event.source === 'local')).toBe(true);
  converged();
});

test("one participant's split, merge, paste, undo and redo are local to it and remote to the peer", async () => {
  const { alice, bob, converged } = await pair();
  const before = { alice: alice.events.length, bob: bob.events.length };
  caret(bob.editor, 'Second line', 6);
  expect(bob.editor.exec({ type: 'splitParagraph' }).ok).toBe(true);
  converged();
  const head = bob.editor.findMatches('Second')[0]!;
  const tail = bob.editor.findMatches(' line here.')[1]!;
  expect(
    bob.editor.exec({
      type: 'setSelection',
      range: {
        anchor: { paragraphId: head.blockId, offset: 6 },
        head: { paragraphId: tail.blockId, offset: 0 },
      },
    }).ok
  ).toBe(true);
  expect(bob.editor.exec({ type: 'deleteText' }).ok).toBe(true);
  converged();
  caret(bob.editor, 'Third', 5);
  expect(
    bob.editor.exec({ type: 'paste', text: 'One\nTwo', html: '<p>One</p><p>Two</p>' }).ok
  ).toBe(true);
  converged();
  expect(bob.editor.exec({ type: 'undo' }).ok).toBe(true);
  converged();
  expect(bob.editor.exec({ type: 'redo' }).ok).toBe(true);
  converged();
  const own = bob.events.slice(before.bob);
  const seen = alice.events.slice(before.alice);
  expect(own.length).toBeGreaterThan(0);
  expect(own.filter((event) => event.source !== 'local')).toEqual([]);
  expect(seen.length).toBeGreaterThan(0);
  expect(seen.filter((event) => event.source !== 'remote')).toEqual([]);
});
