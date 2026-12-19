// Compare a complete editor run with recorded evidence. Only matching text
// differences qualify. Reader divergence, export errors and exceptions always fail.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { isDeepStrictEqual } from 'node:util';
import { expectedResult, orders, partial, populated, scenarios, type Result } from './cases.ts';
import { histories } from './history.ts';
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

type Failure = {
  issue: string;
  checkpoint: string;
  readers: string[];
  kind: string;
  expected: Result | string[];
  actual: Result | string[];
};

export type Evidence = { id: string; failure?: Failure };
type Trial = { id: string; run: () => Promise<Failure | null> };

export function* editorTrials(): Generator<Trial> {
  for (const [group, fixtures] of Object.entries({ offline: scenarios, partial, populated })) {
    for (const scenario of fixtures) {
      for (const ids of orders) {
        const id = `${group}/${scenario.name}, A=${ids.alice}, B=${ids.bob}`;
        yield {
          id,
          async run() {
            const expected = expectedResult(scenario, ids);
            const actual = await editorReplay(scenario, ids);
            const checkpoint = firstDifference(expected, actual);
            if (!checkpoint) return null;
            const before = expected[checkpoint],
              after = actual[checkpoint];
            assert(before && after, id + ' missing checkpoint ' + checkpoint);
            const issue =
              group === 'populated'
                ? 'PB-01'
                : scenario.name === 'restore the joined break'
                  ? 'PB-05'
                  : '#2947';
            const readers =
              checkpoint === 'received'
                ? [scenario.delivery?.to === 'alice' ? 'Alice' : 'Bob']
                : ['Alice', 'Bob', 'fresh', 'DOCX'];
            return { issue, checkpoint, readers, kind: classify(before, after), expected, actual };
          },
        };
      }
    }
  }
  for (const scenario of histories()) {
    yield {
      id: 'history/' + scenario.name,
      async run() {
        const diff = await checkEditorHistory(scenario);
        if (!diff) return null;
        return {
          ...diff,
          readers: [...diff.readers, 'fresh', 'DOCX'],
          issue: diff.checkpoint === 'join' ? '#2947' : 'PB-10',
          kind: classify(diff.expected, diff.actual),
        };
      },
    };
  }
}

// Include successful schedules too. Removing a passing control must fail.
export function readEvidence() {
  const raw = readFileSync(new URL('./known-failures.jsonl', import.meta.url), 'utf8');
  return raw
    .trim()
    .split('\n')
    .map((line): Evidence => {
      const row = JSON.parse(line);
      assert(typeof row?.id === 'string' && row.id.length, 'Invalid schedule ID');
      return row;
    });
}

export function checkInventory(trials: { id: string }[], evidence: Evidence[]) {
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
  return byId;
}

export async function checkTrial(trial: Trial, record: Evidence) {
  const id = trial.id;
  assert.equal(record.id, id);
  try {
    const failure = await trial.run();
    if (failure === null) return { id, status: record.failure ? 'stale' : 'matched' };
    if (isDeepStrictEqual(failure, record.failure)) return { id, status: 'known' };
    return { id, status: record.failure ? 'changed' : 'new', failure, previous: record.failure };
  } catch (error) {
    return { id, status: 'incomplete', error: String(error) };
  }
}

export async function verifyBaseline() {
  const trials = [...editorTrials()];
  const records = checkInventory(trials, readEvidence());
  const known: string[] = [];
  const problems = [];
  let matched = 0;
  for (const trial of trials) {
    const result = await checkTrial(trial, records.get(trial.id)!);
    if (result.status === 'matched') matched++;
    else if (result.status === 'known') known.push(trial.id);
    else problems.push(result);
  }
  const total = trials.length;
  assert.equal(matched + known.length + problems.length, total);
  return { total, matched, known, problems };
}
