import { expect, test } from 'bun:test';
import { actionAttribution, duplicates } from './action-attribution.ts';
import { pageAdvisories, pageOwner, pageRow } from './action-report.ts';

test('read limits distinguish duplicate builds from shared hits and independent modes', () => {
  const action = actionAttribution();
  const root = { text: 'private fixture' };
  const key = [root, 'private query', false];
  action.record('binding.search', key, { built: true, source: 'first', visits: 8 });
  action.record('binding.search', key, { built: false, source: 'second' });
  action.record('binding.search', [root, 'private query', true], { built: true, visits: 8 });
  action.record('binding.search', [{ ...root }, 'private query', false], {
    built: true,
    visits: 8,
  });
  const groups = action.finish();
  expect(groups).toHaveLength(3);
  expect(groups[0]).toMatchObject({
    calls: 2,
    builds: 1,
    visits: 8,
    callers: { first: 1, second: 1 },
  });
  expect(duplicates(groups)).toEqual([]);
  expect(JSON.stringify(groups)).not.toContain('private');
});

test('read limits keep overlapping actions separate and group both callers across phases', () => {
  const root = {};
  const first = actionAttribution(),
    next = actionAttribution();
  first.record('editor.order', [root], {
    built: true,
    source: 'first',
    copied: 8,
    phase: 'preview',
  });
  next.record('editor.order', [root], { built: true, copied: 8 });
  first.record('editor.order', [root], {
    built: true,
    source: 'second',
    copied: 8,
    phase: 'deferred',
  });
  first.record('editor.order', [root], {
    built: true,
    source: 'second',
    copied: 8,
    phase: 'commit',
  });
  expect(duplicates(next.finish())).toEqual([]);
  const warnings = duplicates(first.finish());
  expect(warnings).toHaveLength(1);
  for (const detail of [
    'first',
    'second',
    '3 builds',
    '24 copied',
    'preview/deferred/commit',
    'storyParagraphOrder',
  ])
    expect(warnings[0]).toContain(detail);
  expect(() => first.record('editor.order', [root], { built: false })).toThrow('completion');
});

test('read limits separate required rebuilds and reject invalid or incomplete samples', () => {
  const action = actionAttribution(),
    root = {};
  action.record('binding.search', [root], { built: true });
  for (const boundary of ['validation', 'invalidation', 'eviction'] as const) {
    action.record('binding.search', [root], { built: true, boundary, visits: 8 });
    action.record('binding.search', [root], { built: false });
  }
  const groups = action.finish();
  expect(groups.map((g) => g.boundary)).toEqual([
    undefined,
    'validation',
    'invalidation',
    'eviction',
  ]);
  expect(duplicates(groups)).toEqual([]);
  const capped = actionAttribution(1);
  for (let i = 0; i < 10; ++i) capped.record('editor.order', [root], { built: true });
  expect(() => capped.finish()).toThrow('Incomplete');
  const cancelled = actionAttribution();
  expect(() => cancelled.record('editor.order', [root], { built: true, visits: NaN })).toThrow(
    'Invalid'
  );
  cancelled.cancel();
  expect(() => cancelled.finish()).toThrow('closed');
});

test('read limits show every page action above its target, whichever actions improve', () => {
  const actions = [
    'programmatic caret',
    'one selection listener',
    'two selection listeners',
    'Shift ArrowLeft',
    'Shift ArrowRight',
    'ArrowDown',
    'ArrowUp',
    'paragraph text',
  ];
  // Each subset leaves some actions above target. The others stop exactly at it.
  for (let subset = 0; subset < 2 ** actions.length; subset++) {
    const expected = new Map<string, string[]>();
    const rows = actions.map((action, i) => {
      const above = (subset & (1 << i)) !== 0;
      const limit = i % 3;
      const peak = above ? limit + 1 + i : limit;
      if (above) {
        const counter = pageOwner(action) + '.otherPageVisits';
        expected.set(counter, [...(expected.get(counter) ?? []), `${action} ${peak}/${limit}`]);
      }
      return { ...pageRow(action, 1024, peak, [])!, limit };
    });
    const shown = pageAdvisories(rows, 128).map((line) => {
      const [counter, , work] = line.split(' · ');
      return [
        counter!.replace('[advisory] ', ''),
        work!.replace('actual/target: ', '').split(', '),
      ] as const;
    });
    expect(shown).toEqual([...expected]);
  }
});

test('read limits list each page caller once and give the owner and a rerun command', () => {
  const site = (line: number) => 'packages/core/src/layout/selection-rects.ts:' + line;
  const rows = [
    pageRow('Shift ArrowLeft', 1024, 127, [site(1)])!,
    pageRow('Shift End', 1024, 254, [site(1), site(2)])!,
    pageRow('total pages', 1024, 3, ['no source location'])!,
  ];
  const rerun = "bun run check:reads -t 'keyboard read limits with 128 pages'";
  expect(pageAdvisories(rows, 128)).toEqual([
    '[advisory] layout.range.otherPageVisits · 128 pages · ' +
      'actual/target: Shift ArrowLeft 127/0, Shift End 254/0 · ' +
      `from ${site(1)}, ${site(2)} · owner ${rows[0]!.owner} · ${rerun}`,
    '[advisory] editor.count.otherPageVisits · 128 pages · actual/target: total pages 3/0 · ' +
      `owner ${rows[2]!.owner} · ${rerun}`,
  ]);
});
