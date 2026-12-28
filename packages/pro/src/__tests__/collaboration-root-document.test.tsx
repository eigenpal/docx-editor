/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// `DocxEditorCollaborationRoot` with a room of `useDocumentCollaboration`: the session supplies
// the document, so nothing writes a DOCX file until the host reads `document`.
import { GlobalRegistrator } from '@happy-dom/global-registrator';
if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

import { afterEach, expect, test } from 'bun:test';
import { act, cleanup, render } from '@testing-library/react';
import type { DocxEditorInstance } from '@docx-editor.dev/core/editor';
import { DocxEditorContent, DocxEditorRoot, DocxEditorViewport } from '@docx-editor.dev/react';
import { DocxEditorCollaborationRoot, type CollaborationRootSource } from '../react/index.ts';
import {
  DOCUMENT_CREATE_ROOM_FOR_TESTS,
  useDocumentCollaboration,
  type UseDocumentCollaborationOptions,
  type UseDocumentCollaborationReturn,
} from '../react/useDocumentCollaboration.ts';
import { closeRooms, countingRooms } from './collaboration-root-rooms.ts';

afterEach(() => {
  cleanup();
  closeRooms();
});

const pages = (
  <DocxEditorViewport>
    <DocxEditorContent />
  </DocxEditorViewport>
);
const text = (editor: DocxEditorInstance | null) =>
  editor?.surface?.session.storyText({ kind: 'body' }) ?? null;

function harness(mount: 'root' | 'by hand') {
  const rooms = countingRooms();
  const options = {
    [DOCUMENT_CREATE_ROOM_FOR_TESTS]: rooms.create,
  } as UseDocumentCollaborationOptions;
  const seen = { editor: null as DocxEditorInstance | null };
  const live = { room: null as unknown as UseDocumentCollaborationReturn };
  const onReady = (editor: unknown) => void (seen.editor = editor as DocxEditorInstance);
  function Host() {
    const room = useDocumentCollaboration(options);
    live.room = room;
    if (mount === 'root') {
      return (
        <DocxEditorCollaborationRoot
          collaboration={room}
          fallback={<p>Connecting…</p>}
          fonts={[]}
          onReady={onReady}
        >
          {pages}
        </DocxEditorCollaborationRoot>
      );
    }
    if (!room.session) return <p>Connecting…</p>;
    return (
      <DocxEditorRoot
        key={room.session.sessionId}
        modules={room.modules}
        fonts={[]}
        onReady={onReady}
      >
        {pages}
      </DocxEditorRoot>
    );
  }
  return { rooms, seen, live, view: render(<Host />) };
}

for (const mount of ['root', 'by hand'] as const) {
  test(`${mount}: opens the room and writes no DOCX file`, async () => {
    const { rooms, seen, live, view } = harness(mount);
    expect(view.container.textContent).toBe('Connecting…');
    expect(live.room.document).toBeNull();
    await act(async () => void (await live.room.connect(rooms.options('Shared text'))));
    expect(text(seen.editor)).toBe('Shared text');
    expect(live.room.session?.statusSnapshot().status).toBe('ready');
    expect(rooms.reads()).toBe(0);

    // The host asks for the file: the hook gives the bytes of the room, and always the same.
    expect(live.room.document).toBeInstanceOf(Uint8Array);
    expect(live.room.document).toBe(live.room.document!);
    expect(rooms.reads()).toBeGreaterThan(0);
  });
}

test('after `leave`, the root mounts the bytes that the host kept', async () => {
  const { rooms, seen, live } = harness('root');
  await act(async () => void (await live.room.connect(rooms.options('Shared text'))));
  const left = seen.editor;
  await act(async () => {
    left!.surface!.type('My ');
    const saved = new Uint8Array((await left!.save()) as ArrayBuffer);
    live.room.leave(saved);
  });
  expect(live.room.session).toBeNull();
  expect(seen.editor).not.toBe(left);
  expect(text(seen.editor)).toBe('My Shared text');
  expect(rooms.reads()).toBe(0);
});

test('a session that supplies no document gets the bytes of the source', async () => {
  const rooms = countingRooms();
  const room = await rooms.create(rooms.options('Shared text'));
  const source = rooms.withoutPackage(room) as CollaborationRootSource;
  let editor: DocxEditorInstance | null = null;
  render(
    <DocxEditorCollaborationRoot
      collaboration={source}
      fonts={[]}
      onReady={(ready) => void (editor = ready as DocxEditorInstance)}
    >
      {pages}
    </DocxEditorCollaborationRoot>
  );
  await act(async () => {});
  expect(text(editor)).toBe('Shared text');
  expect(rooms.reads()).toBeGreaterThan(0);
});
