/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// The React mount of the comment focus tests. The Vue twin is `review-comment-focus-vue-mount.ts`.

import { act, cleanup } from '@testing-library/react';
import { DocxEditorReview } from '../react/index.ts';
import type { FocusAdapter } from './review-comment-focus-cases.ts';
import { mountRail } from './review-rail-render-work-react-harness.tsx';

export const reactFocus: FocusAdapter = {
  mount: (source, modules) =>
    mountRail(<DocxEditorReview />, { source, ...(modules ? { modules } : {}) }),
  step: (run) => act(async () => void (await run())),
  cleanup,
};
