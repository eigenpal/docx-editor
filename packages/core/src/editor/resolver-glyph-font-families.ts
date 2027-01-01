import { warmRenderedFontSubtrees } from '../store/package/rendered-fonts.ts';
import { composeFontSubtrees } from '../store/package/subtree-memo-policy.ts';
import { sameNumberingFontInputs } from './numbering-font-inputs.ts';
import { isPageBreakNode, PAGE_BREAK_CHAR } from '../store/package/hard-break.ts';
import { paragraphModelTextOf } from '../store/store/paragraph-model-text.ts';
import type { OoxmlElement, OoxmlNode } from '../store/package/ooxml-tree.ts';
import {
  blockStoryContainerChildren,
  MAX_STORY_SDT_NESTING,
} from '../store/package/story-blocks.ts';
import { createRunProofingReader } from '../layout/run-proofing.ts';
import type { ThemeFonts } from '../layout/run-style.ts';
import { createEastAsianLanguageFontScanner } from '../layout/east-asian-font-families.ts';
import { styleBuildScopeOf } from '../layout/style-build-scope.ts';
import type { DocumentThemeFonts } from '../binding/document-theme.ts';
import type { TreeDocxSessionView } from '../binding/tree-session-contract.ts';
import { collectDocumentFonts, collectSymbolFontFamilies } from '../binding/document-catalog.ts';
import { PROGRESSIVE_OPEN_FIRST_BLOCKS } from './surface-progressive-open.ts';
import {
  continueStoryMarkerFaces,
  numberingFaceSteps,
  numberingFontSteps,
  sortedMarkerFaces,
  symbolFieldFontFamilies,
  usedNumberingFontFamilies,
  type StoryMarkerFaces,
} from '../layout/synthesized-font-families.ts';
import { drainLayoutSteps } from '../layout/layout-steps.ts';
import { MAX_RESOLVER_FAMILIES } from './font-composition.ts';
import { collectFlowBlocks } from '../store/package/content-control-walk.ts';

interface NumberingFonts {
  /** The stories the faces were read from; see `sameNumberingFontInputs`. */
  roots: readonly OoxmlElement[];
  numberingFamilies: readonly string[];
  numberingRoot: OoxmlElement | null;
  stylesRoot: OoxmlElement | null;
  theme: ThemeFonts;
}

const cache = new WeakMap<
  TreeDocxSessionView,
  {
    eastAsianFonts: ReturnType<typeof createEastAsianLanguageFontScanner>;
    revision: number;
    families: readonly string[];
    numbering: readonly NumberingFonts[];
  }
>();

/** Each session's East Asian scanner, so a warm-up and the full read share its cache. */
const scanners = new WeakMap<
  TreeDocxSessionView,
  ReturnType<typeof createEastAsianLanguageFontScanner>
>();

function scannerOf(session: TreeDocxSessionView) {
  let scanner = scanners.get(session);
  // The scanner and list marker faces share the session's style table (style-build-scope.ts).
  if (!scanner)
    scanners.set(
      session,
      (scanner = createEastAsianLanguageFontScanner(
        styleBuildScopeOf(session),
        // The request has room for all of them (`liveFontFamilies`).
        () => session.documentFonts().length <= MAX_RESOLVER_FAMILIES / 2
      ))
    );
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
  const theme = session.documentThemeFonts();
  scannerOf(session)(blocks, session.stylesRoot(), theme);
  warmRenderedFontSubtrees(blocks, theme, 1);
  symbolFieldFontFamilies(blocks);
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
  const theme = session.documentThemeFonts();
  const rows = scannerOf(session).warmTableRows(table, from, to, session.stylesRoot(), theme);
  // These two read every child with one scope, so a row can stand in for its table.
  const children = (table.children as readonly OoxmlElement[]).slice(from, to);
  if (composeFontSubtrees(table, 1)) warmRenderedFontSubtrees(children, theme, 2);
  symbolFieldFontFamilies(children);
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

/** Body-level range markers: they hold no text, and the layout's block list leaves them out. */
const RANGE_MARKERS = new Set([
  'bookmarkStart',
  'bookmarkEnd',
  'permStart',
  'permEnd',
  'commentRangeStart',
  'commentRangeEnd',
  'moveFromRangeStart',
  'moveFromRangeEnd',
  'moveToRangeStart',
  'moveToRangeEnd',
  'proofErr',
  'sectPr',
]);

/** A body's blocks as the scan reads them, and their positions by id, built on first use. */
interface FlatBody {
  readonly blocks: readonly OoxmlElement[];
  firstLimit?: number;
  firstStylesRoot?: OoxmlElement | null;
  ids?: Map<string, number>;
}
const flatBodies = new WeakMap<object, FlatBody>();

function flatBodyOf(session: Pick<TreeDocxSessionView, 'part'>): FlatBody {
  const body = session.part().root.children.find((child) => child.kind === 'body');
  if (body?.kind !== 'body') return { blocks: [] };
  let flat = flatBodies.get(body);
  if (flat) return flat;
  const blocks: OoxmlElement[] = [];
  const collect = (nodes: readonly OoxmlNode[], depth: number): void => {
    for (const node of nodes) {
      if (node.kind === 'textValue') continue;
      const nested = node.kind === 'paragraph' ? null : blockStoryContainerChildren(node);
      if (nested !== null && depth < MAX_STORY_SDT_NESTING) collect(nested, depth + 1);
      else if (
        node.kind === 'paragraph' ||
        node.kind === 'table' ||
        !RANGE_MARKERS.has(node.localName)
      )
        blocks.push(node);
    }
  };
  collect(body.children, 0);
  flatBodies.set(body, (flat = { blocks }));
  return flat;
}

/**
 * The blocks of `session`'s main document body, in document order, as the layout counts them:
 * a block-level content control (`w:sdt`, `CT_SdtBlock`, ECMA-376 Part 1 §17.5.2.29) and a
 * block-level custom XML element (`w:customXml`, `CT_CustomXmlBlock`, §17.5.1.6) stand for the
 * blocks they hold, and body-level range markers such as `w:bookmarkStart` (§17.13.6.2) are left
 * out. A body that is one large content control is read in steps like any other.
 *
 * The layout can still merge paragraphs, so an index into its list is not an index into this
 * one: map a layout block with {@link bodyBlockIndexOf}.
 */
export function bodyBlocksOf(session: Pick<TreeDocxSessionView, 'part'>): readonly OoxmlElement[] {
  return flatBodyOf(session).blocks;
}

/**
 * Use the same prefix of w:body (CT_Body, ECMA-376 Part 1 §17.2.2) for the first
 * font request and layout. A manual page break (w:br, CT_Br, §17.3.3.1, type
 * ST_BrType, §17.18.4) or several thousand characters can fill the screen well
 * before 64 blocks. These are scheduling hints only. Layout decides page breaks.
 */
export function firstOpeningLimit(session: TreeDocxSessionView): number {
  const body = flatBodyOf(session);
  const styles = session.stylesRoot();
  if (body.firstLimit !== undefined && body.firstStylesRoot === styles) return body.firstLimit;
  body.firstStylesRoot = styles;
  const end = Math.min(body.blocks.length, PROGRESSIVE_OPEN_FIRST_BLOCKS);
  let characters = 0;
  let hasText = false;
  for (let i = 0; i < end; i++) {
    const block = body.blocks[i]!;
    if (block.kind !== 'paragraph') continue;
    const text = paragraphModelTextOf(block);
    characters += text.length;
    const pageBreak = text.indexOf(PAGE_BREAK_CHAR);
    if (characters >= 4096 || pageBreak !== -1) {
      // Preserve the usual scroll margin unless a visible page break separates
      // the cover text from a long w:tbl (CT_Tbl, ECMA-376 Part 1 §17.4.37).
      // Its w:tr rows (CT_Row, §17.4.78) can then use the next layout slices.
      const limit = Math.max(16, i + 1);
      if (pageBreak !== -1 && (hasText || /\S/.test(text.slice(0, pageBreak)))) {
        for (let j = i + 1; j < Math.min(end, limit); j++) {
          const next = body.blocks[j]!;
          // Count direct children, including table properties, without a row walk.
          if (next.kind === 'table' && next.children.length >= 64) {
            if (visiblePageBreak(session, styles, block)) return (body.firstLimit = j);
            break;
          }
        }
      }
      return (body.firstLimit = limit);
    }
    hasText ||= /\S/.test(text);
  }
  return (body.firstLimit = PROGRESSIVE_OPEN_FIRST_BLOCKS);
}

// A break in hidden text (w:vanish, CT_OnOff, ECMA-376 Part 1 §17.3.2.41)
// does not turn a page. For direct w:r (CT_R, §17.3.2.25), use the same style
// hierarchy (§17.7.2) as layout, including w:docDefaults (CT_DocDefaults,
// §17.7.5.1), w:style (CT_Style, §17.7.4.17), and w:rPr (CT_RPr, §17.3.2.28).
// Leave breaks inside revision or field wrappers to the normal layout.
function visiblePageBreak(
  session: TreeDocxSessionView,
  styles: OoxmlElement | null,
  block: OoxmlElement
): boolean {
  const cascade = scannerOf(session).styleCascade(styles, session.documentThemeFonts());
  const proofing = createRunProofingReader(cascade);
  return block.children.some(
    (run) =>
      run.kind === 'run' && run.children.some(isPageBreakNode) && !proofing(block, run).hidden
  );
}

/**
 * The index in {@link bodyBlocksOf} of the block with the id of `block`, a block of the layout's
 * list, or -1. A merged paragraph carries the id of one of its members, so the index can fall
 * on a later member; a caller that reads the blocks before it then reads a little more.
 */
export function bodyBlockIndexOf(
  session: Pick<TreeDocxSessionView, 'part'>,
  block: unknown
): number {
  const id =
    typeof block === 'object' && block !== null && 'id' in block
      ? String((block as { readonly id: unknown }).id)
      : undefined;
  if (id === undefined) return -1;
  const flat = flatBodyOf(session);
  if (!flat.ids) {
    flat.ids = new Map();
    for (const [index, entry] of flat.blocks.entries()) flat.ids.set(entry.id, index);
  }
  return flat.ids.get(id) ?? -1;
}

/**
 * Use the supplied body blocks. Include the other stories (headers, footers, notes)
 * only on the first step, because the first page can already show them.
 */
function bodySliceRoots(
  session: TreeDocxSessionView,
  blocks: readonly OoxmlElement[],
  includeStories: boolean
): readonly OoxmlElement[] {
  const main = session.part().root;
  const roots: OoxmlElement[] = [];
  for (const { root } of session.storyParts()) {
    if (root !== main) {
      if (includeStories) roots.push(root);
      continue;
    }
    roots.push({
      ...root,
      children: root.children.map((child) =>
        child.kind === 'body' ? { ...child, children: blocks } : child
      ),
    } as OoxmlElement);
  }
  return roots;
}

/**
 * The families that `w:rFonts` (`CT_Fonts`, ECMA-376 Part 1 §17.3.2.26) declares: in the whole
 * document, as `documentFonts()` lists them, or with a `bodyLimit` of at most the first blocks a
 * large open mounts, in those blocks of `w:body` (`CT_Body`, §17.2.2), the styles part, and every
 * other story. So a family that only a later page names never holds back the first page.
 *
 * A larger limit reads the whole document: the first opening slice then asks for every later
 * declared family at once. Each answer composes and shapes the faces again, so one request per
 * slice that names a new family would make the opening slower in total.
 */
export function declaredFontFamilies(
  session: TreeDocxSessionView,
  bodyLimit?: number
): readonly string[] {
  if (
    bodyLimit === undefined ||
    bodyLimit > firstOpeningLimit(session) ||
    bodyLimit >= bodyBlocksOf(session).length
  ) {
    return session.documentFonts();
  }
  // A body id of its own: the catalog keeps one composition per container id, and the whole
  // body's composition must survive for the read after the opening.
  const roots = bodySliceRoots(session, bodyBlocksOf(session).slice(0, bodyLimit), true).map(
    (root) =>
      root.children.some((child) => child.kind === 'body')
        ? ({
            ...root,
            children: root.children.map((child) =>
              child.kind === 'body' ? { ...child, id: `${child.id}\u0001opening-prefix` } : child
            ),
          } as OoxmlElement)
        : root
  );
  const styles = session.stylesRoot();
  if (styles) roots.splice(1, 0, styles);
  return collectDocumentFonts(roots, session.documentThemeFonts());
}

// Typing can replace the part root before the first font read. Keep one
// prepared scan per session and check every marker input before reuse.
const preparedNumbering = new WeakMap<TreeDocxSessionView, NumberingFonts>();

// Both w:numPr (CT_NumPr, ECMA-376 §17.3.1.19) and the paragraph
// mark's w:rPr (CT_ParaRPr, §17.3.1.29) can change the marker face. Resolve
// the counters in slices before the font reader needs them on screen.
export function* prepareNumberingFonts(
  session: TreeDocxSessionView,
  part: import('../store/package/ooxml-tree.ts').OoxmlPart
) {
  const roots = session
    .storyParts()
    .map((story) => (story.name === part.name ? part.root : story.root));
  const numberingRoot = session.numberingRoot();
  const stylesRoot = session.stylesRoot();
  const theme = session.documentThemeFonts();
  const numberingFamilies = yield* numberingFontSteps(roots, numberingRoot, stylesRoot, theme, {
    scope: styleBuildScopeOf(session),
  });
  preparedNumbering.set(session, {
    roots,
    numberingRoot,
    stylesRoot,
    theme,
    numberingFamilies,
  });
}

/**
 * The list marker faces of a large open's reads: the stories before and after `w:body`
 * (`CT_Body`, ECMA-376 Part 1 §17.2.2), each read once per revision, and the body blocks read
 * so far, whose list walk the next read continues.
 */
interface OpeningMarkerFaces {
  readonly before: readonly ReadonlyMap<string, string>[];
  readonly body: StoryMarkerFaces;
  readonly after: readonly ReadonlyMap<string, string>[];
}

/** The marker faces of every story but the main one, in story order, around its place. */
function storyMarkerFaces(
  session: TreeDocxSessionView,
  numberingRoot: OoxmlElement | null,
  stylesRoot: OoxmlElement | null,
  theme: DocumentThemeFonts
): Omit<OpeningMarkerFaces, 'body'> {
  const main = session.part().root;
  const before: ReadonlyMap<string, string>[] = [];
  const after: ReadonlyMap<string, string>[] = [];
  let seenMain = false;
  for (const { root } of session.storyParts()) {
    if (root === main) {
      seenMain = true;
      continue;
    }
    (seenMain ? after : before).push(
      drainLayoutSteps(
        numberingFaceSteps([root], numberingRoot, stylesRoot, theme, {
          scope: styleBuildScopeOf(session),
        })
      )
    );
  }
  return { before, after };
}

/**
 * The list marker faces of the whole document, from the reads of a large open of this revision:
 * the walk over `w:body` continues after the last block read, with the counters it left.
 * Each `w:lvl` (`CT_Lvl`, ECMA-376 Part 1 §17.9.6) names its marker's faces in `w:rFonts`
 * (`CT_Fonts`, §17.3.2.26), and the marker text, which chooses the East Asian face, depends on
 * every `w:numPr` (`CT_NumPr`, §17.3.1.19) before it. So the answer is the one walk of the whole
 * document gives. Fall back to the full walk after an edit or a change of prefix.
 */
function openingMarkerFaces(
  session: TreeDocxSessionView,
  revision: number,
  numberingRoot: OoxmlElement | null,
  stylesRoot: OoxmlElement | null,
  theme: DocumentThemeFonts
): readonly string[] | null {
  const prefix = prefixCache.get(session);
  if (prefix?.revision !== revision) return null;
  const { before, body, after } = prefix.markers;
  if (
    body.numberingRoot !== numberingRoot ||
    body.stylesRoot !== stylesRoot ||
    body.theme !== theme
  )
    return null;
  const main = session.part().root.children.find((child) => child.kind === 'body');
  const blocks = main?.kind === 'body' ? collectFlowBlocks(main.children) : [];
  if (blocks.length < body.length) return null;
  for (let index = 0; index < body.length; index += 1)
    if (blocks[index] !== body.blocks[index]) return null;
  const whole = drainLayoutSteps(
    continueStoryMarkerFaces(
      blocks.slice(body.length),
      numberingRoot,
      stylesRoot,
      theme,
      body,
      styleBuildScopeOf(session)
    )
  );
  return sortedMarkerFaces([...before, whole.items, whole.textboxes, ...after]);
}

const prefixCache = new WeakMap<
  TreeDocxSessionView,
  {
    revision: number;
    limit: number;
    families: readonly string[];
    /** List marker faces of the stories before `w:body`, the blocks read so far, and after. */
    markers: OpeningMarkerFaces;
    /** `w:sym` faces of the blocks read so far, by case-folded name. */
    symbols: ReadonlyMap<string, string>;
    /** Styles and other stories follow the body in the font catalog. */
    otherSymbols: readonly string[];
    /** East Asian faces of the blocks read so far, last block first, as the scanner lists them. */
    eastAsian: readonly string[];
    /** SYMBOL field faces of the blocks read so far, by case-folded name. */
    fields: ReadonlyMap<string, string>;
    /** The faces of everything outside `w:body`, read once per revision. */
    outside: OutsideBodyFaces;
  }
>();

/**
 * The faces of the stories and main-part children around `w:body`, in the order the full
 * scans meet them: East Asian faces before and after the body's in the scanner's reverse
 * order, and SYMBOL field faces before and after the body's in document order.
 */
interface OutsideBodyFaces {
  readonly eastAsianBefore: readonly string[];
  readonly eastAsianAfter: readonly string[];
  readonly fieldsBefore: readonly string[];
  readonly fieldsAfter: readonly string[];
}

function outsideBodyFaces(
  session: TreeDocxSessionView,
  stylesRoot: OoxmlElement | null,
  theme: ThemeFonts
): OutsideBodyFaces {
  const main = session.part().root;
  const before: OoxmlElement[] = [];
  const after: OoxmlElement[] = [];
  let seenMain = false;
  for (const { root } of session.storyParts()) {
    if (root !== main) {
      (seenMain ? after : before).push(root);
      continue;
    }
    seenMain = true;
    let seenBody = false;
    for (const child of root.children) {
      if (child.kind === 'textValue') continue;
      if (child.kind === 'body') seenBody = true;
      else (seenBody ? after : before).push(child);
    }
  }
  const scanner = scannerOf(session);
  return {
    // The scanner reads its roots last first.
    eastAsianBefore: scanner(after, stylesRoot, theme),
    eastAsianAfter: scanner(before, stylesRoot, theme),
    fieldsBefore: symbolFieldFontFamilies(before),
    fieldsAfter: symbolFieldFontFamilies(after),
  };
}

/** `lists` joined, each family once, in the place it first appears. */
function firstOf(lists: readonly (readonly string[])[], fold: boolean): string[] {
  const seen = new Set<string>();
  const families: string[] = [];
  for (const list of lists)
    for (const family of list) {
      const key = fold ? family.toLowerCase() : family;
      if (seen.has(key)) continue;
      seen.add(key);
      families.push(family);
    }
  return families;
}

/**
 * Rendered faces absent from declarations use the resolver's reserved share: East Asian faces
 * picked by `w:lang` (`CT_Language`, ECMA-376 Part 1 §17.3.2.20), the `\f` font of a SYMBOL field
 * (§17.16.5.61), and list marker fonts from `w:rFonts` (`CT_Fonts`, §17.3.2.26) in a numbering
 * level `w:lvl` (`CT_Lvl`, §17.9.6).
 *
 * With `bodyLimit`, only the first `bodyLimit` blocks of `w:body` (`CT_Body`, §17.2.2), as
 * {@link bodyBlocksOf} lists them, are read, with every other story. Blocks lay out in document order, so a large open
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
  if (cached?.revision === revision) {
    prefixCache.delete(session);
    return cached.families;
  }
  const eastAsianFonts = cached?.eastAsianFonts ?? scannerOf(session);
  const roots = session.storyParts().map((part) => part.root);
  const stylesRoot = session.stylesRoot();
  const numberingRoot = session.numberingRoot();
  const theme = session.documentThemeFonts();
  // Keep the last two sets of w:numPr (CT_NumPr, ECMA-376 §17.3.1.19) inputs.
  // Undo can restore thousands of list items without resolving every marker again.
  const [current, previous] = cached?.numbering ?? [];
  const matches = (entry: NumberingFonts | undefined) =>
    entry &&
    entry.stylesRoot === stylesRoot &&
    entry.numberingRoot === numberingRoot &&
    entry.theme === theme &&
    sameNumberingFontInputs(entry.roots, roots);
  const prepared = preparedNumbering.get(session);
  const known = [current, previous, prepared].find(matches);
  // From now on the entry this read keeps stands for it.
  if (known !== undefined && known === prepared) preparedNumbering.delete(session);
  // Compare the next edit with this revision, so no entry holds on to older ones.
  const numbering: NumberingFonts = {
    roots,
    stylesRoot,
    numberingRoot,
    theme,
    numberingFamilies:
      known?.numberingFamilies ??
      openingMarkerFaces(session, revision, numberingRoot, stylesRoot, theme) ??
      usedNumberingFontFamilies(roots, numberingRoot, stylesRoot, theme, {
        scope: styleBuildScopeOf(session),
      }),
  };
  const families = [
    ...session.symbolFontFamilies(),
    ...eastAsianFonts(roots, stylesRoot, theme),
    ...symbolFieldFontFamilies(roots),
    ...numbering.numberingFamilies,
  ];
  // The full read supersedes the block references kept while opening.
  prefixCache.delete(session);
  cache.set(session, {
    eastAsianFonts,
    revision,
    families,
    numbering:
      known !== undefined && known === current
        ? previous
          ? [numbering, previous]
          : [numbering]
        : current
          ? [numbering, current]
          : [numbering],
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
 * so each step continues the counters of `w:numPr` (`CT_NumPr`, §17.3.1.19) where the step
 * before it stopped. The full read at the end of the opening then reads only the blocks after
 * the last step (`openingMarkerFaces`). An unnamed LISTNUM field (§17.16.5.33)
 * continues the preceding list even if that item appeared in an earlier step.
 *
 * East Asian faces picked by `w:lang` (`CT_Language`, ECMA-376 Part 1 §17.3.2.20) and SYMBOL
 * field faces (§17.16.5.61, in `w:fldSimple`, `CT_SimpleField`, §17.16.19, or `w:instrText`, `CT_Text`,
 * §17.16.23) come from block-local scans. As in the full scan, a complex field must fit in
 * one paragraph. Keep the faces found in earlier blocks and outside `w:body` (`CT_Body`,
 * §17.2.2). The answer keeps the order and spelling of a scan of the whole prefix.
 */
function prefixGlyphFontFamilies(session: TreeDocxSessionView, limit: number): readonly string[] {
  const revision = session.packageRevision();
  const cached = prefixCache.get(session);
  if (cached?.revision === revision && cached.limit === limit) return cached.families;
  const stylesRoot = session.stylesRoot();
  const theme = session.documentThemeFonts();
  const grows = cached !== undefined && cached.revision === revision && cached.limit < limit;
  const from = grows ? cached.limit : 0;
  const added = bodyBlocksOf(session).slice(from, limit);
  const markerRoots = bodySliceRoots(session, added, !grows);
  const numberingRoot = session.numberingRoot();
  const markers = {
    ...(grows ? cached.markers : storyMarkerFaces(session, numberingRoot, stylesRoot, theme)),
    // The body's lists continue from the blocks read before, as in one walk of the prefix.
    body: drainLayoutSteps(
      continueStoryMarkerFaces(
        collectFlowBlocks(added),
        numberingRoot,
        stylesRoot,
        theme,
        grows ? cached.markers.body : undefined,
        styleBuildScopeOf(session)
      )
    ),
  };
  // A w:sym (CT_Sym, ECMA-376 Part 1 §17.3.3.30) draws from its own w:font, so the resolver
  // hears of that face apart from w:rFonts. Read it in the same prefix of w:body (CT_Body,
  // §17.2.2) and the other stories, plus the styles part as `symbolFontFamilies` does, and
  // as the prefix grows only in the new blocks. The whole-document answer walked every later
  // page before the first font request. The full read at the end of the opening asks for
  // every face.
  const symbols = new Map(grows ? cached.symbols : []);
  // Keep the first spelling in catalog order. A later body block can
  // override the spelling in a header (w:hdr, CT_HdrFtr, §17.10.4).
  for (const family of collectSymbolFontFamilies(markerRoots.slice(0, 1)))
    if (!symbols.has(family.toLowerCase())) symbols.set(family.toLowerCase(), family);
  const otherSymbols = grows
    ? cached.otherSymbols
    : collectSymbolFontFamilies(
        stylesRoot ? [stylesRoot, ...markerRoots.slice(1)] : markerRoots.slice(1)
      );
  const faces = [...symbols.values()];
  for (const family of otherSymbols) if (!symbols.has(family.toLowerCase())) faces.push(family);
  const outside = grows ? cached.outside : outsideBodyFaces(session, stylesRoot, theme);
  // The scanner reads the body's blocks last first, so the new blocks' faces lead.
  const eastAsian = firstOf(
    [scannerOf(session)(added, stylesRoot, theme), grows ? cached.eastAsian : []],
    false
  );
  const fields = new Map(grows ? cached.fields : []);
  for (const family of symbolFieldFontFamilies(added))
    if (!fields.has(family.toLowerCase())) fields.set(family.toLowerCase(), family);
  const families = [
    // Sorted, as `symbolFontFamilies` lists them.
    ...faces.sort((a, b) => (a < b ? -1 : a > b ? 1 : 0)),
    ...firstOf([outside.eastAsianBefore, eastAsian, outside.eastAsianAfter], false),
    ...firstOf([outside.fieldsBefore, [...fields.values()], outside.fieldsAfter], true),
    ...sortedMarkerFaces([
      ...markers.before,
      markers.body.items,
      markers.body.textboxes,
      ...markers.after,
    ]),
  ];
  prefixCache.set(session, {
    revision,
    limit,
    families,
    markers,
    symbols,
    otherSymbols,
    eastAsian,
    fields,
    outside,
  });
  return families;
}
