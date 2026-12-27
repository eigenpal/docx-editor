import { expect, test } from 'bun:test';
import { mkdtempSync, rmdirSync, unlinkSync, writeFileSync } from 'node:fs';
import { relative, resolve } from 'node:path';
import { impact, joinRule, paragraphJoin, verifyRule } from './impact.ts';
import { links, scenarioCoverage } from './coverage.ts';
import { orders, partial, populated, scenarios } from './cases.ts';
import { histories } from './history.ts';

const coreEdit = 'packages/core/src/editor/cell-rectangle-clear.ts';
const input = 'packages/pro/src/collaboration/document/schema.ts';
const renamed = 'packages/core/src/editor/cell-rectangle-reset.ts';
const cli = resolve(import.meta.dir, 'affected.mjs');

function run(...paths: string[]) {
  const process = Bun.spawnSync([
    Bun.which('bun')!,
    cli,
    '--json',
    ...paths.flatMap((p) => ['--path', p]),
  ]);
  const result = JSON.parse(process.stdout.toString()) as ReturnType<typeof impact>;
  return { status: process.exitCode, result };
}

test('store publication selects the last edit from a listener', () => {
  const file = 'packages/pro/src/collaboration/__tests__/document-queued-realignment.test.ts';
  const core = 'packages/core/src/store/__tests__/canonical-primitive-publish.test.ts';
  const record = '.collaboration/changes/publish-listener-edits-together.json';
  const { result } = run(file, core, record);
  for (const path of [file, core])
    expect(result.reasons).toContainEqual({ path, role: 'regression' });
  expect(result.reasons).toContainEqual({ path: record, role: 'compatibility decision' });
  const { status, result: owner } = run(
    'packages/core/src/store/package/canonical-primitive-publish.ts'
  );
  expect(status).toBe(0);
  expect(owner.rule?.coverage.find((row) => row.id === 'CC-60')?.test).toBe(file);
  for (const path of [file, core]) expect(owner.rule?.commands).toContain('bun test ./' + path);
});

test('delivery and text placement changes select the checks for unseen peer edits', () => {
  const pro = 'packages/pro/src/collaboration/';
  const record = '.collaboration/changes/guard-unseen-peer-edits.json';
  const file = pro + '__tests__/document-unseen-peer-edits.test.ts';
  const index = pro + '__tests__/paragraph-identity-index.test.ts';
  for (const owner of [
    'document-session.ts',
    'document/history-delivery.ts',
    'document/paragraph-identity-index.ts',
    'document/paragraph-text-follow.ts',
  ]) {
    const { status, result } = run(pro + owner);
    expect(status).toBe(0);
    expect(result.unmapped).toEqual([]);
    expect(result.rule?.coverage.find((row) => row.id === 'CC-65')?.test).toBe(file);
    for (const path of [file, index]) expect(result.rule?.commands).toContain('bun test ./' + path);
  }
  const { result } = run(file, index, record);
  expect(result.reasons).toContainEqual({ path: record, role: 'compatibility decision' });
  for (const path of [file, index])
    expect(result.reasons).toContainEqual({ path, role: 'regression' });
});

test('a listener join selects immediate reads, history, and work limits', () => {
  const pro = 'packages/pro/src/collaboration/';
  const record = '.collaboration/changes/refresh-listener-edits.json';
  const file = pro + '__tests__/document-remote-listener-edits.test.ts';
  const { result } = run(file, record);
  expect(result.reasons).toContainEqual({ path: file, role: 'regression' });
  expect(result.reasons).toContainEqual({ path: record, role: 'compatibility decision' });
  for (const owner of ['document-session.ts', 'document/history-delivery.ts']) {
    const report = run(pro + owner);
    expect(report.status).toBe(0);
    for (const id of ['CC-51', 'CC-55', 'CC-56', 'CC-57'])
      expect(report.result.rule?.coverage.find((row) => row.id === id)?.test).toBe(file);
    for (const name of [
      'remote-listener-edits',
      'held-edit-freshness',
      'held-edit-work',
      'remote-window-journals',
    ]) {
      expect(report.result.rule?.commands).toContain(
        'bun test ./' + pro + '__tests__/document-' + name + '.test.ts'
      );
    }
  }
});

test('changes to history or text marks select the peer typing check', () => {
  const pro = 'packages/pro/src/collaboration/';
  const file = pro + '__tests__/document-queued-text-history.test.ts';
  const record = '.collaboration/changes/record-typing-undo.json';
  const { result } = run(file, record);
  expect(result.reasons).toContainEqual({ path: file, role: 'regression' });
  expect(result.reasons).toContainEqual({ path: record, role: 'compatibility decision' });
  for (const owner of [
    'queued-text-history',
    'history-undone',
    'history-delivery',
    'paragraph-text-marks',
  ]) {
    const report = run(pro + 'document/' + owner + '.ts');
    expect(report.status).toBe(0);
    const rule = report.result.rule;
    expect(rule?.coverage.find((row) => row.id === 'CC-53')?.test).toBe(file);
    expect(rule?.commands).toContain('bun test ./' + file);
    expect(rule?.commands).toContain(
      'bun test ./' + pro + '__tests__/paragraph-text-marks.test.ts'
    );
  }
});

test('a change to group capture selects the queued writes and the interruption checks', () => {
  const pro = 'packages/pro/src/collaboration/';
  const file = pro + '__tests__/document-queued-undo-groups.test.ts';
  const record = '.collaboration/changes/queued-undo-groups.json';
  const { result } = run(file, record);
  expect(result.reasons).toContainEqual({ path: file, role: 'regression' });
  expect(result.reasons).toContainEqual({ path: record, role: 'compatibility decision' });
  for (const owner of [
    'document-session.ts',
    'document/history-group-capture.ts',
    'document/history-delivery.ts',
  ]) {
    const report = run(pro + owner);
    expect(report.status).toBe(0);
    expect(report.result.rule?.coverage.find((row) => row.id === 'CC-58')?.test).toBe(file);
    expect(report.result.rule?.commands).toContain('bun test ./' + file);
    expect(report.result.rule?.commands).toContain(
      'bun test ./' + pro + '__tests__/document-remote-window-journals.test.ts'
    );
  }
});

test('a change to history recording selects the interrupted group test', () => {
  const pro = 'packages/pro/src/collaboration/';
  const testFile = pro + '__tests__/document-remote-window-journals.test.ts';
  const record = '.collaboration/changes/protect-interrupted-undo.json';
  const { status, result } = run(testFile, record);
  expect(status).toBe(0);
  expect(result.reasons).toContainEqual({ path: testFile, role: 'regression' });
  expect(result.reasons).toContainEqual({ path: record, role: 'compatibility decision' });
  for (const id of ['CC-43', 'CC-44', 'CC-45', 'CC-46']) {
    expect(result.rule?.coverage.find((row) => row.id === id)?.test).toBe(testFile);
  }
  for (const file of [
    'document-session.ts',
    'document/history-group-capture.ts',
    'document/history-delivery.ts',
    'document/history-undone.ts',
  ]) {
    const report = run(pro + file);
    expect(report.status).toBe(0);
    expect(report.result.rule?.commands).toContain('bun test ./' + testFile);
  }
});

test('interrupted history checks cover each protected part and the cell selection', () => {
  const pro = 'packages/pro/src/collaboration/';
  const checks = [
    ['CC-47', 'document-restored-content-redo'],
    ['CC-48', 'document-table-merge-split'],
    ['CC-49', 'document-comments'],
    ['CC-50', 'document-cell-selection-undo'],
  ] as const;
  for (const file of [
    'packages/core/src/editor/surface-remote-caret.ts',
    pro + 'document-history-selection.ts',
    pro + '__tests__/history-interruption.ts',
    pro + 'document/history-undone.ts',
  ]) {
    const { status, result } = run(file);
    expect(status).toBe(0);
    for (const [id, name] of checks) {
      const path = pro + '__tests__/' + name + '.test.ts';
      expect(result.rule?.coverage.find((row) => row.id === id)?.test).toBe(path);
      expect(result.rule?.commands).toContain('bun test ./' + path);
    }
  }
});

test('a command change selects the writer and readers, history, tests, and current manifest entries', () => {
  const { status, result } = run('./' + coreEdit, input);
  expect(status).toBe(0);
  expect(result.reasons).toEqual([
    { path: coreEdit, role: 'command' },
    { path: input, role: 'writer' },
  ]);
  const rule = result.rule!;
  expect(rule.owners.invalidation.length).toBeGreaterThan(0);
  expect(rule.owners.readers.length).toBeGreaterThan(0);
  expect(rule.owners.history.length).toBeGreaterThan(0);
  expect(rule.owners.compatibility.length).toBeGreaterThan(0);
  expect(rule.decisions.length).toBeGreaterThan(0);
  expect(run(rule.decisions[0]!).result.reasons[0]?.role).toBe('compatibility decision');
  expect(rule.operations.map((op) => op.kind)).toContain('joinParagraphs');
  expect(rule.operations.find((op) => op.kind === 'joinParagraphs')?.storyScopes).toContain('body');
  expect(rule.unsupported).toContain('addRepeatingSectionItem');
  expect(rule.outsidePilot).not.toContain('addRepeatingSectionItem');
  expect(rule.commands).toEqual(paragraphJoin.tests.map((file) => 'bun test ./' + file));
  expect(rule.baseline).toEndWith('compare.ts --baseline');
  expect(rule.operations.find((op) => op.kind === 'rejectRevision')?.replay).toBe('planned');
  expect(rule.diagnostics.some((s) => s.includes('--history'))).toBe(true);
  expect(rule.cases).toContain('empty source');
  expect(rule.partial).toContain('right first/split');
  expect(rule.partial).toContain('visible digits/A/delayed');
  expect(rule.diagnostics.some((s) => s.includes('--partial'))).toBe(true);
  expect(rule.populated).toEqual(['populated/original', 'populated/received']);
  expect(rule.diagnostics.some((s) => s.includes('--populated --verify-editor'))).toBe(true);
  expect(rule.histories.length).toBe(144);
  expect(rule.coverage.find((r) => r.id === 'PB-26')?.cases).toHaveLength(72);
});

test('the mixed writer check and its runner select the same compatibility tests', () => {
  const files = ['mixed-coverage', 'peer', 'scenarios', 'test'].map(
    (name) => 'scripts/collaboration/' + name + '.mjs'
  );
  const { status, result } = run(...files);
  expect(status).toBe(0);
  expect(result.reasons).toEqual(files.map((path) => ({ path, role: 'compatibility' })));
  expect(result.rule?.commands).toContain(
    'bun test ./scripts/collaboration/mixed-coverage.test.ts'
  );
});

test('both names of a rename select all cases and report an unowned destination', () => {
  const { status, result } = run(coreEdit, renamed, renamed);
  expect(status).toBe(1);
  expect(result.gaps).toEqual([renamed]);
  expect(result.reasons).toHaveLength(2);
  expect(result.rule?.cases).toEqual(run().result.rule?.cases);
});

test('an unclassified join implementation fails the check', () => {
  const unknown = 'packages/pro/src/collaboration/document/paragraph-text-unknown.ts';
  const { status, result } = run(unknown);
  expect(status).toBe(1);
  expect(result.gaps).toEqual([unknown]);
  expect(result.rule?.key).toBe('paragraph-join');
});

for (const [name, testFile, decision] of [
  ['following text placement', 'paragraph-text-placement', 'limit-joined-anchor-index'],
  ['delayed undo', 'document-delayed-undo', 'refresh-text-after-delayed-undo'],
  ['join after undo', 'document-join-restored-side', 'keep-text-after-join-undo'],
] as const) {
  test(`${name} selects its regression and compatibility checks`, () => {
    const path = `packages/pro/src/collaboration/__tests__/${testFile}.test.ts`;
    const record = `.collaboration/changes/${decision}.json`;
    const { status, result } = run(path, record);
    expect(status).toBe(0);
    expect(result.reasons).toEqual([
      { path: record, role: 'compatibility decision' },
      { path, role: 'regression' },
    ]);
  });
}

test('join entry points, adoption, split placement, and undo select their owners', () => {
  const dir = 'packages/pro/src/collaboration/document/';
  const { status, result } = run(
    'packages/core/src/editor/paginated-surface.ts',
    'packages/core/src/store/store/tree-op-rejection.ts',
    'packages/core/src/store/store/tree-op-split-mark.ts',
    ...[
      'materialize-adoption',
      'materialize-split-projection',
      'undo-kept-properties',
      'projected-merges',
      'registry-contested-placement',
      'undo-stranded-copies',
      'split-sibling-order',
      'split-text-recording',
    ].map((k) => dir + k + '.ts')
  );
  expect(status).toBe(0);
  expect(result.unmapped).toEqual([]);
  expect(result.reasons.map((r) => r.role).sort()).toEqual([
    'capture',
    'capture',
    'capture',
    'capture',
    'command',
    'history',
    'history',
    'invalidation',
    'placement',
    'placement',
    'placement',
  ]);
  expect(run(dir + 'split-unowned.ts').status).toBe(1);
});

test('edits to note references select the shared note history tests', () => {
  const path = 'packages/pro/src/collaboration/__tests__/document-restored-note-targets.test.ts';
  const { status, result } = run(path);
  expect(status).toBe(0);
  expect(result.reasons).toContainEqual({ path, role: 'regression' });
  expect(result.rule?.coverage.find((row) => row.id === 'CC-31')?.test).toBe(path);
  const commands = run('packages/pro/src/collaboration/document/paragraph-inline-index.ts').result
    .rule?.commands;
  expect(commands).toContain('bun test ./' + path);
});

test('restored text checks cover the identity index and the rules for showing a moved copy', () => {
  const pro = 'packages/pro/src/collaboration/';
  const file = pro + '__tests__/document-restored-text-view.test.ts';
  const index = pro + '__tests__/paragraph-identity-index.test.ts';
  const files = [
    file,
    index,
    pro + '__tests__/paragraph-text-reput.test.ts',
    pro + '__tests__/document-undo-own-delete-joined.test.ts',
  ];
  const records = [
    '.collaboration/changes/refresh-restored-paragraphs.json',
    '.collaboration/changes/lookup-restored-moves.json',
  ];
  for (const owner of [
    'paragraph-identity-index',
    'paragraph-text-identity',
    'paragraph-text-reput',
    'paragraph-text-follow',
  ]) {
    const { status, result } = run(pro + 'document/' + owner + '.ts');
    expect(status).toBe(0);
    expect(result.unmapped).toEqual([]);
    expect(result.rule?.coverage.find((row) => row.id === 'CC-66')?.test).toBe(file);
    for (const path of files) expect(result.rule?.commands).toContain('bun test ./' + path);
  }
  const { status, result } = run(...files, ...records);
  expect(status).toBe(0);
  for (const path of records)
    expect(result.reasons).toContainEqual({ path, role: 'compatibility decision' });
  for (const path of files) expect(result.reasons).toContainEqual({ path, role: 'regression' });
});

test('redo checks restored parts after a document replacement', () => {
  const path =
    'packages/pro/src/collaboration/__tests__/document-paragraph-changes-editors.test.ts';
  const record = '.collaboration/changes/preserve-restored-note-parts.json';
  const { status, result } = run(path, record);
  expect(status).toBe(0);
  expect(result.reasons).toContainEqual({ path, role: 'regression' });
  expect(result.reasons).toContainEqual({ path: record, role: 'compatibility decision' });
  expect(result.rule?.coverage.find((row) => row.id === 'CC-30')?.test).toBe(path);
  const pro = 'packages/pro/src/collaboration/';
  for (const file of [
    'document-session',
    'document/history-removed-content',
    'document/journal',
    'document/materialize',
    'document/materialize-node-cache',
  ]) {
    expect(run(pro + file + '.ts').result.rule?.commands).toContain('bun test ./' + path);
  }
});

test('redo checks the text inside restored text boxes and notes', () => {
  const pro = 'packages/pro/src/collaboration/';
  const history = pro + 'document/history-removed-content.ts';
  const testFile = pro + '__tests__/document-restored-content-redo.test.ts';
  const deletions = pro + 'document/paragraph-text-deletions.ts';
  const find = pro + '__tests__/document-search-secondary-peers.test.ts';
  const { status, result } = run(history, deletions, testFile, find);
  expect(status).toBe(0);
  expect(result.reasons).toContainEqual({ path: history, role: 'history' });
  expect(result.reasons).toContainEqual({ path: deletions, role: 'history' });
  expect(result.reasons).toContainEqual({ path: testFile, role: 'regression' });
  expect(result.reasons).toContainEqual({ path: find, role: 'regression' });
  expect(result.rule?.coverage.find((row) => row.id === 'CC-28')?.test).toBe(testFile);
  expect(run(history).result.rule?.commands).toContain('bun test ./' + find);
  expect(result.rule?.commands).toContain('bun test ./' + testFile);
});

test('paragraph undo maps its history and placement files to regression checks', () => {
  const pro = 'packages/pro/src/collaboration/';
  const history = pro + 'document/history-undone.ts';
  const anchor = pro + 'document/history-withdrawn-anchor.ts';
  const record = '.collaboration/changes/withdrawn-anchor.json';
  const filter = pro + 'document/undo-delete-filter.ts';
  const chain = pro + 'document/paragraph-text-follow-chain.ts';
  const tests = [
    'document-undo-cross-paragraph-delete',
    'document-undo-inserted-paragraph',
    'document-undo-join-peer-typing',
    'document-withdrawn-anchor',
    'document-blank-cell-history',
    'document-undo-split-editors',
    'document-undo-split-incremental',
    'document-undone-letter-follows-its-neighbor',
    'paragraph-text-follow-chain',
  ].map((name) => pro + '__tests__/' + name + '.test.ts');
  const { status, result } = run(history, filter, chain, anchor, record, ...tests);
  expect(status).toBe(0);
  expect(result.gaps).toEqual([]);
  expect(result.unmapped).toEqual([]);
  expect(result.reasons).toContainEqual({ path: history, role: 'history' });
  expect(result.reasons).toContainEqual({ path: filter, role: 'history' });
  expect(result.reasons).toContainEqual({ path: chain, role: 'placement' });
  expect(result.reasons).toContainEqual({ path: anchor, role: 'history' });
  expect(result.reasons).toContainEqual({ path: record, role: 'compatibility decision' });
  expect(result.rule?.coverage.find((row) => row.id === 'CC-64')?.test).toBe(
    pro + '__tests__/document-withdrawn-anchor.test.ts'
  );
  expect(result.rule?.coverage.find((row) => row.id === 'CC-27')?.test).toBe(
    pro + '__tests__/document-blank-cell-history.test.ts'
  );
  for (const path of tests) {
    expect(result.reasons).toContainEqual({ path, role: 'regression' });
    expect(result.rule?.commands).toContain('bun test ./' + path);
  }
});

test('redo checks cover omitted cell paragraphs and deleted blocks', () => {
  const dir = 'packages/pro/src/collaboration/';
  const history = dir + 'document/history-cell-merge.ts';
  const removed = dir + 'document/history-deleted-inline.ts';
  const tests = ['document-table-merge-split', 'document-omitted-block-redo'].map(
    (name) => dir + '__tests__/' + name + '.test.ts'
  );
  const { status, result } = run(history, removed, ...tests);
  expect(status).toBe(0);
  expect(result.reasons).toContainEqual({ path: history, role: 'history' });
  expect(result.reasons).toContainEqual({ path: removed, role: 'history' });
  expect(result.rule?.coverage.find((row) => row.id === 'CC-29')?.test).toBe(tests[0]);
  for (const path of tests) {
    expect(result.reasons).toContainEqual({ path, role: 'regression' });
    expect(result.rule?.commands).toContain('bun test ./' + path);
  }
});

test('typing through a projected paragraph selects the source, view, and history checks', () => {
  const pro = 'packages/pro/src/collaboration/';
  for (const [name, role, tests] of [
    [
      'projected-journal',
      'capture',
      ['document-projected-journal', 'document-projected-journal-order'],
    ],
    [
      'projected-text-target',
      'capture',
      ['document-projected-journal', 'document-split-deleted-anchor'],
    ],
    ['journal-projection', 'writer', ['document-journal']],
    ['paragraph-text-typing', 'writer', ['paragraph-text-typing']],
    ['paragraph-text-marks', 'placement', ['paragraph-text-marks', 'paragraph-text-restored-hops']],
    [
      'paragraph-text-view',
      'readers',
      ['document-join-adoption-edits', 'document-undo-join-peer-typing'],
    ],
  ] as const) {
    const path = pro + 'document/' + name + '.ts';
    const result = impact([path], () => false);
    expect(result.reasons).toEqual([{ path, role }]);
    for (const check of tests) {
      const file = pro + '__tests__/' + check + '.test.ts';
      expect(result.rule?.commands).toContain('bun test ./' + file);
      expect(impact([file], () => false).reasons).toEqual([{ path: file, role: 'regression' }]);
    }
  }
});

test('an unknown projection reports a missing owner and keeps the replay commands', () => {
  const dir = 'packages/pro/src/collaboration/document/';
  const paths = [dir + 'journal-projection-typing.ts', dir + 'projected-paragraph-positions.ts'];
  const { status, result } = run(...paths);
  expect(status).toBe(1);
  expect(result.gaps).toEqual(paths);
  expect(result.unmapped).toEqual([]);
  expect(result.selection).toBe('all pilot cases with gaps');
  expect(result.rule?.coverage.find((row) => row.id === 'CC-03')).toMatchObject({
    status: 'partial',
    task: '1.6',
  });
  expect(result.rule?.commands).toEqual(run(input).result.rule?.commands);
});

test('unmapped engine edits list every pilot case without claiming coverage or failing', () => {
  const path = 'packages/core/src/editor/chrome-controls.ts';
  const { status, result } = run(path);
  expect(status).toBe(0);
  expect(result.unmapped).toEqual([path]);
  expect(result.selection).toBe('all pilot cases with unmapped paths');
  expect(result.rule?.cases).toEqual(run().result.rule?.cases);
});

test('changing storage requirements or budgets selects the join rule', () => {
  const { status, result } = run(...paragraphJoin.constraints);
  expect(status).toBe(0);
  expect(result.reasons.map((r) => r.role)).toEqual(['existing contract', 'existing contract']);
  expect(result.rule?.coverage.find((r) => r.id === 'PB-01')?.cases).toEqual(
    result.rule?.populated
  );
  expect(result.rule?.coverage.find((r) => r.id === 'PB-17')).toMatchObject({
    status: 'planned',
    task: '4.4',
  });
});

test('a scenario needs a case, a linked test, or a specific open task', () => {
  const broken = structuredClone(links);
  delete broken['PB-04'];
  broken['PB-03']!.cases!.push('removed');
  broken['PB-02']!.test = 'removed.test.ts';
  broken['PB-01']!.task = '1.1';
  broken['CC-40'] = { task: '2.1' };
  const { issues } = scenarioCoverage(paragraphJoin.tests, broken);
  expect(issues).toEqual([
    'PB-01 missing open task 1.1',
    'PB-02 missing test removed.test.ts',
    'PB-03 missing case removed',
    'Unmapped scenario PB-04 Equal text loses its neighbor',
    'Missing scenario CC-40',
  ]);
});

test('fixtures, the catalog, linked tests, and the manifest trigger the rule', () => {
  const { status, result } = run(
    'scripts/collaboration/experiments/paragraph-breaks/cases.ts',
    'scripts/collaboration/experiments/paragraph-breaks/impact.ts',
    paragraphJoin.tests[0]!,
    'openspec/changes/full-document-yjs-collaboration/authorable-mutation-manifest.json'
  );
  expect(status).toBe(0);
  expect(result.reasons.map((r) => r.role).sort()).toEqual([
    'experiment',
    'experiment',
    'operation coverage',
    'regression',
  ]);
});

test('editor and workspace dependency changes trigger every schedule', () => {
  const paths = [
    'bun.lock',
    'package.json',
    'packages/pro/package.json',
    'packages/core/package.json',
  ];
  const report = impact(paths, () => false);
  expect(report.selection).toBe('all pilot cases');
  expect(report.reasons.map((r) => r.role)).toEqual(paths.map(() => 'dependencies'));
});

test('a change to the boundary plan selects the join replays and identifies the contract', () => {
  const plan = 'openspec/changes/collaboration-paragraph-boundaries/';
  const contract = plan + 'specs/collaboration-paragraph-boundaries/spec.md';
  const { status, result } = run(plan + 'design.md', contract);
  expect(status).toBe(0);
  expect(result.reasons).toEqual([
    { path: plan + 'design.md', role: 'boundary plan' },
    { path: contract, role: 'boundary plan' },
  ]);
  expect(result.rule?.populated).toContain('populated/received');
  expect(run(input).result.rule?.requirements).toContain(contract);
  expect(verifyRule(paragraphJoin, (path) => path !== contract)).toEqual([
    'Missing path ' + contract,
  ]);
});

test('unrelated changes and no changes select nothing', () => {
  expect(run('docs/site/content/fonts.mdx').result.rule).toBeNull();
  expect(impact([], () => true).selection).toBe('no changes');
  expect(impact([], () => true).rule).toBeNull();
});

test('a broken operation, role, owner, test, or fixture names the problem', () => {
  expect(verifyRule(paragraphJoin)).toEqual([]);
  const broken = structuredClone(paragraphJoin);
  broken.owners.capture = [];
  broken.owners.history = ['missing-owner.ts'];
  broken.tests = ['missing.test.ts'];
  broken.operations = ['missing-op'];
  broken.decisions = ['missing-decision.json'];
  broken.examples = ['missing-example'];
  expect(verifyRule(broken)).toEqual([
    'Missing owner for capture',
    'Missing path missing-owner.ts',
    'Missing path missing.test.ts',
    'Missing path missing-decision.json',
    'Missing operation missing-op',
    'Missing fixture missing-example',
  ]);
});

test('the working copy includes untracked pilot fixtures in path selection', () => {
  const dir = mkdtempSync(resolve(import.meta.dir, 'untracked-'));
  const file = resolve(dir, 'commands.ts');
  try {
    writeFileSync(file, 'export const controls = [];\n');
    const child = Bun.spawnSync([Bun.which('bun')!, cli, '--json', '--changed', 'HEAD']);
    const result = JSON.parse(child.stdout.toString()) as ReturnType<typeof impact>;
    const path = relative(resolve(import.meta.dir, '../../../..'), file);
    expect(result.reasons).toContainEqual({ path, role: 'experiment' });
  } finally {
    unlinkSync(file);
    rmdirSync(dir);
  }
});

test('a paragraph writer change checks both the first delivery and undo after another edit', () => {
  const path = 'packages/pro/src/collaboration/document/paragraph-text-writer.ts';
  const { status, result } = run(path);
  expect(status).toBe(0);
  expect(result.reasons).toEqual([{ path, role: 'writer' }]);
  expect(result.rule!.commands).toContain(
    'bun test ./scripts/collaboration/experiments/paragraph-breaks/inside-undo.test.ts'
  );
  expect(result.rule!.commands).toContain(
    'bun test ./scripts/collaboration/experiments/paragraph-breaks/equal-text.test.ts'
  );
  expect(result.rule!.coverage.find((row) => row.id === 'PB-04')).toMatchObject({
    status: 'partial',
    test: 'scripts/collaboration/experiments/paragraph-breaks/equal-text.test.ts',
    task: '4.3',
  });
  expect(result.rule!.baseline).toEndWith('compare.ts --baseline');
});

test('the staged decision selects all owners and catches removal of an individual dependency', () => {
  const decision = '.collaboration/changes/empty-paragraph-join-follows.json';
  const owner = 'packages/pro/src/collaboration/document/empty-join-placement.ts';
  const staged = joinRule((path) => path === decision);
  expect(staged.owners.placement).toContain(owner);
  expect(staged.tests).toContain(
    'packages/pro/src/collaboration/__tests__/document-join-delayed-edits.test.ts'
  );
  expect(verifyRule(staged, (path) => path !== owner)).toEqual(['Missing path ' + owner]);
  expect(joinRule((path) => path === owner).decisions).toContain(decision);
  expect(joinRule(() => false).owners.placement).not.toContain(owner);
});

test('every fixed editor case names its placement requirement in the change report', () => {
  const { status, result } = run(input);
  expect(status).toBe(0);
  const owners = result.rule!.coverage.filter((row) => row.id.startsWith('PB-'));
  const pairs = [...scenarios, ...partial, ...populated];
  const history = [...histories()];
  expect(pairs.length * orders.length + history.length).toBe(346);
  for (const fixture of [...pairs, ...history]) {
    const owner = owners.find((row) => row.id === fixture.requirement);
    expect(owner?.cases).toContain(fixture.name);
  }
  const adjacent = owners.find((row) => row.id === 'PB-28');
  expect(adjacent?.cases).toHaveLength(38);
  expect(adjacent?.test).toBe(
    'scripts/collaboration/experiments/paragraph-breaks/type-after-undo.test.ts'
  );
  expect(result.rule!.commands).toContain(
    'bun test ./scripts/collaboration/experiments/paragraph-breaks/type-after-undo.test.ts'
  );
  expect(owners.find((row) => row.id === 'PB-19')).toMatchObject({
    status: 'partial',
    test: 'packages/pro/src/collaboration/__tests__/document-delayed-undo.test.ts',
    task: '4.2',
  });
  const deletion = owners.find((row) => row.id === 'PB-29');
  expect(deletion?.cases).toContain('observed deletion');
  expect(deletion?.test).toBe(
    'scripts/collaboration/experiments/paragraph-breaks/type-after-undo.test.ts'
  );
  expect(deletion).toMatchObject({ status: 'partial', task: '4.11' });
});

test('a live fixture without its own placement requirement fails discovery', () => {
  const broken = structuredClone(links);
  broken['PB-27'] = { cases: ['empty source', 'empty destination'] };
  // An unrelated case mentioning the missing name cannot supply the evidence.
  broken['PB-28']!.cases!.push('edited suffix');
  const { issues } = scenarioCoverage(paragraphJoin.tests, broken);
  expect(issues).toContain('PB-27 missing link to edited suffix');
});

test('a borrowed case alone cannot mark another placement rule as covered', () => {
  const broken = structuredClone(links);
  broken['PB-04'] = { cases: ['populated/original'] };
  expect(scenarioCoverage(paragraphJoin.tests, broken).issues).toContain(
    'PB-04 missing primary case'
  );
});

test('two fixed cases cannot share a replay name', () => {
  const duplicate = [...scenarios, ...partial, ...populated, ...histories(), scenarios[0]!];
  const { issues } = scenarioCoverage(paragraphJoin.tests, links, undefined, duplicate);
  expect(issues).toEqual(['Duplicate case ' + scenarios[0]!.name]);
});
