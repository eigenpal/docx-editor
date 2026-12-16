import { expect, test } from 'bun:test';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { apiPackagesByFreshness, collaborationComparison } from './gates.mjs';

function write(path, seconds) {
  mkdirSync(join(path, '..'), { recursive: true });
  writeFileSync(path, '');
  utimesSync(path, seconds, seconds);
}

test('a package is checked only when its declarations are newer than its sources', () => {
  const root = mkdtempSync(join(tmpdir(), 'precommit-gates-'));
  try {
    // current: built after the last source edit. stale: a source edit after the build.
    // unbuilt: no declarations. Tests and the package's own dist/ never count as sources.
    write(join(root, 'current/src/index.ts'), 100);
    write(join(root, 'current/src/__tests__/late.test.ts'), 500);
    write(join(root, 'current/package.json'), 100);
    write(join(root, 'current/dist/index.d.ts'), 200);
    write(join(root, 'stale/src/deep/index.ts'), 300);
    write(join(root, 'stale/dist/index.d.ts'), 200);
    write(join(root, 'unbuilt/src/index.ts'), 100);
    const packages = [
      { name: 'current', root: 'current' },
      { name: 'stale', root: 'stale' },
      { name: 'unbuilt', root: 'unbuilt' },
      { name: 'skipped', root: 'skipped', disconnected: 'no build' },
    ];
    const { fresh, stale } = apiPackagesByFreshness(packages, root);
    expect(fresh.map((pkg) => pkg.name)).toEqual(['current']);
    expect(stale.map((pkg) => pkg.name)).toEqual(['stale', 'unbuilt']);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('only an explicit format base or upstream selects the batch policy', () => {
  const cwd = mkdtempSync(join(tmpdir(), 'precommit-format-'));
  const git = (...args) =>
    execFileSync(
      'git',
      [
        '-c',
        'user.name=Test',
        '-c',
        'user.email=test@example.com',
        '-c',
        'commit.gpgSign=false',
        ...args,
      ],
      { cwd, encoding: 'utf8' }
    ).trim();
  try {
    git('init', '-q', '-b', 'main');
    git('commit', '--allow-empty', '-qm', 'base');
    const main = git('rev-parse', 'HEAD');
    const normal = ['--base', main];
    expect(collaborationComparison(cwd)).toEqual(normal);
    git('remote', 'add', 'origin', '.');
    git('update-ref', 'refs/remotes/origin/main', main);
    git('checkout', '-qb', 'collaboration-format-next');
    git('commit', '--allow-empty', '-qm', 'batch');
    const batch = git('rev-parse', 'HEAD');
    git('update-ref', 'refs/remotes/origin/collaboration-format-next', batch);
    expect(collaborationComparison(cwd)).toEqual(normal);
    git('checkout', '-qb', 'topic', '--track', 'origin/collaboration-format-next');
    expect(collaborationComparison(cwd)).toEqual([
      '--base',
      batch,
      '--target',
      'collaboration-format-next',
    ]);
    // An explicit PR target takes precedence, even if the topic still tracks the batch.
    const baseKey = 'branch.topic.gh-merge-base';
    git('config', baseKey, 'main');
    expect(collaborationComparison(cwd)).toEqual(normal);
    git('config', '--unset', baseKey);
    git('branch', '--set-upstream-to=origin/main');
    expect(collaborationComparison(cwd)).toEqual(normal);
    // Pushing a topic normally makes it track its own remote branch.
    git('update-ref', 'refs/remotes/origin/topic', batch);
    git('branch', '--set-upstream-to=origin/topic');
    expect(collaborationComparison(cwd)).toEqual(normal);
    git('config', baseKey, 'collaboration-format-next');
    expect(collaborationComparison(cwd)).toEqual([
      '--base',
      batch,
      '--target',
      'collaboration-format-next',
    ]);
    expect(git('rev-parse', '--abbrev-ref', '@{upstream}')).toBe('origin/topic');
    git('checkout', '-q', '--detach');
    expect(collaborationComparison(cwd)).toEqual(normal);
    git('checkout', '-q', 'main');
    git('config', 'branch.main.gh-merge-base', 'collaboration-format-next');
    git('branch', '--set-upstream-to=origin/collaboration-format-next');
    expect(collaborationComparison(cwd)).toEqual(normal);
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
});
