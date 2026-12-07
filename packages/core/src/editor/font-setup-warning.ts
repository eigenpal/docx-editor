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
//   `fonts: []` chooses no font files on purpose, and then the console stays quiet.
// - A `fonts` option that does not cover a family: a warning. The document chose the family.
// - A host that listens for diagnostics hears the same facts, and the console stays quiet.
//   The `[fonts]` warnings of `@docx-editor.dev/fonts` follow the same rule.
//
// The message prints once per page (or process) for each family, however many editors there
// are. Without a canvas (a server or an agent), text uses fallback metrics, and the message
// says that page numbers and line counts are approximate.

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
 * The `fonts` value that chooses no font files on purpose: `fonts: []`. The editor then
 * measures text as it does without the option, and prints no console message about fonts.
 */
export type NoFonts = readonly [];

/** Whether `fonts` is the empty list that chooses no font files on purpose. */
export function isNoFonts(fonts: unknown): fonts is NoFonts {
  return Array.isArray(fonts) && fonts.length === 0;
}

/**
 * `fonts` without the {@link NoFonts} choice, as the font pipeline reads it. Another array is
 * not a font configuration, so it also reads as no fonts.
 */
export function configuredFontsOf<T>(fonts: T | NoFonts | undefined): T | undefined {
  return Array.isArray(fonts) ? undefined : (fonts as T | undefined);
}

/** How the host set the `fonts` option. */
export type FontsChoice = 'omitted' | 'none' | 'configured';

/** The choice that `fonts` makes. */
export function fontsChoiceOf(fonts: unknown): FontsChoice {
  if (fonts === undefined || fonts === null) return 'omitted';
  return Array.isArray(fonts) ? 'none' : 'configured';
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

/**
 * The families with no font file that the reader's computer supplies, in document order:
 * `families(() => false)` lists every family with no file, and `families(installed)` the ones
 * that nothing supplies. The same frozen empty list when there are none.
 */
export function installedFamiliesOf(
  families: (resolves: (family: string) => boolean) => readonly string[],
  installed: (family: string) => boolean
): readonly string[] {
  const all = families(() => false);
  const missing = families(installed);
  if (all.length === missing.length) return NO_FAMILIES;
  const folded = new Set(missing.map((family) => family.toLowerCase()));
  // The probe never tests a name it could misparse and counts it as resolved. Such a name is
  // not known to be installed, so it stays out of this list and counts as missing.
  const supplied = all.filter(
    (family) => !folded.has(family.toLowerCase()) && probeableFontName(family)
  );
  return supplied.length === 0 ? NO_FAMILIES : supplied;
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
  const effect = effectOf(state);
  if (state.choice === 'omitted') {
    return {
      level: 'error',
      text:
        `[docx-editor] The editor has no fonts option, and no font file for: ` +
        `${listOf(state.families)}. ${effect} Pass fonts with packagedFonts() and ` +
        `googleFonts(), or your own font files. To use no font files on purpose, pass ` +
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

/** Forget the families that a console message named. For tests. */
export function resetFontSetupWarningForTests(): void {
  printedFamilies.clear();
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
    if (!state || state.families.length === 0) return;
    const folded = state.families.map((family) => family.toLowerCase());
    const supplied = new Set(state.installed.map((family) => family.toLowerCase()));
    const installed = folded.filter((family) => supplied.has(family));
    const missing = folded.filter((family) => !supplied.has(family));
    const newMissing = remember(reported.missingFont, missing);
    const newInstalled = remember(reported.installedFont, installed);
    if (newMissing) options.report('missingFont');
    if (newInstalled) options.report('installedFont');
    if (!newMissing && !newInstalled) return;
    if (state.choice === 'none' || options.handled()) return;
    if (remember(printedFamilies, folded)) print(fontSetupMessage(state));
  };
}
