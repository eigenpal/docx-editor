import { expect, test } from 'bun:test';
import { liveBaseline, liveUpgrade, originalRelease } from './live-upgrade.mjs';
import { read } from './common.mjs';

const entry = { version: '2.44.0', format: 'docx-collaboration:1.5.5.1' };
const next = { version: '2.46.0', format: 'docx-collaboration:1.6.6.2' };
const scenarios = ['drain', 'clients-first', 'overlap', 'cold-rooms', 'missing-peer', 'crash'];
const success = (names: string[]) =>
  'ROOM_RESULTS ' +
  JSON.stringify(
    Object.fromEntries(
      names.map((name) => [
        name,
        name === 'crash'
          ? { before: 56, lostWithTheCrash: 0 }
          : name === 'drain'
            ? { before: 60, asked: 2, answered: 2 }
            : { before: 1 },
      ])
    )
  );

test('the latest published release owns the check, including a retry after capture', () => {
  expect(liveBaseline([entry, next], next.format)).toBe(next);
  expect(liveBaseline([entry, next], next.format, next.version)).toBe(entry);
  expect(liveBaseline([entry, next], 'docx-collaboration:2.6.6.2', next.version)).toBe(next);
});

test('same-format deployments require a rollback with both participants', () => {
  const result = liveUpgrade(entry, entry.format, 'old', 'new', (_cmd: string, args: string[]) => {
    expect(args.slice(-2)).toEqual(['--only', 'same-format']);
    return success(['same-format']);
  });
  expect(result.from).toBe(result.to);
});

for (const format of ['2.5.5.1', '1.6.5.1', '1.5.6.1', '1.5.5.2']) {
  test('require the full live matrix for ' + format, () => {
    const result = liveUpgrade(
      entry,
      'docx-collaboration:' + format,
      'old',
      'new',
      (_cmd: string, args: string[]) => {
        if (args.includes('-e')) return 'function';
        expect(args).toContain('--installed');
        expect(args).not.toContain('--only');
        return success(scenarios);
      }
    );
    expect(Object.keys(result.scenarios)).toEqual(scenarios);
  });
}

test('missing bridge, missing evidence, lost edits, and child failures block approval', () => {
  const check = (output: string) =>
    liveUpgrade(entry, next.format, 'old', 'new', (_cmd: string, args: string[]) =>
      args.includes('-e') ? 'function' : output
    );
  expect(() => liveUpgrade(entry, next.format, 'old', 'new', () => 'undefined')).toThrow(
    'Publish and catalog a bridge'
  );
  expect(() => check('')).toThrow('Missing live room report');
  expect(() => check(success(scenarios).replace('"answered":2', '"answered":1'))).toThrow(
    'Incomplete room drain'
  );
  expect(() => check(success(scenarios).replace('"asked":2', '"asked":0'))).toThrow(
    'Expected both participants'
  );
  for (const name of scenarios)
    expect(() => check(success(scenarios.filter((n) => n !== name)))).toThrow('result for ' + name);
  expect(() =>
    check(success(scenarios).replace('"lostWithTheCrash":0', '"lostWithTheCrash":56'))
  ).toThrow('lost edits');
  expect(() => check(success(scenarios).replace('"before":56', '"before":0'))).toThrow('no edits');
  expect(() =>
    liveUpgrade(entry, entry.format, 'old', 'new', () => {
      throw new Error('child failed');
    })
  ).toThrow('child failed');
});

test('both CI and publication run the shared release matrix', () => {
  for (const file of ['ci', 'release']) {
    expect(read('.github/workflows/' + file + '.yml')).toContain(
      'node scripts/collaboration/test.mjs --all'
    );
  }
  expect(read('scripts/collaboration/test.mjs')).toContain(
    'liveUpgrade(entry, info.format, directory, candidate, run, previous)'
  );
});

test('a format change must retain edits from the release before the bridge', () => {
  const bridge = { ...entry, version: '2.45.0' };
  const patch = { ...bridge, version: '2.45.1' };
  const releases = [entry, bridge, patch, next];
  expect(originalRelease(releases, patch, next.format)).toBe(entry);
  expect(originalRelease(releases, patch, patch.format)).toBeUndefined();
  // A later format has its own predecessor. Never seed it with an incompatible room.
  const newer = { ...next, version: '2.46.1' };
  expect(originalRelease([...releases, newer], newer, 'future')).toBe(next);
  expect(originalRelease(releases, bridge, next.format)).toBe(entry);
  expect(originalRelease(releases, bridge, entry.format)).toBeUndefined();
  expect(originalRelease(releases, next, 'future')).toBeUndefined();
  const execute = (_cmd: string, args: string[]) => {
    if (args.includes('-e')) return 'function';
    expect(args).toContain('--previous');
    return success(scenarios);
  };
  expect(() => liveUpgrade(bridge, next.format, 'bridge', 'target', execute, 'original')).toThrow(
    'pre-bridge room'
  );
});
