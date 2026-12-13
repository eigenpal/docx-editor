// The paint aliases of the glyph fallback faces, carried with a font alias lookup.
//
// Layout shapes a character that a run's face lacks in the first glyph fallback face that
// covers it (`glyph-fallback-shaper.ts`). The browser must draw it in the same face, so the
// CSS font stack of a run names the aliases of those faces right behind the run's own alias,
// in the order the shaper tries them. The canvas measurer and the painter both build their
// stack from one alias lookup, so the aliases travel with that lookup: a host attaches them
// once, and the two stacks cannot differ.
//
// The shaper puts a face that declares the run's script first (`orderFacesForScript`): a math
// face maps the basic Arabic letters but cannot join them. The browser takes the first face in
// the stack that covers a character, so the stack of a run puts the same faces first, or the
// browser draws isolated Arabic letters in the math face, wider than the line laid out.
// This applies when the run's complex script font (`w:rFonts` `w:cs`, `CT_Fonts`, ECMA-376
// Part 1 §17.3.2.26) lacks the letters and the glyph fallback faces draw them.

import { fallsBackPerCluster } from './font-script-support.ts';
import { stackWithoutFamily, usesInstalledFamilies } from './installed-font-policy.ts';
import { layoutShapingScriptOf } from './layout-run-shape.ts';
import type { ResolvedRunStyle } from './run-style.ts';

type FontAliasLookup = (family: string) => string | undefined;

/** Whether the face under an alias declares GSUB lookups for an ISO 15924 script. */
export type AliasDeclaresScript = (alias: string, script: string) => boolean;

interface HeldAliases {
  /** The existing order for text that falls back per cluster. */
  readonly textStack: string;
  readonly aliases: readonly string[];
  readonly declares?: AliasDeclaresScript;
  readonly arabicUpright?: (alias: string, weight: number) => string | undefined;
  /**
   * The alias of the text face that draws only the Latin letters, digits, and punctuation
   * (`TEXT_GLYPH_FALLBACK_RANGE`). It leads the glyph fallback faces of a run whose script
   * falls back per cluster, as the shaper tries the text face first for those characters.
   */
  readonly text?: string;
}

/** The same bound the stack builders apply to an alias: engine-minted, never file-derived. */
const ALIAS_NAME = /^[\p{L}\p{N}\p{M} \-.+_,;]{1,64}$/u;

const aliasesByLookup = new WeakMap<FontAliasLookup, HeldAliases>();

/**
 * Attach the aliases of the held glyph fallback faces, in fallback order, to `lookup`.
 * `declares` tells the scripts each face can shape; without it the order stays as given.
 */
export function withGlyphFallbackAliases<T extends FontAliasLookup>(
  lookup: T,
  aliases: readonly (string | undefined)[],
  declares?: AliasDeclaresScript,
  text?: string,
  arabicUpright?: HeldAliases['arabicUpright']
): T {
  const held = [...new Set(aliases.filter((alias): alias is string => !!alias))].filter((alias) =>
    ALIAS_NAME.test(alias)
  );
  if (held.length > 0)
    aliasesByLookup.set(lookup, {
      aliases: Object.freeze(held),
      textStack:
        (text && ALIAS_NAME.test(text) ? `"${text}", ` : '') +
        held.map((alias) => `"${alias}", `).join(''),
      ...(declares ? { declares } : {}),
      ...(arabicUpright ? { arabicUpright } : {}),
      ...(text && ALIAS_NAME.test(text) ? { text } : {}),
    });
  return lookup;
}

/**
 * The CSS font-family entries of the glyph fallback faces of `lookup`, each followed by a
 * comma, or an empty string. `after` is the run's own alias, which the list must not repeat.
 * With the run's shaping `script`, the faces that declare it come first, in the shaper's order.
 */
export function glyphFallbackStackOf(
  lookup: FontAliasLookup | undefined,
  after?: string,
  script?: string
): string {
  const held = lookup && aliasesByLookup.get(lookup);
  if (!held) return '';
  // For the usual w:rFonts stack (CT_Fonts, ECMA-376 Part 1, 17.3.2.26)
  // the run's own face is outside the fallback list. Keep the script-specific
  // path for complex scripts and exclude a repeated alias there as before.
  if (
    (!script || fallsBackPerCluster(script)) &&
    (after === undefined || !held.aliases.includes(after))
  )
    return held.textStack;
  const aliases = held.aliases.filter((alias) => alias !== after);
  const declares = held.declares;
  const declaring =
    script && declares && !fallsBackPerCluster(script)
      ? aliases.filter((alias) => safeDeclares(declares, alias, script))
      : [];
  const ordered =
    declaring.length === 0 || declaring.length === aliases.length
      ? aliases
      : [...declaring, ...aliases.filter((alias) => !declaring.includes(alias))];
  // The shaper tries the text face first for a Latin letter, digit, or punctuation mark when
  // the run's script falls back per cluster. The text alias covers only those characters, so
  // every other character still takes the faces after it, in the order above.
  const text = held.text && (!script || fallsBackPerCluster(script)) ? [held.text] : [];
  return [...text, ...ordered].map((alias) => `"${alias}", `).join('');
}

function safeDeclares(declares: AliasDeclaresScript, alias: string, script: string): boolean {
  try {
    return declares(alias, script);
  } catch {
    return false; // a face whose tables cannot be read keeps its place
  }
}

/**
 * The CSS font-family list of a run: its alias (the bytes layout shaped it in), the glyph
 * fallback faces, the declared family, then the `stack` that an unresolved name falls back to.
 * Without an alias the declared family leads. A lookup marked by `withoutInstalledFamilies`
 * leaves the declared family out. The caller validates `family` and `alias`.
 */
export function fontFamilyStack(
  lookup: FontAliasLookup | undefined,
  alias: string | null | undefined,
  family: string,
  stack: string,
  style?: ResolvedRunStyle,
  text = ''
): string {
  const script = style && layoutShapingScriptOf(style, text);
  // Whole-run fallback for w:iCs (CT_OnOff, ECMA-376 Part 1, 17.3.2.17)
  // measures the spaces with the Arabic letters. Name that face first,
  // or CSS takes the spaces from the italic face and shifts the next word.
  const upright =
    script === 'Arab' && style?.italic && alias && lookup && /\p{Script=Arabic}/u.test(text)
      ? aliasesByLookup.get(lookup)?.arabicUpright?.(alias, style.bold ? 700 : 400)
      : undefined;
  const lead = upright && ALIAS_NAME.test(upright) ? `"${upright}", ` : '';
  const glyphFallbacks = glyphFallbackStackOf(lookup, alias ?? undefined, script);
  // `localFonts: 'off'`: the declared name never reaches the browser, so an installed face of
  // that name can neither draw nor measure the run (`installed-font-policy.ts`).
  if (!usesInstalledFamilies(lookup)) {
    const rest = stackWithoutFamily(stack, family);
    return alias ? `${lead}"${alias}", ${glyphFallbacks}${rest}` : `${glyphFallbacks}${rest}`;
  }
  return alias
    ? `${lead}"${alias}", ${glyphFallbacks}"${family}", ${stack}`
    : `"${family}", ${glyphFallbacks}${stack}`;
}
