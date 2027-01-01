import type { ScreenMarkup } from './screen-markup.ts';
// Options for `breakParagraph`. Re-exported from `paragraph-flow.ts`.

import type { DocumentProperties, OoxmlProperty } from '@docx-editor.dev/core/store';
import type { AdvanceShiftPlan } from './advance-field-flow.ts';
import type { CellAnchorScope } from './cell-anchor-layout.ts';
import type { CjkParagraphTypography } from './cjk-typography.ts';
import type { ExclusionZone } from './drawing-exclusion.ts';
import type { InlineDrawingLayoutContext } from './drawing-layout.ts';
import type { FieldLinkProjector, HyperlinkProjector } from './field-projection.ts';
import type { ParagraphLineSpacing } from './paragraph-style.ts';
import type { RevisionAuthorFilter, RevisionDisplayMode } from './revision-projection.ts';
import type { ThemeFonts } from './run-style.ts';
import type { LayoutBox } from './semantic-records.ts';
import type { SpaceShrinkRule } from './space-shrink-rule.ts';
import type { ParagraphHyphenation } from './hyphenation/automatic-hyphen-break.ts';

/** Paragraph geometry affects line starts and heights, so callers must include it in cache keys. */
export interface ParagraphFlowOptions {
  readonly paragraphRtl?: boolean;
  /**
   * How a line may compress its inter-word spaces to keep the word that overflows it
   * (`resolveSpaceShrinkRule`). Absent, lines keep natural spaces.
   */
  readonly spaceShrink?: SpaceShrinkRule;
  /** Automatic hyphenation of words at line ends (`paragraphHyphenation`). Absent, none. */
  readonly hyphenation?: ParagraphHyphenation;
  /** A left tab stop past the margin is honoured, and its text may run past the margin. */
  readonly leftTabsPastMargin?: boolean;
  /**
   * A center, right, or decimal tab stop at or past the right indent keeps its position, and
   * the text aligned at it may run past the margin without a wrap.
   */
  readonly alignedTabsPastIndent?: boolean;
  /**
   * A tab after text that ends on a custom stop at the right edge stays on the line when no
   * stop lies past it. Table cells ignore it: there the tab opens the next line.
   */
  readonly edgeStopKeepsTrailingTabs?: boolean;
  /**
   * A tab after content whose next stop is a custom left stop past the margin, or past the text
   * edge of its table cell, opens the next line. Lines beside a wrapped object ignore it.
   */
  readonly customStopPastMarginOpensLine?: boolean;
  /** An inline object opening its line stays on it beside a float, however wide. */
  readonly inlineObjectsBesideFloats?: boolean;
  /** Square wrapping on the largest side breaks a tie to the physical left (mode 15 and later). */
  readonly largestWrapTieLeft?: boolean;
  /** ADVANCE fields that open an `auto` line count in its spacing band (mode 15 and later). */
  readonly advanceFieldSetsLineBand?: boolean;
  /**
   * A Korean paragraph-final mark that hangs lets the text before it fill the measure (mode 15
   * and later). Otherwise that last line keeps its natural width.
   */
  readonly koreanHangingLineFills?: boolean;
  /**
   * A paragraph that holds only anchors resolves their wrap from its own top (mode 15 and
   * later). Its mark can then clear an earlier drawing without moving its own drawings.
   */
  readonly anchorOnlyParagraphWrapExclusion?: boolean;
  /** A body paragraph, where a column break ends its column. */
  readonly columnBreaksEndColumns?: boolean;
  /** The paragraph mark after a closing page break takes a line on the next page. */
  readonly pageBreakMarkOnNextPage?: boolean;
  /**
   * The paragraph is justified (`w:jc`): it may compress East Asian punctuation to fit a line.
   * The optical fitter also fits other alignments in a legacy compatibility mode
   * (`w:compatSetting` `compatibilityMode` 14 or earlier, or none).
   */
  readonly cjkPunctuationFit?: boolean;
  /**
   * The paragraph is justified (`w:jc`, `CT_Jc`, 17.3.1.13: `both`, `distribute`, and the
   * values that set like them): a line that wraps takes its slack as stretch.
   */
  readonly justified?: boolean;
  readonly typography?: CjkParagraphTypography;
  readonly lineSpacing?: ParagraphLineSpacing;
  /** First-line offset from the paragraph indent: `w:firstLine` right, `w:hanging` left. */
  readonly firstLineOffset?: number;
  /**
   * Baseline floor for the FIRST line, in points: a picture-bullet marker sits on it. The
   * floor lowers the baseline and grows the box alike, so no later line moves. `exact` clips.
   */
  readonly firstLineMinimumBaseline?: number;
  /**
   * The height of the box that an unused picture bullet definition reserves on the FIRST line
   * (`opening-line-box.ts`). {@link firstLineMinimumBaseline} is then the same number. Only a
   * paragraph without content reads it. See `first-line-mark-styles.ts`.
   */
  readonly openingLineBoxHeight?: number;
  /**
   * The list marker face's own ascent, reserved above the FIRST line's baseline.
   *
   * Layout sets the number or bullet on that baseline, so a level `w:rFonts`/`w:sz` taller
   * than the paragraph's own font pushes the line down by the excess. It applies BEFORE line
   * spacing, because the marker grows the natural line that an `auto` multiple then scales.
   * The marker never deepens the line below its baseline ({@link listMarkerFirstLineMetrics}).
   */
  readonly firstLineMarkerAscent?: number;
  /** Marker depth for floating object clearance only. It does not change the line pitch. */
  readonly firstLineMarkerDescent?: number;
  /** The part of {@link firstLineMarkerAscent} that is room for the marker's text effects. */
  readonly firstLineMarkerEffectRoom?: number;
  /**
   * How far the middle of the first-line marker's face sits above its baseline. Lines that
   * center their runs (`centersLineRuns`) center the marker with it.
   */
  readonly firstLineMarkerCenter?: number;
  /** The paragraph centers the runs of each line (`w:textAlignment` `center`, 17.3.1.39). */
  readonly centersLineRuns?: boolean;
  /**
   * With {@link centersLineRuns}, a line of text and one picture is at least as high as the font
   * of the run that holds the picture. See `fitLineToCenteredPicture`.
   */
  readonly centeredPictureKeepsRunFont?: boolean;
  /**
   * A line that holds only inline drawings takes their height, without its run font, before the
   * minimum of `w:spacing` applies. See `drawing-only-line.ts`.
   */
  readonly drawingsSetLineHeight?: boolean;
  /**
   * Spaces that end the paragraph wrap after an opening inline drawing wider than its line.
   * See `lineEndCrossing` in `line-end-whitespace.ts`.
   */
  readonly endSpacesWrapAfterDrawing?: boolean;
  /**
   * An opening inline drawing whose following text wraps sets the height of its line, without
   * its run font. See `drawing-only-line.ts`.
   */
  readonly wrappedDrawingSetsLineHeight?: boolean;
  /**
   * Automatic spacing scales the font height of the tabs and spaces before an inline drawing on
   * a line without text. See `drawing-only-line.ts`.
   */
  readonly leadingWhitespaceSpacesDrawing?: boolean;
  /**
   * Page breaks that open the paragraph pass the first-line slot (offset and marker floors) on
   * to the first line after them, where body layout publishes the list marker. A continuation
   * from `startOffset` keeps the slot only when nothing but page breaks precedes it.
   */
  readonly firstLineAfterLeadingBreaks?: boolean;
  /** Re-break only the unplaced suffix when an unequal-width column follows. */
  readonly startOffset?: number;
  /** Text column bounds in indentLeft coordinates. Margin-relative positional tabs use these
   * bounds; absent, they use the paragraph column, which differs when indents are present. */
  readonly marginExtent?: { readonly left: number; readonly right: number };
  /** Sanitize hyperlink relationships. Without a resolver, text paints without a link. */
  readonly projectLink?: HyperlinkProjector;
  /** Sanitize HYPERLINK field targets; otherwise paint the cached result without a link. */
  readonly projectFieldLink?: FieldLinkProjector;
  /** Field-code inspection projection. @internal */
  readonly showFieldCodes?: boolean;
  /** @internal */
  readonly fieldCodeRanges?: readonly import('./field-code-toc.ts').FieldCodeRange[];
  /** @internal TOC character-style suppression. */
  readonly tocLinkStyleRanges?: readonly import('./toc-link-formatting.ts').TocLinkRange[];
  /**
   * The document's parsed metadata, for document-property fields (TITLE, AUTHOR, …).
   *
   * Document-global rather than per-paragraph — the surface reads it once from the store and
   * hands the same object to every flow. Absent means such a field paints its cached result or
   * nothing, the same degradation as a furniture-only pass.
   */
  readonly documentProperties?: DocumentProperties;
  /**
   * True when this is BODY flow, whose PAGE/NUMPAGES/SECTIONPAGES fields are substituted at
   * document finalize (`substituteBodyPageFields`). Only then does an empty-cache page field
   * paint a placeholder digit; headers/footers, notes and text boxes leave it blank, keeping
   * their own live path or their deferral, so a placeholder is never stranded unsubstituted.
   */
  readonly bodyPageFields?: import('./field-page-furniture.ts').BodyPageFieldContext | false;
  /**
   * The story's resolved REF inputs (bookmark targets + numbering), for live REF results.
   *
   * Supplied by the body flow, whose block cache keys fold the resolved values — a flow that
   * threads this WITHOUT keying on those values would serve stale breaks after a renumbering
   * edit. Absent means REF fields paint their cached results, the safe degradation every
   * other story (headers/footers, notes, text boxes) currently takes.
   */
  readonly refFields?: import('./field-ref.ts').RefFieldContext;
  /**
   * Which revisions this break resolves away.
   *
   * A different mode is a different break — the proposed result drops deleted text, so lines
   * wrap elsewhere — so it belongs in the caller's cache key alongside line spacing.
   */
  readonly displayMode?: RevisionDisplayMode;
  /** Reviewers whose revisions project as accepted for this layout pass. */
  readonly revisionAuthorFilter?: RevisionAuthorFilter;
  /** Derived footnote/endnote marks for noteReference / noteRef projection. */
  readonly noteMarks?: import('./note-projection.ts').NoteMarkContext;
  /** Inline drawing projection + resource lookup for typed `w:drawing` nodes. */
  readonly inlineDrawingLayout?: InlineDrawingLayoutContext;
  /** Lay out the content of an inline text box. */
  readonly layoutTextboxStory?: import('./inline-textbox-flow.ts').TextboxStoryLayouter;
  /** Column's paragraph-relative left edge; oversized inline extents clip here without scaling. */
  readonly contentLeft?: number;
  /** Right edge of the containing text column in paragraph-relative coordinates. */
  readonly contentRight?: number;
  /** @internal Line placement applies the horizontal clip: the paper, a cell box, or a column. */
  readonly deferInlineDrawingHorizontalClip?: boolean;
  /**
   * Horizontal origin of the active column within page-content coordinates.
   * Line x offsets are column-local; exclusion zones are page-wide.
   */
  readonly contentOriginX?: number;
  /** Page-content Y where this paragraph starts — for anchored wrap exclusion at break time. */
  readonly paragraphStartY?: number;
  /** Anchor origin before displacement that its own wrap caused in a preceding paragraph. */
  readonly anchorParagraphStartY?: number;
  /** Spacing applied above the first line; `paragraphStartY` already includes it. */
  readonly paragraphSpaceBefore?: number;
  /**
   * The page frames of the body page being filled. A band of the paragraph's own that the page
   * or a margin positions sits where they put it, not at its anchor line.
   */
  readonly anchorFrameBase?: ReturnType<
    typeof import('./body-flow-helpers.ts').bodyAnchorFrameBase
  >;
  /**
   * Set for a header or footer paragraph outside a table cell whose text wraps around its
   * objects. The paragraph's own wrapping objects carve where the story frames place them, and
   * an empty paragraph moves below them (`story-own-anchors.ts`).
   */
  readonly storyOwnAnchor?: import('./story-own-anchors.ts').StoryOwnAnchor;
  /**
   * Page-content Y of the flow region's bottom. An empty line does not move below a float
   * anchored in its own paragraph past it: the float travels with the paragraph, so the
   * next region would block the line the same way.
   */
  readonly regionBottomY?: number;
  /**
   * Model offsets of the paragraph's own paragraph-framed top-and-bottom anchors whose bands
   * apply from the first line, set on the second break of `top-and-bottom-earlier-lines.ts`.
   */
  readonly ownBandsFromFirstLine?: ReadonlySet<number>;
  /**
   * The least text box that a line wraps beside floats with, by the model offset where the line
   * starts. It changes no line metrics. Set on the later breaks of `own-wrap-rebreak.ts`.
   */
  readonly wrapHeightFloors?: ReadonlyMap<
    number,
    { readonly height: number; readonly baseline: number }
  >;
  /** Active exclusion zones on the current page while breaking. */
  readonly pageExclusionZones?: readonly ExclusionZone[];
  /** When breaking inside a table cell, the cell content box for anchored frame resolution. */
  readonly anchorCellBox?: LayoutBox | null;
  /** With {@link anchorCellBox}: what decides the cell's anchors' `layoutInCell`. */
  readonly cellAnchorScope?: CellAnchorScope;
  /**
   * A manual page break keeps its model offset but has no geometry, as in a table cell. Set for
   * a paragraph in a text frame (`w:framePr`): the frame stays on its page, and the text after
   * the break continues on the same line.
   */
  readonly pageBreaksIgnored?: true;
  /**
   * Instruction-only TOC paragraphs and ending field chrome can carry no measurable text.
   * When set, an otherwise empty break returns no lines. A paragraph mark after a TOC
   * separator belongs to the result and must retain its ordinary empty line instead.
   */
  readonly suppressEmptyPlaceholderLine?: boolean;
  /**
   * The theme's Latin typefaces, resolving `w:rFonts` theme references.
   *
   * A different theme measures every `+Body`/`+Headings` run in a different face, so it
   * belongs in the caller's cache key. The BODY lane has that: `semantic-layout` folds
   * `StyleCascadeTable.cacheToken` into its producer. The header/footer and note lanes pass
   * the raw surface producer instead, so their keys carry the cascaded `w:rFonts` property
   * but not the theme it resolves through. That is safe only because the theme is memoized
   * per session and every reload rebuilds the surface with a fresh cache — a live retheme
   * would need `cacheToken` folded into those producers too.
   */
  readonly themeFonts?: ThemeFonts;
  /** Stable measurement producer token for cross-break equation geometry reuse. */
  readonly equationCacheToken?: string;
  /**
   * Paragraph-mark cascade for empty-line metrics and last-line mark height.
   * When omitted, falls back to the content `inheritedRunProperties` argument.
   */
  readonly markRunProperties?: readonly OoxmlProperty[];
  /**
   * The text ranges that ADVANCE fields move vertically, from an earlier break of the same
   * paragraph. Set only by `breakParagraph` for its later passes; see `advance-field-flow.ts`.
   */
  readonly advanceShifts?: AdvanceShiftPlan;
}

/**
 * Flow options for a paragraph break, with the TOC link ranges stated. A new story flow cannot
 * skip the TOC rule and still compile. Outside a TOC, pass `undefined`.
 */
export type TocParagraphFlowOptions = ParagraphFlowOptions & {
  readonly markup?: ScreenMarkup;
  readonly placedXml?: number;
  readonly tocLinkStyleRanges: ParagraphFlowOptions['tocLinkStyleRanges'];
};
