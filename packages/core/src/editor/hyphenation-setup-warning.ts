// The diagnostics and the console message for a document whose automatic hyphenation cannot
// work in this editor.
//
// `w:autoHyphenation` (ECMA-376 Part 1, §17.15.1.10, `CT_OnOff`) turns hyphenation on, and
// `w:lang` (§17.3.2.20, `CT_Language`; `ST_Lang`, §22.9.2.6) selects the patterns of each run.
// The engine holds no patterns: a hyphenation module installs them. When a document turns
// hyphenation on and the editor cannot apply it, the editor says why:
//
// - No module is installed: `hyphenation.module-required`.
// - A module is installed, and it has no patterns for a language that the document uses:
//   `hyphenation.unsupported-language`.
//
// A document that does not turn on hyphenation reports nothing, whatever its languages, so the
// check then reads only the settings part. Each code is reported once for each opened document.
// The check reads the package once for each document (`inspectHyphenationSupport`), and checks
// the provider again when a module is installed later (`onHyphenationPatternsLoaded`), so a late
// install is not reported as missing. The diagnostic carries no language tag, the same rule as
// font family names.
//
// The console message follows the font setup check (`font-setup-warning.ts`): it prints only
// when no host listens for diagnostics, and once for each code in a page or process.

import type { HyphenationDiagnosticCode } from '../automation/diagnostic-vocabulary.ts';
import { autoHyphenationFromSettings } from '../layout/auto-hyphenation.ts';
import { settingsPartOf } from '../store/package/note-properties.ts';
import type { OoxmlPackage } from '../store/package/ooxml-package.ts';
import { inspectHyphenationSupport } from '../layout/hyphenation/hyphenation-support.ts';
import {
  hyphenationProviderInstalled,
  onHyphenationPatternsLoaded,
  supportsHyphenationLanguage,
} from '../layout/hyphenation/hyphenation-languages.ts';

/** The guide that the console message links to. */
export const HYPHENATION_GUIDE_URL = 'https://www.docx-editor.dev/docs/2.x/pro/hyphenation';

/** Tags the message names before it counts the rest. */
const LISTED_TAGS = 3;
/** The longest tag the message prints. The tag comes from the file. */
const MAX_TAG_LENGTH = 35;

/** The document that the check reads. */
export interface HyphenationSetupDocument {
  /** Changes for each opened document. A remount of the same document keeps it. */
  readonly key: number;
  readonly pkg: OoxmlPackage;
}

export interface HyphenationSetupWarningOptions {
  /** The opened document, or null when no document is open. */
  readonly read: () => HyphenationSetupDocument | null;
  /** Reports one diagnostic. */
  readonly report: (code: HyphenationDiagnosticCode) => void;
  /** Whether a host listens for diagnostics. Then the console stays quiet. */
  readonly handled: () => boolean;
  /** Injectable for tests; defaults to `console.warn('%s', text)`. */
  readonly print?: (text: string) => void;
}

/** The check to run when a document opens, and its disposal. */
export interface HyphenationSetupWarning {
  readonly check: () => void;
  readonly dispose: () => void;
}

/** The codes that a console message printed in this page or process. */
const printedCodes = new Set<HyphenationDiagnosticCode>();

/** Forget the codes that a console message printed. For tests. */
export function resetHyphenationSetupWarningForTests(): void {
  printedCodes.clear();
}

/** A tag as the console prints it: letters, digits, and hyphens, bounded length. */
function printable(tag: string): string {
  const clean = tag.replace(/[^A-Za-z0-9-]/g, '');
  return clean.length > MAX_TAG_LENGTH ? `${clean.slice(0, MAX_TAG_LENGTH)}…` : clean;
}

/** `tags` as a short list: at most three tags, and a count of the rest. */
function listOf(tags: readonly string[]): string {
  const shown = tags.slice(0, LISTED_TAGS);
  const rest = tags.length - shown.length;
  return `${shown.map(printable).join(', ')}${rest > 0 ? ` (+${rest} more)` : ''}`;
}

/** The console message for one code. */
export function hyphenationSetupMessage(
  code: HyphenationDiagnosticCode,
  unsupported: readonly string[] = []
): string {
  if (code === 'hyphenation.module-required') {
    return (
      '[docx-editor] This document turns on automatic hyphenation, but no hyphenation module ' +
      'is installed. Optional hyphens still work. Add hyphenationModule() from ' +
      `@docx-editor.dev/pro/hyphenation. ${HYPHENATION_GUIDE_URL}`
    );
  }
  return (
    '[docx-editor] This document turns on automatic hyphenation, but the hyphenation module ' +
    `has no patterns for ${listOf(unsupported)}. Optional hyphens still work. ` +
    HYPHENATION_GUIDE_URL
  );
}

// `%s` keeps a `%` in the text from acting as a format directive.
const printToConsole = (text: string): void => console.warn('%s', text);

/**
 * A check to run when a document opens. It reports each code once for each opened document,
 * and runs again when the hyphenation provider changes.
 */
export function createHyphenationSetupWarning(
  options: HyphenationSetupWarningOptions
): HyphenationSetupWarning {
  const print = options.print ?? printToConsole;
  /** The document that `facts` describe. */
  let key: number | undefined;
  /** What the document needs: read once for each document, without the provider. */
  let facts: { readonly autoHyphenation: boolean; readonly tags: readonly string[] } | null = null;
  let reported = new Set<HyphenationDiagnosticCode>();

  const emit = (code: HyphenationDiagnosticCode, unsupported?: readonly string[]): void => {
    if (reported.has(code)) return;
    reported.add(code);
    options.report(code);
    if (options.handled() || printedCodes.has(code)) return;
    printedCodes.add(code);
    print(hyphenationSetupMessage(code, unsupported));
  };

  const check = (): void => {
    const document = options.read();
    if (!document) return;
    if (document.key !== key) {
      key = document.key;
      reported = new Set();
      // The report visits every element of every story. Its languages matter only when the
      // document turns hyphenation on, and almost no document does.
      const settings = settingsPartOf(document.pkg)?.root ?? null;
      const autoHyphenation = autoHyphenationFromSettings(settings).autoHyphenation === true;
      facts = {
        autoHyphenation,
        tags: autoHyphenation
          ? inspectHyphenationSupport(document.pkg).languages.map((language) => language.tag)
          : [],
      };
    }
    if (!facts?.autoHyphenation) return;
    if (!hyphenationProviderInstalled()) {
      emit('hyphenation.module-required');
      return;
    }
    const unsupported = facts.tags.filter((tag) => !supportsHyphenationLanguage(tag));
    if (unsupported.length > 0) emit('hyphenation.unsupported-language', unsupported);
  };

  // A provider that is installed after the open, or removed, changes the answer. The listener
  // also runs when the patterns of a language load; the check then reads no package again.
  const stop = onHyphenationPatternsLoaded(check);
  return { check, dispose: stop };
}
