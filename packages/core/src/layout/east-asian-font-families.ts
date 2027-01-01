import { paragraphStyleReference, type ParagraphStyleBase } from './paragraph-style-base.ts';
// Resolve language-selected font needs through the same cascade and slots as layout.
import {
  NESTED_PARAGRAPH,
  paragraphContentFlags,
} from '../store/package/paragraph-content-flags.ts';
import type { OoxmlElement } from '../store/package/ooxml-tree.ts';
import { validFontFamily } from '../store/package/run-defaults.ts';
import { themeFontFamilyOf } from '../store/package/theme-font-scheme.ts';
import {
  buildStyleCascadeTable,
  cascadeParagraphFormatting,
  cascadeRunProperties,
  type TableCellStyleFormatting,
  type StyleCascadeTable,
} from './style-cascade.ts';
import { piecesOfParagraph } from './field-projection.ts';
import { MAX_TABLE_NESTING } from './semantic-table.ts';
import { planTableFormatting } from './table-formatting-plan.ts';
import { visitRowCellStyles, withTableRowReuseFor } from './table-structure-rows.ts';
import { mergedFlowBlocks } from './story-roots.ts';
import { namesLanguageFace, omitsLanguageFaces } from './language-font-blocks.ts';
import type { ThemeFonts } from './run-style.ts';
import { createFontFamilyTreeCache } from './font-family-tree-cache.ts';
import type { StyleBuildScope } from './style-build-scope.ts';

interface ScanContext {
  readonly key: string;
  readonly baseKey: string;
  readonly styles: StyleCascadeTable;
  readonly theme: ThemeFonts;
  readonly supplementalFamilies: ReadonlySet<string>;
  readonly cellStyle?: TableCellStyleFormatting;
  readonly depth: number;
  readonly tables: WeakMap<OoxmlElement, FontTable>;
  /** Blocks without East Asian text need no scan; see {@link skipsPlainBlocks}. */
  readonly skips: boolean;
}

/**
 * One string and one context per distinct cell scope. Every cell built its own key string
 * and context, and the subtree cache kept them, one per cell of every table.
 */
const cellContexts = new WeakMap<ScanContext, Map<TableCellStyleFormatting, ScanContext>>();
const MAX_CELL_CONTEXTS = 4096;

function cellContext(context: ScanContext, cellStyle: TableCellStyleFormatting): ScanContext {
  let known = cellContexts.get(context);
  if (!known) cellContexts.set(context, (known = new Map()));
  const cached = known.get(cellStyle);
  if (cached) return cached;
  const key = `${context.baseKey}|${context.depth + 1}|${JSON.stringify(cellStyle)}`;
  const next = { ...context, depth: context.depth + 1, cellStyle, key };
  if (known.size < MAX_CELL_CONTEXTS) known.set(cellStyle, next);
  return next;
}

interface FontCell {
  readonly blocks: readonly OoxmlElement[];
  readonly styleFormatting: TableCellStyleFormatting;
}

interface FontTable {
  readonly length: number;
  /** The cells of one row; none for a row the scan can skip. */
  readonly cellsAt: (rowIndex: number) => readonly FontCell[];
}

/**
 * ECMA-376 Part 1, w:tblStylePr (CT_TblStylePr, §17.7.6.6), w:tc (CT_Tc, §17.4.65).
 * Share the grid and conditional styles with layout. Read cell stories one row
 * at a time, without sizing columns or resolving borders for font discovery.
 */
function fontTable(table: OoxmlElement, context: ScanContext): FontTable | undefined {
  if (context.depth >= MAX_TABLE_NESTING || table.kind !== 'table') return undefined;
  const known = context.tables.get(table);
  if (known) return known;
  const grid = withTableRowReuseFor(table.children.length, () =>
    planTableFormatting(table, context.styles, 'all-markup')
  );
  const rows: FontCell[][] = [];
  const result: FontTable = {
    length: grid.plans.length,
    cellsAt(rowIndex) {
      const cached = rows[rowIndex];
      if (cached) return cached;
      const cells: FontCell[] = [];
      if (!context.skips || !omitsLanguageFaces(grid.plans[rowIndex]!.node))
        visitRowCellStyles(grid, rowIndex, (cell, styleFormatting) => {
          cells.push({ styleFormatting, blocks: mergedFlowBlocks(cell.children, 'all-markup') });
        });
      rows[rowIndex] = cells;
      return cells;
    },
  };
  context.tables.set(table, result);
  return result;
}

// Only the paragraph style and w:tblStylePr (CT_TblStylePr, §17.7.6.6)
// contribute inherited content fonts. A mark's w:rPr (CT_ParaRPr, §17.3.1.29) only formats the mark.
// Each cell context keeps the most recent style, and no document nodes.
const lastRuns = new WeakMap<
  ScanContext,
  {
    base: ParagraphStyleBase;
    runs: ParagraphStyleBase['runProperties'];
  }
>();

function inheritedRuns(node: OoxmlElement, context: ScanContext) {
  const pPr = node.children.find((child) => child.kind === 'paragraphProperties');
  const { base } = paragraphStyleReference(context.styles, pPr);
  if (!context.cellStyle) return base.runProperties;
  const known = lastRuns.get(context);
  if (known?.base === base) return known.runs;
  const runs = cascadeParagraphFormatting(context.styles, pPr, context.cellStyle).runProperties;
  lastRuns.set(context, { base, runs });
  return runs;
}

const NOTHING = { children: [] };

function inspectFontNode(node: OoxmlElement, context: ScanContext) {
  const { styles, theme, supplementalFamilies, depth } = context;
  if (context.skips && omitsLanguageFaces(node)) return NOTHING;
  if (node.kind === 'table') {
    const table = fontTable(node, context);
    const children = [];
    if (!table) return { children: [] };
    for (let row = 0; row < table.length; row++) {
      for (const cell of table.cellsAt(row)) {
        const next = cellContext(context, cell.styleFormatting);
        for (const block of cell.blocks) children.push({ node: block, context: next });
      }
    }
    return { children };
  }
  if (node.kind === 'paragraph') {
    // A paragraph's own runs are handled together below. Only a nested
    // story, such as a text box, requires a second walk through those runs.
    const children = paragraphContentFlags(node) & NESTED_PARAGRAPH ? undefined : [];
    if (
      !node.children.length ||
      (node.children.length === 1 && node.children[0]?.kind === 'paragraphProperties')
    )
      return { children };
    const families = new Set<string>();
    const inherited = inheritedRuns(node, context);
    for (const piece of piecesOfParagraph(
      node,
      inherited,
      undefined,
      (base, direct) => cascadeRunProperties(base, direct, styles),
      undefined,
      undefined,
      'all-markup',
      undefined,
      undefined,
      theme
    )) {
      if (!piece.text) continue;
      if (piece.fontSlot !== 'eastAsia' && !supplementalFamilies.has(piece.style.fontFamily ?? ''))
        continue;
      const family = validFontFamily(
        (piece.fontSlot === 'eastAsia' ? piece.style.fontFamilyEastAsia : piece.style.fontFamily) ??
          undefined
      );
      if (family) families.add(family);
    }
    return { families: [...families], children };
  }
  if (node.localName === 'txbxContent')
    return {
      childContext: {
        ...context,
        cellStyle: undefined,
        key: `${context.baseKey}|${depth}|undefined`,
      },
    };
}

/** A live scanner, plus a warm-up for one long table a few rows at a time. */
export type EastAsianLanguageFontScanner = ((
  roots: readonly OoxmlElement[],
  stylesRoot: OoxmlElement | null,
  theme: ThemeFonts
) => readonly string[]) & {
  /** Share the cascade with the first-page scan without reading the styles twice. */
  styleCascade(stylesRoot: OoxmlElement | null, theme: ThemeFonts): StyleCascadeTable;
  /**
   * Scan rows `[from, to)` of the top-level `table` into the cache a full read uses, with the
   * same cell scopes. Answers the row count, so a caller knows when it is done.
   */
  warmTableRows(
    table: OoxmlElement,
    from: number,
    to: number,
    stylesRoot: OoxmlElement | null,
    theme: ThemeFonts
  ): number;
};

/**
 * Whether the scan needs only the blocks that {@link omitsLanguageFaces} does not rule out.
 *
 * A style can select an East Asian face for the text of any block. The scan also lists each
 * supplemental theme font (CT_SupplementalFont, ECMA-376 Part 1, 20.1.4.1.16) that other text
 * uses. A w:rFonts names such a face, so a caller that asks for every declared font
 * (`asksForDeclared`) has it. Without fonts in w:rPrDefault (CT_RPrDefault, §17.7.5.5), text can
 * use a default face that nothing names.
 */
function skipsPlainBlocks(
  stylesRoot: OoxmlElement | null,
  theme: ThemeFonts,
  styles: StyleCascadeTable,
  supplementalFamilies: ReadonlySet<string>,
  asksForDeclared: () => boolean
): boolean {
  if (stylesRoot && namesLanguageFace(stylesRoot)) return false;
  if (supplementalFamilies.size === 0) return true;
  const fonts = styles.docDefaultsRun.find((property) => property.localName === 'rFonts');
  const names = (slot: 'ascii' | 'hAnsi') =>
    themeFontFamilyOf(fonts?.attributes?.[`${slot}Theme`], theme) || fonts?.attributes?.[slot];
  return Boolean(names('ascii') && names('hAnsi')) && asksForDeclared();
}

function scanContext(
  stylesRoot: OoxmlElement | null,
  theme: ThemeFonts,
  scope: StyleBuildScope | undefined,
  asksForDeclared: () => boolean
): ScanContext {
  const styles = scope
    ? scope.styleCascade(stylesRoot, theme)
    : buildStyleCascadeTable(stylesRoot, theme);
  const supplementalFamilies = new Set([
    ...Object.values(theme.majorSupplemental ?? {}),
    ...Object.values(theme.minorSupplemental ?? {}),
  ]);
  const skips = skipsPlainBlocks(stylesRoot, theme, styles, supplementalFamilies, asksForDeclared);
  const baseKey = skips ? `${styles.cacheToken}|text` : styles.cacheToken;
  return {
    key: `${baseKey}|0|undefined`,
    baseKey,
    styles,
    theme,
    depth: 0,
    tables: new WeakMap(),
    supplementalFamilies,
    skips,
  };
}

/**
 * Reusable discovery belongs to the live editor session that needs incremental updates. With
 * `scope`, the scanner shares the session's style table with list marker faces.
 * `asksForDeclared` answers whether the caller also asks for every font the document declares.
 */
export function createEastAsianLanguageFontScanner(
  scope?: StyleBuildScope,
  asksForDeclared: () => boolean = () => false
): EastAsianLanguageFontScanner {
  const scan = createFontFamilyTreeCache(inspectFontNode, true);
  let previousContext: ScanContext | undefined;
  let previousStylesRoot: OoxmlElement | null | undefined;
  let previousAsks: boolean | undefined;
  const contextFor = (stylesRoot: OoxmlElement | null, theme: ThemeFonts): ScanContext => {
    if (
      !previousContext ||
      previousStylesRoot !== stylesRoot ||
      previousContext.theme !== theme ||
      (previousAsks !== undefined && previousAsks !== asksForDeclared())
    ) {
      previousStylesRoot = stylesRoot;
      previousAsks = undefined;
      previousContext = scanContext(
        stylesRoot,
        theme,
        scope,
        () => (previousAsks = asksForDeclared())
      );
    }
    return previousContext;
  };
  const scanner = (
    roots: readonly OoxmlElement[],
    stylesRoot: OoxmlElement | null,
    theme: ThemeFonts
  ) => scan([...roots].reverse(), contextFor(stylesRoot, theme));
  return Object.assign(scanner, {
    styleCascade: (stylesRoot: OoxmlElement | null, theme: ThemeFonts) =>
      contextFor(stylesRoot, theme).styles,
    warmTableRows(
      table: OoxmlElement,
      from: number,
      to: number,
      stylesRoot: OoxmlElement | null,
      theme: ThemeFonts
    ): number {
      const context = contextFor(stylesRoot, theme);
      if (context.skips && omitsLanguageFaces(table)) return 0;
      // The same structure and cell scopes `inspectFontNode` gives a table at the top level.
      const rows = fontTable(table, context);
      if (!rows) return 0;
      const end = Math.min(to, rows.length);
      for (let i = Math.max(0, from); i < end; i++) {
        for (const cell of rows.cellsAt(i))
          scan(cell.blocks, cellContext(context, cell.styleFormatting));
      }
      return rows.length;
    },
  });
}

/**
 * One-shot exports visit each w:p (CT_P, ECMA-376 Part 1 §17.3.1.22) once.
 * Keep the same reverse traversal and w:tbl cell scopes (CT_Tbl, §17.4.37) as the live
 * scanner without caching a set of font families for every subtree.
 */
export function eastAsianLanguageFontFamilies(
  roots: readonly OoxmlElement[],
  stylesRoot: OoxmlElement | null,
  theme: ThemeFonts,
  scope?: StyleBuildScope
): readonly string[] {
  if (!roots.length) return [];
  const families = new Set<string>();
  const root = scanContext(stylesRoot, theme, scope, () => false);
  const stack = roots.map((node) => ({ node, context: root }));
  while (stack.length) {
    const { node, context } = stack.pop()!;
    const result = inspectFontNode(node, context);
    for (const family of result?.families ?? []) families.add(family);
    if (result?.children) {
      for (const child of result.children) stack.push(child);
    } else {
      for (const child of node.children) {
        if (child.kind !== 'textValue' && child.children.length)
          stack.push({ node: child, context: result?.childContext ?? context });
      }
    }
  }
  return [...families];
}
