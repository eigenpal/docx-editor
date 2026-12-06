// Whether the CSS font stacks of paint and canvas measurement may name a declared family that
// only the reader's computer can supply.
//
// The editor resolves a family in four tiers: a font file from the document or the app, a
// metric-compatible substitute, a font installed on the computer, and missing. The third tier
// exists only because a stack names the declared family: the browser then draws and measures
// an installed face of that name. With `localFonts: 'off'` the host wants layout that does not
// depend on the computer, so the stacks leave the declared family out and the run falls
// through to its fallback stack, as a missing family does.
//
// The policy travels with the alias lookup that paint and the canvas measurer already share
// (`glyph-fallback-aliases.ts`), so the two stacks cannot disagree about it.
//
// Part 1, 17.8.2 (Font Substitution) leaves the choice of a substitute face to the
// application, so this tier order is the editor's policy, not a requirement of the standard.

type FontAliasLookup = (family: string) => string | undefined;

const withoutInstalled = new WeakSet<FontAliasLookup>();

/** Mark `lookup` so the stacks built from it never name a declared family by itself. */
export function withoutInstalledFamilies<T extends FontAliasLookup>(lookup: T): T {
  withoutInstalled.add(lookup);
  return lookup;
}

/** Whether a stack built from `lookup` may name the declared family (the default). */
export function usesInstalledFamilies(lookup: FontAliasLookup | undefined): boolean {
  return !lookup || !withoutInstalled.has(lookup);
}

/** The generic face a stack ends in when every named entry is left out. */
const GENERIC_FALLBACK = 'sans-serif';

/**
 * `stack` without the entries that name `family`, compared case-folded. The stacks are engine
 * constants, so a comma always separates two entries. A family of the fallback stack itself
 * (Calibri in the default stack) must not come back through it.
 */
export function stackWithoutFamily(stack: string, family: string): string {
  const folded = family.trim().toLowerCase();
  const kept = stack
    .split(',')
    .map((entry) => entry.trim())
    .filter((entry) => entry.length > 0 && entry.replace(/^"|"$/g, '').toLowerCase() !== folded);
  return kept.length > 0 ? kept.join(', ') : GENERIC_FALLBACK;
}
