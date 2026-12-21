import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { selectVersion, updateManifests } from './update-bun.mjs';

const published = '2026-01-01T00:00:00.000Z';
const week = 604800;
const now = Date.parse(published) + week * 1000;
const release = (v, overrides) => ({
  tag_name: 'bun-v' + v,
  published_at: published,
  draft: false,
  prerelease: false,
  ...overrides,
});

function lookup(name) {
  const versions = {};
  const time = {};
  for (const v of ['1.5.2', '1.5.10', '1.6.0']) {
    versions[v] = { dependencies: { 'bun-types': v } };
    time[v] = published;
  }
  return [name, { time, versions }];
}

test('waits seven full days even when the install setting is shorter', async () => {
  const releases = [release('1.5.2')];
  expect(await selectVersion('1.5.0', releases, now - 1, 0, lookup)).toBeNull();
  expect(await selectVersion('1.5.0', releases, now, week, lookup)).toBe('1.5.2');
  expect(await selectVersion('1.5.0', releases, now, week + 1, lookup)).toBeNull();
});

test('selects the highest eligible version when the newest package is too young', async () => {
  const releases = [release('1.5.10'), release('1.6.0'), release('1.5.2')];
  for (const late of ['bun', '@oven/bun-linux-x64', 'bun-types', '@types/bun']) {
    const result = await selectVersion('1.5.0', releases, now, week, (name) => {
      const entry = lookup(name);
      if (name === late) entry[1].time['1.6.0'] = '2026-01-01T00:00:00.001Z';
      return entry;
    });
    expect(result).toBe('1.5.10');
  }
});

test('ignores drafts, prereleases, invalid tags, old pins and unknown dates without fetching packages', async () => {
  const releases = [
    release('1.5.2', { draft: true }),
    release('1.6.0', { prerelease: true }),
    release('1.5.10', { published_at: null }),
    release('1.6.0-canary.1'),
    release('1.5.10\nother=bad'),
    release('1.5.0'),
    release('1.4.0'),
  ];
  expect(
    await selectVersion('1.5.0', releases, now, week, () => {
      throw new Error('unexpected lookup');
    })
  ).toBeNull();
});

test('rejects missing, deprecated, undated and mismatched packages', async () => {
  const releases = [release('1.6.0'), release('1.5.10'), release('1.5.2'), release('2.0.0')];
  const result = await selectVersion('1.5.0', releases, now, week, (name) => {
    const entry = lookup(name);
    if (name === 'bun') entry[1].versions['1.6.0'].deprecated = 'withdrawn';
    if (name === 'bun-types') delete entry[1].time['1.5.10'];
    if (name === '@types/bun') entry[1].versions['1.5.2'].dependencies['bun-types'] = '1.5.1';
    return entry;
  });
  expect(result).toBeNull();
});

test('pins the runtime and all workspaces that use the types', async () => {
  const root = mkdtempSync(join(tmpdir(), 'update-bun-'));
  try {
    const manifest = { devDependencies: { '@types/bun': '^1.5.0', other: '1.0.0' } };
    const workspaces = { '': manifest, 'examples/app': manifest, 'packages/other': {} };
    for (const [dir, data] of Object.entries(workspaces)) {
      await Bun.write(join(root, dir, 'package.json'), JSON.stringify(data));
    }
    await updateManifests('1.5.2', workspaces, root);
    expect(await Bun.file(join(root, '.bun-version')).text()).toBe('1.5.2\n');
    for (const dir of ['', 'examples/app']) {
      expect(await Bun.file(join(root, dir, 'package.json')).json()).toEqual({
        devDependencies: { '@types/bun': '1.5.2', other: '1.0.0' },
      });
    }
    expect(await Bun.file(join(root, 'packages/other/package.json')).text()).toBe('{}');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
