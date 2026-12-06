// The catalog as files: one content-addressed key per face, for hosts that serve the files.
//
// A key is `<SHA-256 hex>.<ttf|otf>`. It is the only value a host puts in a URL. It has
// three useful properties:
//
//   - A server validates it with one regex. A path with `..`, a slash, or an encoded byte
//     cannot match, so path traversal cannot be expressed.
//   - The bytes behind a key are fixed by the key itself. A response is immutable, and any
//     server can check a file without the catalog.
//   - The four upstream revisions the catalog pins disappear from the URL.
//
// This module holds no fetch code. The browser entry and the server entries both read it.

import { GOOGLE_CJK_FACES } from './google-cjk.ts';
import { GOOGLE_FONT_CATALOG, type GoogleFontFace } from './google-catalog.generated.ts';

/**
 * One file of the pinned catalog. `key` is the only value a host puts in a URL.
 *
 * @public
 */
export interface GoogleFontFile {
  /** `<64 hex digits of SHA-256>.<ttf|otf>`. Content-addressed and safe as one path segment. */
  readonly key: string;
  /** The family the file serves, for example `Carlito`. */
  readonly family: string;
  /** The CSS weight of the face: 400 or 700. */
  readonly weight: 400 | 700;
  /** Whether the face is upright or italic. */
  readonly style: 'normal' | 'italic';
  /** The exact size of the file. */
  readonly byteLength: number;
  /** `sha256:<64 hex digits>`, the digest of the file. */
  readonly hash: string;
}

/**
 * Which catalog files {@link googleFontFiles} lists.
 *
 * @public
 */
export interface GoogleFontFilesOptions {
  /**
   * Only these families, by the name of the face that serves them (`Carlito`, `Noto Sans JP`).
   * Case does not matter. Omitted, every family.
   */
  readonly families?: readonly string[];
  /** Include the four Chinese, Japanese, and Korean faces (23.6 MB). Defaults to `false`. */
  readonly cjk?: boolean;
}

/** The shape of a catalog key. Lowercase hex only, one segment, no query. @internal */
export const GOOGLE_FONT_FILE_KEY = /^[0-9a-f]{64}\.(?:ttf|otf)$/;

const filesByFace = new Map<GoogleFontFace, GoogleFontFile>();

/** The file record of one catalog or CJK face. @internal */
export function googleFontFileOf(face: GoogleFontFace): GoogleFontFile {
  let file = filesByFace.get(face);
  if (!file) {
    const hex = face.hash.slice('sha256:'.length);
    const extension = face.url.endsWith('.otf') ? 'otf' : 'ttf';
    file = Object.freeze({
      key: `${hex}.${extension}`,
      family: face.family,
      weight: face.weight,
      style: face.style,
      byteLength: face.byteLength,
      hash: face.hash,
    });
    filesByFace.set(face, file);
  }
  return file;
}

/**
 * The files of the pinned catalog, for a host that serves them from its own server.
 *
 * Use the result to build a mirror or a preload list. Each file's `key` is the last path
 * segment that `googleFonts({ source })` requests. Never build a URL from a family name that
 * a document supplies.
 *
 * @example List the files of two families
 * ```ts
 * import { googleFontFiles } from '@docx-editor.dev/fonts/google';
 *
 * const keys = googleFontFiles({ families: ['Carlito', 'Caladea'] }).map((file) => file.key);
 * ```
 *
 * @public
 */
export function googleFontFiles(options: GoogleFontFilesOptions = {}): readonly GoogleFontFile[] {
  const families = options.families
    ? new Set(options.families.map((family) => family.trim().toLowerCase()))
    : null;
  const faces = options.cjk ? [...GOOGLE_FONT_CATALOG, ...GOOGLE_CJK_FACES] : GOOGLE_FONT_CATALOG;
  return Object.freeze(
    faces
      .filter((face) => !families || families.has(face.family.toLowerCase()))
      .map(googleFontFileOf)
  );
}

/** Each file with the pinned upstream URL it comes from, keyed by its key. @internal */
export function googleFontUpstreams(
  cjk: boolean
): ReadonlyMap<string, { readonly file: GoogleFontFile; readonly url: string }> {
  const faces = cjk ? [...GOOGLE_FONT_CATALOG, ...GOOGLE_CJK_FACES] : GOOGLE_FONT_CATALOG;
  return new Map(
    faces.map((face) => {
      const file = googleFontFileOf(face);
      return [file.key, { file, url: face.url }] as const;
    })
  );
}
