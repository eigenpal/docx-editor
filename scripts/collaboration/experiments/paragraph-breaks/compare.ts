// Run from the checkout under test. Uses two real editors, their local history,
// a cold participant, and reopened DOCX paragraphs. This is a comparison, not a gate.
import assert from 'node:assert/strict';
import { parseArgs } from 'node:util';
import { firstDifference, replayTrial, verifyBaseline } from './baseline.ts';
import { GlobalRegistrator } from '@happy-dom/global-registrator';
import { editorReplay, checkEditorHistory } from './editor.ts';
import { histories } from './history.ts';
import { checkRetainedHistory } from './history-model.ts';
import {
  scenarios,
  partial,
  populated,
  orders,
  expectedResult,
  permittedResults,
} from './cases.ts';
import { replay } from './sequence.ts';

function report(...parts: unknown[]) {
  process.stdout.write(parts.join(' ') + '\n');
}

function options() {
  try {
    return parseArgs({
      args: process.argv.slice(2),
      options: {
        list: { type: 'boolean' },
        history: { type: 'boolean' },
        partial: { type: 'boolean' },
        populated: { type: 'boolean' },
        case: { type: 'string' },
        replay: { type: 'string', multiple: true },
        json: { type: 'boolean' },
        baseline: { type: 'boolean' },
        'prune-resolved': { type: 'boolean' },
        'verify-editor': { type: 'boolean' },
      },
    }).values;
  } catch (error) {
    process.stderr.write((error instanceof Error ? error.message : String(error)) + '\n');
    process.exit(1);
  }
}
const values = options();
const match = (s: { name: string }) => values.case === undefined || s.name === values.case;
if (
  values.replay !== undefined &&
  (values.replay.length !== 1 ||
    Object.keys(values).some((key) => !['replay', 'json'].includes(key)))
) {
  process.stderr.write('--replay accepts one exact ID and optional --json.\n');
  process.exit(1);
}
assert(
  !values.baseline ||
    Object.keys(values).every((k) => ['baseline', 'json', 'prune-resolved'].includes(k)),
  '--baseline requires the full editor run.'
);
assert(!values['prune-resolved'] || values.baseline, 'Use --prune-resolved with --baseline.');
assert(!values.list || !values['verify-editor'], '--list does not verify the editor.');
assert(
  [values.partial, values.history, values.populated].filter(Boolean).length <= 1,
  'Choose only one case group.'
);
const selected = (values.partial ? partial : values.populated ? populated : scenarios).filter(
  match
);
const history = [...histories()].filter(match);
const listing = values.history ? history : selected;
assert(listing.length, 'Unknown case. Use --list.');
if (values.list) {
  if (values.json) report(JSON.stringify(listing.map((s) => s.name)));
  else for (const s of listing) report(s.name);
} else {
  const ownDom = !GlobalRegistrator.isRegistered;
  if (ownDom) GlobalRegistrator.register();
  try {
    if (values.replay !== undefined) {
      const result = await replayTrial(values.replay[0]!);
      if (!result) {
        process.stderr.write('Unknown replay ID. Use --baseline --json for exact IDs.\n');
        process.exitCode = 1;
      } else {
        if (result.status !== 'matched') process.exitCode = 1;
        report(JSON.stringify(result, null, values.json ? undefined : 2));
      }
    } else if (values.baseline) {
      const result = await verifyBaseline(values['prune-resolved']);
      if (result.problems.length) process.exitCode = 1;
      if (values.json) report(JSON.stringify(result));
      else {
        report(
          `Editor — ${result.matched} matched, ${result.known.length} known failures, ${result.problems.length} unexpected results in ${result.total} schedules.`
        );
        for (const problem of result.problems) report(JSON.stringify(problem));
        if (result.removed)
          report(
            'Removed',
            result.removed,
            'resolved failures. Review the diff and rerun --baseline.'
          );
      }
    } else if (values.history) {
      for (const [mode, run] of [
        ['editor', checkEditorHistory],
        ['history model', checkRetainedHistory],
      ] as const) {
        const details = [];
        for (const scenario of history) {
          try {
            const mismatch = await run(scenario);
            if (mismatch) details.push({ case: scenario.name, ...mismatch });
          } catch (error) {
            details.push({ case: scenario.name, error: String(error) });
            process.exitCode = 1;
          }
        }
        const total = history.length;
        const passed = total - details.length;
        if (details.length && (mode === 'history model' || values['verify-editor']))
          process.exitCode = 1;
        if (values.json) report(JSON.stringify({ mode, passed, total, details }));
        else {
          report(`${mode} — ${passed}/${total} history cases matched`);
          for (const detail of details.slice(0, 4)) report(JSON.stringify(detail));
        }
      }
    } else
      for (const mode of ['editor', 'erase', 'retain'] as const) {
        const details = [];
        let passed = 0;
        for (const s of selected)
          for (const ids of orders) {
            const expected = expectedResult(s, ids);
            const key = { case: s.name, first: ids.alice === 1 ? 'Alice' : 'Bob' };
            try {
              const actual =
                mode === 'editor' ? await editorReplay(s, ids) : replay(s, ids, mode, 'normal');
              const step = firstDifference(expected, actual);
              if (
                !step ||
                (mode === 'retain' &&
                  permittedResults(s).some((choice) => !firstDifference(choice, actual)))
              )
                passed++;
              else details.push({ ...key, firstDifference: step, actual, expected });
            } catch (error) {
              details.push({ ...key, error: String(error) });
              process.exitCode = 1;
            }
          }
        const total = orders.length * selected.length;
        assert.equal(passed + details.length, total);
        if (
          passed !== total &&
          (mode === 'retain' || (mode === 'editor' && values['verify-editor']))
        )
          process.exitCode = 1;
        if (values.json) report(JSON.stringify({ mode, passed, total, details }));
        else {
          const title = {
            editor: 'Editor with DOCX',
            erase: 'Text with break deletion',
            retain: 'Text with retained breaks',
          }[mode];
          report(`${title} — ${passed}/${total} matched`);
          for (const d of details.slice(0, 4)) {
            const label = `  ${d.case} (${d.first} first)`;
            if ('error' in d) report(label, d.error);
            else
              report(
                label,
                d.firstDifference,
                JSON.stringify(d.actual[d.firstDifference]),
                'expected',
                JSON.stringify(d.expected[d.firstDifference])
              );
          }
          if (details.length > 4)
            report(`  ${details.length - 4} more differences. Use --json for all results.`);
        }
      }
  } finally {
    if (ownDom) await GlobalRegistrator.unregister();
  }
}
