import { expect, test } from 'bun:test';
import type { DocxEditorInstance } from '@docx-editor.dev/core/editor';
import type { OoxmlPackage } from '@docx-editor.dev/core/store';
import {
  createPeerHarness,
  zipDocument,
} from '@docx-editor.dev/pro/collaboration/__tests__/document-peer-support.ts';
import {
  collectKind,
  loadPackage,
  nodeText,
} from '@docx-editor.dev/pro/collaboration/__tests__/document-support.ts';
import {
  checkInventory,
  checkTrial,
  classify,
  editorTrials,
  firstDifference,
  readEvidence,
} from './baseline.ts';
import { expectedResult, partial, populated, type Edit, type Scenario } from './cases.ts';
import { compareReaders, editorReplay, mount } from './editor.ts';
import { histories, replayHistory } from './history.ts';
import { checkReadings, type Reading } from './readings.ts';

const trials = [...editorTrials()];
const records = checkInventory(trials, readEvidence());

test('successful reads cannot hide a missing expectation for undo', async () => {
  const trial = trials.find((entry) => entry.name === 'observed deletion')!;
  const trace = { verified: [] };
  const result = await checkTrial(
    {
      ...trial,
      run(observe, read) {
        return trial.run((step, value) => {
          if (step !== 'undone') observe(step, value);
        }, read);
      },
    },
    records.get(trial.id)!,
    trace
  );
  expect(trace.verified).toHaveLength(18);
  expect(result).toMatchObject({
    status: 'incomplete',
    error: expect.stringContaining('Incomplete expectations'),
    nextRead: undefined,
  });
});

function replay(id: string, ...extra: string[]) {
  const command = Bun.spawnSync([
    process.execPath,
    import.meta.dir + '/compare.ts',
    '--replay',
    id,
    '--json',
    ...extra,
  ]);
  return {
    status: command.exitCode,
    output: command.stdout.toString(),
    error: command.stderr.toString(),
  };
}

test('one exact replay reports the actual reader order and the placement rule', () => {
  const id = 'offline/observed deletion, A=1, B=2';
  const run = replay(id);
  expect(run.status).toBe(0);
  const row = JSON.parse(run.output);
  expect(row).toMatchObject({
    id,
    actors: { alice: 1, bob: 2 },
    requirement: 'PB-29',
    reads: 18,
    status: 'matched',
  });
  expect(row.verified.at(-1)).toEqual({ checkpoint: 'redone', reader: 'fresh', view: 'DOCX' });
  expect(row.first).toBeUndefined();
});

test('a strict replay reports a known text difference until it is resolved', () => {
  const record = records.get('offline/empty source, A=1, B=2')!;
  const run = replay(record.id);
  expect(run.status).toBe(record.failure ? 1 : 0);
  const row = JSON.parse(run.output);
  expect(row.status).toBe(record.failure ? 'known' : 'matched');
  if (record.failure) {
    expect(row.first).toMatchObject({
      checkpoint: record.failure.checkpoint,
      reader: 'Alice',
      view: 'live',
    });
    expect(row.first.actual).not.toEqual(row.first.expected);
  }
});

test('a replay cannot expand to a group', () => {
  const run = replay('offline/observed deletion');
  expect(run.status).toBe(1);
  expect(run.output).toBe('');
  expect(run.error).toBe('Unknown replay ID. Use --baseline --json for exact IDs.\n');
});

for (const option of ['--prune-resolved', '--baseline', '--replay=' + trials[0]!.id]) {
  test(`a replay rejects ${option}`, () => {
    const run = replay(trials[0]!.id, option);
    expect(run.status).toBe(1);
    expect(run.output).toBe('');
    expect(run.error).toBe('--replay accepts one exact ID and optional --json.\n');
  });
}

test('the inventory rejects an editor run without its reader plan', () => {
  const { schedule: _schedule, ...unplanned } = trials[0]!;
  expect(() => checkInventory([unplanned], [records.get(unplanned.id)!])).toThrow(
    'Missing reader plan'
  );
});

test('a shortened history plan fails before any reader opens', async () => {
  const trial = trials.find((entry) => entry.id === 'history/redo, Z before undo, A=1, B=2, C=3')!;
  const record = structuredClone(records.get(trial.id)!);
  record.history!.pop();
  const trace = { verified: [] };
  expect(await checkTrial(trial, record, trace)).toMatchObject({
    status: 'incomplete',
    error: expect.stringContaining('Changed history plan'),
    nextRead: undefined,
  });
  expect(trace.verified).toHaveLength(0);
});

// Intercept a real read after it happened. The comparison still sees the same text.
// A plausible text result alone must never pass a missing or repeated read.
const alter = (
  name: string,
  change: (read: Reading) => Reading[],
  trace?: Parameters<typeof checkTrial>[2]
) => {
  const trial = trials.find((entry) => entry.name === name)!;
  return checkTrial(
    {
      ...trial,
      run(observe, receive) {
        const intercept = (read: Reading) => change(read).forEach(receive);
        return trial.run(observe, Object.assign(intercept, { sample: receive.sample }));
      },
    },
    records.get(trial.id)!,
    trace
  );
};

for (const name of ['observed deletion', 'empty source']) {
  test('the last reopened document is required for ' + name, async () => {
    const result = await alter(name, (read) =>
      read.checkpoint === 'redone' && read.reader === 'fresh' && read.view === 'DOCX' ? [] : [read]
    );
    expect(result).toMatchObject({
      status: 'incomplete',
      error: expect.stringContaining('redone/fresh/DOCX'),
      nextRead: { checkpoint: 'redone', reader: 'fresh', view: 'DOCX' },
    });
  });
}

test('a stale export identifies the participant and the first unchecked DOCX', async () => {
  let joined: ReturnType<DocxEditorInstance['save']>;
  const trace = { verified: [], samples: [] };
  const result = await alter(
    'observed deletion',
    (read) => {
      if (read.reader === 'Bob' && read.view === 'live') {
        const editor = read.editor as DocxEditorInstance;
        if (read.checkpoint === 'joined') joined = editor.save();
        if (read.checkpoint === 'undone') editor.save = () => joined;
      }
      return [read];
    },
    trace
  );
  expect(trace.samples).toHaveLength(trace.verified.length + 1);
  expect(trace.samples.at(-1)).toEqual({
    checkpoint: 'undone',
    reader: 'Bob',
    view: 'DOCX',
    expected: { paragraphs: ['A', ''] },
    actual: { paragraphs: ['A'] },
  });
  expect(result).toMatchObject({
    status: 'incomplete',
    error: expect.stringContaining('text differs between undone/Alice/live and undone/Bob/DOCX'),
    nextRead: { checkpoint: 'undone', reader: 'Bob', view: 'DOCX' },
  });
  expect(result.error).toContain('"undone/Alice/live":["A",""]');
  expect(result.error).toContain('"undone/Bob/DOCX":["A"]');
  expect(result.error).not.toContain('expected');
});

test('a stale first live view cannot become the DOCX expectation', async () => {
  const result = await alter('observed deletion', (read) => {
    if (read.reader === 'Alice' && read.checkpoint === 'joined' && read.view === 'DOCX') {
      const session = (read.editor as DocxEditorInstance).surface!.session;
      const joined = session.bodyText();
      session.bodyText = () => joined;
    }
    return [read];
  });
  expect(result).toMatchObject({
    status: 'incomplete',
    error: expect.stringContaining('text differs between undone/Alice/live and undone/Alice/DOCX'),
    nextRead: { checkpoint: 'undone', reader: 'Alice', view: 'DOCX' },
  });
  expect(result.error).toContain('"undone/Alice/live":["A"]');
  expect(result.error).toContain('"undone/Alice/DOCX":["A",""]');
  expect(result.error).not.toContain('expected');
});

test('a failed save identifies the first unchecked DOCX and preserves the cause', async () => {
  const result = await alter('observed deletion', (read) => {
    if (read.reader === 'fresh' && read.checkpoint === 'redone' && read.view === 'live') {
      (read.editor as DocxEditorInstance).save = async () => {
        throw new Error('interrupted');
      };
    }
    return [read];
  });
  expect(result).toMatchObject({
    status: 'incomplete',
    error: expect.stringContaining(
      'Cannot save or reopen at redone/fresh/DOCX. Error: interrupted'
    ),
    nextRead: { checkpoint: 'redone', reader: 'fresh', view: 'DOCX' },
  });
});

test('a reopened DOCX with matching text must pass the fingerprint check before it counts', async () => {
  // ECMA-376 Part 1 w:p (CT_P, §17.3.1.22), w:r (CT_R, §17.3.2.25), w:t (CT_Text,
  // §17.3.3.31), w:rPr (CT_RPr, §17.3.2.28), and w:b (CT_OnOff, §17.3.2.1).
  const bold = zipDocument('<w:p><w:r><w:rPr><w:b/></w:rPr><w:t>A</w:t></w:r></w:p>');
  const result = await alter('observed deletion', (read) => {
    if (read.reader === 'fresh' && read.view === 'live') {
      const editor = read.editor as DocxEditorInstance;
      editor.save = async () => bold.slice().buffer;
    }
    return [read];
  });
  expect(result).toMatchObject({
    status: 'incomplete',
    error: expect.stringContaining('DOCX differs between joined/Alice and joined/fresh'),
    nextRead: { checkpoint: 'joined', reader: 'fresh', view: 'DOCX' },
  });
});

for (const key of ['editor', 'room'] as const) {
  test('Bob must keep the same ' + key + ' through undo', async () => {
    const replacement = {};
    const result = await alter('observed deletion', (read) =>
      read.checkpoint === 'undone' && read.reader === 'Bob'
        ? [{ ...read, [key]: replacement }]
        : [read]
    );
    expect(result).toMatchObject({
      status: 'incomplete',
      error: expect.stringContaining('Reader changed at undone/Bob/live'),
      nextRead: { checkpoint: 'undone', reader: 'Bob', view: 'live' },
    });
  });
}

// The trace can fail before the corresponding read is verified. The next
// unchecked view must still name that reader, even when the values agree.
for (const fault of ['missing', 'repeated', 'wrong reader'] as const) {
  for (const view of ['live', 'DOCX'] as const) {
    test(`reject a ${fault} ${view} trace sample at its original position`, async () => {
      const trial = trials.find((entry) => entry.name === 'observed deletion')!;
      const trace = { verified: [], samples: [] };
      const result = await checkTrial(
        {
          ...trial,
          run(expectation, read) {
            const capture = read.sample!;
            read.sample = (where, value) => {
              if (where.view !== view) return capture(where, value);
              if (fault === 'missing') return;
              if (fault === 'repeated') capture(where, value);
              capture(fault === 'wrong reader' ? { ...where, reader: 'Bob' } : where, value);
            };
            return trial.run(expectation, read);
          },
        },
        records.get(trial.id)!,
        trace
      );
      expect(result).toMatchObject({
        status: 'incomplete',
        nextRead: { checkpoint: 'joined', reader: 'Alice', view },
      });
      expect(trace.verified).toEqual(
        view === 'live' ? [] : [{ checkpoint: 'joined', reader: 'Alice', view: 'live' }]
      );
    });
  }
}

for (const capture of [false, true]) {
  test(`each editor saves once per checkpoint, trace ${capture}`, async () => {
    const trace = capture ? { verified: [], samples: [] } : undefined;
    const watched = new WeakSet<object>();
    const calls: object[] = [];
    const checked: string[] = [];
    const result = await alter(
      'observed deletion',
      (read) => {
        const editor = read.editor as DocxEditorInstance;
        if (read.view === 'live' && !watched.has(editor)) {
          watched.add(editor);
          const save = editor.save.bind(editor);
          editor.save = (...args) => {
            calls.push(editor);
            return save(...args);
          };
        } else if (read.view === 'DOCX') {
          expect(calls).toHaveLength(1);
          expect(calls.pop()).toBe(editor);
          checked.push(read.checkpoint + '/' + read.reader);
        }
        return [read];
      },
      trace
    );
    if (trace) expect(trace.samples).toHaveLength(18);
    expect(result.status).toBe('matched');
    expect(checked).toEqual(
      ['joined', 'undone', 'redone'].flatMap((step) =>
        ['Alice', 'Bob', 'fresh'].map((reader) => step + '/' + reader)
      )
    );
  });
}

// Exercise the real stop rules independently of which history the editor reaches.
// A difference in direct w:b (CT_OnOff, ECMA-376 Part 1 §17.3.2.1) leaves text intact.
for (const scenario of histories()) {
  if (scenario.alice !== 1 || scenario.bob !== 2) continue;
  if (scenario.kind === 'scope' && scenario.observation.edit !== 'format') continue;
  test('a formatting difference at join undo follows the plan for ' + scenario.name, async () => {
    const trial = trials.find((entry) => entry.id === 'history/' + scenario.name)!;
    const record = records.get(trial.id)!;
    const plan = checkReadings(trial.schedule, record);
    const steps: string[] = [];
    const noop = () => {};
    const peer = (reader: string) => ({
      reader,
      editor: {},
      room: {},
      join: noop,
      type: noop,
      erase: noop,
      bold: noop,
      undo: noop,
      redo: noop,
    });
    const diff = await replayHistory(
      scenario,
      peer('Alice'),
      peer('Bob'),
      peer('Carol'),
      noop,
      async (readers, checkpoint) => {
        for (const { reader, editor, room } of [...readers, peer('fresh')]) {
          plan.observe({ checkpoint, reader, editor, room, view: 'live' });
          plan.observe({ checkpoint, reader, editor, room, view: 'DOCX', reopened: {} });
        }
        const [, paragraphs, bold = ''] = record.history!.find(([step]) => step === checkpoint)!;
        return { paragraphs, bold: checkpoint === 'join undo' ? (bold ? '' : 'X') : bold };
      },
      'client',
      { expectation: (step) => steps.push(step) }
    );
    expect(diff?.checkpoint).toBe('join undo');
    expect(steps.at(-1)).toBe(scenario.kind === 'restoration' ? 'join undo' : 'join redo');
    plan.finish({ ...diff!, kind: 'formatting' }, steps);
    expect(plan.nextRead()).toBeUndefined();
  });
}

test('a second Alice reading cannot fill the slot for Bob at the same read count', async () => {
  let alice: Reading;
  const result = await alter('observed deletion', (read) => {
    if (read.checkpoint !== 'undone' || read.view !== 'DOCX') return [read];
    if (read.reader === 'Alice') alice = read;
    // Keep a distinct reopened package so that only the reader order exposes the swap.
    return read.reader === 'Bob' ? [{ ...alice, reopened: read.reopened }] : [read];
  });
  expect(result).toMatchObject({
    status: 'incomplete',
    error: expect.stringContaining('Expected undone/Bob/DOCX, got undone/Alice/DOCX'),
    nextRead: { checkpoint: 'undone', reader: 'Bob', view: 'DOCX' },
  });
});

test('a repeated live read cannot replace the expected DOCX', async () => {
  const result = await alter('observed deletion', (read) =>
    read.reader === 'Bob' && read.view === 'live' ? [read, read] : [read]
  );
  expect(result).toMatchObject({
    status: 'incomplete',
    error: expect.stringContaining('Expected joined/Bob/DOCX, got joined/Bob/live'),
    nextRead: { checkpoint: 'joined', reader: 'Bob', view: 'DOCX' },
  });
});

test('the fresh participant must open its own copy of the room', async () => {
  let first: Reading;
  const result = await alter('observed deletion', (read) => {
    if (read.reader === 'Alice') first = read;
    return read.reader === 'fresh' ? [{ ...read, room: first.room }] : [read];
  });
  expect(result).toMatchObject({
    status: 'incomplete',
    error: expect.stringContaining('Reused participant at joined/fresh/live'),
    nextRead: { checkpoint: 'joined', reader: 'fresh', view: 'live' },
  });
});

test('changing the editor label cannot create a fresh reader for the next checkpoint', async () => {
  let first: Reading | undefined;
  const result = await alter('observed deletion', (read) => {
    if (read.reader !== 'fresh') return [read];
    first ??= read;
    return [{ ...read, editor: first.editor }];
  });
  expect(result).toMatchObject({
    status: 'incomplete',
    error: expect.stringContaining('Reused participant at undone/fresh/live'),
    nextRead: { checkpoint: 'undone', reader: 'fresh', view: 'live' },
  });
});

test('a participant cannot reuse an earlier DOCX read', async () => {
  let first: Reading | undefined;
  const result = await alter('observed deletion', (read) => {
    if (read.view !== 'DOCX') return [read];
    first ??= read;
    return [{ ...read, reopened: first.reopened }];
  });
  expect(result).toMatchObject({
    status: 'incomplete',
    error: expect.stringContaining('Missing or repeated DOCX at joined/Bob/DOCX'),
    nextRead: { checkpoint: 'joined', reader: 'Bob', view: 'DOCX' },
  });
});

test('one-way delivery must check the participant who received the update', async () => {
  const result = await alter('populated/received', (read) =>
    read.checkpoint === 'received' ? [{ ...read, reader: 'Alice' }] : [read]
  );
  expect(result).toMatchObject({
    status: 'incomplete',
    error: expect.stringContaining('Expected received/Bob/live, got received/Alice/live'),
    nextRead: { checkpoint: 'received', reader: 'Bob', view: 'live' },
  });
});

test('a history that stops at a known failure must still check its readers', async () => {
  const result = await alter('redo, Z before undo, A=1, B=2, C=3', (read) =>
    read.checkpoint === 'join' && read.reader === 'Bob' ? [] : [read]
  );
  expect(result).toMatchObject({
    status: 'incomplete',
    error: expect.stringContaining('Expected join/Bob/live, got join/fresh/live'),
    nextRead: { checkpoint: 'join', reader: 'Bob', view: 'live' },
  });
});

// A failed join blocks later edits. Check their planned readers independently.
// Deriving these roles from historyReaders would hide a missing peer in that table.
for (const action of ['redo', 'undo second', 'undo both']) {
  test('the restoration plan requires every reader after ' + action, () => {
    const id = 'history/' + action + ', Z before undo, A=1, B=2, C=3';
    const trial = trials.find((entry) => entry.id === id)!;
    const plan = checkReadings(trial.schedule, records.get(id)!);
    const participants = {
      Alice: { editor: {}, room: {} },
      Bob: { editor: {}, room: {} },
      Carol: { editor: {}, room: {} },
    };
    const steps = [
      ['join', ['Alice', 'Bob']],
      [action === 'redo' ? 'author undo' : 'second edit', ['Alice']],
      ['author history', ['Alice', 'Bob']],
      ['join undo', ['Alice', 'Bob', 'Carol']],
      ['edit both paragraphs', ['Alice', 'Bob', 'Carol']],
    ] as const;
    for (const [checkpoint, names] of steps) {
      for (const reader of [...names, 'fresh'] as const) {
        const peer = reader === 'fresh' ? { editor: {}, room: {} } : participants[reader];
        const read = { checkpoint, reader, ...peer };
        plan.observe({ ...read, view: 'live' });
        plan.observe({ ...read, view: 'DOCX', reopened: {} });
      }
    }
    plan.finish(
      null,
      steps.map(([name]) => name)
    );
    expect(plan.nextRead()).toBeUndefined();
  });
}

// Keep PB-01 fixed. Change only what Alice sends after the common seed.
// For the reversal, insert 9 after X. Every live view and reopened DOCX agrees.
// w:p (CT_P, ECMA-376 Part 1 §17.3.1.22), w:r (CT_R, §17.3.2.25), w:t (CT_Text, §17.3.3.31).
for (const name of ['populated/original', 'populated/received']) {
  const scenario = populated.find((entry) => entry.name === name)!;
  const trial = trials.find(
    (entry) => entry.name === name && entry.schedule.actors.alice < entry.schedule.actors.bob
  )!;
  const edits: [string, string, Edit[]][] = [
    ['loss', 'loss', [['type', 1, 1, '!']]],
    [
      'duplication',
      'extra text',
      [
        ['type', 0, 2, '99'],
        ['type', 1, 1, '!'],
      ],
    ],
    ['reversal', 'text order or content', [['type', 1, 1, '9!']]],
  ];
  for (const [fault, kind, tail] of edits) {
    test(name + ' rejects shared ' + fault + ' even when every reader agrees', async () => {
      const expected = expectedResult(scenario, trial.schedule.actors);
      expect(expected.joined).toEqual(['A09X!', 'D']);
      const alice = [...scenario.alice.slice(0, scenario.delivery?.aliceSteps ?? 0), ...tail];
      const plan = checkReadings(trial.schedule, records.get(trial.id)!);
      const actual = await editorReplay(
        { ...scenario, alice },
        trial.schedule.actors,
        plan.observe
      );
      plan.finish(null, Object.keys(expected));
      expect(firstDifference(expected, actual)).toBe('joined');
      expect(classify(expected.joined!, actual.joined!)).toBe(kind);
    });
  }
}

for (const stale of ['Alice', 'Bob']) {
  test('a disagreement names both readers when ' + stale + ' misses undo', async () => {
    const result = await alter('observed deletion', (read) => {
      if (read.reader === stale && read.checkpoint === 'joined' && read.view === 'DOCX') {
        const editor = read.editor as DocxEditorInstance;
        const session = editor.surface!.session;
        const joined = session.bodyText();
        const previous = editor.save();
        session.bodyText = () => joined;
        editor.save = () => previous;
      }
      return [read];
    });
    expect(result).toMatchObject({
      status: 'incomplete',
      error: expect.stringContaining('live text differs between undone/Alice and undone/Bob'),
      nextRead: { checkpoint: 'undone', reader: 'Bob', view: 'live' },
    });
    expect(result.error).toContain(`"undone/${stale}":["A"]`);
    expect(result.error).not.toContain('expected');
  });
}

for (const field of ['text', 'bold text']) {
  test('a fresh live reader with stale ' + field + ' fails before its correct export', async () => {
    // ECMA-376 Part 1 w:p (CT_P, §17.3.1.22), w:r (CT_R, §17.3.2.25), w:t (CT_Text,
    // §17.3.3.31), w:rPr (CT_RPr, §17.3.2.28), and w:b (CT_OnOff, §17.3.2.1).
    const peers = createPeerHarness('fresh-check', { offlineEditing: true }, { alice: 1, bob: 2 });
    const mounted: ReturnType<typeof mount>[] = [];
    try {
      const pair = await peers.pair(zipDocument('<w:p><w:r><w:t>A</w:t></w:r></w:p>'));
      mounted.push(mount(pair.alice, 'Alice'));
      const fresh = mount(await peers.joinDetached(pair.alice, 'fresh'), 'Fresh');
      mounted.push(fresh);
      const session = fresh.editor.surface!.session;
      if (field === 'text') session.bodyText = () => 'stale';
      else {
        const marked = loadPackage(
          zipDocument('<w:p><w:r><w:rPr><w:b/></w:rPr><w:t>A</w:t></w:r></w:p>')
        );
        session.currentPackage = () => marked;
      }
      const verified: string[] = [];
      await expect(
        compareReaders(
          'received',
          [mounted[0]!],
          fresh,
          (r) => verified.push(r.reader + '/' + r.view),
          true
        )
      ).rejects.toThrow('live ' + field + ' differs between received/Alice and received/fresh');
      expect(verified).toEqual(['Alice/live', 'Alice/DOCX']);
    } finally {
      for (const peer of mounted) peer.close();
      peers.cleanup();
    }
  });
}

test('a live bold difference must fail before the saved DOCX can hide it', async () => {
  // Direct w:b (CT_OnOff, ECMA-376 Part 1 §17.3.2.1) in w:rPr (CT_RPr, §17.3.2.28).
  const marked = loadPackage(
    zipDocument('<w:p><w:r><w:rPr><w:b/></w:rPr><w:t>AXY</w:t></w:r></w:p>')
  );
  const result = await alter('original Carol format, A=1, B=2, C=3', (read) => {
    if (read.reader === 'Bob' && read.checkpoint === 'before join' && read.view === 'DOCX') {
      const session = (read.editor as DocxEditorInstance).surface!.session;
      session.currentPackage = () => marked;
    }
    return [read];
  });
  expect(result).toMatchObject({
    status: 'incomplete',
    error: expect.stringContaining('live bold text differs between join/Alice and join/Bob'),
    nextRead: { checkpoint: 'join', reader: 'Bob', view: 'live' },
  });
});

test('all exports can lose bold together while every live reader still sees it', async () => {
  // Remove w:b (CT_OnOff, ECMA-376 Part 1 §17.3.2.1) from w:rPr (CT_RPr, §17.3.2.28).
  const plain = zipDocument('<w:p><w:r><w:t>AXY</w:t></w:r></w:p>');
  const result = await alter('original Carol format, A=1, B=2, C=3', (read) => {
    if (read.checkpoint === 'Carol edits' && read.view === 'live') {
      (read.editor as DocxEditorInstance).save = async () => plain.slice().buffer;
    }
    return [read];
  });
  expect(result).toMatchObject({
    status: 'incomplete',
    error: expect.stringContaining(
      'bold text differs between Carol edits/Alice/live and Carol edits/Alice/DOCX'
    ),
    nextRead: { checkpoint: 'Carol edits', reader: 'Alice', view: 'DOCX' },
  });
  expect(result.error).toContain('"Carol edits/Alice/live":"X"');
  expect(result.error).toContain('"Carol edits/Alice/DOCX":""');
  expect(result.error).not.toContain('expected');
});

for (const receiver of ['Alice', 'Bob']) {
  test('one-way delivery checks ' + receiver + ' and a fresh copy', async () => {
    const trial = trials.find((entry) => entry.schedule.receivedBy === receiver)!;
    const verified: Pick<Reading, 'checkpoint' | 'reader' | 'view'>[] = [];
    const result = await checkTrial(trial, records.get(trial.id)!, { verified });
    expect(result.status).not.toBe('incomplete');
    expect(verified.filter((read) => read.checkpoint === 'received')).toEqual([
      { checkpoint: 'received', reader: receiver, view: 'live' },
      { checkpoint: 'received', reader: receiver, view: 'DOCX' },
      { checkpoint: 'received', reader: 'fresh', view: 'live' },
      { checkpoint: 'received', reader: 'fresh', view: 'DOCX' },
    ]);
  });
}

for (const [receiver, scenario, expected] of [
  ['Bob', populated.find((entry) => entry.name === 'populated/received')!, ['A0', 'X', 'D']],
  ['Alice', partial.find((entry) => entry.name === 'restore the joined break')!, ['AB']],
  [
    'Alice',
    {
      name: 'only the recipient has both edits',
      seed: ['A', 'B'],
      alice: [['type', 0, 1, 'X']],
      bob: [['type', 1, 1, 'Y']],
      delivery: { to: 'alice', aliceSteps: 1, bobSteps: 1, received: ['AX', 'BY'] },
      joined: ['AX', 'BY'],
      undone: ['AX', 'B'],
    },
    ['AX', 'BY'],
  ],
] satisfies [string, Scenario, string[]][]) {
  test('one-way delivery to ' + receiver + ' for ' + scenario.name, async () => {
    const observed: [string, string, string[]][] = [];
    const result = await editorReplay(scenario, { alice: 1, bob: 2 }, (read) => {
      if (read.checkpoint !== 'received') return;
      const paragraphs =
        read.view === 'live'
          ? (read.editor as DocxEditorInstance).surface!.session.bodyText().split('\n')
          : collectKind(read.reopened as OoxmlPackage, 'paragraph').map(nodeText);
      observed.push([read.reader, read.view, paragraphs]);
    });
    expect(scenario.delivery!.received).toEqual(expected);
    expect(result.received).toEqual(expected);
    expect(observed).toEqual([
      [receiver, 'live', expected],
      [receiver, 'DOCX', expected],
      ['fresh', 'live', expected],
      ['fresh', 'DOCX', expected],
    ]);
  });
}

test('a stale one-way export stops the run before the next edit', async () => {
  const stale = zipDocument('<w:p/>');
  const result = await alter('populated/received', (read) => {
    if (read.checkpoint === 'received' && read.reader === 'Bob' && read.view === 'live') {
      (read.editor as DocxEditorInstance).save = async () => stale.slice().buffer;
    }
    return [read];
  });
  expect(result).toMatchObject({
    status: 'incomplete',
    error: expect.stringContaining('text differs between received/Bob/live and received/Bob/DOCX'),
    nextRead: { checkpoint: 'received', reader: 'Bob', view: 'DOCX' },
  });
});

for (const checkpoint of ['join', 'received']) {
  test('a missing expectation at ' + checkpoint + ' does not require a later reader', async () => {
    const history = checkpoint === 'join';
    const trial = trials.find((entry) =>
      history ? entry.schedule.history?.[0] === 'join' : entry.name === 'populated/received'
    )!;
    const trace = { verified: [] };
    const result = await checkTrial(
      {
        ...trial,
        async run(_observe, read) {
          await trial.run(
            () => {},
            (r) => {
              if (r.checkpoint === checkpoint) read(r);
            }
          );
          return { checkpoint, readers: [], kind: 'loss', expected: ['X'], actual: [''] };
        },
      },
      records.get(trial.id)!,
      trace
    );
    expect(trace.verified).toHaveLength(history ? 6 : 4);
    expect(result).toMatchObject({
      status: 'incomplete',
      error: expect.stringContaining('Incomplete expectations'),
      nextRead: undefined,
    });
  });
}

test('a failed delivery cannot include reads for a later edit', async () => {
  const trial = trials.find((entry) => entry.name === 'populated/received')!;
  const result = await checkTrial(
    {
      ...trial,
      async run(observe, read) {
        await trial.run(observe, read);
        return { checkpoint: 'received', readers: [], kind: 'loss', expected: ['X'], actual: [''] };
      },
    },
    records.get(trial.id)!
  );
  expect(result).toMatchObject({
    status: 'incomplete',
    error: expect.stringContaining('Unexpected joined/Alice/live'),
    nextRead: undefined,
  });
});
