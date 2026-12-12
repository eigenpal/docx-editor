// The editor's font configuration contract. Split from `editor.ts`, which re-exports it.

// One type with the substitution table, so each entry point names the same symbol.
import type { FontSubstituteMatch } from '../layout/font-substitution-table.ts';
export type { FontSubstituteMatch };

/** A concrete font face requested by authored document content. */
export interface FontFaceRequest {
  readonly family: string;
  readonly weight: number;
  readonly style: 'normal' | 'italic';
}

/** Immutable, byte-backed font face supplied to layout and browser paint. */
export interface FontSource {
  readonly request: FontFaceRequest;
  readonly id: string;
  readonly bytes: Uint8Array;
  readonly hash: string;
  readonly faceIndex: number;
  readonly availability?: 'available' | 'forbidden';
}

/** An explicit authored-font substitution. No implicit platform fallback is performed. */
export interface FontSourceSubstitution {
  readonly from: FontFaceRequest;
  readonly to: FontFaceRequest;
  /**
   * How closely `to` keeps the widths of `from`. Omitted means `metric`. The font notice and
   * PDF export report a family substituted with `similar` or `coverage`, because its line and
   * page breaks can differ from the original.
   */
  readonly match?: FontSubstituteMatch;
  /** Line-box metrics of the requested face, expressed as em ratios. */
  readonly lineMetrics?: {
    readonly heightEm: number;
    readonly baselineEm: number;
  };
}

/**
 * Public font source configuration sampled when an adapter mounts. It must be immutable for that
 * editor lifetime; remount the adapter to replace bytes or substitutions atomically.
 */
export interface FontConfiguration {
  /** Selectable provider families, independent of loaded bytes. Listing them performs no fetch. */
  readonly supportedFamilies?: readonly string[];
  readonly epoch: number;
  readonly maxFontBytes: number;
  readonly sources: readonly FontSource[];
  readonly substitutions?: readonly FontSourceSubstitution[];
  readonly defaultFont: {
    readonly family: string;
    readonly sizeHalfPoints: number;
  };
  readonly language?: string;
}

/**
 * Why a font was not admitted.
 *
 * Distinguished rather than collapsed because the responses differ: `overLimit` and `malformed`
 * are the caller's own bytes, while `forbidden` and `hashMismatch` mean the source was not what
 * it claimed and the load should not be retried. `wasmUnavailable` alone is a HOST fault — the
 * shaper's WASM never loaded, `diagnostic` carries the remedy — surface it as a setup error.
 * `browserMeasuredFace` is a notice, not a refusal: the face loads and paints with its own
 * glyphs, and the browser measures it, because the shaper cannot apply its shaping rules (only
 * in `morx`, `kerx`, or `trak` tables) or a variation axis that the browser sets (`opsz`, or a
 * `wdth`, `slnt`, or `ital` default that differs from the browser's value). Line breaks can then
 * differ between platforms. `diagnostic` names the reason. Do not show it as a font failure.
 */
export type EditorFontErrorCode =
  | 'initializationFailed'
  | 'wasmUnavailable'
  | 'missing'
  | 'forbidden'
  | 'overLimit'
  | 'malformed'
  | 'hashMismatch'
  | 'metadataMismatch'
  | 'fontFaceLoadFailed'
  | 'unsupportedFaceIndex'
  | 'missingFont'
  | 'hashInvalid'
  | 'fontMismatch'
  | 'unsupportedFace'
  | 'browserMeasuredFace'
  | 'loadFailed';

/**
 * The state of the browser's `local-fonts` permission for this editor.
 *
 * - `'granted'`, `'prompt'`, `'denied'`: the permission state of the origin.
 * - `'unsupported'`: the browser has no Local Font Access API (for example Firefox, Safari,
 *   mobile browsers, or an insecure context). An editor that was never attached to an element
 *   does not know its window yet: `localFontAccess()` waits for the first attach, and answers
 *   `'unsupported'` when no attach comes within 5 seconds.
 * - `'blocked'`: a Permissions Policy blocks `local-fonts`, for example in a cross-origin
 *   iframe without `allow="local-fonts"`. A same-origin iframe inherits the permission.
 * - `'disabled'`: the editor's `localFonts` mode is not `'read'`.
 *
 * @public
 */
export type LocalFontAccess =
  'granted' | 'prompt' | 'denied' | 'unsupported' | 'blocked' | 'disabled';
