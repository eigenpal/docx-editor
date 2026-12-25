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

// Why the workflow has no base report, and how to find the error. Use fixed text only:
// the base command runs code from another revision, so its output must not reach the comment.
const missingBase = {
  failed: {
    reason: (commit) => `the read check failed on ${commit}`,
    help: 'To reproduce this, run `bun run bench:actions --work` on the base commit. The same command can pass on the head. The **Measure editor reads** step log has the error.',
  },
  // The base command passed and checked its own report, so running it again shows no error.
  unreadable: {
    reason: (commit) => `the head cannot read the report from ${commit}`,
    help: 'The report format can differ between the commits. The **Render comment** step log has the error.',
  },
  'no-tool': { reason: (commit) => `${commit} has no editor read report` },
  'no-commit': { reason: () => 'the base commit is not available' },
};

function explainMissing(head, base, { missing, commit }) {
  if (comparable(head, base)) return { reason: 'not in the base report' };
  if (base) return { reason: 'the reports use different fixtures or runtime versions' };
  if (missing === undefined) return { reason: 'no base report was supplied' };
  const { reason, help } = missingBase[missing];
  return { reason: reason(commit ? `base commit \`${commit}\`` : 'the base commit'), help };
}

function describe(row) {
  return `- **${row.action}** (${row.size} paragraphs, ${row.runs} run${row.runs === 1 ? '' : 's'} per plain paragraph, ${row.phase}) · \`${row.read}.${row.counter}\`.`;
}

function comparison(row, previousPeak, previousLimit = row.limit) {
  const runs = row.runs === 1 ? '1 run' : `${row.runs} runs`;
  const sites = row.callers.map((site) => `\`${site}\``).join(', ');
  const callers = sites
    ? `${row.callers.length === 1 ? 'Caller' : 'Callers'} ${sites}`
    : 'No caller recorded';
  const target = previousLimit === row.limit ? row.limit : `${previousLimit} → ${row.limit}`;
  return `- **${row.action}** (${row.size} paragraphs, ${runs} per plain paragraph, ${row.phase}) · \`${row.read}.${row.counter}\` peak ${previousPeak} → ${row.peak}, target ${target}. Owner \`${row.owner}\`. ${callers}.`;
}

export function renderWork(head, base, source = {}) {
  if (source.missing !== undefined && !Object.hasOwn(missingBase, source.missing))
    throw new Error('Unknown reason for a missing action baseline');
  if (source.commit !== undefined && !/^[0-9a-f]{40}$/.test(source.commit))
    throw new Error('The base commit must be a full commit ID');
  if (!head) return [];
  const { changes, targets, unavailable, removed: missing } = compareMeasurements(head, base);
  const oldLimits = new Map(targets.map(({ row, previousLimit }) => [row, previousLimit]));
  const warned = new Set(changes.map(({ row }) => row));
  // A raised target can hide more work. List increased peaks first, so that the cap keeps them.
  const grew = ({ row, previousPeak }) => Number(row.peak > previousPeak);
  const moved = targets
    .filter(({ row }) => !warned.has(row))
    .sort((left, right) => grew(right) - grew(left));
  const matched = comparable(head, base);
  const lines = ['### Editor reads', ''];
  if (unavailable.length) {
    const { reason, help } = explainMissing(head, base, source);
    lines.push(
      `Baseline unavailable for ${unavailable.length} of ${head.rows.length} measurements: ${reason}.`,
      ''
    );
    if (help) lines.push(help, '');
    if (matched) {
      lines.push(...unavailable.slice(0, 5).map(describe));
      if (unavailable.length > 5)
        lines.push(`Check the benchmark artifact for ${unavailable.length - 5} more.`);
      lines.push('');
    } else {
      const above = head.rows.filter((row) => row.peak > row.limit).length;
      if (above)
        lines.push(
          `Head measurements above target: ${above}. Without a baseline, this does not show a change.`,
          ''
        );
    }
  }
  const removed = missing.length;
  if (removed) {
    lines.push(
      `${removed} baseline measurement${removed === 1 ? '' : 's'} missing from this run.`,
      ''
    );
    lines.push(...missing.slice(0, 5).map(describe));
    if (removed > 5) lines.push(`Check the baseline for ${removed - 5} more missing measurements.`);
    lines.push('');
  }
  if (!removed && !changes.length && !moved.length && unavailable.length < head.rows.length)
    lines.push('No new or increased warnings in comparable cases.', '');
  for (const { row, previous } of changes.slice(0, 5))
    lines.push(comparison(row, previous, oldLimits.get(row)));
  const moreWarnings = changes.length - 5;
  const hiddenTargets = changes.slice(5).filter(({ row }) => oldLimits.has(row)).length;
  if (hiddenTargets)
    lines.push(
      `See the benchmark artifact for ${moreWarnings} more warning${moreWarnings === 1 ? '' : 's'}, including ${hiddenTargets} with a changed target.`
    );
  else if (moreWarnings > 0)
    lines.push(`See the benchmark artifact for ${moreWarnings} more warnings.`);
  if (changes.length) lines.push('');
  if (moved.length) {
    lines.push(
      `${moved.length} target${moved.length === 1 ? '' : 's'} changed without a new or increased warning.`,
      ''
    );
    for (const { row, previousLimit, previousPeak } of moved.slice(0, 5))
      lines.push(comparison(row, previousPeak, previousLimit));
    const more = moved.length - 5;
    const higher = moved.slice(5).filter(grew).length;
    if (more > 0)
      lines.push(
        `See the benchmark artifact for ${more} more target change${more === 1 ? '' : 's'}${higher ? `, including ${higher} with a higher peak` : ''}.`
      );
    lines.push('');
  }
  if (matched && (changes.length || moved.length || unavailable.length || removed))
    lines.push('Reproduce with `bun run bench:actions --work`.', '');
  return lines;
}
