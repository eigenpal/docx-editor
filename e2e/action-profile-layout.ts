// The opt-in Vite configuration substitutes this factory only for the test build.
import {
  setDeferredLayoutForTest,
  type DeferredLayoutHost,
} from '../packages/core/src/editor/surface-deferred-layout.ts';
import { layoutTrace } from '../scripts/bench/action-deferred.ts';

const trace = layoutTrace();
let held: (() => void) | undefined;
let restore: (() => void) | undefined;
let holdNext = false;
function release() {
  holdNext = false;
  restore?.();
  restore = undefined;
  const resume = held;
  held = undefined;
  resume?.();
}

const probe = {
  input: trace.input,
  pause() {
    restore = setDeferredLayoutForTest(1, 0);
    holdNext = true;
  },
  held: () => !!held,
  release,
  finish: trace.finish,
  dispose() {
    release();
    trace.dispose();
  },
};

declare global {
  interface Window {
    __ACTION_LAYOUT_PROBE__?: typeof probe;
  }
}
window.__ACTION_LAYOUT_PROBE__ = probe;

export function createDeferredLayout(host: DeferredLayoutHost) {
  return trace.observe({
    ...host,
    view() {
      const view = host.view!();
      if (!holdNext) return view;
      // Hold only the layout continuation. The real window still paints and
      // delivers keyboard events. The test releases this after the second input.
      return {
        requestAnimationFrame(run: FrameRequestCallback) {
          if (held) throw new Error('Already holding a continuation');
          held = () => view.requestAnimationFrame(run);
          holdNext = false;
          return 0;
        },
      } as Window;
    },
  });
}
