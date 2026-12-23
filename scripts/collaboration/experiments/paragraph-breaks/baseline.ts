// Compare a complete editor run with recorded evidence. Only exact text and
// formatting differences qualify. Reader divergence and export errors always fail.
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync, renameSync, unlinkSync } from 'node:fs';
import { isDeepStrictEqual } from 'node:util';
import { expectedResult, orders, partial, populated, scenarios, type Result } from './cases.ts';
import { histories } from './history.ts';
import { links } from './coverage.ts';
import { compareRecords, inheritedReview, readBaseRecords } from './review-records.ts';
import { checkEditorHistory, editorReplay } from './editor.ts';
import {
  checkReadings,
  historySteps,
  type ObserveRead,
  type Position,
  type ReplayText,
  type Schedule,
} from './readings.ts';

export function firstDifference(expected: Result, actual: Result) {
  return (['received', 'joined', 'undone', 'redone'] as const).find(
    (step) => !isDeepStrictEqual(actual[step], expected[step])
  );
}

export function classify(expected: string[], actual: string[]) {
  const want = expected.join('');
  const got = actual.join('');
  if (want.length !== got.length) return want.length > got.length ? 'loss' : 'extra text';
  if (want !== got) return 'text order or content';
  return isDeepStrictEqual(expected, actual) ? 'formatting' : 'paragraph boundary';
}

export type Failure = {
  checkpoint: string;
  readers: string[];
  kind: string;
  expected: Result | string[];
  actual: Result | string[];
  format?: { expected: string; actual: string };
};

type HistoryStep = [step: string, paragraphs: string[], bold?: string];
export type Evidence = {
  id: string;
  history?: HistoryStep[];
  failure?: Failure & { issue: string };
  review?: { change: string; reason: string };
};
type Expectation = (checkpoint: string, expected: Result | string[], bold?: string) => void;
type Trial = {
  id: string;
  name: string;
  schedule?: Schedule;
  run: (observe: Expectation, read: ObserveRead) => Promise<Failure | null>;
};
type EditorTrial = Trial & { schedule: Schedule };

export function* editorTrials(): Generator<EditorTrial> {
  for (const [group, fixtures] of Object.entries({ offline: scenarios, partial, populated })) {
    for (const scenario of fixtures) {
      for (const ids of orders) {
        const id = `${group}/${scenario.name}, A=${ids.alice}, B=${ids.bob}`;
        yield {
          id,
          name: scenario.name,
          schedule: {
            requirement: scenario.requirement,
            actors: { ...ids },
            delivery: !scenario.delivery
              ? 'offline'
              : scenario.delivery.to === 'alice'
                ? 'Bob to Alice'
                : 'Alice to Bob',
            ...(scenario.delivery
              ? { receivedBy: scenario.delivery.to === 'alice' ? 'Alice' : 'Bob' }
              : {}),
          },
          async run(observe, read) {
            const expected = expectedResult(scenario, ids);
            // Pair records cover the complete schedule, even at the first difference.
            for (const step of Object.keys(expected)) observe(step, expected);
            const actual = await editorReplay(scenario, ids, read);
            const checkpoint = firstDifference(expected, actual);
            if (!checkpoint) return null;
            const before = expected[checkpoint],
              after = actual[checkpoint];
            assert(before && after, id + ' missing checkpoint ' + checkpoint);
            const readers =
              checkpoint === 'received'
                ? [scenario.delivery?.to === 'alice' ? 'Alice' : 'Bob']
                : ['Alice', 'Bob', 'fresh', 'DOCX'];
            return { checkpoint, readers, kind: classify(before, after), expected, actual };
          },
        };
      }
    }
  }
  for (const scenario of histories()) {
    yield {
      id: 'history/' + scenario.name,
      name: scenario.name,
      schedule: {
        requirement: scenario.requirement,
        actors: { alice: scenario.alice, bob: scenario.bob, carol: scenario.carol },
        history: historySteps(scenario),
        delivery:
          scenario.kind === 'restoration' ? 'Z ' + scenario.timing + ' undo' : scenario.source,
      },
      async run(expectation, read) {
        const diff = await checkEditorHistory(scenario, { expectation }, read);
        if (!diff) return null;
        return {
          ...diff,
          readers: [...diff.readers, 'fresh', 'DOCX'],
          kind: classify(diff.expected, diff.actual),
        };
      },
    };
  }
}

const file = new URL('./known-failures.jsonl', import.meta.url);
// Include successful schedules too. Removing a passing control must fail.
export function readEvidence(raw = readFileSync(file, 'utf8')) {
  return raw
    .trim()
    .split('\n')
    .map((line): Evidence => {
      const row = JSON.parse(line);
      assert(typeof row?.id === 'string' && row.id.length, 'Invalid schedule ID');
      if (row.id.startsWith('history/'))
        assert(Array.isArray(row.history) && row.history.length, 'Missing history for ' + row.id);
      if ('failure' in row)
        assert(typeof row.failure?.issue === 'string', 'Missing issue for ' + row.id);
      return row;
    });
}

export function checkInventory(trials: { id: string; name?: string }[], evidence: Evidence[]) {
  for (const rows of [trials, evidence]) {
    const ids = new Set<string>();
    for (const { id } of rows) {
      assert(!ids.has(id), 'Duplicate schedule ' + id);
      ids.add(id);
    }
    assert(ids.size, 'Empty schedule');
  }
  const byId = new Map(evidence.map((row) => [row.id, row]));
  const required = new Set(trials.map((t) => t.id));
  for (const id of byId.keys()) assert(required.has(id), 'Missing schedule ' + id);
  for (const id of required) assert(byId.has(id), 'Missing baseline entry ' + id);
  for (const trial of trials) {
    const { id, name } = trial;
    if ('run' in trial)
      assert('schedule' in trial && trial.schedule, 'Missing reader plan for ' + id);
    const failure = byId.get(id)?.failure;
    if (!failure) continue;
    // Reviewers assign the reference. Never infer an issue from actual output.
    const issue = failure.issue;
    assert(
      /^#[1-9]\d*$/.test(issue) ||
        (issue.startsWith('PB-') && name && links[issue]?.cases?.includes(name)),
      'Invalid issue or unrelated scenario for ' + id
    );
  }
  return byId;
}

type Trace = {
  verified: Position[];
  samples?: (Position & { expected: ReplayText; actual: ReplayText })[];
  failure?: Failure;
};

export async function checkTrial(trial: Trial, record: Evidence, trace?: Trace, retired?: Failure) {
  const id = trial.id;
  assert.equal(record.id, id);
  let nextRead: ReturnType<typeof checkReadings>['nextRead'] | undefined;
  try {
    const observed = new Map<string, { expected: Result | string[]; bold: string }>();
    const history: HistoryStep[] = [];
    const readings = trial.schedule && checkReadings(trial.schedule, record);
    nextRead = readings?.nextRead;
    const read: ObserveRead = (reading) => {
      assert(readings, 'Missing reader plan');
      if (trace?.samples)
        assert.equal(trace.samples.length, trace.verified.length + 1, 'Missing trace sample');
      readings.observe(reading);
      const { checkpoint, reader, view } = reading;
      trace?.verified.push({ checkpoint, reader, view });
    };
    if (trace?.samples) {
      const { samples } = trace;
      read.sample = (where, actual) => {
        assert.deepEqual(where, nextRead?.(), 'Unexpected trace sample');
        assert.equal(samples.length, trace.verified.length, 'Repeated trace sample');
        const plan = observed.get(where.checkpoint);
        assert(plan, 'Missing expectation at ' + where.checkpoint);
        // Pair expectations describe the whole schedule. Histories give
        // one checkpoint at a time and include the text with direct bold.
        const { expected, bold } = plan;
        const paragraphs = Array.isArray(expected)
          ? expected
          : expected[where.checkpoint as keyof Result];
        assert(paragraphs, 'Missing paragraphs at ' + where.checkpoint);
        samples.push({
          ...where,
          expected: { paragraphs, ...(Array.isArray(expected) && { bold }) },
          actual,
        });
      };
    }
    const failure = await trial.run((step, expected, bold = '') => {
      assert(!observed.has(step), 'Duplicate checkpoint ' + step);
      observed.set(step, { expected, bold });
      if (Array.isArray(expected)) history.push(bold ? [step, expected, bold] : [step, expected]);
    }, read);
    if (trace?.samples)
      assert.equal(trace.samples.length, trace.verified.length, 'Unverified trace sample');
    readings?.finish(failure, [...observed.keys()]);
    if (trace && failure) trace.failure = failure;
    if (record.history) {
      // An earlier loss can prevent undo from running. On a correction, verify
      // every newly reached expectation before retiring the earlier failure.
      if (!failure) assert.equal(history.length, record.history.length, 'Incomplete history');
      const previous = record.history.slice(0, history.length);
      if (!isDeepStrictEqual(history, previous))
        return { id, status: 'changed expectation', previous, current: history };
    }
    if (failure === null) {
      const prior = record.failure ?? retired;
      if (!prior) return { id, status: 'matched' };
      // Changing the expected result to match a defect must never make it prunable.
      const { checkpoint, expected, format } = prior;
      const current = observed.get(checkpoint);
      assert(current, 'Missing recorded checkpoint ' + checkpoint);
      const previous = { expected, bold: format?.expected ?? '' };
      if (!isDeepStrictEqual(current, previous))
        return { id, status: 'changed expectation', checkpoint, previous, current };
      return { id, status: record.failure ? 'stale' : 'matched' };
    }
    if (!record.failure) return { id, status: 'new', failure };
    const { issue, ...previous } = record.failure;
    if (isDeepStrictEqual(failure, previous)) return { id, status: 'known' };
    return { id, status: 'changed', failure, previous: { issue, ...previous } };
  } catch (error) {
    return { id, status: 'incomplete', error: String(error), nextRead: nextRead?.() };
  }
}

// Preserve each untouched line byte for byte. Never accept candidate failures.
export function removeResolved(raw: string, results: { id: string; status: string }[]) {
  const rows = readEvidence(raw);
  assert.equal(results.length, rows.length, 'Incomplete run');
  const byId = new Map(results.map((r) => [r.id, r.status]));
  assert.equal(byId.size, rows.length, 'Duplicate result');
  return raw
    .split('\n')
    .map((line, i) => {
      if (!line) return line;
      const row = rows[i]!;
      const status = byId.get(row.id);
      assert(status && status !== 'incomplete', 'Incomplete run');
      if (status !== 'stale' || !row.failure) return line;
      delete row.failure;
      delete row.review;
      return JSON.stringify(row);
    })
    .join('\n');
}

async function reportTrial(
  trial: EditorTrial,
  record: Evidence,
  retired?: Failure,
  capture = false
) {
  const trace: Trace = { verified: [], samples: capture ? [] : undefined };
  const result = await checkTrial(trial, record, trace, retired);
  const { requirement, actors, delivery, receivedBy } = trial.schedule;
  const failure = trace.failure;
  const position = trace.verified.find((read) => read.checkpoint === failure?.checkpoint);
  const at = (value: Result | string[]) =>
    Array.isArray(value) ? value : value[failure!.checkpoint as keyof Result];
  const first = failure &&
    position && {
      ...position,
      kind: failure.kind,
      expected: at(failure.expected),
      actual: at(failure.actual),
      format: failure.format,
    };
  return {
    result,
    detail: {
      id: trial.id,
      requirement,
      actors,
      delivery,
      receivedBy,
      status: result.status,
      reads: trace.verified.length,
      ...(trace.samples && { trace: trace.samples }),
      first,
      nextRead: result.nextRead,
      error: result.error,
      ...(result.status === 'changed' ? { previous: result.previous } : {}),
      ...(result.status === 'changed expectation'
        ? { checkpoint: result.checkpoint, previous: result.previous, current: result.current }
        : {}),
    },
    verified: trace.verified,
  };
}

// Check the entire inventory before narrowing a run. A missing fixture
// must never turn a strict replay into a smaller successful result.
export function replayPlan() {
  const trials = [...editorTrials()];
  const records = checkInventory(trials, readEvidence());
  return trials.map((trial) => ({
    id: trial.id,
    ...trial.schedule,
    async run(capture = false) {
      const { detail, verified } = await reportTrial(
        trial,
        records.get(trial.id)!,
        undefined,
        capture
      );
      return { ...detail, verified };
    },
  }));
}

export async function replayTrial(id: string) {
  return replayPlan()
    .find((entry) => entry.id === id)
    ?.run();
}

export async function verifyBaseline(prune = false, base?: string) {
  const trials = [...editorTrials()];
  const raw = readFileSync(file, 'utf8');
  const records = checkInventory(trials, readEvidence(raw));
  const retired = base
    ? compareRecords(
        readEvidence(readBaseRecords(base)),
        records,
        inheritedReview(base, readEvidence)
      )
    : undefined;
  const known: string[] = [];
  const problems = [];
  let matched = 0;
  const results = [];
  const observations = [];
  for (const trial of trials) {
    const { result, detail } = await reportTrial(
      trial,
      records.get(trial.id)!,
      retired?.get(trial.id)
    );
    observations.push(detail);
    results.push(result);
    if (result.status === 'matched') matched++;
    else if (result.status === 'known') known.push(trial.id);
    else problems.push(result);
  }
  const total = trials.length;
  assert.equal(matched + known.length + problems.length, total);
  let removed = 0;
  if (prune && !problems.some((p) => p.status === 'incomplete')) {
    const updated = removeResolved(raw, results);
    if (updated !== raw) {
      const tmp = new URL('./known-failures.' + process.pid + '.tmp', file);
      writeFileSync(tmp, updated, { flag: 'wx' });
      try {
        assert(readFileSync(file, 'utf8') === raw, 'Baseline changed during the run');
        renameSync(tmp, file);
      } catch (error) {
        unlinkSync(tmp);
        throw error;
      }
      removed = results.filter((r) => r.status === 'stale').length;
    }
  }
  return { total, matched, known, problems, removed, observations };
}
