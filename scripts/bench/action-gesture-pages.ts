import { readHandler } from './action-handler-witness.ts';
import { docx } from '../../packages/core/src/editor/__tests__/paginated-surface-fixtures.ts';

// ECMA-376 Part 1: each generated w:p (CT_P, §17.3.1.22) holds one w:r
// (CT_R, §17.3.2.25) with the w:t (CT_Text, §17.3.3.31) "abcdefgh".
// Every eighth paragraph starts a page with w:pageBreakBefore (CT_OnOff,
// §17.3.1.23).
export const TEXT = 'abcdefgh';
export function pageFixture(size: number, tail = '') {
  return docx(
    Array.from(
      { length: size },
      (_, i) =>
        '<w:p>' +
        (i && i % 8 === 0 ? '<w:pPr><w:pageBreakBefore/></w:pPr>' : '') +
        '<w:r><w:t>' +
        TEXT +
        '</w:t></w:r></w:p>'
    ).join('') + tail
  );
}

type Watched = 'pages' | 'displayIds' | 'modelIds';
export interface PageBudget {
  /** The index of the target page. */
  targetPage?: number;
  /** Reads of the target page. */
  targetReads?: number;
  /** Reads of each page that is not the target page. */
  perOtherPage?: number;
  /** Total reads outside the target, including pages below their individual limit. */
  maxOtherReads?: number;
  /** Element reads of the layout paragraph order. */
  displayIds?: number;
  /** Element reads of the model paragraph order. */
  modelIds?: number;
}

interface Layout {
  readonly pages: readonly unknown[];
}

/**
 * The current layout and orders after a step. A step that commits publishes
 * a new layout and new orders. The monitor watches them too.
 */
export interface PublishedOrders {
  /** The published layout. It must not flush. */
  layout(): Layout;
  display(layout: Layout): readonly string[];
  model(): readonly string[];
  /** The cache key of the model order: the root of the body part. It must not flush. */
  modelKey(): object;
  /**
   * Model orders of trees that the step can return to, such as with Undo. These orders are
   * already cached, so the step makes no cache entry. Their reads count from the start.
   */
  earlier?: readonly (readonly string[])[];
}

const isLayout = (key: unknown): key is Layout =>
  typeof key === 'object' &&
  key !== null &&
  Object.hasOwn(key, 'pages') &&
  Object.hasOwn(key, 'revision') &&
  Array.isArray((key as Layout).pages);

// Keep only source locations. Resolve the responsible handler when a
// limit fails, so a passing check does no extra source analysis.
function caller() {
  const prior = Error.stackTraceLimit;
  try {
    Error.stackTraceLimit = 32;
    const stack = new Error().stack?.replaceAll('\\', '/');
    return stack?.match(/packages\/core\/src\/[\w./-]+\.ts:\d+:\d+/g)?.join(' ') ?? '';
  } finally {
    Error.stackTraceLimit = prior;
  }
}

function readsByLine(paths: ReadonlyMap<string, number>) {
  const totals = new Map<string, number>();
  for (const [path, count] of paths) {
    const frames = path.split(' ');
    const source = frames[0]?.replace(/:\d+$/, '') || 'unknown';
    const handler = readHandler(frames);
    const line = handler && handler !== source ? source + ' via ' + handler : source;
    totals.set(line, (totals.get(line) ?? 0) + count);
  }
  return [...totals]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .map(([line, n]) => `  ${n} × ${line}`);
}

// Count element reads on the generated layout and order arrays. Keep their
// identity, so that the caches still hit. Restore them before disposal.
//
// With `published`, a step also watches each layout and order that it
// publishes. The engine caches a layout and its paragraph order by identity
// in WeakMaps, and the model order by the body root. The monitor watches a
// layout from its first WeakMap lookup, and an order from its cache entry.
// After the step, it fails if the current layout or a cached order is not
// watched. Reads before the first lookup of a new layout do not count.
export function monitorPages(
  test:
    | 'keyboard-input'
    | 'pointer'
    | 'composition'
    | 'gesture-witness'
    | 'clipboard'
    | 'clipboard-witness',
  pages: readonly unknown[],
  display: readonly string[],
  model: readonly string[],
  published?: PublishedOrders
) {
  const restore: (() => void)[] = [];
  const watched = new WeakSet<object>();
  let active: ((key: Watched, i: number) => void) | undefined;
  function watch(key: Watched, array: readonly unknown[]) {
    if (watched.has(array)) return;
    watched.add(array);
    const descriptors = array.map((_, i) => Object.getOwnPropertyDescriptor(array, i)!);
    restore.push(() => descriptors.forEach((d, i) => Object.defineProperty(array, i, d)));
    descriptors.forEach((d, i) =>
      Object.defineProperty(array, i, {
        configurable: true,
        enumerable: d.enumerable,
        get() {
          active?.(key, i);
          return d.value;
        },
      })
    );
  }
  const close = () =>
    restore
      .splice(0)
      .reverse()
      .forEach((undo) => undo());
  try {
    watch('pages', pages);
    watch('displayIds', display);
    watch('modelIds', model);
    for (const order of published?.earlier ?? []) watch('modelIds', order);
  } catch (error) {
    close();
    throw error;
  }

  // Watch each layout and order that the step publishes, while it runs.
  function follow(orders: PublishedOrders) {
    const proto = WeakMap.prototype;
    const { get, has, set } = proto;
    let busy = false;
    function seen(key: unknown, value?: unknown, stored = false) {
      if (busy) return;
      busy = true;
      try {
        if (!isLayout(key)) {
          if (stored && Array.isArray(value) && key === orders.modelKey()) watch('modelIds', value);
          return;
        }
        watch('pages', key.pages);
        const order = stored && (value as { order?: unknown } | undefined)?.order;
        if (Array.isArray(order)) watch('displayIds', order);
      } finally {
        busy = false;
      }
    }
    proto.get = function (this: WeakMap<object, unknown>, key: object) {
      seen(key);
      return get.call(this, key);
    };
    proto.has = function (this: WeakMap<object, unknown>, key: object) {
      seen(key);
      return has.call(this, key);
    };
    proto.set = function (this: WeakMap<object, unknown>, key: object, value: unknown) {
      const result = set.call(this, key, value);
      seen(key, value, true);
      return result;
    };
    return {
      stop() {
        Object.assign(proto, { get, has, set });
      },
      // Run before stop() and with no counting. A current layout or order
      // that the monitor did not watch was cached during the step, and its
      // reads were not counted. An order computed now gets a cache entry, so
      // the monitor watches it.
      verify() {
        const problems: string[] = [];
        const layout = orders.layout();
        if (!watched.has(layout.pages))
          problems.push('The step published a layout that the monitor did not watch.');
        for (const [name, read] of [
          ['layout paragraph order', () => orders.display(layout)],
          ['model paragraph order', () => orders.model()],
        ] as const) {
          if (!watched.has(read()))
            problems.push(`The step cached a ${name} that the monitor did not watch.`);
        }
        return problems;
      },
    };
  }

  function measure<T>(label: string, budget: PageBudget, run: () => T) {
    if (
      (budget.perOtherPage ?? 0) > 0 &&
      (!Number.isSafeInteger(budget.maxOtherReads) || budget.maxOtherReads! < 0)
    )
      throw new Error(label + ' needs a total limit for reads outside the target page');
    const hits: number[] = [];
    const ids = { displayIds: 0, modelIds: 0 };
    // Reads of each array position, by the line that read it.
    const callers = new Map<string, Map<string, number>>();
    const problems: string[] = [];
    const breached = new Set<string>();
    const limitOf = (key: Watched, i: number) =>
      (key === 'pages'
        ? i === budget.targetPage
          ? budget.targetReads
          : budget.perOtherPage
        : budget[key]) ?? 0;
    const nameOf = (key: Watched, i: number) => (key === 'pages' ? `page[${i}]` : key);
    active = (key, i) => {
      const value = key === 'pages' ? (hits[i] = (hits[i] ?? 0) + 1) : ++ids[key];
      const name = nameOf(key, i);
      const lines = callers.get(name) ?? new Map<string, number>();
      callers.set(name, lines);
      const line = caller();
      lines.set(line, (lines.get(line) ?? 0) + 1);
      if (value > limitOf(key, i)) breached.add(name);
    };
    const followed = published && follow(published);
    let result!: T;
    try {
      result = run();
      active = undefined;
      if (followed) problems.push(...followed.verify());
    } finally {
      active = undefined;
      followed?.stop();
    }
    for (const name of breached) {
      const page = /^page\[(\d+)\]$/.exec(name);
      const key: Watched = page ? 'pages' : (name as Watched);
      const i = page ? Number(page[1]) : 0;
      const count = page ? hits[i]! : ids[key as 'displayIds' | 'modelIds'];
      const lines = readsByLine(callers.get(name)!);
      problems.push(`${name} = ${count} (limit ${limitOf(key, i)}). Reads by line:`, ...lines);
    }
    const otherReads = hits.reduce((sum, n, i) => (i === budget.targetPage ? sum : sum + n), 0);
    if (budget.maxOtherReads !== undefined && otherReads > budget.maxOtherReads) {
      // Group the same call across all pages. A scan can stay below every per-page limit.
      const paths = new Map<string, number>();
      hits.forEach((count, i) => {
        if (!count || i === budget.targetPage) return;
        for (const [path, n] of callers.get('page[' + i + ']')!)
          paths.set(path, (paths.get(path) ?? 0) + n);
      });
      problems.push(
        'otherReads = ' +
          otherReads +
          ' (limit ' +
          budget.maxOtherReads +
          '). Reads outside the target by line:',
        ...readsByLine(paths)
      );
    }
    if (problems.length)
      throw new Error(
        [
          `Unexpected work during ${label} (${pages.length} pages)`,
          ...problems,
          `Reproduce with bun test ./scripts/bench/action-${test}.test.ts`,
        ].join('\n')
      );
    /** Page reads that start in one engine file, on the target page and on the other pages. */
    const readsFrom = (file: string) => {
      const reads = { target: 0, other: 0 };
      const others = new Map<string, number>();
      for (const [name, paths] of callers) {
        if (!name.startsWith('page[')) continue;
        const page = name === `page[${budget.targetPage}]` ? 'target' : 'other';
        for (const [path, count] of paths)
          if (path.startsWith(`packages/core/src/${file}:`)) {
            reads[page] += count;
            if (page === 'other') others.set(path, (others.get(path) ?? 0) + count);
          }
      }
      return { ...reads, otherLines: readsByLine(others) };
    };
    return { result, hits, ids, otherReads, readsFrom };
  }
  return { measure, close };
}

/** Report the largest measured count per step on this fixture. A
 * per-page limit is an upper bound, not an estimate of actual work. */
export function otherPageAdvisory(label: string, pageCount: number) {
  const steps = new Map<string, { reads: number; limit?: number }>();
  function summary() {
    if (!steps.size) return;
    return (
      `[advisory] ${label} · ${pageCount} pages · reads outside the target page · ` +
      [...steps]
        .map(
          ([step, { reads, limit }]) =>
            step + ' ' + reads + (limit === undefined ? '' : '/' + limit)
        )
        .join(', ') +
      ' · target 0 · bun run check:reads'
    );
  }
  return {
    add(step: string, reads: number, limit?: number) {
      if (reads > (steps.get(step)?.reads ?? 0)) steps.set(step, { reads, limit });
    },
    summary,
    report() {
      if (process.env.npm_lifecycle_event !== 'check:reads') return;
      const message = summary();
      if (message) console.warn(message);
    },
  };
}
