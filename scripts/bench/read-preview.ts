// Local feedback only. A source location cannot prove that a mounted
// consumer ran or that two calls executed in the same editor action.
import { execFileSync } from 'node:child_process';
import { lstatSync, readFileSync, realpathSync, watch, type FSWatcher } from 'node:fs';
import { relative, resolve, sep } from 'node:path';
import { changedSites } from './action-sites.ts';
import { reads } from './read-registry.ts';

const roots = ['packages/core/src', 'packages/react/src', 'packages/vue/src'];

export function sourcePath(path: string) {
  return (
    roots.some((root) => path.startsWith(root + '/')) &&
    /\.tsx?$/.test(path) &&
    !/(?:^|\/)__tests__\/|\.(test|spec)\.|[\x00-\x1f]|(?:^|\/)\.\.(?:\/|$)/.test(path)
  );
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

export function previewReads(
  path: string,
  before: string,
  after: string,
  handlers: Handlers,
  manifest: Manifest
) {
  if (before === after) return [];
  const name = path.replace(/^packages\/core\/src\/editor\//, '');
  const { consumers, inputs, listeners } = changedSites(
    path,
    before,
    after,
    handlers[name],
    collections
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
  return [...lines];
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
      const lines = previewReads(path, before, after, handlers, manifest);
      for (const line of lines) report(line);
      if (!lines.length) report(path + ' no changed reads detected.');
      else report('Use bun run bench:actions --consumers to check runtime evidence.');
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
