import { reads } from './read-registry.ts';
import type { runPair } from './read-scenarios.ts';

type Row = ReturnType<typeof runPair>[number];

const counters = Object.values(reads)
  .flatMap((read) => ('counters' in read ? [...read.counters] : []))
  .map((path) => ({ path, keys: path.split('.') }));

// Missing or invalid work must never look like a fast read. Check every phase,
// including counters that only provide context and have no limit of their own.
function validate(row: Row) {
  const label = `${row.variant} ${row.step}`;
  for (const { path, keys } of counters) {
    let value: unknown = row;
    for (const key of keys)
      value = value && typeof value === 'object' ? Reflect.get(value, key) : undefined;
    if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0)
      throw new Error(`${label}: missing or invalid counter ${path}`);
  }
  const { pages, front, chain, repeat, tail, totalPageReads, maxReadsPerPage, toc } = row;
  if (!row.ownership.fragments) throw new Error(`${label}: no paragraph owners checked`);
  const canReuse = row.variant === 'spike' && (row.step === 'undo' || row.step === 'redo');
  if (!toc.removed || (!canReuse && !toc.plans)) throw new Error(`${label}: missing removal plan`);
  // Every complete index visits at least its root. The generated pages each
  // contain at least one paragraph, including the break-only page.
  if (toc.indexVisits < toc.indexBuilds)
    throw new Error(`${label}: fewer toc.indexVisits than toc.indexBuilds`);
  for (const jump of ['front', 'chain', 'repeat', 'tail'] as const) {
    const { pageReads, fragments } = row[jump];
    if (fragments < pageReads || (!pageReads && fragments))
      throw new Error(`${label}: inconsistent ${jump}.fragments and ${jump}.pageReads`);
  }
  if (
    !Number.isSafeInteger(pages) ||
    pages < 1 ||
    !front.pageReads ||
    totalPageReads !== front.pageReads + chain.pageReads + repeat.pageReads + tail.pageReads ||
    maxReadsPerPage > totalPageReads ||
    totalPageReads > pages * maxReadsPerPage
  )
    throw new Error(`${label}: inconsistent page counts`);
}

interface Warning {
  severity: 'advisory' | 'regression';
  variant: Row['variant'];
  read: keyof typeof reads;
  counter: string;
  limit: number;
  max: number;
  steps: Row['step'][];
  occurrences: number;
}

// These limits describe the generated sequence, never arbitrary documents. Collect
// outside the timed regions and keep one warning per limit across repeated trials.
export function readWarnings(rows: readonly Row[]): Warning[] {
  const warnings = new Map<string, Warning>();
  for (const row of rows) {
    validate(row);
    const { variant, step, toc } = row;
    // Targets become mandatory on migration. Keep the existing engine ceiling
    // separately so a known opportunity cannot hide an additional pass.
    function check<R extends keyof typeof reads>(
      read: R,
      counter: (typeof reads)[R] extends { counters: readonly (infer C extends string)[] }
        ? C
        : never,
      value: number,
      target: number,
      engineLimit = target
    ) {
      if (value <= target) return;
      const enforced = variant === 'spike' ? target : engineLimit;
      const severity = value > enforced ? 'regression' : 'advisory';
      const limit = severity === 'regression' ? enforced : target;
      const key = `${severity}/${variant}/${read}/${counter}/${limit}`;
      const warning = warnings.get(key);
      if (!warning) {
        warnings.set(key, {
          severity,
          variant,
          read,
          counter,
          limit,
          max: value,
          steps: [step],
          occurrences: 1,
        });
        return;
      }
      warning.max = Math.max(value, warning.max);
      warning.occurrences++;
      if (!warning.steps.includes(step)) warning.steps.push(step);
    }

    check('layout.pageParagraphs', 'ownership.lineReads', row.ownership.lineReads, 0);
    // Eviction can require an exact pass. Report the cause once.
    if (row.retentionFallbacks)
      check('layout.breaks', 'retentionFallbacks', row.retentionFallbacks, 0);
    else {
      check('layout.breaks', 'front.pageReads', row.front.pageReads, 1, Infinity);
      check('layout.breaks', 'chain.pageReads', row.chain.pageReads, 2, Infinity);
      check('layout.breaks', 'repeat.pageReads', row.repeat.pageReads, 0);
      // A repeated page can hide behind a skipped one in the total.
      check('layout.breaks', 'maxReadsPerPage', row.maxReadsPerPage, 1, 2);
    }
    // Layout leaves the cold and edited roots indexed. Only restored inputs
    // currently rebuild indexes. The experiment retains both history entries.
    const history = step === 'undo' || step === 'redo';
    check('editor.toc', 'toc.plans', toc.plans, history && variant === 'spike' ? 0 : 1);
    check(
      'store.node',
      'toc.indexBuilds',
      toc.indexBuilds,
      history && variant === 'current' ? toc.removed : 0
    );
    check('store.node', 'toc.indexVisits', toc.indexVisits, 0, history ? Infinity : 0);
  }
  return [...warnings.values()];
}
