// Run from the checkout under test. Uses two real editors, their local history,
// a cold participant, and reopened DOCX paragraphs. This is a comparison, not a gate.
import assert from 'node:assert/strict';
import { isDeepStrictEqual, parseArgs } from 'node:util';
import { GlobalRegistrator } from '@happy-dom/global-registrator';
import { editorReplay, checkEditorHistory } from './editor.ts';
import { histories } from './history.ts';
import { checkObservedText } from './observed-text.ts';
import { scenarios, partial, populated, orders, expectedResult } from './cases.ts';
import { replay } from './sequence.ts';

function report(...parts: unknown[]) {
  process.stdout.write(parts.join(' ') + '\n');
}

const { values } = parseArgs({
  args: process.argv.slice(2),
  options: {
    list: { type: 'boolean' },
    history: { type: 'boolean' },
    partial: { type: 'boolean' },
    populated: { type: 'boolean' },
    case: { type: 'string' },
    json: { type: 'boolean' },
    'verify-editor': { type: 'boolean' },
  },
});
const match = (s: { name: string }) => values.case === undefined || s.name === values.case;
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
  for (const s of listing) report(s.name);
} else {
  const ownDom = !GlobalRegistrator.isRegistered;
  if (ownDom) GlobalRegistrator.register();
  try {
    if (values.history) {
      for (const [mode, run] of [
        ['editor', checkEditorHistory],
        ['observed', checkObservedText],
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
        if (details.length && (mode === 'observed' || values['verify-editor']))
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
              if (isDeepStrictEqual(actual, expected)) passed++;
              else {
                const firstDifference = (['received', 'joined', 'undone', 'redone'] as const).find(
                  (step) => !isDeepStrictEqual(actual[step], expected[step])
                )!;
                details.push({ ...key, firstDifference, actual, expected });
              }
            } catch (error) {
              details.push({ ...key, error: String(error) });
              process.exitCode = 1;
            }
          }
        const total = orders.length * selected.length;
        assert.equal(passed + details.length, total);
        if (mode === 'editor' && values['verify-editor'] && passed !== total) process.exitCode = 1;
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
