// Run each check file or batch in one process. The first file identifies the batch.
// All files in the batch share one result and the same inputs.
//
// A result is current only when every input still has the content that the process saw.
// The runner records the inputs before it starts a process and compares them again when the
// process exits. A changed input makes the result stale, and the file runs again. An edit
// during a run stops that run. Watch events only start reruns sooner.
//
// Each process writes test results and failures to stderr. A caller that redirects
// stdout still sees every failure. The first process to report a failure streams
// stderr immediately. Other processes wait until they exit to print their output.
// This keeps the output from different processes separate.
import { readFileSync, statSync } from 'node:fs';
import { stripVTControlCharacters } from 'node:util';
import { isAbsolute, posix, resolve } from 'node:path';
import { Directories, inputDirectories, type Listing } from './check-reads-dirs.ts';
import {
  changesConfiguration,
  ImportGraph,
  REGISTRY,
  REGISTRY_CHECK,
  repoPath,
  resolverConfiguration,
  stem,
  withinAny,
} from './check-reads-graph.ts';

export interface Exit {
  code: number;
  stdout: string;
  stderr: string;
  loaded: string[];
  /**
   * The fingerprint of each module that the process loaded, and of each registered test that it
   * found, by absolute path. Only for the registry check.
   */
  sources?: Readonly<Record<string, string>>;
}

export interface ChildRun {
  done: Promise<Exit>;
  kill(): void;
}

export type Stream = 'stdout' | 'stderr';

/** `stderr` receives each chunk of the process's stderr as it arrives. */
export type Launch = (file: string, stderr: (chunk: string) => void) => ChildRun;

/** These prefixes mark failed tests and errors outside tests. */
const FAILED = /^(\(fail\) |✗ |# Unhandled error)/m;

/** Each file has a header. Report the batch if no header identifies the failure.
 * Only the exit code and the preload determine success. */
export function failedBatch(files: string[], output: string): string {
  const failed = new Set<string>();
  let active: string | undefined;
  for (const line of stripVTControlCharacters(output).split(/\r?\n/)) {
    if (line.endsWith(':') && files.includes(line.slice(0, -1))) active = line.slice(0, -1);
    if (active && FAILED.test(line)) failed.add(active);
    for (const file of files) {
      const name = '[check:reads] ' + file;
      if (!line.startsWith(name)) continue;
      if (/^( matched 0 tests\.|(:\d+)? did not run )/.test(line.slice(name.length)))
        failed.add(file);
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
/** The fingerprint of a file that only has to exist. */
const PRESENT = 'present';
/** The registry check passed, but its process did not report the source that it loaded. */
const NO_RECORD = 'no record';
/** A file whose inputs change during each of these runs is reported, not run forever. */
const MAX_STALE_RUNS = 3;

/** Content fingerprints, checked by size and time first. */
export class Fingerprints {
  private readonly stamps = new Map<string, Stamp>();
  constructor(private readonly root: string) {}

  /** Forget files, and every file below a directory in `paths`. */
  forget(paths: ReadonlySet<string>) {
    const inside = withinAny(paths);
    for (const name of this.stamps.keys()) if (inside(name)) this.stamps.delete(name);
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

  /** Record only whether a file exists, when its content cannot change the result. */
  presence(path: string) {
    return this.of(path) === MISSING ? MISSING : PRESENT;
  }

  /** True when `path` still has the `recorded` fingerprint. */
  matches(path: string, recorded: string | undefined, fresh = false) {
    const now = this.of(path, fresh);
    return recorded === PRESENT ? now !== MISSING : now === recorded;
  }

  /** Changes when a file is written, moved or replaced, even with the same content. See `of`. */
  version(path: string) {
    this.of(path);
    const stamp = this.stamps.get(path);
    return stamp && stamp.ino + ':' + stamp.ctime;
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
  /** The entries of the directories that hold the inputs, before the process started. */
  dirs: Map<string, Listing>;
  /**
   * The version of each input and of the configuration that resolves its imports, before the
   * process started. Only for the registry check.
   */
  versions?: Map<string, string | undefined>;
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
  /**
   * Install watches before taking a snapshot, including modules discovered at runtime.
   * `possibleRelativeImports` names the top-level directories of unresolved relative imports.
   */
  observe?: (inputs: Iterable<string>, possibleRelativeImports?: ReadonlySet<string>) => void;
}

/**
 * A module that the graph names in a `touched` directory while the process loaded another
 * module that the same import can load: the same path without its extension, or an index
 * file and a file next to its directory.
 */
function replacedModule(
  inputs: ReadonlySet<string>,
  loaded: ReadonlySet<string>,
  touched: ReadonlySet<string>
) {
  const keys = (path: string) => {
    const dir = posix.dirname(path);
    const index = stem(posix.basename(path)) === 'index';
    return { dir, list: index ? [stem(path), dir] : [stem(path)], index };
  };
  const byKey = new Map<string, string[]>();
  for (const path of loaded) {
    for (const key of keys(path).list) byKey.set(key, [...(byKey.get(key) ?? []), path]);
  }
  for (const path of inputs) {
    if (loaded.has(path)) continue;
    const { dir, list, index } = keys(path);
    if (!touched.has(dir) && !(index && touched.has(posix.dirname(dir)))) continue;
    for (const key of list) {
      const other = byKey.get(key)?.find((module) => module !== path);
      if (other) return path;
    }
  }
  return undefined;
}

/** How often a full pool checks `canStart` again. */
const RETRY_MS = 500;

export class CheckRunner {
  readonly graph: ImportGraph;
  readonly fingerprints: Fingerprints;
  private readonly directories: Directories;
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
    this.directories = new Directories(options.root);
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
    const changedSet = new Set(changed);
    const inside = withinAny(changedSet);
    this.graph.forget(changedSet);
    this.fingerprints.forget(changedSet);
    // The graph forgot every module, so each file resolves its imports when it starts.
    if (changesConfiguration(changed)) return [...this.files];
    const { before, moved } = this.resolveAgain(changed);
    const affected: string[] = [];
    for (const file of this.files) {
      const inputs = before.get(file)!;
      if (moved.has(file)) {
        affected.push(file);
        continue;
      }
      const seen = this.running.get(file)?.inputs ?? this.results.get(file)?.inputs;
      const sources = new Set([
        ...this.graph.menuSources(inputs, changed),
        ...this.graph.registeredTests(inputs),
      ]);
      const known = new Set([...inputs, ...sources, ...(seen?.keys() ?? [])]);
      // A path can name a file or a directory that moved or went away. Compare each input
      // at or below a changed path. Each input looks up itself and its directories, so a
      // checkout with thousands of changed paths costs one pass over the inputs.
      const hit =
        changed.length > 0 &&
        ([...known].some((input) => {
          if (!inside(input)) return false;
          // A module that left the graph still changes the result.
          if (!seen || (!inputs.has(input) && !sources.has(input))) return true;
          return !this.fingerprints.matches(input, seen.get(input));
        }) ||
          this.graph.unknownReaders(inputs).length > 0);
      if (hit) affected.push(file);
    }
    return affected;
  }

  /**
   * Resolve again the imports that `changed` paths can satisfy, and update the graph. Returns
   * the inputs of each file before the update, and the files that now load other modules.
   */
  private resolveAgain(changed: readonly string[]) {
    // A new file can satisfy an import that did not resolve. A moved directory can do the
    // same without an event for each file in it.
    const before = new Map(this.files.map((file) => [file, this.inputs(file)]));
    // Include modules that no file loads now. A later edit can import them again.
    const all = this.graph.modules();
    const resolved = new Set(this.graph.resolvedSince(all));
    // A new, deleted or moved file can also replace a module that an import resolved to.
    for (const path of this.graph.shadowed(changed, all)) resolved.add(path);
    const moved = new Set<string>();
    for (const file of this.files) {
      const inputs = before.get(file)!;
      if ([...inputs].some((path) => resolved.has(path))) moved.add(file);
      // A module loaded with a computed specifier has no import to resolve again. Any
      // changed path that can replace it reruns the file.
      const runtime = this.loaded.get(file);
      if (runtime?.size && changed.some((path) => this.graph.mayReplace(path, runtime, inputs)))
        moved.add(file);
    }
    return { before, moved };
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
    for (const source of this.graph.menuSources(paths)) paths.add(source);
    this.options.observe?.(paths, this.graph.possibleRelativeImports(paths));
    const dirs = this.directories.snapshot(inputDirectories(paths));
    for (const path of paths) inputs.set(path, this.fingerprints.of(path));
    for (const path of this.graph.registeredTests(paths))
      inputs.set(path, this.fingerprints.presence(path));
    const versions =
      file === REGISTRY_CHECK
        ? new Map(
            [...inputs.keys(), ...resolverConfiguration(paths)].map((path) => [
              path,
              this.fingerprints.version(path),
            ])
          )
        : undefined;
    return { inputs, dirs, versions };
  }

  private pump() {
    // The registry check is short and names a stale entry, so it starts before the other
    // waiting checks. Active checks may fill the pool.
    const order = [...this.queue].sort(
      (a, b) =>
        Number(b === REGISTRY_CHECK) - Number(a === REGISTRY_CHECK) ||
        (this.durations.get(b) ?? 0) - (this.durations.get(a) ?? 0)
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
    const run = {
      ...this.snapshot(file),
      started,
      stopped: false,
      stderr: '',
      shown: 0,
    } as Running;
    run.child = this.options.launch(file, (chunk) => this.stream(file, run, chunk));
    this.running.set(file, run);
    run.child.done.then(
      (exit) => this.finish(file, run, exit),
      (error) =>
        this.finish(file, run, { code: 1, stdout: '', stderr: String(error) + '\n', loaded: [] })
    );
  }

  /** Show the first failure while the other tests in the file still run. */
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
    const loaded = new Set<string>();
    for (const path of exit.loaded) {
      // The runtime lists built-in modules by name. Track only absolute repository paths.
      if (!isAbsolute(path)) continue;
      const name = repoPath(this.options.root, path);
      if (name.startsWith('..') || name.split('/').includes('node_modules')) continue;
      loaded.add(name);
      if (!run.inputs.has(name)) extra.add(name);
    }
    this.options.observe?.(extra);
    this.loaded.set(file, extra);
    // Read every input again. A modified input makes this result stale.
    let stale = [...run.inputs].find(
      ([path, hash]) => !this.fingerprints.matches(path, hash, true)
    )?.[0];
    // A new caller can be the first file in an unobserved, previously empty directory.
    if (!stale) {
      for (const source of this.graph.menuSources(run.inputs)) {
        if (!run.inputs.has(source)) {
          stale = source;
          break;
        }
      }
    }
    // A module that did not resolve at the start can exist now.
    stale ??= this.graph.resolvedSince(run.inputs.keys())[0];
    for (const path of extra) {
      if (run.inputs.has(path)) continue;
      if (this.fingerprints.modifiedSince(path, run.started)) stale ??= path;
      run.inputs.set(path, this.fingerprints.of(path));
    }
    stale ??= this.movedWhileRunning(file, run, loaded);
    stale ??= this.unconfirmed(run, exit);
    if (stale) {
      const count = (this.staleRuns.get(file) ?? 0) + 1;
      this.staleRuns.set(file, count);
      if (count < MAX_STALE_RUNS) {
        this.results.delete(file);
        const reason =
          stale === NO_RECORD
            ? `Cannot confirm the source that ${file} loaded.`
            : `${stale} changed while ${file} ran.`;
        this.report(`[check:reads] ${reason} Running it again.\n`, 'stdout');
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
    // The last -t filter applies to all files. Accept a file with no matches
    // only when another file matches that filter.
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

  /**
   * A file that the registry check can have used in another state than the saved one, although
   * its content is the same before and after the run. One watch event can report both saves.
   *
   * - A failure can come from a file that was away for a moment.
   * - A pass can come from a correct owner that was restored to a wrong one. The record of the
   *   process shows the state that it used. A file without a record, such as a preload or the
   *   resolver configuration, must stay untouched during the run.
   *
   * This compares the files when the process ends. A later save needs a watch event.
   */
  private unconfirmed({ inputs, versions }: Running, { code, sources }: Exit) {
    const used = new Map(
      Object.entries((code === 0 && sources) || {}).map(([path, state]) => [
        repoPath(this.options.root, path),
        state,
      ])
    );
    const touched = [...(versions ?? [])].find(
      ([path, version]) =>
        (code !== 0 || (sources && !used.has(path) && inputs.get(path) !== PRESENT)) &&
        this.fingerprints.version(path) !== version
    )?.[0];
    if (touched || code !== 0 || !sources) return touched;
    // The check always loads the registry, so a record without it is not complete.
    if (!used.has(REGISTRY)) return NO_RECORD;
    return [...used].find(([path, state]) => !this.fingerprints.matches(path, state, true))?.[0];
  }

  /**
   * A path whose addition, deletion or move during the run can change a module that the
   * process loaded. The watch event for it can arrive later or never, so the result must not
   * wait for it. Other files that it affects run again too, unless they already run or wait.
   */
  private movedWhileRunning(file: string, run: Running, loaded: ReadonlySet<string>) {
    const { paths, touched } = this.directories.changes(run.dirs);
    if (!touched.size) return undefined;
    let stale: string | undefined;
    if (paths.length) {
      const changed = new Set(paths);
      this.graph.forget(changed);
      this.fingerprints.forget(changed);
      const everything = paths.find((path) => changesConfiguration([path]));
      const { moved } = this.resolveAgain(paths);
      const others = everything ? this.files : [...moved];
      if (everything) stale = everything;
      else if (others.includes(file)) {
        // Name a path that shares its name with an input, not a scratch file next to it.
        const names = new Set([...run.inputs.keys()].map((input) => posix.basename(stem(input))));
        stale = paths.find((path) => names.has(posix.basename(stem(path)))) ?? paths[0];
      }
      const idle = others.filter(
        (other) => other !== file && !this.running.has(other) && !this.queue.has(other)
      );
      // Queue them before this run ends, so the runner is not idle in between.
      if (idle.length) this.schedule(idle);
    }
    // Another run can update the graph first. The graph now names a module that this run
    // did not see.
    stale ??= [...this.inputs(file)].find((path) => !run.inputs.has(path));
    // The same entries can hide a file that was added and deleted again during the run. A
    // module that the process loaded is then current only when the graph names it, and not
    // another module with the same name, such as `helper.js` for `helper.ts`.
    if (!stale && loaded.size) stale = replacedModule(this.inputs(file), loaded, touched);
    return stale;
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
