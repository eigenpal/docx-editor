// Every layout behavior that depends on the compatibility mode or on a compatibility
// option, as a named rule. Layout asks `hasCompatibilityRule(compatibilityMode, 'name')` or
// `profile.has('name')` and never compares mode numbers itself; the
// `docx/no-raw-compatibility-mode` lint rule enforces that. See
// docs/architecture/compatibility-modes.md.

import type { CompatibilityProfile } from './compatibility-profile.ts';

/**
 * How a mode value lays out.
 *
 * - `legacy`: no declaration, 11, 12 or 14. Layout treats a document without a declaration
 *   as one that declares 12, the [MS-DOCX] default.
 * - `modern`: 15 and every value above it. Layout treats 16, 17, 99 and 9999 as 15.
 * - `unlisted`: any other value, such as 13, which is an invalid declaration. No rule applies.
 */
export type CompatibilityModeClass = 'legacy' | 'modern' | 'unlisted';

/** The class of a threaded mode value; `undefined` is an absent or refused declaration. */
export function compatibilityModeClass(value: number | undefined): CompatibilityModeClass {
  if (value === undefined || value === 11 || value === 12 || value === 14) return 'legacy';
  return value >= 15 ? 'modern' : 'unlisted';
}

interface Rule {
  /** What layout does when the rule applies. */
  readonly behavior: string;
  /** The specification section of the construct the rule acts on. */
  readonly source: string;
}

interface ModeRule extends Rule {
  readonly mode: 'legacy' | 'modern';
}

interface ProfileRule extends Rule {
  readonly applies: (profile: CompatibilityProfile) => boolean;
}

const modern = (behavior: string, source: string): ModeRule => ({
  mode: 'modern',
  behavior,
  source,
});
const legacy = (behavior: string, source: string): ModeRule => ({
  mode: 'legacy',
  behavior,
  source,
});

/**
 * Whether a threaded mode value reserves the box of `pictureDefinitionLineBox`. That rule
 * separates mode 14 from the other legacy modes, so it reads the value, not only the class.
 */
export function reservesPictureDefinitionLineBox(value: number | undefined): boolean {
  return value === 14 || compatibilityModeClass(value) === 'modern';
}

/**
 * Whether a threaded mode value applies `floatingTableCellsIgnoreSquares`. That rule separates
 * mode 14 from the other legacy modes, so it reads the value, not only the class.
 */
export function floatingTableCellsIgnoreSquares(value: number | undefined): boolean {
  return value === 14 || compatibilityModeClass(value) === 'modern';
}

/**
 * Whether a threaded mode value applies `drawingSetsMinimumLine`. That rule separates mode 14
 * from the other legacy modes, so it reads the value, not only the class.
 */
export function drawingSetsMinimumLine(value: number | undefined): boolean {
  return value === 14 || compatibilityModeClass(value) === 'modern';
}

/**
 * Whether a threaded mode value applies `spacedFloatingTableContentOrigin`. That rule separates
 * mode 14 from the other legacy modes, so it reads the value, not only the class.
 */
export function spacedFloatingTableContentOrigin(value: number | undefined): boolean {
  return value === 14;
}

/**
 * Whether a threaded mode value applies `wideDrawingWrapsAlone`. That rule separates mode 14
 * from the other legacy modes, so it reads the value, not only the class.
 */
export function wideDrawingWrapsAlone(value: number | undefined): boolean {
  return value === 14;
}

/**
 * Whether a threaded mode value applies `leadingWhitespaceSpacesDrawing`. That rule separates
 * mode 14 from the other legacy modes, so it reads the value, not only the class.
 */
export function leadingWhitespaceSpacesDrawing(value: number | undefined): boolean {
  return value === 14;
}

/**
 * Whether a threaded mode value applies `sectionMarkAfterPageFrameCollapses`. That rule separates
 * mode 14 from the other legacy modes, so it reads the value, not only the class.
 */
export function sectionMarkAfterPageFrameCollapses(value: number | undefined): boolean {
  return value === 14;
}

/** Rules that depend only on the mode. */
export const MODE_RULES = {
  autofitMarkClampsIndents: modern(
    'AutoFit measures each side of a paragraph mark from its cell edge and ignores negative distances',
    'ECMA-376 Part 1 §17.3.1.12 ind (CT_Ind), §17.18.87 ST_TblLayoutType'
  ),
  autofitMinimumSkipsFirstLine: legacy(
    'An autofit column minimum leaves out a positive first-line indent: a word too wide for the first line breaks there',
    'ECMA-376 Part 1 §17.3.1.12 ind'
  ),
  autofitMinimumNetsTrailingIndent: legacy(
    'An autofit column minimum adds a negative trailing indent to its text; other modes end the text at the cell content edge',
    'ECMA-376 Part 1 §17.3.1.12 ind (CT_Ind), §17.18.87 ST_TblLayoutType'
  ),
  autofitMinimumHyphenatesWords: modern(
    'With automatic hyphenation on, an autofit column minimum lets a word break between letters; legacy modes keep each word whole',
    'ECMA-376 Part 1 §17.15.1.10 autoHyphenation'
  ),
  hyphenationIgnoresZone: modern(
    'Automatic hyphenation does not read the hyphenation zone: a word that does not fit hyphenates at any room left on the line',
    'ECMA-376 Part 1 §17.15.1.53 hyphenationZone'
  ),
  autofitRefitsNestedCells: modern(
    'A nested autofit table whose stated cell widths pass its room gives way above each column content minimum',
    'ECMA-376 Part 1 §17.4.52 tblLayout'
  ),
  anchorOnlyParagraphSeeding: modern(
    'Seed the pages of consecutive anchor-only paragraphs before later bands wrap earlier text',
    'ECMA-376 Part 1 §20.4.2.3 anchor'
  ),
  anchorOnlyParagraphWrapExclusion: modern(
    'Anchor-only paragraphs and leading paragraph-relative anchors resolve their own wrap before first-fragment placement',
    'ECMA-376 Part 1 §20.4.2.3 anchor'
  ),
  anchorsLayOutInCell: modern(
    'Every anchored object in a table cell lays out in its cell; none is out of cell',
    'ECMA-376 Part 1 §20.4.2.3 anchor (layoutInCell)'
  ),
  distributedLinesSpreadCharacters: legacy(
    'A distributed paragraph spreads the slack of every line after every character, whatever the document defaults and run kerning. A space first takes up to its face average character width less its own advance',
    'ECMA-376 Part 1 §17.18.44 ST_Jc'
  ),
  fixedTableContentEdgeOrigin: legacy(
    'A table with an absolute width aligns the content edge of its aligned outer cell with the text column, with or without cell spacing; a leading alignment without a stated indent keeps the outer edge, and a conditional left cell margin moves it out',
    'ECMA-376 Part 1 §17.4.52 tblLayout'
  ),
  rowExceptionAlignment: legacy(
    "A table row places itself by its own w:tblPrEx alignment; a trailing-aligned row ends past the text edge by its first cell's leading margin",
    'ECMA-376 Part 1 §17.4.60 tblPrEx'
  ),
  firstRowExceptionAlignsTable: modern(
    "The first row's w:tblPrEx alignment aligns the whole table; later rows' alignments do not apply",
    'ECMA-376 Part 1 §17.4.60 tblPrEx'
  ),
  floatingTableContentOrigin: legacy(
    'A floating table with a numeric offset or a left, inside, right, or outside alignment positions its cell content, not its outer edge; a fixed table centered on the margin or page centers its content, also with merged cells',
    'ECMA-376 Part 1 §17.4.57 tblpPr'
  ),
  floatingTableTrailingSpace: modern(
    'A left-aligned table with equal outer margins and no opening side rules leaves trailing space in its positioning frame',
    'ECMA-376 Part 1 §17.4.57 tblpPr'
  ),
  floatingTableTextClearsOuterEdge: modern(
    'Body text on the right of a left-to-right floating table keeps its distance from the outside of the side rules, and at least half a point',
    'ECMA-376 Part 1 §17.4.57 tblpPr'
  ),
  floatingTableGapMovesLines: modern(
    'The distance above a text-anchored body floating table that leaves no passage moves the earlier lines it covers below the table; the table keeps its place',
    'ECMA-376 Part 1 §17.4.57 tblpPr'
  ),
  floatingTableIndentFrame: legacy(
    'A floating table that is not right-to-left sits its table indent inside its positioning frame: w:tblpPr places the frame, which is the indent wider than the table, and text wraps around the frame',
    'ECMA-376 Part 1 §17.4.50 tblInd'
  ),
  floatingBandHoldsSpaceAfter: legacy(
    'The last line of a paragraph and its space after must both clear a floating table band, or a drawing of an earlier paragraph, that leaves no passage; later modes test the line alone',
    'ECMA-376 Part 1 §17.3.1.33 spacing, §17.4.57 tblpPr, §20.4.2.17 wrapSquare, §20.4.2.20 wrapTopAndBottom'
  ),
  raisedFloatKeepsUnbalancedPlace: legacy(
    'A text-anchored floating table raised above its anchor in balanced section columns keeps its place from the unbalanced layout',
    'ECMA-376 Part 1 §17.4.57 tblpPr'
  ),
  columnHeightFollowsWidths: modern(
    'Balanced columns of plain paragraphs start at the first column share of the text width and move in line steps, at any line height; mode 13 starts at an even share and steps only for lines of at most 12pt',
    'ECMA-376 Part 1 §17.6.4 cols (CT_Columns)'
  ),
  columnHeightAveragesLines: legacy(
    'Balanced columns of plain paragraphs start at the first column share of the text width in whole twips, grow by the average height of the lines that fit, and never step down',
    'ECMA-376 Part 1 §17.6.4 cols (CT_Columns), §17.3.1.33 spacing (CT_Spacing)'
  ),
  raisedPictureMovesWholeTable: modern(
    'A picture raised above its paragraph moves an earlier table whole when it reaches any row; legacy modes only when it reaches the first row',
    'ECMA-376 Part 1 §20.4.2.11 positionV'
  ),
  floatingTableOverlapMovesLeft: modern(
    'A floating table that may not overlap moves left of the table it meets when the right side has no room',
    'ECMA-376 Part 1 §17.4.56 tblOverlap'
  ),
  cellFloatMovedDownIndents: modern(
    'A floating table in a table cell that moves below an earlier one also moves right by its own left text distance',
    'ECMA-376 Part 1 §17.4.56 tblOverlap'
  ),
  headerFooterAnchorsWrapText: modern(
    'Header and footer text outside tables wraps around anchored objects, a header moves below a picture that a later paragraph raises over its opening table, a paragraph top border ends at the footer page number frame that crosses it, and a lone centered footer frame without a vertical position sits at the top margin',
    'ECMA-376 Part 1 §20.4.2.3 anchor, §20.4.2.17 wrapSquare, §17.3.1.11 framePr, §17.3.1.42 top'
  ),
  isolatedHeaderKeepsWhole: legacy(
    'A row marked as a header after a body row moves whole but does not repeat',
    'ECMA-376 Part 1 §17.4.49 tblHeader'
  ),
  headerRowsKeepWithBody: modern(
    'Header rows keep with the opening body rows; the table starts on the next page if both do not fit',
    'ECMA-376 Part 1 §17.4.49 tblHeader'
  ),
  // w:compatSetting (CT_CompatSetting, ECMA-376 Part 1 §17.15.3.4) selects the mode.
  nestedOpeningRowYieldsMinimum: legacy(
    'The first row of a nested table that opens its cell starts where one line fits, even when its minimum height does not fit there. In modern modes the row moves to the next page',
    'ECMA-376 Part 1 §17.4.80 trHeight (CT_Height), §17.18.37 ST_HeightRule'
  ),
  justifiedSpaceShrink: modern(
    'Justified lines may shrink spaces to fit one more word',
    'ECMA-376 Part 1 §17.3.1.13 jc'
  ),
  // w:compatSetting (CT_CompatSetting, ECMA-376 Part 1 §17.15.3.4) selects the mode.
  breakAfterInitialHyphen: modern(
    'A hyphen-minus after a space can end a line before a Latin letter',
    'ECMA-376 Part 1 §17.3.3.31 t'
  ),
  balancedSpaceShrink: modern(
    'With balanced single-byte and double-byte widths, a space at the balanced width keeps it when justified and distributed lines shrink their spaces',
    'ECMA-376 Part 1 §17.15.3.3 balanceSingleByteDoubleByteWidth'
  ),
  balancedSpacesSpreadAsCharacters: legacy(
    'With balanced single-byte and double-byte widths, a justified or distributed line gives each space between two East Asian characters the same steps as those characters, before and after it, and no share of its own',
    'ECMA-376 Part 1 §17.15.3.3 balanceSingleByteDoubleByteWidth'
  ),
  keepNextGivesTailLines: modern(
    'When a keep-with-next chain must leave the page, the nearest kept paragraph that may split gives its last lines to the next page',
    'ECMA-376 Part 1 §17.3.1.15 keepNext'
  ),
  // w:compatSetting (CT_CompatSetting, ECMA-376 Part 1, 17.15.3.4) selects the mode.
  legacyFramePassage: legacy(
    'Text beside a body frame needs a passage at least one inch wide',
    'ECMA-376 Part 1 §17.3.1.11 framePr'
  ),
  legacyPercentTableContentWidth: legacy(
    'A top-level percent-width table resolves its width against the legacy content width',
    'ECMA-376 Part 1 §17.4.63 tblW'
  ),
  legacySharedGridLineSideRules: legacy(
    'Collapsed side rules center on shared grid lines for every simple table, in either direction; a percent width keeps the legacy reference box',
    'ECMA-376 Part 1 §17.4.38 tblBorders'
  ),
  legacySpacedFrameRuleCenters: legacy(
    'A spaced table aligns the centers of its outer frame rules; later modes align their outer edges',
    'ECMA-376 Part 1 §17.4.38 tblBorders'
  ),
  modernBidiTableRuleShift: modern(
    'A right-to-left table sits half its mean outer side rule toward its visual left',
    'ECMA-376 Part 1 §17.4.1 bidiVisual'
  ),
  modernGridLineSideRules: modern(
    'Simple side borders share grid lines in absolute, automatic, and percentage tables. Outer borders determine the grid offset. In left-aligned AutoFit tables with automatic width, equal single outer borders in the first row also set the grid width.',
    'ECMA-376 Part 1 §17.4.38 tblBorders'
  ),
  noteAreaHoldsLineSpacing: modern(
    'Auto line spacing below a body line must fit above the footnote area; legacy modes let it cross the area as it crosses a bottom margin',
    'ECMA-376 Part 1 §17.11 Footnotes and Endnotes'
  ),
  noteAreaHoldsSpaceAfter: modern(
    'A paragraph space after must fit above the footnote area; legacy modes let a paragraph that cites no footnote cross the area as it crosses a bottom margin',
    'ECMA-376 Part 1 §17.11 Footnotes and Endnotes'
  ),
  noteAreaKeepsNoticeRoom: legacy(
    'Every footnote area keeps the height of the continuation notice below its notes; later modes take that height only where a note continues',
    'ECMA-376 Part 1 §17.11.10 footnote'
  ),
  noteContinuationKeepsSeparator: modern(
    'A footnote area that continues a note from an earlier page draws the separator; legacy modes draw the continuation separator',
    'ECMA-376 Part 1 §17.11.23 separator'
  ),
  noteTableCellKeeps: modern(
    'Note reference bands in table rows honor cell widow control and keep-lines cuts',
    'ECMA-376 Part 1 §17.11 Footnotes and Endnotes'
  ),
  floatingTableNoteSeparator: legacy(
    'A floating table can share the blank space above its footnote rule with a closing section mark',
    'ECMA-376 Part 1 §17.4.57 tblpPr and §17.11.23 separator'
  ),
  openingColumnBreakTakesNoLine: legacy(
    'A column break that opens a paragraph leaves no line in the column it ends',
    'ECMA-376 Part 1 §17.3.3.1 br'
  ),
  inlineObjectStaysBesideFloat: legacy(
    'An inline object that opens its line stays on it beside a float even when it is wider than the gap there, and runs past the margin or over the float. In modern modes it moves below the float',
    'ECMA-376 Part 1 §20.4.2.3 anchor'
  ),
  leftTabStopsPastMargin: legacy(
    'A custom left tab stop past the margin is honoured, the text after it may run past the margin, and later tabs stay on that line. In modern modes the stop reaches the margin and its text wraps there',
    'ECMA-376 Part 1 §17.3.1.37 tabs'
  ),
  alignedTabStopsPastIndent: legacy(
    'A center, right, or decimal tab stop at or past the right indent keeps its position, the text aligned at it runs past the margin without a wrap, and later tabs stay on that line. In modern modes the stop reaches the margin at most, and its text ends at the margin for a stop up to the margin, or at the right indent for a stop past it',
    'ECMA-376 Part 1 §17.3.1.37 tab'
  ),
  edgeStopKeepsTrailingTabs: legacy(
    'Outside a table cell, a tab after text that ends on a custom stop at the right edge stays on that line when no stop lies past it. In modern modes, and in table cells in every mode, the tab opens the next line',
    'ECMA-376 Part 1 §17.3.3.32 tab'
  ),
  customStopPastMarginOpensLine: modern(
    'Away from wrapped objects, a tab after content whose next stop is a custom left stop past the margin, or past the text edge of its table cell, opens the next line and reaches its first stop there. A stop up to that edge takes the tab on its line. In legacy modes the tab stays on its line',
    'ECMA-376 Part 1 §17.3.3.32 tab'
  ),
  oversizedRowKeepGroupReleases: legacy(
    'A kept row group that exceeds a fresh page starts beside preceding content, except directly below authored headers',
    'ECMA-376 Part 1 §17.3.1.15 keepNext'
  ),
  lineEndPunctuationAtEveryAlignment: legacy(
    'Line-end East Asian punctuation hangs past the margin at every paragraph alignment, and the text before it fills the measure. The paragraph kinsoku switch does not stop it. With punctuation compression (w:characterSpacingControl), punctuation compresses to fit a line at every alignment, within half the advance of each group it admits, and Korean marks keep their advances; a hyphen-minus before a letter, digit, or symbol is no break opportunity. Modern modes hang and fit only in justified and distributed paragraphs',
    'ECMA-376 Part 1 §17.3.1.21 overflowPunct'
  ),
  koreanHangingLineFills: modern(
    'A Korean paragraph-final mark that hangs past the margin lets the text before it fill the measure. Earlier modes keep that last line at its natural width',
    'ECMA-376 Part 1 §17.3.1.21 overflowPunct'
  ),
  largestWrapTieLeft: modern(
    'Square wrapping on the largest side keeps text on the physical left when both sides are equally wide; earlier modes keep it on the right',
    'ECMA-376 Part 1 §20.4.2.17 wrapSquare'
  ),
  advanceFieldSetsLineBand: modern(
    'The runs of vertical ADVANCE fields before the text of a line count in the band that an auto line-spacing multiple scales. The other modes count only the text',
    'ECMA-376 Part 1 §17.16.5.2 ADVANCE and §17.3.1.33 spacing'
  ),
  // w:compatSetting (CT_CompatSetting, ECMA-376 Part 1 §17.15.3.4) selects the mode.
  centeredPictureKeepsRunFont: modern(
    'A single-spaced line that centers its text on one inline picture is at least as high as the font of the run that holds the picture. The extra room goes above the text and the picture',
    'ECMA-376 Part 1 §17.3.1.39 textAlignment and §20.4.2.8 inline'
  ),
  wrapIgnoresMultipleSpacingExtra: modern(
    'A wrap band moves a line only where it crosses the text or picture of the line, not the extra space an auto line-spacing multiple adds below it',
    'ECMA-376 Part 1 §17.3.1.33 spacing'
  ),
  positionedTableBreaksAtMargin: modern(
    'A page- or margin-positioned table that breaks ends its first fragment at the bottom margin, not the page edge',
    'ECMA-376 Part 1 §17.4.57 tblpPr'
  ),
  positionedTableMovesCoveredLines: legacy(
    'A page- or margin-positioned table that breaks and starts above the body cursor moves the lines it covers below its first part, when they fit there. In modern modes the table opens the next page',
    'ECMA-376 Part 1 §17.4.57 tblpPr'
  ),
  omittedRepeatEndsPage: modern(
    'Content after a table whose last page leaves out the repeated header rows starts on the next page',
    'ECMA-376 Part 1 §17.4.49 tblHeader'
  ),
  pageBreakBeforeKeepsSpace: legacy(
    'A paragraph with a page break before keeps its space before at the top of the new page. In modern modes only the first block of a section keeps it',
    'ECMA-376 Part 1 §17.3.1.23 pageBreakBefore'
  ),
  pageBreakLinesStretch: legacy(
    'A justified line that ends in a page or column break stretches to the measure, unless it is the last line of its paragraph',
    'ECMA-376 Part 1 §17.3.3.1 br'
  ),
  noBreakSpacesStretch: legacy(
    'Justification can stretch nonbreaking spaces at run boundaries and before punctuation. A single nonbreaking space between letters keeps its width',
    'ECMA-376 Part 1 §17.3.1.13 jc'
  ),
  repeatBoundaryUsesHeaderRule: legacy(
    "A complete body row directly below a repeated header row reserves the wider of its own top border and the header row's bottom border; modern modes keep the band of the row it follows in the table",
    'ECMA-376 Part 1 §17.4.49 tblHeader'
  ),
  repeatKeepsWholeRow: legacy(
    'Repeated header rows stay above a row that cannot split and does not fit below them, or a row whose first line, or the first row of a nested table that opens a cell, does not fit below them, also when the row continues from the previous page; the row stays whole and runs past the bottom margin',
    'ECMA-376 Part 1 §17.4.49 tblHeader'
  ),
  repeatedHeaderYieldsToTerminalRule: modern(
    'Repeated header rows are omitted when the last fixed-height row fits below them only without its bottom rule',
    'ECMA-376 Part 1 §17.4.49 tblHeader'
  ),
  rowPageBreakYieldsToKeep: modern(
    'A row with a page break does not start a page when the row before it keeps with it',
    'ECMA-376 Part 1 §17.3.1.15 keepNext'
  ),
  tallRowStaysWhole: legacy(
    'A row that cannot split and is taller than a page stays whole on its page and runs past the bottom margin',
    'ECMA-376 Part 1 §17.4.6 cantSplit'
  ),
  tableParagraphWidowControl: modern(
    'Paragraphs that split inside table cells apply widow and orphan control',
    'ECMA-376 Part 1 §17.3.1.44 widowControl'
  ),
  vMergeTextMovesPastHeadRow: modern(
    'Merged cell text moves whole into the next row when the head row cannot hold it',
    'ECMA-376 Part 1 §17.4.84 vMerge'
  ),
  wrappedAnchorsEndAtBottomMargin: modern(
    'A wrapping object positioned from its paragraph or line moves up to end at the bottom margin. When that would lift it above its line, the line moves to the next page, and an object that still crosses the margin there ends the page. In a table cell, the row splits before that line',
    'ECMA-376 Part 1 §20.4.2.11 positionV'
  ),
  wrappedAnchorsEndOnSheet: legacy(
    'A wrapping object positioned from its paragraph or line moves up to end at the bottom page edge, and never above the top page edge. A row whose cell object would cross the bottom margin moves to the next page',
    'ECMA-376 Part 1 §20.4.2.11 positionV'
  ),
  columnAlignmentFollowsIndents: legacy(
    'An object aligned left or right in its column aligns with the left or right indent of its anchor paragraph',
    'ECMA-376 Part 1 §20.4.2.10 positionH'
  ),
  columnOffsetsBesideSquare: legacy(
    'Column offsets on an anchor-only line start at the wider passage beside a square that selects the largest side',
    'ECMA-376 Part 1 §20.4.2.17 wrapSquare and §20.4.2.10 positionH'
  ),
  lineAnchorsBeforeBandPush: legacy(
    'An object positioned from the first line of a paragraph measures from where that line was before a wrapping band above pushed it down',
    'ECMA-376 Part 1 §20.4.2.11 positionV'
  ),
  wrappedAnchorsStayBelowTopMargin: modern(
    'A wrapping object positioned from its paragraph never starts above the top margin',
    'ECMA-376 Part 1 §20.4.2.11 positionV'
  ),
  sectionEndnotesAfterTable: legacy(
    'Section endnotes follow the final inline table without an extra line for the empty section mark',
    'ECMA-376 Part 1 §17.6.18 sectPr, §17.11.22 pos'
  ),
  sectionMarkAfterTableKeepsLine: modern(
    'An empty closing mark before a continuous section keeps its line and following space after a table. A table anchored to that mark takes the line instead. After an inline table, the mark also keeps its space before. Legacy modes omit the line and both gaps.',
    'ECMA-376 Part 1 §17.6.18 sectPr, §17.3.1.33 spacing'
  ),
  sectionMarkIgnoresOwnPageFrame: modern(
    'An empty closing mark before a continuous section keeps its line above the page-anchored text frame it anchors, also when the bottom of the line reaches into the frame',
    'ECMA-376 Part 1 §17.3.1.11 framePr, §17.6.18 sectPr'
  ),
  leadingPageBreakTextKeepsSpaceBefore: legacy(
    'After a leading page or column break, text keeps its space before. Modern modes omit that space at the top of the page',
    'ECMA-376 Part 1 §17.3.1.33 spacing, §17.3.3.1 br'
  ),
  lineBelowOwnTableKeepsSpaceBefore: modern(
    'A first line at the top of a page that finds no room beside a floating table its paragraph anchors moves below the table and keeps the space before that the page top dropped',
    'ECMA-376 Part 1 §17.4.57 tblpPr, §17.3.1.33 spacing'
  ),
  ownTableKeepsPageTopSpaceBefore: legacy(
    'A paragraph at the top of a page keeps its space before when a floating table it anchors covers the top of the text area. It drops that space below page- or margin-anchored tables that open the section',
    'ECMA-376 Part 1 §17.4.57 tblpPr'
  ),
} as const satisfies Record<string, ModeRule>;

/**
 * Rules that read compatibility options, or a mode value that the two mode classes do not
 * separate, so they need the parsed settings.
 */
export const PROFILE_RULES = {
  noBreakSpaceJoinsSpaces: {
    behavior:
      'A space beside a no-break space (U+00A0) is no line-break opportunity: the words on both sides of the group wrap as one word, across runs too, and an autofit column minimum holds the group. Mode 14 and modern modes apply it; no option turns it on. It separates mode 14 from the other legacy modes, so it reads the mode value',
    source: 'ECMA-376 Part 1 §17.3.3.31 t',
    applies: (p) => p.modeValue === 14 || p.modeClass === 'modern',
  },
  spaceBreaksBeforeClosingMark: {
    behavior:
      'A space before a closing mark such as `:` or `,` is a line-break opportunity in Latin text: the mark may open the next line. Mode 14 and modern modes hold the word, the space, and the mark together (UAX #14 LB13), unless `w:kinsoku` or the run language allows the break. It separates mode 14 from the other legacy modes, so it reads the mode value',
    source: 'ECMA-376 Part 1 §17.15.3.4 compatSetting',
    applies: (p) => p.modeClass === 'legacy' && p.modeValue !== 14,
  },
  quarterTurnedDrawingsLayOutTurned: {
    behavior:
      'A floating DrawingML shape, text box, picture, or group that turns at least 45° and less than 135°, or at least 225° and less than 315°, aligns and wraps text by its turned box: its extent with the width and height swapped about the same centre. The same object in line with the text takes its turned box as its room on the line. An offset position still places the extent. Modes 11, 14, and modern modes apply it; mode 12 and a document without a declaration keep the extent. A wrap polygon turns with the object in every mode',
    source: 'ECMA-376 Part 1 §20.1.7.6 xfrm (CT_Transform2D)',
    applies: (p) => p.modeValue === 11 || p.modeValue === 14 || p.modeClass === 'modern',
  },
  zeroHeightLegacyShapesWrap: {
    behavior:
      'A floating VML shape with no height, such as a horizontal line, keeps text off its top-and-bottom wrap band in mode 14 and modern modes, and text below a stroked `v:line` clears at least one point. Modes 11 and 12 and a document without a declaration let text flow across it, except a `v:line` whose stroke rounds to two points or more: text wraps below that line, with one point less clearance. A DrawingML object with no height and no effect extent above or below never keeps text off its band',
    source:
      'ECMA-376 Part 4 §19.3.2.6 wrap, §19.1.2.12 line, §19.1.2.21 stroke; Part 1 §20.4.2.20 wrapTopAndBottom, §20.4.2.6 effectExtent',
    applies: (p) => p.modeValue === 14 || p.modeClass === 'modern',
  },
  noColumnBalance: {
    behavior:
      'Fill text columns in source order without balancing a section. Only legacy modes read the option',
    source: 'ECMA-376 Part 4 §14.8.3.27 noColumnBalance',
    applies: (p) => p.legacy.noColumnBalance === true && p.modeClass === 'legacy',
  },
  noLeading: {
    behavior:
      'A line of text leaves out the external leading that its font declares, above the baseline. Exact and at-least heights and automatic multiples apply to the smaller line. Only legacy modes read the option',
    source: 'ECMA-376 Part 4 §14.8.3.29 noLeading',
    applies: (p) => p.legacy.noLeading === true && p.modeClass === 'legacy',
  },
  adjustLineHeightInTable: {
    behavior: 'Paragraphs in table cells snap to the section line grid',
    source: 'ECMA-376 Part 1 §17.15.3.1 adjustLineHeightInTable',
    applies: (p) => p.legacy.adjustLineHeightInTable === true,
  },
  allowSpaceOfSameStyleInTable: {
    behavior:
      'Paragraphs in table cells ignore contextual spacing and keep the space between paragraphs of the same style. Only legacy modes read the option',
    source: 'ECMA-376 Part 4 §14.8.3.2 allowSpaceOfSameStyleInTable',
    applies: (p) => p.legacy.allowSpaceOfSameStyleInTable === true && p.modeClass === 'legacy',
  },
  alternateLineEndFit: {
    behavior:
      'A full-width or curly line-end mark outside the hanging set of its language never hangs. With punctuation compression, a mark with a blank right half passes the margin only by the overflow, up to that half; a larger overflow wraps it unless interior blank sides make room. Half-width Latin marks are unchanged. Only legacy modes read the option',
    source: 'ECMA-376 Part 4 §14.8.3 useAltKinsokuLineBreakRules',
    applies: (p) => p.legacy.useAltKinsokuLineBreakRules === true && p.modeClass === 'legacy',
  },
  doNotBreakWrappedTables: {
    behavior:
      'A floating table never breaks across pages, and moves up onto the sheet when it passes the bottom edge. Only legacy modes read the option',
    source: 'ECMA-376 Part 4 §14.8.3.10 doNotBreakWrappedTables',
    applies: (p) => p.legacy.doNotBreakWrappedTables === true && p.modeClass === 'legacy',
  },
  drawingSetsMinimumLine: {
    behavior:
      'A body paragraph that holds only inline drawings, with a minimum line height, takes the larger of the minimum and the drawing with its effect extent. The run and mark fonts add no height. Mode 14 and modern modes apply it',
    source: 'ECMA-376 Part 1 §17.18.48 ST_LineSpacingRule, §20.4.2.8 inline',
    applies: (p) => drawingSetsMinimumLine(p.modeValue),
  },
  fixedParagraphSpacing: {
    behavior:
      'Adjacent paragraph spacing adds up, and automatic spacing keeps the authored measurement',
    source: 'ECMA-376 Part 4 §14.8.3.15 doNotUseHTMLParagraphAutoSpacing',
    applies: (p) => p.legacy.doNotUseHTMLParagraphAutoSpacing === true,
  },
  floatingTableCellsIgnoreSquares: {
    behavior:
      'A drawing with square wrapping on both sides, anchored in the body before a floating table, does not wrap the text in the cells of that table. The rows keep their heights and the table keeps its place. Mode 14 and modern modes apply it',
    source: 'ECMA-376 Part 1 §17.4.57 tblpPr, §20.4.2.17 wrapSquare',
    applies: (p) => floatingTableCellsIgnoreSquares(p.modeValue),
  },
  ignoreIndentAsNumberingTabStop: {
    behavior: 'A numbering suffix tab ignores the hanging indent as a tab stop',
    source: 'ECMA-376 Part 4 §14.8.3.16 doNotUseIndentAsNumberingTabStop',
    applies: (p) => p.legacy.doNotUseIndentAsNumberingTabStop === true,
  },
  optionalLigatures: {
    behavior:
      'Optional OpenType ligatures apply: as `enableOpenTypeFeatures` says, else in modern modes. A duplicated setting turns them off',
    source: '[MS-DOCX] enableOpenTypeFeatures',
    applies: (p) => {
      const declared = p.settings.enableOpenTypeFeatures;
      return declared === 'ambiguous' ? false : (declared ?? p.modeClass === 'modern');
    },
  },
  pictureDefinitionLineBox: {
    behavior:
      'The first body paragraph, when it is unnumbered, reserves an inline box on its first line for the only picture bullet definition of the document, also when no level names it. Nothing is drawn there. Mode 14 and modern modes apply it',
    source: 'ECMA-376 Part 1 §17.9.20 numPicBullet',
    applies: (p) => reservesPictureDefinitionLineBox(p.modeValue),
  },
  pageBreakMarkOnNextPage: {
    behavior:
      'A paragraph mark after a page break takes a line at the top of the next page. Only legacy modes read the option',
    source: 'ECMA-376 Part 4 §14.8.3 splitPgBreakAndParaMark',
    applies: (p) => p.legacy.splitPgBreakAndParaMark === true && p.modeClass === 'legacy',
  },
  preserveExactLineBaseline: {
    behavior:
      'With `w:noExtraLineSpacing`, an exact-height line keeps the face baseline in every compatibility mode, also a refused one',
    source: 'ECMA-376 Part 4 §14.8.3.28 noExtraLineSpacing',
    applies: (p) => p.legacy.noExtraLineSpacing === true,
  },
  sectionMarkAfterPageFrameCollapses: {
    behavior:
      'An empty closing mark before a continuous section takes no room after the page-anchored text frame it anchors. Only mode 14 applies it',
    source: 'ECMA-376 Part 1 §17.3.1.11 framePr, §17.6.18 sectPr',
    applies: (p) => sectionMarkAfterPageFrameCollapses(p.modeValue),
  },
  spacedFloatingTableContentOrigin: {
    behavior:
      'A fixed left-to-right floating table with separated borders and a numeric page or margin offset starts the content of its first cell at that offset, not its outer edge. Only mode 14 applies it',
    source: 'ECMA-376 Part 1 §17.4.57 tblpPr, §17.4.45 tblCellSpacing',
    applies: (p) => spacedFloatingTableContentOrigin(p.modeValue),
  },
  suppressSpacingAtTopOfPage: {
    behavior:
      'The body line that opens a page ignores an at-least line height and keeps its natural height. The lines below move up with it. Exact and automatic heights stay, and `suppressTopSpacing` then has no effect. Only legacy modes read the option',
    source: 'ECMA-376 Part 4 §14.8.3.41 suppressSpacingAtTopOfPage',
    applies: (p) => p.legacy.suppressSpacingAtTopOfPage === true && p.modeClass === 'legacy',
  },
  suppressTopSpacing: {
    behavior:
      'With `w:suppressTopSpacing`, the body line that opens a page keeps at most 9.6 pt above its baseline from an exact line height, and an at-least line of height H rises by H - 9.6 pt. The lines below move up with it',
    source: 'ECMA-376 Part 4 §14.8.3.43 suppressTopSpacing',
    applies: (p) => p.legacy.suppressTopSpacing === true,
  },
  strictTableStyleHierarchy: {
    behavior:
      'Table style font size and justification apply over the default paragraph style. Without the setting, compatibility mode 15 and later behave so too',
    source: '[MS-DOCX] 2.3.1 overrideTableStyleFontSizeAndJustification',
    applies: (p) => {
      const setting = p.settings.overrideTableStyleFontSizeAndJustification;
      return setting === undefined ? p.modeClass === 'modern' : setting === true;
    },
  },
  textBesideBrokenFloatingTable: {
    behavior:
      'Text after a text-anchored floating table that breaks across pages starts beside its first fragment, and every fragment wraps text. Only modern modes read the setting',
    source: '[MS-DOCX] 2.3.1 allowTextAfterFloatingTableBreak',
    applies: (p) =>
      p.settings.allowTextAfterFloatingTableBreak === true && p.modeClass === 'modern',
  },
  wideDrawingWrapsAlone: {
    behavior:
      'In a body paragraph that opens with an inline drawing, U+0020 spaces that end the paragraph start a new line when the drawing alone is wider than its line. When a space or text wraps after the drawing, single automatic spacing gives the first line the height of the drawing, not of its run font. Only mode 14 applies it',
    source: 'ECMA-376 Part 1 §20.4.2.8 inline, §17.3.1.33 spacing',
    applies: (p) => wideDrawingWrapsAlone(p.modeValue),
  },
  leadingWhitespaceSpacesDrawing: {
    behavior:
      'On a body line that holds only tabs or U+0020 spaces and then one inline drawing, automatic spacing above single scales the font height of the tabs and spaces, not of the run of the drawing. That font height is also the least natural height of the line. Only mode 14 applies it',
    source:
      'ECMA-376 Part 1 §17.3.3.32 tab (CT_Empty), §17.3.1.33 spacing (CT_Spacing), §20.4.2.8 inline (CT_Inline)',
    applies: (p) => leadingWhitespaceSpacesDrawing(p.modeValue),
  },
  unstretchedManualBreakLines: {
    behavior:
      'A justified line that ends in a manual line break keeps its natural spacing, as a last line does. A distributed line still stretches',
    source: 'ECMA-376 Part 4 §14.8.3 doNotExpandShiftReturn',
    applies: (p) => p.legacy.doNotExpandShiftReturn === true,
  },
} as const satisfies Record<string, ProfileRule>;

export type ModeRuleName = keyof typeof MODE_RULES;
/** Any registered rule. A typo or an unregistered rule fails typecheck. */
export type CompatibilityRuleName = ModeRuleName | keyof typeof PROFILE_RULES;

/** Whether a mode rule applies to the threaded `compatibilityMode` value. */
export function hasCompatibilityRule(
  compatibilityMode: number | undefined,
  rule: ModeRuleName
): boolean {
  return MODE_RULES[rule].mode === compatibilityModeClass(compatibilityMode);
}
