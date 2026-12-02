// The frames a floating object resolves its position against (`wp:positionH` and
// `wp:positionV`, CT_PosH and CT_PosV, ECMA-376 Part 1, 20.4.2.10 and 20.4.2.11).

import type { LayoutBox } from './semantic-records.ts';

export type DrawingAnchorStoryKind = 'body' | 'header' | 'footer' | 'footnote' | 'endnote';

export interface DrawingAnchorFrameContext {
  readonly pageNumber: number;
  readonly pageWidth: number;
  readonly pageHeight: number;
  readonly marginLeft: number;
  readonly marginRight: number;
  /**
   * Authored `w:pgMar` bottom. The bottom margin band (the `bottomMargin` frame, and the
   * `insideMargin` and `outsideMargin` frames on even pages) starts there: a page-setup
   * landmark, so a footer taller than that margin must not move it.
   */
  readonly marginBottom: number;
  /**
   * Distance from the frame origin (the body content box top) up to the sheet top, and from
   * the content box bottom down to the sheet bottom. NOT the authored `w:pgMar` values: a
   * header taller than the top margin pushes the body content box down, and a page-relative
   * anchor resolved against the authored margin then lands that difference too low (#274).
   * HF stories keep authored page/landmark insets; attached pages supply effective margin frames.
   * Horizontal insets stay authored because nothing pushes the content box sideways; future
   * gutters or binding offsets need their own field.
   */
  readonly contentInsetTop: number;
  readonly contentInsetBottom: number;
  readonly contentWidth: number;
  readonly verticalMarginFrame?: { readonly top: number; readonly height: number };
  /**
   * The sheet's margin box on the inline axis, where it is not the content box: a section that
   * starts with `w:type="continuous"` (17.6.22) has its own `w:pgMar` (17.6.11) side margins,
   * and the `margin` frame (ST_RelFromH, 20.4.3.4) stays on the margins of the shared sheet.
   */
  readonly horizontalMarginFrame?: { readonly left: number; readonly width: number };
  /** Sheet top in header story coordinates. Body stories use their content inset. */
  readonly topMarginFrameOrigin?: number;
  /**
   * Height of the top margin band: from the sheet top to the body content top on this page. A
   * header taller than the top margin pushes the body down and makes the band taller. Header
   * and footer stories set it; the body uses its content inset, which already includes that.
   */
  readonly topMarginBandHeight?: number | undefined;
  /** Body flow height on the current page (may shrink for notes/HF reserves). */
  readonly contentHeight: number;
  /** Content band between the insets: pageHeight − contentInsetTop − contentInsetBottom. */
  readonly contentBandHeight: number;
  readonly paragraphBox: LayoutBox;
  readonly anchorLineBox: LayoutBox;
  readonly anchorCharacterX: number;
  readonly columnBox: LayoutBox;
  readonly cellBox: LayoutBox | null;
  /** Cell text column, excluding padding; the physical cell still owns clipping. */
  readonly cellContentBox?: LayoutBox;
  readonly layoutInCell: boolean;
  /** The cell box is a real table cell, not a header, footer or text-box story box. */
  readonly inTableCell?: boolean;
  readonly ownerPartName: string;
  readonly storyKind: DrawingAnchorStoryKind;
  /**
   * A wrapping body object positioned from its paragraph never starts above the content box
   * top (`wrappedAnchorsStayBelowTopMargin`). Set by the body frame base in modern modes.
   */
  readonly wrappedParagraphAnchorsBelowContentTop?: boolean;
  /** A column `left`/`right` alignment keeps the paragraph indents (legacy modes). */
  readonly columnAlignmentFollowsIndents?: boolean;
  /**
   * Where a wrapping body object positioned from its paragraph or line must end: the content
   * box bottom in modern modes (`wrappedAnchorsEndAtBottomMargin`), the sheet bottom in legacy
   * modes (`wrappedAnchorsEndOnSheet`). Set only by the body frame base, so a story without a
   * real sheet never lifts an object.
   */
  readonly wrappedParagraphAnchorBottom?: 'margin' | 'sheet';
  /**
   * A wrapping object stays inside the sheet across the page (`float-placement.ts`). Set only
   * by the body frame base, so a header, footer, or story without a real sheet never moves one.
   */
  readonly wrappingFloatsStayOnSheet?: boolean;
  /**
   * A wrapping object laid out in a real table cell stays inside the cell. Publication reads
   * {@link inTableCell}; break-time wrap synthesis, which has no such flag, sets this.
   */
  readonly wrappingFloatsStayInCell?: boolean;
  /**
   * Called whenever a frame or alignment resolution reads the parity of
   * {@link pageNumber}. Incremental layout listens so it knows a section's
   * geometry depends on where in the document its pages start.
   */
  readonly onPageParityRead?: () => void;
}
