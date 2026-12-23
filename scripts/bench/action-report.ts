import { validMeasurement } from './action-report-comment.mjs';
import type { WorkGroup } from './action-attribution.ts';
import {
  jumpActions,
  jumpSizes,
  jumpTitle,
  jumpWork,
  scanActions,
  scanSize,
} from './action-shapes.ts';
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
  if (scanActions.includes(label)) {
    const warm = label.startsWith('warm ');
    return [
      row('binding.search', 'builds', warm ? 0 : 1),
      row('binding.search', 'visits', warm ? 0 : size),
      row('store.node', 'builds', 0),
      row('store.node', 'visits', 0),
    ];
  }
  if (jumpActions.includes(label)) {
    // The enforced limits are in jumpWork(). Only the first jump needs an index.
    const first = label === 'first header jump';
    return [
      row('store.node', 'builds', Number(first)),
      row('store.node', 'visits', first ? jumpWork(size, runs ?? 1).target : 0),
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

// A local selection on the last page should not need earlier pages.
// Exclude getPageGeometry, whose contract requires a box for every page.
const pageActions = {
  'paragraph text': 'editor.text',
  'current page': 'editor.page',
  'total pages': 'editor.count',
  'caret rectangle': 'editor.selection',
  'programmatic caret': 'editor.selection',
  'repeated caret read': 'editor.selection',
  'one selection listener': 'editor.selection',
  'two selection listeners': 'editor.selection',
  'after removing listeners': 'editor.selection',
  'Shift ArrowLeft': 'layout.range',
  'Shift ArrowRight': 'layout.range',
  'Shift ArrowDown': 'layout.range',
  'Shift End': 'layout.range',
  'Shift Home': 'layout.range',
  ArrowDown: 'layout.vertical',
  ArrowUp: 'layout.vertical',
} as const;

export function pageOwner(label: string) {
  if (label === 'page geometry') return 'editor.geometry';
  if (Object.hasOwn(pageActions, label)) return pageActions[label as keyof typeof pageActions];
}

export function pageRow(label: string, size: number, visits: number, sources: readonly string[]) {
  const read = pageOwner(label);
  if (!read || read === 'editor.geometry') return;
  return {
    action: label,
    size,
    runs: 1,
    phase: 'input',
    read,
    owner: reads[read].owner,
    counter: 'otherPageVisits' as const,
    peak: visits,
    limit: 0,
    callers: sources.filter((s) => /^packages\/core\/src\/[\w./-]+\.ts:\d+$/.test(s)).slice(0, 4),
  };
}

type PageRow = NonNullable<ReturnType<typeof pageRow>>;

// Name every action above its target on one line per counter. A list of example
// actions would hide the others when an example reaches its target.
export function pageAdvisories(rows: readonly PageRow[], pageCount: number) {
  const counters = new Map<string, PageRow[]>();
  for (const row of rows) {
    if (row.peak <= row.limit) continue;
    const counter = row.read + '.' + row.counter;
    const group = counters.get(counter);
    if (group) group.push(row);
    else counters.set(counter, [row]);
  }
  return [...counters].map(([counter, group]) => {
    const callers = [...new Set(group.flatMap((row) => row.callers))];
    return [
      `[advisory] ${counter}`,
      `${pageCount} pages`,
      'actual/target: ' + group.map((row) => `${row.action} ${row.peak}/${row.limit}`).join(', '),
      ...(callers.length ? ['from ' + callers.join(', ')] : []),
      'owner ' + group[0]!.owner,
      `bun run check:reads -t 'keyboard read limits with ${pageCount} pages'`,
    ].join(' · ');
  });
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
    indexBuilds: number;
    indexVisits: number;
  },
  command = 'bun run check:reads'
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
        `${action} recorded ${total} of ${observed} ${read}.${metric}. See ${reads[read].owner}. Run ${command}.`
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
  // Another export can also read the index. Its work must not disappear from these rows.
  if (scanActions.includes(action) || jumpActions.includes(action)) {
    check('store.node', 'builds', work.indexBuilds);
    check('store.node', 'visits', work.indexVisits);
  }
}

// A skipped action must not silently disappear from the head report.
type Row = ReturnType<typeof workRows>[number] | PageRow;
export function expectedRows(): Row[] {
  return [
    ...scanActions.flatMap((label) => workRows(label, scanSize, 1, [])),
    ...jumpSizes.flatMap(([size, runs]) =>
      jumpActions.flatMap((label) => workRows(label, size, runs, []))
    ),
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
    ...[16, 1024].flatMap((size) =>
      Object.keys(pageActions).map((label) => pageRow(label, size, 0, [])!)
    ),
  ];
}

// Name the case to run again. A missing row needs the whole report to show that it is back.
function repeat(rows: Row[]) {
  const titles = rows
    .filter((row) => jumpActions.includes(row.action))
    .map((row) => `bun run check:reads -t '${jumpTitle(row.size, row.runs)}'`);
  return ['', ...new Set(titles), 'bun run bench:actions --work'].join('\nRun ');
}

export function workReport(rows: Row[]) {
  const expected = expectedRows();
  const key = (row: Row) =>
    JSON.stringify([row.action, row.size, row.runs, row.phase, row.read, row.counter]);
  const missing = new Map(expected.map((row) => [key(row), row]));
  for (const row of rows) {
    if (!validMeasurement(row)) throw new Error('Invalid action measurement');
    const template = missing.get(key(row));
    if (!template) throw new Error('Unexpected measurement: ' + key(row) + repeat([row]));
    if (template.owner !== row.owner || template.limit !== row.limit)
      throw new Error('Invalid action measurement: ' + key(row) + repeat([row]));
    missing.delete(key(row));
  }
  if (missing.size)
    throw new Error(
      'Missing measurements: ' + [...missing.keys()].join(', ') + repeat([...missing.values()])
    );
  return { schema: 1, fixture: 'generated-actions-v1', runtime: Bun.version, rows };
}
