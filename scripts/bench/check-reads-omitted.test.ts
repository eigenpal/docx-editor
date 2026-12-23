// Checks that `check:reads` leaves out. The process tests start the real runner through a
// package script in a generated project. A lost check always sits next to one that passes.
import { afterEach, expect, test } from 'bun:test';
import { spawn, spawnSync } from 'node:child_process';
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { quote, splitWords } from './check-reads-contract.ts';
import { CHECK_FILTER, LEFT_OUT, omittedChecks } from './check-reads-omitted.ts';
import { failedBatch } from './check-reads-run.ts';
import { parseArguments } from './check-reads.ts';

const root = resolve(import.meta.dir, '../..');
const temporary: string[] = [];
afterEach(() => {
  for (const path of temporary.splice(0)) rmSync(path, { recursive: true, force: true });
});

const READS = 'scripts/bench/reads.test.ts';
const OTHER = 'scripts/bench/other.test.ts';
const ADAPTER = 'packages/react/test/pane.test.ts';
const RUNNER = 'scripts/bench/check-reads.ts';
const FILTER = ['-t', CHECK_FILTER];
const MODES = [[], ['--jobs', '1']];
const IMPORT = "import { describe, expect, test } from 'bun:test';\n";
const KEPT = "test('kept read limits', () => expect(1).toBe(1));\n";
/** A check that fails when it runs, so a pass proves that it did not run. */
const lost = (name: string, call = 'test') => `${call}('${name}', () => expect(1).toBe(2));\n`;

/** `words` are the arguments in the package script. By default they name every file. */
function project(
  files: Record<string, string>,
  words = [...Object.keys(files).map((file) => './' + file), ...FILTER]
) {
  const dir = mkdtempSync(join(tmpdir(), 'check-reads-omitted-'));
  temporary.push(dir);
  const write = (name: string, text: string) => {
    mkdirSync(dirname(join(dir, name)), { recursive: true });
    // Replace the file in one step, so a watcher never runs an empty file.
    mkdirSync(join(dir, 'local'), { recursive: true });
    writeFileSync(join(dir, 'local/next'), text);
    renameSync(join(dir, 'local/next'), join(dir, name));
  };
  const save = (name: string, text: string) => write(name, IMPORT + text);
  for (const [name, text] of Object.entries(files)) save(name, text);
  const script = ['bun', RUNNER, ...words].map(quote).join(' ');
  write('package.json', JSON.stringify({ name: 'scratch', scripts: { 'check:reads': script } }));
  for (const path of ['packages', 'scripts/bench', 'local/tmp'])
    mkdirSync(join(dir, path), { recursive: true });
  for (const name of readdirSync(import.meta.dir)) {
    if (/^check-reads.*\.ts$/.test(name) && !name.includes('.test.'))
      copyFileSync(join(import.meta.dir, name), join(dir, 'scripts/bench', name));
  }
  // Drop the package script variables of an outer `bun run` and the repository variables of a
  // commit hook. Give each project its own directory for temporary files.
  const env: Record<string, string | undefined> = { ...process.env, NO_COLOR: '1' };
  for (const key of Object.keys(env)) if (/^(npm|GIT)_/.test(key)) delete env[key];
  env.TMPDIR = join(dir, 'local/tmp');
  const options = { cwd: dir, encoding: 'utf8', env } as const;
  const start = (...args: string[]) => spawnSync(process.execPath, args, options);
  return {
    dir,
    env,
    write,
    save,
    run: (...args: string[]) => start('run', 'check:reads', ...args),
    direct: (...args: string[]) => start(RUNNER, ...args),
    read: (name: string) => readFileSync(join(dir, name), 'utf8'),
    leftovers: () => readdirSync(env.TMPDIR!).filter((name) => name.startsWith('check-reads-')),
  };
}

const passes = (output: string) => [...output.matchAll(/^ (\d+) pass$/gm)].map((m) => Number(m[1]));

for (const mode of MODES) {
  test(`a passing run names each check that it left out ${mode.join(' ')}`, () => {
    const { save, write, run, leftovers } = project({
      [READS]:
        "import './helper.ts';\n" +
        KEPT +
        lost('renamed formatting limits') +
        lost('skipped read limits', 'test.skip') +
        lost('later read limits', 'test.todo') +
        `describe.skip('group', () => { ${lost('nested read limits')} });\n`,
      [OTHER]: KEPT,
      [ADAPTER]:
        KEPT +
        lost('opens the pane') +
        // The filter joins the block name and the test name with a space.
        `describe('pane read', () => { ${lost('limits split', 'test.skip')} });\n`,
    });
    write('scripts/bench/helper.ts', IMPORT + lost('shared formatting limits'));
    const { status, stderr } = run(...mode);
    expect(status).toBe(1);
    const rename = `Its name does not match the filter. Add "${CHECK_FILTER}" to the name.`;
    const skip = 'It is skipped. Remove the skip or its condition.';
    for (const line of [
      // The report gives a line in the helper, so the message has no line.
      `${READS} did not run "shared formatting limits". ${rename}`,
      `${READS}:4 did not run "renamed formatting limits". ${rename}`,
      `${READS}:5 did not run "skipped read limits". ${skip}`,
      `${READS}:6 did not run "later read limits". ${skip}`,
      `${READS}:7 did not run "group > nested read limits". ${skip}`,
      `${ADAPTER}:4 did not run "pane read > limits split". ${skip}`,
    ])
      expect(stderr).toContain(`[check:reads] ${line}\n`);
    expect(stderr.match(/did not run/g)).toHaveLength(6);
    expect(stderr).toContain('add a reason to scripts/bench/check-reads-omitted.ts');
    save(READS, KEPT);
    save(ADAPTER, KEPT + lost('opens the pane'));
    const repaired = run(...mode);
    expect(repaired.stderr).not.toContain('did not run');
    expect(repaired.status).toBe(0);
    expect(leftovers()).toEqual([]);
  }, 30_000);

  test(`a user selects tests without a reason ${mode.join(' ')}`, () => {
    const [slow, names] = Object.entries(LEFT_OUT)[0]!;
    const { run, direct } = project(
      {
        [slow]: KEPT + lost(Object.keys(names)[0]!),
        [READS]: KEPT + lost('renamed formatting limits'),
        [ADAPTER]: KEPT,
      },
      ['./' + slow, ...FILTER]
    );
    expect(run(...mode).status).toBe(0);
    // An added file or directory runs its matching tests. Its other tests are not registered.
    for (const added of ['./' + READS, './packages/react']) {
      const { status, stderr, stdout } = run(added, ...mode);
      expect([added, status]).toEqual([added, 0]);
      expect(Math.max(...passes(stdout + stderr))).toBe(
        mode.length && added.includes(READS) ? 1 : 2
      );
    }
    // In a direct call, the first words are the registered files.
    expect(direct('./' + READS, ...FILTER, ...mode).status).toBe(1);
    expect(direct('./' + READS, './packages/react', '-t', 'kept', ...mode).status).toBe(0);
    for (const filter of [['-t', 'kept'], ['-tkept'], ['--test-name-pattern=kept']])
      expect(direct('./' + READS, ...FILTER, ...filter, ...mode).status).toBe(0);
    // Without a filter, every test runs.
    expect(direct('./' + READS, ...mode).stderr).toContain('(fail) renamed formatting limits');
  }, 60_000);

  test(`the private report changes no file that the caller names ${mode.join(' ')}`, () => {
    const { dir, write, run, read, leftovers } = project({ [READS]: KEPT });
    const bytes = 'sentinel \u0000 é\n';
    write('keep.txt', bytes);
    mkdirSync(join(dir, 'folder'));
    const status = (...args: string[]) => run(...args, ...mode).status;
    for (const reporter of [[], ['--reporter=dots'], ['--reporter', 'dots']]) {
      for (const path of ['keep.txt', 'folder', 'new.xml', 'new/report.xml'])
        expect([path, status(...reporter, '--reporter-outfile=' + path)]).toEqual([path, 0]);
      expect(status(...reporter, '--reporter-outfile', 'keep.txt')).toBe(0);
    }
    expect(read('keep.txt')).toBe(bytes);
    expect(readdirSync(join(dir, 'folder'))).toEqual([]);
    expect([existsSync(join(dir, 'new.xml')), existsSync(join(dir, 'new'))]).toEqual([
      false,
      false,
    ]);
    expect(run('--reporter=dots', ...mode).stderr).toMatch(/^\.$/m);
    // The test runner rejects this request before it runs a test.
    expect(status('--reporter=junit')).toBe(1);
    // A caller that asks for the report gets it.
    for (const args of [['--reporter-outfile=out/a.xml'], ['--reporter-outfile', 'out/b.xml']])
      expect(status('--reporter=junit', ...args)).toBe(0);
    for (const path of ['out/a.xml', 'out/b.xml']) expect(read(path)).toContain('kept read limits');
    // A report that cannot be written does not hide the results, as in the test runner.
    for (const path of ['folder', 'keep.txt/report.xml']) {
      const failed = run('--reporter=junit', '--reporter-outfile=' + path, ...mode);
      expect(failed.stderr).toContain(`Cannot write the test report to "${path}".`);
      expect(failed.status).toBe(0);
    }
    expect(read('keep.txt')).toBe(bytes);
    expect(leftovers()).toEqual([]);
  }, 60_000);

  test(`every other argument reaches the test runner unchanged ${mode.join(' ')}`, () => {
    const { write, save, run, direct } = project({ [READS]: KEPT });
    write('files.txt', './' + READS + '\n');
    write('values.env', 'A=1\n');
    for (const args of [
      ['--bail'],
      ['--bail', '2'],
      ['--seed', '5'],
      ['--files-from', 'files.txt'],
      ['--env-file', 'values.env'],
      ['--define', 'A:1'],
      ['./' + READS + ':2'],
    ])
      expect([args, run(...args, ...mode).status]).toEqual([args, 0]);
    // `bun run` removes the first `--`, so only a direct call passes it to the runner.
    const separated = (...args: string[]) =>
      direct('./' + READS, ...FILTER, ...mode, '--', ...args);
    for (const args of [
      ['--reporter=dots'],
      ['word'],
      ['--reporter=', '--reporter-junit-suites=weird'],
    ])
      expect([args, separated(...args).status]).toEqual([args, 0]);
    // The test runner still rejects a wrong value. Its last value wins, and it reads none after `--`.
    const [reporter, suites] = ['--reporter', '--reporter-junit-suites'];
    const report = ['--reporter=junit', '--reporter-outfile=out.xml'];
    for (const [args, message] of [
      [[reporter + '='], 'unsupported reporter format'],
      [[reporter, ''], 'unsupported reporter format'],
      [[reporter + '=dots', reporter + '='], 'unsupported reporter format'],
      [[suites + '=weird'], "expects 'nested' or 'flat'"],
      [[suites, 'weird'], "expects 'nested' or 'flat'"],
      [[suites + '='], "expects 'nested' or 'flat'"],
      [[suites + '=flat', suites + '=weird'], "expects 'nested' or 'flat'"],
      [[...report, suites + '=weird'], "expects 'nested' or 'flat'"],
    ] as const) {
      const { status, stderr } = run(...args, ...mode);
      expect([args, status, stderr.includes(message)]).toEqual([args, 1, true]);
    }
    // Valid values keep the check for skipped tests.
    save(READS, KEPT + lost('renamed formatting limits'));
    for (const args of [
      [reporter + '=', reporter + '=dots'],
      [suites + '=nested'],
      [suites, 'flat'],
      [suites + '=weird', suites + '=flat'],
      [...report, suites, 'nested'],
    ]) {
      const { status, stderr } = run(...args, ...mode);
      expect([args, status, stderr.includes('did not run')]).toEqual([args, 1, true]);
    }
    expect(separated(reporter + '=', suites + '=weird').stderr).toContain('did not run');
    save(READS, KEPT);
    // An option without its value cannot take a private argument as the value.
    const incomplete = run('--reporter-outfile', ...mode);
    expect(incomplete.stderr).toContain("'--reporter-outfile' requires a value");
    expect(incomplete.status).toBe(1);
  }, 60_000);

  test(`a wrong path in the package script fails next to a valid file ${mode.join(' ')}`, () => {
    for (const path of ['./scripts/bench/reads.tst.ts', './scripts/bench', 'reads', './packages']) {
      for (const words of [
        [path, './' + READS, ...FILTER],
        ['./' + READS, ...FILTER, path],
      ]) {
        const { run, leftovers } = project({ [READS]: KEPT }, words);
        for (const watching of [[], ['--watch']]) {
          const { status, stderr } = run(...mode, ...watching);
          expect(status).toBe(1);
          expect(stderr).toContain(`needs a .test or .spec file, not "${path}". Correct the path.`);
        }
        expect(leftovers()).toEqual([]);
      }
    }
    const missing = './scripts/bench/missing.test.ts';
    const { run, direct } = project({ [READS]: KEPT }, [missing, './' + READS, ...FILTER]);
    const gone = run(...mode);
    expect(gone.stderr).toContain('missing.test.ts');
    expect(gone.status).toBe(1);
    const wrong = direct('./scripts/bench/reads.tst.ts', './' + READS, ...FILTER, ...mode);
    expect(wrong.stderr).toContain('Correct the path.');
    expect(wrong.status).toBe(1);
  }, 60_000);
}

test('an option without its value fails before the runner makes temporary files', () => {
  const { run, leftovers } = project({ [READS]: KEPT });
  for (const option of ['-t', '--test-name-pattern', '--timeout']) {
    const { status, stderr } = run(option);
    expect(stderr).toContain(option + ' needs a value');
    expect(status).toBe(1);
  }
  expect(leftovers()).toEqual([]);
}, 30_000);

/**
 * Start the watcher. The two streams arrive in any order, so each wait names its stream. `next`
 * returns the output of that stream up to `text`, after the earlier calls.
 */
function watcher({ dir, env }: ReturnType<typeof project>, ...args: string[]) {
  const child = spawn(process.execPath, ['run', 'check:reads', '--watch', ...args], {
    cwd: dir,
    env,
    stdio: ['ignore', 'pipe', 'pipe'],
    detached: true,
  });
  const output = { stdout: '', stderr: '' };
  for (const stream of ['stdout', 'stderr'] as const)
    child[stream].setEncoding('utf8').on('data', (chunk: string) => (output[stream] += chunk));
  const closed = new Promise<void>((done) => child.once('close', () => done()));
  const next = async (stream: 'stdout' | 'stderr', text: string) => {
    for (let tries = 0; tries < 400; tries++) {
      const end = output[stream].indexOf(text) + text.length;
      if (end >= text.length) {
        const part = output[stream].slice(0, end);
        output[stream] = output[stream].slice(end);
        return part;
      }
      await Bun.sleep(25);
    }
    throw new Error(`Timed out waiting for ${text} on ${stream} in:\n${JSON.stringify(output)}`);
  };
  /** Stop the watcher, and return the rest of stderr after both streams close. */
  const stop = async () => {
    // The package script passes the signal to the runner. A signal to the whole group would
    // reach the runner twice, and the second one ends it before it deletes its files.
    child.kill('SIGINT');
    const timer = setTimeout(() => process.kill(-child.pid!, 'SIGKILL'), 10_000);
    await closed;
    clearTimeout(timer);
    return output.stderr;
  };
  return { next, stop };
}

test('watch mode fails after a rename hides a check, and recovers after the repair', async () => {
  const files = { [READS]: KEPT + KEPT, [OTHER]: KEPT };
  const generated = project(files);
  const { next, stop } = watcher(generated);
  let rest = '';
  try {
    expect(await next('stdout', 'Watching.')).toContain(
      'PASS: 2 of 2 files current. 3 pass, 0 fail'
    );
    generated.save(READS, KEPT + lost('renamed formatting limits'));
    expect(await next('stderr', '[check:reads] FAIL: 2 of 2 files current.')).toContain(
      `[check:reads] ${READS}:3 did not run "renamed formatting limits".`
    );
    // A machine with few CPUs runs both files in one batch. The summary still names one file.
    await next('stderr', `failed: ${READS}\n`);
    generated.save(READS, KEPT + KEPT);
    await next('stdout', 'PASS: 2 of 2 files current. 3 pass, 0 fail');
  } finally {
    rest = await stop();
  }
  expect(rest).toMatch(/^ \d+ pass$/m);
  expect(rest).not.toContain('did not run');
  expect(generated.leftovers()).toEqual([]);
}, 30_000);

for (const [reason, blocked] of [
  ['a directory', 'report'],
  ['below a file', 'report/file.xml'],
] as const) {
  test(`watch mode settles when the requested report is ${reason}`, async () => {
    const generated = project({ [READS]: KEPT, [OTHER]: KEPT });
    const { dir, save, write, read, leftovers } = generated;
    if (blocked === 'report') mkdirSync(join(dir, 'report'));
    else write('report', 'sentinel');
    const args = ['--jobs', '2', '--reporter=junit', '--reporter-outfile=' + blocked];
    const { next, stop } = watcher(generated, ...args);
    const note = `Cannot write the test report to "${blocked}".`;
    let rest = '';
    try {
      expect(await next('stdout', 'Watching.')).toContain('PASS: 2 of 2 files current.');
      // One message for each of the two processes.
      await next('stderr', note);
      await next('stderr', note);
      save(READS, KEPT + lost('renamed formatting limits'));
      const failed = await next('stderr', 'FAIL: 2 of 2 files current.');
      // One process ran again. A third message from the first run would also be here.
      expect(failed.split(note)).toHaveLength(2);
      expect(failed).toContain(`${READS}:3 did not run "renamed formatting limits".`);
      if (blocked !== 'report') expect(read('report')).toBe('sentinel');
      rmSync(join(dir, 'report'), { recursive: true });
      save(READS, KEPT);
      await next('stdout', 'PASS: 2 of 2 files current.');
      expect(read(blocked)).toContain('kept read limits');
    } finally {
      rest = await stop();
    }
    expect(rest).toMatch(/^ \d+ pass$/m);
    expect(rest).not.toContain(note);
    expect(leftovers()).toEqual([]);
  }, 30_000);
}

test('each reason belongs to a test in a file that the package script runs', () => {
  const { scripts } = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
  const { files, passthrough } = parseArguments(splitWords(scripts['check:reads'])!.slice(2));
  expect(passthrough).toEqual(FILTER);
  for (const [file, names] of Object.entries(LEFT_OUT)) {
    expect(files).toContain(file);
    const source = readFileSync(join(root, file), 'utf8');
    for (const [name, reason] of Object.entries(names)) {
      expect(source).toContain(`test('${name}'`);
      expect(reason).toEndWith('.');
    }
  }
});

test('a reason covers one test by its exact name', () => {
  const [slow, names] = Object.entries(LEFT_OUT)[0]!;
  const name = Object.keys(names)[0]!;
  const twice = project({ [slow]: KEPT + lost(name) + lost(name) });
  const { status, stderr } = twice.run();
  expect(stderr).toContain(`${slow}:4 did not run "${name}". Another test with this name has the`);
  expect(stderr.match(/did not run/g)).toHaveLength(1);
  expect(status).toBe(1);
  // Each run of the file lists the test again.
  twice.save(slow, KEPT + lost(name));
  for (const args of [['--rerun-each', '3'], ['--rerun-each=3']])
    expect(twice.run(...args).status).toBe(0);
  twice.save(slow, KEPT + lost(name) + lost(name));
  expect(twice.run('--rerun-each=3').status).toBe(1);
  // These names exist on every object.
  const inherited = ['constructor', 'toString', '__proto__'];
  const { run } = project({
    [slow]: KEPT + inherited.map((key) => lost(key)).join(''),
    [READS]: KEPT + lost('constructor'),
  });
  const failed = run();
  for (const key of inherited) expect(failed.stderr).toContain(`did not run "${key}".`);
  expect(failed.stderr).toContain(`${READS}:3 did not run "constructor".`);
  expect(failed.status).toBe(1);
}, 30_000);

test('the filter sees block names and test names, not the separator in a message', () => {
  const literal = lost('pane read > limits', 'test.skip');
  const nested = `describe('pane read', () => { ${lost('limits', 'test.skip')} });\n`;
  const { save, run } = project({ [ADAPTER]: KEPT + literal });
  expect(run().status).toBe(0);
  expect(run('--reporter-junit-suites=flat').status).toBe(0);
  save(ADAPTER, KEPT + nested);
  const flat = ['--reporter=junit', '--reporter-junit-suites=flat', '--reporter-outfile=out.xml'];
  for (const args of [[], ['--reporter-junit-suites=flat'], flat]) {
    const { status, stderr } = run(...args);
    expect(stderr).toContain(`${ADAPTER}:3 did not run "pane read > limits". It is skipped.`);
    expect(status).toBe(1);
  }
}, 30_000);

test('a run that selects no registered file reports only that', () => {
  const { dir, env, run } = project({ [READS]: KEPT });
  const git = (...args: string[]) => {
    const identity = ['-c', 'user.name=test', '-c', 'user.email=test@example.com'];
    const result = spawnSync('git', [...identity, ...args], { cwd: dir, env, encoding: 'utf8' });
    expect([args[0], result.status]).toEqual([args[0], 0]);
  };
  git('init', '-q');
  git('add', '-A');
  git('commit', '-q', '--no-verify', '--no-gpg-sign', '-m', 'scratch');
  const { status, stderr } = run('--changed');
  expect(stderr).toContain(`${READS} matched 0 tests.`);
  expect(stderr).not.toContain('report');
  expect(stderr).not.toContain('ENOENT');
  expect(status).toBe(1);
}, 30_000);

test('an unreadable report cannot pass, and a batch names the file that lost a check', () => {
  expect(() => omittedChecks('<testsuites>', [READS])).toThrow();
  expect(() => omittedChecks('<testsuites />', [READS])).toThrow('no results for ' + READS);
  for (const at of ['', ':3'])
    expect(
      failedBatch([READS, OTHER], `[check:reads] ${OTHER}${at} did not run "a". It is skipped.`)
    ).toBe(OTHER);
});
