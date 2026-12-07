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

function controllerReading(reads: boolean[]) {
  const scroller = document.createElement('div');
  scroller.className = 'docx-editor__scroll-container';
  const container = document.createElement('div');
  scroller.appendChild(container);
  document.body.appendChild(scroller);
  scrollers.push(scroller);
  Object.defineProperty(scroller, 'clientWidth', { get: () => 700, configurable: true });
  let twips = 12_240;
  let zoom = 1;
  const controller = createZoomController({
    container: () => container,
    mode: () => AUTO_ZOOM_MODE,
    pageWidthPx: (current) => {
      reads.push(current);
      return (twips / 20) * (96 / 72);
    },
    pageWidthTwips: () => twips,
    zoom: () => zoom,
    applyZoom: (next) => {
      zoom = next;
    },
  });
  return {
    controller,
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
