// One console warning when a document's text has no exact font file.
//
// Accurate line and page breaks need the font files a document names. A family that no
// configured source and no embedded font supplies ends at a fallback face, or at browser
// (canvas) measurement, and its lines can break in other places. The font notice tells the
// reader; this tells the developer, once, what to configure. It reuses the notice's own
// coverage data (`detectFontSubstitutions`), so it adds no font resolution of its own.
//
// A host that listens for diagnostics hears the same fact as a `font.failed` diagnostic with
// the `font.missing` code, and then the console stays quiet. The `[fonts]` warnings of
// `@docx-editor.dev/fonts` follow the same rule: they warn only when no handler is set.

import type { FontConfiguration } from '../contracts/editor-fonts.ts';
import {
  FALLBACK_FACE_FAMILIES,
  PACKAGED_SUBSTITUTE_FAMILIES,
} from '../layout/font-fallback-rules.ts';

/** The guide section that the warning links to. */
export const FONT_SETUP_GUIDE_URL =
  'https://docx-editor.dev/docs/2.x/guides/fonts#recommended-setup';

/** Families the warning names before it counts the rest. */
const LISTED_FAMILIES = 3;
/** The longest family name the warning prints. The name comes from the file. */
const MAX_NAME_LENGTH = 64;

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

/** What the warning describes. */
export interface FontSetupState {
  /** The families that text uses with no exact font file, in document order. */
  readonly families: readonly string[];
  /** The families of `families` that a fallback face serves, case-folded. */
  readonly substituted: ReadonlySet<string>;
  /** Whether the host configured any font source. */
  readonly configured: boolean;
  /** Whether the configured sources are packaged faces only. */
  readonly packagedOnly: boolean;
  /** Whether a canvas measures text that has no font file. Without one, fixed metrics do. */
  readonly canvas: boolean;
}

/** A family name as the console prints it: no control characters, bounded length. */
function printable(family: string): string {
  const clean = family.replace(/\p{Cc}/gu, '').trim();
  return clean.length > MAX_NAME_LENGTH ? `${clean.slice(0, MAX_NAME_LENGTH)}…` : clean;
}

/** The warning text for one set of families. */
export function fontSetupWarningMessage(state: FontSetupState): string {
  const { families } = state;
  const shown =
    families.length > LISTED_FAMILIES ? families.slice(0, LISTED_FAMILIES - 1) : families;
  const rest = families.length - shown.length;
  const list = `${shown.map(printable).join(', ')}${rest > 0 ? ` (+${rest} more)` : ''}`;
  const substituted = families.filter((family) =>
    state.substituted.has(family.toLowerCase())
  ).length;
  const measured = state.canvas ? 'browser measurement' : 'fixed measurement';
  const uses =
    substituted === 0
      ? measured
      : substituted === families.length
        ? 'a fallback font'
        : `a fallback font or ${measured}`;
  const lead = state.configured ? '' : 'No font sources are configured. ';
  const packaged = state.packagedOnly
    ? ` packagedFonts() covers only ${PACKAGED_FAMILY_COUNT} families.`
    : '';
  const fix = state.configured
    ? 'Add googleFonts() or your own font files'
    : 'Add packagedFonts() and googleFonts(), or your own font files';
  return (
    `[docx-editor] ${lead}No font file for: ${list}.${packaged} Text in these fonts uses ` +
    `${uses}, so line and page breaks can differ from the original. ${fix}: ` +
    FONT_SETUP_GUIDE_URL
  );
}

export interface FontSetupWarningOptions {
  /** The current state, or null while fonts still resolve or no document is laid out. */
  readonly read: () => FontSetupState | null;
  /** Reports the `font.missing` diagnostic. */
  readonly report: () => void;
  /** Whether a host listens for diagnostics. Then the console stays quiet. */
  readonly handled: () => boolean;
  /** Injectable for tests; defaults to `console.warn`. */
  readonly warn?: (message: string) => void;
}

/**
 * A check to run when font resolution settles. It reports once for each family that it has
 * not reported before, so a relayout, an edit, or the same set again stays quiet.
 */
export function createFontSetupWarning(options: FontSetupWarningOptions): () => void {
  const reported = new Set<string>();
  // `%s` keeps a `%` in a file-derived family name from acting as a format directive.
  const warn = options.warn ?? ((message: string) => console.warn('%s', message));
  return () => {
    const state = options.read();
    if (!state || state.families.length === 0) return;
    const folded = state.families.map((family) => family.toLowerCase());
    if (folded.every((family) => reported.has(family))) return;
    for (const family of folded) reported.add(family);
    options.report();
    if (!options.handled()) warn(fontSetupWarningMessage(state));
  };
}
