import { collaborationServerExtension } from '@docx-editor.dev/pro/collaboration';
import { createRoomStorage } from '../../collaboration-hocuspocus/server/room-storage.ts';
import { logRoomEvent } from '../../shared/room-events.ts';

// The agent seeds a new room with the uploaded DOCX. Keep existing room and download paths.
export function reviewRoomExtension(directory: string) {
  return collaborationServerExtension({
    storage: createRoomStorage(directory, 'review'),
    compactOnLoad: true,
    onEvent: logRoomEvent,
  });
}
