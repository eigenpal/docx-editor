import { validMeasurement } from './action-report-comment.mjs';
import type { WorkGroup } from './action-attribution.ts';
import { reads } from './read-registry.ts';

// Keep zero measurements. An absent row means this case was never measured.
// Only the generated scenario names below can appear in the shared report.
const selection = [
  'forward range',
  'reverse range',
  'selection inside bookmark',
  'selection with two subscribers',
  'can go to missing bookmark',
  'go to bookmark',
];
const find = [
  'cold Find',
  'warm Find',
  'batch Find',
  'Find after insertText',
  'Find after undo',
  'Find after redo',
  'Find after eviction',
];

export function workRows(
  label: string,
  size: number,
  runs: number | undefined,
  groups: WorkGroup[]
) {
  const sources = (id: WorkGroup['read']) => groups.filter((group) => group.read === id);
  function row(id: WorkGroup['read'], counter: 'builds' | 'visits' | 'copied', limit: number) {
    const matches = sources(id);
    const peak = Math.max(0, ...matches.map((group) => group[counter]));
    const callers = new Set(
      matches
        .filter((group) => group[counter] === peak)
        .flatMap((group) => Object.keys(group.callers))
        .flatMap(
          (name) => name.match(/packages\/(?:core|react|vue)\/src\/[\w./-]+\.tsx?:\d+/g) ?? []
        )
    );
    return {
      action: label,
      size,
      runs: runs ?? 1,
      phase: 'input',
      read: id,
      owner: reads[id].owner,
      counter,
      peak,
      limit,
      callers: [...callers].slice(0, 4),
    };
  }
  if (selection.includes(label)) {
    const nameOnly = label === 'go to bookmark' || label === 'can go to missing bookmark';
    return [
      row('binding.stories', 'builds', 1),
      row('editor.bookmarks', 'builds', nameOnly ? 0 : 1),
      row('editor.order', 'builds', 1),
      row('editor.order', 'copied', label === 'forward range' ? size : 0),
    ];
  }
  if (find.includes(label)) {
    const warm = ['warm Find', 'Find after undo', 'Find after redo'].includes(label);
    const visits = label === 'Find after insertText' ? 1 : size;
    return [
      row('binding.search', 'builds', warm ? 0 : 1),
      row('binding.search', 'visits', warm ? 0 : visits),
    ];
  }
  return [];
}

// A missing trace group and a measured zero look the same in a peak.
// Check the independent observations before reducing per-input groups.
export function checkAttribution(
  action: string,
  groups: WorkGroup[],
  work: {
    lists: number;
    listBuilds: number;
    storyBuilds: number;
    searchBuilds: number;
    storyParts: number;
    orderBuilds: number;
    paragraphIds: number;
    paragraphIdsIn: number;
    searchCalls: number;
    searchVisits: number;
    storyWalks: number;
    walkedParagraphs: number;
  }
) {
  function check(
    read: WorkGroup['read'],
    metric: 'calls' | 'builds' | 'visits' | 'copied',
    observed: number
  ) {
    const total = groups.reduce(
      (sum, group) => (group.read === read ? sum + group[metric] : sum),
      0
    );
    if (observed !== total)
      throw new Error(
        `${action} recorded ${total} of ${observed} ${read}.${metric}. See ${reads[read].owner}. Run bun run check:reads.`
      );
  }
  check('editor.bookmarks', 'calls', work.lists);
  check('editor.bookmarks', 'builds', work.listBuilds);
  check('binding.stories', 'builds', work.storyBuilds);
  check('binding.search', 'builds', work.searchBuilds);
  check('binding.stories', 'calls', work.storyParts);
  check('editor.order', 'builds', work.orderBuilds);
  check('editor.order', 'copied', work.paragraphIds + work.paragraphIdsIn);
  check('binding.search', 'calls', work.searchCalls);
  check('binding.search', 'visits', work.searchVisits);
  check('store.paragraphs', 'calls', work.storyWalks);
  check('store.paragraphs', 'visits', work.walkedParagraphs);
}

// A skipped action must not silently disappear from the head report.
type Row = ReturnType<typeof workRows>[number];
export function workReport(rows: Row[]) {
  const expected = [
    ...[8, 1024].flatMap((size) =>
      selection.flatMap((label) => workRows(label, size, undefined, []))
    ),
    ...[
      [8, 1],
      [1024, 1],
      [8, 32],
    ].flatMap(([size, runs]) =>
      find.flatMap((label) =>
        label === 'Find after eviction' && (size !== 8 || runs !== 1)
          ? []
          : workRows(label, size!, runs, [])
      )
    ),
  ];
  const key = (row: Row) =>
    JSON.stringify([row.action, row.size, row.runs, row.phase, row.read, row.counter]);
  const missing = new Map(expected.map((row) => [key(row), row]));
  for (const row of rows) {
    if (!validMeasurement(row)) throw new Error('Invalid action measurement');
    const template = missing.get(key(row));
    if (!template) throw new Error('Unexpected measurement: ' + key(row));
    if (template.owner !== row.owner || template.limit !== row.limit)
      throw new Error('Invalid action measurement: ' + key(row));
    missing.delete(key(row));
  }
  if (missing.size) throw new Error('Missing measurements: ' + [...missing.keys()].join(', '));
  return { schema: 1, fixture: 'generated-actions-v1', runtime: Bun.version, rows };
}
