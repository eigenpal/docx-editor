// Render the edit-bench and browser typing-latency JSON reports (plus optional
// baselines) as the markdown body of the sticky PR comment posted by
// .github/workflows/bench.yml.
//
// Each side may supply SEVERAL runs (the workflow interleaves head/base/base/head
// to cancel machine drift); runs aggregate to mean medians, and a delta smaller
// than the observed same-side spread renders neutral — the comment measures its
// own noise instead of coloring it.
//
// Wall-clock numbers come from a shared CI runner, so the comment is advisory:
// it flags regressions but never fails the job on a head-vs-base delta. The
// deterministic gates live elsewhere: edit-bench-gates.test.ts pins the engine
// work counters, and the browser spec's own structural gates fail its head runs.
//
// Usage: bun scripts/bench/edit-bench-comment.mjs --head head-1.json [--head head-2.json]
//          [--base base-1.json ...] [--head-ux browser-1.json ...] [--base-ux ...]
//          [--head-work work.json] [--base-work base-work.json] [--base-commit <full ID>]
//          [--missing-base-work failed|no-tool|no-commit] --out comment.md

import { readWork, renderWork } from './action-report-comment.mjs';
import { readFileSync, writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

export const COMMENT_MARKER = '<!-- edit-bench-report -->';

const REGRESSION_WARN_PCT = 20;

// Within this band a delta is runner noise, not a signal — shown neutral. The
// observed same-side spread widens this floor per scenario.
const NOISE_BAND_PCT = 5;

// GitHub caps issue comment bodies at 65536 characters; leave room for the
// wrapper text around the round tables.
const MAX_COMMENT_CHARS = 60_000;

// Each table and counter list also has its own limit, so one oversized report
// cannot push the other sections out of the comment.
const MAX_SECTION_CHARS = 5_000;

/**
 * What each benchmark records. `variable` counters depend on scheduling, so two
 * correct runs can disagree. `unmeasured` scenarios time one whole action: their
 * counters and other stages are placeholders. `frameStages` are the engine durations whose
 * meaning depends on when a report read them: see `config.engineTimings`. `layout` is not one
 * of them, because the background pages alone do not change it.
 */
const ENGINE = {
  label: 'Engine work counters',
  title: 'Engine',
  stages: ['transaction', 'layout', 'total'],
  variable: new Set(),
  unmeasured: new Set(),
  frameStages: [],
};
const BROWSER = {
  label: 'Browser work counters',
  title: 'Browser',
  stages: ['inputTask', 'frame', 'layout', 'paint', 'selection', 'eventDelay', 'eventDuration'],
  variable: new Set(['staleDiscards', 'cancelledRuns']),
  unmeasured: new Set(['huge-open-to-ready']),
  frameStages: ['paint', 'selection'],
};

function parseArgs(argv) {
  const head = [];
  const base = [];
  const headUx = [];
  const baseUx = [];
  let out, headWork, baseWork, missingBaseWork, baseCommit;
  for (let index = 0; index < argv.length; index += 1) {
    const value = argv[index];
    if (value === '--head') head.push(argv[++index]);
    else if (value === '--base') base.push(argv[++index]);
    else if (value === '--head-ux') headUx.push(argv[++index]);
    else if (value === '--base-ux') baseUx.push(argv[++index]);
    else if (value === '--head-work') headWork = argv[++index];
    else if (value === '--base-work') baseWork = argv[++index];
    else if (value === '--missing-base-work') missingBaseWork = argv[++index] ?? '';
    else if (value === '--base-commit') baseCommit = argv[++index] ?? '';
    else if (value === '--out') out = argv[++index];
    else throw new Error(`unknown argument: ${value}`);
  }
  if (head.length === 0) throw new Error('--head <report.json> is required');
  if (!out) throw new Error('--out <comment.md> is required');
  return { head, base, headUx, baseUx, headWork, baseWork, missingBaseWork, baseCommit, out };
}

// Rounds are matched by scenario name, so a repeated name would hide a scenario.
function uniqueNames(scenarios) {
  return new Set(scenarios.map((scenario) => scenario?.name)).size === scenarios.length;
}

function readReport(path) {
  const report = JSON.parse(readFileSync(path, 'utf8'));
  const shapeOk =
    report.schema === 1 &&
    typeof report.fixtureSha256 === 'string' &&
    Array.isArray(report.scenarios) &&
    uniqueNames(report.scenarios) &&
    report.scenarios.every((scenario) => Number.isFinite(scenario?.total?.medianMs));
  if (!shapeOk)
    throw new Error(`${path}: not an edit-bench schema-1 report with unique scenario names`);
  return report;
}

/**
 * A browser (UX) report from e2e/edit-browser.bench.spec.ts: per-scenario `inputTask`
 * is the keystroke-handler latency and `frame` the time until the frame presents —
 * the numbers a typing user actually feels.
 */
function readUxReport(path) {
  const report = JSON.parse(readFileSync(path, 'utf8'));
  const shapeOk =
    report.schema === 1 &&
    typeof report.fixtureSha256 === 'string' &&
    Array.isArray(report.scenarios) &&
    uniqueNames(report.scenarios) &&
    report.scenarios.every((scenario) => Number.isFinite(scenario?.inputTask?.medianMs));
  if (!shapeOk)
    throw new Error(`${path}: not a browser-bench schema-1 report with unique scenario names`);
  return report;
}

const mean = (values) => values.reduce((sum, value) => sum + value, 0) / values.length;

function aggregateSummary(summaries) {
  const finite = (key) => summaries.map((summary) => summary?.[key]).filter(Number.isFinite);
  const medians = finite('medianMs');
  if (medians.length === 0) return summaries[0];
  return {
    medianMs: mean(medians),
    p95Ms: finite('p95Ms').length > 0 ? mean(finite('p95Ms')) : undefined,
    minMs: finite('minMs').length > 0 ? Math.min(...finite('minMs')) : undefined,
    maxMs: finite('maxMs').length > 0 ? Math.max(...finite('maxMs')) : undefined,
  };
}

const SUMMARY_KEYS = ['transaction', 'layout', 'total', 'inputTask', 'frame', 'paint', 'selection'];

/**
 * Fold same-side runs into one report-shaped aggregate: mean medians/p95 per
 * scenario, plus a per-scenario spread (max−min of the primary-metric medians as
 * a percent of their mean) so the tables can refuse to color deltas inside it.
 * Runs whose fixture hash differs from the first run's are dropped loudly. A
 * scenario that only a later run recorded is kept.
 */
export function aggregateReports(reports, primaryOf) {
  const [first, ...rest] = reports;
  const matching = [
    first,
    ...rest.filter((report) => {
      if (report.fixtureSha256 === first.fixtureSha256) return true;
      console.error('dropping run with mismatched fixture hash from aggregation');
      return false;
    }),
  ];
  const spreadPct = new Map();
  const byName = new Map();
  for (const scenario of matching.flatMap((report) => report.scenarios)) {
    if (!byName.has(scenario.name)) byName.set(scenario.name, scenario);
  }
  const scenarios = [...byName.values()].map((scenario) => {
    const runs = matching
      .map((report) => report.scenarios.find((candidate) => candidate.name === scenario.name))
      .filter(Boolean);
    const primaries = runs.map((run) => primaryOf(run).medianMs).filter(Number.isFinite);
    if (primaries.length > 1) {
      const primaryMean = mean(primaries);
      // All-zero medians mean zero observed variation: record no spread rather
      // than 0/0 = NaN, which would neutralize every delta for the scenario.
      if (primaryMean > 0) {
        spreadPct.set(
          scenario.name,
          ((Math.max(...primaries) - Math.min(...primaries)) / primaryMean) * 100
        );
      }
    }
    const aggregated = { ...scenario };
    for (const key of SUMMARY_KEYS) {
      if (scenario[key]) aggregated[key] = aggregateSummary(runs.map((run) => run[key]));
    }
    return aggregated;
  });
  return {
    ...first,
    scenarios,
    spreadPct,
    runCount: matching.length,
    otherFixtureRounds: reports.length - matching.length,
    raw: matching,
  };
}

function formatMs(value) {
  return typeof value === 'number' && Number.isFinite(value) ? `${value.toFixed(2)} ms` : 'n/a';
}

function formatDelta(baseMs, headMs, spreadFloorPct = 0) {
  if (!Number.isFinite(baseMs) || !Number.isFinite(headMs)) return 'n/a';
  if (baseMs === 0) return headMs === 0 ? '⚪ ±0%' : 'n/a';
  const pct = Number((((headMs - baseMs) / baseMs) * 100).toFixed(1));
  const text = `${pct >= 0 ? '+' : ''}${pct.toFixed(1)}%`;
  const floor = Math.max(NOISE_BAND_PCT, spreadFloorPct);
  if (pct > floor && pct > REGRESSION_WARN_PCT) return `🔴 ${text} ⚠️`;
  if (pct > floor) return `🔴 ${text}`;
  if (pct < -floor) return `🟢 ${text}`;
  return `⚪ ${text}`;
}

function spreadFloor(headReport, baseReport, name) {
  return Math.max(headReport.spreadPct?.get(name) ?? 0, baseReport?.spreadPct?.get(name) ?? 0);
}

const roundsOf = (report) => report?.raw ?? (report ? [report] : []);

const count = (total, noun) => `${total} ${noun}${total === 1 ? '' : 's'}`;

const unreadText = (report, side) =>
  `${count(report.unreadRounds, `${side} round`)} excluded: unreadable report`;

/** Why a side has no round to use. A side nobody supplied is not a side that was lost. */
function missingSide(report, side) {
  if (!report) return `No ${side} report was supplied.`;
  return roundsOf(report).length === 0 ? `${unreadText(report, side)}.` : '';
}

/** Why the two sides cannot be compared, or an empty string when they can. */
function comparisonProblem(head, base) {
  const missing = [missingSide(head, 'head'), missingSide(base, 'base')].filter(Boolean);
  if (missing.length > 0) return missing.join(' ');
  return head.fixtureSha256 === base.fixtureSha256 ? '' : 'The base and head fixtures differ.';
}

/** Report strings reach a public comment: print only plain names, never markup or paths. */
function scenarioLabel(name) {
  return typeof name === 'string' && /^\w[\w -]{0,79}$/.test(name)
    ? name
    : '(unsupported scenario name)';
}

function counterLabel(path) {
  return /^[A-Za-z]\w{0,39}(?:\.\w{1,40}){0,3}$/.test(path)
    ? `\`${path}\``
    : '(unsupported counter name)';
}

/** Add whole lines up to a limit, and say how many did not fit. */
function pushBounded(lines, rows, limit = MAX_SECTION_CHARS) {
  let used = 0;
  let kept = 0;
  while (kept < rows.length && used + rows[kept].length + 1 <= limit) {
    used += rows[kept].length + 1;
    kept += 1;
  }
  lines.push(...rows.slice(0, kept), '');
  if (kept < rows.length)
    lines.push(`The workflow artifact has ${count(rows.length - kept, 'more row')}.`, '');
}

/** One collapsed glossary for both tables, so the headers stay compact. */
function legendBlock() {
  return [
    '<details>',
    '<summary>How to read these tables</summary>',
    '',
    '- **Base**: the `main` commit this PR builds on. **Head**: this PR.',
    '- **Median** and **p95**: calculated for each round, then averaged over the rounds.',
    '  With fewer than 20 samples in a round, its p95 is the slowest sample.',
    '- Timings come from a shared runner. They are advisory: a Δ never fails the check.',
    '- Browser table: **frame** is the time from the input event until two animation',
    '  frames later — the closest number to what a typing user feels. A large edit can',
    '  finish its later pages after that. **Input p95** is how long the input handler',
    '  blocked the page (typing buffers its work off the input task, so this stays near',
    '  zero by design). `huge-open-to-ready` is the time to open a document, not a',
    '  keystroke. `huge-paste-50k` inserts 50,000 characters as one text input. It does',
    '  not use the clipboard.',
    '- `521pp-*` rows run the pinned 521-page reproduction; the other rows run the',
    '  synthetic fixtures. The browser fixture hash covers only the default document,',
    '  not the `521pp-*`, `tracked-*`, and `huge-*` documents.',
    '- **Δ**: 🟢 faster, 🔴 slower, ⚪ inside the noise. Each side runs interleaved',
    '  rounds; a delta smaller than the run-to-run spread renders neutral.',
    '- **Work counters**: exact counts of layout work (paragraphs placed, pages',
    '  reused, full passes). They are deterministic: a change means different',
    '  behavior, not just different speed. Browser counts of discarded and cancelled',
    '  layouts depend on scheduling. They are listed only when no base value overlaps',
    '  the head values, and "unchanged" never covers them.',
    '',
    '</details>',
    '',
  ];
}

/** Flatten `work` into dotted leaves. A leaf that is not an exact count maps to null. */
function counterLeaves(value, prefix = '') {
  const leaves = new Map();
  if (value === null || typeof value !== 'object') return leaves;
  for (const [key, child] of Object.entries(value)) {
    const path = prefix ? `${prefix}.${key}` : key;
    if (child !== null && typeof child === 'object') {
      for (const [leafPath, leaf] of counterLeaves(child, path)) leaves.set(leafPath, leaf);
    } else leaves.set(path, Number.isSafeInteger(child) && child >= 0 ? child : null);
  }
  return leaves;
}

/** Every value in round order, with repeats folded: `13 ×3, 14, missing`. */
function roundValues(values) {
  const runs = [];
  for (const value of values) {
    const text = value === undefined ? 'missing' : value === null ? 'invalid' : String(value);
    if (runs.at(-1)?.text === text) runs.at(-1).length += 1;
    else runs.push({ text, length: 1 });
  }
  return runs.map(({ text, length }) => (length > 1 ? `${text} ×${length}` : text)).join(', ');
}

function scenarioNames(...reports) {
  const rounds = reports.flatMap(roundsOf);
  return new Set(rounds.flatMap(({ scenarios }) => scenarios.map(({ name }) => name)));
}

const scenarioRounds = (report, name) =>
  roundsOf(report).map((round) => round.scenarios.find((scenario) => scenario.name === name));

const EDIT_FIELDS = {
  'target.paragraphIndex': (scenario) => scenario.target?.paragraphIndex,
  mode: (scenario) => scenario.mode,
  textLength: (scenario) => scenario.textLength,
};

/** The recorded edit fields that differ. A round without a field does not count as different. */
function editDifferences(scenarios) {
  return Object.keys(EDIT_FIELDS).filter((field) => {
    const values = scenarios.map(EDIT_FIELDS[field]).filter((value) => value !== undefined);
    return new Set(values).size > 1;
  });
}

/**
 * Compare the counters of every round, not only the first. A counter matches only
 * when every round on both sides recorded the same count. Everything else is
 * either a change, a gap to explain, or a measurement without a baseline yet.
 */
function compareWork(head, base, producer) {
  const result = {
    reason: comparisonProblem(head, base),
    changed: [],
    incomplete: [],
    moved: [],
    fresh: [],
    variable: new Set(),
    matched: 0,
    scenarios: 0,
  };
  const readable = [
    { side: 'base', report: base },
    { side: 'head', report: head },
  ].filter(({ report }) => roundsOf(report).length > 0);
  for (const { side, report } of readable) {
    if (report.otherFixtureRounds)
      result.incomplete.push(
        `- ${count(report.otherFixtureRounds, `${side} round`)} excluded: different fixture`
      );
    if (report.unreadRounds) result.incomplete.push(`- ${unreadText(report, side)}`);
  }
  // Without a pair, one side must still agree with itself. Prefer the head.
  const candidates = result.reason ? readable.slice(-1) : readable;
  const hasCounters = ({ report }) =>
    roundsOf(report).some((round) =>
      round.scenarios.some(
        (scenario) => !producer.unmeasured.has(scenario.name) && counterLeaves(scenario.work).size
      )
    );
  const sides = candidates.filter(hasCounters);
  if (!result.reason && sides.length === 0) result.reason = 'No round has work counters.';
  else if (!result.reason && sides.length === 1)
    result.reason = `No ${sides[0].side === 'head' ? 'base' : 'head'} round has work counters.`;

  for (const name of scenarioNames(...candidates.map(({ report }) => report))) {
    if (producer.unmeasured.has(name)) continue;
    const title = `**${scenarioLabel(name)}**`;
    const seen = sides.map(({ side, report }) => {
      const found = scenarioRounds(report, name).filter(Boolean);
      const recorded = found.map(({ work }) => counterLeaves(work)).filter((leaf) => leaf.size);
      return { side, total: roundsOf(report).length, found, recorded };
    });
    const paired = seen.length === 2 && seen.every(({ recorded }) => recorded.length > 0);
    const isNew = seen.length === 2 && seen[0].found.length === 0;
    if (isNew) result.fresh.push(`${title} (new scenario)`);

    const deltas = [];
    const gaps = [];
    for (const { side, total, found, recorded } of seen) {
      if (found.length < total && !(isNew && side === 'base'))
        gaps.push(`  - present in ${found.length} of ${count(total, `${side} round`)}`);
      if (recorded.length < found.length)
        gaps.push(
          `  - work counters in ${recorded.length} of ${count(found.length, `${side} round`)}`
        );
    }
    const whole = gaps.length === 0;
    const edits = editDifferences(seen.flatMap(({ found }) => found));
    if (edits.length > 0) {
      // Counts from two different edits say nothing about each other, equal or not.
      const fields = edits.map((field) => `\`${field}\``).join(', ');
      result.incomplete.push(
        `- ${title}`,
        ...gaps,
        `  - counters not compared: the rounds measure different edits (${fields})`
      );
      continue;
    }

    let matched = 0;
    const paths = new Set(
      seen.flatMap(({ recorded }) => recorded.flatMap((leaves) => [...leaves.keys()]))
    );
    for (const path of paths) {
      const variable = producer.variable.has(path);
      if (variable) result.variable.add(path);
      const values = seen.map(({ recorded }) => recorded.map((leaves) => leaves.get(path)));
      const counts = values.map((side) => new Set(side.filter(Number.isSafeInteger)));
      const complete = values.every((side) => side.every(Number.isSafeInteger));
      const steady = complete && (variable || counts.every(({ size }) => size < 2));
      const label = counterLabel(path);
      const text = `${label}: ${seen
        .map(({ side }, index) => ({ side, list: roundValues(values[index]) }))
        .flatMap(({ side, list }) => (list ? [`${side} ${list}`] : []))
        .join('; ')}`;
      // One round shows no spread, so only repeated rounds can stop overlapping.
      if (paired && variable && complete && values.every((side) => side.length > 1)) {
        const [before, after] = counts.map((side) => [...side]);
        if (Math.max(...before) < Math.min(...after) || Math.max(...after) < Math.min(...before))
          result.moved.push(`- ${title} ${text}`);
      }
      const [before, after] = counts.map(([only]) => only);
      const differs =
        paired && !variable && counts.every(({ size }) => size === 1) && before !== after;
      if (differs) deltas.push(`  - ${label}: ${before} → ${after}`);
      if (
        paired &&
        values[0].every((value) => value === undefined) &&
        values[1].every(Number.isSafeInteger) &&
        (variable || counts[1].size === 1)
      )
        result.fresh.push(`${title} ${label}`);
      else if (!steady) gaps.push(`  - ${text}`);
      else if (paired && whole && !variable && !differs) matched += 1;
    }
    if (deltas.length) result.changed.push(`- ${title}`, ...deltas);
    if (gaps.length) result.incomplete.push(`- ${title}`, ...gaps);
    if (matched) result.scenarios += 1;
    result.matched += matched;
  }
  return result;
}

const suppliedRounds = (report) =>
  roundsOf(report).length + (report.otherFixtureRounds ?? 0) + (report.unreadRounds ?? 0);

/** Say "unchanged" only for counters that every round on both sides supports. */
function renderCounters(head, base, producer) {
  const { label } = producer;
  const result = compareWork(head, base, producer);
  const { changed, incomplete, moved, fresh, matched } = result;
  const lines = [];
  if (changed.length) {
    lines.push(`**${label} changed** (deterministic — investigate before merging):`, '');
    pushBounded(lines, changed);
  }
  if (incomplete.length) {
    lines.push(`**${label} incomplete** (no conclusion for these entries):`, '');
    pushBounded(lines, incomplete);
  }
  if (moved.length) {
    lines.push(
      `**${producer.title} scheduling counters differ** (advisory — base and head values do not overlap):`,
      ''
    );
    pushBounded(lines, moved);
  }
  if (matched) {
    const clean = !changed.length && !incomplete.length && !moved.length;
    const evidence = `${count(matched, 'comparable counter')} in ${count(result.scenarios, 'scenario')} equal across ${count(roundsOf(base).length, 'base round')} and ${count(roundsOf(head).length, 'head round')}.`;
    const excluded = [...result.variable].map((path) => counterLabel(path)).join(', ');
    lines.push(
      `${label}: ${clean ? 'unchanged. ' : ''}${evidence}${excluded ? ` Not covered, because they depend on scheduling: ${excluded}.` : ''}`,
      ''
    );
  } else if (result.reason) lines.push(`${label}: not compared. ${result.reason}`, '');
  else if (!changed.length)
    lines.push(`${label}: not compared. No counter has a complete pair.`, '');
  // The workflow removes the report of a failed baseline round, so only the count shows it.
  if (!comparisonProblem(head, base) && suppliedRounds(head) !== suppliedRounds(base))
    lines.push(
      `${producer.title} round counts differ: ${suppliedRounds(base)} base, ${suppliedRounds(head)} head. Check the workflow log for a failed round.`,
      ''
    );
  if (fresh.length) {
    lines.push('No baseline yet:', '');
    pushBounded(
      lines,
      fresh.map((entry) => `- ${entry}`)
    );
  }
  return lines;
}

/** Why the tables show the head only, or null when the baseline is comparable. */
function comparisonNote(head, base, title = 'Baseline') {
  if (!base) return `${title} unavailable (no comparable merge-base run) — head-only numbers.`;
  if (missingSide(base, 'base'))
    return `${title} unusable (${unreadText(base, 'base')}) — head-only numbers.`;
  if (base.fixtureSha256 !== head.fixtureSha256)
    return `${title} not comparable: the benchmark fixture differs from the merge-base — head-only numbers.`;
  return null;
}

const timingText = (summary) =>
  Number.isFinite(summary?.medianMs)
    ? `${summary.medianMs.toFixed(2)}/${Number.isFinite(summary.p95Ms) ? summary.p95Ms.toFixed(2) : 'n/a'}`
    : undefined;

/**
 * Whether some rounds state that they read the engine durations at the frame, and others do
 * not. A report without `config.engineTimings` does not say when it read them.
 */
function mixedTimingReads(head, base) {
  const atFrame = [...roundsOf(head), ...roundsOf(base)].map(
    ({ config }) => config?.engineTimings === 'frame'
  );
  return new Set(atFrame).size > 1;
}

/**
 * Every round of both sides as numbers. The complete reports stay in the workflow
 * artifact: they carry file paths and environment details that a comment must not.
 */
function roundsBlock(head, base, producer, budget) {
  const sides = [
    ['Base', base],
    ['Head', head],
  ].filter(([, report]) => roundsOf(report).length > 0);
  if (sides.length === 0) return [];
  const rows = [];
  for (const name of scenarioNames(head, base)) {
    const seen = sides.map(([, report]) => scenarioRounds(report, name));
    const addRow = (label, read) => {
      const values = seen.map((rounds) => rounds.map(read));
      if (values.flat().every((value) => value === undefined)) return;
      rows.push(`| ${scenarioLabel(name)} | ${label} | ${values.map(roundValues).join(' | ')} |`);
    };
    const stages = producer.unmeasured.has(name) ? ['frame'] : producer.stages;
    for (const stage of stages) addRow(stage, (scenario) => timingText(scenario?.[stage]));
    if (producer.unmeasured.has(name)) continue;
    const leaves = seen.map((rounds) => rounds.map((scenario) => counterLeaves(scenario?.work)));
    for (const path of new Set(leaves.flat().flatMap((leaf) => [...leaf.keys()]))) {
      const values = leaves.map((rounds) => roundValues(rounds.map((leaf) => leaf.get(path))));
      rows.push(`| ${scenarioLabel(name)} | ${counterLabel(path)} | ${values.join(' | ')} |`);
    }
  }
  const samples = sides.map(([side, report]) => {
    const runs = roundsOf(report).map(({ config }) => config?.runs);
    return `${side.toLowerCase()} ${roundValues(runs.map((run) => (Number.isSafeInteger(run) ? run : undefined)))}`;
  });
  const lines = [
    '<details>',
    `<summary>${producer.title} rounds</summary>`,
    '',
    'Timings are median/p95 in milliseconds for each round, in the order read. `×2` marks',
    'two equal rounds in a row, and names in `code` are work counters. Full reports are in',
    'the `edit-bench-report` workflow artifact.',
    '',
    ...(sides.length === 2 && base.fixtureSha256 !== head.fixtureSha256
      ? ['The base rounds used a different fixture. Do not compare the two columns.', '']
      : []),
    ...(producer.frameStages.length > 0 && mixedTimingReads(head, base)
      ? [
          `Some rounds read ${producer.frameStages.join(' and ')} at the measured frame. The other rounds do not`,
          'say when they read them, and can include the paint after the background pages. Do not',
          'compare those rows.',
          '',
        ]
      : []),
    `Configured samples per round: ${samples.join('; ')}.`,
    '',
    `| Scenario | Measurement | ${sides.map(([side]) => `${side} rounds`).join(' | ')} |`,
    `| --- | --- | ${sides.map(() => '---').join(' | ')} |`,
  ];
  pushBounded(lines, rows, budget - lines.join('\n').length - 200);
  lines.push('</details>', '');
  return lines;
}

/**
 * The typing-feel section: keystroke latency measured in a real Chromium through the
 * full adapter/DOM path. Rendered FIRST — it is the user-facing number; the engine
 * table below it is the algorithmic detail.
 */
function renderUxSection(headUx, baseUx) {
  // Without this line, a comment that lost its browser half reads as a clean result.
  if (!headUx && !baseUx)
    return [`${BROWSER.label}: not compared. No browser report was supplied.`, ''];
  const lines = ['### Typing latency (browser)', ''];
  if (missingSide(headUx, 'head')) {
    lines.push('> No head measurements to show.', '');
    lines.push(...renderCounters(headUx, baseUx, BROWSER));
    return lines;
  }
  const note = comparisonNote(headUx, baseUx, 'Browser baseline');
  // FRAME latency leads every row: the time from the input event until two animation
  // frames later. The input-task median used to lead, and the type buffer moved typing's
  // work off the input task, so it pinned at the clock floor (0.00–0.05 ms) and colored
  // nothing — a table of noise.
  const frameOf = (scenario) => scenario.frame ?? scenario.inputTask;
  if (note === null) {
    lines.push(
      '| Scenario | Base frame | Head frame | Δ | Frame p95 | Input p95 |',
      '| --- | --- | --- | --- | --- | --- |'
    );
    const rows = [];
    const baseByName = new Map(baseUx.scenarios.map((scenario) => [scenario.name, scenario]));
    for (const scenario of headUx.scenarios) {
      const baseScenario = baseByName.get(scenario.name);
      rows.push(
        `| ${scenarioLabel(scenario.name)} | ${formatMs(baseScenario ? frameOf(baseScenario).medianMs : undefined)} | ${formatMs(frameOf(scenario).medianMs)} | ${baseScenario ? formatDelta(frameOf(baseScenario).medianMs, frameOf(scenario).medianMs, spreadFloor(headUx, baseUx, scenario.name)) : 'n/a'} | ${formatMs(frameOf(scenario).p95Ms)} | ${formatMs(scenario.inputTask.p95Ms)} |`
      );
    }
    const headNames = new Set(headUx.scenarios.map((scenario) => scenario.name));
    for (const scenario of baseUx.scenarios) {
      if (headNames.has(scenario.name)) continue;
      rows.push(
        `| ${scenarioLabel(scenario.name)} | ${formatMs(frameOf(scenario).medianMs)} | — | n/a | — | — |`
      );
    }
    pushBounded(lines, rows);
  } else {
    lines.push(`> ${note}`, '');
    lines.push('| Scenario | Frame median | Frame p95 | Input p95 |', '| --- | --- | --- | --- |');
    pushBounded(
      lines,
      headUx.scenarios.map(
        (scenario) =>
          `| ${scenarioLabel(scenario.name)} | ${formatMs(frameOf(scenario).medianMs)} | ${formatMs(frameOf(scenario).p95Ms)} | ${formatMs(scenario.inputTask.p95Ms)} |`
      )
    );
  }
  lines.push(...renderCounters(headUx, baseUx, BROWSER));
  return lines;
}

export function renderComment(head, base, ux = {}) {
  const lines = [COMMENT_MARKER, '## Performance benchmark', ''];
  const note = comparisonNote(head, base);
  const comparable = note === null;
  lines.push(...renderWork(ux.headWork, ux.baseWork, ux.baseSource));
  lines.push(...renderUxSection(ux.headUx, ux.baseUx));
  const hasBrowser = Boolean(ux.headUx || ux.baseUx);
  if (hasBrowser) lines.push('### Engine layout (headless)', '');

  if (comparable) {
    lines.push(
      '| Scenario | Base median | Head median | Δ | Head p95 |',
      '| --- | --- | --- | --- | --- |'
    );
    const baseByName = new Map(base.scenarios.map((scenario) => [scenario.name, scenario]));
    const rows = [];
    for (const scenario of head.scenarios) {
      const baseScenario = baseByName.get(scenario.name);
      if (!baseScenario) {
        rows.push(
          `| ${scenarioLabel(scenario.name)} | — | ${formatMs(scenario.total.medianMs)} | n/a | ${formatMs(scenario.total.p95Ms)} |`
        );
        continue;
      }
      rows.push(
        `| ${scenarioLabel(scenario.name)} | ${formatMs(baseScenario.total.medianMs)} | ${formatMs(scenario.total.medianMs)} | ${formatDelta(baseScenario.total.medianMs, scenario.total.medianMs, spreadFloor(head, base, scenario.name))} | ${formatMs(scenario.total.p95Ms)} |`
      );
    }
    const headNames = new Set(head.scenarios.map((scenario) => scenario.name));
    for (const scenario of base.scenarios) {
      if (headNames.has(scenario.name)) continue;
      rows.push(
        `| ${scenarioLabel(scenario.name)} | ${formatMs(scenario.total.medianMs)} | — | n/a | — |`
      );
    }
    pushBounded(lines, rows);
    lines.push(...legendBlock());
  } else {
    lines.push(`> ${note}`, '');
    lines.push('| Scenario | Median | p95 | Min | Max |', '| --- | --- | --- | --- | --- |');
    pushBounded(
      lines,
      head.scenarios.map(
        ({ name, total }) =>
          `| ${scenarioLabel(name)} | ${formatMs(total.medianMs)} | ${formatMs(total.p95Ms)} | ${formatMs(total.minMs)} | ${formatMs(total.maxMs)} |`
      )
    );
  }
  lines.push(...renderCounters(head, base, ENGINE));

  // The round tables share whatever the sections above leave, and drop whole rows
  // rather than cut one, so the body stays under the cap whatever the reports grow to.
  const room = () => MAX_COMMENT_CHARS - lines.join('\n').length;
  lines.push(...roundsBlock(head, base, ENGINE, hasBrowser ? room() / 2 : room()));
  if (hasBrowser) lines.push(...roundsBlock(ux.headUx, ux.baseUx, BROWSER, room()));
  return `${lines.join('\n')}\n`;
}

/** Optional inputs degrade to absence, loudly: a truncated or shape-drifted run
 * must be distinguishable in CI logs from a side without the bench. */
function readAll(paths, reader, label) {
  const reports = [];
  for (const path of paths) {
    try {
      reports.push(reader(path));
    } catch (error) {
      console.error(`ignoring ${label}: ${error instanceof Error ? error.message : error}`);
    }
  }
  return reports;
}

/**
 * Undefined when nobody supplied the side. A side whose every run was unreadable
 * keeps its count and has no rounds, so the comment can say that it was lost.
 */
function aggregateSide(paths, reader, label, primaryOf) {
  if (paths.length === 0) return undefined;
  const reports = readAll(paths, reader, label);
  const unreadRounds = paths.length - reports.length;
  if (reports.length === 0) return { raw: [], unreadRounds };
  return { ...aggregateReports(reports, primaryOf), unreadRounds };
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  const engine = (scenario) => scenario.total;
  // Spread (and therefore delta coloring) keys on the FRAME median — the headline
  // metric — not the input task, whose medians sit at the clock floor.
  const input = (scenario) => scenario.frame ?? scenario.inputTask;
  const head = aggregateSide(args.head, readReport, 'head report', engine);
  if (roundsOf(head).length === 0) throw new Error('no readable --head report');
  const base = aggregateSide(args.base, readReport, 'base report', engine);
  const headUx = aggregateSide(args.headUx, readUxReport, 'browser report', input);
  const baseUx = aggregateSide(args.baseUx, readUxReport, 'browser baseline', input);
  const headWork = args.headWork ? readWork(args.headWork) : undefined;
  const baseWork = args.baseWork
    ? readAll([args.baseWork], readWork, 'action baseline')[0]
    : undefined;
  const baseSource = {
    missing: args.baseWork && !baseWork ? 'unreadable' : args.missingBaseWork,
    commit: args.baseCommit,
  };
  writeFileSync(
    args.out,
    renderComment(head, base, { headUx, baseUx, headWork, baseWork, baseSource })
  );
}

const invokedDirectly =
  process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href;
if (invokedDirectly) main();
