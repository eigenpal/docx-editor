// The launch contract of `check:reads`. The process tests start the real runner in a new
// generated project, through `bun run` as a user does, and edit files while it watches.
import { afterEach, expect, test } from 'bun:test';
import { spawn } from 'node:child_process';
import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { addedArguments, launchContract, quote, splitWords } from './check-reads-contract.ts';

const root = resolve(import.meta.dir, '../..');
const temporary: string[] = [];
afterEach(() => {
  for (const path of temporary.splice(0)) rmSync(path, { recursive: true, force: true });
});

test('split the package script into the words that the runner receives', () => {
  const script: string = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')).scripts[
    'check:reads'
  ];
  const words = splitWords(script)!;
  expect(words.slice(0, 2)).toEqual(['bun', 'scripts/bench/check-reads.ts']);
  expect(words.slice(-2)).toEqual(['-t', 'read limits']);
  const own = words.slice(2);
  expect(addedArguments(script, [...own, '--watch', '-t', 'a b'])).toEqual([
    '--watch',
    '-t',
    'a b',
  ]);
  // Arguments that do not start with the script words have an unknown origin.
  expect(addedArguments(script, ['--watch'])).toBeUndefined();
  expect(splitWords(`a "b \\" c" d\\ e 'f'g`)).toEqual(['a', 'b " c', 'd e', 'fg']);
  for (const shell of ['a && b', 'a $B', 'a "$B"', "a 'b", 'a; b', 'a | b'])
    expect(splitWords(shell)).toBeUndefined();
  expect(quote("it's")).toBe("'it'\\''s'");
  expect(quote('./a.test.ts')).toBe('./a.test.ts');
});

function project() {
  const dir = mkdtempSync(join(tmpdir(), 'check-reads-contract-'));
  temporary.push(dir);
  const write = (name: string, text: string) => {
    mkdirSync(join(dir, name, '..'), { recursive: true });
    writeFileSync(join(dir, name), text);
  };
  for (const name of readdirSync(import.meta.dir)) {
    if (/^check-reads.*\.ts$/.test(name) && !name.includes('.test.')) {
      mkdirSync(join(dir, 'scripts/bench'), { recursive: true });
      copyFileSync(join(import.meta.dir, name), join(dir, 'scripts/bench', name));
    }
  }
  write('scripts/test/preload-dom.ts', 'export {};');
  write('packages/vue/test/bun-plugin-jsx.ts', 'export {};');
  write('bunfig.toml', '[test]\npreload = ["./scripts/test/preload-dom.ts"]\n');
  const check = (body = '') =>
    `import { test, expect } from 'bun:test';\ntest('read limits', () => { ${body} expect(1).toBe(1); });\n`;
  write('packages/p/test/c1.test.ts', check());
  write('packages/p/test/c2.test.ts', check());
  write(
    'packages/p/test/c3.test.ts',
    "import { test, expect } from 'bun:test';\ntest('read limits', () => expect(1).toBe(2));\n"
  );
  const scripts = (files: string[]) =>
    'bun scripts/bench/check-reads.ts ' +
    files.map((n) => `./packages/p/test/${n}.test.ts`).join(' ') +
    " -t 'read limits'";
  const manifest = (files: string[], version = '1.0.0', wrap = (script: string) => script) =>
    JSON.stringify(
      { name: 'scratch', version, scripts: { 'check:reads': wrap(scripts(files)) } },
      null,
      2
    );
  write('package.json', manifest(['c1', 'c2']));
  return { dir, write, check, manifest };
}

/** The environment without the package script variables of an outer `bun run`. */
function cleanEnv() {
  const env: Record<string, string | undefined> = { ...process.env, NO_COLOR: '1' };
  for (const key of Object.keys(env)) if (key.startsWith('npm_')) delete env[key];
  return env;
}

function start(dir: string, args: string[]) {
  const child = spawn(process.execPath, args, {
    cwd: dir,
    env: cleanEnv(),
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let output = '';
  child.stdout.setEncoding('utf8').on('data', (chunk: string) => (output += chunk));
  child.stderr.setEncoding('utf8').on('data', (chunk: string) => (output += chunk));
  const closed = new Promise<number | null>((done) => child.once('close', (code) => done(code)));
  /** A runner that keeps watching fails the wait, with its output. */
  const exited = () =>
    Promise.race([
      closed,
      Bun.sleep(10_000).then(() => {
        throw new Error('The runner did not exit:\n' + output);
      }),
    ]);
  const waitFor = async (text: string, from = 0) => {
    for (let tries = 0; tries < 400; tries++) {
      const at = output.indexOf(text, from);
      if (at >= 0) return at;
      await Bun.sleep(25);
    }
    throw new Error('Timed out waiting for ' + JSON.stringify(text) + ' in:\n' + output);
  };
  return {
    output: () => output,
    waitFor,
    exited,
    stop: () => child.kill('SIGINT'),
  };
}

const WATCHING = '[check:reads] Watching.';

test('a changed package script stops the watcher with a restart command', async () => {
  const { dir, write, manifest } = project();
  const run = start(dir, ['run', 'check:reads', '--watch', '-t', 'read limits']);
  try {
    await run.waitFor(WATCHING);
    const from = run.output().length;
    // An editor replaces the file. The new script adds a failing check.
    write('package.json.tmp', manifest(['c1', 'c2', 'c3']));
    renameSync(join(dir, 'package.json.tmp'), join(dir, 'package.json'));
    expect(await run.exited()).toBe(1);
    const after = run.output().slice(from);
    expect(after).toContain('FAIL: The check:reads script in package.json changed.');
    expect(after).toContain("Restart: bun run check:reads --watch -t 'read limits'\n");
    expect(after).not.toContain('PASS');
  } finally {
    run.stop();
  }
}, 30_000);

test('an unrelated package field reruns the checks and keeps watching', async () => {
  const { dir, write, manifest } = project();
  const run = start(dir, ['run', 'check:reads', '--watch']);
  try {
    await run.waitFor(WATCHING);
    const from = run.output().length;
    write('package.json', manifest(['c1', 'c2'], '1.0.1'));
    await run.waitFor('PASS: 2 of 2 files current.', from);
    expect(run.output().slice(from)).not.toContain('Restart');
  } finally {
    run.stop();
  }
  expect(await run.exited()).not.toBe(1);
}, 30_000);

test('an edit to a runner module stops the watcher', async () => {
  const { dir } = project();
  const run = start(dir, ['run', 'check:reads', '--watch']);
  try {
    await run.waitFor(WATCHING);
    const module = join(dir, 'scripts/bench/check-reads-run.ts');
    writeFileSync(module, readFileSync(module, 'utf8') + '\n// edit\n');
    expect(await run.exited()).toBe(1);
    expect(run.output()).toContain('FAIL: scripts/bench/check-reads-run.ts changed.');
    expect(run.output()).toContain('Restart: bun run check:reads --watch\n');
  } finally {
    run.stop();
  }
}, 30_000);

test('a script edit during a running check never gives a pass', async () => {
  for (const mode of [['--watch'], ['--jobs', '1'], []]) {
    const { dir, write, check, manifest } = project();
    // The check edits the script while its process runs, before any watch event can arrive.
    const next = JSON.stringify(manifest(['c1', 'c2', 'c3']));
    write(
      'packages/p/test/c1.test.ts',
      check(
        `require('node:fs').writeFileSync(${JSON.stringify(join(dir, 'package.json'))}, ${next});`
      )
    );
    const run = start(dir, ['run', 'check:reads', ...mode]);
    try {
      expect(await run.exited()).toBe(1);
      expect(run.output()).toContain('The check:reads script in package.json changed.');
      expect(run.output()).toContain(
        'Restart: ' + ['bun run check:reads', ...mode].join(' ') + '\n'
      );
      expect(run.output()).not.toContain(WATCHING);
      expect(run.output()).not.toContain('PASS');
    } finally {
      run.stop();
    }
  }
}, 60_000);

test('an unreadable package file withholds the summary until it reads again', async () => {
  const { dir, write, manifest } = project();
  const run = start(dir, ['run', 'check:reads', '--watch']);
  try {
    await run.waitFor(WATCHING);
    let from = run.output().length;
    write('package.json', '{ "name": ');
    await run.waitFor('FAIL: package.json cannot be read as JSON. No result is current.', from);
    expect(run.output().slice(from)).not.toContain('PASS');
    from = run.output().length;
    write('package.json', manifest(['c1', 'c2']));
    await run.waitFor('PASS: 2 of 2 files current.', from);
  } finally {
    run.stop();
  }
  expect(await run.exited()).not.toBe(1);
}, 30_000);

test('a direct runner call keeps its own files when the package script changes', async () => {
  const { dir, write, manifest } = project();
  const run = start(dir, [
    'scripts/bench/check-reads.ts',
    '--watch',
    './packages/p/test/c1.test.ts',
  ]);
  try {
    await run.waitFor(WATCHING);
    const from = run.output().length;
    write('package.json', manifest(['c1', 'c2', 'c3']));
    await run.waitFor('PASS: 1 of 1 files current.', from);
    expect(run.output().slice(from)).not.toContain('Restart');
  } finally {
    run.stop();
  }
}, 30_000);

test('a script that does not start the runner binds nothing', () => {
  const dir = mkdtempSync(join(tmpdir(), 'check-reads-contract-'));
  temporary.push(dir);
  writeFileSync(join(dir, 'package.json'), '{}');
  const contract = launchContract({
    root: dir,
    argv: ['a.test.ts'],
    env: { npm_lifecycle_event: 'other', npm_lifecycle_script: 'bun other.ts' },
    modules: [],
  });
  expect(contract.check()).toBeUndefined();
  expect([...contract.paths]).toEqual([]);
  expect(contract.restart).toBe('bun scripts/bench/check-reads.ts a.test.ts');
});

test('an edit to the entry module stops the watcher', async () => {
  // In version 1.4, the runtime omits the entry module from `require.cache`.
  const { dir } = project();
  const run = start(dir, ['run', 'check:reads', '--watch']);
  try {
    await run.waitFor(WATCHING);
    const from = run.output().length;
    const entry = join(dir, 'scripts/bench/check-reads.ts');
    writeFileSync(entry, readFileSync(entry, 'utf8') + '\n// edit\n');
    expect(await run.exited()).toBe(1);
    const after = run.output().slice(from);
    expect(after).toContain('FAIL: scripts/bench/check-reads.ts changed.');
    expect(after).not.toContain('stays current');
  } finally {
    run.stop();
  }
}, 30_000);

const compound = (script: string) => 'true && ' + script;

test('a script in shell syntax binds the runner', async () => {
  const { dir, write, manifest } = project();
  write('package.json', manifest(['c1', 'c2'], '1.0.0', compound));
  const run = start(dir, ['run', 'check:reads', '--watch']);
  try {
    await run.waitFor(WATCHING);
    const from = run.output().length;
    write('package.json', manifest(['c1', 'c2', 'c3'], '1.0.0', compound));
    expect(await run.exited()).toBe(1);
    const after = run.output().slice(from);
    expect(after).toContain('FAIL: The check:reads script in package.json changed.');
    // The arguments cannot be recovered from shell syntax. The command line holds only the
    // command, and the next line asks for the arguments.
    expect(after).toContain(
      'Restart: bun run check:reads\n[check:reads] Add the arguments that you gave after the script name.\n'
    );
    expect(after).not.toContain('PASS');
  } finally {
    run.stop();
  }
}, 30_000);

test('a script in shell syntax edited during a single run fails', async () => {
  const { dir, write, check, manifest } = project();
  write('package.json', manifest(['c1', 'c2'], '1.0.0', compound));
  const next = JSON.stringify(manifest(['c1', 'c2', 'c3'], '1.0.0', compound));
  write(
    'packages/p/test/c1.test.ts',
    check(
      `require('node:fs').writeFileSync(${JSON.stringify(join(dir, 'package.json'))}, ${next});`
    )
  );
  const run = start(dir, ['run', 'check:reads']);
  expect(await run.exited()).toBe(1);
  expect(run.output()).toContain('The check:reads script in package.json changed.');
}, 30_000);

test('a runner module saved again with the same text keeps watching', async () => {
  const { dir } = project();
  const run = start(dir, ['run', 'check:reads', '--watch']);
  try {
    await run.waitFor(WATCHING);
    let from = run.output().length;
    const module = join(dir, 'scripts/bench/check-reads-run.ts');
    const text = readFileSync(module, 'utf8');
    // An editor that removes the file first. No result counts while it is missing.
    unlinkSync(module);
    await run.waitFor('FAIL: scripts/bench/check-reads-run.ts cannot be read.', from);
    expect(run.output().slice(from)).not.toContain('stays current');
    from = run.output().length;
    writeFileSync(module, text);
    // The withheld summary appears now. No other line can say that the results are current.
    await run.waitFor('PASS: 2 of 2 files current.', from);
    expect(run.output().slice(from)).not.toContain('stays current');
    // A save with the same text and no withheld summary needs no summary.
    from = run.output().length;
    writeFileSync(module, text);
    await run.waitFor(
      'scripts/bench/check-reads-run.ts changed. Every result stays current.',
      from
    );
    expect(run.output()).not.toContain('Restart');
  } finally {
    run.stop();
  }
  expect(await run.exited()).not.toBe(1);
}, 30_000);

test('a script names the runner with either path separator', () => {
  const dir = mkdtempSync(join(tmpdir(), 'check-reads-contract-'));
  temporary.push(dir);
  const scripts = {
    backslashes: 'bun scripts\\bench\\check-reads.ts a.test.ts',
    compound: 'true && bun scripts/bench/check-reads.ts a.test.ts',
    posix: 'bun scripts/bench/check-reads.ts a.test.ts',
    quoted: "bun scripts/bench/check-'reads'.ts a.test.ts",
  };
  writeFileSync(join(dir, 'package.json'), JSON.stringify({ scripts }));
  for (const [event, script] of Object.entries(scripts)) {
    const contract = launchContract({
      root: dir,
      argv: ['a.test.ts', '--watch'],
      env: { npm_lifecycle_event: event, npm_lifecycle_script: script },
      modules: [],
    });
    expect([...contract.paths]).toEqual(['package.json']);
    expect(contract.check()).toBeUndefined();
    // Paths with backslashes preserve the arguments. Compound commands require manual entry.
    expect(contract.restart).toBe(
      event === 'compound' ? 'bun run compound' : `bun run ${event} --watch`
    );
    expect(contract.restartNote).toBe(
      event === 'compound' ? 'Add the arguments that you gave after the script name.' : undefined
    );
  }
  // A longer name that only ends like the runner does not bind.
  const other = launchContract({
    root: dir,
    argv: [],
    env: { npm_lifecycle_event: 'other', npm_lifecycle_script: 'bun my-check-reads.ts.bak' },
    modules: [],
  });
  expect([...other.paths]).toEqual([]);
});

test('a script names the runner without its extension', () => {
  const script = "bun scripts/bench/check-reads ./c1.test.ts -t 'read limits'";
  expect(addedArguments(script, ['./c1.test.ts', '-t', 'read limits', '--watch'])).toEqual([
    '--watch',
  ]);
  // Escaped backslashes also preserve the arguments.
  expect(addedArguments('bun scripts\\\\bench\\\\check-reads a.test.ts', ['a.test.ts'])).toEqual(
    []
  );
  // Other files of the runner, and the package script name, do not name the runner.
  for (const script of [
    'bun scripts/bench/check-reads-contract.ts',
    'bun test scripts/bench/check-reads.test.ts',
    'bun run check:reads',
  ])
    expect(addedArguments(script, [])).toBeUndefined();
});

test('a script without the runner extension binds the runner', async () => {
  const { dir, write, manifest } = project();
  const bare = (script: string) => script.replace('check-reads.ts', 'check-reads');
  write('package.json', manifest(['c1', 'c2'], '1.0.0', bare));
  const run = start(dir, ['run', 'check:reads', '--watch']);
  try {
    await run.waitFor(WATCHING);
    const from = run.output().length;
    // The new script adds a failing check. The old file list must not pass.
    write('package.json', manifest(['c1', 'c2', 'c3'], '1.0.0', bare));
    expect(await run.exited()).toBe(1);
    const after = run.output().slice(from);
    expect(after).toContain('FAIL: The check:reads script in package.json changed.');
    expect(after).toContain('Restart: bun run check:reads --watch\n');
    expect(after).not.toContain('PASS');
  } finally {
    run.stop();
  }
}, 30_000);

test('a changed module stops the runner while another module cannot be read', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'check-reads-contract-'));
  temporary.push(dir);
  const [a, b] = [join(dir, 'a.ts'), join(dir, 'b.ts')];
  writeFileSync(a, 'a');
  writeFileSync(b, 'b');
  writeFileSync(join(dir, 'package.json'), '{}');
  const contract = launchContract({ root: dir, argv: [], env: {}, modules: [a, b] });
  unlinkSync(a);
  expect(contract.check()).toEqual({ reason: 'a.ts cannot be read.', fatal: false });
  writeFileSync(b, 'b2');
  expect(contract.check()).toEqual({
    reason: 'b.ts changed. The runner still uses its old code.',
    fatal: true,
  });

  // The same order in a real watcher: the entry module goes away, and a later module changes.
  const { dir: projectDir } = project();
  const run = start(projectDir, ['run', 'check:reads', '--watch']);
  try {
    await run.waitFor(WATCHING);
    const from = run.output().length;
    const module = join(projectDir, 'scripts/bench/check-reads-run.ts');
    unlinkSync(join(projectDir, 'scripts/bench/check-reads.ts'));
    writeFileSync(module, readFileSync(module, 'utf8') + '\n// edit\n');
    expect(await run.exited()).toBe(1);
    const after = run.output().slice(from);
    expect(after).toContain('FAIL: scripts/bench/check-reads-run.ts changed.');
    expect(after).toContain('Restart: bun run check:reads --watch\n');
    expect(after).not.toContain('PASS');
  } finally {
    run.stop();
  }
}, 30_000);

test('restoring a missing runner module reports the checks that ran during the save', async () => {
  const { dir, write, check } = project();
  const run = start(dir, ['run', 'check:reads', '--jobs', '1', '--watch']);
  try {
    await run.waitFor(WATCHING);
    const module = join(dir, 'scripts/bench/check-reads-run.ts');
    const text = readFileSync(module, 'utf8');
    const missing = 'FAIL: scripts/bench/check-reads-run.ts cannot be read.';
    let from = run.output().length;
    unlinkSync(module);
    await run.waitFor(missing, from);
    from = run.output().length;
    write('packages/p/test/c1.test.ts', check('expect(2).toBe(2);'));
    await run.waitFor('Running 1 of 2 files.', from);
    await run.waitFor(missing, from);
    expect(run.output().slice(from)).not.toContain('PASS');
    from = run.output().length;
    writeFileSync(module, text);
    await run.waitFor('PASS: 2 of 2 files current.', from);
    expect(run.output().slice(from)).toContain('3 expect() calls. Ran 1 file in');
  } finally {
    run.stop();
  }
}, 30_000);
