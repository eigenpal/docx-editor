/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// Browser proofing on the painted pages: the browser's spellchecker and proofing extensions.
//
// The surface binds this through `EditorModule.proofing`. It turns the browser's checker on
// for the pages, and binds four lanes:
// - focus from the browser on a press, so the browser's checker runs
//   (`surface-proofing-focus.ts`);
// - a read back of an edit that the browser applied with no `beforeinput`, which is how
//   extensions apply a fix (`surface-unannounced-input.ts`);
// - a paste that first takes up a range that an extension selected from script (the paste
//   listener below);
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
  const focus = bindSurfaceProofingFocus(pages, () => host.mirrorSelection(true));
  const input = bindUnannouncedInputReadback(host);
  const recheck = isWebKit(pages.ownerDocument.defaultView) ? bindProofingRecheck(host) : null;
  // Before the surface's paste handler: a paste edits the range the extension selected, whose
  // `selectionchange` can still be queued.
  const onPaste = (): void => host.adoptPendingSelection();
  pages.addEventListener('paste', onPaste, true);
  return {
    takeNativeFocus: focus.takeNativeFocus,
    destroy() {
      focus.dispose();
      input.destroy();
      recheck?.destroy();
      pages.removeEventListener('paste', onPaste, true);
      pages.spellcheck = false;
    },
  };
}
