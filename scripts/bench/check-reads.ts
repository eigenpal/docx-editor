// `bun run check:reads [--watch] [--jobs N] <check files> [bun test arguments]`
//
// A single run uses one process unless the caller requests a pool with --jobs.
// In a pool, pass the test arguments, including -t, to each process.
//
// In watch mode, a saved file reruns only the check files that load it or read it. The other
// files keep their result only while all of their inputs are unchanged. The summary line
// counts every file, so one line confirms the complete runtime result.
// The optional source preview reports changes while those tests run.
//
// A run fails and prints a restart command when its launch contract changes: the package
// script that started it, or a runner module. See `check-reads-contract.ts`.
import { spawn } from 'node:child_process';
import { stripVTControlCharacters } from 'node:util';
import {
  existsSync,
  fstatSync,
  lstatSync,
  mkdirSync,
  statSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  watch,
  writeFileSync,
  type FSWatcher,
} from 'node:fs';
import { availableParallelism, freemem, tmpdir, totalmem } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import {
  addedArguments,
  launchContract,
  type ContractChange,
  type LaunchContract,
} from './check-reads-contract.ts';
import { REGISTRY_CHECK, repoPath } from './check-reads-graph.ts';
import { CHECK_FILTER, omittedChecks } from './check-reads-omitted.ts';
import { CheckRunner, type ChildRun, type Exit } from './check-reads-run.ts';

const root = resolve(import.meta.dir, '../..');
const TEST_FILE = /\.(test|spec)\.(ts|tsx|js|jsx|mjs|cjs)$/;
/** Watch workspace builds too. A check can import a package through its dist entry. */
const SKIP = /^(\.git|local|reference)(\/|$)|(^|\/)(node_modules|\.turbo)(\/|$)/;
/** Each check process can use about this much memory. The largest uses about 1.3 GB. */
const PROCESS_BYTES = 1.5 * 2 ** 30;
/** Memory to leave for the rest of the machine. */
const RESERVE_BYTES = Math.max(2 * 2 ** 30, totalmem() * 0.05);
/** A stopped process that ignores SIGTERM for this long gets SIGKILL. */
const KILL_MS = 2000;

/** The words that name the registered checks, apart from the words that a user adds. */
export interface Registered {
  words: number;
  /** False for a direct call of this file, which has no package script. */
  script: boolean;
}

/** The package script supplies the first words. In a direct call, use the words before any option. */
export function registeredWords(argv: string[], script?: string): Registered {
  const added = script === undefined ? undefined : addedArguments(script, argv);
  if (added) return { words: argv.length - added.length, script: true };
  const option = argv.findIndex((word) => word.startsWith('-'));
  return { words: option < 0 ? argv.length : option, script: false };
}

export function parseArguments(argv: string[], registered = registeredWords(argv)) {
  const files: string[] = [];
  /** The files that need a reason for each test that the filter leaves out. */
  const required: string[] = [];
  const passthrough: string[] = [];
  let watching = false;
  let jobs = 0;
  for (let index = 0; index < argv.length; index++) {
    const value = argv[index]!;
    if (value === '--watch') watching = true;
    else if (value === '--jobs' || value === '-j') jobs = Number(argv[++index]);
    else if (value.startsWith('--jobs=')) jobs = Number(value.slice('--jobs='.length));
    else if (!value.startsWith('-') && TEST_FILE.test(value)) {
      files.push(repoPath(root, resolve(value)));
      if (index < registered.words) required.push(files.at(-1)!);
    } else {
      // The test runner ignores a path that selects nothing, so a misspelled check would
      // disappear. A direct call can also select a directory. Words that a user adds pass
      // through unchanged, because a word can be the value of any test option.
      if (index < registered.words && !value.startsWith('-')) {
        if (registered.script || !existsSync(resolve(root, value)))
          throw new Error(
            `check:reads needs a .test or .spec file, not ${JSON.stringify(value)}. Correct the path.`
          );
      }
      passthrough.push(value);
      // Keep the value of a test option that takes one, such as `-t 'read limits'`.
      if (/^(-t|--test-name-pattern|--timeout|--preload|-r|--rerun-each)$/.test(value)) {
        if (index + 1 >= argv.length) throw new Error(value + ' needs a value');
        passthrough.push(argv[++index]!);
      }
    }
  }
  if (!Number.isInteger(jobs) || jobs < 0) throw new Error('--jobs needs a whole number');
  for (const file of files) {
    if (file.startsWith('../') || SKIP.test(file))
      throw new Error('check:reads needs a test file in this checkout: ' + file);
  }
  return { files, required, passthrough, watching, jobs };
}

/** The kernel reports how much memory remains available. */
function availableMemory() {
  try {
    const match = /^MemAvailable:\s+(\d+) kB/m.exec(readFileSync('/proc/meminfo', 'utf8'));
    if (match) return Number(match[1]) * 1024;
  } catch {}
  return freemem();
}

/** Resident memory of a process, or undefined where `/proc` does not give it. */
function residentMemory(pid: number) {
  try {
    return Number(readFileSync(`/proc/${pid}/statm`, 'utf8').split(' ')[1]) * 4096;
  } catch {
    return undefined;
  }
}

export function defaultJobs(
  files: number,
  grouped = false,
  cpus = availableParallelism(),
  budget = availableMemory() - RESERVE_BYTES
) {
  // The script checks can run alongside both adapters on four CPUs.
  // Leave one CPU free, and still gate each launch on available memory.
  const workers = grouped && (cpus === 3 || cpus === 4) ? cpus - 1 : Math.floor(cpus / 2);
  return Math.max(1, Math.min(files, workers, Math.floor(budget / PROCESS_BYTES), 6));
}

/**
 * Start a process only when the machine has its memory now. A process that has not grown to
 * its full size yet still holds the rest of its share.
 */
function memoryGate(live: Set<number>) {
  return () => {
    let held = 0;
    for (const pid of live) held += Math.max(0, PROCESS_BYTES - (residentMemory(pid) ?? 0));
    return availableMemory() - held - RESERVE_BYTES >= PROCESS_BYTES;
  };
}

const preload = join(import.meta.dir, 'check-reads-loaded.ts');

function readRun(path: string, files: string[]) {
  let ran = new Set<string>();
  let loaded: string[] = [];
  let sources: Exit['sources'];
  try {
    const data = JSON.parse(readFileSync(path, 'utf8')) as Pick<Exit, 'loaded' | 'sources'> & {
      ran: string[];
    };
    ran = new Set(data.ran);
    ({ loaded, sources } = data);
  } catch {
    // An early stop can leave no result. Never count that as a pass.
  } finally {
    rmSync(path, { force: true });
  }
  return { loaded, sources, missing: files.filter((name) => !ran.has(resolve(root, name))) };
}

function missed(files: string[]) {
  return files
    .map((name) => '[check:reads] ' + name + ' matched 0 tests. Check the read limits filter.\n')
    .join('');
}

/** The last value of a test option, as `--option=value` or as two words. */
function lastValue(options: string[], name: string) {
  return options
    .flatMap((word, index) => {
      if (word === name) return options.slice(index + 1, index + 2);
      return word.startsWith(name + '=') ? [word.slice(name.length + 1)] : [];
    })
    .at(-1);
}

/** The arguments before `--`. The test runner does not read options after it. */
function runnerOptions(passthrough: string[]) {
  const end = passthrough.indexOf('--');
  return end < 0 ? passthrough : passthrough.slice(0, end);
}

/** The value of every name filter: `-t x`, `-tx`, `-t=x`, and the long forms. */
function nameFilters(options: string[]) {
  return options.flatMap((word, index) => {
    if (word === '-t' || word === '--test-name-pattern') return [options[index + 1] ?? ''];
    const attached = /^(?:-t=?|--test-name-pattern=)(.*)$/s.exec(word);
    return attached ? [attached[1]!] : [];
  });
}

/** The report of one test process, and what to do with it after the process exits. */
interface TestReport {
  /** The arguments of the test runner. */
  arguments: string[];
  /** Read and delete the report. */
  finish(
    code: number | null,
    files: string[],
    missing: string[]
  ): {
    /** Checks that a passing process left out. */
    omitted: string;
    /** A report that the caller requested could not be written. This does not fail the run. */
    note: string;
  };
}

/**
 * List every test of a process in a private report, including those that the filter leaves out.
 * Only the filter of the package script needs it. Another filter selects tests on purpose.
 * The test runner writes one report, so a caller that requests a report gets the same content.
 */
function testReport(passthrough: string[], path: string, registered: Set<string>): TestReport {
  const options = runnerOptions(passthrough);
  const reporter = lastValue(options, '--reporter');
  const requested = lastValue(options, '--reporter-outfile');
  const filters = nameFilters(options);
  // The test runner rejects `junit` without a path, and an empty or unknown reporter.
  const valid =
    reporter === undefined ||
    reporter === 'dots' ||
    (reporter === 'junit' && requested !== undefined);
  if (!valid || filters.length !== 1 || filters[0] !== CHECK_FILTER)
    return { arguments: passthrough, finish: () => ({ omitted: '', note: '' }) };
  const suites = lastValue(options, '--reporter-junit-suites');
  const flat = reporter === 'junit' && suites === 'flat';
  const repeats = Number(lastValue(options, '--rerun-each')) || 1;
  // A last option without its value must not take the first argument below as that value.
  const last = /^--[^=]+$/.test(options.at(-1) ?? '') ? options.length - 1 : options.length;
  return {
    arguments: [
      ...options.slice(0, last),
      // The last `--reporter` wins, but `--dots` combines with the report.
      ...(reporter === 'dots' ? ['--dots'] : []),
      '--reporter=junit',
      '--reporter-outfile=' + path,
      // Without a requested report, `flat` has no effect for the caller. Leave any other value,
      // so that the test runner still rejects a wrong one.
      ...(suites === 'flat' && !flat ? ['--reporter-junit-suites=nested'] : []),
      ...passthrough.slice(last),
    ],
    finish(code, files, missing) {
      let omitted = '';
      let note = '';
      if (reporter === 'junit' && existsSync(path)) {
        const target = resolve(root, requested!);
        try {
          mkdirSync(dirname(target), { recursive: true });
          writeFileSync(target, readFileSync(path));
        } catch (error) {
          note = `[check:reads] Cannot write the test report to ${JSON.stringify(requested)}. ${error}\n`;
        }
      }
      if (code === 0) {
        const ran = files.filter((file) => registered.has(file) && !missing.includes(file));
        // With no file to check, `missing` already explains the result.
        if (ran.length) {
          const unread = '[check:reads] Cannot verify that every check ran. ';
          try {
            omitted = existsSync(path)
              ? omittedChecks(readFileSync(path, 'utf8'), ran, { flat, repeats })
              : unread + 'The test runner wrote no report.\n';
          } catch (error) {
            omitted = unread + error + '\n';
          }
        }
      }
      rmSync(path, { force: true });
      return { omitted, note };
    },
  };
}

/**
 * Print why the result is not current. A fatal change also prints the command that gives a
 * current result. A file that cannot be read yet needs no restart.
 */
export function contractFailure(change: ContractChange, contract: LaunchContract) {
  const failure = `[check:reads] FAIL: ${change.reason} No result is current.\n`;
  if (!change.fatal) return failure;
  const note = contract.restartNote ? `[check:reads] ${contract.restartNote}\n` : '';
  return failure + `[check:reads] Restart: ${contract.restart}\n` + note;
}

/**
 * In runtime version 1.4, `require.cache` omits the entry module.
 * Include this module and `Bun.main` when tracking the modules that this process loaded.
 */
function runnerModules() {
  return new Set([import.meta.path, Bun.main, ...Object.keys(require.cache)]);
}

// A cold run needs neither an import graph nor a new editor environment for each file.
async function runOnce(
  files: string[],
  passthrough: string[],
  scratch: string,
  narrowed: boolean,
  registered: Set<string>,
  contract: LaunchContract
) {
  const path = join(scratch, 'loaded');
  const report = testReport(passthrough, join(scratch, 'report'), registered);
  const tests = Bun.spawn(
    [
      process.execPath,
      'test',
      '--preload',
      preload,
      ...files.map((file) => './' + file),
      ...report.arguments,
    ],
    {
      cwd: root,
      env: { ...process.env, CHECK_READS_LOADED: path },
      stdin: 'inherit',
      stdout: 'inherit',
      stderr: 'inherit',
    }
  );
  const interrupt = () => tests.kill('SIGINT');
  const terminate = () => tests.kill('SIGTERM');
  process.once('SIGINT', interrupt);
  process.once('SIGTERM', terminate);
  try {
    const code = await tests.exited;
    process.exitCode = code;
    const { missing } = readRun(path, files);
    const { omitted, note } = report.finish(code, files, missing);
    process.stderr.write(note);
    if (code === 0 && !narrowed && (missing.length || omitted)) {
      process.stderr.write(missed(missing) + omitted);
      process.exitCode = 1;
    }
    const change = contract.check();
    if (change) {
      process.stderr.write(contractFailure(change, contract));
      process.exitCode = 1;
    }
  } finally {
    process.off('SIGINT', interrupt);
    process.off('SIGTERM', terminate);
    rmSync(scratch, { recursive: true, force: true });
  }
}

// Boot the editor once per package on a small machine. With only one or two CPUs,
// keep one setup for all adapter files. Script checks always have their own batch.
// An edit to any member reruns its entire batch. Never group a custom filter. An added
// or deleted registered test affects only the registry check, so it never joins the batch.
export function checkBatches(files: string[], cpus = availableParallelism()) {
  const batches = new Map<string, string[]>();
  if (cpus > 4) return batches;
  const groups = new Map<string, string[]>();
  for (const file of files) {
    if (file === REGISTRY_CHECK) continue;
    const [root, pkg] = file.split('/', 2);
    if (root !== 'packages' && root !== 'scripts') continue;
    const key = root === 'packages' && cpus > 2 ? root + '/' + pkg : root;
    const group = groups.get(key);
    if (group) group.push(file);
    else groups.set(key, [file]);
  }
  for (const group of groups.values()) {
    if (group.length > 1) batches.set(group[0]!, group);
  }
  return batches;
}

function launcher(
  passthrough: string[],
  scratch: string,
  live: Set<number>,
  batches: Map<string, string[]>,
  registered: Set<string>
) {
  let id = 0;
  let printedVersion = false;
  return (file: string, onStderr: (chunk: string) => void): ChildRun => {
    const loadedFile = join(scratch, `loaded-${++id}`);
    const report = testReport(passthrough, join(scratch, `report-${id}`), registered);
    const env: Record<string, string | undefined> = {
      ...process.env,
      CHECK_READS_LOADED: loadedFile,
      CHECK_READS_WATCH: '1',
      CHECK_READS_SOURCES: file === REGISTRY_CHECK ? '1' : undefined,
    };
    if (process.stdout.isTTY && !process.env.NO_COLOR) env.FORCE_COLOR ??= '1';
    const members = batches.get(file) ?? [file];
    const child = spawn(
      process.execPath,
      ['test', '--preload', preload, ...members.map((path) => './' + path), ...report.arguments],
      { cwd: root, env, stdio: ['ignore', 'pipe', 'pipe'] }
    );
    if (child.pid) live.add(child.pid);
    const stdout: string[] = [];
    const stderr: string[] = [];
    // Decode across chunks, so a character split between two chunks stays whole.
    child.stdout.setEncoding('utf8').on('data', (chunk: string) => stdout.push(chunk));
    child.stderr.setEncoding('utf8').on('data', (chunk: string) => {
      stderr.push(chunk);
      onStderr(chunk);
    });
    let timer: ReturnType<typeof setTimeout> | undefined;
    const done = new Promise<Exit>((resolveDone, reject) => {
      child.once('error', (error) => {
        if (child.pid) live.delete(child.pid);
        reject(error);
      });
      child.once('close', (code, signal) => {
        if (child.pid) live.delete(child.pid);
        clearTimeout(timer);
        try {
          const { loaded, sources, missing } = readRun(loadedFile, members);
          const { omitted, note } = report.finish(code, members, missing);
          stderr.push(note);
          if (code === 0 && (missing.length || omitted)) {
            code = 1;
            stderr.push(missed(missing) + omitted);
          }
          // Stripping the first line after joining preserves later output in the same chunk.
          let output = stdout.join('');
          const bannerEnd = output.indexOf('\n') + 1;
          if (
            bannerEnd &&
            /^bun test v[0-9]/.test(stripVTControlCharacters(output.slice(0, bannerEnd)))
          ) {
            if (printedVersion) output = output.slice(bannerEnd);
            printedVersion = true;
          }
          resolveDone({
            code: code ?? (signal ? 1 : 0),
            stdout: output,
            stderr: stderr.join(''),
            loaded,
            sources: file === REGISTRY_CHECK ? (sources ?? {}) : undefined,
          });
        } catch (error) {
          // The runner waits for every process, so a failure here must still end this one.
          reject(error);
        }
      });
    });
    const kill = () => {
      if (child.exitCode !== null || child.signalCode !== null) return;
      child.kill('SIGTERM');
      timer ??= setTimeout(() => child.kill('SIGKILL'), KILL_MS);
    };
    return { done, kill };
  };
}

export function watchInputs(
  root: string,
  onChange: (paths: string[]) => void,
  onError: (error: Error) => void,
  outputs = [1, 2]
) {
  // A test that reads arbitrary files reruns on every save. Its own output
  // would start it again. Ignore only the files that receive this run's output.
  const logs = outputs.flatMap((fd) => {
    try {
      const file = fstatSync(fd);
      return file.isFile() && file.ino ? [file] : [];
    } catch {
      return [];
    }
  });
  const watchers = new Map<string, FSWatcher>();
  const pending = new Set<string>();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const queue = (base: string, file: string | null) => {
    if (!file) return;
    const path = repoPath(root, resolve(root, base, file));
    if (path.startsWith('..') || SKIP.test(path)) return;
    if (logs.length) {
      const file = statSync(join(root, path), { throwIfNoEntry: false });
      if (file && logs.some((log) => log.dev === file.dev && log.ino === file.ino)) return;
    }
    pending.add(path);
    clearTimeout(timer);
    timer = setTimeout(() => {
      const paths = [...pending];
      pending.clear();
      onChange(paths);
    }, 25);
  };
  /** Top-level directories that an unresolved relative import names. See `include`. */
  const requested = new Set<string>();
  /** The requested directories that `appear` watches. Only these stop with their directory. */
  const appeared = new Set<string>();
  // Watch extra source directories only when a check actually imports them.
  // Watching the whole checkout would include the dependency and build caches.
  const include = (inputs: Iterable<string>, possibleRelativeImports: Iterable<string> = []) => {
    // A missing import can name a top-level directory that does not exist yet, or one that
    // no input uses. Watch it when it exists, and wait for it on the root events otherwise.
    // The root watcher is not recursive, so it cannot see a file inside that directory.
    for (const base of possibleRelativeImports) {
      if (requested.has(base) || base === '..' || SKIP.test(base)) continue;
      requested.add(base);
      try {
        appear(base);
      } catch (error) {
        queueMicrotask(() => onError(new Error('Cannot watch ' + base, { cause: error })));
        return;
      }
    }
    for (const input of inputs) {
      if (!input.includes('/')) continue;
      const base = input.slice(0, input.indexOf('/'));
      if (watchers.has(base)) continue;
      try {
        if (SKIP.test(input) || base === '..') throw new Error('Cannot watch input ' + input);
        add(base);
      } catch (error) {
        // Let the runner register its child before shutdown stops that child.
        queueMicrotask(() => onError(new Error('Cannot watch input ' + input, { cause: error })));
        return;
      }
    }
  };
  /** Watch a requested directory that exists, and stop watching one that went away. */
  const appear = (base: string) => {
    // `lstat` refuses a link, which can lead outside the checkout.
    const exists = lstatSync(join(root, base), { throwIfNoEntry: false })?.isDirectory();
    const watcher = watchers.get(base);
    if (exists && !watcher) {
      add(base);
      appeared.add(base);
    } else if (!exists && watcher && appeared.delete(base)) {
      watcher.close();
      watchers.delete(base);
    }
  };
  const add = (base: string) => {
    const watcher = watch(join(root, base), { recursive: base !== '.' }, (_, file) => {
      // Add the watcher before the queued change runs, so a later file in it is seen.
      if (base === '.' && file && requested.has(file)) {
        try {
          appear(file);
        } catch (error) {
          onError(new Error('Cannot watch ' + file + '. Restart the watcher.', { cause: error }));
        }
      }
      queue(base, file);
    });
    watcher.on('error', (error) => {
      // A stale passing result is worse than a watcher that must be restarted.
      onError(new Error('Cannot watch ' + base + '. Restart the watcher.', { cause: error }));
    });
    watchers.set(base, watcher);
  };
  const close = () => {
    clearTimeout(timer);
    for (const watcher of watchers.values()) watcher.close();
  };
  try {
    for (const base of ['.', 'packages', 'scripts']) add(base);
    return Object.assign(close, { include });
  } catch (error) {
    close();
    throw error;
  }
}

async function main() {
  const argv = process.argv.slice(2);
  const words = registeredWords(argv, process.env.npm_lifecycle_script);
  const { files, required, passthrough, watching, jobs } = parseArguments(argv, words);
  // A user can add a file that also holds other tests, so only registered files need a reason.
  const registered = new Set(required);
  if (!files.length) throw new Error('check:reads needs at least one test file');
  // Record the contract before any other module loads. The source preview is not part of it.
  const contract = launchContract({
    root,
    argv,
    env: process.env,
    modules: runnerModules(),
  });
  const scratch = mkdtempSync(join(tmpdir(), 'check-reads-'));
  const live = new Set<number>();
  // The package command supplies one filter. Only an extra filter from
  // the caller may leave some of the configured files without matches.
  const narrowed = nameFilters(runnerOptions(passthrough)).length > 1;
  if (!watching && !jobs)
    return runOnce(files, passthrough, scratch, narrowed, registered, contract);
  const batches =
    watching && !jobs && !narrowed ? checkBatches(files) : new Map<string, string[]>();
  const runner = new CheckRunner({
    ...(watching ? { observe: (inputs, tops) => observer.include(inputs, tops) } : {}),
    root,
    files,
    batches,
    jobs: jobs || defaultJobs(files.length, batches.size > 0),
    launch: launcher(passthrough, scratch, live, batches, registered),
    narrowed,
    canStart: memoryGate(live),
  });
  const cleanups: (() => void)[] = [];
  let stopping = false;
  const stop = async (code: number) => {
    if (stopping) return;
    stopping = true;
    for (const cleanup of cleanups.splice(0)) cleanup();
    runner.close();
    // Keep the kill timers alive until even an unresponsive worker exits.
    await runner.idle();
    rmSync(scratch, { recursive: true, force: true });
    process.exit(code);
  };
  process.once('SIGINT', () => void stop(130));
  process.once('SIGTERM', () => void stop(143));

  let started = Date.now();
  let before = 0;
  if (!watching) {
    runner.schedule(runner.files);
    await runner.idle();
    if (stopping) return;
    const change = contract.check();
    const { ok, text, stream } = runner.summary(runner.completed, Date.now() - started);
    // A broken contract replaces the summary, so no line can claim a pass.
    if (change) process.stderr.write(contractFailure(change, contract));
    else process[stream].write(text);
    rmSync(scratch, { recursive: true, force: true });
    process.exitCode = ok && !change ? 0 : 1;
    return;
  }

  try {
    const { watchReads } = await import('./read-preview.ts');
    if (stopping) return;
    cleanups.push(watchReads());
  } catch {
    console.warn('[read preview] Cannot watch sources. The generated checks still run.');
  }
  if (stopping) return;
  /**
   * A broken contract stops the runner. An unreadable contract file can be a save in progress,
   * so it only withholds the summary until the file reads again. Returns true when results
   * count.
   */
  const verify = (change = contract.check()) => {
    if (!change) return true;
    process.stderr.write(contractFailure(change, contract));
    if (change.fatal) void stop(1);
    return false;
  };
  let batch = 0;
  let settled = true;
  /** The run counts of a summary that `verify` withheld. A later valid event prints it. */
  let withheld: { ran: number; ms: number } | undefined;
  const report = (ran: number, ms: number) => {
    const total = { ran: (withheld?.ran ?? 0) + ran, ms: (withheld?.ms ?? 0) + ms };
    if (!verify()) {
      withheld = total;
      return;
    }
    withheld = undefined;
    const { text, stream } = runner.summary(total.ran, total.ms);
    process[stream].write(text);
  };
  /** The files that the current burst of saves runs again. */
  const rerun = new Set<string>();
  const settle = async (id: number) => {
    await runner.idle();
    if (stopping || id !== batch) return;
    settled = true;
    rerun.clear();
    // The watch event for an edit during the run can arrive after the run, or never.
    report(runner.completed - before, Date.now() - started);
  };
  const observer = watchInputs(
    root,
    (paths) => {
      if (stopping) return;
      // Stop at once, before the old file list runs again. Ordinary edits skip this check.
      // The summary reports a contract file that cannot be read yet.
      const bound = paths.some((path) => contract.paths.has(path));
      const change = bound ? contract.check() : undefined;
      if (change?.fatal) {
        verify(change);
        return;
      }
      const affected = runner.affected(paths);
      const shown = paths.length === 1 ? paths[0] : paths.length + ' files';
      if (!affected.length) {
        // The file is not an input, or its content is the same.
        // A log redirected to the repository root must not trigger its own message.
        if (!settled) return;
        // No run follows, so report the contract here. After a withheld summary, the first
        // valid event prints that summary, also when the file comes back with the same text.
        if (withheld) return report(0, 0);
        if (change && !verify(change)) {
          withheld = { ran: 0, ms: 0 };
          return;
        }
        if (paths.some((path) => path.includes('/')))
          process.stdout.write(`[check:reads] ${shown} changed. Every result stays current.\n`);
        return;
      }
      // Overlapping edits share one summary, timed from the first edit.
      if (settled) {
        started = Date.now();
        before = runner.completed;
        settled = false;
      }
      // A burst of saves prints a line only when it adds files to the rerun.
      const added = affected.filter((file) => !rerun.has(file));
      for (const file of added) for (const member of runner.members(file)) rerun.add(member);
      if (added.length)
        process.stdout.write(
          `[check:reads] ${shown} changed. Running ${rerun.size} of ${files.length} files.\n`
        );
      runner.schedule(affected);
      void settle(++batch);
    },
    (error) => {
      console.error('[check:reads]', error);
      void stop(1);
    }
  );
  cleanups.push(observer);
  runner.schedule(runner.files);
  await settle(batch);
  if (stopping) return;
  process.stdout.write('[check:reads] Watching. Press Ctrl+C to stop.\n');
}

if (import.meta.main) await main();
