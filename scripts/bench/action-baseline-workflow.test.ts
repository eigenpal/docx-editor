// Run the real steps of the performance workflow with stub `git` and `bun` commands. A failed base
// must stay visible and must name its commit, because the same command can pass on the head.
import { afterEach, beforeEach, expect, test } from 'bun:test';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { workRows } from './action-report.ts';

const root = resolve(import.meta.dir, '../..');
interface Step {
  name?: string;
  id?: string;
  if?: string;
  env?: Record<string, string>;
  run?: string;
}
interface Workflow {
  on: Record<string, unknown>;
  permissions: Record<string, string>;
  jobs: { bench: { permissions: Record<string, string>; steps: Step[] } };
}
const workflow = Bun.YAML.parse(
  readFileSync(join(root, '.github/workflows/bench.yml'), 'utf8')
) as Workflow;
function stepNamed(name: string) {
  const step = workflow.jobs.bench.steps.find((entry) => entry.name === name);
  if (!step) throw new Error('No workflow step: ' + name);
  return step;
}
const commit = '0123456789abcdef0123456789abcdef01234567';
const command = '`bun run bench:actions --work`';
const green = 'No new or increased warnings in comparable cases.';
// A base command can print anything. None of it can reach the comment.
const hostile = '<img src=x> /private/path [link](https://example.test) `code`\n';

const rows = workRows('forward range', 8, 1, []);
const work = (changes = {}) =>
  JSON.stringify({ schema: 1, fixture: 'generated', runtime: 'test', rows, ...changes });
const timing = { medianMs: 1, p95Ms: 1, minMs: 1, maxMs: 1 };
const engine = {
  schema: 1,
  fixtureSha256: 'abc',
  scenarios: [
    { name: 'typing', transaction: timing, layout: timing, total: timing, work: { placed: 1 } },
  ],
};

interface Side {
  out?: string;
  err?: string;
  code?: number;
}
interface Options {
  head?: Side;
  base?: Side;
  /** False for a base commit from before the read report. */
  tool?: boolean;
  /** False for a nightly run whose earlier commit is not in the clone. */
  found?: boolean;
}

let dir: string;
beforeEach(() => {
  dir = realpathSync(mkdtempSync(join(tmpdir(), 'action-baseline-')));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

function run({ head = {}, base = {}, tool = true, found = true }: Options) {
  const [bin, stubs, workspace, temp] = ['bin', 'stubs', 'workspace', 'temp'].map((name) => {
    mkdirSync(join(dir, name));
    return join(dir, name);
  }) as [string, string, string, string];
  for (const [name, { out = work(), err = '', code = 0 }] of Object.entries({ head, base })) {
    writeFileSync(join(stubs, name + '.out'), out);
    writeFileSync(join(stubs, name + '.err'), err);
    writeFileSync(join(stubs, name + '.code'), String(code));
  }
  writeFileSync(
    join(bin, 'git'),
    `#!/bin/bash
case "$1" in
  merge-base) echo "$STUB_COMMIT" ;;
  worktree) mkdir -p "$3/scripts/bench"
    if [ "$STUB_TOOL" = true ]; then : > "$3/scripts/bench/action-report.ts"; fi ;;
  *) exit 1 ;;
esac
`,
    { mode: 0o755 }
  );
  writeFileSync(
    join(bin, 'bun'),
    `#!/bin/bash
if [ "$*" = "run bench:actions --work" ]; then
  side=head
  if [ "$PWD" = "$RUNNER_TEMP/base" ]; then side=base; fi
  echo "$side" >> "$STUBS/calls"
  cat "$STUBS/$side.out"
  cat "$STUBS/$side.err" >&2
  exit "$(cat "$STUBS/$side.code")"
fi
exec "$REAL_BUN" "$SOURCE/$1" "\${@:2}"
`,
    { mode: 0o755 }
  );

  const outputs: Record<string, Record<string, string>> = {
    'nightly-base': { base: found ? '' : commit },
  };
  const github: Record<string, string> = {
    event_name: found ? 'pull_request' : 'schedule',
    base_ref: 'main',
  };
  // Resolve only plain references. Any other expression must fail this test.
  const expression = (text: string) =>
    text.replace(/\$\{\{ ([^}]*) \}\}/g, (_, reference: string) => {
      const event = /^github\.(\w+)$/.exec(reference);
      const output = /^(?:steps|needs)\.([\w-]+)\.outputs\.(\w+)$/.exec(reference);
      if (event && event[1]! in github) return github[event[1]!]!;
      if (output) return outputs[output[1]!]?.[output[2]!] ?? '';
      throw new Error('Unexpected expression: ' + reference);
    });
  const logs: Record<string, string> = {};
  let failed: string | undefined;
  for (const name of ['Prepare baseline worktree', 'Measure editor reads', 'Render comment']) {
    const step = stepNamed(name);
    const script = step.run ?? '';
    // Values reach the script through the environment, never as script text.
    expect(script).not.toContain('${{');
    const file = join(dir, 'output');
    writeFileSync(file, '');
    const env = Object.fromEntries(
      Object.entries(step.env ?? {}).map(([key, value]) => [key, expression(String(value))])
    );
    const result = Bun.spawnSync({
      cmd: ['bash', '-e', '-c', script],
      cwd: workspace,
      env: {
        PATH: bin + ':/usr/bin:/bin',
        TMPDIR: dir,
        HOME: dir,
        GITHUB_OUTPUT: file,
        GITHUB_WORKSPACE: workspace,
        RUNNER_TEMP: temp,
        STUBS: stubs,
        STUB_COMMIT: commit,
        STUB_TOOL: String(tool),
        REAL_BUN: process.execPath,
        SOURCE: root,
        ...env,
      },
      stdout: 'pipe',
      stderr: 'pipe',
    });
    logs[name] = result.stdout.toString() + result.stderr.toString();
    if (step.id)
      outputs[step.id] = Object.fromEntries(
        readFileSync(file, 'utf8')
          .split('\n')
          .filter(Boolean)
          .map((line) => [line.slice(0, line.indexOf('=')), line.slice(line.indexOf('=') + 1)])
      );
    if (result.exitCode !== 0) {
      failed = name;
      break;
    }
    if (name === 'Prepare baseline worktree')
      writeFileSync(join(workspace, 'bench-out/head-1.json'), JSON.stringify(engine));
  }
  const read = (path: string) => (existsSync(path) ? readFileSync(path, 'utf8') : undefined);
  return {
    failed,
    log: Object.values(logs).join(''),
    logs,
    calls: read(join(stubs, 'calls'))?.trim().split('\n') ?? [],
    comment: read(join(workspace, 'bench-out/comment.md')),
    baseReport: existsSync(join(workspace, 'bench-out/base-work.json')),
  };
}

test('a complete comparison runs each side once and has no baseline message', () => {
  const { failed, log, calls, comment } = run({});
  expect(failed).toBeUndefined();
  expect(calls).toEqual(['head', 'base']);
  expect(comment).toContain(green);
  expect(comment).not.toContain('### Editor reads\n\nBaseline unavailable');
  expect(comment).not.toContain(command);
  expect(log).not.toContain('::warning');
});

test('a failed base with a passing head names the base commit and keeps the error in the log', () => {
  const base = { out: hostile, err: hostile + 'limit 27, observed 29\n', code: 1 };
  const { failed, log, logs, calls, comment, baseReport } = run({ base });
  expect(failed).toBeUndefined();
  expect(calls).toEqual(['head', 'base']);
  expect(baseReport).toBe(false);
  expect(comment).toContain(
    `Baseline unavailable for ${rows.length} of ${rows.length} measurements: the read check failed on base commit \`${commit}\`.`
  );
  expect(comment).toContain(`run ${command} on the base commit`);
  expect(comment).not.toContain(green);
  for (const part of ['<img', '/private', 'example.test', 'observed 29'])
    expect(comment).not.toContain(part);
  expect(comment).toContain('The **Measure editor reads** step log has the error.');
  expect(logs['Measure editor reads']).toContain('limit 27, observed 29');
  const warnings = log.split('\n').filter((line) => line.startsWith('::'));
  expect(warnings).toEqual([
    `::warning title=Editor reads not compared::The read check failed on base commit ${commit}. The error is in the Measure editor reads step.`,
  ]);
});

test('a valid report from a failed base command is not a baseline', () => {
  const { comment, baseReport } = run({ base: { code: 1 } });
  expect(baseReport).toBe(false);
  expect(comment).toContain('the read check failed on base commit');
  expect(comment).not.toContain(green);
});

test('a base without the tool or the commit does not run the base command', () => {
  for (const [options, reason] of [
    [{ tool: false }, `base commit \`${commit}\` has no editor read report.`],
    [{ found: false }, 'the base commit is not available.'],
  ] as const) {
    const { failed, log, calls, comment } = run(options);
    expect(failed).toBeUndefined();
    expect(calls).toEqual(['head']);
    expect(comment).toContain(reason);
    expect(comment).not.toContain(green);
    expect(comment).not.toContain(command);
    expect(log).not.toContain('::warning');
    rmSync(dir, { recursive: true, force: true });
    mkdirSync(dir);
  }
});

test('a base report that the head cannot read points to the log, not to the base command', () => {
  // The first two reports are complete, but have one more or one fewer column than the head reads.
  // JSON omits an undefined value.
  const extra = rows.map((row) => ({ ...row, unit: 'visits' }));
  const fewer = rows.map((row) => ({ ...row, callers: undefined }));
  const invalid = 'ignoring action baseline: Invalid or duplicate action measurement';
  for (const [out, error] of [
    [work({ rows: extra }), invalid],
    [work({ rows: fewer }), invalid],
    [work({ rows: [{ ...rows[0], peak: -1 }] }), invalid],
    [work({ schema: 2 }), 'ignoring action baseline: Missing or invalid action work report'],
    ['', 'ignoring action baseline: '],
    [hostile, 'ignoring action baseline: '],
  ] as const) {
    const { failed, log, logs, calls, comment } = run({ base: { out } });
    expect(failed).toBeUndefined();
    expect(calls).toEqual(['head', 'base']);
    expect(comment).toContain(
      `Baseline unavailable for ${rows.length} of ${rows.length} measurements: the head cannot read the report from base commit \`${commit}\`.`
    );
    expect(comment).toContain('The **Render comment** step log has the error.');
    expect(logs['Render comment']).toContain(error);
    expect(logs['Measure editor reads']).not.toContain('ignoring');
    expect(log).not.toContain('::warning');
    for (const part of [command, 'can pass on the head', green, '<img'])
      expect(comment).not.toContain(part);
    rmSync(dir, { recursive: true, force: true });
    mkdirSync(dir);
  }
});

test('a changed target reaches the comment only when the base report is usable', () => {
  const [first, ...others] = rows;
  const limit = first!.limit + 1;
  const moved = [{ ...first!, limit }, ...others];
  const changed = `target ${limit} → ${first!.limit}`;
  const usable = run({ base: { out: work({ rows: moved }) } });
  expect(usable.failed).toBeUndefined();
  expect(usable.comment).toContain('1 target changed without a new or increased warning.');
  expect(usable.comment).toContain(changed);
  expect(usable.comment).not.toContain(green);
  for (const [base, reason] of [
    [{ out: work({ rows: moved }), code: 1 }, 'the read check failed on base commit'],
    [
      { out: work({ rows: moved.map((row) => ({ ...row, unit: 'visits' })) }) },
      'the head cannot read the report from base commit',
    ],
    [
      { out: work({ rows: moved, runtime: 'other' }) },
      'the reports use different fixtures or runtime versions',
    ],
  ] as const) {
    rmSync(dir, { recursive: true, force: true });
    mkdirSync(dir);
    const { failed, comment } = run({ base });
    expect(failed).toBeUndefined();
    expect(comment).toContain(`for ${rows.length} of ${rows.length} measurements: ${reason}`);
    for (const part of ['changed without', changed, green]) expect(comment).not.toContain(part);
  }
});

test('a changed target on a hidden warning is counted in the comment', () => {
  // Six warnings. Only the last one has a changed target, and the list stops at five.
  const report = (peak: number, last: number) =>
    work({
      rows: Array.from({ length: 6 }, (_, index) => ({
        ...rows[0]!,
        size: index + 1,
        peak,
        limit: index === 5 ? last : 1,
      })),
    });
  const { failed, comment } = run({ head: { out: report(4, 3) }, base: { out: report(1, 1) } });
  expect(failed).toBeUndefined();
  expect(comment!.match(/ peak 1 → 4, target 1\. /g)).toHaveLength(5);
  expect(comment).toContain(
    'See the benchmark artifact for 1 more warning, including 1 with a changed target.'
  );
  for (const part of ['target 1 → 3', 'changed without', green])
    expect(comment).not.toContain(part);
});

test('reports from different runtime versions are not compared', () => {
  const { failed, comment } = run({ base: { out: work({ runtime: 'other' }) } });
  expect(failed).toBeUndefined();
  expect(comment).toContain('the reports use different fixtures or runtime versions.');
  expect(comment).not.toContain(green);
});

test('new head measurements are named next to the comparable cases', () => {
  for (const count of [1, 2]) {
    const { comment } = run({ base: { out: work({ rows: rows.slice(count) }) } });
    expect(comment).toContain(
      `Baseline unavailable for ${count} of ${rows.length} measurements: not in the base report.`
    );
    for (const row of rows.slice(0, count))
      expect(comment).toContain(`· \`${row.read}.${row.counter}\`.`);
    expect(comment).toContain(green);
    rmSync(dir, { recursive: true, force: true });
    mkdirSync(dir);
  }
});

test('a failed or invalid head fails the job without a comment', () => {
  const failing = run({ head: { err: 'head limit exceeded\n', code: 1 } });
  expect(failing.failed).toBe('Measure editor reads');
  expect(failing.calls).toEqual(['head']);
  expect(failing.log).toContain('head limit exceeded');
  expect(failing.comment).toBeUndefined();
  for (const out of ['', '{', work({ rows: [] })]) {
    rmSync(dir, { recursive: true, force: true });
    mkdirSync(dir);
    const invalid = run({ head: { out }, base: { code: 1 } });
    expect(invalid.failed).toBe('Render comment');
    expect(invalid.comment).toBeUndefined();
  }
});

test('the job keeps its event, permissions, and pull request comment guard', () => {
  expect(Object.keys(workflow.on)).toEqual(['pull_request', 'schedule', 'workflow_dispatch']);
  expect(workflow.permissions).toEqual({ contents: 'read' });
  expect(workflow.jobs.bench.permissions).toEqual({ contents: 'read', 'pull-requests': 'write' });
  expect(stepNamed('Upsert PR comment').if).toContain(
    'github.event.pull_request.head.repo.full_name == github.repository'
  );
});
