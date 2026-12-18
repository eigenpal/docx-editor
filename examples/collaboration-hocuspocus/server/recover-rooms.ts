// Only the deployment supplies the trusted previous installation. No room selects code.
import { spawn } from 'node:child_process';
import { isAbsolute } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import type { openSqliteRooms } from './sqlite-rooms.ts';

type Rooms = ReturnType<typeof openSqliteRooms>;

export async function recoverBeforeListen(rooms: Rooms, entry: string, args: string[] = []) {
  const formats = rooms.pendingFormats();
  if (!formats.length) return;
  if (!isAbsolute(entry) || formats.length !== 1)
    throw new Error('Check the previous server installation');
  const child = spawn(process.execPath, [entry, ...args], {
    env: { ...process.env, COLLAB_RECOVER_FORMAT: formats[0], COLLAB_PREVIOUS_SERVER: '' },
    stdio: 'inherit',
    timeout: 120_000,
    killSignal: 'SIGKILL',
  });
  const cancel = () => {
    child.kill('SIGKILL');
  };
  process.once('SIGTERM', cancel);
  process.once('SIGINT', cancel);
  try {
    const code = await new Promise<number | null>((resolve, reject) => {
      child.once('error', reject);
      child.once('exit', resolve);
    });
    if (code !== 0) throw new Error('Room recovery incomplete. Keep the previous format.');
  } finally {
    process.off('SIGTERM', cancel);
    process.off('SIGINT', cancel);
  }
}

export async function finishRecovery(
  rooms: Pick<Rooms, 'allReconnected' | 'prepareRecovery'>,
  extension: {
    drain(options?: { timeoutMs?: number }): Promise<{
      asked: number;
      answered: number;
      unsupported?: number;
    }>;
  },
  server: { destroy(): Promise<unknown> },
  timeoutMs = 90_000
) {
  let commit: () => void;
  try {
    const deadline = Date.now() + timeoutMs;
    while (!rooms.allReconnected()) {
      if (Date.now() >= deadline) break;
      await delay(100);
    }
    // A missing participant can keep the reconnect window open until the deadline.
    // Allow a late sync to finish. Two attempts leave 10 s for startup and shutdown under the
    // parent's 120 s limit. Never accept a smaller set after a lost connection.
    const drain = () => extension.drain({ timeoutMs: 10_000 });
    const first = await drain();
    const result = !first.unsupported && first.answered < first.asked ? await drain() : first;
    if (result.unsupported || result.asked !== first.asked || result.answered !== result.asked)
      throw new Error('Incomplete recovery drain');
    commit = rooms.prepareRecovery(result.asked);
  } catch (error) {
    // Flush accepted edits even if the room must stay on the previous format.
    try {
      await server.destroy();
    } catch (shutdownError) {
      throw new AggregateError([error, shutdownError], 'Room recovery and shutdown failed');
    }
    throw error;
  }
  await server.destroy();
  commit();
}
