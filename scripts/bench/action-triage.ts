// Development only. Report observations from generated actions. Never keep
// document identity, input strings, absolute source paths, or raw stacks.
import cases from './action-cases.json';
import { reads } from './read-registry.ts';
import { appendFileSync, existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { compareMeasurements, validMeasurement, type readWork } from './action-report-comment.mjs';
import type { workReport } from './action-report.ts';

interface Observation {
  kind: 'duplicate' | 'limit';
  action: string;
  size: number;
  unit: 'paragraphs' | 'pages';
  runs?: number;
  read: string;
  owner: string;
  counter: string;
  observed: number;
  limit: number;
  callers: string[];
  chains?: string[][];
}

export function sourceLocations(frames: readonly string[]) {
  return [
    ...new Set(
      frames.flatMap(
        (frame) =>
          frame
            .replaceAll('\\', '/')
            .match(
              /packages\/(?:core|pro|react|vue)\/src\/(?:[\w-][\w.-]*\/)*[\w-][\w.-]*\.tsx?:[1-9]\d*/g
            ) ?? []
      )
    ),
  ]
    .filter((site) => site.length <= 180)
    .slice(0, 4);
}

// Generated shortcut and query labels can contain punctuation. Accept only the
// exact routes in the fixture manifest here. The CI work report stays unchanged.
const routes = new Set(Object.values(cases.cases).flatMap((entry) => entry.routes ?? []));

function checkedLabels({ action, read }: Pick<Observation, 'action' | 'read'>) {
  const shortcut = typeof action === 'string' && action.startsWith('key:') && routes.has(action);
  const query = typeof read === 'string' && read.startsWith('query:') && routes.has(read);
  return {
    action: shortcut ? 'shortcut' : action,
    read: query
      ? 'query'
      : typeof read === 'string' && Object.hasOwn(reads, read)
        ? read
        : undefined,
  };
}

export function checkedProblem(problem: Observation) {
  if (problem === null || typeof problem !== 'object' || Array.isArray(problem))
    throw new Error('Invalid editor action observation');
  const { kind, unit, observed, chains, ...row } = problem;
  if (
    !['duplicate', 'limit'].includes(kind) ||
    !['paragraphs', 'pages'].includes(unit) ||
    Object.hasOwn(row, 'phase') ||
    Object.hasOwn(row, 'peak') ||
    !validMeasurement({ runs: 1, ...row, ...checkedLabels(row), phase: kind, peak: observed }) ||
    observed <= row.limit ||
    (chains !== undefined &&
      (!Array.isArray(chains) ||
        !chains.length ||
        chains.length > 4 ||
        chains.some(
          (chain) =>
            !Array.isArray(chain) ||
            !chain.length ||
            chain.length > 4 ||
            chain.some((site) => !row.callers.includes(site))
        )))
  )
    throw new Error('Invalid editor action observation');
  return problem;
}

export function recordProblem(problem: Observation) {
  const directory = process.env.ACTION_EVIDENCE_DIR;
  if (!directory || process.env.ACTION_WORK !== '1') return;
  const callers = sourceLocations(problem.callers);
  const chains = problem.callers
    .map((frame) => sourceLocations([frame]))
    .filter((chain) => chain.length > 1 && chain.every((site) => callers.includes(site)))
    .slice(0, 4);
  const observation = checkedProblem({ ...problem, callers, ...(chains.length ? { chains } : {}) });
  appendFileSync(join(directory, 'problems'), JSON.stringify(observation) + '\n');
}

export function problemsIn(dir: string): Observation[] {
  const path = join(dir, 'reads', 'problems');
  return existsSync(path)
    ? readFileSync(path, 'utf8')
        .trim()
        .split('\n')
        .map((line) => checkedProblem(JSON.parse(line)))
    : [];
}

// Capture recorder failures separately so they cannot hide a real work violation.
// A malformed sample still fails the check, even when the action met its limits.
export function captureProblems(emit: typeof recordProblem) {
  let failed = false;
  return {
    add(problem: Observation) {
      try {
        emit(problem);
      } catch {
        failed = true;
      }
    },
    finish(problems: string[]) {
      if (failed)
        problems.push(
          'Could not record an editor action observation. Check the generated action name and output directory.'
        );
    },
  };
}

export interface Evidence {
  work?: ReturnType<typeof workReport>;
  routes?: { verified: string[]; gaps: string[] };
  consumers?: {
    /** Changed call sites, not files. */
    total: number;
    unverified: { kind: string; path: string; line: number }[];
    /** Source files that differ from the base. A file without a changed site can still need tests. */
    files: { inspected: number; withChangedConsumers: number };
  };
  comparison?: ReturnType<typeof compareWork>;
}

// Compare the same counters as the PR report. A missing baseline row is
// unavailable, never evidence that this action used to do no work.
export function compareWork(
  head: ReturnType<typeof workReport>,
  before: ReturnType<typeof readWork>
) {
  if (
    before.fixture !== head.fixture ||
    before.schema !== head.schema ||
    before.runtime !== head.runtime
  )
    throw new Error('Use the same generated fixture and runtime version for both work reports.');
  return compareMeasurements(head, before);
}

export function triageReport(
  base: string | undefined,
  strict: boolean,
  observations: Observation[],
  errors: string[],
  evidence: Evidence = {}
) {
  const { work, routes, consumers, comparison } = evidence;
  const overBudget = work?.rows.filter((row) => row.peak > row.limit);
  const reasons = [
    { kind: 'unverifiedConsumer', scope: 'changed', count: consumers?.unverified.length ?? 0 },
    {
      kind: 'limit',
      scope: 'measured',
      count: observations.filter((entry) => entry.kind === 'limit').length,
    },
    {
      kind: 'duplicate',
      scope: 'measured',
      count: observations.filter((entry) => entry.kind === 'duplicate').length,
    },
    { kind: 'aboveTarget', scope: 'measured', count: overBudget?.length ?? 0 },
    { kind: 'changedTarget', scope: 'changed', count: comparison?.targets.length ?? 0 },
    { kind: 'newOrIncreasedWarning', scope: 'changed', count: comparison?.changes.length ?? 0 },
    {
      kind: 'unavailableBaseline',
      scope: 'comparison',
      count: comparison?.unavailable.length ?? 0,
    },
    { kind: 'missingWork', scope: 'comparison', count: comparison?.removed.length ?? 0 },
  ].filter((reason) => reason.count > 0);
  const review = reasons.length > 0;
  const failed =
    !work ||
    !routes ||
    !consumers ||
    errors.length > 0 ||
    reasons.some(({ kind }) => kind === 'limit' || kind === 'missingWork') ||
    (strict && review);
  return {
    schema: 1,
    status: failed ? 'failed' : review ? 'review' : 'passed',
    base: base ?? null,
    strict,
    errors,
    reasons,
    observations,
    work: work
      ? {
          fixture: work.fixture,
          runtime: work.runtime,
          measured: work.rows.length,
          overBudget,
          comparison: comparison ?? null,
        }
      : null,
    routes: routes ? { verified: routes.verified.length, unverified: routes.gaps.length } : null,
    changedConsumers: consumers ?? null,
    reproduce: {
      work: 'bun run check:reads',
      owners: 'bun run bench:reads --list',
      consumers: 'bun run bench:actions --consumers' + (base ? ' --base ' + base : ''),
      routes: 'bun run bench:actions --coverage --browser --list' + (base ? ' --base ' + base : ''),
    },
    browser: {
      measured: false,
      interaction: 'bun run bench:edit:browser',
      opening: 'bun run bench:lifecycle:browser',
    },
  };
}

// Keep failures from child processes, including stack traces and paths, on stderr.
// Only code-owned diagnostics may supply more detail in the JSON report.
export function failedTriage(
  dir: string | undefined,
  base: string | undefined,
  strict: boolean,
  stage: string,
  evidence: Evidence,
  errors: string[]
) {
  const messages = [...errors, stage + ' See stderr.'];
  let observations: Observation[] = [];
  if (dir) {
    try {
      observations = problemsIn(dir);
    } catch {
      messages.push('Invalid editor action observations. Run bun run check:reads.');
    }
  }
  return triageReport(base, strict, observations, messages, evidence);
}
