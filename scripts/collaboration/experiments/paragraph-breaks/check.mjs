// One read-only entry point for the paragraph pilot. Keep release policy in collaboration:check.
import { parseArgs } from 'node:util';
import { printImpact, selectImpact } from './affected.mjs';

function options(args) {
  const { values, tokens } = parseArgs({
    args,
    tokens: true,
    options: {
      changed: { type: 'string' },
      path: { type: 'string', multiple: true },
      rule: { type: 'string' },
      replay: { type: 'string' },
      list: { type: 'boolean' },
      json: { type: 'boolean' },
      triage: { type: 'boolean' },
      trace: { type: 'boolean' },
    },
  });
  const seen = new Set();
  for (const token of tokens) {
    if (token.kind !== 'option') continue;
    if (token.value?.trim() === '') throw new Error('Empty --' + token.name);
    if (seen.has(token.name) && token.name !== 'path') throw new Error('Repeated --' + token.name);
    seen.add(token.name);
  }
  if (['path', 'changed', 'rule', 'replay'].filter((key) => seen.has(key)).length > 1)
    throw new Error('Use one selector. Choose --path, --changed, --rule, or --replay.');
  if (values.list && (values.replay || values.triage))
    throw new Error('--list cannot run a replay or group results.');
  if (values.trace && !values.replay)
    throw new Error('--trace requires --replay with an exact schedule ID.');
  return values;
}

// Keep every observation. These groups provide starting points, not counts of distinct defects.
export function groupDifferences(rows) {
  const groups = new Map();
  for (const row of rows) {
    if (row.status === 'matched') continue;
    const { status, requirement, id } = row;
    const { checkpoint = row.checkpoint, reader, view, kind } = row.first ?? row.nextRead ?? {};
    const where = { status, requirement, checkpoint, reader, view, kind, error: row.error };
    const key = JSON.stringify(where);
    if (!groups.has(key))
      groups.set(key, {
        ...where,
        ids: [],
        replay: "bun run check:collaboration --replay '" + id.replaceAll("'", "'\\''") + "'",
      });
    groups.get(key).ids.push(id);
  }
  // Prioritize changes and incomplete observations over reviewed failures.
  return [...groups.values()].sort(
    (a, b) => Number(a.status === 'known') - Number(b.status === 'known')
  );
}

// CC-03. Every gap selects all schedules and makes coverage partial. A
// comparison blocks new gaps. A planned path has no base, so check every gap.
export function runReport(selection, result, triage) {
  const { mode, observations, problems } = result;
  const counts = Object.create(null);
  for (const row of observations) counts[row.status] = (counts[row.status] ?? 0) + 1;
  const accepted = (counts.matched ?? 0) + (mode === 'baseline' ? (counts.known ?? 0) : 0);
  const ok =
    !(selection.newGaps ?? selection.gaps).length &&
    !problems?.length &&
    accepted > 0 &&
    accepted === observations.length;
  const groups = triage ? groupDifferences(observations) : undefined;
  const coverage = selection.gaps.length ? 'partial' : result.coverage;
  return { ...result, ok, selection, counts, groups, coverage };
}

async function check(values) {
  const selection = selectImpact(values);
  const { rule, issues, gaps } = selection;
  if (values.rule && values.rule !== rule?.key) throw new Error('Unknown rule ' + values.rule);
  if (issues.length) return { mode: 'blocked', ok: false, selection };
  if (!rule) return { mode: 'skipped', ok: true, selection };
  const { replayPlan, verifyBaseline } = await import('./baseline.ts');
  if (values.list) {
    const schedules = replayPlan().map(({ run: _run, ...schedule }) => schedule);
    return { mode: 'list', ok: !gaps.length, selection, schedules };
  }

  const { GlobalRegistrator } = await import('@happy-dom/global-registrator');
  const ownDom = !GlobalRegistrator.isRegistered;
  if (ownDom) GlobalRegistrator.register();
  try {
    let result;
    if (values.replay) {
      const selected = replayPlan().filter(
        (trial) => trial.id === values.replay || trial.requirement === values.replay
      );
      if (!selected.length) {
        const item = rule.coverage.find((row) => row.id === values.replay);
        if (item?.cases?.length) {
          const examples = item.cases.slice(0, 2).join(' | ');
          const extra = item.cases.length > 2 ? ' and ' + (item.cases.length - 2) + ' more' : '';
          throw new Error(
            item.title + ' links to ' + examples + extra + '. Use --list for schedule IDs.'
          );
        }
        if (item?.test)
          throw new Error(item.title + ' uses a separate test. Run bun test ./' + item.test);
        if (item) throw new Error(item.title + ' has no editor schedule (' + item.status + ').');
        throw new Error('Unknown replay. Use --list to find an exact ID.');
      }
      if (values.trace && (selected.length !== 1 || selected[0].id !== values.replay))
        throw new Error('Use one exact schedule ID for --trace, such as ' + selected[0].id);
      const observations = [];
      for (const trial of selected) observations.push(await trial.run(values.trace));
      result = {
        mode: 'strict',
        coverage: rule.coverage.find((row) => row.id === selected[0].requirement)?.status,
        observations,
      };
    } else {
      const { observations, problems } = await verifyBaseline(false, selection.base);
      result = { mode: 'baseline', observations, problems };
    }
    // Keep the full owner and test inventory in --list.
    const context = values.replay ? { ...selection, rule: { key: rule.key } } : selection;
    return runReport(context, result, values.triage);
  } finally {
    if (ownDom) await GlobalRegistrator.unregister();
  }
}

export function printReport(report, line) {
  const { mode, selection } = report;
  if (mode === 'list' || mode === 'skipped' || mode === 'blocked') {
    printImpact(selection, line);
    if (mode === 'list') {
      line('bun run check:collaboration --rule ' + selection.rule.key + ' --triage');
      line('Use --replay with a requirement or a quoted schedule ID.');
      for (const { requirement, id } of report.schedules) line('  ' + requirement + '  ' + id);
      line(report.schedules.length + ' schedules listed. No editor ran.');
    } else if (mode === 'skipped') line('No paragraph schedules selected.');
    return;
  }
  for (const path of selection.missing ?? [])
    line('File not found. Check the planned path ' + path);
  for (const path of selection.gaps) line('Missing paragraph owner for ' + path);
  if (selection.unmapped.length)
    line('Check unmapped paths separately. ' + selection.unmapped.join(', '));
  line(mode + ' · ' + report.observations.length + ' schedules · ' + JSON.stringify(report.counts));
  if (report.coverage === 'partial') line('Partial coverage. Use --list --json for open tasks.');
  if (mode === 'baseline' && report.counts.known)
    line('Known failures remain. Use --triage or --json to inspect them.');
  if (report.groups) {
    if (report.groups.length && !report.observations[0]?.trace)
      line('Add --trace to a replay command to inspect each view.');
    for (const { ids, replay, ...where } of report.groups) {
      line(ids.length + ' × ' + Object.values(where).filter(Boolean).join(' / '));
      line('  ' + replay);
      if (where.status === 'changed expectation' || where.status === 'changed') {
        const { previous, current, first } = report.observations.find((row) => row.id === ids[0]);
        line('  ' + JSON.stringify({ previous, current: current ?? first }));
      }
    }
  } else if (mode === 'strict' || !report.ok) {
    for (const row of report.observations) {
      if (mode === 'baseline' && (row.status === 'matched' || row.status === 'known')) continue;
      const { verified: _verified, trace: _trace, ...detail } = row;
      line(JSON.stringify(detail));
    }
  }
  for (const row of report.observations) {
    if (!row.trace) continue;
    line('Trace for ' + row.id);
    for (const [index, { checkpoint, reader, view, expected, actual }] of row.trace.entries()) {
      const state = index < row.verified.length ? '' : 'unverified · ';
      const prefix = checkpoint + ' / ' + reader + ' / ' + view;
      line(state + prefix + '  ' + JSON.stringify({ expected, actual }));
    }
  }
}

if (import.meta.main) {
  const args = process.argv.slice(2);
  const line = (text) => process.stdout.write(text + '\n');
  try {
    if (args.length === 1 && args[0] === '--help') {
      line(
        'bun run check:collaboration [--list] [--changed REF | --path FILE | --rule paragraph-join | --replay ID] [--triage] [--trace] [--json]'
      );
      line('Use --list for schedule IDs. A strict replay fails on known differences.');
      line('Add --trace to one exact replay to compare live text and reopened DOCX files.');
      process.exit(0);
    }
    const values = options(args);
    const report = await check(values);
    if (values.json) line(JSON.stringify(report));
    else printReport(report, line);
    if (!report.ok) process.exitCode = 1;
  } catch (error) {
    if (args.includes('--json'))
      line(JSON.stringify({ mode: 'error', ok: false, error: error.message }));
    else process.stderr.write(error.message + '\n');
    process.exitCode = 1;
  }
}
