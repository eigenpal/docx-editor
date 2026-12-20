// The inputs of each check file, for `check:reads` reruns.
//
// Bun's own resolver and import scanner follow every module a check file loads, with the
// workspace and tsconfig path mappings that `bun test` uses. Type-only imports do not run,
// so they are not inputs. The selection errs toward running more: a configuration change or
// a module that can read files at runtime reruns the check on any change, unless the module
// is on the reviewed list. An import that does not resolve is kept, so the importer reruns
// when the missing module appears. A new or deleted file can also change the module that a
// resolved import names, such as `helper.ts` next to `helper.js`. See `shadowed`.
import { existsSync, readdirSync, readFileSync, realpathSync, statSync } from 'node:fs';
import { basename, dirname, posix, relative, resolve, sep } from 'node:path';

/** Every check file loads these first. See bunfig.toml. */
export const PRELOADS = ['scripts/test/preload-dom.ts', 'packages/vue/test/bun-plugin-jsx.ts'];

/** Changes that the import graph cannot see. Any of these reruns every check file. */
export const RUN_EVERYTHING = [
  // Any package file. Its `main` or `exports` can change what a directory or a name loads,
  // and Bun keeps the parsed file.
  /(^|\/)package\.json$/,
  /^bun\.lock$/,
  /^bunfig\.toml$/,
  /^\.bun-version$/,
  /(^|\/)tsconfig[^/]*\.json$/,
];

/**
 * Modules in a check closure that import a file or process module, or use a Bun API that can
 * read files. Each entry names the files that it reads. Any other such module makes its check
 * depend on every change.
 */
export const KNOWN_READERS: Record<string, string> = {
  // Reads the module that Bun loads. That module is in the graph already.
  'packages/vue/test/bun-plugin-jsx.ts': 'loaded modules',
  // Reads Vue editor sources that the check executes. They are in the graph already.
  'packages/vue/test/helpers/action-location.ts': 'executed Vue sources',
  // Reads the report that the same check process writes.
  'scripts/bench/action-triage.ts': 'its own output',
  // The recorder test reads only the callers it writes in its temporary directory.
  'scripts/bench/action-selectors.test.ts': 'its own evidence',
  // `readWork` reads a report for the CI comment. The checks call only `validMeasurement`.
  'scripts/bench/action-report-comment.mjs': 'a work report that the CI comment names',
  // The runner preloads it into each check process. It writes the list of loaded modules.
  'scripts/bench/check-reads-loaded.ts': 'nothing',
  // These append evidence for `bench:actions` with `appendFileSync`. They read nothing.
  'scripts/bench/action-evidence.ts': 'nothing',
  'scripts/bench/action-pages.ts': 'nothing',
  'scripts/bench/action-work.test.ts': 'nothing',
};

// The list and table recorder locates selector calls in the adapter's editor sources.
// A new caller can change its answer even if the check never imports the caller.
const MENU_READER = 'scripts/bench/action-list-table-case.ts';
const MENU_SOURCES = [
  ['packages/react/test/action-list-table.test.tsx', 'packages/react/src/editor'],
  ['packages/vue/test/action-list-table.test.ts', 'packages/vue/src/editor'],
] as const;

/** Built-in modules that can read files or run a program that reads them, such as `git show`. */
const FILE_MODULES = /^(node:)?(fs|fs\/promises|child_process)$/;
/** Bun globals with the same reach. Some Bun APIs need no import. */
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

// A directory can appear after a missing relative import. Bun 1.4 can
// retain the miss for './lib' until it checks a file inside that directory.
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

/** A name that no module uses. Bun reads a directory again after a lookup in it misses. */
const MISS = './.check-reads-no-such-module';

/**
 * Bun 1.4 keeps each directory listing that the resolver reads. A file added to or deleted
 * from that directory does not change the cached result for an import that resolved, so
 * `./helper` keeps `helper.js` after `helper.ts` appears. A missed lookup reads the listing
 * again. `check-reads.test.ts` compares the result with a new process.
 */
function refreshDirectory(dir: string) {
  try {
    Bun.resolveSync(MISS, dir);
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

export class ImportGraph {
  private readonly nodes = new Map<string, Node | null>();

  constructor(
    readonly root: string,
    private readonly read = (path: string) => readFileSync(resolve(root, path), 'utf8')
  ) {}

  /** Forget changed, added or deleted files, and every file below a changed directory. */
  forget(paths: ReadonlySet<string>) {
    const inside = withinAny(paths);
    for (const name of this.nodes.keys()) if (inside(name)) this.nodes.delete(name);
  }

  /**
   * Modules in `files` with an import that resolves now but did not resolve when the module
   * was read. Each one is forgotten, so the next closure follows the new module.
   */
  resolvedSince(files: Iterable<string>, changed: readonly string[] = []) {
    const found: string[] = [];
    let refreshed = false;
    for (const path of files) {
      const node = this.nodes.get(path);
      if (!node?.unresolved.length) continue;
      // Bun keeps the listing of a directory that a failed lookup read. A path alias can
      // name that directory, and `resolveImport` cannot refresh it from the specifier.
      if (!refreshed) {
        refreshed = true;
        const dirs = new Set(changed.flatMap((change) => [change, dirname(change)]));
        for (const dir of dirs) refreshDirectory(resolve(this.root, dir));
      }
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
   */
  shadowed(changed: readonly string[], files: Iterable<string>) {
    const candidates = new Set<string>();
    const directories = new Set<string>();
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
          directories.add(change.dir);
          directories.add(change.path);
          directories.add(dirname(target));
        }
      }
    }
    if (!candidates.size) return [];
    for (const directory of directories) refreshDirectory(resolve(this.root, directory));
    const found: string[] = [];
    for (const path of candidates) {
      const before = this.nodes.get(path)!;
      this.nodes.delete(path);
      const after = this.node(path);
      if (
        !after ||
        after.imports.length !== before.imports.length ||
        after.imports.some((name, index) => name !== before.imports[index])
      )
        found.push(path);
    }
    return found;
  }

  /**
   * True when `path` can replace a module in `loaded` that no import in the graph names.
   * The specifier is unknown, so only the target decides.
   */
  mayReplace(path: string, loaded: Iterable<string>, inputs: ReadonlySet<string>) {
    // Bun adds only module extensions to a request. A moved directory can hold any module.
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
            continue;
          }
          const name = repoPath(this.root, target);
          if (name.startsWith('..') || name.split('/').includes('node_modules')) continue;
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
  closure(check: string) {
    const files = new Set<string>();
    const stack = [check, ...PRELOADS];
    while (stack.length) {
      const path = stack.pop()!;
      if (files.has(path)) continue;
      files.add(path);
      stack.push(...(this.node(path)?.imports ?? []));
    }
    return files;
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
