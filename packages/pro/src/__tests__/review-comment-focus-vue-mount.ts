/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// The Vue mount of the comment focus tests. The React twin is `review-comment-focus-react.tsx`.

import { h, nextTick } from 'vue';
import { DocxEditorReview } from '../vue/index.ts';
import type { FocusAdapter } from './review-comment-focus-cases.ts';
import { mountRail, unmountRails } from './review-rail-render-work-vue-harness.ts';

export const vueFocus: FocusAdapter = {
  mount: (source, modules) =>
    mountRail(() => h(DocxEditorReview), { source, ...(modules ? { modules } : {}) }),
  step: async (run) => {
    await run();
    // One pass renders, and one runs the work that the render queued.
    await nextTick();
    await nextTick();
  },
  cleanup: unmountRails,
};
