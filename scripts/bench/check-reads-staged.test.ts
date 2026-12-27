// Run the real commit hook in a generated repository. A stub records each `bun` call and passes
// only the staged file check to the real runtime, so no test suite or slow gate starts here.
import { afterEach, expect, test } from 'bun:test';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, dirname, join, resolve } from 'node:path';
import { quote } from './check-reads-contract.ts';

const root = resolve(import.meta.dir, '../..');
const REACT = 'packages/react/test/pane.test.tsx';
const VUE = 'packages/vue/test/pane.test.ts';
/** The name has a space, a glob, and shell syntax. */
const ODD = 'packages/react/test/go to [1] $(touch ran);.test.tsx';
const OTHER = 'packages/react/test/other.test.tsx';
const SOURCE = 'packages/core/src/index.ts';
const READS = 'run bench:actions --consumers --base HEAD';
const GATES = 'scripts/precommit/gates.mjs';

const temporary: string[] = [];
afterEach(() => {
  for (const path of temporary.splice(0)) rmSync(path, { recursive: true, force: true });
});

const script = (files: string[]) =>
  ['bun', 'scripts/bench/check-reads.ts', ...files.map((file) => './' + file)]
    .map(quote)
    .join(' ') + " -t 'read limits'";

function repository(files = [REACT, VUE, ODD]) {
  const dir = mkdtempSync(join(tmpdir(), 'reads-staged-'));
  temporary.push(dir);
  const cwd = join(dir, 'repo');
  const log = join(dir, 'calls');
  // A hook that runs this suite exports the variables of its own repository.
  const env: Record<string, string | undefined> = Object.fromEntries(
    Object.entries(process.env).filter(([name]) => !name.startsWith('GIT_'))
  );
  Object.assign(env, { GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' });
  const write = (path: string, text: string) => {
    mkdirSync(dirname(join(cwd, path)), { recursive: true });
    writeFileSync(join(cwd, path), text);
  };
  const git = (...args: string[]) => execFileSync('git', args, { cwd, env, encoding: 'utf8' });
  const register = (check: string) =>
    write('package.json', JSON.stringify({ scripts: { 'check:reads': check } }));
  register(script(files));
  for (const path of [...files, OTHER, SOURCE, 'docs/guide.md']) write(path, 'before\n');
  git('init', '-q');
  git('add', '-A');
  const user = ['-c', 'user.name=Test', '-c', 'user.email=test@example.com'];
  git(...user, '-c', 'commit.gpgSign=false', 'commit', '-qm', 'base');

  mkdirSync(join(dir, 'bin'));
  const stub = `#!/bin/sh
printf '%s\\n' "$*" >>${quote(log)}
case "$*" in
scripts/bench/check-reads-staged.ts) exec ${quote(process.execPath)} ${quote(join(root, 'scripts/bench/check-reads-staged.ts'))} ;;
'${READS}') echo 'Missing result check: goto'; echo '[advisory] Unverified getBookmarks'; exit "$READS_STATUS" ;;
esac
`;
  writeFileSync(join(dir, 'bin/bun'), stub, { mode: 0o755 });
  /** Run the hook as its installed wrapper does, and return its calls. */
  const hook = (status = 0) => {
    rmSync(log, { force: true });
    const run = spawnSync('sh', ['-e', join(root, '.husky/pre-commit')], {
      cwd,
      env: {
        ...env,
        PATH: join(dir, 'bin') + delimiter + process.env.PATH,
        READS_STATUS: String(status),
      },
      encoding: 'utf8',
    });
    const calls = readFileSync(log, 'utf8').trim().split('\n');
    return {
      status: run.status,
      stdout: run.stdout,
      stderr: run.stderr,
      reads: calls.filter((call) => call === READS).length,
      gates: calls.includes(GATES),
    };
  };
  return { cwd, write, git, register, hook };
}

test.each([REACT, VUE, ODD])('a commit that changes only %s runs the read checks', (path) => {
  const { cwd, write, git, hook } = repository();
  write(path, 'after\n');
  expect(hook().reads, 'an unstaged change is not part of the commit').toBe(0);
  git('--literal-pathspecs', 'add', '--', path);
  expect(hook()).toMatchObject({ status: 0, reads: 1, gates: true });
  expect(git('status', '--porcelain', '--untracked-files=all').trim().split('\n')).toHaveLength(1);
  // A later edit in the working tree does not remove the staged change.
  writeFileSync(join(cwd, path), 'before\n');
  expect(hook().reads).toBe(1);
});

test('a commit without a registered test skips the read checks', () => {
  const { write, git, hook } = repository();
  expect(hook(), 'nothing is staged').toMatchObject({ status: 0, reads: 0, gates: true });
  // The glob in the registered name matches this file.
  const similar = 'packages/react/test/go to 1 $(touch ran);.test.tsx';
  for (const path of [OTHER, similar, 'docs/guide.md', 'packages/vue/test/helpers/mount.ts'])
    write(path, 'after\n');
  git('add', '-A');
  expect(hook()).toMatchObject({ status: 0, reads: 0, gates: true, stderr: '' });
});

test('source and registered tests in one commit run the read checks once', () => {
  const { write, git, hook } = repository();
  for (const path of [SOURCE, REACT, VUE, 'scripts/bench/new.ts']) write(path, 'after\n');
  git('add', '-A');
  expect(hook()).toMatchObject({ status: 0, reads: 1, gates: true });
});

test('a registered test that leaves its path runs the read checks', () => {
  const { cwd, git, register, hook } = repository();
  git('rm', '-q', REACT);
  expect(hook().reads, 'deleted').toBe(1);
  // The registration goes away in the same commit.
  register(script([VUE, ODD]));
  git('add', '-A');
  expect(hook().reads, 'deleted with its registration').toBe(1);
  git('reset', '-q', '--hard');
  renameSync(join(cwd, VUE), join(cwd, 'packages/vue/test/moved.test.ts'));
  git('add', '-A');
  expect(git('diff', '--cached', '--name-status', '-M')).toStartWith('R100');
  expect(hook().reads, 'renamed').toBe(1);
});

test('a failed read check stops the commit before the slow gates', () => {
  const { write, git, hook } = repository();
  write(VUE, 'after\n');
  git('add', '-A');
  const failed = hook(3);
  expect(failed).toMatchObject({ status: 3, reads: 1, gates: false });
  expect(failed.stderr).toContain('Missing result check: goto');
  expect(failed.stderr).toContain('Failed editor read limits');
  // A pass prints only the advisories.
  const passed = hook();
  expect(passed.stdout).toContain('[advisory] Unverified getBookmarks');
  expect(passed.stdout).not.toContain('Missing result check');
});

test('an unreadable registration runs the read checks', () => {
  const { register, hook } = repository();
  for (const text of ['true && bun scripts/bench/check-reads.ts ./a.test.ts', "bun './a.test.ts"]) {
    register(text);
    const run = hook();
    expect(run.reads).toBe(1);
    expect(run.stderr).toContain('The check:reads script uses shell syntax.');
  }
});

test('the package script registers adapter tests in both adapters', () => {
  // The stubbed repositories above cannot show that the real script still parses.
  const { register, write, git, hook } = repository();
  const { scripts } = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
  register(scripts['check:reads']);
  git('add', '-A');
  const user = ['-c', 'user.name=Test', '-c', 'user.email=test@example.com'];
  git(...user, '-c', 'commit.gpgSign=false', 'commit', '-qm', 'real script');
  for (const path of ['react/test/bookmark-dialog.test.tsx', 'vue/test/bookmark-dialog.test.ts']) {
    write('packages/' + path, 'after\n');
    git('add', '-A');
    expect(hook()).toMatchObject({ status: 0, reads: 1, stderr: '' });
    git('reset', '-q', '--hard');
  }
});
