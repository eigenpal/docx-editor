import type { CollaborationServerEvent } from '@docx-editor.dev/pro/collaboration';

/** What the server did to a room. Events hold positions and codes, never document text. */
export function logRoomEvent(event: CollaborationServerEvent): void {
  if (event.type === 'room-upgraded') {
    if (event.backup === 'not-configured')
      console.warn(
        `[room ${event.roomName}] No adapter backup. Verify your independent backup before continuing.`
      );
    process.stdout.write(`[room ${event.roomName}] upgraded from ${event.from} to ${event.to}\n`);
  } else if (event.type === 'room-upgrade-refused') {
    console.warn(`[room ${event.roomName}] not upgraded: ${event.reason} ${event.code ?? ''}`);
  } else if (event.type === 'room-upgrade-deferred') {
    console.warn(
      `[room ${event.roomName}] room-upgrade-pending. Wait for the owner to release the room. Check routing if this persists.`
    );
  } else if (event.type === 'room-export-failed') {
    console.warn(`[room ${event.roomName}] not stored, no .docx export: ${event.code}`);
  } else if (event.type === 'rooms-drained') {
    if (event.unsupported)
      console.warn(
        `${event.unsupported} connections cannot confirm the drain. Keep the previous format until users save their edits and refresh.`
      );
    if (event.answered < event.asked)
      console.warn(
        `Only ${event.answered} of ${event.asked} room connections confirmed the update. Keep the previous build available for recovery.`
      );
  } else if ('code' in event) {
    console.warn(`[room ${event.roomName}] ${event.type}: ${event.code}`);
  } else if (event.type === 'room-store-conflict') {
    console.warn(
      `[room ${event.roomName}] Storage rejected an outdated save. Check room ownership and the stored state digest before retrying.`
    );
  }
}
