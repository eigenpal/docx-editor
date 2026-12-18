import type { Page } from '@playwright/test';
import type { ActionSample } from '../scripts/bench/action-timing.ts';
import { twoFrames } from './edit-browser-bench-harness.ts';

type Pair =
  { keys: string; delay?: 'first' | 'next'; warmup?: boolean } | { split: 'ArrowRight' | 'q' };

export async function pair(page: Page, scenario: Pair) {
  const split = 'split' in scenario;
  const target = await page.evaluate(
    (split) =>
      window.__DOCX_EDITOR_E2E__!.prepareEditBenchmark(split ? 0 : 0.5, 'edit', split ? 0.25 : 0),
    split
  );
  if (!target || target.pageCount < 100 || (split && !target.offset))
    throw new Error('Missing generated benchmark target');
  await twoFrames(page);
  const keys = split ? ['Enter', scenario.split] : [...scenario.keys];
  // Each listener and its scheduled callbacks belong to one pair. Keep the
  // document and positions here. Only return timings and work counts.
  const probe = await page.evaluateHandle(
    ({ id, offset, keys, scenario }) => {
      const split = 'split' in scenario;
      const trace = !split && scenario.warmup ? undefined : window.__ACTION_LAYOUT_PROBE__;
      const editor = window.__DOCX_EDITOR_E2E__!;
      const original = editor.benchmarkParagraphModelText(id);
      if (!original) throw new Error('Missing original paragraph');
      const left = original.slice(0, offset);
      const right = original.slice(offset);
      const pending = () => !!document.querySelector('[data-docx-layout-pending]');
      const samples: ActionSample[] = [];
      const controller = new AbortController();
      let start = 0,
        frame = 0,
        timer = 0;
      let selectedId = split ? undefined : id;
      let firstCaret: number | undefined;
      function correct(index: number, final = false) {
        const selection = editor.benchmarkSelection();
        if (!selection) return false;
        const paragraphId = selection.head.paragraphId;
        if ((split && paragraphId === id) || (selectedId && paragraphId !== selectedId))
          return false;
        const prefix = split
          ? index && scenario.split === 'q'
            ? 'q'
            : ''
          : keys.slice(0, index + 1).join('');
        const caret = split ? index : prefix.length;
        if (
          selection.anchor.paragraphId !== paragraphId ||
          selection.head.offset !== caret ||
          selection.anchor.offset !== caret
        )
          return false;
        const expected = prefix + right;
        if (
          editor.benchmarkParagraphModelText(paragraphId) !== expected ||
          ((split || final) && editor.benchmarkParagraphText(paragraphId) !== expected) ||
          (split &&
            (editor.benchmarkParagraphModelText(id) !== left ||
              editor.benchmarkParagraphText(id) !== left))
        )
          return false;
        const spans = '[data-paragraph-id="' + CSS.escape(paragraphId) + '"][data-start]';
        let text = '';
        for (const span of document.querySelectorAll<HTMLElement>(spans)) {
          const rect = span.getBoundingClientRect();
          if (
            !rect.width ||
            !rect.height ||
            rect.bottom <= 0 ||
            rect.top >= innerHeight ||
            rect.right <= 0 ||
            rect.left >= innerWidth ||
            !span.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })
          )
            continue;
          if (Number(span.dataset.start) === text.length) text += span.textContent;
          if (text.length >= prefix.length + 1) break;
        }
        if (!text.startsWith(prefix + right.charAt(0))) return false;
        if (split) {
          const element = document.querySelector<HTMLElement>('[data-docx-caret]');
          const box = element?.getBoundingClientRect();
          if (
            !element ||
            !box?.height ||
            box.top >= innerHeight ||
            box.bottom <= 0 ||
            box.left < 0 ||
            box.left >= innerWidth ||
            !element.checkVisibility({ checkVisibilityCSS: true })
          )
            return false;
          if (!index) firstCaret = box.left;
          else if (firstCaret === undefined || box.left <= firstCaret) return false;
        }
        selectedId = paragraphId;
        return true;
      }
      function measure(event: KeyboardEvent) {
        if (!event.isTrusted || event.key !== keys[samples.length]) return;
        const index = samples.length;
        const input = index === 0 ? 'first' : 'next';
        const started = event.timeStamp;
        if (!index) start = started;
        trace?.input(started);
        const pendingAtInput = pending() && (!split || trace!.held());
        if (!split && scenario.delay === input) {
          const until = performance.now() + 215;
          while (performance.now() < until) {
            /* Synthetic delay for the self-test only. */
          }
        }
        function check() {
          if (controller.signal.aborted) return;
          if (!correct(index)) {
            frame = requestAnimationFrame(check);
            return;
          }
          const pendingAtFrame = pending();
          // Queue a task after the rendering opportunity. DOM mutation time alone
          // does not show when the browser could present the correct result.
          timer = window.setTimeout(() => {
            if (controller.signal.aborted) return;
            if (!correct(index)) {
              frame = requestAnimationFrame(check);
              return;
            }
            samples.push({
              sequence: index + 1,
              input,
              visibleMs: performance.now() - started,
              pendingAtInput,
              pendingAtFrame,
            });
          }, 0);
        }
        frame = requestAnimationFrame(check);
      }
      window.addEventListener('keydown', measure, { capture: true, signal: controller.signal });
      if (split) trace!.pause();
      return {
        count: () => samples.length,
        release() {
          if (split) trace!.release();
        },
        finish() {
          if (samples.length !== 2 || pending() || !correct(1, true))
            throw new Error('Incomplete or stale edit result');
          return { samples, completeMs: performance.now() - start };
        },
        dispose() {
          controller.abort();
          cancelAnimationFrame(frame);
          clearTimeout(timer);
          if (split) trace!.release();
        },
      };
    },
    { id: target.paragraphId, offset: target.offset, keys, scenario }
  );
  try {
    await page.keyboard.press(keys[0]!);
    await page.waitForFunction((state) => state.count() === 1, probe, {
      polling: 1,
      timeout: 5000,
    });
    // Do not wait for final layout before sending the next input.
    await page.keyboard.press(keys[1]!);
    if (split) await probe.evaluate((state) => state.release());
    await page.waitForFunction(
      (state) => state.count() === 2 && !document.querySelector('[data-docx-layout-pending]'),
      probe,
      { polling: 1, timeout: 5000 }
    );
    return await probe.evaluate((state) => state.finish());
  } finally {
    await probe.evaluate((state) => state.dispose());
    await probe.dispose();
  }
}
