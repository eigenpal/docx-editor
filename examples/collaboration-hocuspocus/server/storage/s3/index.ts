import { randomUUID } from 'node:crypto';
import {
  GetObjectCommand,
  HeadBucketCommand,
  NoSuchKey,
  PutObjectCommand,
  S3Client,
  S3ServiceException,
} from '@aws-sdk/client-s3';
import type { CollaborationRoomStorage } from '@docx-editor.dev/pro/collaboration';
import { ROOM_ID, stateDigest } from '../../room-files.ts';

// Each room has one mutable manifest. Never publish a reference before its bytes exist.
interface Manifest {
  version: 1;
  revision: string;
  state: string;
  exported: { docx: string; stateDigest: string } | null;
  previous: string | null;
}
const isHash = (value: unknown) => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
const MAX_BYTES = 64 * 1024 * 1024;

function parseManifest(bytes: Uint8Array): Manifest {
  const value = JSON.parse(new TextDecoder().decode(bytes));
  if (
    value?.version !== 1 ||
    typeof value.revision !== 'string' ||
    !value.revision ||
    !isHash(value.state) ||
    !(value.previous === null || isHash(value.previous)) ||
    !(
      value.exported === null ||
      (isHash(value.exported?.docx) && isHash(value.exported?.stateDigest))
    )
  )
    throw new Error('Invalid S3 room manifest.');
  return value;
}

function prefix(name: string) {
  if (!ROOM_ID.test(name)) throw new Error('Invalid room ID');
  return `rooms/${name}/`;
}

export function s3Client(endpoint?: string) {
  // A timed-out manifest write might have committed. Do not retry it as a new write.
  return new S3Client({
    maxAttempts: 1,
    requestHandler: { connectionTimeout: 5000, requestTimeout: 30000, throwOnRequestTimeout: true },
    ...(endpoint
      ? {
          endpoint,
          forcePathStyle: true,
          region: 'us-east-1',
          credentials: { accessKeyId: 'test', secretAccessKey: 'test' },
        }
      : {}),
  });
}

export async function openS3(bucket: string, client: S3Client) {
  try {
    await client.send(new HeadBucketCommand({ Bucket: bucket }));
  } catch {
    client.destroy();
    throw new Error(
      'Cannot open the S3 room bucket. Check the bucket, region, endpoint, and permissions.'
    );
  }

  async function get(key: string, limit: number) {
    const { Body, ContentLength, ETag } = await client.send(
      new GetObjectCommand({ Bucket: bucket, Key: key })
    );
    if (!Body || !ETag || !ContentLength || ContentLength > limit) {
      if (Body && 'destroy' in Body) Body.destroy();
      throw new Error('Missing, empty, or oversized S3 room object.');
    }
    const bytes = await Body.transformToByteArray();
    if (bytes.length !== ContentLength) throw new Error('Incomplete S3 room object.');
    return { bytes, etag: ETag };
  }

  async function read(name: string) {
    try {
      const { bytes, etag } = await get(prefix(name) + 'manifest.json', 4096);
      return { manifest: parseManifest(bytes), etag };
    } catch (error) {
      // A missing bucket, permission error, or damaged object must stop the load.
      if (error instanceof NoSuchKey) return null;
      throw error;
    }
  }

  async function blob(name: string, kind: 'state' | 'docx', hash: string) {
    const { bytes } = await get(prefix(name) + kind + '/' + hash, MAX_BYTES);
    if (stateDigest(bytes) !== hash) throw new Error('Damaged S3 room object.');
    return bytes;
  }

  async function upload(name: string, kind: 'state' | 'docx', bytes: Uint8Array) {
    if (!bytes.length || bytes.length > MAX_BYTES) throw new Error('Invalid S3 room object size.');
    const hash = stateDigest(bytes);
    try {
      await client.send(
        new PutObjectCommand({
          Bucket: bucket,
          Key: prefix(name) + kind + '/' + hash,
          Body: bytes,
          IfNoneMatch: '*',
          ChecksumSHA256: Buffer.from(hash, 'hex').toString('base64'),
        })
      );
    } catch (error) {
      if (!(error instanceof S3ServiceException && error.$metadata.httpStatusCode === 412))
        throw error;
      await blob(name, kind, hash); // Confirm an existing object before reusing its key.
    }
    return hash;
  }

  async function publish(
    name: string,
    etag: string | undefined,
    values: Omit<Manifest, 'version' | 'revision'>
  ) {
    const manifest: Manifest = { ...values, version: 1, revision: randomUUID() };
    try {
      await client.send(
        new PutObjectCommand({
          Bucket: bucket,
          Key: prefix(name) + 'manifest.json',
          Body: JSON.stringify(manifest),
          ...(etag ? { IfMatch: etag } : { IfNoneMatch: '*' }),
        })
      );
      return true;
    } catch (error) {
      if (
        error instanceof S3ServiceException &&
        (error.$metadata.httpStatusCode === 412 || error.name === 'ConditionalRequestConflict')
      )
        return false;
      // The response can be lost after S3 accepts a write. Only this revision confirms it.
      if ((await read(name))?.manifest.revision === manifest.revision) return true;
      throw error;
    }
  }

  const storage: CollaborationRoomStorage = {
    async load(name) {
      const current = await read(name);
      if (!current) return null;
      const { state, exported } = current.manifest;
      return {
        state: await blob(name, 'state', state),
        export: exported
          ? { docx: await blob(name, 'docx', exported.docx), stateDigest: exported.stateDigest }
          : null,
      };
    },
    async save(name, room, condition) {
      // Only a bridge server with one writer per room can use this example.
      if (!condition || condition.serverId !== undefined) return false;
      const current = await read(name);
      if ((current?.manifest.state ?? null) !== condition.replaces) return false;
      if (room.export && room.export.stateDigest !== stateDigest(room.state))
        throw new Error('The DOCX digest does not match the room state.');
      const state = await upload(name, 'state', room.state);
      const exported = room.export
        ? {
            docx: await upload(name, 'docx', room.export.docx),
            stateDigest: room.export.stateDigest,
          }
        : (current?.manifest.exported ?? null);
      return publish(name, current?.etag, {
        state,
        exported,
        previous: current?.manifest.previous ?? null,
      });
    },
    async backUp(name, bytes) {
      const current = await read(name);
      if (!current || current.manifest.state !== stateDigest(bytes))
        throw new Error('Room changed before backup.');
      const { state, exported } = current.manifest;
      // The state is immutable. Verify it and retain a pointer across subsequent saves.
      await blob(name, 'state', state);
      if (!(await publish(name, current.etag, { state, exported, previous: state })))
        throw new Error('Room changed during backup.');
    },
  };
  return {
    storage,
    known: async (name: string) => (await read(name)) !== null,
    close: () => client.destroy(),
  };
}
