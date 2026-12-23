// The inputs of each check file, for `check:reads` reruns.
//
// The resolver and import scanner use the same workspace and tsconfig mappings as `bun test`.
// They follow each module that a check loads. Type-only imports do not run.
// A configuration change reruns every check. A check with an unreviewed file reader
// runs on every change. The graph keeps unresolved imports. The watcher reruns the importer
// when the missing module appears. A file change can affect which module a
// resolved import names, such as `helper.ts` next to `helper.js`. See `shadowed`.
import { existsSync, readdirSync, readFileSync, realpathSync, statSync } from 'node:fs';
import { basename, dirname, posix, relative, resolve, sep } from 'node:path';

/** Every check file loads these first. See bunfig.toml. */
export const PRELOADS = ['scripts/test/preload-dom.ts', 'packages/vue/test/bun-plugin-jsx.ts'];

/** Changes that the import graph cannot see. Any of these reruns every check file. */
const RUN_EVERYTHING = [
  // The resolver caches each package file. Its `main` or `exports` can change
  // which module a directory or package name loads.
  /(^|\/)package\.json$/,
  /^bun\.lock$/,
  /^bunfig\.toml$/,
  /^\.bun-version$/,
  /(^|\/)tsconfig[^/]*\.json$/,
];

export function changesConfiguration(paths: Iterable<string>) {
  return [...paths].some((path) => RUN_EVERYTHING.some((pattern) => pattern.test(path)));
}

/** The configuration files that can change which modules the imports in `inputs` load. */
export function resolverConfiguration(inputs: Iterable<string>) {
  const dirs = new Set(['.']);
  for (const path of inputs)
    for (let dir = posix.dirname(path); !dirs.has(dir); dir = posix.dirname(dir)) dirs.add(dir);
  return [...dirs].flatMap((dir) =>
    ['package.json', 'tsconfig.json'].map((name) => posix.join(dir, name))
  );
}

/**
 * These modules can read files through imports or runtime APIs.
 * Each entry lists the files that the module reads. Any other potential file reader
 * makes its check run on every change.
 */
export const KNOWN_READERS: Record<string, string> = {
  // The plugin reads a module that the import graph already tracks.
  'packages/vue/test/bun-plugin-jsx.ts': 'loaded modules',
  // The helper reads adapter sources that the import graph already tracks.
  'packages/vue/test/helpers/action-location.ts': 'executed adapter sources',
  // Reads the report that the same check process writes.
  'scripts/bench/action-triage.ts': 'its own output',
  // The recorder test reads only the callers it writes in its temporary directory.
  'scripts/bench/action-selectors.test.ts': 'its own evidence',
  // `readWork` reads a report for the CI comment. The checks call only `validMeasurement`.
  'scripts/bench/action-report-comment.mjs': 'a work report that the CI comment names',
  // The runner preloads it into each check process. It writes the list of loaded modules. For
  // the registry check, it also reads each module to record the content that the process loads.
  'scripts/bench/check-reads-loaded.ts': 'loaded modules',
  // These append evidence for `bench:actions` with `appendFileSync`. They read nothing.
  'scripts/bench/action-evidence.ts': 'nothing',
  'scripts/bench/action-pages.ts': 'nothing',
  'scripts/bench/action-save-scans.ts': 'nothing',
  'scripts/bench/action-work.test.ts': 'nothing',
};

// The list and table recorder locates selector calls in the adapter's editor sources.
// A new caller can change its answer even if the check never imports the caller.
const MENU_READER = 'scripts/bench/action-list-table-case.ts';
const MENU_SOURCES = [
  ['packages/react/test/action-list-table.test.tsx', 'packages/react/src/editor'],
  ['packages/vue/test/action-list-table.test.ts', 'packages/vue/src/editor'],
] as const;

/** This check loads each registered owner and looks for each registered test. */
export const REGISTRY_CHECK = 'scripts/bench/read-registry.test.ts';
export const REGISTRY = 'scripts/bench/read-registry.ts';
/** Reads the registered files. The graph adds those files to `REGISTRY_CHECK` only. */
const REGISTRY_READER = 'scripts/bench/read-registry-check.ts';
/** An owner, such as `layout/a.ts#read`, or a test, such as `layout/__tests__/a.test.ts`. */
const REGISTERED = /['"`]([\w./-]+\.ts)(#[\w$]+)?['"`]/g;

/** Built-in modules that can read files or run a program that reads them, such as `git show`. */
const FILE_MODULES = /^(node:)?(fs|fs\/promises|child_process)$/;
/** These global APIs can read files or run programs without an import. */
const BUN_READS = /\bBun\s*\.\s*(file|Glob|spawn|spawnSync|\$|build|mmap)(?![\w$])|\bnew Glob\s*\(/;
const CODE = /\.(ts|tsx|mts|cts|js|jsx|mjs|cjs)$/;

const transpilers = {
  ts: new Bun.Transpiler({ loader: 'ts' }),
  tsx: new Bun.Transpiler({ loader: 'tsx' }),
  js: new Bun.Transpiler({ loader: 'jsx' }),
};

function transpiler(path: string) {
  if (/\.[jt]sx$/.test(path)) return /\.tsx$/.test(path) ? transpilers.tsx : transpilers.js;
  return /\.[cm]?js$/.test(path) ? transpilers.js : transpilers.ts;
}

interface Node {
  imports: string[];
  /** The specifier of each entry in `imports`. */
  specifiers: string[];
  /** The lookup keys of each entry in `imports`, made on first use. See `importKeys`. */
  keys: string[][];
  /** Specifiers that did not resolve when the module was read. */
  unresolved: string[];
  readsFiles: boolean;
}

/** Repository-relative paths with forward slashes. */
export function repoPath(root: string, path: string) {
  return relative(root, path).split(sep).join('/');
}

// A directory can appear after a failed relative import. The resolver can cache the
// failure for './lib' until it checks a file in that directory.
// Use the same resolver for the initial graph and the check at process exit.
function resolveImport(specifier: string, from: string) {
  try {
    return Bun.resolveSync(specifier, from);
  } catch (error) {
    if (
      !specifier.startsWith('.') ||
      specifier.endsWith('/') ||
      !statSync(resolve(from, specifier), { throwIfNoEntry: false })?.isDirectory()
    )
      throw error;
    // Refresh the directory listing, then use the original specifier.
    // The directory can use package.json instead of an index file.
    try {
      Bun.resolveSync(specifier + '/package.json', from);
    } catch {
      // An index-only directory does not require a package file.
    }
    return Bun.resolveSync(specifier, from);
  }
}

/** This missing module forces the resolver to read the directory again. */
const MISS = './.check-reads-no-such-module';

/**
 * The resolver caches directory entries. Adding or deleting a file can leave an old result
 * in the cache. For example, `./helper` can still load `helper.js` after `helper.ts`
 * appears. A failed lookup refreshes the directory entries. This is observed behavior of
 * the pinned runtime, not a documented contract. `check-reads-resolution.test.ts` guards it
 * by comparing the result with a new process.
 */
function refreshDirectory(dir: string, miss = MISS) {
  try {
    Bun.resolveSync(miss, dir);
  } catch {
    // The miss is the purpose.
  }
}

/** True when `path`, or a directory that holds it, is in `paths`. */
export function within(path: string, paths: ReadonlySet<string>) {
  if (paths.has(path)) return true;
  for (let end = path.lastIndexOf('/'); end > 0; end = path.lastIndexOf('/', end - 1))
    if (paths.has(path.slice(0, end))) return true;
  return false;
}

/**
 * A test for `within(path, paths)`. A few paths compare by prefix, which costs no slices. A
 * checkout can change thousands, so more paths look up each directory of `path` instead.
 */
export function withinAny(paths: ReadonlySet<string>): (path: string) => boolean {
  if (paths.size > 8) return (path) => within(path, paths);
  const list = [...paths];
  return (path) => list.some((item) => path === item || path.startsWith(item + '/'));
}

/** The path without its last extension, so `a/b.ts`, `a/b.js` and `a/b` share `a/b`. */
export function stem(path: string) {
  const name = basename(path);
  const dot = name.lastIndexOf('.');
  return dot > 0 ? path.slice(0, path.length - name.length + dot) : path;
}

/** A changed path, with the names that an import can use for it. */
interface Change {
  path: string;
  /** The path as a directory. */
  below: string;
  /** The directory of the path, as a prefix. */
  near: string;
  /** The path without its extension. */
  base: string;
  dir: string;
  index: boolean;
  /** The last part of each relative request that the path can satisfy. */
  names: string[];
}

function prepare(path: string): Change {
  const base = stem(path);
  const dir = dirname(path);
  const index = stem(basename(path)) === 'index';
  const names = [basename(path), basename(base)];
  if (index) names.push(basename(dir));
  return { path, below: path + '/', near: dir === '.' ? '' : dir + '/', base, dir, index, names };
}

const RELATIVE = /^\.\.?(\/|$)/;

/**
 * True when a file or directory at `change` can change the module that an import resolves
 * to. The import named `specifier` from `importer` resolved to `target`. A relative import
 * gives the exact request. Another import, such as a path alias, gives only its target. The
 * test errs toward true: a match only makes the graph resolve the importer again.
 *
 * Limit: a path alias with more than one target, such as `"@/*": ["src/*", "gen/*"]`, can
 * resolve to `gen/a.ts`. A new `src/a.ts` then replaces it, but it is in another directory, so
 * this test and the directory check of a run do not see it. Restart the watcher after such a
 * change. No `tsconfig` file in this repository has an alias with more than one target.
 */
function mayResolveTo(change: Change, importer: string, specifier: string, target: string) {
  const { path, base } = change;
  // Every case below has a target in the directory of the change, or below it.
  if (!target.startsWith(change.near)) return false;
  // A deleted target, or a target inside a moved or deleted directory.
  if (target === path || target.startsWith(change.below)) return true;
  if (specifier.charCodeAt(0) !== 46 /* . */ || !RELATIVE.test(specifier)) {
    // A path alias gives only its target. A file with another extension, or a file next to
    // a directory that holds the target, can replace it.
    return target.startsWith(base) && (stem(target) === base || target.startsWith(base + '/'));
  }
  // Most imports end with another name. Reject them before the path join.
  const last = specifier.slice(specifier.lastIndexOf('/') + 1);
  if (
    last &&
    last !== '.' &&
    last !== '..' &&
    !change.names.includes(last) &&
    !change.names.includes(stem(last))
  )
    return false;
  // `./b` can load `b.ts`, `b.js` or `b/index.ts`, and `./b.js` can load `b.ts`.
  const request = posix.join(dirname(importer), specifier).replace(/\/$/, '');
  return (
    request === path ||
    request === base ||
    stem(request) === base ||
    (change.index && request === change.dir)
  );
}

/**
 * Changed paths, keyed by each name that `mayResolveTo` compares, so each import looks up only
 * the changes that can match it. A checkout can change thousands of paths, and the closures
 * hold thousands of imports. Each lookup returns a superset of the matches, and
 * `mayResolveTo` decides.
 */
class ChangeIndex {
  /** By `path`, by `base` and, for an index file, by `dir`. */
  private readonly keys = new Map<string, Change[]>();

  constructor(changed: readonly string[]) {
    for (const path of changed) {
      const change = prepare(path);
      this.add(change.path, change);
      if (change.base !== change.path) this.add(change.base, change);
      if (change.index) this.add(change.dir, change);
    }
  }

  private add(key: string, change: Change) {
    const list = this.keys.get(key);
    if (list) {
      if (!list.includes(change)) list.push(change);
    } else this.keys.set(key, [change]);
  }

  /** The changes that `keys` name, from `importKeys`. */
  near(keys: readonly string[]): Set<Change> | undefined {
    let found: Set<Change> | undefined;
    for (const key of keys) {
      const list = this.keys.get(key);
      if (!list) continue;
      found ??= new Set();
      for (const change of list) found.add(change);
    }
    return found;
  }
}

/**
 * The names that a change can have and still match an import of `target` with `specifier`
 * from `importer`: the target, a directory that holds it, a file with the stem of either, and
 * the request of a relative import. Each module keeps these, so a lookup costs no path joins.
 */
function importKeys(importer: string, specifier: string, target: string) {
  const keys = [target, stem(target)];
  for (let end = target.lastIndexOf('/'); end > 0; end = target.lastIndexOf('/', end - 1))
    keys.push(target.slice(0, end));
  if (RELATIVE.test(specifier)) {
    const request = posix.join(dirname(importer), specifier).replace(/\/$/, '');
    keys.push(request, stem(request));
  }
  return keys;
}

function sameImports(a: readonly string[], b: readonly string[]) {
  return a.length === b.length && a.every((name, index) => name === b[index]);
}

export class ImportGraph {
  /**
   * Directories that the resolver can hold a listing of, because an import looked there. The
   * resolver also reads each directory above, so this holds those too. See `list`. It also keeps
   * the directory of each event, and only a directory or configuration change scans it.
   */
  private readonly listed = new Set<string>();
  /**
   * Directories that an unresolved path alias can name below a moved directory: `gen/in` and
   * `in` for `@/gen/in/x`. Only the configuration knows the directory above them.
   */
  private readonly aliased = new Set<string>();
  /**
   * The packages that the modules in each directory import from the workspace, or cannot
   * resolve yet. The resolver holds a package by its link in `node_modules`, so listing its
   * real directory again is not enough.
   */
  private readonly links = new Map<string, Set<string>>();
  private readonly nodes = new Map<string, Node | null>();
  /** The last result of `closure`. It stays valid while every module keeps its imports. */
  private readonly closures = new Map<string, ReadonlySet<string>>();
  /**
   * The first module forgotten since the last `closure` call, with its earlier imports.
   * `forget` drops the closures when it forgets a second one.
   */
  private saved: { path: string; imports: readonly string[] } | undefined;

  constructor(
    readonly root: string,
    private readonly read = (path: string) => readFileSync(resolve(root, path), 'utf8')
  ) {}

  /** Forget changed, added or deleted files, and every file below a changed directory. */
  forget(paths: ReadonlySet<string>) {
    this.refresh(paths);
    // A configuration change can move any import. Forget every module, so the next closure
    // reads each one again and finds the module that a new process loads.
    if (changesConfiguration(paths)) paths = new Set(this.nodes.keys());
    const inside = withinAny(paths);
    // The registry check loads other owners after an edit to the registry.
    if (inside(REGISTRY)) this.closures.delete(REGISTRY_CHECK);
    for (const [name, node] of this.nodes) {
      if (!inside(name)) continue;
      if (this.saved) this.closures.clear();
      else this.saved = { path: name, imports: node?.imports ?? [] };
      this.nodes.delete(name);
    }
  }

  /**
   * Read the module in `saved` again. Keep every closure if its imports are the same.
   * `forget` already dropped the closures if it forgot a second module.
   */
  private checkClosures() {
    const saved = this.saved;
    if (!saved) return;
    this.saved = undefined;
    // Leave a module that no closure holds until an import names it again.
    if (![...this.closures.values()].some((files) => files.has(saved.path))) return;
    if (!sameImports(this.node(saved.path)?.imports ?? [], saved.imports)) this.closures.clear();
  }

  /**
   * Make the resolver list the directories of `paths` again. An import can name a new file
   * long after its event, when no module in the graph imported it at the time. A
   * directory move can produce a single event, so this also covers each listed directory
   * below it. A configuration change covers every listed directory and every linked package.
   */
  private refresh(paths: ReadonlySet<string>) {
    const everything = changesConfiguration(paths);
    const dirs = new Set<string>();
    // `listed` holds each directory above its entries, so a path that it does not hold has no
    // entry below it. The save of a file scans no directories.
    let scan = everything;
    for (const path of paths) {
      dirs.add(dirname(path));
      const stat = statSync(resolve(this.root, path), { throwIfNoEntry: false });
      if (!stat?.isFile() && this.listed.has(path)) scan = true;
      if (!stat?.isDirectory()) continue;
      dirs.add(path);
      for (const below of this.aliased) dirs.add(posix.join(path, below));
    }
    const inside = everything ? () => true : withinAny(paths);
    if (scan) for (const dir of this.listed) if (inside(dir)) dirs.add(dir);
    // A lookup in a directory also reads the directories above it, with the configuration that
    // they inherit. Refresh those first, and remember them for the next change.
    for (const dir of [...dirs].sort((a, b) => a.length - b.length)) {
      refreshDirectory(resolve(this.root, dir));
      this.list(dir);
    }
    if (!everything) return;
    for (const [dir, names] of this.links)
      for (const name of names) refreshDirectory(resolve(this.root, dir), posix.join(name, MISS));
  }

  private list(dir: string) {
    for (; !this.listed.has(dir); dir = dirname(dir)) this.listed.add(dir);
  }

  /** Record the package that `specifier` names from `dir`. */
  private link(specifier: string, dir: string) {
    const name = specifier.split('/', specifier.startsWith('@') ? 2 : 1).join('/');
    const names = this.links.get(dir);
    if (names) names.add(name);
    else this.links.set(dir, new Set([name]));
  }

  /**
   * Every module that the graph holds. An edit can remove a module from every closure and a
   * later edit can bring it back, so its imports must follow each change in between.
   */
  modules() {
    return [...this.nodes.keys()];
  }

  /**
   * Modules in `files` with an import that resolves now but did not resolve when the module
   * was read. Each one is forgotten, so the next closure follows the new module.
   */
  resolvedSince(files: Iterable<string>) {
    const found: string[] = [];
    for (const path of files) {
      const node = this.nodes.get(path);
      if (!node?.unresolved.length) continue;
      const from = dirname(resolve(this.root, path));
      const resolves = (specifier: string) => {
        try {
          resolveImport(specifier, from);
          return true;
        } catch {
          return false;
        }
      };
      if (!node.unresolved.some(resolves)) continue;
      found.push(path);
      this.nodes.delete(path);
      this.closures.clear();
    }
    return found;
  }

  /**
   * The top-level directories that an unresolved relative import in `files` names, such as
   * `gen` for `../gen/x` from `src/a.ts`. The watcher can then see the module appear in a
   * directory that no input uses yet. A path alias gives no request, so it is not included.
   */
  possibleRelativeImports(files: Iterable<string>) {
    const tops = new Set<string>();
    for (const path of files) {
      const node = this.nodes.get(path);
      if (!node?.unresolved.length) continue;
      for (const specifier of node.unresolved) {
        if (!RELATIVE.test(specifier)) continue;
        const request = posix.join(posix.dirname(path), specifier);
        const slash = request.indexOf('/');
        if (slash > 0) tops.add(request.slice(0, slash));
        // A bare directory request can start resolving when it gains an index file.
        else if (slash < 0 && request !== '.' && request !== '..') tops.add(request);
      }
    }
    return tops;
  }

  /**
   * Modules in `files` whose resolved imports change because the paths in `changed` were
   * added, deleted or moved. Each one is read again, so the next closure follows the module
   * that a new process loads. The test only resolves again the imports that a changed path
   * can satisfy. A save of a file that exists keeps every import, so it costs one scan.
   * Call `forget` first, so the resolver sees the change.
   */
  shadowed(changed: readonly string[], files: Iterable<string>) {
    const candidates = new Set<string>();
    const changes = new ChangeIndex(changed);
    for (const path of files) {
      const node = this.nodes.get(path);
      if (!node) continue;
      for (let index = 0; index < node.imports.length; index++) {
        const target = node.imports[index]!;
        const specifier = node.specifiers[index]!;
        const near = changes.near((node.keys[index] ??= importKeys(path, specifier, target)));
        if (!near) continue;
        for (const change of near) {
          // A save of the target itself keeps the import.
          if (target === change.path && existsSync(resolve(this.root, target))) continue;
          if (!mayResolveTo(change, path, specifier, target)) continue;
          candidates.add(path);
        }
      }
    }
    const found: string[] = [];
    for (const path of candidates) {
      const before = this.nodes.get(path)!;
      this.nodes.delete(path);
      const after = this.node(path);
      if (after && sameImports(after.imports, before.imports)) continue;
      found.push(path);
      this.closures.clear();
    }
    return found;
  }

  /**
   * True when `path` can replace a module in `loaded` that no import in the graph names.
   * The specifier is unknown, so only the target decides.
   */
  mayReplace(path: string, loaded: Iterable<string>, inputs: ReadonlySet<string>) {
    // The resolver adds only module extensions. A moved directory can hold any module.
    if (!CODE.test(path) && !path.endsWith('.json') && /\.[^/]*$/.test(basename(path)))
      return false;
    const change = prepare(path);
    for (const module of loaded) {
      if (module === path || !mayResolveTo(change, module, '', module)) continue;
      if (!this.named(module, inputs)) return true;
    }
    return false;
  }

  /** True when a module in `files` imports `module`. */
  private named(module: string, files: Iterable<string>) {
    for (const path of files) if (this.nodes.get(path)?.imports.includes(module)) return true;
    return false;
  }

  private node(path: string): Node | null {
    if (this.nodes.has(path)) return this.nodes.get(path)!;
    let node: Node | null = null;
    try {
      const text = this.read(path);
      node = { imports: [], specifiers: [], keys: [], unresolved: [], readsFiles: false };
      if (CODE.test(path)) {
        node.readsFiles = BUN_READS.test(text);
        const from = dirname(resolve(this.root, path));
        this.list(dirname(path));
        for (const item of transpiler(path).scanImports(text)) {
          // Any import of these modules counts, whatever names it takes or renames.
          if (FILE_MODULES.test(item.path)) node.readsFiles = true;
          if (item.path === 'bun' || /^(bun|node):/.test(item.path)) continue;
          let target: string;
          try {
            target = realpathSync(resolveImport(item.path, from));
          } catch {
            // The check fails when it loads. The importer reruns when the module appears.
            node.unresolved.push(item.path);
            if (RELATIVE.test(item.path)) {
              const request = posix.join(dirname(path), item.path);
              this.list(request);
            } else {
              // A later event can resolve the package before this module is read again.
              this.link(item.path, dirname(path));
              const parts = dirname(item.path).split('/');
              for (let from = 1; from < parts.length; from++)
                this.aliased.add(parts.slice(from).join('/'));
            }
            continue;
          }
          const name = repoPath(this.root, target);
          if (name.startsWith('..') || name.split('/').includes('node_modules')) continue;
          this.list(dirname(name));
          if (!RELATIVE.test(item.path)) this.link(item.path, dirname(path));
          node.imports.push(name);
          node.specifiers.push(item.path);
        }
      }
    } catch {
      node = null;
    }
    this.nodes.set(path, node);
    return node;
  }

  /** The repository files that `check` loads, with the preloads. */
  closure(check: string): ReadonlySet<string> {
    this.checkClosures();
    const known = this.closures.get(check);
    if (known) return known;
    const files = new Set<string>();
    const stack = [check, ...PRELOADS];
    if (check === REGISTRY_CHECK) stack.push(...this.registered().owners);
    while (stack.length) {
      const path = stack.pop()!;
      if (files.has(path)) continue;
      files.add(path);
      stack.push(...(this.node(path)?.imports ?? []));
    }
    this.closures.set(check, files);
    return files;
  }

  /**
   * The files that the saved registry names. The registry holds each path as one string. Read
   * the saved text, because the source preview can hold an older copy of the module.
   */
  private registered() {
    const owners = new Set<string>();
    const tests = new Set<string>();
    let text = '';
    try {
      text = this.read(REGISTRY);
    } catch {
      // The registry is an input of the check, so the check runs again when it returns.
    }
    for (const [, path, name] of text.matchAll(REGISTERED))
      (name ? owners : tests).add('packages/core/src/' + path);
    return { owners, tests };
  }

  /** Test files that the registry check looks for but does not load. */
  registeredTests(inputs: ReadonlySet<string>) {
    if (!inputs.has(REGISTRY_CHECK)) return [];
    return [...this.registered().tests].filter((path) => !inputs.has(path));
  }

  /** Source files that a menu check reads without importing them. */
  *menuSources(inputs: Pick<ReadonlySet<string>, 'has'>, changed?: readonly string[]) {
    if (!inputs.has(MENU_READER)) return;
    for (const [check, base] of MENU_SOURCES) {
      if (!inputs.has(check)) continue;
      // A file event can also name an ancestor that moved or disappeared.
      if (
        changed &&
        !changed.some(
          (path) => path === base || path.startsWith(base + '/') || base.startsWith(path + '/')
        )
      )
        continue;
      const dir = resolve(this.root, base);
      if (!existsSync(dir)) continue;
      for (const file of readdirSync(dir, { recursive: true, encoding: 'utf8' })) {
        if (/\.tsx?$/.test(file)) yield base + '/' + file.replaceAll('\\', '/');
      }
    }
  }

  /** Modules in `files` that read files at runtime and are not reviewed. */
  unknownReaders(files: Iterable<string>) {
    const inputs = [...files];
    return inputs.filter((path) => {
      if (!this.node(path)?.readsFiles || KNOWN_READERS[path]) return false;
      // Another check can pass its own entries, and the graph does not know those files.
      if (path === REGISTRY_READER) return !inputs.includes(REGISTRY_CHECK);
      // Outside these two checks we do not know which adapter the helper reads.
      if (path === MENU_READER) return !MENU_SOURCES.some(([check]) => inputs.includes(check));
      // The witness reads the editor sources from captured stack frames and imports
      // the handler list. For a factory callback it also reads the registration on
      // the surface, even if the surface is absent from the stack.
      if (path === 'scripts/bench/action-handler-witness.ts') {
        return !inputs.includes('packages/core/src/editor/paginated-surface.ts');
      }
      return true;
    });
  }
}
