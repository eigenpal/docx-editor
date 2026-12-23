// Read-only preview of the conflict rules an edit selects.
import { parseArgs } from 'node:util';
import { statSync } from 'node:fs';
import { isAbsolute, relative, resolve, sep } from 'node:path';
import { git, ROOT } from '../../common.mjs';
import { changedPaths, relevant } from '../../policy.mjs';
import { impact } from './impact.ts';

function plannedPath(value, missing) {
  const file = resolve(ROOT, value);
  const name = relative(ROOT, file);
  if (!name || isAbsolute(name) || name === '..' || name.startsWith('..' + sep))
    throw new Error('Use a file inside the repository.');
  const info = statSync(file, { throwIfNoEntry: false });
  if (info?.isDirectory()) throw new Error('Specify a file inside the directory.');
  const path = name.split(sep).join('/');
  if (!info) missing.add(path);
  return path;
}

export function selectImpact(values) {
  if (values.path && values.changed !== undefined)
    throw new Error('Use either --path or --changed.');
  const missing = new Set();
  let base;
  if (values.changed !== undefined) {
    const ref = git('rev-parse', '--verify', '--end-of-options', values.changed + '^{commit}');
    base = git('merge-base', '--all', ref, 'HEAD');
    if (!base || base.includes('\n'))
      throw new Error('Expected one merge base for the comparison.');
  }
  const paths = base ? changedPaths(base) : values.path?.map((path) => plannedPath(path, missing));
  const result = impact(paths, relevant);
  if (base) {
    // A removed path cannot stay in the owner catalog. Keep it, and existing
    // gaps, visible in every report. Block new unowned paths in CI.
    const existing = new Set(
      result.gaps.length
        ? git(
            '--literal-pathspecs',
            'ls-tree',
            '-r',
            '--name-only',
            base,
            '--',
            ...result.gaps
          ).split('\n')
        : []
    );
    return { ...result, base, newGaps: result.gaps.filter((file) => !existing.has(file)) };
  }
  return values.path ? { ...result, missing: [...missing] } : result;
}

export function printImpact(result, line) {
  line(result.selection);
  for (const path of result.missing ?? []) line('File not found. Check the planned path ' + path);
  for (const { path, role } of result.reasons) line(`  ${role}  ${path}`);
  const rule = result.rule;
  if (rule) {
    line(`\n${rule.key} — ${rule.scope}`);
    for (const op of rule.operations) line(`  ${op.kind}  ${op.replay}`);
    for (const path of rule.requirements) line(`  proposed requirements  ${path}`);
    for (const path of rule.constraints) line(`  existing contract  ${path}`);
    for (const status of ['pilot', 'partial', 'planned']) {
      line(
        `  ${status}  ${rule.coverage
          .filter((c) => c.status === status)
          .map((c) => c.id)
          .join(', ')}`
      );
    }
    line('Use --json for case names, linked tests, and remaining tasks.');
    for (const [role, files] of Object.entries(rule.owners)) line(`  ${role}  ${files.join(', ')}`);
    for (const path of rule.decisions) line(`  compatibility decision  ${path}`);
    line(
      `\n${rule.cases.length} offline cases, ${rule.partial.length} partial deliveries, and ${rule.populated.length} populated joins in both client orders.`
    );
    line(`${rule.histories.length} history cases with three participants.`);
    line(
      `${rule.outsidePilot.length} other operations outside this pilot. ${rule.unsupported.length} unsupported operations.`
    );
    line('Compare with known failures. This runs the same schedules as baseline.test.ts.');
    line(rule.baseline);
    line('Regression tests');
    for (const command of rule.commands) line(command);
    line('Diagnostic replays and measurements');
    line('The editor has known failures. Compare each difference with the base revision.');
    line('See openspec/changes/collaboration-conflict-checks/paragraph-boundaries.md');
    for (const command of rule.diagnostics) line(command);
    line('Example replays without strict editor verification');
    for (const name of rule.examples)
      line(
        `  bun ./scripts/collaboration/experiments/paragraph-breaks/compare.ts --case '${name}'`
      );
  }
  for (const message of result.issues) line(message);
  if (result.gaps.length)
    line('Some changed files have no owner. Check all pilot cases and review the gaps.');
  if (result.unmapped.length)
    line('Some paths fall outside the mapped rule. Check their impact separately.');
}

if (import.meta.main) {
  const { values } = parseArgs({
    args: process.argv.slice(2),
    options: {
      path: { type: 'string', multiple: true },
      changed: { type: 'string' },
      json: { type: 'boolean' },
    },
  });
  const result = selectImpact(values);
  const line = (s) => process.stdout.write(s + '\n');
  if (values.json) line(JSON.stringify(result));
  else printImpact(result, line);
  if (result.issues.length || result.gaps.length) process.exitCode = 1;
}
