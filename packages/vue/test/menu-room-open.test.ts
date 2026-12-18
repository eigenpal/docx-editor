import './dom-setup.ts';
import { test } from 'bun:test';
import { collaborationModule } from '../../pro/src/collaboration/collaboration-module';
import {
  checkRoomFileOpen,
  checkDeferredOpen,
} from '../../pro/src/collaboration/__tests__/room-file-picker-support';
import { h } from 'vue';
import { DocxEditorMenu } from '../src/editor/menu';
import { flush, mountEditorTree, mountSugarAsync } from './helpers/mount';

test('a room disables the default file picker but keeps the host Open action', async () => {
  await checkRoomFileOpen('vue-menu-open', async (room, onOpen) => {
    const { container, unmount } = await mountSugarAsync({
      document: room.document,
      modules: [collaborationModule({ session: room.session })],
      onOpen,
    });
    await flush();
    return {
      container,
      unmount,
      update: async (action) => {
        action();
        await flush();
      },
    };
  });
});

test('a late local read does not load or rename a shared document', async () => {
  const opened: string[] = [];
  const view = mountEditorTree(() => [
    h(DocxEditorMenu, { onOpenFile: (file: File) => opened.push(file.name) }),
  ]);
  try {
    await flush();
    await checkDeferredOpen(view.container, view.editor(), opened, async (run) => {
      run();
      await flush();
    });
  } finally {
    view.unmount();
  }
});
