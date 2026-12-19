import { execFileSync } from 'node:child_process';
import {
  writeFileSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { inventory } from './action-routes.ts';
import { changedSites, exercised, sites } from './action-sites.ts';
import cases from './action-cases.json';
import handlers from './action-handlers.json';

interface Scenario {
  runner: string;
  fixture: string;
  expected: string;
  limits: string;
  routes: string[];
  checks?: string[];
  callers?: string[];
}
interface Manifest {
  cases: Record<string, Scenario>;
  exclusions: Record<string, string>;
  reviews: Record<string, string>;
}
type Handlers = Record<string, string[]>;
type Results = Map<string, Set<string>>;
const runners: Record<string, string[]> = {
  reads: ['run', 'check:reads'],
  format: ['test', './scripts/bench/whole-document-format-gates.test.ts'],
  selection: [
    'x',
    'playwright',
    'test',
    '--config',
    'e2e/selection-bench.config.ts',
    '-g',
    'check generated drag coverage',
  ],
  typing: ['run', 'bench:edit:browser', '-g', 'check generated ordered typing coverage'],
};
const empty: Manifest = { cases: {}, exclusions: {}, reviews: {} };
const editor = 'packages/core/src/editor/';
const file = (path: string) => readFileSync(path, 'utf8');
const git = (...args: string[]) => execFileSync('git', args, { encoding: 'utf8' }).trimEnd();

export function compare(
  base: string[],
  head: string[],
  prior: Manifest,
  current: Manifest,
  results: Map<string, Results>
) {
  const available = new Set(head);
  const old = new Set(base);
  const errors: string[] = [];
  const verified = new Set<string>();
  const declared = new Set<string>();
  for (const [id, scenario] of Object.entries(current.cases)) {
    const { runner, fixture, expected, limits, routes, checks = [id] } = scenario;
    if (
      !Object.hasOwn(runners, runner) ||
      !fixture?.trim() ||
      !expected?.trim() ||
      !limits?.trim() ||
      !routes.length ||
      !checks.length
    )
      errors.push('Incomplete scenario: ' + id);
    for (const route of routes) {
      declared.add(route);
      if (!available.has(route)) errors.push('Stale scenario: ' + id + ' ' + route);
      const run = results.get(runner);
      if (run && checks.every((check) => run.get(check)?.has(route))) verified.add(route);
      else if (run || !old.has(route)) errors.push('Missing result check: ' + id + ' ' + route);
    }
  }
  for (const [route, reason] of Object.entries(current.exclusions)) {
    if (!available.has(route) || !reason.trim() || declared.has(route))
      errors.push('Invalid exclusion: ' + route);
  }
  for (const [id, scenario] of Object.entries(prior.cases)) {
    for (const route of scenario.routes) {
      if (
        available.has(route) &&
        (!current.cases[id]?.routes.includes(route) ||
          (results.has(scenario.runner) && !results.has(current.cases[id]!.runner)) ||
          (scenario.checks ?? [id]).some(
            (check) => !(current.cases[id]?.checks ?? [id]).includes(check)
          ))
      )
        errors.push('Lost coverage: ' + id + ' ' + route);
    }
  }
  const gaps: string[] = [];
  for (const route of head) {
    if (verified.has(route) || Object.hasOwn(current.exclusions, route)) continue;
    gaps.push(route);
    if (!old.has(route) || (Object.hasOwn(prior.exclusions, route) && !declared.has(route)))
      errors.push('New gap: ' + route);
  }
  return { errors, gaps, verified: [...verified] };
}

// A removed registration can retire its check. Removing a manifest entry
// alone must not erase a live caller or handler from the comparison.
export function lostRegistrations(
  prior: Manifest,
  current: Manifest,
  previous: Handlers,
  next: Handlers,
  source: (path: string) => string
) {
  const errors: string[] = [];
  const callers = (manifest: Manifest) =>
    new Set(Object.values(manifest.cases).flatMap((c) => c.callers ?? []));
  const retained = callers(current);
  for (const label of callers(prior)) {
    if (retained.has(label)) continue;
    const path = label.split(':', 1)[0]!;
    if (sites(path, source(path)).consumers.some((site) => path + ':' + site.kind === label))
      errors.push('Lost caller: ' + label);
  }
  for (const [name, symbols] of Object.entries(previous)) {
    const removed = symbols.filter((symbol) => !next[name]?.includes(symbol));
    if (!removed.length) continue;
    const inputs = sites(name, source(editor + name), removed).inputs;
    for (const symbol of removed)
      if (inputs.has(symbol)) errors.push('Lost input handler: ' + name + ':' + symbol);
  }
  return errors;
}

function procedural(root: string, entries: Handlers) {
  return Object.entries(entries).flatMap(([name, symbols]) => {
    const inputs = sites(name, file(join(root, editor, name)), symbols).inputs;
    return symbols.map((symbol) => {
      if (!inputs.has(symbol)) throw new Error('Missing input handler ' + name + ':' + symbol);
      return 'handler:' + name + ':' + symbol;
    });
  });
}

// Read base code in isolation. Use the same probe and installed dependencies,
// even on the first PR, where the base has no benchmark or manifest.
function baseline(base: string, dir: string) {
  const root = join(dir, 'base');
  mkdirSync(join(root, 'scripts/bench'), { recursive: true });
  const archive = join(dir, 'base.tar');
  execFileSync('git', [
    'archive',
    '-o',
    archive,
    base,
    'tsconfig.json',
    'packages/core/src',
    'packages/core/tsconfig.json',
    'packages/i18n',
    'docs/api/docx-editor-core/contracts-editor.api.md',
    ':(exclude)**/__tests__/**',
  ]);
  execFileSync('tar', ['-xf', archive, '-C', root]);
  symlinkSync(resolve('node_modules'), join(root, 'node_modules'), 'dir');
  symlinkSync(
    resolve('packages/core/node_modules'),
    join(root, 'packages/core/node_modules'),
    'dir'
  );
  const configPath = join(root, 'packages/core/tsconfig.json');
  const tsconfig = JSON.parse(file(configPath));
  tsconfig.compilerOptions.paths['@docx-editor.dev/i18n'] = ['../i18n/src/index.ts'];
  writeFileSync(configPath, JSON.stringify(tsconfig));
  const probe = 'scripts/bench/action-routes.ts';
  copyFileSync(probe, join(root, probe));
  const routes: string[] = JSON.parse(
    execFileSync(process.execPath, [probe], { cwd: root, encoding: 'utf8' })
  );
  const config = (path: string, fallback: unknown) =>
    git('ls-tree', '--name-only', base, path)
      ? JSON.parse(git('show', base + ':' + path))
      : fallback;
  const previous = config('scripts/bench/action-handlers.json', handlers);
  return {
    routes: [...routes, ...procedural(root, previous)],
    handlers: previous,
    manifest: config('scripts/bench/action-cases.json', empty),
  };
}

function runCases(dir: string, names: string[]) {
  const results = new Map<string, Results>();
  const callers = new Set<string>();
  for (const name of names) {
    const output = join(dir, name);
    mkdirSync(output);
    execFileSync(process.execPath, runners[name]!, {
      stdio: ['ignore', name === 'typing' ? 'pipe' : 'inherit', 'inherit'],
      env: {
        ...process.env,
        ACTION_EVIDENCE_DIR: output,
        EDIT_BROWSER_BENCH_BURST_SCENARIO: 'editing-ordered-type',
      },
    });
    const data: Results = new Map();
    const lines = (name: string) =>
      existsSync(join(output, name)) ? file(join(output, name)).trim().split('\n') : [];
    for (const line of lines('results')) {
      const { action, routes } = JSON.parse(line);
      data.set(action, new Set(routes));
    }
    for (const line of lines('callers')) callers.add(line);
    results.set(name, data);
  }
  return { results, callers };
}

function inspect(
  base: string,
  prior: Handlers | undefined,
  manifest: Manifest,
  callers: Set<string>
) {
  const roots = ['packages/core/src', 'packages/react/src', 'packages/vue/src'];
  const paths = new Set([
    ...git('diff', '--no-renames', '--name-only', base, '--', ...roots).split('\n'),
    ...git('ls-files', '--others', '--exclude-standard', '--', ...roots).split('\n'),
  ]);
  const errors: string[] = [];
  const warnings: string[] = [];
  const expected = Object.values(manifest.cases).flatMap((c) => c.callers ?? []);
  for (const label of expected) {
    if (![...callers].some((site) => site.replace(/:\d+:/, ':') === label))
      errors.push('Missing caller: ' + label);
  }
  for (const path of paths) {
    if (!/\.tsx?$/.test(path) || /\/__tests__\/|\.(test|spec)\./.test(path)) continue;
    const before = git('ls-tree', '--name-only', base, path) ? git('show', base + ':' + path) : '';
    const after = existsSync(path) ? file(path) : '';
    const name = path.startsWith(editor) ? path.slice(editor.length) : path;
    const current: Handlers = handlers;
    const changes = changedSites(path, before, after, prior?.[name]);
    for (const site of changes.consumers) {
      if (!exercised(path, site, callers) || !expected.includes(path + ':' + site.kind))
        warnings.push(
          'Unverified ' +
            site.kind +
            ' at ' +
            path +
            ':' +
            site.line +
            '. Test active and inactive consumers.'
        );
    }
    if (!prior || !path.startsWith(editor) || !changes.inputs.length) continue;
    const review = path + '@' + (after ? git('hash-object', path) : 'deleted');
    if (
      JSON.stringify(prior[name]?.slice().sort()) ===
        JSON.stringify(current[name]?.slice().sort()) &&
      !manifest.reviews[review]?.trim()
    )
      errors.push(
        'Review input changes: ' +
          changes.inputs.join(', ') +
          '. Update action-handlers.json or explain unchanged routes in action-cases.json reviews under ' +
          review
      );
  }
  return { errors, warnings };
}

export function validateArgs(args: string[]) {
  const coverage = args.includes('--coverage');
  const valid = new Set(
    coverage ? ['--coverage', '--list', '--browser', '--base'] : ['--consumers', '--base']
  );
  const seen = new Set<string>();
  for (let i = 0; i < args.length; i++) {
    const flag = args[i]!;
    if (!valid.has(flag) || seen.has(flag))
      throw new Error('Invalid or repeated action flag: ' + flag);
    seen.add(flag);
    if (flag === '--base' && (!args[++i]?.trim() || args[i]!.startsWith('-')))
      throw new Error('--base requires a Git revision');
  }
  if (!coverage && !seen.has('--consumers'))
    throw new Error('Use bun run bench:actions --coverage or --consumers');
}

function main(args: string[]) {
  validateArgs(args);
  const dir = mkdtempSync(join(tmpdir(), 'editor-actions-'));
  try {
    const index = args.indexOf('--base');
    const base = git('merge-base', 'HEAD', index < 0 ? 'origin/main' : args[index + 1]!);
    const quick = args.includes('--consumers');
    const prior = quick ? null : baseline(base, dir);
    const names = quick
      ? ['reads']
      : ['reads', 'format', ...(args.includes('--browser') ? ['selection', 'typing'] : [])];
    const { results, callers } = runCases(dir, names);
    const { warnings, errors } = inspect(base, prior?.handlers, cases, callers);
    for (const warning of warnings) console.warn('[advisory] ' + warning);
    if (prior) {
      const head = [...inventory(), ...procedural('.', handlers)];
      const report = compare(prior.routes, head, prior.manifest, cases, results);
      errors.push(
        ...report.errors,
        ...lostRegistrations(prior.manifest, cases, prior.handlers, handlers, (path) =>
          existsSync(path) ? file(path) : ''
        )
      );
      process.stdout.write(
        report.verified.length +
          ' verified, ' +
          report.gaps.length +
          ' unverified. Use --list for names and --browser for browser cases.\n'
      );
      if (args.includes('--list'))
        for (const gap of report.gaps) process.stdout.write('Unverified ' + gap + '\n');
    }
    for (const error of errors) console.error(error);
    if (errors.length) process.exitCode = 1;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

export function profileOptions(args: string[]) {
  const options = new Set(args);
  const large = options.has('--large');
  const selfTest = options.has('--self-test');
  if (
    !options.has('--profile') ||
    options.size !== args.length ||
    (large && selfTest) ||
    args.some((arg) => !['--profile', '--controlled', '--large', '--self-test'].includes(arg))
  )
    throw new Error('Use bun run bench:actions --profile [--controlled] [--self-test | --large]');
  return { large, selfTest };
}

if (import.meta.main) {
  const args = process.argv.slice(2);
  if (args.includes('--profile')) {
    const { large, selfTest } = profileOptions(args);
    // Keep the controlled baseline free of test hooks. Only the second build
    // wraps layout. Both builds use the same generated input and browser.
    for (const trace of selfTest ? ['0', '1'] : ['0']) {
      execFileSync(
        process.execPath,
        ['x', 'playwright', 'test', '--config', 'e2e/action-profile.config.ts'],
        {
          stdio: 'inherit',
          env: {
            ...process.env,
            ACTION_CONTROLLED: args.includes('--controlled') ? '1' : '0',
            ACTION_SELF_TEST: selfTest ? '1' : '0',
            ACTION_TRACE: trace,
            ACTION_LARGE: large ? '1' : '0',
          },
        }
      );
    }
  } else main(args);
}
