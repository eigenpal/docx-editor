// The console message and the diagnostics for document text that has no exact font file.
//
// Accurate line and page breaks need the font files a document names (`w:rFonts`, `CT_Fonts`,
// Part 1, 17.3.2.26). Part 1, 17.8.2 (Font Substitution) leaves the substitute face to the
// application, so these messages describe the editor's policy. A family that no
// configured source and no embedded font supplies ends in one of two places:
//
// - The reader's computer supplies it (`localFonts: 'detect'`). The browser draws and measures
//   the installed face, so the breaks can differ from one reader to the next. The editor
//   reports `font.installed`.
// - Nothing supplies it. The text uses a fallback face, so the breaks can differ from the
//   original. The editor reports `font.missing`. A headless editor has no installed faces, so
//   every family without a file is in this group.
//
// The font notice tells the reader. The console tells the developer, once per family, what to
// configure. It reuses the notice's own coverage data (`detectFontSubstitutions`), so it adds
// no font resolution of its own.
//
// The console level follows who can fix the cause:
//
// - No `fonts` option: an error. Every editor needs font files, and the developer adds them.
//   `fonts: []` chooses no font files on purpose, and then the console stays quiet. Without a
//   canvas (a test or server DOM), the same text prints as a warning, so that a strict test run
//   that fails on console errors keeps working.
// - A `fonts` option that does not cover a family: a warning. The document chose the family.
// - A host that listens for diagnostics hears the same facts, and the console stays quiet.
//   The `[fonts]` warnings of `@docx-editor.dev/fonts` follow the same rule. A missing `fonts`
//   option still prints: no diagnostic carries it, and telemetry modules listen by default.
//
// A message prints when new families without a file appear, and names each family once per
// page (or process), however many editors there are. Without a canvas (an editor mounted in a
// test or server DOM), text uses fallback metrics, and the message says that page numbers and
// line counts are approximate.

import type { FontConfiguration } from '../contracts/editor-fonts.ts';
import { probeableFontName } from './font-availability.ts';
import {
  FALLBACK_FACE_FAMILIES,
  PACKAGED_SUBSTITUTE_FAMILIES,
} from '../layout/font-fallback-rules.ts';

/** The guide section that the message links to. */
export const FONT_SETUP_GUIDE_URL =
  'https://www.docx-editor.dev/docs/2.x/guides/fonts#recommended-setup';

/** Families the message names before it counts the rest. */
const LISTED_FAMILIES = 3;
/** The longest family name the message prints. The name comes from the file. */
const MAX_NAME_LENGTH = 64;
/** The most family names one memory of reported families keeps. The names come from files. */
const MAX_REMEMBERED_FAMILIES = 1024;

/**
 * `fonts` as the font pipeline reads it. A list is not a font configuration: the empty list
 * chooses no font files on purpose (`fonts: []`), and any other list is refused.
 */
export function configuredFontsOf<T>(fonts: T | readonly [] | undefined): T | undefined {
  return Array.isArray(fonts) ? undefined : (fonts as T | undefined);
}

/**
 * How the host set the `fonts` option. `'none'` is `fonts: []`. `'invalid'` is any other list,
 * such as `[packagedFonts(), googleFonts()]`, which the type refuses and a JavaScript or Vue
 * template caller can still pass.
 */
export type FontsChoice = 'omitted' | 'none' | 'configured' | 'invalid';

/**
 * The choice that `fonts` makes. A list with entries is refused with a console error at once,
 * because the editor would otherwise ignore every font in it without a word.
 */
export function fontsChoiceOf(fonts: unknown): FontsChoice {
  if (fonts === undefined || fonts === null) return 'omitted';
  if (!Array.isArray(fonts)) return 'configured';
  if (fonts.length === 0) return 'none';
  if (printedRefusal) return 'invalid'; // an inline list prints once, not on each render
  printedRefusal = true;
  console.error(
    '[docx-editor] fonts: the editor ignores this list. Pass [] to use no font files, or ' +
      'merge font sources into one value: useFonts(packagedFonts(), googleFonts()) in React ' +
      'or Vue, or (request) => composeFontOrigins(sources, request) for createDocxEditor. ' +
      FONT_SETUP_GUIDE_URL
  );
  return 'invalid';
}

/** The families a packaged font set serves, case-folded, Helvetica included. */
const PACKAGED_FAMILIES: ReadonlySet<string> = new Set([
  ...[...PACKAGED_SUBSTITUTE_FAMILIES.keys()].map((family) => family.toLowerCase()),
  'helvetica',
]);
/** The faces a packaged font set carries under their own names, case-folded. */
const PACKAGED_FACES: ReadonlySet<string> = new Set(
  [...PACKAGED_SUBSTITUTE_FAMILIES.values(), ...FALLBACK_FACE_FAMILIES].map((family) =>
    family.toLowerCase()
  )
);

/**
 * Whether the configuration holds only packaged faces, as `packagedFonts()` or
 * `defaultFonts()` supply them. Such a set serves {@link PACKAGED_FAMILY_COUNT} document
 * families, and every other family falls back.
 */
export function packagedFontsOnly(
  configuration: Partial<Pick<FontConfiguration, 'sources' | 'supportedFamilies'>> | undefined
): boolean {
  if (!configuration) return false;
  const supported = configuration.supportedFamilies ?? [];
  const sources = configuration.sources ?? [];
  if (supported.length === 0 && sources.length === 0) return false;
  return (
    supported.every((family) => PACKAGED_FAMILIES.has(family.trim().toLowerCase())) &&
    sources.every((source) => PACKAGED_FACES.has(source.request.family.trim().toLowerCase()))
  );
}

/** The number of document families a packaged font set serves. */
export const PACKAGED_FAMILY_COUNT = PACKAGED_SUBSTITUTE_FAMILIES.size;

const NO_FAMILIES: readonly string[] = Object.freeze([]);

/** The document families that text uses with no font file, in document order. */
export interface FontGaps {
  /** The families that the console message and the diagnostics describe. */
  readonly families: readonly string[];
  /** The families of `families` that the reader's computer supplies. */
  readonly installed: readonly string[];
  /** The families that nothing supplies, as the font notice lists them (`fontSubstitutions`). */
  readonly missing: readonly string[];
}

const NO_GAPS: FontGaps = Object.freeze({
  families: NO_FAMILIES,
  installed: NO_FAMILIES,
  missing: NO_FAMILIES,
});

/**
 * The families with no font file. `families(() => false)` lists each of them, and
 * `families(installed)` the ones that nothing on the computer supplies. A family between the
 * two lists is either installed itself, or installed only as its metric-compatible twin
 * (Liberation Sans for Arial). A twin paginates as the family does, so that family is in
 * neither list. The probe never tests a name it could misparse and counts it as resolved; such
 * a name is not known to be installed, so it stays in `families` as missing.
 */
export function fontGapsOf(
  families: (resolves: (family: string) => boolean) => readonly string[],
  installed: (family: string) => boolean
): FontGaps {
  const all = families(() => false);
  if (all.length === 0) return NO_GAPS;
  const missing = families(installed);
  if (all.length === missing.length) return { families: all, installed: NO_FAMILIES, missing };
  const folded = new Set(missing.map((family) => family.toLowerCase()));
  const supplied: string[] = [];
  const kept = all.filter((family) => {
    if (folded.has(family.toLowerCase()) || !probeableFontName(family)) return true;
    if (!installed(family)) return false; // its metric twin is installed
    supplied.push(family);
    return true;
  });
  return { families: kept, installed: supplied.length === 0 ? NO_FAMILIES : supplied, missing };
}

/** What the message describes. */
export interface FontSetupState {
  /** The families that text uses with no exact font file, in document order. */
  readonly families: readonly string[];
  /** The families of `families` that the reader's computer supplies. */
  readonly installed: readonly string[];
  /** How the host set the `fonts` option. */
  readonly choice: FontsChoice;
  /** Whether the configured sources are packaged faces only. */
  readonly packagedOnly: boolean;
  /** Whether a canvas measures text. Without one, text uses fallback metrics. */
  readonly canvas: boolean;
}

/** One console message. */
export interface FontSetupMessage {
  readonly level: 'error' | 'warn';
  readonly text: string;
}

/** A family name as the console prints it: no control characters, bounded length. */
function printable(family: string): string {
  const clean = family.replace(/\p{Cc}/gu, '').trim();
  return clean.length > MAX_NAME_LENGTH ? `${clean.slice(0, MAX_NAME_LENGTH)}…` : clean;
}

/** `families` as a short list: the first ones, and a count of the rest. */
function listOf(families: readonly string[]): string {
  const shown =
    families.length > LISTED_FAMILIES ? families.slice(0, LISTED_FAMILIES - 1) : families;
  const rest = families.length - shown.length;
  return `${shown.map(printable).join(', ')}${rest > 0 ? ` (+${rest} more)` : ''}`;
}

/** What the families without a file do to layout. */
function effectOf(state: FontSetupState): string {
  if (!state.canvas) {
    return (
      'Text in these fonts uses fallback metrics, so page numbers, line counts, and page ' +
      'fits are approximate.'
    );
  }
  const { installed } = state;
  const readerBreaks = 'so line and page breaks can differ from one reader to the next.';
  if (installed.length === state.families.length) {
    return `The browser measures them with the fonts installed on this computer, ${readerBreaks}`;
  }
  const fallback = 'Text in these fonts uses a fallback font, so line and page breaks differ';
  if (installed.length === 0) return `${fallback} from the original.`;
  return (
    `${fallback} from the original. This computer supplies ${listOf(installed)}, ` + readerBreaks
  );
}

/** The console message for one set of families. */
export function fontSetupMessage(state: FontSetupState): FontSetupMessage {
  if (state.families.length === 0) {
    // A missing `fonts` option before any text renders, such as in a blank document.
    return {
      level: state.canvas ? 'error' : 'warn',
      text:
        '[docx-editor] The editor has no fonts option. Text without a font file uses browser ' +
        'measurement or fallback metrics, so line and page breaks can differ from the original ' +
        'and from one reader to the next. Pass fonts with packagedFonts() and googleFonts() ' +
        'from @docx-editor.dev/fonts, ' +
        `or your own font files. To use no font files on purpose, pass fonts: []. ${FONT_SETUP_GUIDE_URL}`,
    };
  }
  const effect = effectOf(state);
  if (state.choice === 'omitted') {
    return {
      // Without a canvas, the editor runs in a test or a server DOM, where an error can fail
      // a strict test run. A warning carries the same text there.
      level: state.canvas ? 'error' : 'warn',
      text:
        `[docx-editor] The editor has no fonts option, and no font file for: ` +
        `${listOf(state.families)}. ${effect} Pass fonts with packagedFonts() and ` +
        `googleFonts() from @docx-editor.dev/fonts, or your own font files. To use no font files on purpose, pass ` +
        `fonts: []. ${FONT_SETUP_GUIDE_URL}`,
    };
  }
  // The fix names only sources that the host does not have yet.
  const fix = state.packagedOnly
    ? `packagedFonts() covers only ${PACKAGED_FAMILY_COUNT} families. Add googleFonts() or your own font files`
    : 'Add font files for these families';
  return {
    level: 'warn',
    text: `[docx-editor] No font file for: ${listOf(state.families)}. ${effect} ${fix}: ${FONT_SETUP_GUIDE_URL}`,
  };
}

/** The diagnostic codes of the check, in the editor's internal font codes. */
export type FontSetupReport = 'missingFont' | 'installedFont';

export interface FontSetupWarningOptions {
  /** The current state, or null while fonts still resolve or no document is laid out. */
  readonly read: () => FontSetupState | null;
  /** Reports `font.missing` (`missingFont`) or `font.installed` (`installedFont`). */
  readonly report: (code: FontSetupReport) => void;
  /** Whether a host listens for diagnostics. Then the console stays quiet. */
  readonly handled: () => boolean;
  /** Injectable for tests; defaults to `console.error` and `console.warn`. */
  readonly print?: (message: FontSetupMessage) => void;
}

/** The families that a console message named in this page or process, case-folded. */
const printedFamilies = new Set<string>();
/** Whether this page or process printed the error for a missing `fonts` option. */
let printedOmitted = false;
/** Whether this page or process printed the error for a refused `fonts` list. */
let printedRefusal = false;

/** Forget the families that a console message named. For tests. */
export function resetFontSetupWarningForTests(): void {
  printedFamilies.clear();
  printedOmitted = false;
  printedRefusal = false;
}

/**
 * Add `families` to `known`, up to its bound. Returns whether it added any. A full memory adds
 * none, so a file with more names than the bound cannot make a report repeat.
 */
function remember(known: Set<string>, families: readonly string[]): boolean {
  let added = false;
  for (const family of families) {
    if (known.has(family) || known.size >= MAX_REMEMBERED_FAMILIES) continue;
    known.add(family);
    added = true;
  }
  return added;
}

// `%s` keeps a `%` in a file-derived family name from acting as a format directive.
const printToConsole = (message: FontSetupMessage): void =>
  message.level === 'error' ? console.error('%s', message.text) : console.warn('%s', message.text);

/**
 * A check to run when font resolution settles. It reports each diagnostic once for each family
 * that this editor has not reported before, so a relayout, an edit, or the same set again stays
 * quiet. The console message also skips the families that another editor already named.
 */
export function createFontSetupWarning(options: FontSetupWarningOptions): () => void {
  const reported = { missingFont: new Set<string>(), installedFont: new Set<string>() };
  const print = options.print ?? printToConsole;
  return () => {
    const state = options.read();
    if (!state) return;
    if (state.families.length === 0) {
      // Name a missing `fonts` option at once, before text with a family renders.
      // A listener does not hide it: it is a setup fact, and no diagnostic carries it.
      if (state.choice !== 'omitted' || printedOmitted) return;
      printedOmitted = true;
      print(fontSetupMessage(state));
      return;
    }
    const folded = state.families.map((family) => family.toLowerCase());
    const supplied = new Set(state.installed.map((family) => family.toLowerCase()));
    const installed = folded.filter((family) => supplied.has(family));
    const missing = folded.filter((family) => !supplied.has(family));
    const newMissing = remember(reported.missingFont, missing);
    const newInstalled = remember(reported.installedFont, installed);
    if (newMissing) options.report('missingFont');
    if (newInstalled) options.report('installedFont');
    if (!newMissing && !newInstalled) return;
    // `'invalid'` printed its own error when the host set the list. A missing `fonts` option
    // prints even for a host that listens for diagnostics: it is a setup fact.
    if (state.choice === 'none' || state.choice === 'invalid') return;
    if (state.choice !== 'omitted' && options.handled()) return;
    if (!remember(printedFamilies, folded)) return;
    if (state.choice === 'omitted') printedOmitted = true;
    print(fontSetupMessage(state));
  };
}
