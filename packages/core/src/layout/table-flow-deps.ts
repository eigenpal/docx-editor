// The dependencies a table or cell flow reads from its host: measurement, caches, anchor
// sinks, and the page context. Kept apart from `semantic-table-layout.ts`, which re-exports it.

import type { AnchoredDrawingRecord, DrawingAnchorFrameContext } from './drawing-layout.ts';
import type { InlinePictureRoom } from './drawing-page-clip.ts';
import type {
  FieldLinkProjector,
  FieldPageContext,
  HyperlinkProjector,
} from './field-projection.ts';
import type { ParagraphLayoutCache } from './layout-cache.ts';
import type { ResolvedListItem } from './list-resolve.ts';
import type { PendingLine } from './paragraph-flow.ts';
import type { RevisionAuthorFilter, RevisionDisplayMode } from './revision-projection.ts';
import type { LayoutBox, LineRecord, TextMeasurer } from './semantic-records.ts';
import type { SemanticTableRow } from './semantic-table.ts';
import type { StyleCascadeTable } from './style-cascade.ts';
import type { TableBorderOwnershipBudget } from './table-borders.ts';
import type { CellContentInsets } from './table-cell-geometry.ts';
import type { RowMinimumInsetMap } from './table-row-minimum-insets.ts';
import type { TableVMergeResolveBudget } from './table-vmerge.ts';
import type { OoxmlNode } from '@docx-editor.dev/core/store';

/** Coupled text-box layout and cache invalidation for a hosted-story table flow lane. */
export interface HostedStoryFlowDeps {
  readonly layoutTextboxStoryFor: import('./inline-textbox-flow.ts').TextboxStoryLayouter;
  readonly hostedListTokenForParagraph: ((paragraph: OoxmlNode) => string) | null;
}

export interface TableFlowDeps {
  /** Layout-only outer extent; the authored content and clip heights remain unchanged. */
  readonly exactTerminalBorder?: { readonly row: SemanticTableRow; readonly widthPt: number };
  /** Height an exact row gains above its authored box when it opens a continuation fragment. */
  readonly exactOpeningExtension?: { readonly row: SemanticTableRow; readonly pt: number };
  /** The current row already has the full page band (possibly below repeated headers). */
  readonly rowAtPageStart?: boolean;
  /**
   * A nested row starts here even when its `atLeast` minimum does not fit (`w:trHeight`,
   * 17.4.80): in a merged cell, whose span bounds it, and in the probe below repeated header
   * rows before mode 15, where only its content counts.
   */
  readonly nestedMinimumYields?: true;
  /**
   * Inside merged text (`w:vMerge`, 17.4.84) that continues on the next page where it does not
   * fit. There a fixed nested row in a merge can move, because its text is not clipped.
   */
  readonly mergedTextContinues?: true;
  /**
   * The first row of a nested table keeps its `atLeast` minimum (`w:trHeight`, 17.4.80) before
   * mode 15 too, because the table does not open every cell around it. Absent, that row can
   * yield its minimum (`nestedOpeningRowYieldsMinimum`).
   */
  readonly nestedMinimumHolds?: true;
  /** A spaced table's row below its first opens a fragment the table continues in. */
  readonly opensTableBreak?: true;
  readonly paragraphLineUnitPt?: number;
  /** Story paragraphs outside cells snap to `paragraphLineUnitPt`; see {@link withStoryLineGrid}. */
  readonly snapsStoryLines?: true;
  /** A header or footer story keeps its last automatic space after; cells and frames drop it. */
  readonly keepsStoryEndAutoSpacing?: true;
  /** Whether a positioned table of this story carries `w:tblOverlap w:val="never"`. */
  readonly floatRefusesOverlap?: (tableId: string) => boolean;
  readonly measurer: TextMeasurer;
  /** Layout-only insets for one repeated-header/body occurrence. */
  readonly cellContentInsets?: ReadonlyMap<string, CellContentInsets>;
  /** Occurrence-specific row-minimum clearance, separate from a vMerge content span. */
  readonly cellMinimumContentInsets?: RowMinimumInsetMap;
  readonly cache?: ParagraphLayoutCache<readonly PendingLine[]> | undefined;
  readonly producer: string;
  /** Produces a stable id from the paragraph-local line identity. */
  readonly nextLineId: (
    paragraphId: string,
    start: number,
    lineIndex: number,
    occurrence?: string
  ) => string;
  /** Stable visual occurrence for repeated header rows on the current page. */
  readonly pageOccurrenceKey?: () => string;
  /** The page and column that fix the drawing frame during a body pass. */
  readonly tableProbeFrame?: () => string;
  readonly styleCascade?: StyleCascadeTable;
  /** Body tables' lead paragraphs by first row id, and the row being placed's cell edges. */
  readonly tableTopLeads?: ReadonlyMap<string, import('./cell-edge-neighbours.ts').EdgeNeighbour>;
  readonly cellEdges?: ReadonlyMap<string, import('./cell-edge-neighbours.ts').CellEdgeNeighbours>;
  /** When set (header/footer page projection), PAGE/NUMPAGES resolve against this context. */
  readonly pageContext?: FieldPageContext;
  /** Derived footnote/endnote marks for noteReference / noteRef projection. */
  readonly noteMarks?: import('./note-projection.ts').NoteMarkContext;
  /** Body list items (cells too); absent for stories off the body counter stream. */
  readonly listItems?: ReadonlyMap<string, ResolvedListItem>;
  /** Text-box story layout and its host break-key invalidation, structurally inseparable. */
  readonly hostedStory?: HostedStoryFlowDeps;
  /**
   * `w:settings/w:defaultTabStop` in points; absent keeps the 0.5" schema default. A cell
   * paragraph tabs on the same document-wide grid as a body paragraph.
   */
  readonly defaultTabStopPt?: number;
  readonly compatibilityMode?: number;
  /** Only set in a header or footer. Before mode 15, only its table cells wrap text. */
  readonly headerFooterAnchorsWrapText?: boolean;
  readonly outOfCellFloatParagraphs?: ReadonlySet<string>; // see table-out-of-cell-floats.ts
  /** Story boxes start their first table at traversal depth one. */
  readonly tableNestingOffset?: 1;
  /** The story is a text box's content. */
  readonly textBoxStory?: true;
  /** The story is a footnote or endnote. Its exact rows keep their rules inside them. */
  readonly noteStory?: true;
  /** The cell content belongs to a fixed-layout table (`nestedAutofitStructure`). */
  readonly parentTableFixed?: true | undefined;
  /** Section inputs validated for nested rows of a fixed parent. */
  readonly nestedRowScope?: string;
  /**
   * Turns a typed `w:hyperlink` into the sanitized record its spans carry. A link in a
   * table cell is an ordinary link; without this it would paint its text and be dead.
   */
  readonly projectLink?: HyperlinkProjector;
  /** Same seam for HYPERLINK fields: a field in a table cell is an ordinary field. */
  readonly projectFieldLink?: FieldLinkProjector;
  /** Field-code inspection projection. @internal */
  readonly showFieldCodes?: boolean;
  /** @internal */
  readonly fieldCodeRanges?: import('./field-code-toc.ts').FieldCodeRanges;
  /** TOC link ranges by paragraph id. Required: outside a TOC, pass `undefined`. @internal */
  readonly tocLinkStyleRanges: import('./toc-link-formatting.ts').TocLinkRanges | undefined;
  /** Document properties for document-property fields; the same object every flow shares. */
  readonly documentProperties?: import('@docx-editor.dev/core/store').DocumentProperties;
  /**
   * True when this table is in BODY flow, whose page fields are substituted at document finalize.
   * Propagates to every cell paragraph so a body-table PAGE field paints a placeholder; a table
   * in a header/footer keeps this false and its own live page path.
   */
  readonly bodyPageFields?: import('./field-page-furniture.ts').BodyPageFieldContext | false;
  /**
   * The story's resolved REF inputs — a REF field in a table cell is an ordinary field.
   * Present only in body flow, which folds the resolved values into every cell break key.
   */
  readonly refFields?: import('./field-ref.ts').RefFieldContext;
  readonly inlineDrawingLayout?: import('./drawing-layout.ts').InlineDrawingLayoutContext;
  /** Row page bottom, and the legacy crossing sink of row-start probes (`cellAnchorPageFit`). */
  readonly cellPageBottom?: number;
  readonly onCellAnchorCrossing?: () => void;
  /** Where inline pictures may paint sideways: the cell box, or a header's sheet; else the text. */
  readonly inlinePictureRoom?: InlinePictureRoom | undefined;
  /** Per-paragraph drawing projection/resource token for break cache keys. */
  readonly drawingTokenForParagraph?: (paragraph: OoxmlNode) => string;
  /** Per-paragraph semantic projection identity for cached cell lines. */
  readonly projectionTokenForParagraph?: (paragraph: OoxmlNode) => string;
  /** @deprecated Prefer {@link drawingTokenForParagraph}. */
  readonly drawingLayoutToken?: string;
  /**
   * Shared sparse ownership-interval budget for border finalize across nested tables in
   * one layout pass. Created once per flow; omit only in isolated unit tests.
   */
  readonly borderOwnershipBudget?: TableBorderOwnershipBudget;
  /**
   * Shared cell-visit budget for vMerge span resolve across nested tables in one layout
   * pass. Exhaustion fails soft (remaining restarts keep rowSpan 1).
   */
  readonly vMergeResolveBudget?: TableVMergeResolveBudget;
  /**
   * This layout is a MEASUREMENT, not a placement: nothing it produces is painted.
   *
   * A probe of one row lays out every nested table inside it, and planning merge heights in
   * those tables means probing THEIR rows, which lays out the tables below them again. That
   * multiplies rather than adds — a merge at each level of a nest a file controls ran three
   * times slower per level and took minutes at `MAX_TABLE_NESTING`. So a probe measures
   * nested tables unplanned, which is the height they had before this module existed.
   *
   * Erring tall is the safe direction: the caller reserves more room than the real
   * placement needs, which can move a row to a fresh page early but can never overflow the
   * page it was admitted onto.
   */
  readonly measuringOnly?: boolean;
  /** A kept row's successor opens with its whole `w:keepLines` paragraphs (`table-row-keeps.ts`). */
  readonly keepLinesOpening?: boolean;
  /**
   * Which tracked revisions this pass resolves away. A cell paragraph must resolve the same
   * mode as a body paragraph, or one table would show the proposed result while the text
   * around it showed the original.
   */
  readonly displayMode?: RevisionDisplayMode;
  readonly revisionAuthorFilter?: RevisionAuthorFilter;
  readonly anchorFrameBase?: () => Omit<
    DrawingAnchorFrameContext,
    'paragraphBox' | 'anchorLineBox' | 'anchorCharacterX' | 'columnBox' | 'cellBox' | 'layoutInCell'
  >;
  readonly pageContentClip?: () => import('./semantic-records.ts').LayoutBox;
  readonly collectAnchoredDrawings?: (drawings: readonly AnchoredDrawingRecord[]) => void;
  /** Root anchor sink — preserved when row defer strips {@link collectAnchoredDrawings}. */
  readonly publishAnchoredDrawings?: (drawings: readonly AnchoredDrawingRecord[]) => void;
  readonly columnBoxForParagraph?: (
    paragraphBox: import('./semantic-records.ts').LayoutBox
  ) => import('./semantic-records.ts').LayoutBox;
  readonly deferAnchoredDrawings?: (pending: {
    readonly paragraph: OoxmlNode;
    readonly paragraphId: string;
    readonly paragraphBox: LayoutBox;
    readonly lines: readonly LineRecord[];
    readonly cellOriginX: number;
    readonly cellContentWidth: number;
  }) => void;
  readonly onAnchorShift?: (paragraphId: string, dy: number) => void;
  readonly onAnchorRepublish?: (
    paragraphId: string,
    drawings: readonly AnchoredDrawingRecord[]
  ) => void;
  /** When true, row finalize forwards deferred anchors without publishing them. */
  readonly anchorDeferOnly?: boolean;
  /** Body-page wrap exclusion zones active while breaking cell paragraphs. */
  readonly pageExclusionZones?: () => readonly import('./drawing-exclusion.ts').ExclusionZone[];
  /** Document-order index for filtering wrap zones to earlier anchors only. */
  readonly paragraphOrderIndex?: (paragraphId: string) => number | undefined;
  /** The pictures anchored after a table that reach back to it; the body flow's tables only. */
  readonly raisedPictures?: import('./raised-picture-tables.ts').RaisedPictureHook | undefined;
  /** The first paragraph of a table that opens the body, which keeps its end mark (`cellHidesEndMark`). */
  readonly documentFirstParagraphId?: string;
  /** The cell box whose flow places nested floating tables (`cell-float-tables.ts`). */
  readonly cellFloatBox?: import('./cell-float-tables.ts').CellFloatBox;
  /**
   * Reports every break-cache key a cell paragraph is cached under, so the host's
   * cache retention can name a table's cell entries without laying the table out.
   */
  readonly onCellBreakKey?: (key: string) => void;
}
