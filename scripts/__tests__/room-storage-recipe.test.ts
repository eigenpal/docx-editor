import { expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { codeBlocks, tsModuleName } from '../check-recipe-code.mjs';

// Test the exact consumer example against both save signatures. The query
// result models affected rows. The Docker probes check database behavior.
test('the packaged room recipe reports rejected writes and refuses unsupported holds', async () => {
  const root = resolve(import.meta.dir, '../..');
  const guide = readFileSync(join(root, 'packages/pro/docs/collaboration-storage.md'), 'utf8');
  const sample = codeBlocks(guide).find(({ code }) => tsModuleName(code) === 'room-storage');
  if (!sample) throw new Error('Missing room-storage.ts in the packaged recipe');
  // Keep the module under the root tsconfig so a clean checkout resolves SDK sources.
  const cache = join(root, '.cache/collaboration');
  mkdirSync(cache, { recursive: true });
  const dir = mkdtempSync(join(cache, 'recipe-'));
  try {
    const path = join(dir, 'room-storage.ts');
    writeFileSync(path, sample.code);
    const { roomStorage } = await import(path);
    let rowCount = 0;
    const queries: unknown[][] = [];
    const storage = roomStorage({
      async query(_sql: string, values: unknown[]) {
        queries.push(values);
        return { rowCount, rows: [] };
      },
    });
    const room = { state: new Uint8Array([0, 255]), export: null };
    const digest = 'a'.repeat(64);
    expect(await storage.save('r', room, { replaces: null })).toBe(false);
    expect(await storage.save('r', room, { replaces: digest })).toBe(false);
    expect(queries).toEqual([
      ['r', room.state, null, null],
      ['r', room.state, null, null, digest],
    ]);
    await expect(storage.backUp('r', room.state)).rejects.toThrow('Room changed before backup');
    rowCount = 1;
    expect(await storage.save('r', room, { replaces: digest, serverId: 'old' })).toBe(false);
    expect(queries).toHaveLength(3);
    expect(await storage.save('r', room, { replaces: digest })).toBe(true);
    expect(await storage.save('r', room, { replaces: null })).toBe(true);
    expect(await storage.save('r', room)).toBeUndefined();
    expect(queries).toHaveLength(6);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
