import { afterEach, expect, test } from 'bun:test';
import {
  cpSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { ROOT, run, sha } from './common.mjs';
import { verifyCandidate } from './installation.mjs';

const directories: string[] = [];
afterEach(() => {
  for (const dir of directories.splice(0)) rmSync(dir, { recursive: true, force: true });
});
/** A fixture repository whose published release shipped `publishedDaysAgo` days ago. */
function repository({ publishedDaysAgo = 60 } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'collaboration-policy-history-'));
  directories.push(dir);
  const write = (file: string, text: string) => {
    const full = join(dir, file);
    mkdirSync(dirname(full), { recursive: true });
    writeFileSync(full, text);
  };
  const data = (file: string, value: unknown) => write(file, JSON.stringify(value, null, 2) + '\n');
  const git = (...args: string[]) =>
    execFileSync('git', args, { cwd: dir, encoding: 'utf8' }).trim();
  const commit = (daysAgo = 0) => {
    git('add', '.');
    const date = new Date(Date.now() - daysAgo * 24 * 60 * 60 * 1000).toISOString();
    execFileSync('git', ['-c', 'core.hooksPath=/dev/null', 'commit', '-qm', 'fixture'], {
      cwd: dir,
      env: { ...process.env, GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date },
    });
    return git('rev-parse', 'HEAD');
  };
  const check = (...args: string[]) =>
    spawnSync(process.execPath, [join(dir, 'scripts/collaboration/cli.mjs'), 'check', ...args], {
      cwd: dir,
      encoding: 'utf8',
    });
  cpSync(import.meta.dirname, join(dir, 'scripts/collaboration'), { recursive: true });
  git('init', '-q');
  git('config', 'user.email', 'test@example.invalid');
  git('config', 'user.name', 'Compatibility test');
  write(
    'packages/pro/src/collaboration/document-compatibility.ts',
    'const versions = {protocolVersion: 1, sharedSchemaVersion: 3, repairVersion: 1, canonicalModelVersion: 1,};\n'
  );
  write('packages/core/src/store/example.ts', 'export const value = 1;\n');
  data('packages/pro/package.json', { version: '2.18.0' });
  data('.changeset/config.json', { fixed: [['@docx-editor.dev/core', '@docx-editor.dev/pro']] });
  const published = commit(publishedDaysAgo);
  data('.collaboration/releases.json', {
    baseline: '2.18.0',
    releases: [
      {
        version: '2.18.0',
        commit: published,
        directory: '.collaboration/releases/2.18.0',
        hashes: {},
        format: 'docx-collaboration:1.3.1.1',
        versions: {
          protocolVersion: 1,
          sharedSchemaVersion: 3,
          repairVersion: 1,
          canonicalModelVersion: 1,
        },
      },
    ],
  });
  mkdirSync(join(dir, '.collaboration/changes'), { recursive: true });
  write(
    'docs/site/content/pro/collaboration-versions.mdx',
    '## Upgrade saved rooms\n\n{/* collaboration-releases:start */}\n{/* collaboration-releases:end */}\n'
  );
  execFileSync(
    process.execPath,
    [join(dir, 'scripts/collaboration/cli.mjs'), 'catalog', '--table'],
    { cwd: dir }
  );
  const base = commit();
  const addDecision = (impact = 'compatible') => {
    data('.collaboration/changes/test-change.json', {
      impact,
      fields: [],
      before: 'Old shared editing behavior.',
      after: 'New shared editing behavior.',
      reason: 'The shared format interpretation stays unchanged.',
      tests: ['scripts/collaboration/policy.test.ts'],
      changeset: 'test-change',
      migration: null,
    });
    write(
      '.changeset/test-change.md',
      "---\n'@docx-editor.dev/pro': patch\n---\n\nPreserve shared text.\n"
    );
  };
  return { dir, write, data, git, commit, check, base, addDecision };
}

test('workflow and compatibility-tooling changes need no decision in PR or release checks', () => {
  const repo = repository();
  repo.write('.github/workflows/release.yml', 'permissions:\n  contents: read\n');
  const tool = 'scripts/collaboration/cli.mjs';
  repo.write(tool, readFileSync(join(repo.dir, tool), 'utf8') + '\n// Tooling-only maintenance.\n');
  repo.commit();
  for (const args of [['--base', repo.base], ['--release']]) {
    const result = repo.check(...args);
    expect(result.status).toBe(0);
    expect(result.stdout).toContain('0 decisions, 0 format fields changed');
  }
  // Adding a runtime change to the same PR must still require a decision.
  repo.write('packages/core/src/store/example.ts', 'export const value = 2;\n');
  for (const args of [['--base', repo.base], ['--release']]) {
    const result = repo.check(...args);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('decision missing');
  }
});

test('a relevant change cannot borrow a decision from a previous PR', () => {
  const repo = repository();
  repo.addDecision();
  const previous = repo.commit();
  repo.write('packages/core/src/store/example.ts', 'export const value = 2;\n');
  const result = repo.check('--base', previous);
  expect(result.status).toBe(1);
  expect(result.stderr).toContain('decision missing');
});

test('renaming protected code outside the protected path still requires a decision', () => {
  const repo = repository();
  repo.git('mv', 'packages/core/src/store/example.ts', 'packages/core/example.ts');
  const result = repo.check('--base', repo.base);
  expect(result.status).toBe(1);
  expect(result.stderr).toContain('decision missing');
});

test('consumed Changesets are validated from the complete release range', () => {
  const repo = repository();
  repo.addDecision();
  repo.write('packages/core/src/store/example.ts', 'export const value = 2;\n');
  expect(repo.check('--base', repo.base).status).toBe(0);
  repo.commit();
  rmSync(join(repo.dir, '.changeset/test-change.md'));
  repo.data('packages/pro/package.json', { version: '2.18.1' });
  repo.write('packages/pro/CHANGELOG.md', '# Changelog\n\n## 2.18.1\n\nPreserve shared text.\n');
  repo.commit();
  const result = repo.check('--release');
  expect(result.stderr).toBe('');
  expect(result.status).toBe(0);
});

/** Add a format change with its decision, Changeset, and version increase. */
function addFormatChange(repo: ReturnType<typeof repository>, extra: object = {}) {
  repo.data('.collaboration/changes/test-change.json', {
    impact: 'migration-required',
    fields: ['repairVersion'],
    before: 'Old shared editing behavior.',
    after: 'New shared editing behavior.',
    reason: 'Participants read the same shared state differently.',
    tests: ['scripts/collaboration/policy.test.ts'],
    changeset: 'test-change',
    migration: 'upgrade-saved-rooms',
    ...extra,
  });
  repo.write(
    '.changeset/test-change.md',
    "---\n'@docx-editor.dev/pro': minor\n---\n\nBreaking collaboration upgrade. See #upgrade-saved-rooms.\n"
  );
  repo.write(
    'packages/pro/src/collaboration/document-compatibility.ts',
    'const versions = {protocolVersion: 1, sharedSchemaVersion: 3, repairVersion: 2, canonicalModelVersion: 1,};\n'
  );
}

test('a format change soon after the last one waits on the format branch', () => {
  const repo = repository({ publishedDaysAgo: 6 });
  addFormatChange(repo);
  repo.commit();
  const refused = repo.check('--base', repo.base, '--target', 'main');
  expect(refused.status).toBe(1);
  expect(refused.stderr).toContain('6 days after 2.18.0');
  expect(repo.check('--base', repo.base).stderr).toContain('collaboration-format-next');
  expect(repo.check('--base', repo.base, '--target', 'collaboration-format-next').status).toBe(0);
});

test('a rerun of a published format release does not check its spacing again', () => {
  const repo = repository({ publishedDaysAgo: 6 });
  addFormatChange(repo);
  repo.data('packages/pro/package.json', { version: '2.19.0' });
  const released = repo.commit();
  // The release check of the unpublished 2.19.0 keeps the spacing.
  expect(repo.check('--release').stderr).toContain('6 days after 2.18.0');
  const catalog = JSON.parse(readFileSync(join(repo.dir, '.collaboration/releases.json'), 'utf8'));
  catalog.releases.push({
    ...catalog.releases[0],
    version: '2.19.0',
    commit: released,
    directory: '.collaboration/releases/2.19.0',
    format: 'docx-collaboration:1.3.2.1',
    versions: { ...catalog.releases[0].versions, repairVersion: 2 },
  });
  repo.data('.collaboration/releases.json', catalog);
  execFileSync(
    process.execPath,
    [join(repo.dir, 'scripts/collaboration/cli.mjs'), 'catalog', '--table'],
    { cwd: repo.dir }
  );
  repo.commit();
  const result = repo.check('--release');
  expect(result.stderr).toBe('');
  expect(result.status).toBe(0);
});

test('a format change passes after the spacing or with a recorded reason', () => {
  const late = repository({ publishedDaysAgo: 31 });
  addFormatChange(late);
  late.commit();
  expect(late.check('--base', late.base, '--target', 'main').status).toBe(0);
  const early = repository({ publishedDaysAgo: 6 });
  addFormatChange(early, { earlyRelease: 'A reconnect removes text without this rule.' });
  early.commit();
  expect(early.check('--base', early.base, '--target', 'main').status).toBe(0);
});

const LOWER_FORMAT =
  'const versions = {protocolVersion: 1, sharedSchemaVersion: 3, repairVersion: 1, canonicalModelVersion: 1,};\n';
const withdrawal = (reverts: string, id = 'test-change') => ({
  impact: 'compatible',
  fields: [],
  before: 'The unreleased format change is on the main branch.',
  after: 'The format change waits for a combined release.',
  reason: 'No release holds the change, so the published format returns.',
  tests: ['scripts/collaboration/policy.test.ts'],
  changeset: null,
  migration: null,
  withdraws: [id],
  reverts,
});
/** A repository with a merged format change, then reverted without a withdrawal record. */
function revertedFormatChange() {
  const repo = repository({ publishedDaysAgo: 6 });
  addFormatChange(repo);
  repo.write('packages/pro/src/collaboration/rule.ts', 'export const rule = 2;\n');
  const merged = repo.commit();
  rmSync(join(repo.dir, '.collaboration/changes/test-change.json'));
  rmSync(join(repo.dir, 'packages/pro/src/collaboration/rule.ts'));
  repo.write('packages/pro/src/collaboration/document-compatibility.ts', LOWER_FORMAT);
  return { repo, merged };
}
const HOLD = '.collaboration/changes/hold-test-change.json';

test('a new record withdraws an unreleased format change with its Changeset', () => {
  const { repo, merged } = revertedFormatChange();
  // Without a withdrawal, the removed record and the lower version are refused.
  expect(repo.check('--base', merged).stderr).toContain('Historical decision deleted');
  repo.data(HOLD, withdrawal(merged));
  expect(repo.check('--base', merged).stderr).toContain('remove .changeset/test-change.md');
  rmSync(join(repo.dir, '.changeset/test-change.md'));
  const result = repo.check('--base', merged, '--target', 'main');
  expect(result.stderr).toBe('');
  expect(result.status).toBe(0);
  repo.commit();
  expect(repo.check('--release').status).toBe(0);
});

test('a withdrawal covers only the files of the commit it reverts', () => {
  const { repo, merged } = revertedFormatChange();
  rmSync(join(repo.dir, '.changeset/test-change.md'));
  repo.data(HOLD, withdrawal(merged));
  repo.write('packages/core/src/store/example.ts', 'export const value = 2;\n');
  expect(repo.check('--base', merged).stderr).toContain('Production changes need a Changeset');
});

test('a withdrawal names the commit that added the decision, in no release', () => {
  const { repo, merged } = revertedFormatChange();
  rmSync(join(repo.dir, '.changeset/test-change.md'));
  repo.data(HOLD, withdrawal(repo.base));
  expect(repo.check('--base', merged).stderr).toContain('did not add test-change');
  repo.data(HOLD, withdrawal('0'.repeat(40)));
  expect(repo.check('--base', merged).stderr).toContain('a commit that the base branch contains');
  repo.data(HOLD, withdrawal(merged, 'other-change'));
  expect(repo.check('--base', merged).stderr).toContain('other-change is not a merged decision');
  repo.data(HOLD, withdrawal(merged));
  repo.git('tag', 'v2.19.0', merged);
  expect(repo.check('--base', merged).stderr).toContain('release v2.19.0 contains');
});

test('a decision that keeps the format cannot be withdrawn', () => {
  const repo = repository();
  repo.addDecision();
  const merged = repo.commit();
  rmSync(join(repo.dir, '.collaboration/changes/test-change.json'));
  rmSync(join(repo.dir, '.changeset/test-change.md'));
  repo.data(HOLD, withdrawal(merged));
  expect(repo.check('--base', merged).stderr).toContain(
    'only a migration-required decision can be withdrawn'
  );
});

test('a withdrawn format change returns for a later release', () => {
  const { repo, merged } = revertedFormatChange();
  rmSync(join(repo.dir, '.changeset/test-change.md'));
  repo.data(HOLD, withdrawal(merged));
  const held = repo.commit();
  addFormatChange(repo);
  expect(repo.check('--base', held, '--target', 'collaboration-format-next').status).toBe(0);
  expect(repo.check('--base', held, '--target', 'main').stderr).toContain('6 days after');
  repo.data('packages/pro/package.json', { version: '2.19.0' });
  repo.commit();
  // The release check reads the change as one new decision, held record or not.
  expect(repo.check('--release').stderr).toContain('6 days after 2.18.0');
});

test('a released decision cannot be withdrawn', () => {
  const repo = repository();
  repo.addDecision('migration-required');
  const released = repo.commit();
  const catalog = JSON.parse(readFileSync(join(repo.dir, '.collaboration/releases.json'), 'utf8'));
  catalog.releases[0].commit = released;
  repo.data('.collaboration/releases.json', catalog);
  const base = repo.commit();
  rmSync(join(repo.dir, '.collaboration/changes/test-change.json'));
  repo.data(HOLD, withdrawal(released));
  expect(repo.check('--base', base).stderr).toContain('is released and cannot be withdrawn');
});

test('historical decisions cannot be removed or rewritten', () => {
  const repo = repository();
  repo.addDecision();
  const base = repo.commit();
  repo.write('.collaboration/changes/test-change.json', '{}\n');
  expect(repo.check('--base', base).stderr).toContain('Historical decision changed');
  rmSync(join(repo.dir, '.collaboration/changes/test-change.json'));
  expect(repo.check('--base', base).stderr).toContain('Historical decision deleted');
});

test('a consumed migration Changeset must retain its warning in this release', () => {
  const repo = repository();
  repo.addDecision('migration-required');
  const decision = JSON.parse(
    readFileSync(join(repo.dir, '.collaboration/changes/test-change.json'), 'utf8')
  );
  repo.data('.collaboration/changes/test-change.json', {
    ...decision,
    fields: ['repairVersion'],
    migration: 'upgrade-saved-rooms',
  });
  repo.write(
    'packages/pro/src/collaboration/document-compatibility.ts',
    'const versions = {protocolVersion: 1, sharedSchemaVersion: 3, repairVersion: 2, canonicalModelVersion: 1,};\n'
  );
  rmSync(join(repo.dir, '.changeset/test-change.md'));
  repo.data('packages/pro/package.json', { version: '2.19.0' });
  repo.write('packages/pro/CHANGELOG.md', '# Changelog\n\n## 2.19.0\n\nFix shared repair.\n');
  repo.commit();
  expect(repo.check('--release').stderr).toContain('lost migration instructions');
  repo.write(
    'packages/pro/CHANGELOG.md',
    '# Changelog\n\n## 2.19.0\n\nBreaking collaboration upgrade. See #upgrade-saved-rooms.\n'
  );
  expect(repo.check('--release').status).toBe(0);
  repo.data('packages/pro/package.json', { version: '2.18.1' });
  repo.write(
    'packages/pro/CHANGELOG.md',
    '# Changelog\n\n## 2.18.1\n\nBreaking collaboration upgrade. See #upgrade-saved-rooms.\n'
  );
  expect(repo.check('--release').stderr).toContain('cannot ship in a patch');
});

test('publication refuses modified tarballs before invoking npm', () => {
  const dir = mkdtempSync(join(tmpdir(), 'collaboration-tamper-'));
  directories.push(dir);
  writeFileSync(join(dir, 'package-lock.json'), '{}');
  writeFileSync(join(dir, 'pro.tgz'), 'tampered');
  writeFileSync(
    join(dir, 'candidate.json'),
    JSON.stringify({
      lockHash: sha('{}'),
      packages: {
        '@docx-editor.dev/pro': { filename: 'pro.tgz', hash: sha('original') },
      },
    })
  );
  expect(() => verifyCandidate(resolve(dir))).toThrow('Candidate tarball changed');
});

test('the first baseline cannot hide a format change without a package release', () => {
  const repo = repository();
  repo.addDecision('migration-required');
  const decision = JSON.parse(
    readFileSync(join(repo.dir, '.collaboration/changes/test-change.json'), 'utf8')
  );
  repo.data('.collaboration/changes/test-change.json', {
    ...decision,
    fields: ['repairVersion'],
    migration: 'upgrade-saved-rooms',
  });
  repo.write(
    'packages/pro/src/collaboration/document-compatibility.ts',
    'const versions = {protocolVersion: 1, sharedSchemaVersion: 3, repairVersion: 2, canonicalModelVersion: 1,};\n'
  );
  repo.write(
    '.changeset/test-change.md',
    "---\n'@docx-editor.dev/pro': minor\n---\n\nBreaking collaboration upgrade. See #upgrade-saved-rooms.\n"
  );
  repo.commit();
  expect(repo.check('--release').stderr).toContain('without a new package release');
});

test('a staged PR preview cannot pass the final publication check', () => {
  const dir = mkdtempSync(join(tmpdir(), 'collaboration-preview-'));
  directories.push(dir);
  writeFileSync(join(dir, 'candidate.json'), JSON.stringify({ preview: true }));
  expect(() => verifyCandidate(dir, { publication: true })).toThrow('PR preview');
});

test('an existing core Changeset covers the fixed Pro release group', () => {
  const repo = repository();
  repo.addDecision();
  repo.write('packages/core/src/store/example.ts', 'export const value = 2;\n');
  repo.write(
    '.changeset/test-change.md',
    "---\n'@docx-editor.dev/core': patch\n---\n\nPreserve shared text.\n"
  );
  expect(repo.check('--base', repo.base).status).toBe(0);
});

test('a final release with consumed Changesets needs no preview release plan', () => {
  const repo = repository();
  const result = execFileSync(
    process.execPath,
    [
      '--input-type=module',
      '-e',
      "import { pendingVersions } from './scripts/collaboration/staging.mjs'; console.log(JSON.stringify(await pendingVersions()));",
    ],
    { cwd: repo.dir, encoding: 'utf8' }
  );
  expect(JSON.parse(result)).toEqual({});
});

test('preview planning reads all pending notes without a local main branch', () => {
  const repo = repository();
  repo.write('bun.lock', '{}\n');
  repo.data('package.json', { name: 'preview-test', private: true, workspaces: ['packages/*'] });
  repo.data('packages/core/package.json', { name: '@docx-editor.dev/core', version: '2.18.0' });
  repo.data('packages/pro/package.json', { name: '@docx-editor.dev/pro', version: '2.18.0' });
  repo.data('.changeset/config.json', {
    baseBranch: 'main',
    fixed: [['@docx-editor.dev/core', '@docx-editor.dev/pro']],
  });
  repo.write(
    '.changeset/already-on-main.md',
    '---\n"@docx-editor.dev/core": minor\n---\n\nExisting release note.\n'
  );
  const base = repo.commit();
  repo.git('update-ref', 'refs/remotes/origin/main', base);
  repo.git('checkout', '--detach', '-q');
  for (const branch of repo.git('for-each-ref', '--format=%(refname)', 'refs/heads').split('\n')) {
    if (branch) repo.git('update-ref', '-d', branch);
  }
  repo.write('.changeset/new-pr.md', '---\n"@docx-editor.dev/pro": patch\n---\n\nNew fix.\n');
  repo.commit();
  symlinkSync(join(ROOT, 'node_modules'), join(repo.dir, 'node_modules'), 'dir');
  const result = execFileSync(
    process.execPath,
    [
      '--input-type=module',
      '-e',
      "import { pendingVersions } from './scripts/collaboration/staging.mjs'; console.log(JSON.stringify(await pendingVersions()));",
    ],
    { cwd: repo.dir, encoding: 'utf8' }
  );
  expect(JSON.parse(result)).toEqual({
    '@docx-editor.dev/core': '2.19.0',
    '@docx-editor.dev/pro': '2.19.0',
  });
  expect(repo.git('for-each-ref', '--format=%(refname)', 'refs/heads')).toBe('');
});

test('failed tooling commands retain stdout and stderr diagnostics', () => {
  expect(() =>
    run(process.execPath, [
      '-e',
      'console.log("plan failed"); console.error("details"); process.exit(1)',
    ])
  ).toThrow(/plan failed[\s\S]*details/);
});

test('a format batch carries a retired test only from verified integration history', () => {
  const repo = repository();
  repo.addDecision();
  const original = '.collaboration/changes/test-change.json';
  const decision = JSON.parse(readFileSync(join(repo.dir, original), 'utf8'));
  const retired = 'scripts/collaboration/retired.test.ts';
  repo.data(original, { ...decision, tests: [retired] });
  repo.write(retired, '// regression');
  repo.commit();
  rmSync(join(repo.dir, retired));
  repo.data('.collaboration/changes/combined.json', {
    ...decision,
    supersedesTests: [
      {
        path: retired,
        by: decision.tests[0],
        reason: 'The combined format replaces the intermediate test.',
      },
    ],
  });
  const integrated = repo.commit();
  expect(repo.check('--base', repo.base).stderr).toMatch(/missing test|no merged record lists/);
  repo.git('update-ref', 'refs/remotes/origin/collaboration-format-next', integrated);
  const batch = repo.check('--base', repo.base);
  expect(batch.stderr).toBe('');
  expect(batch.status).toBe(0);
  repo.data(original, {
    ...decision,
    tests: [retired],
    reason: 'An unreviewed change to the original decision.',
  });
  expect(repo.check('--base', repo.base).stderr).toMatch(/missing test|no merged record lists/);
});

test('the format branch accepts only unchanged decisions with a published, consumed Changeset', () => {
  const repo = repository();
  repo.addDecision();
  rmSync(join(repo.dir, '.changeset/test-change.md'));
  const published = repo.commit();
  const catalog = JSON.parse(readFileSync(join(repo.dir, '.collaboration/releases.json'), 'utf8'));
  catalog.releases.push({
    ...catalog.releases[0],
    version: '2.18.1',
    commit: published,
    directory: '.collaboration/releases/2.18.1',
  });
  repo.data('.collaboration/releases.json', catalog);
  execFileSync(
    process.execPath,
    [join(repo.dir, 'scripts/collaboration/cli.mjs'), 'catalog', '--table'],
    { cwd: repo.dir }
  );
  const catalogCommit = repo.commit();
  const check = () => repo.check('--base', repo.base, '--target', 'collaboration-format-next');
  expect(check().stderr).toContain('Missing Changeset');
  repo.git('update-ref', 'refs/remotes/origin/main', published);
  expect(check().status).toBe(0);
  // A pending merge must prove the same release ancestry as the resulting commit.
  repo.git('checkout', '-q', '--detach', repo.base);
  repo.git('merge', '--no-ff', '--no-commit', catalogCommit);
  expect(check().status).toBe(0);
  expect(repo.check('--base', repo.base).stderr).toContain('Missing Changeset');
  const file = '.collaboration/changes/test-change.json';
  repo.data(file, {
    ...JSON.parse(readFileSync(join(repo.dir, file), 'utf8')),
    reason: 'The decision was altered after publication.',
  });
  expect(check().stderr).toContain('Missing Changeset');
});
