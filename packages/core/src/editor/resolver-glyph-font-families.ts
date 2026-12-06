import { numberingFontInputs } from './numbering-font-inputs.ts';
import type { OoxmlElement } from '../store/package/ooxml-tree.ts';
import type { ThemeFonts } from '../layout/run-style.ts';
import { createEastAsianLanguageFontScanner } from '../layout/east-asian-font-families.ts';
import type { TreeDocxSessionView } from '../binding/tree-session-contract.ts';
import {
  symbolFieldFontFamilies,
  usedNumberingFontFamilies,
} from '../layout/synthesized-font-families.ts';

const cache = new WeakMap<
  TreeDocxSessionView,
  {
    eastAsianFonts: ReturnType<typeof createEastAsianLanguageFontScanner>;
    revision: number;
    families: readonly string[];
    numberingInputs: readonly string[];
    numberingFamilies: readonly string[];
    numberingRoot: OoxmlElement | null;
    stylesRoot: OoxmlElement | null;
    theme: ThemeFonts;
  }
>();

/** Each session's East Asian scanner, so a warm-up and the full read share its cache. */
const scanners = new WeakMap<
  TreeDocxSessionView,
  ReturnType<typeof createEastAsianLanguageFontScanner>
>();

function scannerOf(session: TreeDocxSessionView) {
  let scanner = scanners.get(session);
  if (!scanner) scanners.set(session, (scanner = createEastAsianLanguageFontScanner()));
  return scanner;
}

/**
 * Scan `blocks`, a run of body blocks, into the subtree caches that
 * {@link resolverGlyphFontFamilies} reads. The full read after a warm-up over the whole body
 * finds every block cached, so a caller can spread the first scan over several tasks.
 */
export function warmResolverGlyphFontFamilies(
  session: TreeDocxSessionView,
  blocks: readonly OoxmlElement[]
): void {
  scannerOf(session)(blocks, session.stylesRoot(), session.documentThemeFonts());
  symbolFieldFontFamilies(blocks);
  numberingFontInputs(blocks);
}

/**
 * {@link warmResolverGlyphFontFamilies} for rows `[from, to)` of one top-level body table, so a
 * long table's scan also runs in short tasks. Answers the table's row count.
 */
export function warmResolverGlyphFontTableRows(
  session: TreeDocxSessionView,
  table: OoxmlElement,
  from: number,
  to: number
): number {
  const rows = scannerOf(session).warmTableRows(
    table,
    from,
    to,
    session.stylesRoot(),
    session.documentThemeFonts()
  );
  // These two read every child with one scope, so a row can stand in for its table.
  const children = (table.children as readonly OoxmlElement[]).slice(from, to);
  symbolFieldFontFamilies(children);
  numberingFontInputs(children);
  return Math.max(rows, table.children.length);
}

/** Body blocks scanned per warm-up call, between deadline checks. */
const WARM_BATCH = 16;
/** Rows of one table scanned per warm-up call, between deadline checks. */
const WARM_ROWS = 32;

/**
 * The warm-up calls for body blocks `[from, to)` of `blocks`, each short enough for a deadline
 * to fall between two of them: plain blocks in batches, a table a few rows at a time and then
 * as a whole (its rows are cached by then).
 */
export function glyphFontWarmCalls(
  session: TreeDocxSessionView,
  blocks: readonly OoxmlElement[],
  from: number,
  to: number
): (() => void)[] {
  const calls: (() => void)[] = [];
  for (let start = from; start < to;) {
    const block = blocks[start]!;
    if (block.kind === 'table') {
      for (let row = 0; row < block.children.length; row += WARM_ROWS) {
        const first = row;
        calls.push(() => {
          warmResolverGlyphFontTableRows(session, block, first, first + WARM_ROWS);
        });
      }
      calls.push(() => warmResolverGlyphFontFamilies(session, [block]));
      start += 1;
      continue;
    }
    let end = start;
    while (end < to && end - start < WARM_BATCH && blocks[end]!.kind !== 'table') end += 1;
    const batch = blocks.slice(start, end);
    calls.push(() => warmResolverGlyphFontFamilies(session, batch));
    start = end;
  }
  return calls;
}

/** The top-level blocks of `session`'s main document body. */
export function bodyBlocksOf(session: Pick<TreeDocxSessionView, 'part'>): readonly OoxmlElement[] {
  const body = session.part().root.children.find((child) => child.kind === 'body');
  return body?.kind === 'body' ? (body.children as readonly OoxmlElement[]) : [];
}

/**
 * The story roots with the main document cut to body blocks `[from, to)`. With `from` 0 the
 * other stories (headers, footers, notes) stay whole: they are short, and the first pages show
 * them. With a later `from` they are left out, because an earlier call read them.
 */
function bodySliceRoots(
  session: TreeDocxSessionView,
  from: number,
  to: number
): readonly OoxmlElement[] {
  const main = session.part().root;
  const roots: OoxmlElement[] = [];
  for (const { root } of session.storyParts()) {
    if (root !== main) {
      if (from === 0) roots.push(root);
      continue;
    }
    roots.push({
      ...root,
      children: root.children.map((child) =>
        child.kind === 'body' ? { ...child, children: child.children.slice(from, to) } : child
      ),
    } as OoxmlElement);
  }
  return roots;
}

const prefixCache = new WeakMap<
  TreeDocxSessionView,
  {
    revision: number;
    limit: number;
    families: readonly string[];
    /** Marker faces of the blocks read so far, by case-folded name. */
    numbering: ReadonlyMap<string, string>;
  }
>();

/**
 * Rendered faces absent from declarations use the resolver's reserved share: East Asian faces
 * picked by `w:lang` (`CT_Language`, ECMA-376 Part 1 §17.3.2.20), the `\f` font of a SYMBOL field
 * (§17.16.5.61), and list marker fonts from `w:rFonts` (`CT_Fonts`, §17.3.2.26) in a numbering
 * level `w:lvl` (`CT_Lvl`, §17.9.6).
 *
 * With `bodyLimit`, only the first `bodyLimit` block-level children of `w:body` (`CT_Body`,
 * §17.2.2) are read, with every other story. Blocks lay out in document order, so a large open
 * asks for the faces of its first pages this way, and reads the rest of the body while its
 * later pages lay out (`opening-font-scan.ts`).
 */
export function resolverGlyphFontFamilies(
  session: TreeDocxSessionView,
  bodyLimit?: number
): readonly string[] {
  if (bodyLimit !== undefined && bodyLimit < bodyBlocksOf(session).length) {
    return prefixGlyphFontFamilies(session, bodyLimit);
  }
  const revision = session.packageRevision();
  const cached = cache.get(session);
  if (cached?.revision === revision) return cached.families;
  const eastAsianFonts = cached?.eastAsianFonts ?? scannerOf(session);
  const roots = session.storyParts().map((part) => part.root);
  const stylesRoot = session.stylesRoot();
  const numberingRoot = session.numberingRoot();
  const theme = session.documentThemeFonts();
  const numberingInputs = numberingFontInputs(roots);
  const numberingUnchanged =
    cached &&
    cached.stylesRoot === stylesRoot &&
    cached.numberingRoot === numberingRoot &&
    cached.theme === theme &&
    cached.numberingInputs.length === numberingInputs.length &&
    cached.numberingInputs.every((input, index) => input === numberingInputs[index]);
  const numberingFamilies = numberingUnchanged
    ? cached.numberingFamilies
    : usedNumberingFontFamilies(roots, numberingRoot, stylesRoot, theme);
  const families = [
    ...session.symbolFontFamilies(),
    ...eastAsianFonts(roots, stylesRoot, theme),
    ...symbolFieldFontFamilies(roots),
    ...numberingFamilies,
  ];
  cache.set(session, {
    eastAsianFonts,
    revision,
    families,
    numberingInputs,
    numberingFamilies,
    numberingRoot,
    stylesRoot,
    theme,
  });
  return families;
}

/**
 * {@link resolverGlyphFontFamilies} over the first `limit` body blocks; see there.
 *
 * As the limit grows within one revision, list markers are read only in the new blocks, and
 * their faces join those found before. Each step reading the whole prefix again made the
 * opening quadratic in the number of list paragraphs. A marker's face comes from its level's
 * definition, not its counter. Only the choice of the East Asian face reads the marker text,
 * whose number can differ when a step starts a list mid-way. The full read at the end of the
 * opening resolves every list from the start, and asks for any face a step missed.
 */
function prefixGlyphFontFamilies(session: TreeDocxSessionView, limit: number): readonly string[] {
  const revision = session.packageRevision();
  const cached = prefixCache.get(session);
  if (cached?.revision === revision && cached.limit === limit) return cached.families;
  const roots = bodySliceRoots(session, 0, limit);
  const stylesRoot = session.stylesRoot();
  const theme = session.documentThemeFonts();
  const grows = cached !== undefined && cached.revision === revision && cached.limit < limit;
  const numbering = new Map(grows ? cached.numbering : []);
  const markerRoots = grows ? bodySliceRoots(session, cached.limit, limit) : roots;
  for (const family of usedNumberingFontFamilies(
    markerRoots,
    session.numberingRoot(),
    stylesRoot,
    theme
  ))
    if (!numbering.has(family.toLowerCase())) numbering.set(family.toLowerCase(), family);
  const families = [
    ...session.symbolFontFamilies(),
    ...scannerOf(session)(roots, stylesRoot, theme),
    ...symbolFieldFontFamilies(roots),
    ...numbering.values(),
  ];
  prefixCache.set(session, { revision, limit, families, numbering });
  return families;
}
