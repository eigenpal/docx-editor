import { expect, test } from 'bun:test';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import * as Y from 'yjs';
import {
  collaborationMigrationNeed,
  DOCUMENT_COLLABORATION_VERSIONS,
  prepareCollaborationServerDocument,
  readCollaborationDocument,
} from '@docx-editor.dev/pro/collaboration';
import { asEarlierFormat } from '../../collaboration-hocuspocus/server/earlier-format.ts';
import { stateDigest } from '../../collaboration-hocuspocus/server/room-files.ts';
import { reviewRoomExtension } from './stored-room.ts';
import { sampleDocument } from './sample.ts';
import { seedGeneration } from '../../../packages/pro/src/collaboration/room-generation.ts';

const id = 'review-room-12345678901234567890';

async function loadStoredReviewRoom(document: Y.Doc, file: string) {
  const extension = reviewRoomExtension(path.dirname(file));
  await extension.onLoadDocument({ documentName: id, document, context: {} });
}

async function withRoom(run: (live: Y.Doc, file: string) => Promise<void>) {
  const directory = await mkdtemp(path.join(tmpdir(), 'review-saved-room-'));
  const live = new Y.Doc();
  prepareCollaborationServerDocument(live);
  try {
    await run(live, path.join(directory, `${id}.ydoc`));
  } finally {
    live.destroy();
    await rm(directory, { recursive: true, force: true });
  }
}

for (const kind of ['malformed', 'incompatible', 'missing-content'] as const) {
  test(`${kind} saved state leaves the live room and saved bytes unchanged`, async () => {
    await withRoom(async (live, file) => {
      const candidate = new Y.Doc();
      let stored: Uint8Array;
      try {
        const meta = candidate.getMap('docx-package-meta-v1');
        meta.set('initialized', true);
        meta.set('documentId', id);
        for (const [field, value] of Object.entries(DOCUMENT_COLLABORATION_VERSIONS)) {
          meta.set(field, value);
        }
        if (kind === 'incompatible') {
          meta.set('sharedSchemaVersion', DOCUMENT_COLLABORATION_VERSIONS.sharedSchemaVersion + 1);
        }
        stored = kind === 'malformed' ? new Uint8Array([255]) : Y.encodeStateAsUpdate(candidate);
      } finally {
        candidate.destroy();
      }
      await writeFile(file, stored);
      live.getMap('sentinel').set('value', 'unchanged');
      const before = Y.encodeStateAsUpdate(live);
      await expect(loadStoredReviewRoom(live, file)).rejects.toMatchObject({
        reason: kind === 'incompatible' ? 'collaboration-format-mismatch' : 'invalid-saved-room',
      });
      expect(Y.encodeStateAsUpdate(live)).toEqual(before);
      expect(Array.from(await readFile(file))).toEqual(Array.from(stored));
    });
  });
}

test('a missing saved file allows an empty room', async () => {
  await withRoom(async (live, file) => {
    const before = Y.encodeStateAsUpdate(live);
    await loadStoredReviewRoom(live, file);
    expect(Y.encodeStateAsUpdate(live)).toEqual(before);
  });
});

test('a valid saved room loads and exports its content', async () => {
  await withRoom(async (live, file) => {
    const stored = await seedGeneration(sampleDocument(), id);
    await writeFile(file, stored);
    await loadStoredReviewRoom(live, file);
    const expected = new Y.Doc();
    prepareCollaborationServerDocument(expected);
    try {
      Y.applyUpdate(expected, stored);
      const docx = readCollaborationDocument(expected);
      expect(readCollaborationDocument(live)).toEqual(docx);
      const exported = path.join(path.dirname(file), id + '.docx');
      expect(new Uint8Array(await readFile(exported))).toEqual(new Uint8Array(docx));
      expect(await readFile(exported + '.sha256', 'utf8')).toBe(stateDigest(await readFile(file)));
    } finally {
      expected.destroy();
    }
  });
});

test('a review with metadata and no state cannot start again', async () => {
  await withRoom(async (live, file) => {
    await writeFile(path.join(path.dirname(file), id + '.json'), JSON.stringify({ roomId: id }));
    await expect(loadStoredReviewRoom(live, file)).rejects.toMatchObject({
      reason: 'saved-room-unavailable',
    });
  });
});

test('the review bridge refuses a missing digest and backs up a verified earlier room exactly once', async () => {
  await withRoom(async (live, file) => {
    const current = await seedGeneration(sampleDocument(), id);
    const earlier = asEarlierFormat(current);
    const doc = new Y.Doc();
    Y.applyUpdate(doc, current);
    const docx = readCollaborationDocument(doc);
    doc.destroy();
    const exported = path.join(path.dirname(file), id + '.docx');
    await writeFile(file, earlier);
    await writeFile(exported, docx);
    await expect(loadStoredReviewRoom(live, file)).rejects.toMatchObject({
      reason: 'saved-room-unavailable',
    });
    expect(stateDigest(await readFile(file))).toBe(stateDigest(earlier));
    await writeFile(exported + '.sha256', stateDigest(earlier));
    await loadStoredReviewRoom(live, file);
    expect(collaborationMigrationNeed(await readFile(file))).toBe('current');
    const reopened = new Y.Doc();
    try {
      await loadStoredReviewRoom(reopened, file);
      expect(readCollaborationDocument(reopened)).toEqual(docx);
      expect(stateDigest(await readFile(file + '.previous'))).toBe(stateDigest(earlier));
    } finally {
      reopened.destroy();
    }
  });
});
