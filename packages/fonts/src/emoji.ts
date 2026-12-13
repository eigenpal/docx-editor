/**
 * On-demand emoji fonts for editors and exports.
 * @packageDocumentation
 * @public
 */
import { EMOJI_FACES } from './emoji-catalog.ts';
import { fetchFontFile, fontFileFailure } from './byte-cache.ts';
import { markResolver, type FontResolverMark } from './resolver-mark.ts';
import type {
  DefaultFontLoadFailure,
  DefaultFontSource,
  DefaultFontsFragment,
  FontOriginRequest,
} from './index.ts';

export type {
  DefaultFontFaceRequest,
  DefaultFontLoadFailure,
  DefaultFontSource,
  DefaultFontsFragment,
  DefaultFontSubstitution,
  FontOriginRequest,
  FontResolverMark,
  ResolvedFontFace,
} from './index.ts';

/** Options for the optional emoji font source. @public */
export interface EmojiFontsOptions {
  /** Directory containing the font files. Defaults to the pinned files on jsDelivr. */
  readonly source?: string | URL;
  /** Limit requests to these families. Defaults to both. */
  readonly families?: readonly ('Twemoji Mozilla' | 'Noto Emoji')[];
  /** Supply a custom transport or cache. Defaults to the global fetch function. */
  readonly fetcher?: typeof fetch;
  /** Called once for each failed font request. */
  readonly onFailure?: (failure: DefaultFontLoadFailure) => void;
}

/** A font resolver that loads requested emoji faces. @public */
export type EmojiFontsResolver = ((request: FontOriginRequest) => Promise<DefaultFontsFragment>) &
  FontResolverMark;

/**
 * Fetch emoji fonts on demand. To avoid third-party requests, set `source` to your own directory.
 * The editor tries Twemoji Mozilla before Noto Emoji.
 * @public
 */
export function emojiFonts(options: EmojiFontsOptions = {}): EmojiFontsResolver {
  let base: string | undefined;
  if (options.source !== undefined) {
    const source = String(options.source);
    let end = source.length;
    while (end > 0 && source[end - 1] === '/') end--;
    base = source.slice(0, end);
  }
  const enabled = EMOJI_FACES.filter(
    (face) => !options.families || options.families.includes(face.family)
  );
  return markResolver(async ({ families, resolvedFaces, signal }: FontOriginRequest) => {
    signal?.throwIfAborted();
    const wanted = new Set(families.map((name) => name.trim().toLowerCase()));
    for (const face of resolvedFaces ?? []) {
      if (face.weight === 400 && face.style === 'normal')
        wanted.delete(face.family.trim().toLowerCase());
    }
    const requested = enabled.filter((face) => wanted.has(face.family.toLowerCase()));
    const results = await Promise.all(
      requested.map(async (face) => {
        const request = { family: face.family, weight: 400, style: 'normal' } as const;
        try {
          const bytes = await fetchFontFile(
            {
              ...face,
              url: base === undefined ? face.url : `${base}/${face.key}`,
              source: 'catalogued',
            },
            options.fetcher ?? globalThis.fetch,
            signal
          );
          return {
            source: { request, id: `emoji:${face.file}`, bytes, hash: face.hash, faceIndex: 0 },
          };
        } catch (error) {
          signal?.throwIfAborted();
          const failure = {
            family: face.family,
            file: face.file,
            request,
            diagnostic: error instanceof Error ? error.message : String(error),
            ...fontFileFailure(error),
          };
          return { failure };
        }
      })
    );
    const failures: DefaultFontLoadFailure[] = [];
    const sources: DefaultFontSource[] = [];
    for (const result of results) {
      if (result.source) sources.push(result.source);
      else {
        failures.push(result.failure);
        options.onFailure?.(result.failure);
      }
    }
    return { sources, substitutions: [], failures };
  });
}
