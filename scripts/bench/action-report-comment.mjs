// Compare like cases only. The caller's line number can move between revisions.
import { readFileSync } from 'node:fs';

function key(row) {
  return JSON.stringify([row.action, row.size, row.runs, row.phase, row.read, row.counter]);
}

const columns = [
  'action',
  'phase',
  'read',
  'counter',
  'owner',
  'peak',
  'limit',
  'size',
  'runs',
  'callers',
];

function exactKeys(value, names) {
  return (
    value !== null &&
    typeof value === 'object' &&
    !Array.isArray(value) &&
    Object.keys(value).length === names.length &&
    names.every((name) => Object.hasOwn(value, name))
  );
}

// The same boundary applies before local export and before a CI comparison.
// A regular expression alone coerces an array containing one path to a string.
export function validMeasurement(row) {
  return (
    exactKeys(row, columns) &&
    [row.action, row.phase, row.read, row.counter, row.owner].every(
      (value) =>
        typeof value === 'string' &&
        /^[a-zA-Z0-9 ._/#-]{1,120}$/.test(value) &&
        !/(?:^|\s)\/|(?:^|\/)\.{1,2}\//.test(value)
    ) &&
    [row.peak, row.limit, row.size, row.runs].every((n) => Number.isSafeInteger(n) && n >= 0) &&
    Array.isArray(row.callers) &&
    row.callers.length <= 4 &&
    row.callers.every(
      (site) =>
        typeof site === 'string' &&
        site.length <= 180 &&
        /^packages\/(core|pro|react|vue)\/src\/(?:[\w-][\w.-]*\/)*[\w-][\w.-]*\.tsx?:[1-9]\d*$/.test(
          site
        )
    )
  );
}

export function readWork(path) {
  return parseWork(readFileSync(path, 'utf8'));
}

export function parseWork(text) {
  const report = JSON.parse(text);
  if (
    !exactKeys(report, ['schema', 'runtime', 'fixture', 'rows']) ||
    report.schema !== 1 ||
    !Array.isArray(report.rows) ||
    !report.rows.length ||
    ![report.fixture, report.runtime].every(
      (value) => typeof value === 'string' && /^[\w.+-]{1,80}$/.test(value)
    )
  )
    throw new Error('Missing or invalid action work report');
  const seen = new Set();
  for (const row of report.rows) {
    if (!validMeasurement(row) || seen.has(key(row)))
      throw new Error('Invalid or duplicate action measurement');
    seen.add(key(row));
  }
  return report;
}

function comparable(head, base) {
  return (
    base &&
    head.schema === base.schema &&
    head.fixture === base.fixture &&
    head.runtime === base.runtime
  );
}

// Only the measurement identity is needed to reproduce a missing case.
function identify({ action, size, runs, phase, read, counter }) {
  return { action, size, runs, phase, read, counter };
}

export function compareMeasurements(head, base) {
  const previous = new Map(comparable(head, base) ? base.rows.map((row) => [key(row), row]) : []);
  const changes = [];
  const targets = [];
  const unavailable = [];
  for (const row of head.rows) {
    const id = key(row);
    const before = previous.get(id);
    if (!before) {
      unavailable.push(identify(row));
      continue;
    }
    previous.delete(id);
    // Raising a target must not hide a change in the measured work.
    if (before.limit !== row.limit)
      targets.push({ row, previousLimit: before.limit, previousPeak: before.peak });
    if (row.peak > row.limit && (before.peak <= before.limit || row.peak > before.peak))
      changes.push({ row, previous: before.peak });
  }
  return { changes, targets, unavailable, removed: [...previous.values()].map(identify) };
}

export function workChanges(head, base) {
  const { changes, unavailable } = compareMeasurements(head, base);
  return { changes, unavailable: unavailable.length };
}

export function renderWork(head, base) {
  if (!head) return [];
  const { changes, unavailable, removed: missing } = compareMeasurements(head, base);
  const lines = ['### Editor reads', ''];
  if (unavailable.length)
    lines.push(
      `Baseline unavailable for ${unavailable.length} of ${head.rows.length} measurements.`,
      ''
    );
  const removed = missing.length;
  if (removed) {
    lines.push(
      `${removed} baseline measurement${removed === 1 ? '' : 's'} missing from this run.`,
      ''
    );
    for (const row of missing.slice(0, 5))
      lines.push(
        `- **${row.action}** (${row.size} paragraphs, ${row.runs} run${row.runs === 1 ? '' : 's'} per plain paragraph, ${row.phase}) · \`${row.read}.${row.counter}\`.`
      );
    if (removed > 5) lines.push(`Check the baseline for ${removed - 5} more missing measurements.`);
    lines.push('');
  }
  if (!removed && changes.length === 0 && unavailable.length < head.rows.length)
    lines.push('No new or increased warnings in comparable cases.', '');
  for (const { row, previous } of changes.slice(0, 5)) {
    const runs = row.runs === 1 ? '1 run' : `${row.runs} runs`;
    const sites = row.callers.map((site) => `\`${site}\``).join(', ');
    const callers = sites
      ? `${row.callers.length === 1 ? 'Caller' : 'Callers'} ${sites}`
      : 'No caller recorded';
    lines.push(
      `- **${row.action}** (${row.size} paragraphs, ${runs} per plain paragraph, ${row.phase}) · \`${row.read}.${row.counter}\` peak ${previous} → ${row.peak}, target ${row.limit}. Owner \`${row.owner}\`. ${callers}.`
    );
  }
  if (changes.length > 5)
    lines.push(`See the benchmark artifact for ${changes.length - 5} more warnings.`);
  if (changes.length) lines.push('');
  if (changes.length || unavailable.length || removed)
    lines.push('Reproduce with `bun run bench:actions --work`.', '');
  return lines;
}
