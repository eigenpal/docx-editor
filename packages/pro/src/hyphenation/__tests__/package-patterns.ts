/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// The `patterns` option that the tests pass: the languages of the workspace package
// `@docx-editor.dev/hyphenation-patterns`, a development dependency only. The module itself
// depends on no pattern package. One frozen object, so that every test installs one provider.
import type { HyphenationLanguageLoader } from '../languages.ts';

const norwegian = () => import('@docx-editor.dev/hyphenation-patterns/no');

/**
 * Danish, German, French, Norwegian (`nb`, `nn`, and `no`), and Polish from the workspace
 * pattern package.
 */
export const PACKAGE_PATTERNS: Readonly<Record<string, HyphenationLanguageLoader>> = Object.freeze({
  da: () => import('@docx-editor.dev/hyphenation-patterns/da'),
  de: () => import('@docx-editor.dev/hyphenation-patterns/de'),
  fr: () => import('@docx-editor.dev/hyphenation-patterns/fr'),
  nb: norwegian,
  nn: norwegian,
  no: norwegian,
  pl: () => import('@docx-editor.dev/hyphenation-patterns/pl'),
});

/**
 * Every language of the workspace pattern package: `PACKAGE_PATTERNS` with American English,
 * British English, and Spanish. Tests that need English text to stay whole use `PACKAGE_PATTERNS`.
 */
export const ALL_PACKAGE_PATTERNS: Readonly<Record<string, HyphenationLanguageLoader>> =
  Object.freeze({
    ...PACKAGE_PATTERNS,
    en: () => import('@docx-editor.dev/hyphenation-patterns/en'),
    'en-GB': () => import('@docx-editor.dev/hyphenation-patterns/en-gb'),
    es: () => import('@docx-editor.dev/hyphenation-patterns/es'),
  });
