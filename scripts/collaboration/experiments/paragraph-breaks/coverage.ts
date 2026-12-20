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
const family = (issue: string) => fixtures.filter((h) => h.issue === issue).map((h) => h.name);

type Coverage = { cases?: string[]; test?: string; task?: string };
const discovery = { test: pilot + 'impact.test.ts' };
const model = { test: pilot + 'sequence.test.ts' };
const baseline = { test: pilot + 'baseline.test.ts' };
const cells = peer + 'document-cell-rectangle-typing.test.ts';
const undo = family('PB-07');

export const links: Record<string, Coverage> = {
  'PB-01': { cases: family('PB-01') },
  'PB-02': { cases: family('PB-02') },
  'PB-03': { cases: family('PB-03'), task: '4.6' },
  'PB-04': { task: '4.3' },
  'PB-05': {
    test: pilot + 'editor.test.ts',
    cases: family('PB-05'),
    task: '4.6',
  },
  'PB-06': { cases: family('PB-06'), task: '4.6' },
  'PB-07': { cases: undo },
  'PB-08': { cases: family('PB-08') },
  'PB-09': { cases: family('PB-09') },
  'PB-10': { cases: family('PB-10') },
  'PB-11': { cases: family('PB-11') },
  'PB-12': { cases: family('PB-12') },
  'PB-13': { task: '4.4' },
  'PB-14': { test: cells, task: '4.5' },
  'PB-15': { test: peer + 'document-join-concurrent-typing.test.ts', task: '4.4' },
  'PB-16': { task: '4.3' },
  'PB-17': { task: '4.4' },
  'PB-18': { task: '4.5' },
  'PB-19': { task: '4.2' },
  'PB-20': { task: '4.7' },
  'PB-21': { task: '5.1' },
  'PB-22': { task: '5.4' },
  'PB-23': { cases: ['populated/original', 'populated/received'], task: '3.1' },
  'PB-24': { task: '6.3' },
  'PB-25': { task: '5.5' },
  'PB-26': { cases: family('PB-26') },
  'PB-27': { cases: family('PB-27') },
  'PB-28': { cases: family('PB-28') },
  'PB-29': { cases: family('PB-29') },
  'PB-30': { cases: family('PB-30') },
  'PB-31': { cases: family('PB-31') },
  'PB-32': { cases: family('PB-32') },
  'CC-01': discovery,
  'CC-02': discovery,
  'CC-03': { ...discovery, task: '1.5' },
  'CC-04': discovery,
  'CC-05': { cases: ['empty source'] },
  'CC-06': { cases: ['observed deletion'] },
  'CC-07': { ...model, task: '2.4' },
  'CC-08': { task: '2.1' },
  'CC-09': { ...model, task: '2.4' },
  'CC-10': { task: '2.1' },
  'CC-11': { test: cells, task: '3.4' },
  'CC-12': { cases: undo },
  'CC-13': { task: '2.3' },
  'CC-14': { cases: ['identical joins'], task: '2.4' },
  'CC-15': { ...model, task: '2.4' },
  'CC-16': { cases: family('PB-11') },
  'CC-17': { cases: ['edited suffix'] },
  'CC-18': { ...model, task: '0.7' },
  'CC-19': { ...model, task: '3.1' },
  'CC-20': baseline,
  'CC-21': { task: '3.2' },
  'CC-22': { task: '3.1' },
  'CC-23': { task: '3.5' },
  'CC-24': { task: '3.5' },
  'CC-25': { task: '3.5' },
  'CC-26': { ...baseline, task: '3.6' },
};

const read = (file: string) => readFileSync(resolve(import.meta.dir, '../../../..', file), 'utf8');

export function scenarioCoverage(tests: string[], catalog = links, load = read) {
  const names = new Set(fixtures.map((s) => s.name));
  const issues: string[] = [];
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
        if (!names.has(name)) issues.push(id + ' missing case ' + name);
      }
      if (link.test && !tests.includes(link.test)) issues.push(id + ' missing test ' + link.test);
      if (link.task && !pending.has(link.task)) issues.push(id + ' missing open task ' + link.task);
      const status = !link.task ? 'pilot' : link.cases || link.test ? 'partial' : 'planned';
      rows.push({ id, title, path, ...link, status, ...(link.task ? { tasks } : {}) });
    }
  }
  for (const id of Object.keys(catalog)) if (!seen.has(id)) issues.push('Missing scenario ' + id);
  // The reverse check catches a fixture that a spec or catalog edit silently orphaned.
  for (const { issue, name } of fixtures) {
    if (!catalog[issue]?.cases?.includes(name)) issues.push(issue + ' missing link to ' + name);
  }
  return { issues, rows };
}
