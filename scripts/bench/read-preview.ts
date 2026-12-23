// Local feedback only. A source location cannot prove that a mounted
// consumer ran or that two calls executed in the same editor action.
import { execFileSync } from 'node:child_process';
import { lstatSync, readFileSync, realpathSync, watch, type FSWatcher } from 'node:fs';
import { relative, resolve, sep } from 'node:path';
import { changedSites, type TopLevelCode } from './action-sites.ts';
import { reads } from './read-registry.ts';

const roots = ['packages/core/src', 'packages/react/src', 'packages/vue/src'];

export function sourcePath(path: string) {
  return (
    roots.some((root) => path.startsWith(root + '/')) &&
    /\.tsx?$/.test(path) &&
    !/(?:^|\/)__tests__\/|\.(test|spec)\.|[\x00-\x1f]|(?:^|\/)\.\.(?:\/|$)/.test(path)
  );
}

interface Owner {
  id: string;
  name: string;
  test: string;
}

// The watcher keeps the registry that it loaded at startup.
const ownersByFile = new Map<string, Owner[]>();
for (const [id, read] of Object.entries(reads)) {
  const [file, name] = read.owner.split('#') as [string, string];
  const path = 'packages/core/src/' + file;
  const owner = { id, name, test: './packages/core/src/' + read.test };
  ownersByFile.set(path, [...(ownersByFile.get(path) ?? []), owner]);
}

/** This check loads each owner, so it accepts a re-export and rejects a missing or private one. */
const CHECK = 'bun test ./scripts/bench/read-registry.test.ts';

// Name the registered test only. A registry entry does not prove that the test
// runs the changed line, or that a caller of the owner has a test.
function ownerLines(
  path: string,
  registered: readonly Owner[],
  before: TopLevelCode,
  after: TopLevelCode
) {
  if (after.damaged) {
    const names = registered.map(({ name }) => name).join(', ');
    return [path + ' has a syntax error. Fix it and save again to check ' + names + '.'];
  }
  if (before.text === after.text) return [];
  return registered.map(({ id, name, test }) => {
    const code = after.declared.get(name);
    const role = name + ', the registered owner of ' + id + '. ';
    // This file cannot show whether another declaration is a function, or whether `export *`
    // finds one. The registry check can.
    if (code === undefined && (after.exported.has(name) || after.exported.has('*')))
      return (
        path +
        (after.exported.has(name) ? ' exports ' : ' can export ') +
        role +
        (after.exported.has(name)
          ? 'Another declaration defines it. '
          : 'Its `export *` does not show whether another file defines it. ') +
        'Run the registry check and its registered test: ' +
        CHECK +
        ' ' +
        test
      );
    if (code === undefined)
      return (
        path +
        (after.text ? ' does not declare ' : ' is deleted or empty and does not declare ') +
        role +
        'Update scripts/bench/read-registry.ts and restart the watcher. ' +
        'Check the entry: ' +
        CHECK
      );
    const change = code === before.declared.get(name) ? ' changed outside ' : ' changed ';
    return path + change + role + 'Run its registered test: bun test ' + test;
  });
}

const owners = new Map<string, keyof typeof reads>([
  ['paragraphIds', 'editor.order'],
  ['paragraphIdsIn', 'editor.order'],
  ['storyParagraphOrder', 'editor.order'],
  ['storyParts', 'binding.stories'],
  ['storyParagraphs', 'store.paragraphs'],
  ['paragraphIdsInDocumentOrder', 'store.order'],
  ['documentOrder', 'layout.order'],
  ['collectTextMatchesForQueries', 'binding.search'],
]);
const collections = new Set(owners.keys());

type Case = { callers?: string[] };
type Handlers = Record<string, string[]>;
type Manifest = { cases: Record<string, Case> };

function preview(
  path: string,
  before: string,
  after: string,
  handlers: Handlers,
  manifest: Manifest
): { changes: string[]; owned: string[] } {
  if (before === after) return { changes: [], owned: [] };
  const registered = ownersByFile.get(path);
  const name = path.replace(/^packages\/core\/src\/editor\//, '');
  const { consumers, inputs, listeners, code } = changedSites(
    path,
    before,
    after,
    handlers[name],
    collections,
    !!registered
  );
  const lines = new Set<string>();
  for (const site of consumers) {
    // A computed query and an unresolved event need a test regardless of
    // other calls nearby. Keep query arguments out of diagnostic text.
    const kind = /^(query|selector|subscribe|collection):[A-Za-z][A-Za-z0-9_]{0,80}$/.test(
      site.kind
    )
      ? site.kind
      : 'dynamic read';
    const status = site.duplicate ? 'possible duplicate' : 'changed';
    const prefix = path + ':' + site.line + ' ' + status + ' ' + kind + '. ';
    const id = kind.startsWith('collection:')
      ? owners.get(kind.slice('collection:'.length))
      : undefined;
    if (id) {
      lines.add(prefix + 'Check repeated scans and copies. See ' + reads[id].owner + '.');
      continue;
    }
    const cases = Object.keys(manifest.cases).filter(
      (id) =>
        /^[A-Za-z0-9._-]+$/.test(id) &&
        manifest.cases[id]!.callers?.includes(path + ':' + site.kind)
    );
    const action = cases.length
      ? 'Check ' + cases.join(', ') + ' at this line.'
      : 'No matching caller in action-cases.json. Test the active and inactive view.';
    const hint = kind === 'query:bookmarks' ? ' See ' + reads['editor.bookmarks'].owner + '.' : '';
    lines.add(prefix + action + hint);
  }
  if (name !== path) {
    for (const { line, event, callback } of listeners) {
      const label = callback ? ' (' + callback + ')' : '';
      const advice =
        callback && handlers[name]?.includes(callback)
          ? 'Check the handler and the event binding in action-cases.json.'
          : 'Identify the callback in action-handlers.json and test it.';
      lines.add(path + ':' + line + ' changed ' + event + ' listener' + label + '. ' + advice);
    }
  }
  if (name !== path && inputs.length && !listeners.length)
    lines.add(path + ' changed input handlers. Check action-handlers.json and the affected cases.');
  const owned = registered && code ? ownerLines(path, registered, code.before, code.after) : [];
  return { changes: [...lines], owned };
}

export function previewReads(...input: Parameters<typeof preview>) {
  const { changes, owned } = preview(...input);
  return [...changes, ...owned];
}

/** The lines that the watcher prints after a save. */
export function previewReport(...input: Parameters<typeof preview>) {
  const { changes, owned } = preview(...input);
  // The consumer check has no evidence for an owner, so suggest it for changed reads only.
  if (changes.length)
    changes.push('Use bun run bench:actions --consumers to check runtime evidence.');
  else if (!owned.length) return [input[0] + ' no changed reads detected.'];
  return [...changes, ...owned];
}

function git(...args: string[]) {
  return execFileSync('git', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
}

export function watchReads(report = (line: string) => console.warn('[read preview] ' + line)) {
  const base = git('rev-parse', '--verify', 'HEAD').trim();
  const project = realpathSync('.');
  // A tracked path can disappear when a parent becomes a symlink.
  // Never read a replacement outside its original source directory.
  const physical = (path: string) => realpathSync(path) === resolve(project, path);
  const watchers: FSWatcher[] = [];
  const timers = new Map<string, ReturnType<typeof setTimeout>>();
  const close = () => {
    for (const timer of timers.values()) clearTimeout(timer);
    timers.clear();
    for (const watcher of watchers) watcher.close();
  };
  function inspect(path: string) {
    timers.delete(path);
    try {
      const current = lstatSync(path, { throwIfNoEntry: false });
      if (current && (!current.isFile() || !physical(path))) return;
      const after = current ? readFileSync(path, 'utf8') : '';
      const before = git('ls-tree', '--name-only', base, '--', ':(literal)' + path)
        ? git('show', base + ':' + path)
        : '';
      const handlers: Handlers = JSON.parse(
        readFileSync('scripts/bench/action-handlers.json', 'utf8')
      );
      const manifest: Manifest = JSON.parse(
        readFileSync('scripts/bench/action-cases.json', 'utf8')
      );
      for (const line of previewReport(path, before, after, handlers, manifest)) report(line);
    } catch {
      report(path + ' could not be checked. Run bun run bench:actions --consumers.');
    }
  }
  function queue(path: string) {
    if (!sourcePath(path)) return;
    clearTimeout(timers.get(path));
    timers.set(
      path,
      setTimeout(() => inspect(path), 25)
    );
  }
  try {
    for (const root of roots) {
      if (!physical(root)) throw new Error('Cannot watch a linked source directory');
      const watcher = watch(root, { recursive: true }, (_, file) => {
        if (file) queue(relative('.', resolve(root, file)).split(sep).join('/'));
      });
      watchers.push(watcher);
      watcher.on('error', () => {
        close();
        report('Source watcher stopped. The generated checks still run.');
      });
    }
    const tracked = git('diff', '--name-only', '--no-renames', '-z', base, '--', ...roots);
    const added = git('ls-files', '-z', '--others', '--exclude-standard', '--', ...roots);
    for (const path of (tracked + added).split('\0')) queue(path);
    report(
      'watching source files against ' +
        base.slice(0, 9) +
        '. Only the generated checks verify work.'
    );
    return close;
  } catch (error) {
    close();
    throw error;
  }
}
