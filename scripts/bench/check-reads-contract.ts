// The launch contract of `check:reads`. Bun expands a package script once, when it starts the
// runner, and the runner keeps the modules that it loaded at that time. A later edit to the
// script or to those modules cannot change the running process. Its result would then answer
// a different question than the current checkout asks, so the runner fails and prints the
// exact command that starts it again. It never runs the updated script text itself.
import { readFileSync } from 'node:fs';
import { isAbsolute, resolve } from 'node:path';
import { repoPath } from './check-reads-graph.ts';

export interface ContractChange {
  reason: string;
  /** True when only a new process can use the change. False while the file cannot be read. */
  fatal: boolean;
}

export interface LaunchContract {
  /** Repository paths whose change can break the contract. */
  readonly paths: ReadonlySet<string>;
  /** The command that starts the runner again with the same arguments from the user. */
  readonly restart: string;
  /** Set when the restart command cannot name the arguments that the user added. */
  readonly restartNote?: string;
  check(): ContractChange | undefined;
}

const UNQUOTED = /[|&;<>()$`*?[\]#~{}]/;

/**
 * Split a script into words as a POSIX shell does, for plain words and quotes only.
 * Returns undefined for any other shell syntax, so a caller never guesses at the arguments.
 */
export function splitWords(script: string): string[] | undefined {
  const words: string[] = [];
  let word: string | undefined;
  for (let index = 0; index < script.length; index++) {
    const char = script[index]!;
    if (/\s/.test(char)) {
      if (word !== undefined) words.push(word);
      word = undefined;
    } else if (char === "'") {
      const end = script.indexOf("'", index + 1);
      if (end < 0) return undefined;
      word = (word ?? '') + script.slice(index + 1, end);
      index = end;
    } else if (char === '"') {
      word ??= '';
      for (index++; index < script.length && script[index] !== '"'; index++) {
        const inner = script[index]!;
        if (inner === '$' || inner === '`') return undefined;
        if (inner === '\\' && /["\\$`]/.test(script[index + 1] ?? '')) index++;
        word += script[index];
      }
      if (index >= script.length) return undefined;
    } else if (char === '\\') {
      if (index + 1 >= script.length) return undefined;
      word = (word ?? '') + script[++index];
    } else if (UNQUOTED.test(char)) {
      return undefined;
    } else word = (word ?? '') + char;
  }
  if (word !== undefined) words.push(word);
  return words;
}

/** Quote a word for a POSIX shell. */
export function quote(word: string) {
  return /^[\w@%+=:,./-]+$/.test(word) ? word : "'" + word.replaceAll("'", "'\\''") + "'";
}

/**
 * A word that names the runner, with either path separator. Bun also resolves the name
 * without its extension, as in `bun scripts/bench/check-reads`.
 */
const RUNNER = /(^|[\\/])check-reads(\.[cm]?[jt]s)?$/;
/**
 * Script text that names the runner anywhere, also in shell syntax that `splitWords` refuses,
 * such as `true && bun scripts/bench/check-reads.ts`, or with Windows path separators.
 */
const NAMES_RUNNER = /(^|[^\w.-])check-reads(\.[cm]?[jt]s)?(?![\w.-])/;

/** The words after the runner in `script`, if they start `argv`. */
function ownWords(script: string, argv: readonly string[]) {
  const words = splitWords(script);
  const start = words?.findIndex((word) => RUNNER.test(word)) ?? -1;
  if (!words || start < 0) return undefined;
  const own = words.slice(start + 1);
  return own.some((word, index) => argv[index] !== word) ? undefined : own;
}

/** The words that the user added after the package script, or undefined if unknown. */
export function addedArguments(script: string, argv: readonly string[]) {
  // A POSIX shell reads `scripts\bench\check-reads.ts` as one word without separators. A
  // Windows script means separators, so try them as such. The words must still start `argv`.
  const own =
    ownWords(script, argv) ??
    (script.includes('\\') ? ownWords(script.replaceAll('\\', '/'), argv) : undefined);
  return own && argv.slice(own.length);
}

/** The content hash of a file, or undefined while it cannot be read. */
function hash(path: string) {
  try {
    return Bun.hash(readFileSync(path)).toString(36);
  } catch {
    return undefined;
  }
}

export interface ContractOptions {
  root: string;
  /** The runner's own arguments, without the Bun executable and the script path. */
  argv: readonly string[];
  env: Readonly<Record<string, string | undefined>>;
  /**
   * Absolute paths of the modules that the runner loaded, its entry module included. Bun 1.4
   * leaves the entry module out of `require.cache`. Paths outside `root` are ignored.
   */
  modules: Iterable<string>;
}

/**
 * Record the contract now. A package script binds only when it starts this runner. A direct
 * `bun scripts/bench/check-reads.ts` call keeps its own arguments, so its package file is free.
 */
export function launchContract({ root, argv, env, modules }: ContractOptions): LaunchContract {
  const files = new Map<string, string | undefined>();
  for (const path of modules) {
    if (!isAbsolute(path)) continue;
    const name = repoPath(root, path);
    if (name.startsWith('..') || name.split('/').includes('node_modules')) continue;
    files.set(name, hash(path));
  }
  const event = env.npm_lifecycle_event;
  const script = env.npm_lifecycle_script;
  // A script that names the runner binds, whatever its shell syntax. A script that reaches the
  // runner only through another program does not.
  const bound = Boolean(
    event &&
    script &&
    (NAMES_RUNNER.test(script) || splitWords(script)?.some((word) => RUNNER.test(word)))
  );
  const packageFile = resolve(root, env.npm_package_json ?? 'package.json');
  const packageName = repoPath(root, packageFile);
  const added = bound ? addedArguments(script!, argv) : undefined;
  // The restart line holds only a command, so a user can copy all of it.
  const restart = bound
    ? ['bun', 'run', event!, ...(added ?? [])].map(quote).join(' ')
    : ['bun', 'scripts/bench/check-reads.ts', ...argv].map(quote).join(' ');
  const restartNote =
    bound && !added ? 'Add the arguments that you gave after the script name.' : undefined;
  const paths = new Set(files.keys());
  if (bound) paths.add(packageName);
  /** The package script check. Only the launching script binds. */
  const checkScript = (): ContractChange | undefined => {
    let current: unknown;
    try {
      current = (JSON.parse(readFileSync(packageFile, 'utf8')) as { scripts?: unknown }).scripts;
    } catch {
      return { reason: `${packageName} cannot be read as JSON.`, fatal: false };
    }
    const text =
      current && typeof current === 'object'
        ? Object.getOwnPropertyDescriptor(current, event!)?.value
        : undefined;
    if (text === script) return undefined;
    return {
      reason: `The ${event} script in ${packageName} changed. The runner still uses the old script.`,
      fatal: true,
    };
  };
  return {
    paths,
    restart,
    ...(restartNote ? { restartNote } : {}),
    check() {
      // A file that cannot be read can come back with the same text. A changed file cannot,
      // so check every file and report a fatal change first.
      let pending: ContractChange | undefined;
      for (const [name, before] of files) {
        const now = hash(resolve(root, name));
        if (now === before) continue;
        // An editor can remove a file before it writes the same text again.
        if (now === undefined) pending ??= { reason: `${name} cannot be read.`, fatal: false };
        else return { reason: `${name} changed. The runner still uses its old code.`, fatal: true };
      }
      // Other package fields only rerun the checks that read them.
      const change = bound ? checkScript() : undefined;
      return change?.fatal ? change : (pending ?? change);
    },
  };
}
