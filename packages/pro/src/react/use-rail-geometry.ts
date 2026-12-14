/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// The rail's geometry, measured from the DOM it hangs beside: where the rail sits
// (`useRailMetrics`, over the shared `../review/rail-metrics.ts`). Which vertical band of the
// scroller is on screen is `use-rail-window.ts`. Split out of `DocxEditorReview.tsx`, which is
// at its max-lines cap.

import { useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import { useBeforePaintEffect } from './use-rail-window.ts';
import {
  INITIAL_REVIEW_RAIL_METRICS,
  observeReviewRailMetrics,
  sameReviewRailMetrics,
  type RenderScaleSource,
  type ReviewRailGeometry,
} from '../review/rail-metrics.ts';

export { COMPACT_CARD_WIDTH } from '../review/rail-metrics.ts';

export { RAIL_OVERSCAN } from '../review/rail-window.ts';

/**
 * Where the rail sits; the measurement itself is `measureReviewRailMetrics`.
 *
 * `remeasure` measures again whenever the queue could have moved: a new page above an
 * anchor changes where its card belongs, and zoom changes every anchor at once. It does not
 * rebuild the observers, which live as long as the rail, the editor and `trackScroll`. `mounted`
 * must be false while the rail element does not exist (document absent, `hidden`), so a
 * binding pass that ran against the null ref runs again once there is a rail to measure.
 *
 * `trackScroll` re-measures on the scroller's own scroll; see
 * `ObserveReviewRailMetricsOptions.trackScroll`. The rail turns it on only when compact.
 */
export function useRailMetrics(
  editor: RenderScaleSource | null,
  railRef: React.RefObject<HTMLElement | null>,
  remeasure: unknown,
  mounted: boolean,
  trackScroll = false
): ReviewRailGeometry {
  const [metrics, setMetrics] = useState<ReviewRailGeometry>(INITIAL_REVIEW_RAIL_METRICS);
  const measure = useRef<(() => void) | null>(null);
  // An observer measures immediately. A replacement column beside the same
  // page can report the same geometry on every key. Compare across bindings.
  const last = useRef<ReviewRailGeometry>(INITIAL_REVIEW_RAIL_METRICS);
  useBeforePaintEffect(() => {
    const rail = railRef.current;
    if (!editor || !rail) return undefined;
    let fromObserver = false;
    const stop = observeReviewRailMetrics(
      rail,
      editor,
      (next, resizing) => {
        const previous = last.current;
        if (sameReviewRailMetrics(previous, next)) return;
        last.current = next;
        const update = () => setMetrics(next);
        // A synchronous flush inside ResizeObserver can also commit a pending
        // toolbar resize. Firefox then drops notifications for the new controls.
        // Let React batch those writes. Keep scroll and mutation updates immediate.
        const moved =
          previous.left !== next.left || previous.top !== next.top || previous.scale !== next.scale;
        if (fromObserver && !resizing && moved) flushSync(update);
        else update();
      },
      { trackScroll }
    );
    fromObserver = true;
    measure.current = () => {
      fromObserver = false;
      try {
        stop.measure();
      } finally {
        fromObserver = true;
      }
    };
    return () => {
      stop();
      measure.current = null;
    };
  }, [editor, railRef, mounted, trackScroll]);
  // The first pass skips: the binding effect just measured.
  const measuredFor = useRef(remeasure);
  useBeforePaintEffect(() => {
    if (Object.is(measuredFor.current, remeasure)) return;
    measuredFor.current = remeasure;
    measure.current?.();
  }, [remeasure]);
  return metrics;
}
