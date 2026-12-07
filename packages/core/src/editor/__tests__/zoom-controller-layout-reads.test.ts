// Which layout a fit reads. A fit only decorates the view, so a resize, an attach, or a mode
// change reads the published layout and leaves a pending pass to its own task. Only a page
// that changed size reads the current layout. A forced pass here once ran a whole-document
// layout inside the task that mounted an editor into a collaboration room.

import { GlobalRegistrator } from '@happy-dom/global-registrator';
if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();

import { afterEach, expect, test } from 'bun:test';
import { createZoomController } from '../zoom-controller.ts';
import { AUTO_ZOOM_MODE } from '../zoom-fit.ts';

const scrollers: HTMLElement[] = [];
afterEach(() => {
  for (const scroller of scrollers.splice(0)) scroller.remove();
});

function controllerReading(
  reads: boolean[],
  published?: { width: number | null },
  box: { width: number } = { width: 700 }
) {
  const scroller = document.createElement('div');
  scroller.className = 'docx-editor__scroll-container';
  const container = document.createElement('div');
  scroller.appendChild(container);
  document.body.appendChild(scroller);
  scrollers.push(scroller);
  Object.defineProperty(scroller, 'clientWidth', { get: () => box.width, configurable: true });
  let twips = 12_240;
  let zoom = 1;
  const controller = createZoomController({
    container: () => container,
    mode: () => AUTO_ZOOM_MODE,
    pageWidthPx: (current) => {
      reads.push(current);
      const points = !current && published?.width != null ? published.width : twips / 20;
      return points * (96 / 72);
    },
    pageWidthTwips: () => twips,
    zoom: () => zoom,
    applyZoom: (next) => {
      zoom = next;
    },
  });
  return {
    controller,
    zoom: () => zoom,
    resizePage(next: number) {
      twips = next;
    },
  };
}

test('an attach and a refit read the published layout', () => {
  const reads: boolean[] = [];
  const { controller } = controllerReading(reads);
  controller.attach();
  controller.refit();
  expect(reads).toEqual([false, false]);
  controller.detach();
});

test('a page that changed size reads the current layout', () => {
  const reads: boolean[] = [];
  const { controller, resizePage } = controllerReading(reads);
  controller.attach();
  reads.length = 0;
  controller.refitIfPageResized();
  expect(reads).toEqual([]);
  resizePage(15_840);
  controller.refitIfPageResized();
  expect(reads).toEqual([true]);
  controller.detach();
});

test('a publish that catches up with a page change refits from the published layout', async () => {
  // The published layout still shows a letter page while the model is already landscape.
  const published: { width: number | null } = { width: 612 };
  const reads: boolean[] = [];
  const { controller, resizePage, zoom } = controllerReading(reads, published);
  resizePage(15_840);
  controller.attach();
  const lagging = zoom();
  reads.length = 0;
  controller.refitIfPublishedPageResized();
  expect(reads).toEqual([false]);
  expect(zoom()).toBe(lagging);
  // The pass publishes the landscape page: the fit follows, still without forcing a pass.
  published.width = 792;
  reads.length = 0;
  controller.refitIfPublishedPageResized();
  // The refit waits for a frame, out of the publish that asked for it.
  await new Promise((resolve) => setTimeout(resolve, 50));
  expect(reads.length).toBeGreaterThan(1);
  expect(reads.every((current) => !current)).toBe(true);
  expect(zoom()).toBeLessThan(lagging);
  controller.detach();
});

test('a box that cannot be measured is asked once per published width', async () => {
  const published: { width: number | null } = { width: 612 };
  const box = { width: 700 };
  const reads: boolean[] = [];
  const { controller } = controllerReading(reads, published, box);
  controller.attach();
  box.width = 0;
  published.width = 792;
  reads.length = 0;
  for (let publish = 0; publish < 5; publish += 1) controller.refitIfPublishedPageResized();
  await new Promise((resolve) => setTimeout(resolve, 50));
  // Five compares, and no refit could measure the box, so nothing else read the page.
  expect(reads).toEqual([false, false, false, false, false]);
  controller.detach();
});
