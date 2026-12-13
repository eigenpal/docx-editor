import { expect, test } from 'bun:test';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { affected, select } from './select.mjs';

const probes = 'scripts/collaboration/storage/';
const sdk = 'packages/pro/src/collaboration/';
const all = ['postgres', 'mysql', 'redis', 's3'];

test('unrelated work and the fast model tests do not require Docker', () => {
  expect(affected([])).toEqual([]);
  expect(
    affected([
      'packages/react/src/index.ts',
      'docs/architecture/collaboration-storage-plan.md',
      'scripts/collaboration/recovery.mjs',
      sdk + 'document/index.ts',
      probes + 'postgres/README.md',
      probes + 'recovery.test.ts',
      probes + 'select.test.ts',
    ])
  ).toEqual([]);
});

for (const name of all) {
  test(`${name} changes select only ${name}`, () => {
    for (const file of [
      probes + name + '/index.mjs',
      probes + name + '/compose.yaml',
      sdk + 'storage/' + name + '/driver.ts',
      sdk + 'storage/' + name + '.ts',
    ]) {
      expect(affected([file])).toEqual([name]);
    }
    const config = Bun.YAML.parse(
      readFileSync(join(import.meta.dir, name, 'compose.yaml'), 'utf8')
    ) as {
      services: Record<string, { network_mode: string }>;
    };
    expect(Object.keys(config.services)).toEqual([name]);
    expect(config.services[name].network_mode).toBe('none');
  });
}

test('SQL changes select both SQL databases once, alongside any other affected backend', () => {
  expect(affected([probes + 'sql.mjs'])).toEqual(['postgres', 'mysql']);
  expect(
    affected([probes + 's3/index.mjs', probes + 'sql.mjs', probes + 'mysql/compose.yaml'])
  ).toEqual(['postgres', 'mysql', 's3']);
});

test('common probes and the shared storage contract cover every backend', () => {
  for (const file of [
    probes + 'probe.mjs',
    probes + 'select.mjs',
    sdk + 'collaboration-server.ts',
    sdk + 'collaboration-server-types.ts',
    sdk + 'room-migration.ts',
    sdk + 'storage/new-helper.ts',
  ])
    expect(affected([file])).toEqual(all);
});

test('explicit runs deduplicate services and reject invalid selections', () => {
  expect(select([])).toEqual(all);
  expect(select(['redis', 'redis'])).toEqual(['redis']);
  expect(() => select(['postgre'])).toThrow('Unknown storage service');
  expect(() => select(['s3'], 'HEAD')).toThrow();
  expect(() => select([], '')).toThrow();
  expect(select([], '0'.repeat(40))).toEqual(all);
});

function repository() {
  const root = mkdtempSync(join(tmpdir(), 'storage-diff-'));
  const git = (...args: string[]) =>
    execFileSync(
      'git',
      [
        '-c',
        'user.email=test@example.com',
        '-c',
        'user.name=Test',
        '-c',
        'commit.gpgSign=false',
        ...args,
      ],
      { cwd: root }
    );
  const put = (file: string) => {
    const path = join(root, probes, file);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, file);
  };
  git('init', '-q', '-b', 'main');
  const commit = () => {
    git('add', '.');
    git('commit', '-qm', 'fixture');
  };
  return { root, git, put, commit };
}

test('Git selection includes both sides of renames, deletions and local additions', () => {
  const { root, git, put, commit } = repository();
  try {
    put('s3/one.mjs');
    put('postgres/two.mjs');
    mkdirSync(join(root, probes, 'mysql'));
    commit();
    expect(select([], 'HEAD', root)).toEqual([]);
    git('mv', probes + 's3/one.mjs', probes + 'mysql/one.mjs');
    expect(select([], 'HEAD', root)).toEqual(['mysql', 's3']);
    git('rm', '-q', probes + 'postgres/two.mjs');
    expect(select([], 'HEAD', root)).toEqual(['postgres', 'mysql', 's3']);
    put('redis/new file.mjs');
    expect(select([], 'HEAD', root)).toEqual(all);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('a PR merge excludes storage changes made only on the base branch', () => {
  const { root, git, put, commit } = repository();
  try {
    put('probe.mjs');
    commit();
    git('checkout', '-qb', 'topic');
    put('s3/index.mjs');
    commit();
    git('checkout', '-q', 'main');
    put('sql.mjs');
    commit();
    git('merge', '-q', '--no-edit', 'topic');
    expect(select([], 'HEAD^1', root)).toEqual(['s3']);
    expect(select([], 'HEAD^1~1', root)).toEqual(['postgres', 'mysql', 's3']);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('CI runs the selector once with a PR or push base', () => {
  const workflow = Bun.YAML.parse(
    readFileSync(new URL('../../../.github/workflows/ci.yml', import.meta.url), 'utf8')
  ) as {
    jobs: { checks: { steps: { run?: string; if?: string; env?: Record<string, string> }[] } };
  };
  const steps = workflow.jobs.checks.steps.filter((step) => step.run?.includes(probes));
  expect(steps).toHaveLength(1);
  expect(steps[0].if).toBe("matrix.check == 'typecheck'");
  expect(steps[0].run).toContain('probe.mjs --changed "$STORAGE_BASE"');
  expect(steps[0].env?.STORAGE_BASE).toContain(
    "github.event_name == 'pull_request' && 'HEAD^1' || github.event.before"
  );
});
