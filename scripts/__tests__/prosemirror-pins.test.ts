// The root `overrides` and `resolutions` pin every ProseMirror package to one
// copy, so the repository tests exactly one version of each. The published
// packages declare their own ranges. When a range moves past the pin (a
// dependency bump raises the floor), consumers install a version that this
// repository never tests. This test keeps each pin inside every declared range.
import { describe, expect, test } from 'bun:test';
import { readdirSync, readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';

const root = join(import.meta.dir, '..', '..');
const readJson = (path: string): Record<string, unknown> =>
  JSON.parse(readFileSync(path, 'utf8')) as Record<string, unknown>;

const rootPackage = readJson(join(root, 'package.json'));
const pinsOf = (field: 'overrides' | 'resolutions'): Record<string, string> =>
  Object.fromEntries(
    Object.entries((rootPackage[field] ?? {}) as Record<string, unknown>).filter(
      (entry): entry is [string, string] =>
        entry[0].startsWith('prosemirror-') && typeof entry[1] === 'string'
    )
  );

const overrides = pinsOf('overrides');
const resolutions = pinsOf('resolutions');

const dependencyFields = ['dependencies', 'peerDependencies', 'devDependencies'] as const;
const packageDirs = readdirSync(join(root, 'packages'))
  .map((name) => join(root, 'packages', name))
  .filter((dir) => existsSync(join(dir, 'package.json')));

describe('ProseMirror pins', () => {
  test('overrides and resolutions pin the same versions', () => {
    expect(Object.keys(overrides).length).toBeGreaterThan(0);
    expect(resolutions).toEqual(overrides);
  });

  test('each pin satisfies every range a workspace package declares', () => {
    const outside: string[] = [];
    for (const dir of packageDirs) {
      const manifest = readJson(join(dir, 'package.json'));
      for (const field of dependencyFields) {
        const deps = (manifest[field] ?? {}) as Record<string, string>;
        for (const [name, pin] of Object.entries(overrides)) {
          const range = deps[name];
          if (range === undefined) continue;
          if (!Bun.semver.satisfies(pin, range)) {
            outside.push(`${manifest.name as string} ${field} ${name} ${range} (pinned ${pin})`);
          }
        }
      }
    }
    expect(outside).toEqual([]);
  });
});
