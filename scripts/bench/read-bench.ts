import { table } from 'node:console';
import { parseArgs } from 'node:util';
import { reads } from './read-registry.ts';
import { readWarnings } from './read-warnings.ts';

const { values } = parseArgs({
  options: {
    list: { type: 'boolean' },
    profile: { type: 'boolean' },
    json: { type: 'boolean' },
    large: { type: 'boolean' },
    runs: { type: 'string' },
  },
});
if (values.list && (values.profile || values.large || values.runs !== undefined))
  throw new Error('--list only supports --json');
const runs = Number(values.runs ?? 1);
if (!Number.isInteger(runs) || runs < 1 || runs > 25) throw new Error('--runs requires 1 to 25');

if (values.list) {
  if (values.json) process.stdout.write(JSON.stringify(reads) + '\n');
  else
    for (const [id, read] of Object.entries(reads)) {
      const counters = [];
      if ('counters' in read) counters.push(`bench:reads  ${read.counters.join(', ')}`);
      if ('actionCounters' in read) counters.push(`check:reads  ${read.actionCounters.join(', ')}`);
      if ('pageCounters' in read) counters.push(`check:reads  ${read.pageCounters.join(', ')}`);
      process.stdout.write(`${id}  ${read.question}
  packages/core/src/${read.owner}
  Inputs    ${read.inputs}
  Reuse     ${read.lifetime}
  Work      ${read.work}
  ${counters.join('\n  ') || 'Inventory only'}
  Test      packages/core/src/${read.test}

`);
    }
} else {
  const { runPair } = await import('./read-scenarios.ts');
  const clock = values.profile ? () => performance.now() : undefined;
  const trials = [];
  for (let i = 0; i < runs; i++) {
    // WeakRef keeps the previous trial's roots alive through the current job.
    // Yield outside the timing boundaries so large runs can release them.
    if (i) await new Promise<void>((resolve) => setImmediate(resolve));
    trials.push(runPair(!!values.large, clock, i % 2 === 1));
  }
  const warnings = readWarnings(trials.flat());
  if (warnings.some((warning) => warning.severity === 'regression')) process.exitCode = 1;
  if (values.json)
    process.stdout.write(
      JSON.stringify({ schema: 1, large: !!values.large, trials, warnings }) + '\n'
    );
  else {
    process.stdout.write(
      'Read work only. Jumps follow this order. First page / break chain / repeat / last page.\n'
    );
    for (const trial of trials) {
      table(
        trial.map(
          ({
            variant,
            step,
            pages,
            toc,
            ownership,
            front,
            chain,
            repeat,
            tail,
            maxReadsPerPage,
            retentionFallbacks,
          }) => {
            const jumps = [front, chain, repeat, tail];
            return {
              variant,
              step,
              pages,
              ownedFragments: ownership.fragments,
              lineReads: ownership.lineReads,
              plans: toc.plans,
              builds: toc.indexBuilds,
              visits: toc.indexVisits,
              jumpPages: jumps.map((j) => j.pageReads).join('/'),
              maxReadsPerPage,
              fallbacks: retentionFallbacks,
              ...(clock
                ? {
                    tocMs: toc.ms?.toFixed(3),
                    jumpMs: jumps.map((j) => j.ms?.toFixed(3)).join('/'),
                  }
                : {}),
            };
          }
        )
      );
    }
    for (const { severity, variant, read, counter, max, limit, steps, occurrences } of warnings) {
      process.stderr.write(
        `[${severity}] ${variant} ${read} ${counter} peaked at ${max} (limit ${limit}) across ${occurrences} samples (${steps.join(', ')}). See ${reads[read].owner}.\n`
      );
    }
  }
}
