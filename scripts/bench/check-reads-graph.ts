// The inputs of each check file, for `check:reads` reruns.
//
// Bun's own resolver and import scanner follow every module a check file loads, with the
// workspace and tsconfig path mappings that `bun test` uses. Type-only imports do not run,
// so they are not inputs. The selection errs toward running more: a configuration change or
// a module that can read files at runtime reruns the check on any change, unless the module
// is on the reviewed list. An import that does not resolve is kept, so the importer reruns
// when the missing module appears.
import { readFileSync, realpathSync, statSync } from 'node:fs';
import { dirname, relative, resolve, sep } from 'node:path';

/** Every check file loads these first. See bunfig.toml. */
export const PRELOADS = ['scripts/test/preload-dom.ts', 'packages/vue/test/bun-plugin-jsx.ts'];

/** Changes that the import graph cannot see. Any of these reruns every check file. */
export const RUN_EVERYTHING = [
  /^(packages\/[^/]+\/)?package\.json$/,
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
  // The runner preloads it into each check process. It writes the list of loaded modules.
  'scripts/bench/check-reads-loaded.ts': 'nothing',
  // This appends evidence for `bench:actions` with `appendFileSync`. It reads nothing.
  'scripts/bench/action-evidence.ts': 'nothing',
};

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

export class ImportGraph {
  private readonly nodes = new Map<string, Node | null>();

  constructor(
    readonly root: string,
    private readonly read = (path: string) => readFileSync(resolve(root, path), 'utf8')
  ) {}

  /** Forget a changed, added or deleted file, or every file below a directory. */
  forget(path: string) {
    this.nodes.delete(path);
    const below = path + '/';
    for (const name of this.nodes.keys()) if (name.startsWith(below)) this.nodes.delete(name);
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
    }
    return found;
  }

  private node(path: string): Node | null {
    if (this.nodes.has(path)) return this.nodes.get(path)!;
    let node: Node | null = null;
    try {
      const text = this.read(path);
      node = { imports: [], unresolved: [], readsFiles: false };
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

  /** Modules in `files` that read files at runtime and are not reviewed. */
  unknownReaders(files: Iterable<string>) {
    return [...files].filter((path) => this.node(path)?.readsFiles && !KNOWN_READERS[path]);
  }
}
