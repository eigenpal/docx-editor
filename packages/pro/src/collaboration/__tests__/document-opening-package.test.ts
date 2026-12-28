/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// An editor with a collaboration session opens the document of the room from the session. No
// DOCX file is written for it. It must open the same document that the file would open, and the
// editors must converge, undo, reconnect, and survive save and reopen as before.
import { afterEach, describe, expect, test } from 'bun:test';
import { GlobalRegistrator } from '@happy-dom/global-registrator';
import * as Y from 'yjs';
import { Awareness } from 'y-protocols/awareness';
import type { EditorCollaborationSession } from '@docx-editor.dev/core/collaboration';
import { createDocxEditor, type DocxEditorConfig } from '@docx-editor.dev/core/editor';
import { writeOoxmlPackage, type OoxmlNode, type OoxmlPackage } from '@docx-editor.dev/core/store';
import { collaborationModule } from '../collaboration-module.ts';
import {
  createDocumentCollaboration,
  type DocumentCollaborationHandle,
} from '../document-session.ts';
import { zipDocument } from './document-peer-support.ts';
import { loadPackage, packageFingerprint, saveReopenDigest } from './document-support.ts';

if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();

type Editor = ReturnType<typeof createDocxEditor>;

interface Participant {
  readonly ydoc: Y.Doc;
  readonly awareness: Awareness;
  readonly room: DocumentCollaborationHandle;
}

const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const stop of cleanups.splice(0).reverse()) stop();
});

const paragraph = (text: string) => `<w:p><w:r><w:t>${text}</w:t></w:r></w:p>`;
const threeParagraphs = () =>
  zipDocument(`${paragraph('Alpha')}${paragraph('Bravo')}${paragraph('Charlie')}<w:sectPr/>`);

async function participant(name: string, from?: Participant, document?: Uint8Array) {
  const ydoc = new Y.Doc();
  ydoc.clientID = [...name].reduce((sum, char) => sum * 31 + char.charCodeAt(0), 7);
  const awareness = new Awareness(ydoc);
  if (from) Y.applyUpdate(ydoc, Y.encodeStateAsUpdate(from.ydoc), 'join');
  const room = await createDocumentCollaboration({
    ydoc,
    awareness,
    documentId: 'opening-room',
    identity: { actorId: name, name },
    bootstrap: document ? { kind: 'create', document } : { kind: 'join', timeoutMs: 5_000 },
    offlineEditing: true,
  });
  cleanups.push(() => {
    room.destroy();
    awareness.destroy();
    ydoc.destroy();
  });
  return { ydoc, awareness, room };
}

/** Deliver both ways until `pause`. `resume` exchanges what each side missed. */
function link(left: Participant, right: Participant) {
  let paused = false;
  const forward = (target: Y.Doc) => (update: Uint8Array, origin: unknown) => {
    if (!paused && origin !== 'relay') Y.applyUpdate(target, update, 'relay');
  };
  left.ydoc.on('update', forward(right.ydoc));
  right.ydoc.on('update', forward(left.ydoc));
  return {
    pause: () => void (paused = true),
    resume: () => {
      paused = false;
      const missing = Y.encodeStateAsUpdate(right.ydoc, Y.encodeStateVector(left.ydoc));
      Y.applyUpdate(right.ydoc, Y.encodeStateAsUpdate(left.ydoc), 'relay');
      Y.applyUpdate(left.ydoc, missing, 'relay');
    },
  };
}

function open(session: EditorCollaborationSession, config: Partial<DocxEditorConfig> = {}): Editor {
  const editor = createDocxEditor({
    container: document.createElement('div'),
    fonts: [],
    modules: [collaborationModule({ session })],
    ...config,
  });
  cleanups.push(() => editor.destroy());
  return editor;
}

/** The session as an older version gives it: the editor then opens the host's bytes. */
function withoutPackage(session: EditorCollaborationSession): EditorCollaborationSession {
  return new Proxy(session, {
    get(target, name) {
      if (name === 'openingPackage') return undefined;
      const value = Reflect.get(target, name, target) as unknown;
      return typeof value === 'function' ? value.bind(target) : value;
    },
  });
}

const packageOf = (editor: Editor) => editor.surface!.session.currentPackage();
const texts = (editor: Editor) => editor.surface!.session.storyText({ kind: 'body' })!.split('\n');
const nodeIds = (pkg: OoxmlPackage) => {
  const ids: string[] = [];
  const pending: OoxmlNode[] = [...pkg.parts.values()].map((part) => part.root);
  for (let node = pending.pop(); node; node = pending.pop()) {
    ids.push(node.id);
    if (node.kind !== 'textValue') pending.push(...node.children);
  }
  return ids.sort();
};

function select(editor: Editor, index: number, from: number, to = from): void {
  const paragraphId = editor.surface!.session.paragraphIds()[index]!;
  editor.surface!.setSelection({
    anchor: { paragraphId, offset: from },
    head: { paragraphId, offset: to },
  });
}

function expectConverged(rooms: readonly Participant[], editors: readonly Editor[]): void {
  for (const { room } of rooms) room.session.flushPendingJournals();
  const [first, ...others] = editors.map(packageOf);
  for (const other of others) {
    expect(packageFingerprint(other)).toBe(packageFingerprint(first!));
    expect(saveReopenDigest(other)).toEqual(saveReopenDigest(first!));
  }
  for (const { room } of rooms) expect(room.session.statusSnapshot().status).toBe('ready');
}

describe('an editor that opens a room from its session', () => {
  for (const name of ['images-header.docx', 'images-external.docx', 'header-footer-textbox.docx']) {
    test(`opens the same document as the DOCX file: ${name}`, async () => {
      const fixture = Bun.file(new URL(`../../../../../e2e/fixtures/${name}`, import.meta.url));
      const alice = await participant('alice', undefined, await fixture.bytes());
      const bob = await participant('bob', alice);
      const fromFile = open(withoutPackage(alice.room.session), { document: alice.room.document });
      const fromSession = open(bob.room.session);
      expect(fromSession.snapshot().openFailure).toBeNull();
      expect(packageFingerprint(packageOf(fromSession))).toBe(
        packageFingerprint(packageOf(fromFile))
      );
      expect(saveReopenDigest(packageOf(fromSession))).toEqual(
        saveReopenDigest(packageOf(fromFile))
      );
      expect([...packageOf(fromSession).partBytes.keys()].sort()).toEqual(
        [...packageOf(fromFile).partBytes.keys()].sort()
      );
      // The IDs of shared state, so the attach has nothing to publish again.
      expect(nodeIds(packageOf(fromSession))).toEqual(nodeIds(bob.room.session.openingPackage!()));
      expect(bob.room.session.statusSnapshot().status).toBe('ready');
    });
  }

  test('converges through edits, a concurrent deletion, undo, redo, and a late participant', async () => {
    const alice = await participant('alice', undefined, threeParagraphs());
    const bob = await participant('bob', alice);
    const relay = link(alice, bob);
    const [a, b] = [open(alice.room.session), open(bob.room.session)];
    expect(texts(a)).toEqual(['Alpha', 'Bravo', 'Charlie']);
    expectConverged([alice, bob], [a, b]);

    select(a, 0, 5);
    a.surface!.type(' one');
    expectConverged([alice, bob], [a, b]);
    expect(texts(b)[0]).toBe('Alpha one');

    // Alice types in the paragraph while Bob, who has not seen it, deletes the paragraph's text.
    relay.pause();
    select(a, 1, 5);
    a.surface!.type('!');
    select(b, 1, 0, 5);
    b.surface!.deleteSelection();
    select(b, 2, 0);
    b.surface!.splitParagraph();
    alice.room.session.flushPendingJournals();
    bob.room.session.flushPendingJournals();
    relay.resume();
    expectConverged([alice, bob], [a, b]);
    expect(texts(a)).toEqual(['Alpha one', '!', '', 'Charlie']);

    a.surface!.undo();
    expectConverged([alice, bob], [a, b]);
    expect(texts(b)[1]).toBe('');
    a.surface!.redo();
    expectConverged([alice, bob], [a, b]);
    expect(texts(b)[1]).toBe('!');

    // The room is edited now: its nodes have IDs that no DOCX file can give back.
    const carol = await participant('carol', bob);
    const c = open(carol.room.session);
    expect(nodeIds(packageOf(c))).toEqual(nodeIds(packageOf(b)));
    link(carol, bob);
    select(c, 3, 7);
    c.surface!.type(' three');
    expectConverged([bob, carol], [b, c]);
    expect(texts(b)[3]).toBe('Charlie three');
  });

  test('shows the caret of another participant, and moves it with an edit', async () => {
    const alice = await participant('alice', undefined, threeParagraphs());
    const bob = await participant('bob', alice);
    link(alice, bob);
    const [a, b] = [open(alice.room.session), open(bob.room.session)];
    const { applyAwarenessUpdate, encodeAwarenessUpdate } = await import('y-protocols/awareness');
    const presence = () =>
      applyAwarenessUpdate(
        alice.awareness,
        encodeAwarenessUpdate(bob.awareness, [bob.ydoc.clientID]),
        'relay'
      );
    select(b, 0, 3);
    presence();
    const head = () => alice.room.session.remoteSelections()[0]!.head;
    expect(head()).toMatchObject({ nodeId: a.surface!.session.paragraphIds()[0]!, offset: 3 });
    select(a, 0, 0);
    a.surface!.type('My ');
    alice.room.session.flushPendingJournals();
    presence();
    expect(head().offset).toBe(6);
  });

  test('a second mount after local edits keeps the edits and stays connected', async () => {
    const alice = await participant('alice', undefined, threeParagraphs());
    const bob = await participant('bob', alice);
    link(alice, bob);
    const [first, b] = [open(alice.room.session), open(bob.room.session)];
    // New paragraphs get local IDs first. A remount must not send them to other nodes.
    select(first, 0, 5);
    first.surface!.splitParagraph();
    first.surface!.type('New');
    alice.room.session.flushPendingJournals();
    first.destroy();

    const second = open(alice.room.session);
    expect(texts(second)).toEqual(['Alpha', 'New', 'Bravo', 'Charlie']);
    select(second, 3, 7);
    second.surface!.splitParagraph();
    second.surface!.type('Last');
    expectConverged([alice, bob], [second, b]);
    expect(texts(b)).toEqual(['Alpha', 'New', 'Bravo', 'Charlie', 'Last']);

    // Park the surface and move it. This reads the session again.
    second.detach();
    second.attach(document.createElement('div'));
    select(second, 0, 0);
    second.surface!.type('>');
    expectConverged([alice, bob], [second, b]);
    expect(texts(b)[0]).toBe('>Alpha');
  });

  test('opens what the room shows at the mount, not at the join', async () => {
    const alice = await participant('alice', undefined, threeParagraphs());
    const bob = await participant('bob', alice);
    link(alice, bob);
    const a = open(alice.room.session);
    select(a, 0, 5);
    a.surface!.type(' later');
    alice.room.session.flushPendingJournals();
    const b = open(bob.room.session);
    expect(texts(b)[0]).toBe('Alpha later');
    expectConverged([alice, bob], [a, b]);
  });

  test('edits made offline reach the room after a reconnection', async () => {
    const alice = await participant('alice', undefined, threeParagraphs());
    const bob = await participant('bob', alice);
    const relay = link(alice, bob);
    const [a, b] = [open(alice.room.session), open(bob.room.session)];
    relay.pause();
    alice.room.session.setTransportStatus('disconnected', 'transport-disconnected');
    select(a, 2, 7);
    a.surface!.type(' offline');
    // The editor mounts again while the room is out of reach.
    alice.room.session.flushPendingJournals();
    a.destroy();
    const again = open(alice.room.session);
    expect(texts(again)[2]).toBe('Charlie offline');
    relay.resume();
    alice.room.session.setTransportStatus('ready');
    expectConverged([alice, bob], [again, b]);
    expect(texts(b)[2]).toBe('Charlie offline');
  });

  test('opens from the session when the host passes the file of the room', async () => {
    const alice = await participant('alice', undefined, threeParagraphs());
    const editor = open(alice.room.session, { document: alice.room.document });
    expect(nodeIds(packageOf(editor))).toEqual(nodeIds(alice.room.session.openingPackage!()));
    expect(texts(editor)).toEqual(['Alpha', 'Bravo', 'Charlie']);
  });

  test('shows the room when the host passes another file', async () => {
    const alice = await participant('alice', undefined, threeParagraphs());
    const editor = open(alice.room.session, { document: zipDocument(paragraph('Other')) });
    expect(texts(editor)).toEqual(['Alpha', 'Bravo', 'Charlie']);
    editor.load(zipDocument(paragraph('Another')));
    expect(texts(editor)).toEqual(['Alpha', 'Bravo', 'Charlie']);
    expect(alice.room.session.statusSnapshot().status).toBe('ready');
  });

  test('applies the limits of the host', async () => {
    const alice = await participant('alice', undefined, threeParagraphs());
    const errors: string[] = [];
    const editor = createDocxEditor({
      fonts: [],
      limits: { xml: { maxElements: 5 } },
      modules: [collaborationModule({ session: alice.room.session })],
    });
    cleanups.push(() => editor.destroy());
    editor.on('error', (error) => errors.push(error.code ?? error.message));
    editor.attach(document.createElement('div'));
    expect(editor.surface).toBeNull();
    expect(errors).toHaveLength(1);
  });
});

describe('the DOCX bytes of a room', () => {
  test('are written on the first read, and stay the same after it', async () => {
    const alice = await participant('alice', undefined, threeParagraphs());
    const editor = open(alice.room.session);
    select(editor, 0, 5);
    editor.surface!.type(' one');
    alice.room.session.flushPendingJournals();
    const { document } = alice.room;
    expect(packageFingerprint(loadPackage(document))).toBe(
      packageFingerprint(loadPackage(writeOoxmlPackage(packageOf(editor))))
    );
    editor.surface!.type(' two');
    alice.room.session.flushPendingJournals();
    expect(alice.room.document).toBe(document);
  });

  test('can be read after the room closes', async () => {
    const alice = await participant('alice', undefined, threeParagraphs());
    const editor = open(alice.room.session);
    select(editor, 0, 5);
    editor.surface!.type(' one');
    alice.room.session.flushPendingJournals();
    editor.destroy();
    alice.room.destroy();
    expect(loadPackage(alice.room.document).parts.size).toBeGreaterThan(0);
    expect(new TextDecoder().decode(alice.room.document).length).toBeGreaterThan(0);
  });
});
