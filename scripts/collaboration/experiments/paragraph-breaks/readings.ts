// Compare the work that ran with a plan made before the first editor opens.
// Keep object identities local. An exact replay can also report synthetic text.
import assert from 'node:assert/strict';
import { isDeepStrictEqual } from 'node:util';
import type { Evidence, Failure } from './baseline.ts';
import type { HistoryCase } from './history.ts';

export interface Reading {
  checkpoint: string;
  reader: string;
  view: 'live' | 'DOCX';
  room: object;
  editor: object;
  reopened?: object;
}

export interface ReplayText {
  paragraphs: string[];
  /** Omit this field when the scenario does not check direct bold. */
  bold?: string;
}

export interface ObserveRead {
  (read: Reading): void;
  /** Sample the same read before comparison. A failed read never counts as verified. */
  sample?(where: Position, actual: ReplayText): void;
}

export interface Schedule {
  requirement: string;
  actors: { alice: number; bob: number; carol?: number };
  delivery: string;
  receivedBy?: string;
  history?: string[];
}

export function historySteps(scenario: HistoryCase) {
  if (scenario.kind === 'restoration') {
    const author = scenario.action === 'redo' ? 'author undo' : 'second edit';
    return ['join', author, 'author history', 'join undo', 'edit both paragraphs'];
  }
  const steps = ['join', 'Carol receives', 'Carol edits', 'join undo', 'join redo'];
  return scenario.source === 'late' ? steps : ['before join', ...steps];
}

const pair = ['Alice', 'Bob'];
const all = [...pair, 'Carol'];
const historyReaders = new Map([
  ['before join', pair],
  ['join', pair],
  ['author undo', ['Alice']],
  ['second edit', ['Alice']],
  ['author history', pair],
  ['Carol receives', all],
  ['Carol edits', all],
  ['join undo', all],
  ['join redo', all],
  ['edit both paragraphs', all],
]);

export type Position = Pick<Reading, 'checkpoint' | 'reader' | 'view'>;

function labelOf(position: Position) {
  return position.checkpoint + '/' + position.reader + '/' + position.view;
}

function plan(schedule: Schedule, record: Evidence) {
  const reads: Position[] = [];
  const endpoints = new Map<string, number>();
  const checkpoint = (step: string, actors: string[]) => {
    assert(!endpoints.has(step), 'Duplicate planned checkpoint ' + step);
    for (const actor of [...actors, 'fresh']) {
      reads.push({ checkpoint: step, reader: actor, view: 'live' });
      reads.push({ checkpoint: step, reader: actor, view: 'DOCX' });
    }
    endpoints.set(step, reads.length);
  };

  if (schedule.actors.carol !== undefined) {
    assert(record.history?.length, 'Missing history');
    assert(schedule.history?.length, 'Missing history plan');
    assert.deepEqual(
      record.history.map(([step]) => step),
      schedule.history,
      'Changed history plan'
    );
    for (const step of schedule.history) {
      const readers = historyReaders.get(step);
      assert(readers, 'Unknown history checkpoint ' + step);
      checkpoint(step, readers);
    }
  } else {
    assert(!record.history, 'Unexpected history');
    if (schedule.receivedBy) checkpoint('received', [schedule.receivedBy]);
    for (const step of ['joined', 'undone', 'redone']) checkpoint(step, pair);
  }
  return { reads, endpoints };
}

export function checkReadings(schedule: Schedule, record: Evidence) {
  const { reads, endpoints } = plan(schedule, record);
  const assigned = new WeakSet<object>();
  const participants = new Map<string, { editor: object; room: object }>();
  const reopened = new WeakSet<object>();
  let count = 0;
  let end = reads.length;
  const observe: ObserveRead = ({ checkpoint, reader, view, editor, room, reopened: pkg }) => {
    const label = labelOf({ checkpoint, reader, view });
    const expected = count < reads.length ? labelOf(reads[count]!) : 'end';
    assert.equal(label, expected, 'Expected ' + expected + ', got ' + label);
    const key = reader === 'fresh' ? checkpoint + '/fresh' : reader;
    const previous = participants.get(key);
    if (previous) {
      assert(previous.editor === editor && previous.room === room, 'Reader changed at ' + label);
    } else {
      assert(!assigned.has(room) && !assigned.has(editor), 'Reused participant at ' + label);
      participants.set(key, { editor, room });
      assigned.add(editor);
      assigned.add(room);
    }
    if (view === 'DOCX') {
      assert(pkg && !reopened.has(pkg), 'Missing or repeated DOCX at ' + label);
      reopened.add(pkg);
    }
    count++;
  };

  return {
    observe,
    nextRead: () => (count < end ? reads[count] : undefined),
    finish(failure: Failure | null, expectations: string[]) {
      // A failed one-way delivery stops a position-dependent edit. History
      // can continue after an undo mark differs only if it has a redo step.
      if (failure && (record.history || failure.checkpoint === 'received')) {
        const last =
          failure.checkpoint === 'join undo' &&
          endpoints.has('join redo') &&
          isDeepStrictEqual(failure.expected, failure.actual)
            ? 'join redo'
            : failure.checkpoint;
        const stop = endpoints.get(last);
        assert(stop !== undefined, 'Unknown stop ' + last);
        end = stop;
      }
      // Pair expectations cover the whole schedule, even on a failed delivery.
      // Histories declare each expectation immediately before that checkpoint.
      const required = [...endpoints].filter(([, last]) => !record.history || last <= end);
      assert.deepEqual(
        expectations,
        required.map(([step]) => step),
        'Incomplete expectations'
      );
      if (count < end) assert.fail('Missing ' + labelOf(reads[count]!));
      if (count > end) assert.fail('Unexpected ' + labelOf(reads[end]!));
    },
  };
}
