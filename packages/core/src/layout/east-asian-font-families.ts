// Resolve language-selected font needs through the same cascade and slots as layout.
import type { OoxmlElement } from '../store/package/ooxml-tree.ts';
import { validFontFamily } from '../store/package/run-defaults.ts';
import {
  buildStyleCascadeTable,
  cascadeParagraphFormatting,
  cascadeRunProperties,
  type TableCellStyleFormatting,
  type StyleCascadeTable,
} from './style-cascade.ts';
import { piecesOfParagraph } from './field-projection.ts';
import { readTableStructure } from './semantic-table.ts';
import type { ThemeFonts } from './run-style.ts';
import { createFontFamilyTreeCache, fontScanChildren } from './font-family-tree-cache.ts';

interface ScanContext {
  readonly key: string;
  readonly baseKey: string;
  readonly styles: StyleCascadeTable;
  readonly theme: ThemeFonts;
  readonly supplementalFamilies: ReadonlySet<string>;
  readonly cellStyle?: TableCellStyleFormatting;
  readonly depth: number;
}

/**
 * One string and one context per distinct cell scope. Every cell built its own key string
 * and context, and the subtree cache kept them, one per cell of every table.
 */
const cellContexts = new WeakMap<ScanContext, Map<string, ScanContext>>();
const MAX_CELL_CONTEXTS = 4096;

function cellContext(
  context: ScanContext,
  cellStyle: TableCellStyleFormatting | undefined
): ScanContext {
  const key = `${context.baseKey}|${context.depth + 1}|${JSON.stringify(cellStyle)}`;
  let known = cellContexts.get(context);
  if (!known) cellContexts.set(context, (known = new Map()));
  const cached = known.get(key);
  if (cached) return cached;
  const next = { ...context, depth: context.depth + 1, cellStyle, key };
  if (known.size < MAX_CELL_CONTEXTS) known.set(key, next);
  return next;
}

function inspectFontNode(node: OoxmlElement, context: ScanContext) {
  const { styles, theme, supplementalFamilies, depth } = context;
  if (node.kind === 'table') {
    const structure = readTableStructure(node, 468, depth, styles);
    const children = [];
    for (const row of structure?.rows ?? []) {
      for (const cell of row.cells) {
        const next = cellContext(context, cell.styleFormatting);
        for (const block of cell.blocks) children.push({ node: block, context: next });
      }
    }
    return { children: children.reverse() };
  }
  const families = new Set<string>();
  if (node.kind === 'paragraph') {
    const pPr = node.children.find((child) => child.kind === 'paragraphProperties');
    const inherited = cascadeParagraphFormatting(styles, pPr, context.cellStyle).runProperties;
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
  }
  const next =
    node.localName === 'txbxContent'
      ? { ...context, cellStyle: undefined, key: `${context.baseKey}|${depth}|undefined` }
      : context;
  return { families: [...families], children: fontScanChildren(node, next).reverse() };
}

/** A live scanner, plus a warm-up for one long table a few rows at a time. */
export type EastAsianLanguageFontScanner = ((
  roots: readonly OoxmlElement[],
  stylesRoot: OoxmlElement | null,
  theme: ThemeFonts
) => readonly string[]) & {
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

function scanContext(stylesRoot: OoxmlElement | null, theme: ThemeFonts): ScanContext {
  const styles = buildStyleCascadeTable(stylesRoot, theme);
  return {
    key: `${styles.cacheToken}|0|undefined`,
    baseKey: styles.cacheToken,
    styles,
    theme,
    depth: 0,
    supplementalFamilies: new Set([
      ...Object.values(theme.majorSupplemental ?? {}),
      ...Object.values(theme.minorSupplemental ?? {}),
    ]),
  };
}

/** Reusable discovery belongs to the live editor session that needs incremental updates. */
export function createEastAsianLanguageFontScanner(): EastAsianLanguageFontScanner {
  const scan = createFontFamilyTreeCache(inspectFontNode);
  let previousContext: ScanContext | undefined;
  let previousStylesRoot: OoxmlElement | null | undefined;
  const contextFor = (stylesRoot: OoxmlElement | null, theme: ThemeFonts): ScanContext => {
    if (!previousContext || previousStylesRoot !== stylesRoot || previousContext.theme !== theme) {
      previousStylesRoot = stylesRoot;
      previousContext = scanContext(stylesRoot, theme);
    }
    return previousContext;
  };
  const scanner = (
    roots: readonly OoxmlElement[],
    stylesRoot: OoxmlElement | null,
    theme: ThemeFonts
  ) => scan([...roots].reverse(), contextFor(stylesRoot, theme));
  return Object.assign(scanner, {
    warmTableRows(
      table: OoxmlElement,
      from: number,
      to: number,
      stylesRoot: OoxmlElement | null,
      theme: ThemeFonts
    ): number {
      const context = contextFor(stylesRoot, theme);
      // The same structure and cell scopes `inspectFontNode` gives a table at the top level.
      const rows = readTableStructure(table, 468, context.depth, context.styles)?.rows ?? [];
      for (const row of rows.slice(from, to)) {
        for (const cell of row.cells) scan(cell.blocks, cellContext(context, cell.styleFormatting));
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
  theme: ThemeFonts
): readonly string[] {
  if (!roots.length) return [];
  const families = new Set<string>();
  const root = scanContext(stylesRoot, theme);
  const stack = roots.map((node) => ({ node, context: root }));
  while (stack.length) {
    const { node, context } = stack.pop()!;
    // Most descendants are run properties. Only paragraphs, tables and text boxes
    // need a cascade or a new scope. Visit other containers without building child lists.
    if (node.kind !== 'table' && node.kind !== 'paragraph' && node.localName !== 'txbxContent') {
      for (const child of node.children) {
        if (child.kind !== 'textValue' && child.children.length)
          stack.push({ node: child, context });
      }
      continue;
    }
    const result = inspectFontNode(node, context);
    for (const family of result.families ?? []) families.add(family);
    for (let i = result.children.length - 1; i >= 0; i--) stack.push(result.children[i]!);
  }
  return [...families];
}
