// Read-only preview of the conflict rules an edit selects. No CI or release hooks.
import { parseArgs } from 'node:util';
import { git } from '../../common.mjs';
import { changedPaths, relevant } from '../../policy.mjs';
import { impact } from './impact.ts';

const { values } = parseArgs({
  args: process.argv.slice(2),
  options: {
    path: { type: 'string', multiple: true },
    changed: { type: 'string' },
    json: { type: 'boolean' },
  },
});
if (values.path && values.changed !== undefined) throw new Error('Use either --path or --changed.');
const paths =
  values.changed === undefined
    ? values.path
    : changedPaths(git('rev-parse', '--verify', '--end-of-options', values.changed + '^{commit}'));
const result = impact(paths, relevant);
const line = (s) => process.stdout.write(s + '\n');
if (values.json) line(JSON.stringify(result));
else {
  line(result.selection);
  for (const { path, role } of result.reasons) line(`  ${role}  ${path}`);
  const rule = result.rule;
  if (rule) {
    line(`\n${rule.key} — ${rule.scope}`);
    line(rule.operations.map((op) => op.kind).join(', '));
    for (const path of rule.requirements) line(`  proposed requirements  ${path}`);
    for (const [role, files] of Object.entries(rule.owners)) line(`  ${role}  ${files.join(', ')}`);
    for (const path of rule.decisions) line(`  compatibility decision  ${path}`);
    line(
      `\n${rule.cases.length} offline cases, ${rule.partial.length} partial deliveries, and ${rule.populated.length} populated joins in both client orders.`
    );
    line(`${rule.histories.length} history cases with three participants.`);
    line(
      `${rule.outsidePilot.length} other operations outside this pilot. ${rule.unsupported.length} unsupported operations.`
    );
    line('Example replays');
    for (const name of rule.examples)
      line(
        `  bun ./scripts/collaboration/experiments/paragraph-breaks/compare.ts --case '${name}'`
      );
    line('Checks');
    for (const command of rule.commands) line(command);
  }
  for (const message of result.issues) line(message);
  if (result.gaps.length)
    line('Some changed files have no owner. Check all pilot cases and review the gaps.');
}
if (result.issues.length || result.gaps.length) process.exitCode = 1;
