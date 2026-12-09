/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
/**
 * Automatic hyphenation for Danish, German, and Norwegian text.
 *
 * The document controls hyphenation. `w:autoHyphenation` (ECMA-376 Part 1, §17.15.1.10)
 * turns it on, `w:hyphenationZone` (§17.15.1.53), `w:consecutiveHyphenLimit` (§17.15.1.22), and
 * `w:doNotHyphenateCaps` (§17.15.1.37) tune it, and `w:suppressAutoHyphens` (§17.3.1.34) turns it
 * off for one paragraph. The run language `w:lang` (§17.3.2.20) selects the patterns. This module
 * only gives the engine the patterns: without it, the engine keeps every word whole.
 *
 * @packageDocumentation
 */

import { installHyphenationProvider, loadHyphenationLanguages } from '@docx-editor.dev/core/layout';
import type { EditorModule } from '@docx-editor.dev/core/editor';
import { rememberLicenseKey, type ProLicenseOptions } from '../license.ts';
import { hyphenationProviderFor, type HyphenationLanguageLoader } from './languages.ts';

/**
 * Options for {@link installHyphenation} and {@link hyphenationModule}.
 *
 * @public
 */
export interface HyphenationOptions extends ProLicenseOptions {
  /**
   * Language tags whose patterns load at once, such as `['de-DE']`. Without it, the patterns of
   * a language load when a document first needs them, and the editor lays the document out
   * again when they arrive. Preload the languages that you expect, so that the first layout
   * already hyphenates. Tags without patterns are ignored.
   */
  readonly preload?: readonly string[];
  /**
   * Languages that your app supplies, keyed by primary language subtag, such as
   * `{ sv: () => import('./sv-patterns.js') }`. Each loader returns Liang pattern data. A
   * supplied language replaces a bundled language with the same subtag. You are responsible for
   * the license of the data that you supply. Pass the same object each time: a new object
   * installs a new provider, and open documents lay out again.
   */
  readonly languages?: Readonly<Record<string, HyphenationLanguageLoader>>;
}

/**
 * Install automatic hyphenation for every editor and export in this process, without an editor
 * module: for headless conversion. Installing again is harmless. A host without the EigenPal Pro
 * License leaves this call out; its documents then keep their words whole.
 *
 * The returned promise settles when the `preload` languages have loaded. An export waits for
 * the patterns that it needs, so a headless host does not have to await it.
 *
 * @public
 */
export function installHyphenation(options: HyphenationOptions = {}): Promise<void> {
  rememberLicenseKey(options.licenseKey);
  installHyphenationProvider(hyphenationProviderFor(options.languages));
  return options.preload ? loadHyphenationLanguages(options.preload) : Promise.resolve();
}

/**
 * The hyphenation module for `createDocxEditor({ modules })`. Creating it installs automatic
 * hyphenation process-wide, as {@link installHyphenation} does.
 *
 * @public
 */
export function hyphenationModule(options: HyphenationOptions = {}): EditorModule {
  void installHyphenation(options);
  return Object.freeze({ id: 'hyphenation' });
}

export {
  HYPHENATION_LANGUAGES,
  type HyphenationLanguageLoader,
  type HyphenationPatternSource,
} from './languages.ts';
export type { HyphenationPatternData } from './liang-hyphenator.ts';
export type { ProLicenseOptions } from '../license.ts';
