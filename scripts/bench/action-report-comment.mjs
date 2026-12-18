// Compare like cases only. The caller's line number can move between revisions.
import { readFileSync } from 'node:fs';

function key(row) {
  return JSON.stringify([row.action, row.size, row.runs, row.phase, row.read, row.counter]);
}

export function readWork(path) {
  const report = JSON.parse(readFileSync(path, 'utf8'));
  if (
    report.schema !== 1 ||
    !Array.isArray(report.rows) ||
    !report.rows.length ||
    typeof report.fixture !== 'string' ||
    typeof report.runtime !== 'string'
  )
    throw new Error('Missing action work report');
  const seen = new Set();
  for (const row of report.rows) {
    if (
      seen.has(key(row)) ||
      ![row.action, row.phase, row.read, row.counter, row.owner].every(
        (value) => typeof value === 'string' && /^[a-zA-Z0-9 ._/#-]{1,120}$/.test(value)
      ) ||
      ![row.peak, row.limit, row.size, row.runs].every((n) => Number.isSafeInteger(n) && n >= 0) ||
      !Array.isArray(row.callers) ||
      row.callers.length > 4 ||
      !row.callers.every((site) =>
        /^packages\/(core|react|vue)\/src\/[\w./-]{1,140}\.tsx?:\d+$/.test(site)
      )
    )
      throw new Error('Invalid or duplicate action measurement');
    seen.add(key(row));
  }
  return report;
}

export function workChanges(head, base) {
  const comparable =
    base &&
    head.schema === base.schema &&
    head.fixture === base.fixture &&
    head.runtime === base.runtime;
  const previous = new Map(comparable ? base.rows.map((row) => [key(row), row]) : []);
  const changes = [];
  let unavailable = 0;
  for (const row of head.rows) {
    const before = previous.get(key(row));
    if (!before) {
      unavailable++;
      continue;
    }
    if (row.peak > row.limit && (before.peak <= before.limit || row.peak > before.peak))
      changes.push({ row, previous: before.peak });
  }
  return { changes, unavailable };
}

export function renderWork(head, base) {
  if (!head) return [];
  const { changes, unavailable } = workChanges(head, base);
  const lines = ['### Editor reads', ''];
  if (unavailable)
    lines.push(`Baseline unavailable for ${unavailable} of ${head.rows.length} measurements.`, '');
  if (changes.length === 0 && unavailable < head.rows.length)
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
  if (changes.length || unavailable)
    lines.push('Reproduce with `bun run bench:actions --work`.', '');
  return lines;
}
