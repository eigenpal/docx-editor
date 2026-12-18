import './dom-setup.ts';
import { test } from 'bun:test';
import { act, render } from '@testing-library/react';
import type { Editor } from '@docx-editor.dev/core/contracts/editor';
import { DocxEditor } from '../src/components/DocxEditor';
import { collaborationModule } from '../../pro/src/collaboration/collaboration-module';
import {
  SOURCE,
  checkRoomFileOpen,
  checkDeferredOpen,
} from '../../pro/src/collaboration/__tests__/room-file-picker-support';

test('a room disables the default file picker but keeps the host Open action', async () => {
  await checkRoomFileOpen('react-menu-open', async (room, onOpen) => {
    const { container, unmount } = render(
      <DocxEditor
        document={room.document}
        modules={[collaborationModule({ session: room.session })]}
        {...(onOpen ? { onOpen } : {})}
      />
    );
    await act(async () => {});
    return {
      container,
      unmount,
      update: async (action) => {
        await act(async () => {
          action();
        });
      },
    };
  });
});

test('a late local read does not load or rename a shared document', async () => {
  const opened: string[] = [];
  let editor!: Editor;
  const view = render(
    <DocxEditor.Root
      document={SOURCE}
      onReady={(value) => {
        editor = value;
      }}
    >
      <DocxEditor.Menu onOpenFile={(file) => opened.push(file.name)} />
      <DocxEditor.Viewport>
        <DocxEditor.Content />
      </DocxEditor.Viewport>
    </DocxEditor.Root>
  );
  try {
    await act(async () => {});
    await checkDeferredOpen(view.container, editor, opened, async (run) => {
      await act(async () => {
        run();
      });
    });
  } finally {
    view.unmount();
  }
});
