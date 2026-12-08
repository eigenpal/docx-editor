// How the editor uses fonts that are installed on the reader's computer.
//
// The editor resolves each family a document names (`w:rFonts`, `CT_Fonts`, Part 1, 17.3.2.26)
// in four tiers, in this order:
//
// 1. A font file from the document or the app: exact, the same on every computer.
// 2. A metric-compatible substitute: silent, because line breaks match.
// 3. A font installed on the computer: the browser draws it. The canvas measures it, or in
//    `'read'` mode HarfBuzz measures its file (`local-font-files.ts`) once the reader allows
//    font access.
// 4. Missing: the family renders in its fallback face and the font notice lists it.
//
// `localFonts` changes only tier 3. Part 1, 17.8.2 (Font Substitution) leaves the choice of a
// substitute to the application, so this order is the editor's policy.

import type { FontConfiguration, FontSource } from '../contracts/editor-fonts.ts';
import type { FontConfigurationFragment } from './font-composition.ts';
import { fontShapingPolicy } from '../layout/font-shaping-policy.ts';
import type { FontShapingOptions } from '../layout/font-shaping-policy.ts';
import { withoutInstalledFamilies } from '../layout/installed-font-policy.ts';
import { tryCreateBrowserCanvasContext } from './browser-canvas-context.ts';
import { createLocalFontProbe, probeableFontName } from './font-availability.ts';
import { hostWindowOf } from './host-realm.ts';
import {
  createLocalFontFiles,
  type LocalFontAccess,
  type LocalFontWindow,
} from './local-font-files.ts';

export type { LocalFontAccess };

/**
 * How the editor uses fonts that are installed on the reader's computer, for a family that no
 * font source and no metric-compatible substitute serves.
 *
 * - `'off'`: never. The editor does not draw or measure the declared family from the computer.
 *   The family renders in its fallback face and the font notice lists it. The fallback stacks
 *   can still name installed faces, so the same line breaks on every computer also need font
 *   sources, for example `packagedFonts()`, `googleFonts()`, or `loadFonts()`.
 * - `'detect'` (default): use the installed font. The browser draws it and the canvas measures
 *   it. No permission is needed.
 * - `'read'`: as `'detect'`, and read the font file when the browser grants the `local-fonts`
 *   permission to the origin, so that HarfBuzz measures it. The editor never prompts by
 *   itself. While the permission is not granted, the font notice offers an Allow button, and
 *   the browser prompts when the reader clicks it (`editor.requestLocalFontAccess()`).
 *   Chromium desktop browsers only; other browsers keep the `'detect'` behavior.
 *
 * @public
 */
export type LocalFontsMode = 'off' | 'detect' | 'read';

const MODES: ReadonlySet<string> = new Set<LocalFontsMode>(['off', 'detect', 'read']);

/** Whether `value` is a mode. A setter refuses anything else and keeps the current mode. */
export function isLocalFontsMode(value: unknown): value is LocalFontsMode {
  return typeof value === 'string' && MODES.has(value);
}

/** Why a switch to `next` is refused, or undefined for a mode. The mode stays `current`. */
export function localFontsModeRefusal(next: unknown, current: LocalFontsMode): string | undefined {
  if (isLocalFontsMode(next)) return undefined;
  return (
    `localFonts: unsupported value ${JSON.stringify(String(next))}; use 'off', 'detect', ` +
    `or 'read'. The mode stays '${current}'.`
  );
}

/**
 * The mode a host configured. An unknown value keeps the default and says so once on the
 * console, so that a typo never turns installed fonts off or on silently.
 */
export function localFontsModeOf(value: unknown): LocalFontsMode {
  if (value === undefined) return 'detect';
  if (isLocalFontsMode(value)) return value;
  console.warn(
    `[docx-editor] localFonts: unsupported value ${JSON.stringify(String(value))}; ` +
      `use 'off', 'detect', or 'read'. The editor uses 'detect'.`
  );
  return 'detect';
}

/** The installed-font state of one editor. */
export interface LocalFonts {
  readonly mode: LocalFontsMode;
  /**
   * Switch the mode while the editor runs. Leaving `'read'` forgets the faces read from
   * installed files. Returns whether faces were dropped; the caller relays out.
   */
  setMode(mode: LocalFontsMode): boolean;
  /** A new document: forget the faces and the families of the previous one. */
  reset(): boolean;
  /**
   * Whether the computer draws `family` itself (tier 3). Always false in `'off'`. Without a
   * canvas (headless), every family counts as installed in `'detect'`: there is no evidence
   * that a face is missing.
   */
  installed(family: string): boolean;
  /**
   * Whether the font notice counts `family` as installed. With a canvas, as {@link installed}.
   * A detached editor answers with the canvas of its last window. Without one (headless), layout gives each family with no font file its fallback face, so
   * no family counts and the notice names the families of the `font.missing` diagnostic. A
   * name that the probe never tests stays out, as with a canvas. Only document families are
   * asked about, so no list of the fonts on the computer comes out. The families come from
   * `w:rFonts` (`CT_Fonts`, Part 1, 17.3.2.26).
   */
  noticeInstalled(family: string): boolean;
  /**
   * Drop the probe: it answers for the font set of one window. The permission watch moves to
   * the window of the container, when there is one.
   */
  forget(): void;
  /** The paint and measure alias lookup, marked so the stacks follow the mode. */
  alias<T extends (family: string) => string | undefined>(lookup: T): T;
  /**
   * A lookup for a surface that has no registered face, or undefined when the default stacks
   * already follow the mode. In `'off'` the stacks need the mark even without an alias.
   */
  bareAlias(): ((family: string) => string | undefined) | undefined;
  /**
   * `'read'` only: offer the rendered families with no font file. They are read when
   * permitted: installed ones, and missing ones that the computer has under another name.
   */
  consider(rendered: readonly string[], covered: (family: string) => boolean): void;
  /** The read of installed files in flight, or null. */
  reading(): Promise<void> | null;
  /** The faces read from installed files, for the normal admission path. */
  sources(): readonly FontSource[];
  /** Whether `source` came from an installed file: its refusal is not an error. */
  isLocal(source: { readonly id: string }): boolean;
  /**
   * Wrap one load's composition so the faces read from installed files join it last. `refused`
   * records a local face that admission refused and tells whether it was local: a refused local
   * face is left out of later compositions and is never reported as a font error.
   */
  composer(compose: Compose): { compose: Compose; refused(source: FontSource): boolean };
  access(): Promise<LocalFontAccess>;
  /** The last permission state seen, for the snapshot; `'disabled'` outside `'read'`. */
  knownAccess(): LocalFontAccess | undefined;
  /** Ask for the grant from a click ({@link LocalFontFiles.request}). */
  request(): Promise<LocalFontAccess>;
  dispose(): void;
}

type Compose = (
  sources: readonly FontSource[],
  own: FontConfigurationFragment
) => FontConfiguration;

/**
 * `composed` with the local faces of the families it has no face or substitution for. Tier 3
 * never replaces tiers 1 and 2, so a family that any other origin serves keeps that face.
 */
export function withLocalFaces(
  composed: FontConfiguration,
  local: readonly FontSource[]
): FontConfiguration {
  if (local.length === 0) return composed;
  const fold = (family: string) => family.trim().toLowerCase();
  const served = new Set([
    ...composed.sources.map((source) => fold(source.request.family)),
    ...(composed.substitutions ?? []).map((route) => fold(route.from.family)),
  ]);
  const extra = local.filter((source) => !served.has(fold(source.request.family)));
  return extra.length === 0 ? composed : { ...composed, sources: [...composed.sources, ...extra] };
}

/**
 * The installed-font state over the attached container's window. `changed` runs when faces read
 * from installed files arrive or go (`dropped`), so the editor resolves its fonts again.
 */
export function createLocalFonts(
  initialMode: LocalFontsMode,
  container: () => HTMLElement | null,
  options: {
    readonly fontShaping?: FontShapingOptions;
    readonly changed?: (dropped: boolean) => void;
    readonly accessChanged?: () => void;
  } = {}
): LocalFonts {
  let mode = initialMode;
  let probe: ((family: string) => boolean) | null = null;
  /** Whether `probe` measures with a canvas. Without one, it answers true for every family. */
  let canvasProbe = false;
  /** The last probe that measured with a canvas. A detached editor still answers with it. */
  let lastCanvasProbe: ((family: string) => boolean) | null = null;
  /** The last window the editor was in: a detached editor still answers for it. */
  let lastWindow: LocalFontWindow | null = null;
  const files = createLocalFontFiles({
    enabled: () => mode === 'read',
    // Activation and Permissions Policy belong to the window the editor is mounted in, which
    // can be a pop-out window or an iframe (`host-realm.ts`).
    hostWindow: () => {
      const element = container();
      if (element) lastWindow = hostWindowOf(element) as unknown as LocalFontWindow;
      return lastWindow;
    },
    maxFontBytes: fontShapingPolicy(options.fontShaping).maxFontBytes,
    changed: (dropped) => options.changed?.(dropped),
    ...(options.accessChanged ? { accessChanged: options.accessChanged } : {}),
  });
  const probeNow = (): ((family: string) => boolean) => {
    if (probe) return probe;
    const element = container();
    const context = element ? tryCreateBrowserCanvasContext(element.ownerDocument) : null;
    canvasProbe = context !== null;
    probe = createLocalFontProbe(context);
    if (canvasProbe) lastCanvasProbe = probe;
    return probe;
  };
  const installed = (family: string): boolean => mode !== 'off' && probeNow()(family);
  return {
    get mode() {
      return mode;
    },
    setMode(next) {
      if (next === mode) return false;
      mode = next;
      if (next !== 'read') return files.reset();
      if (container()) files.resume(); // learn the state, so the notice can offer the button
      return false;
    },
    reset: files.reset,
    installed,
    noticeInstalled: (family) => {
      if (mode === 'off') return false;
      const answer = probeNow();
      if (canvasProbe) return answer(family);
      // Detached from a window that had a canvas: that window's fonts still answer.
      if (!container() && lastCanvasProbe) return lastCanvasProbe(family);
      return !probeableFontName(family);
    },
    forget() {
      probe = null;
      files.detach();
      if (container()) files.resume();
    },
    alias: (lookup) => (mode === 'off' ? withoutInstalledFamilies(lookup) : lookup),
    bareAlias: () => (mode === 'off' ? withoutInstalledFamilies(() => undefined) : undefined),
    consider(rendered, covered) {
      if (mode !== 'read') return;
      files.consider(rendered.filter((family) => !covered(family)));
    },
    sources: files.sources,
    reading: files.reading,
    isLocal: files.isLocal,
    composer(compose) {
      const refused = new Set<string>();
      return {
        compose: (sources, own) =>
          withLocalFaces(
            compose(sources, own),
            files.sources().filter((source) => !refused.has(source.id))
          ),
        refused: (source) => files.isLocal(source) && (refused.add(source.id), true),
      };
    },
    access: files.access,
    knownAccess: files.knownAccess,
    request: files.request,
    dispose: files.dispose,
  };
}
