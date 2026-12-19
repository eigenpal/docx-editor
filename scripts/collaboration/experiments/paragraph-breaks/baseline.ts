// Compare a complete editor run with recorded evidence. Only matching text
// differences qualify. Reader divergence, export errors and exceptions always fail.
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync, renameSync, unlinkSync } from 'node:fs';
import { isDeepStrictEqual } from 'node:util';
import { expectedResult, orders, partial, populated, scenarios, type Result } from './cases.ts';
import { histories } from './history.ts';
import { links } from './coverage.ts';
import { checkEditorHistory, editorReplay } from './editor.ts';

export function firstDifference(expected: Result, actual: Result) {
  return (['received', 'joined', 'undone', 'redone'] as const).find(
    (step) => !isDeepStrictEqual(actual[step], expected[step])
  );
}

function classify(expected: string[], actual: string[]) {
  const want = expected.join('');
  const got = actual.join('');
  if (want.length !== got.length) return want.length > got.length ? 'loss' : 'extra text';
  return want === got ? 'paragraph boundary' : 'text order or content';
}

export type Failure = {
  checkpoint: string;
  readers: string[];
  kind: string;
  expected: Result | string[];
  actual: Result | string[];
  format?: { expected: string; actual: string };
};

export type Evidence = { id: string; failure?: Failure & { issue: string } };
type Trial = { id: string; name: string; run: () => Promise<Failure | null> };

export function* editorTrials(): Generator<Trial> {
  for (const [group, fixtures] of Object.entries({ offline: scenarios, partial, populated })) {
    for (const scenario of fixtures) {
      for (const ids of orders) {
        const id = `${group}/${scenario.name}, A=${ids.alice}, B=${ids.bob}`;
        yield {
          id,
          name: scenario.name,
          async run() {
            const expected = expectedResult(scenario, ids);
            const actual = await editorReplay(scenario, ids);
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
      async run() {
        const diff = await checkEditorHistory(scenario);
        if (!diff) return null;
        return {
          ...diff,
          readers: [...diff.readers, 'fresh', 'DOCX'],
          kind: diff.format ? 'formatting' : classify(diff.expected, diff.actual),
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
  for (const { id, name } of trials) {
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

export async function checkTrial(trial: Trial, record: Evidence) {
  const id = trial.id;
  assert.equal(record.id, id);
  try {
    const failure = await trial.run();
    if (failure === null) return { id, status: record.failure ? 'stale' : 'matched' };
    if (!record.failure) return { id, status: 'new', failure };
    const { issue, ...previous } = record.failure;
    if (isDeepStrictEqual(failure, previous)) return { id, status: 'known' };
    return { id, status: 'changed', failure, previous: { issue, ...previous } };
  } catch (error) {
    return { id, status: 'incomplete', error: String(error) };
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
      return status === 'stale' && row.failure ? JSON.stringify({ id: row.id }) : line;
    })
    .join('\n');
}

export async function verifyBaseline(prune = false) {
  const trials = [...editorTrials()];
  const raw = readFileSync(file, 'utf8');
  const records = checkInventory(trials, readEvidence(raw));
  const known: string[] = [];
  const problems = [];
  let matched = 0;
  const results = [];
  for (const trial of trials) {
    const result = await checkTrial(trial, records.get(trial.id)!);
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
  return { total, matched, known, problems, removed };
}
