// Turns a Chromium CPU profile or a call count into answers about the source: which stage of
// opening the time belongs to, which function spends it, and who calls that function.

import { readFileSync, existsSync } from 'node:fs';
import { SourceMap } from 'node:module';

export interface CpuProfileNode {
  readonly id: number;
  readonly callFrame: {
    readonly functionName: string;
    readonly url: string;
    /** Zero-based, as the DevTools protocol reports it. */
    readonly lineNumber: number;
    readonly columnNumber: number;
  };
  readonly children?: readonly number[];
}

export interface CpuProfile {
  readonly nodes: readonly CpuProfileNode[];
  readonly startTime: number;
  readonly samples: readonly number[];
  readonly timeDeltas: readonly number[];
}

/** Names the source of a generated position, such as `core/src/layout/x.ts:12`. */
export type SourceLocator = (url: string, line: number, column: number) => string | undefined;

/** Reads the source maps that the profile build writes next to its bundles. */
export function sourceLocator(assetPath: (url: string) => string | undefined): SourceLocator {
  const maps = new Map<string, SourceMap | null>();
  return (url, line, column) => {
    let map = maps.get(url);
    if (map === undefined) {
      const path = assetPath(url);
      map =
        path && existsSync(`${path}.map`)
          ? new SourceMap(JSON.parse(readFileSync(`${path}.map`, 'utf8')))
          : null;
      maps.set(url, map);
    }
    const entry = map?.findEntry(line, column);
    if (!entry || !('originalSource' in entry) || !entry.originalSource) return undefined;
    const source = entry.originalSource
      .replace(/^.*\/node_modules\//, 'node_modules/')
      .replace(/^.*\/packages\//, '')
      .replace(/^(\.\.\/)+/, '');
    return `${source}:${entry.originalLine + 1}`;
  };
}

/** The first rule that matches a function or its source names the stage. */
const STAGES: readonly (readonly [string, RegExp])[] = [
  ['garbage collection', /^\(garbage collector\)/],
  ['idle', /^\(idle\)/],
  ['browser', /^\((program|root)\)/],
  ['unzip', /node_modules\/fflate|store\/package\/zip/],
  ['parse', /store\/package\/|core\/src\/store\/parse/],
  ['store', /core\/src\/store\//],
  ['shaping', /harfbuzz|text-shaper|shaped-measurer|layout-shaping|packages?\/fonts/i],
  ['table layout', /core\/src\/layout\/.*(table|cell|row|autofit)/],
  ['lists', /core\/src\/layout\/.*(list|number)/],
  ['styles', /core\/src\/layout\/.*(style|cascade|resolved|properties)/],
  ['layout', /core\/src\/layout\//],
  ['paint', /core\/src\/output\//],
  ['editor', /core\/src\//],
  ['review', /pro\/src\//],
  ['React', /react\/src\/|node_modules\/(react|scheduler)/],
];

export function stageOf(label: string): string {
  return STAGES.find(([, pattern]) => pattern.test(label))?.[0] ?? 'other';
}

export interface ProfileWindow {
  readonly busyMs: number;
  /** Self time by {@link stageOf}. */
  readonly stages: Readonly<Record<string, number>>;
  /** Self time by function, largest first. */
  readonly self: Readonly<Record<string, number>>;
  /** Time inside each function and its callees, largest first. */
  readonly total: Readonly<Record<string, number>>;
  /** For each function, the time it spent for each direct caller. */
  readonly callers: Readonly<Record<string, Readonly<Record<string, number>>>>;
}

const largestFirst = (values: Map<string, number>): Record<string, number> =>
  Object.fromEntries(
    [...values]
      .sort((a, b) => b[1] - a[1])
      .map(([key, value]) => [key, Math.round(value * 10) / 10] as const)
  );

const add = (values: Map<string, number>, key: string, ms: number) =>
  values.set(key, (values.get(key) ?? 0) + ms);

/**
 * Summarize the samples between `fromMs` and `toMs`, measured from the start of the profile.
 * Recursive calls count once in `total`.
 */
export function profileWindow(
  profile: CpuProfile,
  locate: SourceLocator,
  fromMs = 0,
  toMs = Number.POSITIVE_INFINITY
): ProfileWindow {
  const parents = new Map<number, number>();
  const labels = new Map<number, string>();
  for (const node of profile.nodes) {
    for (const child of node.children ?? []) parents.set(child, node.id);
    const { functionName, url, lineNumber, columnNumber } = node.callFrame;
    const source = url ? (locate(url, lineNumber, columnNumber) ?? url) : '';
    const name = functionName || '(anonymous)';
    labels.set(node.id, source ? `${name} ${source}` : name);
  }
  const self = new Map<string, number>();
  const total = new Map<string, number>();
  const stages = new Map<string, number>();
  const callers = new Map<string, Map<string, number>>();
  let busyMs = 0;
  let at = 0;
  profile.samples.forEach((sample, index) => {
    const ms = (profile.timeDeltas[index] ?? 0) / 1000;
    at += ms;
    if (at < fromMs || at > toMs) return;
    const label = labels.get(sample)!;
    add(self, label, ms);
    add(stages, stageOf(label), ms);
    if (!label.startsWith('(idle)')) busyMs += ms;
    const seen = new Set<string>();
    for (let node: number | undefined = sample; node !== undefined; node = parents.get(node)) {
      const own = labels.get(node)!;
      if (seen.has(own)) continue;
      seen.add(own);
      add(total, own, ms);
      const parent = parents.get(node);
      if (parent === undefined) continue;
      let from = callers.get(own);
      if (!from) callers.set(own, (from = new Map()));
      add(from, labels.get(parent)!, ms);
    }
  });
  return {
    busyMs: Math.round(busyMs),
    stages: largestFirst(stages),
    self: largestFirst(self),
    total: largestFirst(total),
    callers: Object.fromEntries([...callers].map(([key, from]) => [key, largestFirst(from)])),
  };
}

/** One script of `Profiler.takePreciseCoverage`. */
export interface ScriptCallCounts {
  readonly url: string;
  readonly functions: readonly {
    readonly functionName: string;
    readonly ranges: readonly { readonly startOffset: number; readonly count: number }[];
  }[];
}

/** Exact calls per function. The counts do not depend on the speed of the machine. */
export function callCounts(
  scripts: readonly ScriptCallCounts[],
  readSource: (url: string) => string | undefined,
  locate: SourceLocator
): Record<string, number> {
  const counts = new Map<string, number>();
  for (const script of scripts) {
    const source = readSource(script.url);
    if (source === undefined) continue;
    const starts = [0];
    for (let at = source.indexOf('\n'); at !== -1; at = source.indexOf('\n', at + 1))
      starts.push(at + 1);
    for (const { functionName, ranges } of script.functions) {
      const range = ranges[0];
      if (!range || range.count === 0 || !functionName) continue;
      let low = 0;
      let high = starts.length - 1;
      while (low < high) {
        const middle = (low + high + 1) >> 1;
        if (starts[middle]! <= range.startOffset) low = middle;
        else high = middle - 1;
      }
      const position = locate(script.url, low, range.startOffset - starts[low]!);
      add(counts, position ? `${functionName} ${position}` : functionName, range.count);
    }
  }
  return largestFirst(counts);
}
