// How the editor uses fonts that are installed on the reader's computer.
//
// The editor resolves each family a document names (`w:rFonts`, `CT_Fonts`, Part 1, 17.3.2.26)
// in four tiers, in this order:
//
// 1. A font file from the document or the app: exact, the same on every computer.
// 2. A metric-compatible substitute: silent, because line breaks match.
// 3. A font installed on the computer: the browser draws it and the canvas measures it.
// 4. Missing: the family renders in its fallback face and the font notice lists it.
//
// `localFonts` changes only tier 3. Part 1, 17.8.2 (Font Substitution) leaves the choice of a
// substitute to the application, so this order is the editor's policy.

import { withoutInstalledFamilies } from '../layout/installed-font-policy.ts';
import { tryCreateBrowserCanvasContext } from './browser-canvas-context.ts';
import { createLocalFontProbe } from './font-availability.ts';

/**
 * How the editor uses fonts that are installed on the reader's computer, for a family that no
 * font source and no metric-compatible substitute serves.
 *
 * - `'off'`: never. The family renders in its fallback face and the font notice lists it.
 *   Line breaks then do not depend on the fonts of the computer.
 * - `'detect'` (default): use the installed font. The browser draws it and the canvas measures
 *   it. No permission is needed.
 *
 * @public
 */
export type LocalFontsMode = 'off' | 'detect';

const MODES: ReadonlySet<string> = new Set<LocalFontsMode>(['off', 'detect']);

/**
 * The mode a host configured. An unknown value keeps the default and says so once on the
 * console, so that a typo never turns installed fonts off or on silently.
 */
export function localFontsModeOf(value: unknown): LocalFontsMode {
  if (value === undefined) return 'detect';
  if (typeof value === 'string' && MODES.has(value)) return value as LocalFontsMode;
  console.warn(
    `[docx-editor] localFonts: unsupported value ${JSON.stringify(String(value))}; ` +
      `use 'off' or 'detect'. The editor uses 'detect'.`
  );
  return 'detect';
}

/** The installed-font state of one editor. */
export interface LocalFonts {
  readonly mode: LocalFontsMode;
  /**
   * Whether the computer draws `family` itself (tier 3). Always false in `'off'`. Without a
   * canvas (headless), every family counts as installed in `'detect'`: there is no evidence
   * that a face is missing.
   */
  installed(family: string): boolean;
  /** Drop the probe: it answers for the font set of one window. */
  forget(): void;
  /** The paint and measure alias lookup, marked so the stacks follow the mode. */
  alias<T extends (family: string) => string | undefined>(lookup: T): T;
  /**
   * A lookup for a surface that has no registered face, or undefined when the default stacks
   * already follow the mode. In `'off'` the stacks need the mark even without an alias.
   */
  bareAlias(): ((family: string) => string | undefined) | undefined;
}

/** The installed-font state over the attached container's window. */
export function createLocalFonts(
  mode: LocalFontsMode,
  container: () => HTMLElement | null
): LocalFonts {
  let probe: ((family: string) => boolean) | null = null;
  return {
    mode,
    installed(family) {
      if (mode === 'off') return false;
      const element = container();
      probe ??= createLocalFontProbe(
        element ? tryCreateBrowserCanvasContext(element.ownerDocument) : null
      );
      return probe(family);
    },
    forget() {
      probe = null;
    },
    alias: (lookup) => (mode === 'off' ? withoutInstalledFamilies(lookup) : lookup),
    bareAlias: () => (mode === 'off' ? withoutInstalledFamilies(() => undefined) : undefined),
  };
}
