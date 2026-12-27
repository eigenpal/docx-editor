// Every proposed scenario has a runnable check or a named implementation task.
// A partial check never turns a planned case into a supported operation.
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { scenarios, partial, populated } from './cases.ts';
import { histories } from './history.ts';

export const plans = {
  PB: 'openspec/changes/collaboration-paragraph-boundaries/',
  CC: 'openspec/changes/collaboration-conflict-checks/',
};
const pilot = 'scripts/collaboration/experiments/paragraph-breaks/';
const peer = 'packages/pro/src/collaboration/__tests__/';
const fixtures = [...scenarios, ...partial, ...populated, ...histories()];
// Map stable case names independently of each fixture's requirement. The
// baseline records all concrete variants, including deliveries and client IDs.
function family(...groups: string[]) {
  return fixtures
    .map(({ name }) => name)
    .filter((name) => {
      const group = name
        .split(/[/,]/, 1)[0]!
        .replace(/^break order [1-4]{4}$/, 'break order')
        .replace(/^(original|received) Carol [a-z]+$/, '$1 Carol');
      return groups.includes(group);
    });
}

type Coverage = { cases?: string[]; test?: string; task?: string };
const discovery = { test: pilot + 'impact.test.ts' };
const model = { test: pilot + 'sequence.test.ts' };
const baseline = { test: pilot + 'baseline.test.ts' };
const cells = peer + 'document-cell-rectangle-typing.test.ts';
const undo = family('redo');

export const links: Record<string, Coverage> = {
  'PB-01': { cases: family('populated'), test: pilot + 'inside-undo.test.ts' },
  'PB-02': { cases: family('visible digits') },
  'PB-03': { cases: family('split inside'), task: '4.6' },
  'PB-04': { test: pilot + 'equal-text.test.ts', task: '4.3' },
  'PB-05': {
    test: pilot + 'editor.test.ts',
    cases: family('restore the joined break'),
    task: '4.6',
  },
  'PB-06': { cases: family('identical joins'), task: '4.6' },
  'PB-07': { cases: undo },
  'PB-08': { cases: family('undo second') },
  'PB-09': { cases: family('undo both') },
  'PB-10': { cases: family('Carol prefix', 'Carol seam') },
  'PB-11': { cases: family('Carol inside', 'Carol end') },
  'PB-12': { cases: family('Carol delete', 'Carol format') },
  'PB-13': { task: '4.4' },
  'PB-14': { test: cells, task: '4.5' },
  'PB-15': { test: peer + 'document-join-concurrent-typing.test.ts', task: '4.4' },
  'PB-16': { task: '4.3' },
  'PB-17': { task: '4.4' },
  'PB-18': { task: '4.5' },
  'PB-19': { test: peer + 'document-delayed-undo.test.ts', task: '4.2' },
  'PB-20': { task: '4.7' },
  'PB-21': { task: '5.1' },
  'PB-22': { task: '5.4' },
  'PB-23': { cases: ['populated/original', 'populated/received'], task: '3.1' },
  'PB-24': { task: '6.3' },
  'PB-25': { task: '5.5' },
  'PB-26': { cases: family('original Carol', 'received Carol') },
  'PB-27': { cases: family('empty source', 'empty destination', 'edited suffix') },
  'PB-28': {
    test: pilot + 'type-after-undo.test.ts',
    cases: family('offline prefix', 'equal text on both sides', 'break order', 'adjacent joins'),
  },
  'PB-29': {
    test: pilot + 'type-after-undo.test.ts',
    cases: family('last neighbor deleted', 'observed deletion'),
    task: '4.11',
  },
  'PB-30': { cases: family('split across a hidden break', 'split before', 'two breaks') },
  'PB-31': { cases: family('move', 'join again', 'continue left', 'between joins') },
  'PB-32': { cases: family('right first') },
  'CC-01': discovery,
  'CC-02': discovery,
  'CC-03': { test: pilot + 'check.test.mjs', task: '1.6' },
  'CC-04': discovery,
  'CC-05': { cases: ['empty source'] },
  'CC-06': { cases: ['observed deletion'] },
  'CC-61': { test: peer + 'document-join-restored-side.test.ts' },
  'CC-07': { ...model, task: '2.4' },
  'CC-08': { task: '2.1' },
  'CC-09': { ...model, task: '2.4' },
  'CC-10': { task: '2.1' },
  'CC-11': { test: cells, task: '3.4' },
  'CC-12': { cases: undo },
  'CC-28': { test: peer + 'document-restored-content-redo.test.ts' },
  'CC-31': { test: peer + 'document-restored-note-targets.test.ts' },
  'CC-66': { test: peer + 'document-restored-text-view.test.ts' },
  'CC-30': { test: peer + 'document-paragraph-changes-editors.test.ts' },
  'CC-43': { test: peer + 'document-remote-window-journals.test.ts' },
  'CC-44': { test: peer + 'document-remote-window-journals.test.ts' },
  'CC-45': { test: peer + 'document-remote-window-journals.test.ts' },
  'CC-46': { test: peer + 'document-remote-window-journals.test.ts' },
  'CC-47': { test: peer + 'document-restored-content-redo.test.ts' },
  'CC-48': { test: peer + 'document-table-merge-split.test.ts' },
  'CC-49': { test: peer + 'document-comments.test.ts' },
  'CC-50': { test: peer + 'document-cell-selection-undo.test.ts' },
  'CC-51': { test: peer + 'document-remote-listener-edits.test.ts' },
  'CC-53': { test: peer + 'document-queued-text-history.test.ts' },
  'CC-55': { test: peer + 'document-remote-listener-edits.test.ts' },
  'CC-56': { test: peer + 'document-remote-listener-edits.test.ts' },
  'CC-57': { test: peer + 'document-remote-listener-edits.test.ts' },
  'CC-58': { test: peer + 'document-queued-undo-groups.test.ts' },
  'CC-60': { test: peer + 'document-queued-realignment.test.ts' },
  'CC-64': { test: peer + 'document-withdrawn-anchor.test.ts' },
  'CC-65': { test: peer + 'document-unseen-peer-edits.test.ts' },
  'CC-13': { task: '2.3' },
  'CC-14': { cases: ['identical joins'], task: '2.4' },
  'CC-15': { ...model, task: '2.4' },
  'CC-16': { cases: family('Carol inside', 'Carol end') },
  'CC-17': { cases: ['edited suffix'] },
  'CC-18': { ...model, task: '0.7' },
  'CC-19': { ...model, task: '3.1' },
  'CC-20': baseline,
  'CC-21': { task: '3.2' },
  'CC-22': { task: '3.1' },
  'CC-23': { task: '3.5' },
  'CC-24': { task: '3.5' },
  'CC-25': { task: '3.5' },
  'CC-26': { test: pilot + 'review-records.test.ts', task: '3.6' },
  'CC-27': { test: peer + 'document-blank-cell-history.test.ts' },
  'CC-29': { test: peer + 'document-table-merge-split.test.ts' },
};

const read = (file: string) => readFileSync(resolve(import.meta.dir, '../../../..', file), 'utf8');

export function scenarioCoverage(tests: string[], catalog = links, load = read, cases = fixtures) {
  const owners = new Map<string, string>();
  const issues: string[] = [];
  for (const { name, requirement } of cases) {
    if (owners.has(name)) issues.push('Duplicate case ' + name);
    owners.set(name, requirement);
  }
  const rows = [];
  const seen = new Set<string>();
  for (const [prefix, dir] of Object.entries(plans)) {
    const path = dir + 'specs/' + dir.split('/').at(-2) + '/spec.md';
    const tasks = dir + 'tasks.md';
    const titles = load(path).matchAll(/^#### Scenario: (.+)$/gm);
    const pending = new Set([...load(tasks).matchAll(/^- \[ \] (\d+\.\d+) /gm)].map((m) => m[1]));
    for (const [, title] of titles) {
      const id = title!.split(' ')[0]!;
      const link = catalog[id];
      if (
        !id.startsWith(prefix + '-') ||
        !link ||
        (!link.cases?.length && !link.test && !link.task)
      ) {
        issues.push('Unmapped scenario ' + title);
        continue;
      }
      if (seen.has(id)) issues.push('Duplicate scenario ' + id);
      seen.add(id);
      if (link.cases && !link.cases.length) issues.push('Empty case family ' + id);
      for (const name of link.cases ?? []) {
        if (!owners.has(name)) issues.push(id + ' missing case ' + name);
      }
      if (prefix === 'PB' && !link.task && !link.cases?.some((name) => owners.get(name) === id)) {
        issues.push(id + ' missing primary case');
      }
      if (link.test && !tests.includes(link.test)) issues.push(id + ' missing test ' + link.test);
      if (link.task && !pending.has(link.task)) issues.push(id + ' missing open task ' + link.task);
      const status = !link.task ? 'pilot' : link.cases || link.test ? 'partial' : 'planned';
      rows.push({ id, title, path, ...link, status, ...(link.task ? { tasks } : {}) });
    }
  }
  for (const id of Object.keys(catalog)) if (!seen.has(id)) issues.push('Missing scenario ' + id);
  // A secondary check such as PB-23 cannot stand in for the primary placement rule.
  for (const { requirement, name } of cases) {
    if (requirement === 'PB-23' || !catalog[requirement]?.cases?.includes(name)) {
      issues.push(requirement + ' missing link to ' + name);
    }
  }
  return { issues, rows };
}
