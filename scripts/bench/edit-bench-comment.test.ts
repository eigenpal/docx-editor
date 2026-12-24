import { describe, expect, test } from 'bun:test';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { aggregateReports, COMMENT_MARKER, renderComment } from './edit-bench-comment.mjs';

function timing(medianMs: number): Record<string, number> {
  return { medianMs, p95Ms: medianMs * 1.2, minMs: medianMs * 0.8, maxMs: medianMs * 1.5 };
}

function report(overrides: {
  fixtureSha256?: string;
  medianMs?: number;
  cacheMisses?: number;
}): Record<string, unknown> {
  const medianMs = overrides.medianMs ?? 10;
  return {
    schema: 1,
    fixture: 'e2e/fixtures/synthetic-long-edit.docx',
    fixtureBytes: 27000,
    fixtureSha256: overrides.fixtureSha256 ?? 'abc123',
    environment: { runtime: 'bun', arch: 'arm64' },
    config: { runs: 10, warmup: 2, measurer: 'deterministic' },
    scenarios: [
      {
        name: 'steady-middle-text',
        target: { paragraphIndex: 1600, paragraphId: 'p-1600' },
        transaction: timing(medianMs / 10),
        layout: timing(medianMs),
        total: timing(medianMs),
        work: {
          placed: 13,
          total: 3200,
          reusedPages: 154,
          fullPasses: 1,
          pagesBefore: 204,
          pagesAfter: 204,
          cache: { hits: 0, misses: overrides.cacheMisses ?? 3213, evictions: 3213, size: 0 },
        },
      },
    ],
  };
}

describe('edit-bench comment rendering', () => {
  test('comparable base renders a delta table with the sticky marker first', () => {
    const body = renderComment(report({ medianMs: 8 }), report({ medianMs: 10 }));
    expect(body.startsWith(COMMENT_MARKER)).toBe(true);
    expect(body).toContain('## Performance benchmark');
    expect(body).toContain('| steady-middle-text | 10.00 ms | 8.00 ms | 🟢 -20.0% |');
    expect(body).toContain('Engine work counters: unchanged.');
    expect(body).not.toContain('⚠️');
  });

  test('a regression past the threshold gets the warning marker', () => {
    const body = renderComment(report({ medianMs: 15 }), report({ medianMs: 10 }));
    expect(body).toContain('🔴 +50.0% ⚠️');
  });

  test('a delta inside the noise band renders neutral', () => {
    const body = renderComment(report({ medianMs: 10.3 }), report({ medianMs: 10 }));
    expect(body).toContain('⚪ +3.0%');
  });

  test('the comment is the table alone — no chart block', () => {
    const body = renderComment(report({ medianMs: 8 }), report({ medianMs: 10 }));
    expect(body).not.toContain('```mermaid');
  });

  test('changed work counters are listed as deterministic deltas', () => {
    const body = renderComment(report({ cacheMisses: 4000 }), report({ cacheMisses: 3213 }));
    expect(body).toContain('Engine work counters changed');
    expect(body).toContain('`cache.misses`: 3213 → 4000');
  });

  test('a raised read target and its higher peak replace the all-clear message', () => {
    const work = (peak: number, limit: number) => ({
      schema: 1,
      fixture: 'generated',
      runtime: 'test',
      rows: [
        {
          action: 'type in a table cell',
          size: 512,
          runs: 1,
          phase: 'input',
          read: 'store.blockScan',
          counter: 'visits',
          owner: 'store/block-scan.ts#scan',
          peak,
          limit,
          callers: ['packages/core/src/editor/cell.ts:7'],
        },
      ],
    });
    const render = (headWork: object, baseWork: object) =>
      renderComment(report({}), report({}), { headWork, baseWork });
    const green = 'No new or increased warnings in comparable cases.';
    const body = render(work(1534, 4096), work(769, 1024));
    expect(body.startsWith(COMMENT_MARKER)).toBe(true);
    expect(body).toContain(
      [
        '### Editor reads',
        '',
        '1 target changed without a new or increased warning.',
        '',
        '- **type in a table cell** (512 paragraphs, 1 run per plain paragraph, input) · `store.blockScan.visits` peak 769 → 1534, target 1024 → 4096. Owner `store/block-scan.ts#scan`. Caller `packages/core/src/editor/cell.ts:7`.',
        '',
        'Reproduce with `bun run bench:actions --work`.',
        '',
      ].join('\n')
    );
    expect(body).not.toContain(green);
    const same = render(work(1534, 4096), work(769, 4096));
    expect(same).toContain(`### Editor reads\n\n${green}\n`);
    expect(same).not.toContain('bench:actions');
  });

  test('a fixture hash mismatch degrades to a head-only table', () => {
    const body = renderComment(report({ fixtureSha256: 'new' }), report({ fixtureSha256: 'old' }));
    expect(body).toContain('Baseline not comparable');
    expect(body).toContain('| Scenario | Median | p95 | Min | Max |');
    expect(body).not.toContain('| Base median |');
  });

  test('a missing base degrades to a head-only table', () => {
    const body = renderComment(report({}), undefined);
    expect(body).toContain('Baseline unavailable');
    expect(body.startsWith(COMMENT_MARKER)).toBe(true);
  });

  test('a scenario present only in the base still gets a row', () => {
    const base = report({});
    const head = report({});
    (head.scenarios as Array<{ name: string }>)[0]!.name = 'renamed-scenario';
    const body = renderComment(head, base);
    expect(body).toContain('| renamed-scenario | — |');
    expect(body).toContain('| steady-middle-text | 10.00 ms | — | n/a | — |');
  });
});

describe('interleaved-run aggregation', () => {
  const engine = (scenario: { total: { medianMs: number } }) => scenario.total;

  test('two runs aggregate to the mean of their medians', () => {
    const head = aggregateReports([report({ medianMs: 10 }), report({ medianMs: 12 })], engine);
    const body = renderComment(head, aggregateReports([report({ medianMs: 10 })], engine));
    expect(body).toContain('| steady-middle-text | 10.00 ms | 11.00 ms |');
    expect(body).toContain('How to read these tables');
  });

  test('a delta inside the same-side spread renders neutral, outside it colors', () => {
    // Head runs 10 and 14: mean 12, spread (14-10)/12 = 33%. The +20% delta vs a
    // base of 10 stays neutral because the head disagrees with itself by more.
    const noisy = aggregateReports([report({ medianMs: 10 }), report({ medianMs: 14 })], engine);
    const base = aggregateReports([report({ medianMs: 10 })], engine);
    const noisyBody = renderComment(noisy, base);
    expect(noisyBody).toContain('| ⚪ +20.0% |');
    // Steady runs 12 and 12: zero spread, same +20% delta now colors red.
    const steady = aggregateReports([report({ medianMs: 12 }), report({ medianMs: 12 })], engine);
    expect(renderComment(steady, base)).toContain('| 🔴 +20.0% |');
  });

  test('all-zero medians record no spread instead of a NaN that neutralizes everything', () => {
    const zeroHead = aggregateReports([report({ medianMs: 0 }), report({ medianMs: 0 })], engine);
    const base = aggregateReports([report({ medianMs: 10 })], engine);
    const body = renderComment(zeroHead, base);
    expect(body).toContain('🟢 -100.0%');
    expect(body).not.toContain('NaN');
  });

  test('a run with a different fixture hash is dropped from the aggregate', () => {
    const head = aggregateReports(
      [report({ medianMs: 10 }), report({ medianMs: 20, fixtureSha256: 'other' })],
      engine
    );
    expect(head.runCount).toBe(1);
    const body = renderComment(head, aggregateReports([report({ medianMs: 10 })], engine));
    expect(body).toContain('| steady-middle-text | 10.00 ms | 10.00 ms |');
  });
});

function uxReport(overrides: { fixtureSha256?: string; inputMedianMs?: number }) {
  const median = overrides.inputMedianMs ?? 40;
  return {
    schema: 1,
    fixture: 'synthetic-long-edit.docx',
    fixtureSha256: overrides.fixtureSha256 ?? 'abc123',
    environment: { browser: 'chromium', platform: 'linux' },
    config: { runs: 7, warmup: 2 },
    scenarios: [
      {
        name: 'editing-character',
        inputTask: {
          medianMs: median,
          p95Ms: median * 1.4,
          minMs: median * 0.8,
          maxMs: median * 2,
        },
        frame: { medianMs: median + 8, p95Ms: median + 20, minMs: median, maxMs: median * 2 },
      },
    ],
  };
}

describe('browser typing-latency section', () => {
  test('renders first, with deltas, and subtitles the engine table', () => {
    const body = renderComment(report({}), report({}), {
      headUx: uxReport({ inputMedianMs: 30 }),
      baseUx: uxReport({ inputMedianMs: 40 }),
    });
    expect(body).toContain('### Typing latency (browser)');
    expect(body).toContain('### Engine layout (headless)');
    expect(body.indexOf('Typing latency')).toBeLessThan(body.indexOf('Engine layout'));
    // FRAME medians lead the row (48 = base input 40 + 8, 38 = head input 30 + 8): the
    // input-task median pinned at the clock floor once typing buffered its work off the
    // input task, so a table led by it colored nothing.
    expect(body).toContain('| editing-character | 48.00 ms | 38.00 ms | 🟢 -20.8% |');
  });

  test('head-only browser report renders without deltas', () => {
    const body = renderComment(report({}), undefined, { headUx: uxReport({}) });
    expect(body).toContain('### Typing latency (browser)');
    expect(body).toContain('| editing-character | 48.00 ms |');
    expect(body).not.toContain('| Base frame | Head frame | Δ | Frame p95 | Input p95 |');
  });

  test('a browser fixture mismatch degrades that section to head-only', () => {
    const body = renderComment(report({}), report({}), {
      headUx: uxReport({ fixtureSha256: 'new' }),
      baseUx: uxReport({ fixtureSha256: 'old' }),
    });
    expect(body).toContain('Browser baseline not comparable');
  });

  test('no browser report keeps the original single-table layout', () => {
    const body = renderComment(report({}), report({}));
    expect(body).toContain('Browser work counters: not compared. No browser report was supplied.');
    expect(body).not.toContain('Typing latency');
    expect(body).not.toContain('Engine layout');
  });

  test('a scenario removed on head still shows its baseline row', () => {
    const base = uxReport({});
    const head = uxReport({});
    (head.scenarios as Array<{ name: string }>)[0]!.name = 'renamed-ux-scenario';
    const body = renderComment(report({}), report({}), { headUx: head, baseUx: base });
    expect(body).toContain('| editing-character | 48.00 ms | — | n/a | — | — |');
  });

  test('oversized reports stay under the GitHub comment cap with whole rows', () => {
    // Seeds 1 and 2 are the head, 3 and 4 the base. The counters fill every list.
    const count = (seed: number, item: number) => {
      if (item % 3 === 0) return seed < 3 ? 1 : 2; // changed
      if (item % 3 === 1) return seed; // unstable
      return seed < 3 ? 1 : undefined; // no baseline
    };
    const oversize = (target: { scenarios: unknown[] }, seed: number) =>
      // A report file has no undefined values.
      JSON.parse(
        JSON.stringify({
          ...target,
          scenarios: Array.from({ length: 300 }, (_, index) => ({
            ...(target.scenarios[0] as object),
            name: `scenario-${index}`,
            work: {
              ...Object.fromEntries(
                Array.from({ length: 21 }, (_, item) => [`counter${item}`, count(seed, item)])
              ),
              staleDiscards: seed,
            },
          })),
        })
      );
    const engine = (seed: number) =>
      oversize(report({}) as unknown as { scenarios: unknown[] }, seed);
    const browser = (seed: number) => oversize(uxReport({}), seed);
    const total = (scenario: { total: { medianMs: number } }) => scenario.total;
    const frame = (scenario: { frame: { medianMs: number } }) => scenario.frame;
    const body = renderComment(
      aggregateReports([engine(1), engine(2)], total),
      aggregateReports([engine(3), engine(4)], total),
      {
        headUx: aggregateReports([browser(1), browser(2)], frame),
        baseUx: aggregateReports([browser(3), browser(4)], frame),
      }
    );
    expect(body.length).toBeLessThan(65_536);
    // Two timing tables, seven counter lists, and two round tables each say what they left out.
    expect(body.match(/The workflow artifact has \d+ more rows\./g)).toHaveLength(11);
    expect(body.match(/<details>/g)).toHaveLength(3);
    expect(body.match(/<\/details>/g)).toHaveLength(3);
    for (const line of body.split('\n').filter((text) => text.startsWith('|')))
      expect(line.endsWith('|')).toBe(true);
  });
});

type Work = Record<string, unknown>;
type Scenario = Work & { name: string; work?: Work };
type Round = { scenarios: Scenario[] } & Record<string, unknown>;
type Side = 'head' | 'base' | 'headUx' | 'baseUx';
type Rounds = Record<Side, Round[]>;

const ENGINE_NAMES = ['steady-middle-text', 'forced-early-reflow', 'enter-split-middle'];
const BROWSER_NAMES = ['521pp-editing-character', 'editing-character', 'tracked-suggesting-wrap'];

function engineRound(round: number): Round {
  const [template] = report({ medianMs: 10 + round / 10 }).scenarios as Scenario[];
  return {
    ...report({}),
    fixture: '/home/runner/work/private/fixture.docx',
    config: { runs: 3, warmup: 2, measurer: 'fixed(6px,14px)' },
    scenarios: ENGINE_NAMES.map((name, index) => ({
      ...structuredClone(template!),
      name,
      target: { paragraphIndex: 100 + index, paragraphId: `p-${index}` },
    })),
  };
}

function browserRound(round: number): Round {
  const stage = timing(20 + round / 10);
  const scenario = (name: string): Scenario => ({
    name,
    mode: name.includes('suggesting') ? 'suggest' : 'edit',
    textLength: name.endsWith('wrap') ? 100 : 1,
    inputTask: timing(0.1),
    frame: stage,
    // The browser does not record every input event.
    eventDuration: round % 2 ? null : stage,
    eventDelay: null,
    layout: timing(3 + round / 10),
    paint: timing(2),
    selection: timing(1),
    work: {
      placed: 11,
      total: 6540,
      reusedPages: 516,
      fullPasses: 1,
      // Scheduling decides these two, so correct rounds disagree.
      staleDiscards: round,
      cancelledRuns: round * 2,
    },
  });
  return {
    ...uxReport({}),
    config: { runs: 5, warmup: 2 },
    // The open row carries placeholder counters.
    scenarios: [
      ...BROWSER_NAMES.map(scenario),
      { ...scenario('huge-open-to-ready'), work: { placed: round, total: 4250 } },
    ],
  };
}

/** The workflow order: H B B H H B B H for the engine, H B B H for the browser. */
function interleaved(engineRounds = 4, browserRounds = 2): Rounds {
  const sides = (total: number, make: (round: number) => Round) => {
    const head: Round[] = [];
    const base: Round[] = [];
    for (let round = 0; round < total * 2; round += 1)
      (round % 4 === 0 || round % 4 === 3 ? head : base).push(make(round));
    return { head, base };
  };
  const engine = sides(engineRounds, engineRound);
  const browser = sides(browserRounds, browserRound);
  return { ...engine, headUx: browser.head, baseUx: browser.base };
}

function renderRounds(rounds: Rounds): string {
  const total = (scenario: { total: { medianMs: number } }) => scenario.total;
  const frame = (scenario: { frame: { medianMs: number } }) => scenario.frame;
  const side = (runs: Round[], primary: unknown) =>
    runs.length > 0 ? aggregateReports(runs, primary as never) : undefined;
  return renderComment(side(rounds.head, total), side(rounds.base, total), {
    headUx: side(rounds.headUx, frame),
    baseUx: side(rounds.baseUx, frame),
  });
}

const ENGINE_GREEN = '\nEngine work counters: unchanged.';
const BROWSER_GREEN = '\nBrowser work counters: unchanged.';

/** The visible sections, without the collapsed tables that list every value. */
function summaryOf(body: string): string {
  return body.replace(/<details>[\s\S]*?<\/details>/g, '');
}

describe('work counters across rounds', () => {
  for (const [engineRounds, browserRounds] of [
    [1, 1],
    [2, 2],
    [4, 2],
    [12, 2],
  ] as const) {
    test(`${engineRounds} engine and ${browserRounds} browser rounds per side agree`, () => {
      const body = renderRounds(interleaved(engineRounds, browserRounds));
      const plural = (total: number, side: string) =>
        `${total} ${side} round${total === 1 ? '' : 's'}`;
      expect(body).toContain(
        `${ENGINE_GREEN} 30 comparable counters in 3 scenarios equal across ${plural(engineRounds, 'base')} and ${plural(engineRounds, 'head')}.`
      );
      // Variable counters and the placeholder row neither block nor inflate the result.
      expect(body).toContain(`${BROWSER_GREEN} 12 comparable counters in 3 scenarios equal across`);
      expect(body).not.toContain('incomplete');
      expect(body).not.toContain('No baseline yet');
    });
  }

  test('an unequal number of supplied rounds is stated', () => {
    const rounds = interleaved();
    rounds.base.pop();
    const body = renderRounds(rounds);
    expect(body).toContain('equal across 3 base rounds and 4 head rounds.');
    expect(body).toContain('Engine round counts differ: 3 base, 4 head. Check the workflow log');
    expect(body).not.toContain('Browser round counts differ');
    expect(renderRounds(interleaved())).not.toContain('round counts differ');
  });

  // Each mutation breaks one round of one side, wherever that round is.
  const mutations: Record<string, (round: Round) => void> = {
    'a different count': (round) => void (round.scenarios[1]!.work!.placed = 999),
    'a missing counter': (round) => void delete round.scenarios[1]!.work!.placed,
    'a null counter': (round) => void (round.scenarios[1]!.work!.placed = null),
    'a text counter': (round) => void (round.scenarios[1]!.work!.placed = '13'),
    'a fractional counter': (round) => void (round.scenarios[1]!.work!.placed = 13.5),
    'no work': (round) => void delete round.scenarios[1]!.work,
    'empty work': (round) => void (round.scenarios[1]!.work = {}),
    'a missing scenario': (round) => void round.scenarios.splice(1, 1),
    'another fixture': (round) => void (round.fixtureSha256 = 'other'),
  };
  for (const side of ['head', 'base', 'headUx', 'baseUx'] as const) {
    for (const [title, mutate] of Object.entries(mutations)) {
      test(`${title} in any one ${side} round blocks "unchanged"`, () => {
        const total = interleaved()[side].length;
        for (let index = 0; index < total; index += 1) {
          const rounds = interleaved();
          mutate(rounds[side][index]!);
          const body = renderRounds(rounds);
          const browser = side.endsWith('Ux');
          expect(body).not.toContain(browser ? BROWSER_GREEN : ENGINE_GREEN);
          // The other benchmark keeps its own result.
          expect(body).toContain(browser ? ENGINE_GREEN : BROWSER_GREEN);
        }
      });
    }
  }

  test('a later round that differs shows every value in order', () => {
    const rounds = interleaved();
    rounds.head[2]!.scenarios[0]!.work!.placed = 99;
    delete rounds.head[3]!.scenarios[0]!.work!.placed;
    const body = renderRounds(rounds);
    expect(body).toContain('**Engine work counters incomplete**');
    expect(body).toContain(
      '- **steady-middle-text**\n  - `placed`: base 13 ×4; head 13 ×2, 99, missing'
    );
    expect(body).toContain(
      'Engine work counters: 29 comparable counters in 3 scenarios equal across'
    );
  });

  test('a stable change is a delta, with no gap beside it', () => {
    const rounds = interleaved();
    for (const round of rounds.head) round.scenarios[0]!.work!.placed = 14;
    for (const round of rounds.headUx) round.scenarios[0]!.work!.reusedPages = 500;
    const body = renderRounds(rounds);
    expect(body).toContain('**Engine work counters changed**');
    expect(body).toContain('- **steady-middle-text**\n  - `placed`: 13 → 14');
    expect(body).toContain('**Browser work counters changed**');
    expect(body).toContain('- **521pp-editing-character**\n  - `reusedPages`: 516 → 500');
    expect(body).not.toContain('incomplete');
    expect(body).not.toContain(ENGINE_GREEN);
    expect(body).not.toContain(BROWSER_GREEN);
    expect(body).toContain(
      '\nEngine work counters: 29 comparable counters in 3 scenarios equal across'
    );
  });

  test('a change stays visible when one round misses the counter', () => {
    const rounds = interleaved();
    for (const round of rounds.head) round.scenarios[0]!.work!.placed = 14;
    delete rounds.head[1]!.scenarios[0]!.work!.placed;
    const body = renderRounds(rounds);
    expect(body).toContain('  - `placed`: 13 → 14');
    expect(body).toContain('  - `placed`: base 13 ×4; head 14, missing, 14 ×2');
  });

  test('a counter that the head no longer records is a gap', () => {
    const rounds = interleaved();
    for (const round of rounds.head) delete round.scenarios[0]!.work!.cache;
    const body = renderRounds(rounds);
    expect(body).toContain('  - `cache.misses`: base 3213 ×4; head missing ×4');
  });

  test('a new counter and a new scenario have no baseline, and are not gaps', () => {
    const rounds = interleaved();
    for (const round of rounds.head) {
      round.scenarios[0]!.work!.probes = 3;
      round.scenarios.push({ ...structuredClone(round.scenarios[0]!), name: 'fresh-scenario' });
    }
    const body = renderRounds(rounds);
    expect(body).toContain(`${ENGINE_GREEN} 30 comparable counters in 3 scenarios`);
    expect(body).toContain(
      'No baseline yet:\n\n- **steady-middle-text** `probes`\n- **fresh-scenario** (new scenario)\n'
    );
    expect(body).not.toContain('incomplete');
  });

  test('a new scenario must still agree with itself', () => {
    const rounds = interleaved();
    for (const [index, round] of rounds.head.entries()) {
      const fresh = structuredClone(round.scenarios[0]!);
      fresh.work!.placed = index;
      round.scenarios.push({ ...fresh, name: 'fresh-scenario' });
    }
    const body = renderRounds(rounds);
    expect(body).toContain('- **fresh-scenario**\n  - `placed`: head 0, 1, 2, 3');
    expect(body).not.toContain(ENGINE_GREEN);
  });

  test('a scenario that only a later round recorded keeps its row', () => {
    const rounds = interleaved();
    rounds.head[0]!.scenarios.shift();
    const body = renderRounds(rounds);
    expect(body).toContain('- **steady-middle-text**\n  - present in 3 of 4 head rounds');
    expect(body).toMatch(/\| steady-middle-text \| 10\.\d\d ms \| 10\.\d\d ms \|/);
  });

  test('counters of a scenario that one round lacks do not count as equal', () => {
    const rounds = interleaved();
    rounds.head[1]!.scenarios.shift();
    const body = renderRounds(rounds);
    expect(body).toContain('- **steady-middle-text**\n  - present in 3 of 4 head rounds');
    expect(body).toContain('Engine work counters: 20 comparable counters in 2 scenarios equal');
  });

  test('a new counter must agree with itself before it only lacks a baseline', () => {
    const rounds = interleaved();
    for (const [index, round] of rounds.head.entries()) round.scenarios[0]!.work!.probes = index;
    const body = renderRounds(rounds);
    expect(body).toContain('  - `probes`: base missing ×4; head 0, 1, 2, 3');
    expect(body).not.toContain('No baseline yet');
    expect(body).not.toContain(ENGINE_GREEN);
  });

  test('a negative count is invalid, even when every round agrees', () => {
    const rounds = interleaved();
    for (const round of [...rounds.head, ...rounds.base]) round.scenarios[0]!.work!.placed = -1;
    const body = renderRounds(rounds);
    expect(body).toContain('  - `placed`: base invalid ×4; head invalid ×4');
    expect(body).not.toContain(ENGINE_GREEN);
  });

  test('no shared scenario or counter is "not compared"', () => {
    const renamed = interleaved();
    for (const round of renamed.head)
      for (const scenario of round.scenarios) scenario.name = `new-${scenario.name}`;
    const body = renderRounds(renamed);
    expect(body).toContain('Engine work counters: not compared. No counter has a complete pair.');
    expect(body).toContain('- **steady-middle-text**\n  - present in 0 of 4 head rounds');

    for (const [sides, reason] of [
      [['head', 'base'], 'No round has work counters.'],
      [['head'], 'No head round has work counters.'],
      [['base'], 'No base round has work counters.'],
    ] as const) {
      const rounds = interleaved();
      for (const side of sides)
        for (const round of rounds[side])
          for (const scenario of round.scenarios) delete scenario.work;
      const text = renderRounds(rounds);
      expect(text).toContain(`\nEngine work counters: not compared. ${reason}`);
      expect(text).not.toContain(ENGINE_GREEN);
    }
  });

  test('a different fixture is not compared, but the head must agree with itself', () => {
    const rounds = interleaved();
    for (const round of [...rounds.head, ...rounds.headUx]) round.fixtureSha256 = 'new';
    rounds.head[3]!.scenarios[0]!.work!.placed = 14;
    const body = renderRounds(rounds);
    expect(body).toContain(
      '\nEngine work counters: not compared. The base and head fixtures differ.'
    );
    expect(body).toContain(
      '\nBrowser work counters: not compared. The base and head fixtures differ.'
    );
    expect(body).toContain('  - `placed`: head 13 ×3, 14');
    expect(body).toContain('Do not compare the two columns.');
  });

  test('one round with another fixture is counted as excluded', () => {
    const rounds = interleaved();
    rounds.head[1]!.fixtureSha256 = 'other';
    const body = renderRounds(rounds);
    expect(body).toContain('- 1 head round excluded: different fixture');
    expect(body).toContain('equal across 4 base rounds and 3 head rounds.');
  });

  test('counters from different edits are neither changed nor unchanged', () => {
    const rounds = interleaved();
    for (const round of rounds.head) {
      round.scenarios[0]!.target = { paragraphIndex: 7 };
      round.scenarios[0]!.work!.placed = 99;
    }
    for (const round of rounds.headUx) {
      round.scenarios[0]!.textLength = 2;
      round.scenarios[0]!.mode = 'suggest';
    }
    const body = renderRounds(rounds);
    const note = 'counters not compared: the rounds measure different edits';
    expect(body).toContain(`- **steady-middle-text**\n  - ${note} (\`target.paragraphIndex\`)`);
    expect(body).toContain(`- **521pp-editing-character**\n  - ${note} (\`mode\`, \`textLength\`)`);
    expect(body).not.toContain('work counters changed');
    expect(body).not.toContain('13 → 99');
    expect(body).not.toContain(ENGINE_GREEN);
    expect(body).not.toContain(BROWSER_GREEN);
    expect(body).toContain('Engine work counters: 20 comparable counters in 2 scenarios');
    // An older baseline without the field is not a different edit.
    const older = interleaved();
    for (const round of older.base) for (const scenario of round.scenarios) delete scenario.target;
    expect(renderRounds(older)).toContain(ENGINE_GREEN);
  });

  test('"unchanged" names the scheduling counters that it does not cover', () => {
    const line = renderRounds(interleaved())
      .split('\n')
      .filter((text) => text.includes('unchanged.'));
    expect(line).toHaveLength(2);
    expect(line[0]).toEndWith(
      'Not covered, because they depend on scheduling: `staleDiscards`, `cancelledRuns`.'
    );
    expect(line[1]).not.toContain('Not covered');
  });

  test('scheduling counters that no longer overlap are listed as advisory', () => {
    for (const [side, text] of [
      ['headUx', 'base 1, 2; head 50 ×2'],
      ['baseUx', 'base 50 ×2; head 0, 3'],
    ] as const) {
      const rounds = interleaved();
      for (const round of rounds[side]) round.scenarios[0]!.work!.staleDiscards = 50;
      const body = renderRounds(rounds);
      expect(body).toContain('**Browser scheduling counters differ** (advisory');
      expect(body).toContain(`- **521pp-editing-character** \`staleDiscards\`: ${text}`);
      expect(summaryOf(body)).not.toContain('- **521pp-editing-character** `cancelledRuns`');
      expect(body).not.toContain(BROWSER_GREEN);
      expect(body).not.toContain('incomplete');
    }
  });

  test('a scheduling counter that disappears is still a gap', () => {
    const rounds = interleaved();
    delete rounds.headUx[1]!.scenarios[0]!.work!.staleDiscards;
    const body = renderRounds(rounds);
    expect(body).toContain('  - `staleDiscards`: base 1, 2; head 0, missing');
    expect(body).not.toContain(BROWSER_GREEN);
  });

  test('the round tables show every round and browser stage, and only numbers', () => {
    const body = renderRounds(interleaved());
    // Engine rounds 0, 3, 4, 7 are the head; 1, 2, 5, 6 are the base.
    expect(body).toContain(
      '| steady-middle-text | total | 10.10/12.12, 10.20/12.24, 10.50/12.60, 10.60/12.72 | 10.00/12.00, 10.30/12.36, 10.40/12.48, 10.70/12.84 |'
    );
    for (const stage of ['inputTask', 'frame', 'layout', 'paint', 'selection', 'eventDuration'])
      expect(body).toContain(`| 521pp-editing-character | ${stage} |`);
    expect(body).toContain('| eventDuration | missing, 20.20/24.24 | 20.00/24.00, missing |');
    expect(body).not.toContain('| eventDelay |');
    expect(body).toContain('| 521pp-editing-character | `staleDiscards` | 1, 2 | 0, 3 |');
    expect(body).toContain('| huge-open-to-ready | frame |');
    for (const placeholder of ['layout', '`placed`'])
      expect(body).not.toContain(`| huge-open-to-ready | ${placeholder} |`);
    expect(body).toContain('Configured samples per round: base 3 ×4; head 3 ×4.');
    expect(body).not.toContain('/home/');
    expect(body).not.toContain('```');
    expect(summaryOf(body)).not.toContain('`staleDiscards`:');
  });

  test('rounds that read paint and selection at different moments say so', () => {
    type Marker = string | undefined;
    const read = (rounds: Round[], markers: Marker[]) =>
      rounds.map((round, index) => ({
        ...round,
        config: { runs: 5, warmup: 2, engineTimings: markers[index % markers.length] },
      }));
    const render = (head: Marker | Marker[], base: Marker | Marker[]) => {
      const rounds = interleaved();
      return renderRounds({
        ...rounds,
        headUx: read(rounds.headUx, [head].flat()),
        baseUx: read(rounds.baseUx, [base].flat()),
      });
    };
    const warning = 'Some rounds read paint and selection at the measured frame.';
    // An older base has no marker: only these two durations stop being comparable.
    const mixed = render('frame', undefined);
    expect(mixed.split(warning)).toHaveLength(2);
    expect(mixed.indexOf('Browser rounds')).toBeLessThan(mixed.indexOf(warning));
    expect(mixed).toContain(BROWSER_GREEN);
    // The background pages alone do not change `layout`, so the warning does not name it.
    const block = mixed.slice(
      mixed.indexOf(warning),
      mixed.indexOf('Configured samples', mixed.indexOf(warning))
    );
    expect(block).not.toContain('layout');
    for (const stage of ['layout', 'paint', 'selection'])
      expect(mixed).toContain(`| 521pp-editing-character | ${stage} |`);
    expect(render(undefined, 'frame')).toContain(warning);
    // One side can disagree with itself. An unknown marker says nothing about the moment.
    expect(render(['frame', undefined], 'frame')).toContain(warning);
    expect(render('frame', 'later')).toContain(warning);

    // Nothing else in the comment changes when the rounds agree.
    expect(render('frame', 'frame')).not.toContain(warning);
    expect(render(undefined, undefined)).toBe(render('frame', 'frame'));
  });

  test('report text cannot add markup, paths, or table cells', () => {
    const rounds = interleaved();
    const hostile = ['</details>|<img src=x>\n```', '/home/me/secret', 'www.example.com'];
    for (const side of ['head', 'base', 'headUx', 'baseUx'] as const)
      for (const [index, round] of rounds[side].entries()) {
        for (const [item, name] of hostile.entries()) {
          round.scenarios[item]!.name = name;
          round.scenarios[item]!.work![name] = index;
        }
        round.environment = { runtime: hostile[0] };
      }
    const body = renderRounds(rounds);
    for (const text of ['<img', '/home/', '```']) expect(body).not.toContain(text);
    // Inside a code span, a dotted counter name cannot become a link.
    expect(body).not.toMatch(/[^`]www\./);
    expect(body).toContain('(unsupported scenario name)');
    expect(body).toContain('(unsupported counter name)');
    expect(body.match(/<\/details>/g)).toHaveLength(3);
  });
});

describe('command line', () => {
  const FLAGS = { head: '--head', base: '--base', headUx: '--head-ux', baseUx: '--base-ux' };
  type Input = Record<Side, (Round | string)[]>;

  /** Write each round to a file, run the script as the workflow does, and return its comment. */
  function run(input: Input) {
    const dir = mkdtempSync(join(tmpdir(), 'bench-comment-'));
    try {
      const args: string[] = [];
      for (const side of Object.keys(FLAGS) as Side[])
        for (const [index, round] of input[side].entries()) {
          const path = join(dir, `${side}-${index + 1}.json`);
          writeFileSync(path, typeof round === 'string' ? round : JSON.stringify(round));
          args.push(FLAGS[side], path);
        }
      const out = join(dir, 'comment.md');
      const { exitCode, stderr } = Bun.spawnSync({
        cmd: [
          process.execPath,
          join(import.meta.dir, 'edit-bench-comment.mjs'),
          ...args,
          '--out',
          out,
        ],
        stderr: 'pipe',
      });
      return {
        exitCode,
        stderr: stderr.toString(),
        body: existsSync(out) ? readFileSync(out, 'utf8') : undefined,
      };
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }

  function render(input: Input): string {
    const { exitCode, stderr, body } = run(input);
    expect(exitCode, stderr).toBe(0);
    expect(body!.startsWith(COMMENT_MARKER)).toBe(true);
    return body!;
  }

  const input = (): Input => interleaved(2);

  /** Three ways a supplied report cannot be used. */
  const broken: Record<string, (round: Round) => Round | string> = {
    'cut off': (round) => JSON.stringify(round).slice(0, 200),
    'missing its timing field': (round) => ({
      ...round,
      scenarios: round.scenarios.map(({ inputTask: _input, total: _total, ...rest }) => rest),
    }),
    'repeating a scenario': (round) => ({
      ...round,
      scenarios: [...round.scenarios, round.scenarios[0]!],
    }),
  };

  test('complete reports are unchanged for both benchmarks', () => {
    const body = render(input());
    expect(body).toContain(ENGINE_GREEN);
    expect(body).toContain(BROWSER_GREEN);
    expect(body).not.toContain('excluded');
  });

  for (const [title, damage] of Object.entries(broken)) {
    test(`one round ${title} is reported as excluded`, () => {
      const rounds = input();
      for (const side of Object.keys(FLAGS) as Side[])
        rounds[side][1] = damage(rounds[side][1] as Round);
      const body = render(rounds);
      expect(body.match(/- 1 base round excluded: unreadable report/g)).toHaveLength(2);
      expect(body.match(/- 1 head round excluded: unreadable report/g)).toHaveLength(2);
      expect(body).not.toContain('unchanged.');

      // The exclusion already explains the round, so the counts are not flagged again.
      const oneSide = input();
      oneSide.base[1] = damage(oneSide.base[1] as Round);
      const partial = render(oneSide);
      expect(partial).toContain('equal across 1 base round and 2 head rounds.');
      expect(partial).not.toContain('round counts differ');
    });

    test(`every head browser round ${title} leaves a notice, not a clean comment`, () => {
      const rounds = input();
      rounds.headUx = rounds.headUx.map((round) => damage(round as Round));
      const body = render(rounds);
      expect(body).toContain('### Typing latency (browser)');
      expect(body).toContain(
        '\nBrowser work counters: not compared. 2 head rounds excluded: unreadable report.\n'
      );
      expect(body).not.toContain(BROWSER_GREEN);
      expect(body).toContain(ENGINE_GREEN);
      // The baseline numbers that were read stay available.
      expect(body).toContain('| Scenario | Measurement | Base rounds |\n');
    });

    test(`every baseline round ${title} is unusable, not unavailable`, () => {
      const rounds = input();
      rounds.base = rounds.base.map((round) => damage(round as Round));
      rounds.baseUx = rounds.baseUx.map((round) => damage(round as Round));
      const body = render(rounds);
      const reason = '2 base rounds excluded: unreadable report';
      expect(body).toContain(`> Baseline unusable (${reason}) — head-only numbers.`);
      expect(body).toContain(`> Browser baseline unusable (${reason}) — head-only numbers.`);
      expect(body).toContain(`\nEngine work counters: not compared. ${reason}.`);
      expect(body).toContain(`\nBrowser work counters: not compared. ${reason}.`);
      expect(body).not.toContain('no comparable merge-base run');
    });

    test(`every head engine round ${title} stops the script`, () => {
      const rounds = input();
      rounds.head = rounds.head.map((round) => damage(round as Round));
      const { exitCode, stderr, body } = run(rounds);
      expect(exitCode).not.toBe(0);
      expect(stderr).toContain('no readable --head report');
      expect(body).toBeUndefined();
    });
  }

  test('a side that nobody supplied is not reported as excluded', () => {
    const noBrowser = render({ ...input(), headUx: [], baseUx: [] });
    expect(noBrowser).toContain(
      '\nBrowser work counters: not compared. No browser report was supplied.\n'
    );
    const noHead = render({ ...input(), headUx: [] });
    expect(noHead).toContain('### Typing latency (browser)');
    expect(noHead).toContain(
      '\nBrowser work counters: not compared. No head report was supplied.\n'
    );
    const noBase = render({ ...input(), base: [], baseUx: [] });
    expect(noBase).toContain('> Baseline unavailable (no comparable merge-base run)');
    expect(noBase).toContain('> Browser baseline unavailable (no comparable merge-base run)');
    expect(noBase).toContain('\nEngine work counters: not compared. No base report was supplied.');
    for (const body of [noBrowser, noHead, noBase]) {
      expect(body).not.toContain('excluded');
      expect(body).not.toContain(BROWSER_GREEN);
    }
  });

  test('an unreadable head and an absent baseline each keep their own reason', () => {
    const body = render({ ...input(), headUx: ['{'], baseUx: [] });
    expect(body).toContain(
      '\nBrowser work counters: not compared. 1 head round excluded: unreadable report. No base report was supplied.\n'
    );
    const both = render({ ...input(), headUx: ['{'], baseUx: ['{', '{'] });
    expect(both).toContain(
      '\nBrowser work counters: not compared. 1 head round excluded: unreadable report. 2 base rounds excluded: unreadable report.\n'
    );
    expect(both).not.toContain('<summary>Browser rounds</summary>');
  });

  test('a baseline file that the workflow removed is flagged by the round count', () => {
    const rounds = input();
    rounds.base.pop();
    rounds.baseUx.pop();
    const body = render(rounds);
    expect(body).toContain('Engine round counts differ: 1 base, 2 head.');
    expect(body).toContain('Browser round counts differ: 1 base, 2 head.');
  });
});
