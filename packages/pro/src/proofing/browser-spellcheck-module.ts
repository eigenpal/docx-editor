/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
/**
 * The browser spellcheck module: the browser's own spellchecker, and proofing extensions that
 * read the editable text, check the painted pages.
 */

import type { EditorModule, ProofingModuleContribution } from '@docx-editor.dev/core/editor';
import { rememberLicenseKey, type ProLicenseOptions } from '../license.ts';
import { bindBrowserProofing } from './surface-browser-proofing.ts';

/**
 * How {@link browserSpellcheckModule} is configured. The license key is optional and never
 * validated.
 *
 * @public
 */
export type BrowserSpellcheckModuleOptions = ProLicenseOptions;

/**
 * Build the browser spellcheck module.
 *
 * The browser marks misspelled words in the pages. A suggestion that the user picks from the
 * browser's menu becomes an ordinary edit, so undo, tracked changes, and collaboration apply.
 * Shift+right-click opens the browser's menu, because the editor's own menu replaces it. A
 * custom context menu keeps that behavior with `opensBrowserContextMenu` from
 * `@docx-editor.dev/core/editor`.
 *
 * Register the module when the editor is created. Later changes to `modules` are ignored. To
 * turn spellcheck off, change `modules` and the root component's `key` together, so that the
 * adapter creates a new editor.
 *
 * @example
 * ```ts
 * import { browserSpellcheckModule } from '@docx-editor.dev/pro';
 *
 * // Create the array once and keep it stable. Pass it as `modules` to `<DocxEditor>` or to
 * // the root component, in React or Vue.
 * const modules = [browserSpellcheckModule()];
 * ```
 *
 * @public
 */
export function browserSpellcheckModule(
  options: BrowserSpellcheckModuleOptions = {}
): EditorModule {
  rememberLicenseKey(options.licenseKey);
  const proofing: ProofingModuleContribution = { bind: bindBrowserProofing };
  return { id: 'browser-spellcheck', proofing };
}
