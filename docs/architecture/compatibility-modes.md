# Compatibility modes

A DOCX file declares the feature set it was saved with, and it can turn on legacy layout options. The layout engine reads both once, and every layout branch that depends on them is a named rule. The code lives in `packages/core/src/layout/compatibility/`:

- `compatibility-profile.ts` reads the mode and the options from `settings.xml`.
- `compatibility-rules.ts` names each rule and says when it applies.

## Modes

The mode is a `w:compatSetting` with `w:name="compatibilityMode"` and `w:uri="http://schemas.microsoft.com/office/word"`.

| Value | Feature set | Lays out as |
| --- | --- | --- |
| None | [MS-DOCX] default | `legacy` |
| 11 | 2003 feature set | `legacy` |
| 12 | 2007 feature set | `legacy` |
| 14 | 2010 feature set | `legacy` |
| 15 | 2013 and later feature set | `modern` |
| Above 15 | Not defined by [MS-DOCX] | `modern` |
| 13 | Not defined | `unlisted`: no mode rule applies |
| Duplicated, malformed, below 11, or above 9999 | Refused | `legacy` |

[MS-DOCX] defines the values 11 through 15 and no value above 15, and the `WdCompatibilityMode` enumeration ends at `wdWord2013 = 15`. A document without a declaration lays out exactly as one that declares 12, and a document that declares 16 exactly as one that declares 15. Declarations of 17, 99, and 9999 also lay out as 15. A document that declares 13 is reported as unreadable content, so no rule applies to 13.

Sources:

- [[MS-DOCX] 2.3.5 compatibilityMode](https://learn.microsoft.com/en-us/openspecs/office_standards/ms-docx/90138c4d-eb18-4edc-aa6c-dfb799cb1d0d)
- [`WdCompatibilityMode` enumeration](https://learn.microsoft.com/en-us/office/vba/api/word.wdcompatibilitymode)

## Read a rule

Layout threads the mode as `compatibilityMode: number | undefined`, which is public API and part of cache keys. Code that branches on it calls `hasCompatibilityRule(compatibilityMode, 'ruleName')`. The style cascade reads the options through `compatibilityProfileFromSettings(settingsRoot).has('ruleName')` and folds the result into its cache token.

The `docx/no-raw-compatibility-mode` lint rule rejects a comparison of `compatibilityMode`, or of a local `mode` alias, with a number in library code outside the compatibility module. It cannot see every form, such as a comparison with a named constant.

## Rules

| Rule | Applies in | Behavior |
| --- | --- | --- |
| `advanceFieldSetsLineBand` | `modern` | The runs of vertical ADVANCE fields before the text of a line count in the band that an auto line-spacing multiple scales. The other modes count only the text |
| `alignedTabStopsPastIndent` | `legacy` | A center, right, or decimal tab stop at or past the right indent keeps its position. Its text runs past the margin without a wrap, and later tabs stay on that line |
| `autofitRefitsNestedCells` | `modern` | A nested autofit table whose stated cell widths pass its room gives way above each column's content minimum, as a top-level table does |
| `autofitMinimumNetsTrailingIndent` | `legacy` | An autofit column minimum adds a negative trailing indent to its text. Other modes end the text at the cell content edge |
| `anchorOnlyParagraphSeeding` | `modern` | Seeds the pages of consecutive anchor-only paragraphs first |
| `anchorOnlyParagraphWrapExclusion` | `modern` | An anchor-only paragraph wraps around its own anchors |
| `anchorsLayOutInCell` | `modern` | Every anchored object in a table cell lays out in its cell |
| `cellFloatMovedDownIndents` | `modern` | A floating table in a table cell that moves below an earlier one also moves right by its own left text distance |
| `centeredPictureKeepsRunFont` | `modern` | A single-spaced line with vertically centered text and one inline picture reserves the picture run’s font height. Extra space goes above the content. |
| `customStopPastMarginOpensLine` | `modern` | Away from wrapped objects, a tab after content whose next stop is a custom left stop past the margin, or past the text edge of its table cell, opens the next line. A stop up to that edge takes the tab on its line |
| `distributedLinesSpreadCharacters` | `legacy` | A distributed paragraph spreads every line after every character, kerned runs included; a space first takes up to the face average character width less its own advance |
| `edgeStopKeepsTrailingTabs` | `legacy` | Outside table cells, a tab after text that ends on a custom stop at the right edge stays on that line when no stop lies past it |
| `fixedTableContentEdgeOrigin` | `legacy` | A table with an absolute width, or a fixed table with an automatic width, aligns the content edge of its aligned outer cell with the text column. A leading-aligned table with an absolute width and no stated indent keeps its outer edge there; a conditional left cell margin of its table style moves the edge out by the margin it adds. With an automatic width, cell spacing, or right-to-left columns, a table style alone aligns the content. A table with cell spacing aligns the same content edge, so its frame reaches past the text column. Rows that skip grid columns follow the grid. In a text box, only a leading-aligned table takes this rule, fixed or AutoFit, in either direction |
| `firstRowExceptionAlignsTable` | `modern` | The first row's `w:tblPrEx` alignment aligns the whole table. Later rows' alignments do not apply |
| `floatingTableContentOrigin` | `legacy` | A floating table with a numeric offset or a left, inside, right, or outside alignment positions its cell content. A fixed table with an absolute or automatic width, a text or page vertical anchor, and a margin or page horizontal anchor centers its content: the first cell's left inset and the smallest right inset of the cells that end a row. Merged cells count once. A table indent, a right `w:jc` alignment, and skipped grid columns keep the grid centered. A table with separated borders keeps its outer edge, except where `spacedFloatingTableContentOrigin` applies |
| `floatingTableTrailingSpace` | `modern` | A left-aligned table with equal outer margins and no opening side borders reserves 15 twips at the frame end. |
| `floatingTableTextClearsOuterEdge` | `modern` | Body text on the right of a left-to-right floating table keeps its distance from the outside of the side rules, and at least half a point. Cell spacing, compound rules, and rows whose outer sides differ keep the earlier edge |
| `floatingTableGapMovesLines` | `modern` | The distance above a text-anchored body floating table that leaves no passage moves the earlier lines it covers below the table. The table keeps its place. Other modes move such lines only for a negative offset |
| `floatingTableIndentFrame` | `legacy` | A floating table that is not right-to-left sits its table indent inside its positioning frame. `w:tblpPr` places the frame, which is the indent wider than the table, and text wraps around the frame. Tables that stack as one table take the indent of the first one |
| `floatingBandHoldsSpaceAfter` | `legacy` | The last line of a paragraph and its space after must both clear a floating table band that leaves no passage. The same holds for a body drawing of an earlier paragraph with top-and-bottom wrapping, or with square wrapping on both sides |
| `raisedFloatKeepsUnbalancedPlace` | `legacy` | A text-anchored floating table raised above its anchor in balanced section columns keeps its place from the unbalanced layout |
| `columnHeightFollowsWidths` | `modern` | Before a continuous section, balanced columns of plain paragraphs start at the first column's share of the text width and move in line steps, at any line height. Mode 13 starts at an even share, and takes line steps only when the smallest line is at most 12 pt |
| `columnHeightAveragesLines` | `legacy` | Before a continuous section, balanced columns of plain paragraphs start at the first column's share of the text width, in whole twips. Each trial that does not fit adds the average height of the lines that fit. The first height that fits is final |
| `raisedPictureMovesWholeTable` | `modern` | A picture raised above its paragraph moves an earlier table whole when it reaches any row; legacy modes only when it reaches the first row |
| `floatingTableOverlapMovesLeft` | `modern` | A floating table that may not overlap tries the left side before it moves down |
| `headerFooterAnchorsWrapText` | `modern` | Header and footer text wraps around anchored objects. A header moves below a square-wrapped picture that a later paragraph raises over its opening table. A paragraph's top border ends at the footer page number frame that crosses it. A lone centered footer frame without a vertical position sits at the top margin, above the body |
| `headerRowsKeepWithBody` | `modern` | Header rows keep with the opening body rows |
| `justifiedSpaceShrink` | `modern` | Justified lines may shrink spaces |
| `breakAfterInitialHyphen` | `modern` | A hyphen-minus after a space can end a line before a Latin letter. Column widths use the same rule. |
| `balancedSpaceShrink` | `modern` | With `w:balanceSingleByteDoubleByteWidth`, a space at the balanced width keeps it when a justified or distributed line shrinks its spaces |
| `balancedSpacesSpreadAsCharacters` | `legacy` | With `w:balanceSingleByteDoubleByteWidth`, a justified or distributed line gives each space between two East Asian characters the same steps as those characters, and no share of its own |
| `keepNextGivesTailLines` | `modern` | When a keep-with-next chain must leave the page, the nearest kept paragraph that may split gives its last lines to the next page |
| `legacyFramePassage` | `legacy` | Text beside a body frame needs a passage at least one inch wide |
| `legacyPercentTableContentWidth` | `legacy` | A percent-width table resolves against the legacy content width |
| `legacySharedGridLineSideRules` | `legacy` | Side rules center on shared grid lines, in left-to-right, right-to-left, and nested tables. A left-to-right floating table needs an absolute width, and every side rule it shows must be single. A missing side reserves no width |
| `legacySpacedFrameRuleCenters` | `legacy` | A spaced table aligns the centers of its outer frame rules; later modes align their outer edges |
| `modernBidiTableRuleShift` | `modern` | A right-to-left table sits half its mean outer side rule toward its visual left |
| `modernGridLineSideRules` | `modern` | Simple side borders share grid lines in absolute, automatic, and percentage tables. Outer borders determine the grid offset. In centered tables, the two side borders of a cell can differ in width. In left-aligned AutoFit tables with automatic width, equal single outer borders in the first row also set the grid width. |
| `noteAreaHoldsLineSpacing` | `modern` | Auto line spacing below a body line must fit above the footnote area. A `w:keepNext` group needs the same room for the text it keeps with |
| `noteAreaHoldsSpaceAfter` | `modern` | A paragraph's space after must fit above the footnote area; in legacy modes, only a paragraph that cites a footnote needs it to fit |
| `noteAreaKeepsNoticeRoom` | `legacy` | Every footnote area keeps the height of the continuation notice below its notes; later modes take that height only where a note continues |
| `noteContinuationKeepsSeparator` | `modern` | A footnote area that continues a note from an earlier page draws the separator (`w:separator`); legacy modes draw the continuation separator (`w:continuationSeparator`), also for a footnote moved whole. Endnotes and footnotes placed at a section or document end do not take this rule |
| `noteTableCellKeeps` | `modern` | Note bands in table rows honor cell widow control and `w:keepLines` |
| `openingColumnBreakTakesNoLine` | `legacy` | A column break that opens a paragraph leaves no line in the column it ends |
| `oversizedRowKeepGroupReleases` | `legacy` | Oversized kept row groups release before placement, except below authored headers |
| `positionedTableBreaksAtMargin` | `modern` | A breaking page- or margin-positioned table ends its first fragment at the bottom margin; legacy modes run it to the page edge. Tables positioned by `w:framePr` use the page edge in every mode |
| `positionedTableMovesCoveredLines` | `legacy` | A breaking page- or margin-positioned table that starts above earlier body lines moves the lines it covers below its first part, when they fit there. In `modern` modes the table opens the next page |
| `omittedRepeatEndsPage` | `modern` | Content after a table whose last page leaves out the repeated header rows starts on the next page |
| `pageBreakBeforeKeepsSpace` | `legacy` | A paragraph with `w:pageBreakBefore` keeps its space before at the top of the new page. In `modern` modes only the first block of a section keeps it |
| `pageBreakLinesStretch` | `legacy` | A justified line before a page or column break stretches, unless it ends its paragraph |
| `nestedOpeningRowYieldsMinimum` | `legacy` | When a nested table starts its cell, its first row can start wherever one line fits. The minimum must be less than the page body height. |
| `noBreakSpacesStretch` | `legacy` | Justification can stretch nonbreaking spaces at run boundaries and before punctuation. A single nonbreaking space between letters keeps its width. Modern modes keep all nonbreaking spaces at their original width. |
| `repeatBoundaryUsesHeaderRule` | `legacy` | A complete body row directly below a repeated header row reserves the wider of its own top border and the header row's bottom border. In `modern` modes it keeps the band of the row it follows in the table |
| `repeatKeepsWholeRow` | `legacy` | Repeated header rows stay above a row that cannot split and does not fit below them, or a row whose first line, or the first row of a nested table that opens a cell, does not fit below them, also when the row continues from the previous page; the row stays whole and runs past the bottom margin |
| `repeatedHeaderYieldsToTerminalRule` | `modern` | Repeated header rows yield when the last fixed-height row fits below them only without its bottom rule |
| `rowExceptionAlignment` | `legacy` | A row places itself by its own `w:tblPrEx` alignment. A centered row centers its outer edges. A trailing-aligned row ends past the text edge by the leading margin of its first cell, so a row whose leading margin differs moves. Leading-aligned rows share the origin of the first of them |
| `rowPageBreakYieldsToKeep` | `modern` | A row with a page break follows a row that keeps with it |
| `tallRowStaysWhole` | `legacy` | A row that cannot split and is taller than a page stays whole on its page and runs past the bottom margin |
| `tableParagraphWidowControl` | `modern` | Paragraphs that split in table cells apply widow control |
| `vMergeTextMovesPastHeadRow` | `modern` | Merged cell text moves whole past a head row that cannot hold it |
| `wrappedAnchorsEndAtBottomMargin` | `modern` | A wrapping object positioned from its paragraph or line moves up to end at the bottom margin. When that would lift it above its line, the line moves to the next page, and an object that still crosses the margin ends the page. In a table cell, the row splits before that line |
| `wrappedAnchorsEndOnSheet` | `legacy` | A wrapping object positioned from its paragraph or line moves up to end at the bottom page edge, never above the top page edge. Its line never moves. A row whose cell object would cross the bottom margin moves to the next page |
| `wrappedAnchorsStayBelowTopMargin` | `modern` | A wrapping object positioned from its paragraph never starts above the top margin |
| `columnOffsetsBesideSquare` | `legacy` | Column offsets on an anchor-only line start at the wider passage beside a square that selects the largest side |
| `lineAnchorsBeforeBandPush` | `legacy` | An object positioned from the first line of a paragraph measures from where that line was before a wrapping band above pushed it down |
| `sectionEndnotesAfterTable` | `legacy` | Section endnotes follow the final inline table without an extra line for the empty section mark |
| `sectionMarkAfterTableKeepsLine` | `modern` | An empty closing mark before a continuous section keeps its line and following space after a table. A table anchored to that mark takes the line instead. After an inline table, the mark also keeps its space before. Legacy modes omit the line and both gaps. |
| `sectionMarkIgnoresOwnPageFrame` | `modern` | An empty closing mark before a continuous section keeps its line above the page-anchored text frame it anchors, also when the bottom of the line reaches into the frame. The next section still wraps around the frame |
| `lineBelowOwnTableKeepsSpaceBefore` | `modern` | A first line at the top of a page that finds no room beside a floating table its paragraph anchors moves below the table and keeps the space before that the page top dropped |
| `ownTableKeepsPageTopSpaceBefore` | `legacy` | A paragraph at the top of a page keeps its space before when a floating table it anchors covers the top of the text area. It drops that space below page- or margin-anchored tables that open the section |
| `columnAlignmentFollowsIndents` | `legacy` | An object aligned left or right in its column aligns with the left or right indent of its anchor paragraph |
| `noBreakSpaceJoinsSpaces` | Mode 14 and `modern` modes | A space beside a no-break space (U+00A0) is no line-break opportunity. The words on both sides wrap as one word, across runs too, and an autofit column minimum holds the group |
| `spaceBreaksBeforeClosingMark` | `legacy` modes other than 14, with a settings part | A space before a closing mark such as `:` or `,` is a line-break opportunity in Latin text, so the mark may open the next line. In other modes, `w:kinsoku` and the run's `w:lang/@w:eastAsia` decide |
| `quarterTurnedDrawingsLayOutTurned` | Modes 11 and 14, and `modern` modes | A floating DrawingML shape, text box, picture, or group that turns nearer a quarter turn aligns and wraps text by its turned box. The same object in line with the text takes its turned box as its room on the line. An offset position still places its extent. A wrap polygon turns with the object in every mode |
| `suppressSpacingAtTopOfPage` | `w:suppressSpacingAtTopOfPage` in `legacy` modes | The body line that opens a page ignores its at-least minimum and keeps its natural height and baseline. Replaces `suppressTopSpacing`, for exact lines too |
| `suppressTopSpacing` | `w:suppressTopSpacing` | The body line that opens a page keeps at most 9.6 pt above its baseline from an exact line height. An at-least line of height H rises by H - 9.6 pt |
| `zeroHeightLegacyShapesWrap` | Mode 14 and `modern` modes | A floating VML shape with no height keeps text off its top-and-bottom wrap band, and text below a stroked `v:line` clears at least one point. In other modes text flows across it, except a `v:line` whose stroke rounds to two points or more: text wraps below that line, with one point less clearance. A DrawingML object with no height and no effect extent above or below never keeps text off its band |
| `floatingTableCellsIgnoreSquares` | Mode 14 and `modern` modes | A body drawing with square wrapping on both sides, anchored before a floating table, does not wrap the text in its cells. The rows keep their heights and the table floats. Tables positioned by `w:framePr` keep wrapping |
| `sectionMarkAfterPageFrameCollapses` | Mode 14 | An empty closing mark before a continuous section takes no room after the page-anchored text frame it anchors. Several different frames, text and margin anchors, and wrapping that keeps text off both sides keep the line of the mark |
| `spacedFloatingTableContentOrigin` | Mode 14 | A fixed left-to-right floating table with separated borders, an absolute or automatic width, and a numeric page or margin offset starts the content of its first cell at that offset. In other modes its outer edge stays there |
| `drawingSetsMinimumLine` | Mode 14 and `modern` modes | A body paragraph that holds only `wp:inline` drawings, with a minimum line height, takes the larger of the minimum and the drawing with its effect extent. The run and mark fonts add no height. Spaces after the drawing change nothing. Text, list markers, line grids, table cells, and other stories keep the font height |
| `wideDrawingWrapsAlone` | Mode 14 | In a body paragraph that opens with a `wp:inline` drawing, U+0020 spaces that end the paragraph start a new line when the drawing alone is wider than its line. When a space or text wraps after the drawing, single automatic spacing gives the first line the height of the drawing. Exact and minimum heights, a drawing alone in its paragraph, list markers, line grids, right-to-left paragraphs, lines beside a float, table cells, and other stories keep their result |
| `leadingWhitespaceSpacesDrawing` | Mode 14 | On a body line that holds only tabs or U+0020 spaces and then one `wp:inline` drawing, automatic spacing above single adds its extra height from the font of the tabs and spaces, not from the run of the drawing. The line is at least as high as that font before the extra height. Single, exact, and minimum heights, text, whitespace after the drawing, list markers, line grids, right-to-left paragraphs, lines beside a float, table cells, and other stories keep their result |
| `pictureDefinitionLineBox` | Mode 14 and `modern` modes | The document's only `w:numPicBullet`, an inline VML picture, reserves an empty box on the first body line. The first paragraph must have no list marker. The box rounds to whole points and adds no text, image, or selection. With automatic single spacing, an empty first paragraph takes the taller of the box and its paragraph style's line. The size of its paragraph mark does not change this height |
| `adjustLineHeightInTable` | `w:adjustLineHeightInTable` | Cell paragraphs snap to the line grid |
| `allowSpaceOfSameStyleInTable` | `w:allowSpaceOfSameStyleInTable` in `legacy` modes | Cell paragraphs ignore contextual spacing and keep the space between paragraphs of the same style |
| `noColumnBalance` | `w:noColumnBalance` in `legacy` modes | Columns fill in order without balancing |
| `noLeading` | `w:noLeading` in `legacy` modes | Lines leave out the external leading of their font, above the baseline. Exact heights stay |
| `alternateLineEndFit` | `w:useAltKinsokuLineBreakRules` in `legacy` modes | A full-width or curly line-end mark outside its language's hanging set never hangs; only the overflow, up to a blank right half, passes the margin |
| `doNotBreakWrappedTables` | `w:doNotBreakWrappedTables` in `legacy` modes | A floating table never breaks, and moves up to end at the bottom page edge, never above the top page edge |
| `fixedParagraphSpacing` | `w:doNotUseHTMLParagraphAutoSpacing` | Adjacent paragraph spacing adds up, and automatic spacing keeps the authored measurement |
| `ignoreIndentAsNumberingTabStop` | `w:doNotUseIndentAsNumberingTabStop` | A numbering tab ignores the hanging indent |
| `optionalLigatures` | `enableOpenTypeFeatures`, else `modern` | Optional OpenType ligatures apply |
| `pageBreakMarkOnNextPage` | `w:splitPgBreakAndParaMark` in a legacy mode | The paragraph mark after a closing page break takes a line at the top of the next page |
| `preserveExactLineBaseline` | `w:noExtraLineSpacing`, in every mode | An exact-height line keeps the face baseline |
| `strictTableStyleHierarchy` | `overrideTableStyleFontSizeAndJustification` | Table style size and justification win |
| `textBesideBrokenFloatingTable` | `allowTextAfterFloatingTableBreak` in `modern` modes | Text after a text-anchored floating table that breaks starts beside its first fragment, and every fragment wraps text |
| `unstretchedManualBreakLines` | `w:doNotExpandShiftReturn` | A justified line before a manual line break keeps its spacing |

Each rule in `compatibility-rules.ts` also names the specification section of the construct it acts on.

## Add a rule

1. Add the rule to `MODE_RULES` or `PROFILE_RULES` in `compatibility-rules.ts`, with its behavior and source. If it reads a new option, add the option to `compatibility-profile.ts`.
1. Branch on it with `hasCompatibilityRule(compatibilityMode, 'ruleName')`, or with `profile.has('ruleName')`.
1. Add it to the matrix in `packages/core/src/layout/__tests__/compatibility-rules.test.ts` and to the table on this page.
1. Before you make a rule depend on the mode, compare captured renders of the same markup in each mode and verify that the layout differs.
