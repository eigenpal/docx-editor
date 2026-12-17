/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// Browser proofing on the painted pages: the browser's spellchecker and proofing extensions.
//
// The surface binds this through `EditorModule.proofing`. It turns the browser's checker on
// for the pages. The surface checks a script-selected range before a paste or a replacement.
// The module binds three lanes:
// - focus from the browser on a press, so the browser's checker runs
//   (`surface-proofing-focus.ts`);
// - a read back of an edit that the browser applied with no `beforeinput`, which is how
//   extensions apply a fix (`surface-unannounced-input.ts`);
// - in WebKit only, a move of the browser's selection after typing stops, so that WebKit
//   checks the typed text (`surface-proofing-recheck.ts`).

import type { ProofingBinding, ProofingHost } from '@docx-editor.dev/core/editor';
import { bindSurfaceProofingFocus } from './surface-proofing-focus.ts';
import { bindProofingRecheck, isWebKit } from './surface-proofing-recheck.ts';
import { bindUnannouncedInputReadback } from './surface-unannounced-input.ts';

/** Bind browser proofing to one surface. @internal */
export function bindBrowserProofing(host: ProofingHost): ProofingBinding {
  const { pages } = host;
  pages.spellcheck = true;
  const focus = bindSurfaceProofingFocus(host);
  const input = bindUnannouncedInputReadback(host);
  const recheck = isWebKit(pages.ownerDocument.defaultView) ? bindProofingRecheck(host) : null;
  return {
    takeNativeFocus: focus.takeNativeFocus,
    destroy() {
      focus.dispose();
      input.destroy();
      recheck?.destroy();
      pages.spellcheck = false;
    },
  };
}
