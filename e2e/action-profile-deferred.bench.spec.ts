import { expect, test } from '@playwright/test';
import { bodyCompositionFixture } from './empty-line-composition-fixture.ts';
import { loadHarness } from './edit-browser-bench-harness.ts';
import { pair } from './action-profile-pair.ts';
import { visibleTiming } from '../scripts/bench/action-timing.ts';

// ECMA-376 Part 1: split w:p (CT_P, §17.3.1.22) and insert into the next
// w:r (CT_R, §17.3.2.25). Check the w:t (CT_Text, §17.3.3.31) on both sides.
for (const split of ['q', 'ArrowRight'] as const) {
  test(split + ' arrives before the split layout finishes', async ({ page }) => {
    const body = bodyCompositionFixture(
      '<w:p><w:r><w:t>SplitHere please now</w:t></w:r></w:p>' +
        '<w:p><w:r><w:t>Filler</w:t></w:r></w:p>'.repeat(4096)
    );
    await page.route('**/deferred-split.docx', (route) => route.fulfill({ body }));
    await loadHarness(page, async () => {}, false, 'deferred-split.docx');
    try {
      const { samples } = await pair(page, { split });
      const passes = await page.evaluate(() => window.__ACTION_LAYOUT_PROBE__!.finish());
      const report = visibleTiming(samples);
      const scenario = split === 'q' ? 'split-type' : 'split-move';
      process.stdout.write(JSON.stringify({ scenario, ...report, passes }) + '\n');
      expect(report.overlappingInputs).toBe(1);
      expect(samples[0]!.pendingAtFrame).toBe(true);
      expect(passes[0]).toMatchObject({ sequence: 1, preview: true });
      expect(passes[0]!.foregroundSteps).toBeGreaterThan(0);
      if (split === 'q') {
        expect(passes[0]!.outcome).toBe('superseded');
        expect(passes.some((pass) => pass.sequence === 2)).toBe(true);
      } else {
        expect(passes[0]!.outcome).toBe('published');
        expect(passes[0]!.deferredSteps).toBeGreaterThan(0);
      }
      if (process.env.ACTION_CONTROLLED === '1') expect(report.breaches).toEqual([]);
      expect(await page.pageErrors()).toEqual([]);
    } finally {
      await page.evaluate(() => window.__ACTION_LAYOUT_PROBE__!.dispose());
    }
  });
}
