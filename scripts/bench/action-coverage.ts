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
import { parseWork } from './action-report-comment.mjs';
import {
  compareWork,
  failedTriage,
  problemsIn,
  triageReport,
  type Evidence,
} from './action-triage.ts';
import { workReport } from './action-report.ts';
import { handlerAttribution } from './action-handler-frames.ts';
import { listenerReport, inspectListeners, describeListeners } from './action-listeners.ts';
import { inventory } from './action-routes.ts';
import { changedSites, sites, unverifiedConsumers } from './action-sites.ts';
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
  format: [
    'test',
    './scripts/bench/whole-document-format-gates.test.ts',
    './scripts/bench/action-format-results.test.ts',
  ],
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

function witnessed(run: Results | undefined, checks: string[], route: string) {
  return !!run && checks.length > 0 && checks.every((check) => run.get(check)?.has(route));
}
function missingResult(id: string, route: string, checks: string[], run: Results | undefined) {
  const lost = checks.filter((check) => !run?.get(check)?.has(route));
  return 'Missing result check: ' + id + ' ' + route + '. No evidence from ' + lost.join(', ');
}
// Compare the manifest with this run only. This needs no base manifest.
// A runner that did not start, such as a browser runner, proves nothing.
export function missingResults(cases: Manifest['cases'], results: Map<string, Results>) {
  return Object.entries(cases).flatMap(([id, { runner, routes, checks = [id] }]) => {
    const run = results.get(runner);
    if (!run) return [];
    return routes
      .filter((route) => !witnessed(run, checks, route))
      .map((route) => missingResult(id, route, checks, run));
  });
}
// Compare this run with the manifest. A new size, or a name with a typo, must not
// pass without a case that requires it. A name counts only for its own runner.
export function unknownResults(cases: Manifest['cases'], results: Map<string, Results>) {
  return [...results].flatMap(([runner, run]) => {
    const declared = new Set(
      Object.entries(cases).flatMap(([id, { runner: owner, checks = [id] }]) =>
        owner === runner ? checks : []
      )
    );
    return [...run.keys()]
      .filter((check) => !declared.has(check))
      .map(
        (check) =>
          `Unknown result check ${JSON.stringify(check)} from ${runner}. Add the name to checks in a ${runner} case in scripts/bench/action-cases.json, or correct the name passed to checked().`
      );
  });
}
export function verifiedHandlers(cases: Manifest['cases'], results: Map<string, Results>) {
  const verified = new Set<string>();
  for (const [id, scenario] of Object.entries(cases)) {
    const run = results.get(scenario.runner);
    for (const route of scenario.routes) {
      if (route.startsWith('handler:') && witnessed(run, scenario.checks ?? [id], route))
        verified.add(route);
    }
  }
  return verified;
}

// Name the fix for a callback that a factory returns. Its sibling can have a passing check.
function newGap(route: string) {
  const [, factory, member] = /^handler:[^:]+:(\w+)\.(.+)$/.exec(route) ?? [];
  if (!factory) return 'New gap: ' + route;
  if (member!.startsWith('[unknown'))
    return (
      'New gap: ' +
      route +
      '. No frame can verify this part of the object from ' +
      factory +
      '. Return each callback as one named function, or give a reason in exclusions.'
    );
  return (
    'New gap: ' +
    route +
    '. A check of another callback from ' +
    factory +
    ' does not cover ' +
    member +
    '. Add this route to a case in scripts/bench/action-cases.json with a frame from ' +
    member +
    ', or give a reason in exclusions. A frame counts only if one named function supplies ' +
    member +
    '.'
  );
}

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
      if (witnessed(run, checks, route)) verified.add(route);
      else if (run || !old.has(route)) errors.push(missingResult(id, route, checks, run));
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
      errors.push(newGap(route));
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
    return symbols.flatMap((symbol) => {
      if (!inputs.has(symbol)) throw new Error('Missing input handler ' + name + ':' + symbol);
      // Each callback that a factory returns is a separate route, on the base and the head.
      const members = [...inputs.keys()].filter((input) => input.startsWith(symbol + '.'));
      return [symbol, ...members].map((id) => 'handler:' + name + ':' + id);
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

export function scenarioEnvironment(name: string, output: string, collectWork = false) {
  return {
    ...process.env,
    // Keep direct caller locations for hook wrappers. Limit this option
    // to the read tests that collect evidence. Timing runs stay unchanged.
    ...(name === 'reads' ? { BUN_JSC_useTailCalls: '0' } : {}),
    ACTION_EVIDENCE_DIR: output,
    ACTION_WORK: collectWork ? '1' : '0',
    EDIT_BROWSER_BENCH_BURST_SCENARIO: 'editing-ordered-type',
  };
}

function runScenario(name: string, output: string, collectWork = false) {
  execFileSync(process.execPath, runners[name]!, {
    stdio: ['ignore', collectWork || name === 'typing' ? 'pipe' : 'inherit', 'inherit'],
    env: scenarioEnvironment(name, output, collectWork),
  });
}

export function runCases(dir: string, names: string[], run = runScenario, collectWork = false) {
  const missing: string[] = [];
  const { witnessedRoutes } = handlerAttribution(handlers, (name) => file(editor + name));
  const results = new Map<string, Results>();
  // Keep the routes that each check names, even without a handler frame.
  // The missing frame already has its own error.
  const claimed = new Map<string, Results>();
  const callers = new Set<string>();
  for (const name of names) {
    const output = join(dir, name);
    mkdirSync(output);
    run(name, output, collectWork);
    const data: Results = new Map();
    const claims: Results = new Map();
    const lines = (name: string) =>
      existsSync(join(output, name)) ? file(join(output, name)).trim().split('\n') : [];
    for (const line of lines('results')) {
      const { action, routes, frames = [] } = JSON.parse(line);
      // The browser runners observe visible outcomes across a process boundary.
      // Other handlers must execute in the test that claims their routes.
      const visibleRoute =
        name === 'selection' && action === 'drag'
          ? 'handler:surface-pointer.ts:onPointerMove'
          : name === 'typing' && action === 'typing'
            ? 'handler:surface-input.ts:createBeforeInputHandler'
            : undefined;
      const kept = witnessedRoutes(routes, frames);
      if (visibleRoute && routes.includes(visibleRoute) && !kept.includes(visibleRoute))
        kept.push(visibleRoute);
      if (data.has(action))
        missing.push(
          'Duplicate result for ' + name + ' check ' + action + '. Use a distinct check name.'
        );
      for (const route of routes) {
        if (!kept.includes(route))
          missing.push(
            'No frame for ' +
              route +
              ' in ' +
              name +
              ' check ' +
              action +
              '. Pass editorFrames() from a spy reached by this handler to checked().' +
              (/^handler:[^:]+:\w+\./.test(route)
                ? ' A frame counts only if one named function in the factory supplies this callback.'
                : '')
          );
      }
      data.set(action, new Set(kept));
      claims.set(action, new Set(routes));
    }
    for (const line of lines('callers')) callers.add(line);
    results.set(name, data);
    claimed.set(name, claims);
  }
  return { results, claimed, callers, missing };
}

type InputBaseline = { handlers: Handlers; manifest: Manifest };

// Formatting changes to a fixture description cannot stand in for a new check.
const sameCase = (left: Scenario | undefined, right: Scenario) => {
  const normalized = (item: Scenario | undefined) =>
    item &&
    JSON.stringify([
      item.runner,
      item.fixture.trim().replace(/\s+/g, ' '),
      item.expected.trim().replace(/\s+/g, ' '),
      item.limits.trim().replace(/\s+/g, ' '),
      [...item.routes].sort(),
      [...(item.checks ?? [])].sort(),
      [...(item.callers ?? [])].sort(),
    ]);
  return normalized(left) === normalized(right);
};

// A file can contain many independent handlers. An inventory change for
// one handler must not excuse changes to the others or to a registration.
// Existing scenarios need a reviewed update when the handler changes.
export function pendingInputs(
  name: string,
  changes: readonly string[],
  prior: InputBaseline,
  current: InputBaseline,
  results: Map<string, Results>
) {
  return changes.filter((input) => {
    const symbol = input.replace(/^callback:/, '');
    // A returned callback, such as createKeys.onDown, uses the registration of its factory.
    const [owner] = symbol.split('.') as [string];
    if (!current.handlers[name]?.includes(owner)) return true;
    const route = 'handler:' + name + ':' + symbol;
    return !Object.entries(current.manifest.cases).some(([id, scenario]) => {
      if (!scenario.routes.includes(route)) return false;
      const previous = prior.manifest.cases[id];
      if (prior.handlers[name]?.includes(owner) && sameCase(previous, scenario)) return false;
      const run = results.get(scenario.runner);
      const checks = scenario.checks ?? [id];
      return checks.length > 0 && checks.every((check) => run?.get(check)?.has(route));
    });
  });
}

// Export for tests with a small repository. The commands call it through main().
export function inspect(
  base: string | undefined,
  prior: InputBaseline | null,
  manifest: Manifest,
  callers: Set<string>,
  results: Map<string, Results>
) {
  const roots = ['packages/core/src', 'packages/react/src', 'packages/vue/src'];
  // The hook reads only changed and untracked files. A separate inventory
  // command includes existing consumers without starting a process for each file.
  const paths = new Set([
    ...(base
      ? git('diff', '--no-renames', '--name-only', '-z', base, '--', ...roots).split('\0')
      : []),
    ...git(
      'ls-files',
      '-z',
      ...(base ? [] : ['--cached']),
      '--others',
      '--exclude-standard',
      '--',
      ...roots
    ).split('\0'),
  ]);
  const listeners = listenerReport();
  const verified = verifiedHandlers(manifest.cases, results);
  let total = 0;
  // Show whether a total of zero had files to inspect. An inspected file is not a tested file.
  const files = { inspected: 0, withChangedConsumers: 0 };
  const errors: string[] = [];
  const unverified: { kind: string; path: string; line: number }[] = [];
  const expected = new Set(Object.values(manifest.cases).flatMap((c) => c.callers ?? []));
  for (const label of expected) {
    if (![...callers].some((site) => site.replace(/:\d+:/, ':') === label))
      errors.push('Missing caller: ' + label);
  }
  for (const path of paths) {
    if (!/\.tsx?$/.test(path) || /\/__tests__\/|\.(test|spec)\./.test(path)) continue;
    const before =
      base && git('ls-tree', '--name-only', base, path) ? git('show', base + ':' + path) : '';
    const after = existsSync(path) ? file(path) : '';
    const name = path.startsWith(editor) ? path.slice(editor.length) : path;
    const inputs = new Set([
      ...(prior?.handlers[name] ?? []),
      ...(handlers[name as keyof typeof handlers] ?? []),
    ]);
    const changes = changedSites(path, before, after, [...inputs]);
    if (path.startsWith(editor))
      inspectListeners(
        listeners,
        name,
        changes.listeners,
        handlers[name as keyof typeof handlers] ?? [],
        verified
      );
    files.inspected++;
    if (changes.consumers.length) files.withChangedConsumers++;
    total += changes.consumers.length;
    for (const site of unverifiedConsumers(path, changes.consumers, expected, callers)) {
      unverified.push({ kind: site.kind, path, line: site.line });
    }
    if (!prior || !path.startsWith(editor) || !changes.inputs.length) continue;
    const remaining = pendingInputs(name, changes.inputs, prior, { handlers, manifest }, results);
    if (!remaining.length) continue;
    const review = path + '@' + (after ? git('hash-object', path) : 'deleted');
    const unresolved = remaining.filter((id) => changes.unresolved.includes(id));
    if (!manifest.reviews[review]?.trim())
      errors.push(
        'Review input changes: ' +
          [...new Set(remaining.map((id) => id.replace(/^callback:/, '')))].join(', ') +
          (unresolved.length
            ? '. No one named function in the factory supplies ' +
              unresolved.join(', ') +
              ', so any edit to this file needs a reason'
            : '') +
          '. Test changed handlers and registrations. Explain removed or unchanged routes in action-cases.json reviews under ' +
          review
      );
  }
  return { errors, unverified, total, files, listeners };
}

export function validateArgs(args: string[]) {
  if (args.length === 1 && args[0] === '--work') return;
  const triage = args.includes('--triage');
  const coverage = args.includes('--coverage');
  const valid = new Set(
    triage
      ? ['--triage', '--strict', '--base', '--compare-work']
      : coverage
        ? ['--coverage', '--list', '--browser', '--base']
        : ['--consumers', '--base', '--list']
  );
  const seen = new Set<string>();
  for (let i = 0; i < args.length; i++) {
    const flag = args[i]!;
    if (!valid.has(flag) || seen.has(flag))
      throw new Error('Invalid or repeated action flag: ' + flag);
    seen.add(flag);
    if (flag === '--base' && (!args[++i]?.trim() || args[i]!.startsWith('-')))
      throw new Error('--base requires a revision');
    if (flag === '--compare-work' && (!args[++i]?.trim() || args[i]!.startsWith('-')))
      throw new Error('--compare-work requires a work report');
  }
  if (!coverage && seen.has('--list') && seen.has('--base'))
    throw new Error('Use --consumers --list for all sites or --consumers --base for changed sites');
  if (!triage && !coverage && !seen.has('--consumers'))
    throw new Error('Use bun run bench:actions --triage, --coverage, --work, or --consumers');
}

function measuredWork(dir: string, results: Map<string, Results>) {
  const executed = results.get('reads')!;
  for (const [id, scenario] of Object.entries<Scenario>(cases.cases)) {
    if (scenario.runner !== 'reads') continue;
    for (const check of scenario.checks ?? [id])
      if (!scenario.routes.every((route) => executed.get(check)?.has(route)))
        throw new Error('Missing action check: ' + check);
  }
  const rows = file(join(dir, 'reads', 'work'))
    .trim()
    .split('\n')
    .flatMap((line) => JSON.parse(line));
  return workReport(rows);
}

export function main(args: string[], run = runScenario) {
  let dir: string | undefined;
  const triage = args.includes('--triage');
  const strict = args.includes('--strict');
  let base: string | undefined;
  let stage = 'Use --triage [--strict] [--base <revision>] [--compare-work <file>].';
  const evidence: Evidence = {};
  const errors: string[] = [];
  try {
    validateArgs(args);
    stage = 'Could not create the temporary evidence directory.';
    dir = mkdtempSync(join(tmpdir(), 'editor-actions-'));
    stage = 'Could not compare revisions.';
    if (args.includes('--work')) {
      const { results } = runCases(dir, ['reads'], run, true);
      process.stdout.write(JSON.stringify(measuredWork(dir, results)) + '\n');
      return;
    }
    const index = args.indexOf('--base');
    const quick = args.includes('--consumers');
    const allConsumers = quick && args.includes('--list');
    base = allConsumers
      ? undefined
      : git('merge-base', 'HEAD', index < 0 ? 'origin/main' : args[index + 1]!);
    const prior = !quick && base ? baseline(base, dir) : null;
    const names = quick
      ? ['reads']
      : ['reads', 'format', ...(args.includes('--browser') ? ['selection', 'typing'] : [])];
    stage = 'Could not run the generated action checks.';
    const { results, claimed, callers, missing: unwitnessed } = runCases(dir, names, run, triage);
    stage = 'Could not inspect changed consumers.';
    const {
      unverified,
      errors: missing,
      total,
      files,
      listeners,
    } = inspect(base, prior, cases, callers, results);
    // compare() finds lost checks when it has the base manifest. Otherwise, use this evidence.
    const lost = prior ? [] : missingResults(cases.cases, claimed);
    const unknown = unknownResults(cases.cases, results);
    errors.push(...unwitnessed, ...lost, ...unknown, ...missing);
    evidence.consumers = { total, unverified, files };
    if (!triage) {
      if (allConsumers)
        process.stdout.write(
          `${total - unverified.length} of ${total} consumer sites have action evidence. ${unverified.length} unverified.\n`
        );
      for (const { kind, path, line } of unverified) {
        const warning = `Unverified ${kind} at ${path}:${line}. Test active and inactive consumers.`;
        if (allConsumers) process.stdout.write(warning + '\n');
        else console.warn('[advisory] ' + warning);
      }
      if (allConsumers) process.stdout.write(describeListeners(listeners) + '\n');
      for (const warning of listeners.warnings) {
        if (allConsumers) process.stdout.write(warning + '\n');
        else console.warn('[advisory] ' + warning);
      }
    }
    if (prior) {
      stage = 'Could not check action evidence.';
      const head = [...inventory(), ...procedural('.', handlers)];
      const report = compare(prior.routes, head, prior.manifest, cases, results);
      evidence.routes = report;
      errors.push(
        ...report.errors,
        ...lostRegistrations(prior.manifest, cases, prior.handlers, handlers, (path) =>
          existsSync(path) ? file(path) : ''
        )
      );
      if (triage) {
        stage = 'Missing or invalid work measurements. Run bun run bench:actions --work.';
        evidence.work = measuredWork(dir, results);
        const fileIndex = args.indexOf('--compare-work');
        if (fileIndex >= 0) {
          stage = 'Could not read the file for --compare-work. Check the file path.';
          const contents = file(args[fileIndex + 1]!);
          stage = 'Invalid baseline. Generate the file with bun run bench:actions --work.';
          const before = parseWork(contents);
          stage = 'Generate both reports with the same fixture and runtime version.';
          evidence.comparison = compareWork(evidence.work, before);
        }
        stage = 'Could not read all editor action observations.';
        const summary = triageReport(base, strict, problemsIn(dir), errors, evidence);
        process.stdout.write(JSON.stringify(summary) + '\n');
        if (summary.status === 'failed') process.exitCode = 1;
        return;
      }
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
  } catch (error) {
    if (!triage) throw error;
    // The test runner writes the full failure to stderr. Do not copy
    // stack traces or arbitrary child output into a machine-readable report.
    console.error(error instanceof Error ? error.message : 'Action check failed');
    const summary = failedTriage(dir, base, strict, stage, evidence, errors);
    process.stdout.write(JSON.stringify(summary) + '\n');
    process.exitCode = 1;
  } finally {
    if (dir) rmSync(dir, { recursive: true, force: true });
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
