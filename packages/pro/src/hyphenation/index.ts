/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
/**
 * Automatic hyphenation with the patterns that your app supplies.
 *
 * The document controls hyphenation. `w:autoHyphenation` (ECMA-376 Part 1, §17.15.1.10)
 * turns it on, `w:hyphenationZone` (§17.15.1.53), `w:consecutiveHyphenLimit` (§17.15.1.22), and
 * `w:doNotHyphenateCaps` (§17.15.1.37) tune it, and `w:suppressAutoHyphens` (§17.3.1.34) turns it
 * off for one paragraph. The run language `w:lang` (§17.3.2.20) selects the patterns. This module
 * only gives the engine the patterns that the `patterns` option supplies: without it, the engine
 * keeps every word whole. The module holds no pattern data, so your app decides which languages
 * it ships and under which license.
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
   * The languages to hyphenate, keyed by language tag, such as
   * `{ de: () => loadPatterns('de') }`. Each loader returns Liang pattern data, or a
   * module whose default export is that data. {@link parseTexPatterns} and
   * {@link parseHyphenDic} read the common pattern formats. A key is a primary language subtag
   * with an optional script and region, in any letter case: `en`, `en-GB`, `sr-Latn`, or
   * `sr-Latn-RS`. The longest key that matches the start of the text language wins: with `en`
   * and `en-GB`, British text uses `en-GB`, and all other English text uses `en`. A regional key
   * alone serves only its region. Give one key for each primary subtag that documents use:
   * Norwegian text can name `nb`, `nn`, or `no`. Text in a language without a matching key keeps
   * its words whole. You are responsible for the license of the data that you
   * supply. Pass the same object each time: a new object installs a new provider, and open
   * documents lay out again.
   */
  readonly patterns: Readonly<Record<string, HyphenationLanguageLoader>>;
}

/**
 * Options for {@link hyphenationModule}: the process-wide {@link HyphenationOptions}, and the
 * settings of one editor.
 *
 * @public
 */
export interface HyphenationModuleOptions extends HyphenationOptions {
  /**
   * The language of text that names no language, such as `de-DE`. A run names its language
   * with `w:lang` (ECMA-376 Part 1, §17.3.2.20) on the run, in its style, or in the document
   * defaults. Documents from many applications name it, but generated documents often do not.
   * The standard lets the application choose the language of that text. Set it to the
   * language of your users, such as the language of the workspace. Absent, that text keeps
   * its words whole. It applies to this editor only and is not written to the document.
   */
  readonly defaultLanguage?: string;
}

/** Refuses options without at least one language, because such a module could never hyphenate. */
function languagesOf(options: HyphenationOptions | undefined) {
  const patterns = options?.patterns;
  if (!patterns || typeof patterns !== 'object' || Object.keys(patterns).length === 0)
    throw new TypeError(
      'Hyphenation needs the patterns option with at least one language, such as ' +
        "{ patterns: { de: () => loadPatterns('de') } }"
    );
  return patterns;
}

/** A BCP 47 language tag, such as `de` or `de-CH`. */
const LANGUAGE_TAG = /^[A-Za-z]{2,8}(-[A-Za-z0-9]{1,8}){0,4}$/;

/**
 * Install automatic hyphenation for every editor and export in this process, without an editor
 * module: for headless conversion. Installing again is harmless. A host without the EigenPal Pro
 * License leaves this call out; its documents then keep their words whole.
 *
 * The returned promise settles when the `preload` languages have loaded. An export waits for
 * the patterns that it needs, so a headless host does not have to await it. Refused with a
 * `TypeError` when `patterns` holds no language.
 *
 * @public
 */
export function installHyphenation(options: HyphenationOptions): Promise<void> {
  const patterns = languagesOf(options);
  rememberLicenseKey(options.licenseKey);
  installHyphenationProvider(hyphenationProviderFor(patterns));
  return options.preload ? loadHyphenationLanguages(options.preload) : Promise.resolve();
}

/**
 * The hyphenation module for `createDocxEditor({ modules })`. Creating it installs automatic
 * hyphenation process-wide, as {@link installHyphenation} does. Refused with a `TypeError` when
 * `patterns` holds no language, or when `defaultLanguage` is not a language tag.
 *
 * @public
 */
export function hyphenationModule(options: HyphenationModuleOptions): EditorModule {
  languagesOf(options);
  const { defaultLanguage } = options;
  if (
    defaultLanguage !== undefined &&
    (typeof defaultLanguage !== 'string' || !LANGUAGE_TAG.test(defaultLanguage))
  )
    throw new TypeError(
      `Invalid hyphenation defaultLanguage "${String(defaultLanguage)}": use a language tag, such as "de-DE"`
    );
  void installHyphenation(options);
  return Object.freeze({
    id: 'hyphenation',
    ...(defaultLanguage ? { hyphenation: Object.freeze({ defaultLanguage }) } : {}),
  });
}

export type { HyphenationLanguageLoader, HyphenationPatternSource } from './languages.ts';
export type { HyphenationPatternData } from './liang-hyphenator.ts';
export {
  parseHyphenDic,
  parseTexPatterns,
  type HyphenationParseOptions,
} from './pattern-formats.ts';
export type { ProLicenseOptions } from '../license.ts';
