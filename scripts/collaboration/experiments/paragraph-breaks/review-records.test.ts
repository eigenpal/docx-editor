import { expect, test } from 'bun:test';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { sha } from '../../common.mjs';
import { checkTrial, readEvidence, removeResolved, type Evidence } from './baseline.ts';
import { compareRecords, inheritedReview, readBaseRecords } from './review-records.ts';

const id = 'offline/empty source, A=1, B=2';
const expected = { joined: ['AXY'], undone: ['A', 'XY'], redone: ['AXY'] };
const loss = {
  issue: 'PB-02',
  checkpoint: 'joined',
  readers: ['Alice', 'Bob', 'fresh', 'DOCX'],
  kind: 'loss',
  expected,
  actual: { ...expected, joined: ['A'] },
};
const prior: Evidence = { id, failure: loss };
const current = (row: Evidence) => new Map([[row.id, row]]);
const passing = { id };

test('a deleted test and its deleted record cannot disappear together', () => {
  const other = { id: 'another schedule' };
  for (const row of [prior, passing]) {
    expect(() => compareRecords([row], current(other))).toThrow('Missing base schedule ' + id);
    expect(() => compareRecords([row, row], current(row))).toThrow('Duplicate base schedule');
  }
  expect(() => compareRecords([], current(prior))).toThrow('Empty base');
  expect(
    compareRecords(
      [passing],
      new Map([
        [id, passing],
        [other.id, other],
      ])
    ).size
  ).toBe(0);
});

// Point only Git at a small repository. The command still runs the real pilot.
// Both tips have dropped a case that was present at their common ancestor.
test('the CLI rejects a missing case even if the target branch also removed it', () => {
  const root = mkdtempSync(join(tmpdir(), 'paragraph-records-'));
  const env = { ...process.env };
  for (const key of Object.keys(env)) if (key.startsWith('GIT_')) delete env[key];
  const git = (...args: string[]) =>
    execFileSync(
      'git',
      [
        '-c',
        'user.name=Test',
        '-c',
        'user.email=test@example.invalid',
        '-c',
        'commit.gpgSign=false',
        '-c',
        'core.hooksPath=/dev/null',
        ...args,
      ],
      { cwd: root, env }
    );
  try {
    git('init', '-q', '-b', 'main');
    const dir = join(root, 'scripts/collaboration/experiments/paragraph-breaks');
    mkdirSync(dir, { recursive: true });
    const path = join(dir, 'known-failures.jsonl');
    const commit = (name: string, rows: Evidence[]) => {
      writeFileSync(path, rows.map((row) => JSON.stringify(row)).join('\n') + '\n');
      git('add', '.');
      git('commit', '-qm', name);
    };
    const dropped = { id: 'offline/omitted schedule' };
    const gap = (name: string) =>
      'packages/pro/src/collaboration/document/paragraph-text-' + name + '.ts';
    mkdirSync(join(root, 'packages/pro/src/collaboration/document'), { recursive: true });
    writeFileSync(join(root, gap('before')), 'before');
    const kept = readEvidence()[0]!;
    commit('common', [kept, dropped]);
    git('branch', 'topic');
    commit('target', [kept]);
    git('checkout', '-q', 'topic');
    git('mv', gap('before'), gap('after'));
    commit('submitted', [kept]);

    const run = (...args: string[]) =>
      Bun.spawnSync(
        [
          process.execPath,
          join(import.meta.dir, 'check.mjs'),
          '--changed',
          'main',
          '--json',
          ...args,
        ],
        { env: { ...env, GIT_DIR: join(root, '.git'), GIT_WORK_TREE: root } }
      );
    const list = run('--list');
    const { selection } = JSON.parse(list.stdout.toString());
    expect(selection.gaps).toEqual([gap('after'), gap('before')]);
    expect(selection.newGaps).toEqual([gap('after')]);
    const result = run();
    expect(result.exitCode, result.stderr.toString()).toBe(1);
    expect(JSON.parse(result.stdout.toString())).toEqual({
      mode: 'error',
      ok: false,
      error: 'Missing base schedule ' + dropped.id,
    });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}, 60_000);

test('a passing control cannot become an exception', () => {
  expect(() => compareRecords([passing], current(prior))).toThrow('Passing schedule');
  expect(compareRecords([prior], current(structuredClone(prior))).size).toBe(0);
});

test('deleting a failure cannot erase the expected result of a later step', async () => {
  const retired = compareRecords([prior], current(passing));
  const run = (want: typeof expected) =>
    checkTrial(
      {
        id,
        name: 'empty source',
        async run(observe) {
          observe('joined', want);
          return null;
        },
      },
      passing,
      undefined,
      retired.get(id)
    );
  expect((await run(expected)).status).toBe('matched');
  const changed = await run({ ...expected, undone: ['AXY', ''] });
  expect(changed.status).toBe('changed expectation');
  expect(
    (
      await checkTrial(
        {
          id,
          name: 'empty source',
          async run() {
            return null;
          },
        },
        passing,
        undefined,
        retired.get(id)
      )
    ).status
  ).toBe('incomplete');
});

test('correcting a link leaves the exact failure unchanged', () => {
  const relinked = { ...loss, issue: '#678' };
  expect(compareRecords([prior], current({ id, failure: relinked })).size).toBe(0);
  const regression = { ...relinked, readers: ['Bob'] };
  expect(() => compareRecords([prior], current({ id, failure: regression }))).toThrow(
    'Changed failure'
  );
});

test('one run asks for review of all replacements', () => {
  const before = [prior, { ...prior, id: 'second' }];
  const after = new Map(
    before.map(({ id }) => [id, { id, failure: { ...loss, checkpoint: 'undone' } }])
  );
  expect(() => compareRecords(before, after)).toThrow(
    /Review both results for offline.*[a-f0-9]{64}\nReview both results for second.*[a-f0-9]{64}/
  );
});

test('a replacement must advance the checkpoint without changing the requirement', () => {
  const later = { ...loss, checkpoint: 'undone', actual: { ...expected, undone: ['AXY', ''] } };
  const review = (failure: typeof loss) => ({
    id,
    failure,
    review: {
      change: sha(JSON.stringify([id, loss, failure])),
      reason: 'Undo leaves XY on the left.',
    },
  });
  expect(() => compareRecords([prior], current({ id, failure: later }))).toThrow('Review');
  const replacement = review(later);
  expect(compareRecords([prior], current(replacement)).size).toBe(0);
  for (const failure of [
    { ...loss, readers: ['Bob'] },
    { ...later, expected: { ...expected, redone: ['A'] } },
    { ...later, issue: '#123' },
    { ...later, checkpoint: 'different' },
  ])
    expect(() => compareRecords([prior], current(review(failure)))).toThrow();
  for (const review of [
    { ...replacement.review, change: '0'.repeat(64) },
    { ...replacement.review, reason: ' ' },
  ])
    expect(() => compareRecords([prior], current({ ...replacement, review }))).toThrow('Review');
  expect(() => compareRecords([replacement], current(prior))).toThrow();
  expect(() => compareRecords([replacement], current({ id, failure: later }))).toThrow(
    'Unrelated review'
  );
  expect(() => compareRecords([replacement], current({ id, review: replacement.review }))).toThrow(
    'Unused review'
  );
  expect(() =>
    compareRecords(
      [{ id: 'old' }],
      new Map([
        ['old', { id: 'old' }],
        [id, replacement],
      ])
    )
  ).toThrow('Unused review');
  const cleaned = removeResolved(JSON.stringify(replacement), [{ id, status: 'stale' }]);
  expect(JSON.parse(cleaned)).toEqual(passing);
});

test('history and formatting remain fixed, including steps a known failure prevented', () => {
  const saved: Evidence = {
    id: 'history/example',
    history: [
      ['joined', ['AXY']],
      ['undone', ['A', 'XY'], 'XY'],
    ],
    failure: { ...loss, expected: ['AXY'], actual: ['A'] },
  };
  const changed: Evidence = {
    ...saved,
    history: [
      ['joined', ['AXY']],
      ['undone', ['A', 'XY']],
    ],
  };
  expect(() => compareRecords([saved], current(changed))).toThrow('Changed history');
  expect(() => compareRecords([saved], current({ ...changed, failure: undefined }))).toThrow(
    'Changed history'
  );
});

test('a sync can carry reviewed records from shared main history unchanged', () => {
  const base = 'a'.repeat(40),
    shared = 'b'.repeat(40),
    head = 'c'.repeat(40),
    main = 'd'.repeat(40);
  const advanced = {
    id,
    failure: { ...loss, checkpoint: 'redone' },
    review: { change: sha('earlier review'), reason: 'Redo loses XY.' },
  };
  const read =
    (ref: string, row = advanced) =>
    (op: string, ...args: string[]) => {
      if (op === 'for-each-ref') return main;
      if (op === 'merge-base') {
        expect(args).toEqual(['--all', 'HEAD', main]);
        return ref;
      }
      if (op === 'rev-parse') return head;
      if (op === 'ls-tree') return args.at(-1)!;
      if (op === 'show') {
        expect(args[0]?.startsWith(shared + ':')).toBe(true);
        return JSON.stringify(row);
      }
      throw new Error(op);
    };
  const inherited = inheritedReview(base, readEvidence, read(shared));
  expect(compareRecords([prior], current(advanced), inherited).size).toBe(0);
  // Main accepted the advance, then corrected its link before the next sync.
  const corrected = { ...advanced, failure: { ...advanced.failure, issue: '#678' } };
  expect(compareRecords([advanced], current(corrected)).size).toBe(0);
  const sharedLink = inheritedReview(base, readEvidence, read(shared, corrected));
  expect(compareRecords([prior], current(corrected), sharedLink).size).toBe(0);
  expect(() => compareRecords([prior], current(corrected), inherited)).toThrow('Link');
  const changedReader = { id, failure: { ...advanced.failure, readers: ['Bob'] } };
  expect(() => compareRecords([changedReader], current(corrected), sharedLink)).toThrow(
    'Changed failure'
  );
  const keep = { id: 'keep' };
  const added = new Map<string, Evidence>([
    [id, advanced],
    [keep.id, keep],
  ]);
  expect(compareRecords([keep], added, inherited).size).toBe(0);
  expect(() => compareRecords([passing], current(advanced), inherited)).toThrow('Passing schedule');
  const changed = { ...advanced, review: { ...advanced.review, reason: 'other' } };
  expect(() => compareRecords([prior], current(changed), inherited)).toThrow('Review');
  for (const ref of [head, base, shared + '\n' + head])
    expect(inheritedReview(base, readEvidence, read(ref))(advanced)).toBe(false);
});

test('only data from the resolved base enters the comparison', () => {
  const ref = 'f'.repeat(40);
  const reads: string[][] = [];
  expect(
    readBaseRecords(ref, (...args: string[]) => {
      reads.push(args);
      if (args[0] === 'ls-tree') return args.at(-1)!;
      return JSON.stringify(prior);
    })
  ).toBe(JSON.stringify(prior));
  const path = 'scripts/collaboration/experiments/paragraph-breaks/known-failures.jsonl';
  expect(reads).toEqual([
    ['ls-tree', '--name-only', ref, '--', path],
    ['show', ref + ':' + path],
  ]);
  expect(() => readBaseRecords('--help')).toThrow('Invalid base');
  expect(() =>
    readBaseRecords(ref, () => {
      throw new Error('no file');
    })
  ).toThrow('no file');
});

test('a base before the pilot inherits recorded main history but never trusts the submitted files', () => {
  const base = '1'.repeat(40),
    main = '2'.repeat(40),
    head = '3'.repeat(40);
  const read =
    (ancestor = main, prior = '', shallow = 'false') =>
    (op: string, ...args: string[]) => {
      switch (op) {
        case 'ls-tree':
          return '';
        case 'rev-parse':
          return args[0] === 'HEAD' ? head : shallow;
        case 'log':
          return prior;
        case 'merge-base':
          expect(args).toEqual(['--all', 'HEAD', 'refs/remotes/origin/main']);
          return ancestor;
        case 'show':
          expect(args[0]?.startsWith(main + ':')).toBe(true);
          return 'inherited';
        default:
          throw new Error('Unexpected operation ' + op);
      }
    };
  expect(readBaseRecords(base, read())).toBe('inherited');
  expect(() => readBaseRecords(base, read(main, main))).toThrow('removed');
  expect(() => readBaseRecords(base, read(main, '', 'true'))).toThrow('full history');
  for (const ref of [base, head, '', main + '\n' + head])
    expect(() => readBaseRecords(base, read(ref))).toThrow('predates');
});
