import type { WorkGroup } from './action-attribution.ts';
import { scanActions, scanSize } from './action-shapes.ts';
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

// A skipped action must not silently disappear from the head report.
type Row = ReturnType<typeof workRows>[number] | NonNullable<ReturnType<typeof pageRow>>;
export function workReport(rows: Row[]) {
  const expected = [
    ...scanActions.flatMap((label) => workRows(label, scanSize, 1, [])),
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
  const key = (row: Row) =>
    [row.action, row.size, row.runs, row.phase, row.read, row.counter].join('/');
  const missing = new Set(expected.map(key));
  for (const row of rows) {
    if (!missing.delete(key(row))) throw new Error('Unexpected measurement: ' + key(row));
  }
  if (missing.size) throw new Error('Missing measurements: ' + [...missing].join(', '));
  return { schema: 1, fixture: 'generated-actions-v1', runtime: Bun.version, rows };
}
