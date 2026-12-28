/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// The Vue twin of `collaboration-root-document.test.tsx`: the session supplies the document, so
// nothing writes a DOCX file until the host reads `document`.
import { GlobalRegistrator } from '@happy-dom/global-registrator';
if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();

import { afterEach, expect, test } from 'bun:test';
import { createApp, defineComponent, h, reactive } from 'vue';
import type { DocxEditorInstance } from '@docx-editor.dev/core/editor';
import { DocxEditorContent, DocxEditorRoot, DocxEditorViewport } from '@docx-editor.dev/vue';
import { flush } from '../../../vue/test/helpers/mount.ts';
import { DocxEditorCollaborationRoot, type CollaborationRootSource } from '../vue/index.ts';
import {
  DOCUMENT_CREATE_ROOM_FOR_TESTS,
  useDocumentCollaboration,
  type UseDocumentCollaborationOptions,
} from '../vue/useDocumentCollaboration.ts';
import { closeRooms, countingRooms } from './collaboration-root-rooms.ts';

const unmounts: (() => void)[] = [];
afterEach(() => {
  for (const unmount of unmounts.splice(0)) unmount();
  closeRooms();
});

const pages = () => h(DocxEditorViewport, null, { default: () => h(DocxEditorContent) });
const text = (editor: DocxEditorInstance | null) =>
  editor?.surface?.session.storyText({ kind: 'body' }) ?? null;

function mount(component: ReturnType<typeof defineComponent>): HTMLElement {
  const container = document.createElement('div');
  document.body.append(container);
  const app = createApp(component);
  app.mount(container);
  unmounts.push(() => {
    app.unmount();
    container.remove();
  });
  return container;
}

function harness(kind: 'root' | 'by hand') {
  const rooms = countingRooms();
  const options = {
    [DOCUMENT_CREATE_ROOM_FOR_TESTS]: rooms.create,
  } as UseDocumentCollaborationOptions;
  const seen = { editor: null as DocxEditorInstance | null };
  const onReady = (editor: unknown) => void (seen.editor = editor as DocxEditorInstance);
  const setup = () => reactive(useDocumentCollaboration(options));
  let room!: ReturnType<typeof setup>;
  const container = mount(
    defineComponent({
      setup() {
        room = setup();
        return () => {
          if (kind === 'root') {
            return h(
              DocxEditorCollaborationRoot,
              { collaboration: room as CollaborationRootSource, fonts: [], onReady },
              { default: pages, fallback: () => h('p', 'Connecting…') }
            );
          }
          if (!room.session) return h('p', 'Connecting…');
          return h(
            DocxEditorRoot,
            { key: room.session.sessionId, modules: room.modules, fonts: [], onReady },
            { default: pages }
          );
        };
      },
    })
  );
  return { rooms, seen, room, container };
}

for (const kind of ['root', 'by hand'] as const) {
  test(`${kind}: opens the room and writes no DOCX file`, async () => {
    const { rooms, seen, room, container } = harness(kind);
    expect(container.textContent).toBe('Connecting…');
    expect(room.document).toBeNull();
    await room.connect(rooms.options('Shared text'));
    await flush();
    expect(text(seen.editor)).toBe('Shared text');
    expect(room.session?.statusSnapshot().status).toBe('ready');
    expect(rooms.reads()).toBe(0);

    // The host asks for the file: the composable gives the bytes of the room, always the same.
    expect(room.document).toBeInstanceOf(Uint8Array);
    expect(room.document).toBe(room.document);
    expect(rooms.reads()).toBeGreaterThan(0);
  });
}

test('after `leave`, the root mounts the bytes that the host kept', async () => {
  const { rooms, seen, room } = harness('root');
  await room.connect(rooms.options('Shared text'));
  await flush();
  const left = seen.editor;
  left!.surface!.type('My ');
  room.leave(new Uint8Array((await left!.save()) as ArrayBuffer));
  await flush();
  expect(room.session).toBeNull();
  expect(seen.editor).not.toBe(left);
  expect(text(seen.editor)).toBe('My Shared text');
  expect(rooms.reads()).toBe(0);
});

test('a session that supplies no document gets the bytes of the source', async () => {
  const rooms = countingRooms();
  const room = await rooms.create(rooms.options('Shared text'));
  const collaboration = rooms.withoutPackage(room) as CollaborationRootSource;
  let editor: DocxEditorInstance | null = null;
  mount(
    defineComponent({
      setup: () => () =>
        h(
          DocxEditorCollaborationRoot,
          {
            collaboration,
            fonts: [],
            onReady: (ready: unknown) => void (editor = ready as DocxEditorInstance),
          },
          { default: pages }
        ),
    })
  );
  await flush();
  expect(text(editor)).toBe('Shared text');
  expect(rooms.reads()).toBeGreaterThan(0);
});
