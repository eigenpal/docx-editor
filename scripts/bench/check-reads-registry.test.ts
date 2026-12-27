// The registry check and the files that rerun it. The fixtures hold one generated owner each,
// so no test here depends on the content of the real registry or loads the editor.
import { afterEach, expect, setSystemTime, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { checkBatches } from './check-reads.ts';
import { ImportGraph, REGISTRY_CHECK } from './check-reads-graph.ts';
import { PASS, runner, start } from './read-check-fixture.ts';
import { checkRegistry, registryProblems } from './read-registry-check.ts';
import { reads } from './read-registry.ts';

const root = resolve(import.meta.dir, '../..');
const REGISTRY = 'scripts/bench/read-registry.ts';
const CORE = 'packages/core/src/';
const OWNER = CORE + 'layout/owner.ts';
const DEPENDENCY = CORE + 'layout/dependency.ts';
const TEST = CORE + 'layout/__tests__/owner.test.ts';
const LATE_TEST = 'layout/__tests__/late.test.ts';
const OTHER = 'scripts/bench/other.test.ts';
const folders: string[] = [];

afterEach(() => {
  setSystemTime();
  for (const dir of folders.splice(0)) rmSync(dir, { recursive: true, force: true });
});

type Entries = [id: string, owner: string, test: string][];
const VALID: Entries = [['layout.read', 'layout/owner.ts#read', 'layout/__tests__/owner.test.ts']];

function registry(entries: Entries) {
  const lines = entries.map(
    ([id, owner, file]) => `  '${id}': { owner: '${owner}', test: '${file}' },\n`
  );
  return `export const reads = {\n${lines.join('')}} as const;\n`;
}

function project(files: Record<string, string> = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'check-registry-'));
  folders.push(dir);
  const write = (file: string, text: string) => {
    mkdirSync(dirname(join(dir, file)), { recursive: true });
    writeFileSync(join(dir, file), text);
  };
  const all = {
    [REGISTRY]: registry(VALID),
    [REGISTRY_CHECK]: "import './read-registry.ts';",
    [OTHER]: "import './read-registry.ts';",
    [OWNER]: "import { one } from './dependency.ts'; export function read() { return one; }",
    [DEPENDENCY]: 'export const one = 1;',
    [TEST]: '',
    ...files,
  };
  for (const [file, text] of Object.entries(all)) write(file, text);
  return { dir, write };
}

const FIX_EXPORT =
  'Export the function, or name its exported owner. A private function or a type is not enough.';
const GOOD = 'export function read() {}';

test.each([
  ['an exported function', GOOD, 'read', undefined],
  ['a re-export', "export { one as read } from './late.ts';", 'read', undefined],
  ['an exported default', 'export default function () {}', 'default', undefined],
  [
    'a private function',
    'function read() {} read();',
    'read',
    `no runtime export read. ${FIX_EXPORT}`,
  ],
  ['a type', 'export type read = () => void;', 'read', `no runtime export read. ${FIX_EXPORT}`],
  ['an interface', 'export interface read { (): void }', 'read', 'no runtime export read.'],
  ['a missing name', GOOD, 'reads', `no runtime export reads. ${FIX_EXPORT}`],
  ['an inherited name', GOOD, 'constructor', 'no runtime export constructor.'],
  ['a constant', 'export const read = [1];', 'read', 'exports read as object, not as a function.'],
  ['a broken import', "import './gone.ts'; " + GOOD, 'read', 'does not load, so read cannot'],
])('the registry check handles %s', async (_, source, name, problem) => {
  const { dir } = project({
    [OWNER]: source,
    [CORE + 'layout/late.ts']: 'export const one = () => 1;',
  });
  const entry = { owner: 'layout/owner.ts#' + name, test: 'layout/__tests__/owner.test.ts' };
  const problems = await registryProblems({ 'layout.read': entry }, dir);
  expect(problems).toHaveLength(problem ? 1 : 0);
  if (!problem) return;
  expect(problems[0]).toStartWith(`layout.read: ${OWNER} `);
  expect(problems[0]).toContain(problem);
});

test('one failure lists every stale entry with its read ID, path and fix', async () => {
  const { dir } = project({ [CORE + 'layout/__tests__/folder.test.ts/a.txt']: '' });
  const entry = { owner: 'layout/owner.ts#read', test: 'layout/__tests__/owner.test.ts' };
  const entries = {
    'layout.read': entry,
    'layout.copy': entry,
    'layout.moved': { ...entry, owner: 'layout/moved.ts#read' },
    'layout.untested': { owner: 'layout/dependency.ts#one', test: 'layout/__tests__/no.test.ts' },
    'layout.folder': { owner: 'layout/gone.ts#a', test: 'layout/__tests__/folder.test.ts' },
  };
  expect(await registryProblems(entries, dir)).toEqual([
    `layout.copy: ${OWNER}#read already owns layout.read. Keep one entry per owner.`,
    `layout.moved: ${CORE}layout/moved.ts does not exist. Name the file that now exports read.`,
    `layout.untested: ${DEPENDENCY} exports one as number, not as a function. Name the function that reads.`,
    `layout.untested: ${CORE}layout/__tests__/no.test.ts does not exist. Restore the test, or name the test that covers the owner.`,
    `layout.folder: ${CORE}layout/gone.ts does not exist. Name the file that now exports a.`,
    `layout.folder: ${CORE}layout/__tests__/folder.test.ts does not exist. Restore the test, or name the test that covers the owner.`,
  ]);
  await expect(checkRegistry(entries, dir)).rejects.toThrow('layout.moved: ');
});

test('a malformed entry names its ID and value, and hides no other problem', async () => {
  const { dir } = project();
  const owner = 'layout/owner.ts#read';
  const file = 'layout/__tests__/owner.test.ts';
  const owners = [
    undefined,
    null,
    7,
    { file: owner },
    '',
    'layout/owner.ts',
    'layout/owner.ts#',
    '#read',
    'layout/owner.ts#read#gone',
    'layout/owner.js#read',
    'other/owner.ts#read',
    '../layout/owner.ts#read',
    'layout/../layout/owner.ts#read',
    'layout/./owner.ts#read',
    'layout//owner.ts#read',
    '/layout/owner.ts#read',
    'layout\\owner.ts#read',
    'layout/owner.ts\0#read',
  ];
  const tests = [
    undefined,
    ['layout/__tests__/owner.test.ts'],
    '',
    'layout/owner.ts',
    'layout/owner.test.ts',
    '__tests__/owner.test.ts',
    'layout/__tests__/owner.ts',
    'layout/__tests__/../__tests__/owner.test.ts',
    '../src/layout/__tests__/owner.test.ts',
    '/layout/__tests__/owner.test.ts',
  ];
  for (const value of owners) {
    // The second entry is stale too. A malformed entry before it must not hide it.
    const entries = {
      'layout.bad': { owner: value, test: file },
      'layout.gone': { owner: 'layout/gone.ts#a', test: file },
    };
    const problems = await registryProblems(entries, dir);
    expect(problems).toEqual([
      expect.stringMatching(
        /^layout\.bad: owner .* is not valid\. Name a source file and one export/
      ),
      `layout.gone: ${CORE}layout/gone.ts does not exist. Name the file that now exports a.`,
    ]);
    if (typeof value === 'string' && /^[\w./#]+$/.test(value))
      expect(problems[0]).toContain(`owner '${value}' is`);
  }
  for (const value of tests)
    expect(await registryProblems({ 'layout.bad': { owner, test: value } }, dir)).toEqual([
      expect.stringMatching(/^layout\.bad: test .* is not valid\. Name a test file/),
    ]);
  for (const entry of [undefined, null, 'layout/owner.ts#read', {}])
    expect(await registryProblems({ 'layout.bad': entry }, dir)).toEqual([
      expect.stringContaining('layout.bad: owner undefined is not valid.'),
      expect.stringContaining('layout.bad: test undefined is not valid.'),
    ]);
  // Valid forms: a deeper directory, and two owners with one test.
  const { dir: valid } = project({
    [CORE + 'store/package/a-b.c.ts']: 'export const $read_1 = () => 1;',
    [CORE + 'layout/__tests__/deep/owner.test.ts']: '',
  });
  expect(
    await registryProblems(
      {
        'store.deep': { owner: 'store/package/a-b.c.ts#$read_1', test: file },
        'layout.read': { owner, test: file },
        'layout.deep': {
          owner: 'layout/gone.ts#read',
          test: 'layout/__tests__/deep/owner.test.ts',
        },
      },
      valid
    )
  ).toEqual([
    `layout.deep: ${CORE}layout/gone.ts does not exist. Name the file that now exports read.`,
  ]);
});

// The loaded object keeps only the last entry for a read ID. The type check rejects the source,
// and it knows a comment or a string from an entry. It is too slow for each save.
test('the type check rejects a repeated read ID in the registry', async () => {
  const [entry] = VALID;
  const stale: Entries[number] = ['layout.read', 'layout/gone.ts#read', entry![2]];
  const shared: Entries[number] = ['layout.other', 'layout/other.ts#read', entry![2]];
  const quoted = `// 'layout.read': { owner: 'layout/owner.ts#read' }\nexport const text = "'layout/owner.ts#read'";\n`;
  const { dir, write } = project();
  for (const [name, text] of Object.entries({
    'current.ts': readFileSync(join(root, REGISTRY), 'utf8'),
    'shared.ts': registry([entry!, shared]),
    'quoted.ts': quoted + registry(VALID),
    'overwritten.ts': registry([stale, entry!]),
    'identical.ts': registry([entry!, entry!]),
  }))
    write('types/' + name, text);
  const compilerOptions = { strict: true, noEmit: true, module: 'ESNext', types: [] };
  write('types/tsconfig.json', JSON.stringify({ compilerOptions, include: ['*.ts'] }));
  // The registry check cannot see the stale entry.
  const { reads: loaded } = await import(join(dir, 'types/overwritten.ts'));
  expect(await registryProblems(loaded, dir)).toEqual([]);
  const { status, stdout, stderr } = spawnSync(
    process.execPath,
    ['check', '-p', '.', '--no-pretty'],
    {
      cwd: join(dir, 'types'),
      encoding: 'utf8',
      env: { ...process.env, NO_COLOR: '1' },
    }
  );
  const errors = (stdout + stderr).matchAll(/^(\S+?)\(\d+,\d+\): error (TS\d+)/gm);
  expect([...errors].map(([, file, code]) => file + ' ' + code).sort()).toEqual([
    'identical.ts TS1117',
    'overwritten.ts TS1117',
  ]);
  expect(status).not.toBe(0);
}, 30_000);

test('the watcher tracks exactly the owners and tests in the current registry', () => {
  const graph = new ImportGraph(root);
  const inputs = graph.closure(REGISTRY_CHECK);
  const entries = Object.values(reads);
  const paths = (values: string[]) => [...new Set(values.map((path) => CORE + path))].sort();
  const owners = paths(entries.map(({ owner }) => owner.split('#')[0]!));
  expect(owners.filter((path) => !inputs.has(path))).toEqual([]);
  expect(graph.registeredTests(inputs).sort()).toEqual(paths(entries.map(({ test }) => test)));
  // Another check that imports the registry does not depend on the owners.
  const other = graph.closure('scripts/bench/action-attribution.test.ts');
  expect(other.has(REGISTRY)).toBe(true);
  expect(owners.filter((path) => other.has(path))).toEqual([]);
  expect(graph.registeredTests(other)).toEqual([]);
});

async function watched() {
  const { dir, write } = project();
  const fake = runner(dir, [REGISTRY_CHECK, OTHER]);
  fake.checks.schedule(fake.checks.files);
  for (const run of fake.runs) await run.finish();
  /** Change files, then report the paths. A current result needs no rerun. */
  const after = async (change: () => void, ...paths: string[]) => {
    change();
    const affected = fake.checks.affected(paths);
    const from = fake.runs.length;
    fake.checks.schedule(affected);
    for (const run of fake.runs.slice(from)) await run.finish();
    return affected;
  };
  return { dir, write, after, ...fake };
}

test('only the registry check reruns for its owners, their imports and its test files', async () => {
  const { dir, write, after } = await watched();
  const move = (from: string, to: string) => renameSync(join(dir, from), join(dir, to));
  const remove = (file: string) => rmSync(join(dir, file));
  const only = [REGISTRY_CHECK];
  expect(await after(() => write(OWNER, 'export const read = 1;'), OWNER)).toEqual(only);
  const restored = "import { one } from './dependency.ts'; export const read = () => one;";
  expect(await after(() => write(OWNER, restored), OWNER)).toEqual(only);
  expect(await after(() => write(DEPENDENCY, 'export const one = 2;'), DEPENDENCY)).toEqual(only);
  expect(await after(() => remove(DEPENDENCY), DEPENDENCY)).toEqual(only);
  expect(await after(() => write(DEPENDENCY, ''), DEPENDENCY)).toEqual(only);
  expect(await after(() => remove(OWNER), OWNER)).toEqual(only);
  expect(await after(() => write(OWNER, GOOD), OWNER)).toEqual(only);
  // The check does not load a registered test, so only its presence counts.
  expect(await after(() => write(TEST, 'export {};'), TEST)).toEqual([]);
  expect(await after(() => remove(TEST), TEST)).toEqual(only);
  expect(await after(() => write(TEST, ''), TEST)).toEqual(only);
  // A directory move can report only its own name.
  const tests = dirname(TEST);
  expect(await after(() => move(tests, tests + '.old'), tests)).toEqual(only);
  expect(await after(() => move(tests + '.old', tests), tests)).toEqual(only);
  // Files that the registry does not name.
  for (const file of [CORE + 'layout/unrelated.ts', CORE + 'layout/__tests__/unrelated.test.ts'])
    expect([file, await after(() => write(file, 'export {};'), file)]).toEqual([file, []]);
});

test('a registry edit moves the watched owners and tests', async () => {
  const { write, after } = await watched();
  const next = CORE + 'layout/next.ts';
  const nextTest = CORE + 'layout/__tests__/next.test.ts';
  const entries: Entries = [
    ['layout.next', 'layout/next.ts#next', 'layout/__tests__/next.test.ts'],
  ];
  // Both checks load the registry. The new owner and test do not exist yet.
  expect(await after(() => write(REGISTRY, registry(entries)), REGISTRY)).toEqual([
    REGISTRY_CHECK,
    OTHER,
  ]);
  expect(await after(() => write(next, 'export {};'), next)).toEqual([REGISTRY_CHECK]);
  expect(await after(() => write(nextTest, ''), nextTest)).toEqual([REGISTRY_CHECK]);
  expect(await after(() => write(OWNER, 'export {};'), OWNER)).toEqual([]);
  expect(await after(() => write(TEST, 'export {};'), TEST)).toEqual([]);
});

test.each([
  ['a deleted test', (dir: string) => rmSync(join(dir, TEST))],
  ['a private owner', (dir: string) => writeFileSync(join(dir, OWNER), 'function read() {}')],
  ['a deleted owner', (dir: string) => rmSync(join(dir, OWNER))],
  ['a broken import', (dir: string) => rmSync(join(dir, DEPENDENCY))],
  ['another registry', (dir: string) => writeFileSync(join(dir, REGISTRY), registry([]))],
])('%s during a run discards the result without a watch event', async (_, change) => {
  const { dir } = project();
  const { checks, runs } = runner(dir, [REGISTRY_CHECK]);
  checks.schedule([REGISTRY_CHECK]);
  change(dir);
  await runs[0]!.finish();
  expect(checks.results.size).toBe(0);
  expect(runs).toHaveLength(2);
  await runs[1]!.finish();
  expect(runs).toHaveLength(2);
});

test('one worker starts the registry check before slower checks in every run', async () => {
  const slow = 'scripts/bench/slow.test.ts';
  const imports = `import './read-registry.ts'; import '../../${OWNER}';`;
  const { dir, write } = project({ [OTHER]: imports, [slow]: imports });
  const files = [REGISTRY_CHECK, OTHER, slow];
  const { checks, runs } = runner(dir, files, 1);
  const durations = new Map([
    [REGISTRY_CHECK, 1],
    [OTHER, 100],
    [slow, 1000],
  ]);
  let clock = Date.now();
  /** Finish the queued runs one at a time, and return their order. */
  const drain = async (from: number) => {
    for (let next = from; next < runs.length; next++) {
      expect(runs).toHaveLength(next + 1);
      clock += durations.get(runs[next]!.file)!;
      setSystemTime(clock);
      await runs[next]!.finish();
    }
    return runs.slice(from).map((run) => run.file);
  };
  setSystemTime(clock);
  checks.schedule(files);
  expect(await drain(0)).toEqual(files);
  // The other checks keep their order, with the longest first.
  const order = [REGISTRY_CHECK, slow, OTHER];
  const edits = [() => write(OWNER, GOOD), () => write(REGISTRY, registry(VALID) + '// edit')];
  for (const [index, path] of [OWNER, REGISTRY].entries()) {
    edits[index]!();
    const from = runs.length;
    checks.schedule(checks.affected([path]));
    expect([path, await drain(from)]).toEqual([path, order]);
  }
  // An active check finishes first. The registry check only passes the checks that wait.
  for (const file of [OTHER, slow]) write(file, imports + '// edit');
  const from = runs.length;
  checks.schedule(checks.affected([OTHER, slow]));
  rmSync(join(dir, TEST));
  checks.schedule(checks.affected([TEST]));
  expect(runs[from]!.killed).toBe(false);
  expect(await drain(from)).toEqual([slow, REGISTRY_CHECK, OTHER]);
});

test.each([TEST, OWNER])('a failure while %s was away is not current', async (path) => {
  const { dir, write } = project();
  const { checks, runs } = runner(dir, [REGISTRY_CHECK, OTHER], 2);
  const away = async () => {
    // Some file systems update the change time in steps of a few milliseconds.
    await Bun.sleep(20);
    renameSync(join(dir, path), join(dir, path + '.away'));
    renameSync(join(dir, path + '.away'), join(dir, path));
  };
  checks.schedule(checks.files);
  await away();
  await runs[0]!.finish(1);
  await runs[1]!.finish(1);
  // Only the registry check looks for the file. The later event finds the same content.
  expect(runs.slice(2).map((run) => run.file)).toEqual([REGISTRY_CHECK]);
  expect(checks.summary(2, 0).text).toContain('not current: ' + REGISTRY_CHECK);
  expect(checks.affected([path])).toEqual([]);
  // A failure without such a change stays, also with a scratch file next to an input.
  write(dirname(path) + '/scratch.tmp', '');
  await runs[2]!.finish(1);
  expect(runs).toHaveLength(3);
  expect(checks.summary(1, 0).text).toContain('failed: ' + REGISTRY_CHECK);
  // The check saw every file in a run that passes.
  checks.schedule([REGISTRY_CHECK]);
  await away();
  await runs[3]!.finish();
  expect(runs).toHaveLength(4);
  expect(checks.results.get(REGISTRY_CHECK)!.code).toBe(0);
});

/** The record of a registry check that used the saved files, apart from `other`. */
function record(dir: string, other: Record<string, string> = {}) {
  const texts = Object.fromEntries(
    [REGISTRY, OWNER, DEPENDENCY]
      .filter((path) => existsSync(join(dir, path)))
      .map((path) => [path, readFileSync(join(dir, path), 'utf8')])
  );
  const states = Object.entries({ ...texts, ...other }).map(([path, text]) => [
    join(dir, path),
    path === TEST ? 'present' : Bun.hash(text).toString(36),
  ]);
  return Object.fromEntries([[join(dir, TEST), 'present'], ...states]);
}

test('a record that cannot confirm a registry pass never counts, and the reruns stop', async () => {
  const { dir } = project();
  const { [join(dir, REGISTRY)]: _, ...partial } = record(dir);
  const incomplete = `Cannot confirm the source that ${REGISTRY_CHECK} loaded.`;
  for (const [sources, reason] of [
    [{}, incomplete],
    [partial, incomplete],
    [
      record(dir, { [OWNER]: 'export const read = 1;' }),
      `${OWNER} changed while ${REGISTRY_CHECK} ran.`,
    ],
  ] as const) {
    const { checks, runs, reports } = runner(dir, [REGISTRY_CHECK]);
    checks.schedule([REGISTRY_CHECK]);
    for (let index = 0; index < 5 && runs[index]; index++)
      await runs[index]!.finish(0, PASS, [], sources);
    // Three runs in total. The first two give the reason, and the summary reports the last one.
    expect(runs).toHaveLength(3);
    const rerun = `[check:reads] ${reason} Running it again.\n`;
    expect(reports.filter((text) => text.includes('Running it again.'))).toEqual([rerun, rerun]);
    expect(checks.summary(1, 0)).toMatchObject({
      ok: false,
      text: expect.stringContaining('not current: ' + REGISTRY_CHECK),
    });
  }
});

test('one event for a wrong, a correct and the same wrong owner does not keep a pass', async () => {
  const wrong = 'function read() {} read();';
  const { dir, write } = project({ [OWNER]: wrong });
  const { checks, runs, reports } = runner(dir, [REGISTRY_CHECK]);
  checks.schedule([REGISTRY_CHECK]);
  write(OWNER, GOOD);
  const loaded = record(dir);
  write(OWNER, wrong);
  // The watcher combined both saves, and the content is the one that the run started with.
  expect(checks.affected([OWNER])).toEqual([]);
  await runs[0]!.finish(0, PASS, [], loaded);
  expect(reports.join('')).toContain(`${OWNER} changed while ${REGISTRY_CHECK} ran.`);
  expect(runs).toHaveLength(2);
  await runs[1]!.finish(1);
  expect(runs).toHaveLength(2);
  expect(checks.summary(1, 0).text).toContain('failed: ' + REGISTRY_CHECK);
});

/** Statements for a generated preload, which run in the check process. */
const save = (path: string, text: string) =>
  `fs.writeFileSync(${JSON.stringify(path)}, ${JSON.stringify(text)});`;
const move = (from: string, to: string) =>
  `fs.renameSync(${JSON.stringify(from)}, ${JSON.stringify(to)});`;
const sameTimes = (path: string) =>
  `fs.utimesSync(${JSON.stringify(path)}, new Date(1e12), new Date(1e12));`;
const PRELOAD = 'packages/vue/test/bun-plugin-jsx.ts';
const WRONG = 'function read() {} read();';
/** This owner restores the files at the moment when the check loads it. */
const RESTORES = 'globalThis.restore?.(); ' + GOOD;
const CORE_PACKAGE = 'packages/core/package.json';
const imports = (target: string) => JSON.stringify({ imports: { '#one': target } });
const USES_PACKAGE = "import '#one'; " + RESTORES;
const CORE_TSCONFIG = 'packages/core/tsconfig.json';
const paths = (target: string) => JSON.stringify({ compilerOptions: { paths: { one: [target] } } });
/** The preload imports this module, so it loads before the process records any source. */
const PRELOAD_HELPER = 'packages/vue/test/preload-helper.ts';
const FAILS = "throw new Error('broken preload');";

/**
 * Run the real check. Its first process runs `before`, and `restore` when it loads the owner.
 * An undefined file does not exist at first.
 */
async function realRun(files: Record<string, string | undefined>, before: string, restore: string) {
  const missing = Object.keys(files).filter((path) => files[path] === undefined);
  const { dir } = project({
    [PRELOAD]: `import * as fs from 'node:fs';
if (!fs.existsSync('kept')) {
  fs.mkdirSync('kept');
  globalThis.restore = () => { globalThis.restore = undefined; ${restore} };
  ${before}
}
await import('./preload-helper.ts');`,
    [PRELOAD_HELPER]: '',
    'scripts/test/preload-dom.ts': '',
    'package.json': '{}',
    'bunfig.toml': `[test]\npreload = ["./${PRELOAD}"]\n`,
    ...(files as Record<string, string>),
    ...Object.fromEntries(missing.map((path) => [path, ''])),
  });
  for (const path of missing) rmSync(join(dir, path));
  const copied = /^(check-reads(-\w+)?|read-registry-check|read-registry\.test)\.ts$/;
  for (const name of readdirSync(import.meta.dir))
    if (copied.test(name))
      copyFileSync(join(import.meta.dir, name), join(dir, dirname(REGISTRY), name));
  const script = 'scripts/bench/check-reads.ts';
  const run = start(dir, [script, './' + REGISTRY_CHECK, '-t', 'read limits', '-j', '1']);
  const code = await run.exited();
  // A new process on the saved files gives the expected result.
  const saved = spawnSync(process.execPath, ['test', './' + REGISTRY_CHECK], { cwd: dir });
  return { code, saved: saved.status, output: run.output() };
}

test.each([
  ['an owner', OWNER, { [OWNER]: WRONG }, save(OWNER, RESTORES), save(OWNER, WRONG)],
  [
    'an owner with equal file times',
    OWNER,
    { [OWNER]: WRONG },
    sameTimes(OWNER) + save(OWNER, RESTORES) + sameTimes(OWNER),
    save(OWNER, WRONG) + sameTimes(OWNER),
  ],
  [
    'an owner that moved away and back',
    OWNER,
    { [OWNER]: WRONG },
    move(OWNER, 'kept/wrong') + save(OWNER, RESTORES),
    move(OWNER, 'kept/correct') + move('kept/wrong', OWNER),
  ],
  [
    'a module that the owner loads',
    DEPENDENCY,
    { [OWNER]: "export { read } from './dependency.ts';", [DEPENDENCY]: WRONG },
    save(DEPENDENCY, RESTORES),
    save(DEPENDENCY, WRONG),
  ],
  [
    'a registered test',
    TEST,
    {
      [REGISTRY]: registry([...VALID, ['layout.late', 'layout/late.ts#read', LATE_TEST]]),
      [CORE + 'layout/late.ts']: RESTORES,
      [CORE + LATE_TEST]: '',
      [OWNER]: GOOD,
      [TEST]: undefined,
    },
    save(TEST, ''),
    move(TEST, 'kept/test'),
  ],
  [
    'the package file of an owner',
    CORE_PACKAGE,
    { [OWNER]: USES_PACKAGE, [CORE_PACKAGE]: imports('./src/layout/gone.ts') },
    save(CORE_PACKAGE, imports('./src/layout/dependency.ts')),
    save(CORE_PACKAGE, imports('./src/layout/gone.ts')),
  ],
  [
    'the path aliases of an owner',
    CORE_TSCONFIG,
    { [OWNER]: "import 'one'; " + RESTORES, [CORE_TSCONFIG]: paths('./src/layout/gone.ts') },
    save(CORE_TSCONFIG, paths('./src/layout/dependency.ts')),
    save(CORE_TSCONFIG, paths('./src/layout/gone.ts')),
  ],
  [
    'a module that loads before the record starts',
    PRELOAD_HELPER,
    { [OWNER]: RESTORES, [PRELOAD_HELPER]: FAILS },
    save(PRELOAD_HELPER, ''),
    save(PRELOAD_HELPER, FAILS),
  ],
])(
  'without a watcher, a pass runs again after it used a temporary state of %s',
  async (...values) => {
    const [, path, files, before, restore] = values;
    const { code, saved, output } = await realRun(files, before, restore);
    expect(output).toContain(`${path} changed while ${REGISTRY_CHECK} ran. Running it again.`);
    expect([code, saved]).toEqual([1, 1]);
    expect(output).toContain('failed: ' + REGISTRY_CHECK);
  },
  15_000
);

test('without a watcher, a save that keeps the used source keeps a registry pass', async () => {
  const away = move(OWNER, 'kept/owner') + move('kept/owner', OWNER);
  const { code, saved, output } = await realRun(
    { [OWNER]: RESTORES, [REGISTRY]: registry(VALID) + "// 'layout/old.ts#read'\n" },
    away,
    [
      save(OWNER, RESTORES),
      away,
      save('kept/copy', RESTORES) + move('kept/copy', OWNER),
      save(TEST, 'export {};'),
      save(CORE + 'layout/unrelated.ts', 'export {};'),
      save(CORE + 'layout/owner.tmp', ''),
    ].join('')
  );
  expect(output).not.toContain('Running it again.');
  expect([code, saved]).toEqual([0, 0]);
  expect(output).toContain('PASS: 1 of 1 files current. 1 pass, 0 fail');
}, 15_000);

test('without a watcher, a save of a file without a record reruns a registry pass once', async () => {
  const same = imports('./src/layout/dependency.ts');
  const files = { [OWNER]: USES_PACKAGE, [CORE_PACKAGE]: same };
  const { code, saved, output } = await realRun(files, '', save(CORE_PACKAGE, same));
  expect(output.split('Running it again.')).toHaveLength(2);
  expect(output).toContain(`${CORE_PACKAGE} changed while ${REGISTRY_CHECK} ran.`);
  expect([code, saved]).toEqual([0, 0]);
}, 15_000);

test('another check that uses the registry reader reruns on every change', () => {
  const reader = 'scripts/bench/read-registry-check.ts';
  const load = "import './read-registry-check.ts';";
  const { dir } = project({
    [reader]: "import { statSync } from 'node:fs'; export const read = statSync;",
    [REGISTRY_CHECK]: load,
    [OTHER]: load,
  });
  const { checks } = runner(dir, [REGISTRY_CHECK, OTHER]);
  expect(checks.affected([CORE + 'layout/unrelated.ts'])).toEqual([OTHER]);
  expect(checks.affected([TEST])).toEqual([REGISTRY_CHECK, OTHER]);
});

test('a small machine keeps the registry check out of the script batch', () => {
  const files = [REGISTRY_CHECK, OTHER, 'scripts/bench/more.test.ts'];
  for (const cpus of [1, 2, 4])
    expect([...checkBatches(files, cpus)]).toEqual([[OTHER, files.slice(1)]]);
});

test('the watcher reports a stale entry, and passes again after the fix', async () => {
  const { dir, write } = project({
    // A slower check that also loads the registry.
    [OTHER]:
      "import { test } from 'bun:test'; import './read-registry.ts'; test('read limits', () => Bun.sleep(500));",
    [OWNER]: 'function read() {} read();',
    'scripts/test/preload-dom.ts': '',
    'packages/vue/test/bun-plugin-jsx.ts': '',
    'package.json': '{}',
  });
  const copied = /^(check-reads(-\w+)?|read-registry-check|read-registry\.test)\.ts$/;
  for (const name of readdirSync(import.meta.dir))
    if (copied.test(name))
      copyFileSync(join(import.meta.dir, name), join(dir, dirname(REGISTRY), name));
  expect(readFileSync(join(dir, REGISTRY_CHECK), 'utf8')).toContain('read limits');
  const files = [REGISTRY_CHECK, OTHER].map((file) => './' + file);
  const args = [
    'scripts/bench/check-reads.ts',
    ...files,
    '-t',
    'read limits',
    '--watch',
    '-j',
    '1',
  ];
  const run = start(dir, args);
  try {
    await run.waitFor('Watching.');
    expect(run.output()).toContain(`layout.read: ${OWNER} has no runtime export read.`);
    expect(run.output()).toContain('failed: ' + REGISTRY_CHECK);
    const after = async (change: () => void, text: string) => {
      const from = run.output().length;
      change();
      await run.waitFor(text, from);
      return run.output().slice(from);
    };
    const rerun = 'Running 1 of 2 files.';
    const pass = 'PASS: 2 of 2 files current.';
    expect(await after(() => write(OWNER, GOOD), pass)).toContain(rerun);
    const stale = await after(() => rmSync(join(dir, TEST)), 'FAIL: 2 of 2 files current.');
    expect(stale).toContain(rerun);
    expect(stale).toContain(`layout.read: ${TEST} does not exist.`);
    expect(await after(() => write(TEST, ''), pass)).toContain(rerun);
    await after(() => write(TEST, 'export {};'), 'Every result stays current.');
    // Both checks rerun for the registry. The slower one waits.
    const renamed = registry([['layout.read', 'layout/owner.ts#gone', VALID[0]![2]]]);
    const edited = await after(() => write(REGISTRY, renamed), 'FAIL: 2 of 2 files current.');
    expect(edited).toContain('Running 2 of 2 files.');
    const failure = edited.indexOf(`layout.read: ${OWNER} has no runtime export gone.`);
    expect(failure).toBeGreaterThan(0);
    expect(failure).toBeLessThan(edited.indexOf(`[check:reads] ${OTHER}\n`));
    expect(await after(() => write(REGISTRY, registry(VALID)), pass)).toContain(
      'Running 2 of 2 files.'
    );
  } finally {
    run.stop();
  }
}, 30_000);
