import { afterEach, expect, spyOn, test } from 'bun:test';
import { execFileSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import native, { dirname, join, posix, win32 } from 'node:path';
import { inspect, main } from './action-coverage.ts';

// The consumer check reads a real Git comparison. These cases use a small generated repository.
const LAYOUT = 'packages/core/src/layout/flow.ts';
const PANEL = 'packages/react/src/Panel.tsx';
const OLD = 'packages/vue/src/Old.ts';
const GONE = 'packages/core/src/output/gone.ts';
const KEYS = 'packages/core/src/editor/surface-input.ts';
const query = (type: string) => "editor.query({ type: '" + type + "' });\n";
const files = {
  [LAYOUT]: 'export const flow = 1;\n',
  [PANEL]: '// one\n' + query('bookmarks'),
  [OLD]: query('styles'),
  [GONE]: query('outline'),
  'packages/core/src/layout/__tests__/flow.test.ts': query('bookmarks'),
  'packages/pro/src/review.ts': query('comments'),
  'docs/guide.md': 'text\n',
  '.gitignore': 'generated/\n',
};

const sandboxes: string[] = [];
afterEach(() => {
  for (const path of sandboxes.splice(0)) rmSync(path, { recursive: true, force: true });
});

function write(path: string, text: string) {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, text);
}

/**
 * Whether Git selected the repository in `root` and nothing else. `selected` holds the Git
 * directory, the work tree, the common directory, and the index. Git for Windows prints `/`, so
 * both sides use the native separator there. Other systems compare the exact text.
 */
function selectsOnly(selected: readonly string[], root: string, { join, normalize, sep } = native) {
  const own = join(root, '.git');
  const expected = [own, root, own, join(own, 'index')];
  const text = (path: string) => (sep === '/' ? path : normalize(path));
  return (
    selected.length === expected.length &&
    expected.every((path, index) => text(path) === text(selected[index]!))
  );
}

/**
 * Run `work` in a generated repository with one commit, and pass it that commit. The tool starts
 * Git itself, so this function changes the process environment and directory, not only the options
 * of its own calls. Without this step, a commit hook's GIT_DIR or GIT_INDEX_FILE selects the real
 * repository. Keep `work` synchronous: both values are back before any other code runs. A test
 * can set `fault` to make Git select a second generated repository.
 */
function inRepository(
  work: (base: string) => void,
  extra: Record<string, string> = {},
  fault: Record<string, string> = {}
) {
  const sandbox = realpathSync(mkdtempSync(join(tmpdir(), 'editor-changed-files-')));
  sandboxes.push(sandbox);
  const root = join(sandbox, 'repository');
  // An empty directory serves as the template and as the hooks. An empty file replaces the
  // user's ignore rules and attributes.
  const empty = join(sandbox, 'empty');
  const none = join(sandbox, 'none');
  const config = join(sandbox, 'config');
  mkdirSync(root);
  mkdirSync(empty);
  writeFileSync(none, '');
  const path = (value: string) => JSON.stringify(value);
  writeFileSync(
    config,
    `[user]\nname = Test\nemail = test@example.invalid\n[commit]\ngpgSign = false\n[core]\n` +
      `hooksPath = ${path(empty)}\nexcludesFile = ${path(none)}\nattributesFile = ${path(none)}\n`
  );
  const settings = {
    GIT_ATTR_NOSYSTEM: '1',
    GIT_CEILING_DIRECTORIES: sandbox,
    GIT_CONFIG_GLOBAL: config,
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_TEMPLATE_DIR: empty,
    GIT_TERMINAL_PROMPT: '0',
  };
  const directory = process.cwd();
  const inherited = Object.entries(process.env).filter(([key]) => /^GIT_/i.test(key));
  const clear = () => {
    for (const key of Object.keys(process.env)) if (/^GIT_/i.test(key)) delete process.env[key];
  };
  try {
    clear();
    Object.assign(process.env, settings, fault);
    process.chdir(root);
    git('init', '-q');
    // Stop before the first write to an index if Git selected any other repository.
    const selected = ['--absolute-git-dir', '--show-toplevel'].map((flag) =>
      git('rev-parse', flag)
    );
    selected.push(git('rev-parse', '--path-format=absolute', '--git-common-dir'));
    selected.push(git('rev-parse', '--path-format=absolute', '--git-path', 'index'));
    if (!selectsOnly(selected, root))
      throw new Error('Git did not select the generated repository');
    for (const [name, text] of Object.entries({ ...files, ...extra })) write(name, text);
    git('add', '.');
    git('commit', '-qm', 'base');
    work(git('rev-parse', 'HEAD'));
  } finally {
    clear();
    Object.assign(process.env, Object.fromEntries(inherited));
    process.chdir(directory);
  }
}

/** Call this only inside inRepository(). */
function git(...args: string[]) {
  return execFileSync('git', args, { encoding: 'utf8' }).trim();
}

const manifest = { cases: {}, exclusions: {}, reviews: {} };
type Prior = NonNullable<Parameters<typeof inspect>[1]>;
function count(base: string, prior: Prior | null = null) {
  const { total, files, unverified, errors } = inspect(base, prior, manifest, new Set(), new Map());
  return { total, ...files, unverified: unverified.map(({ path }) => path), errors };
}
const none = { total: 0, inspected: 0, withChangedConsumers: 0, unverified: [], errors: [] };

test('accept only the generated repository, with either separator on Windows', () => {
  const shown = (root: string) => [root + '/.git', root, root + '/.git', root + '/.git/index'];
  const cases = [
    { paths: posix, root: '/tmp/a/repository', other: '/tmp/b/repository' },
    { paths: win32, root: 'C:\\tmp\\a\\repository', other: 'C:\\tmp\\b\\repository' },
  ];
  for (const { paths, root, other } of cases) {
    const own = shown(root.replaceAll('\\', '/'));
    expect(selectsOnly(own, root, paths)).toBe(true);
    // One wrong value is enough to refuse.
    shown(other.replaceAll('\\', '/')).forEach((path, index) => {
      const selected = own.map((value, at) => (at === index ? path : value));
      expect(selectsOnly(selected, root, paths)).toBe(false);
    });
    expect(selectsOnly(own.slice(0, 3), root, paths)).toBe(false);
    expect(selectsOnly([], root, paths)).toBe(false);
  }
  // A backslash is part of a name on Unix, and the comparison doesn't resolve `..`.
  const root = '/tmp/a/repository';
  expect(selectsOnly(shown('/tmp\\a/repository'), root, posix)).toBe(false);
  expect(selectsOnly(shown('/tmp/b/../a/repository'), root, posix)).toBe(false);
});

test('stop before the first add if Git selects another repository', () => {
  const decoy = realpathSync(mkdtempSync(join(tmpdir(), 'editor-changed-files-decoy-')));
  sandboxes.push(decoy);
  const other = join(decoy, '.git');
  let ran = false;
  const run = () => inRepository(() => (ran = true), {}, { GIT_DIR: other });
  expect(run).toThrow('Git did not select the generated repository');
  expect(ran).toBe(false);
  // Git created the second repository, but no file reached its index.
  expect(existsSync(join(other, 'HEAD'))).toBe(true);
  expect(existsSync(join(other, 'index'))).toBe(false);
});

test('inherited Git variables and settings cannot reach the generated repository', () => {
  const decoy = mkdtempSync(join(tmpdir(), 'editor-changed-files-decoy-'));
  sandboxes.push(decoy);
  // These settings are inert. The signing program doesn't exist, and the hook is not executable.
  const hooks = join(decoy, 'hooks');
  const config = join(decoy, 'GIT_CONFIG_GLOBAL');
  const settings =
    `[commit]\ngpgSign = true\n[gpg]\nprogram = ${JSON.stringify(join(decoy, 'missing'))}\n` +
    `[core]\nhooksPath = ${JSON.stringify(hooks)}\n`;
  mkdirSync(hooks);
  writeFileSync(join(hooks, 'pre-commit'), 'inert\n');
  writeFileSync(config, settings);
  const names = [
    'GIT_DIR',
    'GIT_WORK_TREE',
    'GIT_COMMON_DIR',
    'GIT_INDEX_FILE',
    'GIT_CONFIG_GLOBAL',
  ];
  const saved = names.map((name) => [name, process.env[name]] as const);
  const directory = process.cwd();
  try {
    for (const name of names) process.env[name] = join(decoy, name);
    inRepository((base) => {
      // Compare here, so that a failure can't print a developer's own settings.
      const values = git('config', '--list').split('\n');
      expect(values.includes('commit.gpgsign=false')).toBe(true);
      expect(values.some((value) => value.startsWith('gpg.'))).toBe(false);
      expect(readdirSync(git('config', '--get', 'core.hooksPath')).length).toBe(0);
      write(LAYOUT, 'export const flow = 2;\n');
      expect(count(base)).toEqual({ ...none, inspected: 1 });
    });
    const failure = () =>
      inRepository(() => {
        throw new Error('stop');
      });
    expect(failure).toThrow('stop');
    // The caller gets its own values back after a result and after an error.
    expect(names.every((name) => process.env[name] === join(decoy, name))).toBe(true);
    expect(process.cwd() === directory).toBe(true);
    expect(readdirSync(decoy).sort()).toEqual(['GIT_CONFIG_GLOBAL', 'hooks']);
    expect(readdirSync(hooks)).toEqual(['pre-commit']);
    expect(readFileSync(config, 'utf8')).toBe(settings);
  } finally {
    for (const [name, value] of saved) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  }
});

test('skipped files and other packages do not count as inspected', () =>
  inRepository((base) => {
    expect(count(base)).toEqual(none);
    write('docs/guide.md', 'changed\n');
    write('packages/core/src/layout/__tests__/flow.test.ts', query('styles'));
    write('packages/core/src/flow.spec.ts', query('styles'));
    write('packages/core/src/editor.css', '.page {}\n');
    write('packages/pro/src/review.ts', query('styles'));
    // Git ignores this directory.
    write('packages/react/src/generated/Panel.tsx', query('styles'));
    expect(count(base)).toEqual(none);
  }));

test('a source file without a changed consumer is inspected and stays a zero total', () =>
  inRepository((base) => {
    write(LAYOUT, 'export const flow = 2;\n');
    // The site moves down one line. Its code does not change.
    write(PANEL, '// one\n// two\n' + query('bookmarks'));
    expect(count(base)).toEqual({ ...none, inspected: 2 });
  }));

test('count sites and files separately in every Git state', () =>
  inRepository((base) => {
    write(LAYOUT, 'export const flow = 2;\n');
    write('packages/vue/src/New.tsx', query('bookmarks') + query('styles'));
    renameSync(OLD, 'packages/vue/src/Moved.ts');
    renameSync(GONE, 'removed.txt');
    // Layout, New, both sides of the rename, and the deleted file.
    const expected = {
      total: 3,
      inspected: 5,
      withChangedConsumers: 2,
      unverified: Array(3).fill(
        expect.stringMatching(/^packages\/vue\/src\/(New\.tsx|Moved\.ts)$/)
      ),
      errors: [],
    };
    expect(count(base)).toEqual(expected);
    git('add', '-A');
    expect(count(base)).toEqual(expected);
    git('commit', '-qm', 'change');
    expect(count(base)).toEqual(expected);
    expect(count('HEAD')).toEqual(none);
  }));

test('a file that Git lists as deleted and untracked counts once', () =>
  inRepository((base) => {
    write(PANEL, files[PANEL] + query('styles'));
    git('rm', '-q', '--cached', PANEL);
    expect(count(base)).toEqual({
      total: 1,
      inspected: 1,
      withChangedConsumers: 1,
      unverified: [PANEL],
      errors: [],
    });
  }));

test('a changed input handler needs a review and is not a consumer', () => {
  const handler = (key: string) => "function onKeyDown() { return '" + key + "'; }\n";
  inRepository(
    (base) => {
      write(KEYS, handler('b'));
      const result = count(base, { handlers: { 'surface-input.ts': ['onKeyDown'] }, manifest });
      expect(result).toMatchObject({ total: 0, inspected: 1, withChangedConsumers: 0 });
      expect(result.errors).toEqual([expect.stringContaining('Review input changes: onKeyDown')]);
    },
    { [KEYS]: handler('a') }
  );
});

test('an edit outside a factory needs one review when its callback has no single function', () => {
  const list = { 'surface-input.ts': ['createKeys'] };
  const keys = (count: number, member = 'a: run') =>
    `let run; run = () => ${count};\nfunction createKeys() { return { ${member} }; }\n`;
  inRepository(
    (base) => {
      const errors = (reviews = {}) => {
        const current = { cases: {}, exclusions: {}, reviews };
        const prior = { handlers: list, manifest };
        return inspect(base, prior, current, new Set(), new Map()).errors;
      };
      write(KEYS, keys(2));
      const review = KEYS + '@' + git('hash-object', KEYS);
      expect(errors()).toEqual([
        'Review input changes: createKeys.a. No one named function in the factory supplies createKeys.a, so any edit to this file needs a reason. Test changed handlers and registrations. Explain removed or unchanged routes in action-cases.json reviews under ' +
          review,
      ]);
      expect(errors({ [review]: 'The new number has a check.' })).toEqual([]);
      // Another edit makes the reason old.
      write(KEYS, keys(3));
      expect(errors({ [review]: 'The new number has a check.' })).toHaveLength(1);
      // The tool reads the base without its last line breaks, so they are not an edit.
      write(KEYS, keys(1) + '\n');
      expect(count(base).inspected).toBe(1);
      expect(errors()).toEqual([]);
    },
    { [KEYS]: keys(1) }
  );
  inRepository(
    (base) => {
      write(KEYS, keys(2, 'a() {}'));
      const prior = { handlers: list, manifest };
      expect(inspect(base, prior, manifest, new Set(), new Map()).errors).toEqual([]);
    },
    { [KEYS]: keys(1, 'a() {}') }
  );
});

/** Run the triage command with checks that record nothing. The report is incomplete on purpose. */
function triage(base: string) {
  const output = spyOn(process.stdout, 'write').mockImplementation(() => true);
  const error = spyOn(console, 'error').mockImplementation(() => {});
  const code = process.exitCode;
  try {
    main(['--triage', '--base', base], () => {});
    expect(process.exitCode).toBe(1);
    expect(output).toHaveBeenCalledTimes(1);
    return JSON.parse(String(output.mock.calls[0]![0]));
  } finally {
    process.exitCode = code ?? 0;
    output.mockRestore();
    error.mockRestore();
  }
}

test('an incomplete triage report keeps finished counts and gives none for an invalid base', () =>
  inRepository(
    (base) => {
      write(LAYOUT, 'export const flow = 2;\n');
      write(PANEL, files[PANEL] + query('styles'));
      const report = triage(base);
      expect(report).toMatchObject({ schema: 1, status: 'failed', base, work: null });
      expect(report.changedConsumers).toEqual({
        total: 1,
        unverified: [{ kind: 'query:styles', path: PANEL, line: 3 }],
        files: { inspected: 2, withChangedConsumers: 1 },
      });
      expect(triage('missing-revision')).toMatchObject({
        status: 'failed',
        errors: ['Could not compare revisions. See stderr.'],
        changedConsumers: null,
      });
    },
    // The command reads these files at the base before it compares the revisions.
    {
      'tsconfig.json': '{}',
      'packages/core/tsconfig.json': '{ "compilerOptions": { "paths": {} } }',
      'packages/i18n/index.ts': '',
      'docs/api/docx-editor-core/contracts-editor.api.md': '',
      'scripts/bench/action-routes.ts': "console.log('[]');\n",
      'scripts/bench/action-handlers.json': '{}',
      'scripts/bench/action-cases.json': JSON.stringify(manifest),
    }
  ));
