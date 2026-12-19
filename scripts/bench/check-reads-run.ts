// Run each check file or batch in one Bun process. Use the first file of each batch as
// its key. Its members share one result and all their inputs.
//
// A result is current only when every input still has the content that the process saw.
// The runner records the inputs before it starts a process and compares them again when the
// process exits. A changed input makes the result stale, and the file runs again. An edit
// during a run stops that run. Watch events only start reruns sooner.
//
// Each process keeps its own streams: Bun writes test results and failures to stderr, so a
// caller that pipes stdout still sees every failure. Bun writes a failure when the test
// fails, so the first process that fails streams its stderr at once. The others wait for
// their exit, so the output of two processes never mixes.
import { readFileSync, statSync } from 'node:fs';
import { stripVTControlCharacters } from 'node:util';
import { isAbsolute, resolve } from 'node:path';
import { ImportGraph, RUN_EVERYTHING, repoPath } from './check-reads-graph.ts';

export interface Exit {
  code: number;
  stdout: string;
  stderr: string;
  loaded: string[];
}

export interface ChildRun {
  done: Promise<Exit>;
  kill(): void;
}

export type Stream = 'stdout' | 'stderr';

/** `stderr` receives each chunk of the process's stderr as it arrives. */
export type Launch = (file: string, stderr: (chunk: string) => void) => ChildRun;

/** Bun's mark for a failed test, or for an error outside a test. */
const FAILED = /^(\(fail\) |✗ |# Unhandled error)/m;

/** Bun prints one header per file in a batch. Keep the whole batch as context for a
 * process error with no test name. Only the exit code and the preload decide success. */
export function failedBatch(files: string[], output: string): string {
  const failed = new Set<string>();
  let active: string | undefined;
  for (const line of stripVTControlCharacters(output).split(/\r?\n/)) {
    if (line.endsWith(':') && files.includes(line.slice(0, -1))) active = line.slice(0, -1);
    if (active && FAILED.test(line)) failed.add(active);
    for (const file of files) {
      if (line.startsWith('[check:reads] ' + file + ' matched 0 tests.')) failed.add(file);
    }
  }
  return failed.size ? [...failed].join(', ') : 'batch (' + files.join(', ') + ')';
}

export interface Result {
  file: string;
  code: number;
  output: string;
  pass: number;
  fail: number;
  expects: number;
  ms: number;
  unmatched?: boolean;
}

interface Stamp {
  ino: number;
  mtime: number;
  ctime: number;
  size: number;
  /** When the content was read. */
  read: number;
  hash: string;
}

/** File times can be this coarse on some file systems. */
const TIME_STEP_MS = 1000;

const MISSING = 'missing';
/** A file whose inputs change during each of these runs is reported, not run forever. */
const MAX_STALE_RUNS = 3;

/** Content fingerprints, checked by size and time first. */
export class Fingerprints {
  private readonly stamps = new Map<string, Stamp>();
  constructor(private readonly root: string) {}

  /** Forget a file, or every file below a directory. */
  forget(path: string) {
    this.stamps.delete(path);
    const below = path + '/';
    for (const name of this.stamps.keys()) if (name.startsWith(below)) this.stamps.delete(name);
  }

  /**
   * `fresh` reads the content again unless its change time is older than the last read.
   * Every write changes the change time, and no tool can set it, so the stamp then proves
   * that the content is the same, even where file times are coarse.
   */
  of(path: string, fresh = false): string {
    const full = resolve(this.root, path);
    let stat;
    try {
      stat = statSync(full);
    } catch {
      this.stamps.delete(path);
      return MISSING;
    }
    const known = this.stamps.get(path);
    if (
      known &&
      known.ino === stat.ino &&
      known.mtime === stat.mtimeMs &&
      known.ctime === stat.ctimeMs &&
      known.size === stat.size &&
      (!fresh || known.ctime < known.read - TIME_STEP_MS)
    )
      return known.hash;
    const read = Date.now();
    let hash: string;
    try {
      hash = Bun.hash(readFileSync(full)).toString(36);
    } catch {
      return MISSING;
    }
    this.stamps.set(path, {
      ino: stat.ino,
      mtime: stat.mtimeMs,
      ctime: stat.ctimeMs,
      size: stat.size,
      read,
      hash,
    });
    return hash;
  }

  modifiedSince(path: string, time: number) {
    try {
      return statSync(resolve(this.root, path)).mtimeMs >= time;
    } catch {
      return true;
    }
  }
}

export function counts(output: string) {
  const plain = stripVTControlCharacters(output);
  const number = (pattern: RegExp) => Number(pattern.exec(plain)?.[1] ?? 0);
  return {
    pass: number(/^\s*(\d+) pass\b/m),
    fail: number(/^\s*(\d+) fail\b/m),
    expects: number(/^\s*(\d+) expect\(\) calls?\b/m),
  };
}

interface Running {
  child: ChildRun;
  inputs: Map<string, string>;
  started: number;
  stopped: boolean;
  /** Stderr so far, and how much of it is already shown. */
  stderr: string;
  shown: number;
}

export interface Options {
  root: string;
  files: string[];
  jobs: number;
  launch: Launch;
  /** Batches keyed by their first file. Files outside a batch run separately. */
  batches?: ReadonlyMap<string, string[]>;
  graph?: ImportGraph;
  fingerprints?: Fingerprints;
  report?: (text: string, stream: Stream) => void;
  /** False when the machine has no room for another process. One process can always run. */
  canStart?: () => boolean;
  narrowed?: boolean;
  /** Install watches before taking a snapshot, including modules discovered at runtime. */
  observe?: (inputs: Iterable<string>) => void;
}

/** How often a full pool checks `canStart` again. */
const RETRY_MS = 500;

export class CheckRunner {
  readonly graph: ImportGraph;
  readonly fingerprints: Fingerprints;
  readonly results = new Map<string, Result & { inputs: Map<string, string> }>();
  private readonly running = new Map<string, Running>();
  /** Stopped processes that have not exited yet. They still hold a job. */
  private readonly stopping = new Set<Running>();
  private retry: ReturnType<typeof setTimeout> | undefined;
  /** The process whose stderr streams now. */
  private streaming: Running | undefined;
  private readonly queue = new Set<string>();
  private readonly loaded = new Map<string, Set<string>>();
  private readonly durations = new Map<string, number>();
  private readonly staleRuns = new Map<string, number>();
  private readonly unstable = new Set<string>();
  private waiters: (() => void)[] = [];
  /** Files that finished with a current result. */
  completed = 0;
  readonly report: (text: string, stream: Stream) => void;

  /** Each name schedules one process, including any files in its batch. */
  readonly files: string[];

  constructor(private readonly options: Options) {
    const grouped = new Set(
      [...(options.batches?.values() ?? [])].flatMap((members) => members.slice(1))
    );
    this.files = options.files.filter((file) => !grouped.has(file));
    this.graph = options.graph ?? new ImportGraph(options.root);
    this.fingerprints = options.fingerprints ?? new Fingerprints(options.root);
    this.report = options.report ?? ((text, stream) => process[stream].write(text));
  }

  members(file: string) {
    return this.options.batches?.get(file) ?? [file];
  }

  /** The repository files that the next run of `file` depends on. */
  inputs(file: string) {
    const files = new Set<string>();
    for (const member of this.members(file)) {
      for (const path of this.graph.closure(member)) files.add(path);
    }
    for (const path of this.loaded.get(file) ?? []) files.add(path);
    return files;
  }

  /** Queue files to run. A running process for one of them stops first. */
  schedule(files: Iterable<string>) {
    for (const file of files) {
      const run = this.running.get(file);
      if (run) this.stop(file, run);
      this.staleRuns.delete(file);
      this.unstable.delete(file);
      this.queue.add(file);
    }
    this.pump();
  }

  /**
   * Find the files that changed paths affect. Each path is repository-relative.
   * Returns the files that must run again, without running them.
   */
  affected(paths: Iterable<string>) {
    const changed = [...new Set(paths)];
    for (const path of changed) {
      this.graph.forget(path);
      this.fingerprints.forget(path);
    }
    if (changed.some((path) => RUN_EVERYTHING.some((pattern) => pattern.test(path))))
      return [...this.files];
    // A new file can satisfy an import that did not resolve. A moved directory can do the
    // same without an event for each file in it.
    const before = new Map(this.files.map((file) => [file, this.inputs(file)]));
    const all = new Set([...before.values()].flatMap((inputs) => [...inputs]));
    const resolved = new Set(this.graph.resolvedSince(all));
    const affected: string[] = [];
    for (const file of this.files) {
      const inputs = before.get(file)!;
      if ([...inputs].some((path) => resolved.has(path))) {
        affected.push(file);
        continue;
      }
      const seen = this.running.get(file)?.inputs ?? this.results.get(file)?.inputs;
      const known = new Set([...inputs, ...(seen?.keys() ?? [])]);
      const hit = changed.some((path) => {
        // A path can name a file or a directory that moved or went away. Compare each input
        // at or below it.
        const below = path + '/';
        for (const input of known) {
          if (input !== path && !input.startsWith(below)) continue;
          // A module that left the graph still changes the result.
          if (!seen || !inputs.has(input)) return true;
          if (seen.get(input) !== this.fingerprints.of(input)) return true;
        }
        return this.graph.unknownReaders(inputs).length > 0;
      });
      if (hit) affected.push(file);
    }
    return affected;
  }

  /** Stop every process and clear the queue. */
  close() {
    this.queue.clear();
    clearTimeout(this.retry);
    for (const [file, run] of this.running) this.stop(file, run);
  }

  /** Resolves when nothing runs, nothing stops, and nothing waits. */
  idle() {
    if (this.isIdle()) return Promise.resolve();
    return new Promise<void>((done) => this.waiters.push(done));
  }

  private isIdle() {
    return !this.running.size && !this.stopping.size && !this.queue.size;
  }

  private stop(file: string, run: Running) {
    run.stopped = true;
    if (this.streaming === run) {
      this.streaming = undefined;
      this.report(`[check:reads] Stopped ${file}. The failure above is not current.\n`, 'stderr');
    }
    run.child.kill();
    this.running.delete(file);
    this.stopping.add(run);
  }

  private snapshot(file: string) {
    const inputs = new Map<string, string>();
    const paths = this.inputs(file);
    this.options.observe?.(paths);
    for (const path of paths) inputs.set(path, this.fingerprints.of(path));
    return inputs;
  }

  private pump() {
    const order = [...this.queue].sort(
      (a, b) => (this.durations.get(b) ?? 0) - (this.durations.get(a) ?? 0)
    );
    for (const file of order) {
      const busy = this.running.size + this.stopping.size;
      if (busy >= this.options.jobs) break;
      if (busy && this.options.canStart && !this.options.canStart()) {
        clearTimeout(this.retry);
        this.retry = setTimeout(() => this.pump(), RETRY_MS);
        break;
      }
      this.queue.delete(file);
      this.start(file);
    }
    if (this.isIdle()) {
      const waiters = this.waiters;
      this.waiters = [];
      for (const done of waiters) done();
    }
  }

  private start(file: string) {
    const started = Date.now();
    const inputs = this.snapshot(file);
    const run = { inputs, started, stopped: false, stderr: '', shown: 0 } as Running;
    run.child = this.options.launch(file, (chunk) => this.stream(file, run, chunk));
    this.running.set(file, run);
    run.child.done.then(
      (exit) => this.finish(file, run, exit),
      (error) =>
        this.finish(file, run, { code: 1, stdout: '', stderr: String(error) + '\n', loaded: [] })
    );
  }

  /** Show a failure as soon as Bun writes it, while the rest of the file still runs. */
  private stream(file: string, run: Running, chunk: string) {
    if (run.stopped) return;
    run.stderr += chunk;
    if (!this.streaming) {
      if (!FAILED.test(stripVTControlCharacters(run.stderr))) return;
      this.streaming = run;
      const members = this.members(file);
      const owner = members.length === 1 ? file : failedBatch(members, run.stderr);
      this.report(`[check:reads] ${owner} has a failure. Its run continues.\n`, 'stderr');
    }
    if (this.streaming !== run) return;
    this.report(run.stderr.slice(run.shown), 'stderr');
    run.shown = run.stderr.length;
  }

  private finish(file: string, run: Running, exit: Exit) {
    if (this.streaming === run) this.streaming = undefined;
    if (run.stopped) {
      this.stopping.delete(run);
      this.pump();
      return;
    }
    this.running.delete(file);
    const ms = Date.now() - run.started;
    this.durations.set(file, ms);
    const extra = new Set(this.loaded.get(file));
    for (const path of exit.loaded) {
      // Bun lists built-in modules by name. Only absolute repository paths are inputs.
      if (!isAbsolute(path)) continue;
      const name = repoPath(this.options.root, path);
      if (name.startsWith('..') || name.split('/').includes('node_modules')) continue;
      if (!run.inputs.has(name)) extra.add(name);
    }
    this.options.observe?.(extra);
    this.loaded.set(file, extra);
    // Read every input again. A modified input makes this result stale.
    let stale = [...run.inputs].find(
      ([path, hash]) => this.fingerprints.of(path, true) !== hash
    )?.[0];
    // A module that did not resolve at the start can exist now.
    stale ??= this.graph.resolvedSince(run.inputs.keys())[0];
    for (const path of extra) {
      if (run.inputs.has(path)) continue;
      if (this.fingerprints.modifiedSince(path, run.started)) stale ??= path;
      run.inputs.set(path, this.fingerprints.of(path));
    }
    if (stale) {
      const count = (this.staleRuns.get(file) ?? 0) + 1;
      this.staleRuns.set(file, count);
      if (count < MAX_STALE_RUNS) {
        this.results.delete(file);
        this.report(
          `[check:reads] ${stale} changed while ${file} ran. Running it again.\n`,
          'stdout'
        );
        this.queue.add(file);
        this.pump();
        return;
      }
      this.unstable.add(file);
    } else {
      this.staleRuns.delete(file);
      this.unstable.delete(file);
    }
    this.completed += this.members(file).length;
    const output = exit.stdout + exit.stderr;
    const result = { file, code: exit.code, output, ms, ...counts(exit.stderr || exit.stdout) };
    // Bun applies the last -t to the whole test set. Accept a file with
    // no matches only when another file matches that user filter.
    const unmatched =
      this.options.narrowed &&
      exit.code === 1 &&
      !result.pass &&
      !result.fail &&
      /^error: regex .* matched 0 tests\. Searched 1 file /m.test(
        stripVTControlCharacters(exit.stderr)
      );
    this.results.set(file, { ...result, unmatched, inputs: run.inputs });
    if (unmatched) {
      this.pump();
      return;
    }
    const line = (text: string) => (!text || text.endsWith('\n') ? text : text + '\n');
    this.report(line(exit.stdout), 'stdout');
    if (!run.shown && this.members(file).length === 1)
      this.report('[check:reads] ' + file + '\n', 'stderr');
    // Only the part that the stream did not show. The launcher keeps the complete stderr.
    this.report(line(run.shown ? exit.stderr.slice(run.shown) : exit.stderr), 'stderr');
    this.pump();
  }

  /** One line for the current results of every file. */
  summary(ran: number, ms: number) {
    let pass = 0;
    let fail = 0;
    let expects = 0;
    const missing: string[] = [];
    const failed: string[] = [];
    let unmatched = 0;
    for (const file of this.files) {
      const result = this.results.get(file);
      if (!result || this.unstable.has(file) || this.queue.has(file) || this.running.has(file)) {
        missing.push(...this.members(file));
        continue;
      }
      pass += result.pass;
      fail += result.fail;
      expects += result.expects;
      if (result.unmatched) unmatched++;
      else if (result.code !== 0) {
        const members = this.members(file);
        failed.push(members.length === 1 ? file : failedBatch(members, result.output));
      }
    }
    const current = this.options.files.length - missing.length;
    const none = unmatched === this.files.length;
    const ok = !missing.length && !failed.length && !none;
    const lines = [
      `[check:reads] ${ok ? 'PASS' : 'FAIL'}: ${current} of ${this.options.files.length} files current. ` +
        `${pass} pass, ${fail} fail, ${expects} expect() calls. ` +
        `Ran ${ran} file${ran === 1 ? '' : 's'} in ${(ms / 1000).toFixed(2)} s.`,
    ];
    if (none) lines.push('[check:reads] The filter matched 0 tests.');
    for (const file of failed) lines.push(`[check:reads] failed: ${file}`);
    for (const file of missing) lines.push(`[check:reads] not current: ${file}`);
    // A failure goes to stderr with the failed tests, for callers that pipe stdout.
    return { ok, text: lines.join('\n') + '\n', stream: (ok ? 'stdout' : 'stderr') as Stream };
  }
}
