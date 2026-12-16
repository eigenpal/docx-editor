import type { CollaborationRoomStorage } from '@docx-editor.dev/pro/collaboration';
import { admissionError } from '../../shared/admission.ts';
import { DATA_DIR, roomIsKnown } from '../room-files.ts';
import { createRoomStorage } from '../room-storage.ts';
import type { openSqliteRooms } from '../sqlite-rooms.ts';
import { storageConfig } from './config.ts';

interface Rooms {
  label: string;
  storage: CollaborationRoomStorage;
  known(name: string): Promise<boolean> | boolean;
  close(): void | Promise<void>;
  sqlite?: ReturnType<typeof openSqliteRooms>;
}

export async function openRooms(
  env: NodeJS.ProcessEnv,
  serverId: string,
  format: string
): Promise<Rooms> {
  const config = storageConfig(env);
  if (env.COLLAB_RECOVER_FORMAT && env.COLLAB_RECOVER_FORMAT !== format)
    throw new Error('Use the server that wrote the pending rooms for recovery.');
  if (config.kind === 'files')
    return { label: DATA_DIR, known: roomIsKnown, storage: createRoomStorage(), close() {} };
  if (config.kind === 'sqlite') {
    const { openSqliteRooms } = await import('../sqlite-rooms.ts');
    const sqlite = openSqliteRooms(config.filename, serverId, format, !!env.COLLAB_RECOVER_FORMAT);
    return {
      label: config.filename,
      storage: sqlite.storage,
      known: sqlite.known,
      close: sqlite.close,
      sqlite,
    };
  }

  const backend = await (config.kind === 'postgres'
    ? import('./postgres/index.ts').then(({ openPostgres }) => openPostgres(config.url))
    : import('./s3/index.ts').then(({ openS3, s3Client }) =>
        openS3(config.bucket, s3Client(config.endpoint))
      ));

  // Expose a stable refusal. Driver errors can contain credentials or document bytes.
  async function checked<T>(operation: string, run: () => T | Promise<T>): Promise<T> {
    try {
      return await run();
    } catch {
      console.warn(
        `Room storage failed (${config.kind}, ${operation}). Check connectivity, permissions, and stored data.`
      );
      throw admissionError('saved-room-unavailable');
    }
  }

  const { storage } = backend;
  return {
    label: config.kind === 'postgres' ? 'PostgreSQL' : config.endpoint ? 'S3 (local Moto)' : 'S3',
    known: (name) => checked('lookup', () => backend.known(name)),
    storage: {
      load: (name) => checked('load', () => storage.load(name)),
      save: (name, room, condition) => checked('save', () => storage.save(name, room, condition)),
      backUp: (name, state) => checked('backup', () => storage.backUp!(name, state)),
    },
    close: backend.close,
  };
}
