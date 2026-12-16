import { expect, test } from 'bun:test';
import { storageConfig } from './config.ts';

const pg = { COLLAB_POSTGRES_URL: 'postgresql://localhost/rooms' };
const s3 = { COLLAB_S3_BUCKET: 'rooms', AWS_REGION: 'us-east-1' };
const sqlite = { COLLAB_SQLITE_PATH: 'rooms.db' };
const local = { COLLAB_S3_BUCKET: 'rooms', COLLAB_S3_ENDPOINT: 'http://127.0.0.1:5000' };

test('only an unconfigured server uses the file store', () => {
  expect(storageConfig({})).toEqual({ kind: 'files' });
  expect(storageConfig(pg).kind).toBe('postgres');
  expect(storageConfig(sqlite).kind).toBe('sqlite');
  expect(storageConfig(s3)).toEqual({ kind: 's3', bucket: 'rooms', endpoint: undefined });
  expect(storageConfig(local)).toEqual({
    kind: 's3',
    bucket: 'rooms',
    endpoint: local.COLLAB_S3_ENDPOINT,
  });
});

test('refuse ambiguous, incomplete, or unsafe settings without echoing their values', () => {
  for (const env of [
    { ...pg, ...s3 },
    { ...sqlite, ...s3 },
    { ...pg, ...sqlite },
    { COLLAB_POSTGRES_URL: '' },
    { COLLAB_SQLITE_PATH: '  ' },
    { COLLAB_S3_BUCKET: '' },
    { COLLAB_POSTGRES_URL: 'https://secret@example.com' },
    { COLLAB_POSTGRES_URL: 'postgresql:///' },
    { COLLAB_S3_BUCKET: 'rooms' },
    { ...s3, COLLAB_S3_BUCKET: '../rooms' },
    { COLLAB_S3_ENDPOINT: local.COLLAB_S3_ENDPOINT },
    { ...s3, COLLAB_S3_ENDPOINT: 'https://secret@example.com' },
    { ...s3, COLLAB_S3_ENDPOINT: 'http://127.0.0.1:65536' },
    { ...s3, COLLAB_S3_ENDPOINT: 'http://127.0.0.1:5000@secret' },
    { ...pg, COLLAB_PREVIOUS_SERVER: '/secret' },
    { ...s3, COLLAB_RECOVER_FORMAT: 'previous' },
  ]) {
    expect(() => storageConfig(env)).toThrow();
    expect(() => storageConfig(env)).not.toThrow(/secret/);
  }
});
