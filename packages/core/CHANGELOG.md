# @docx-editor.dev/core

## 2.48.0

### Minor Changes

- 486d848: Inserted tables use the document’s default table style and supported automatic captions. Captions can include chapter numbers or omit their labels.
- 5c4a87e: The paragraph style picker uses document filters, alternate names, and sorting. Use `stylePickerState` to read its choices and reference entries.
- 061ddd6: Form fields show status and help text and can update arithmetic results. Galleries respect page breaks, and form design updates shared text prompts.
- 4777ee7: Replacing a legacy text form value through the API keeps its bookmark and leaves adjacent fields unchanged. The API refuses ambiguous replacements and paragraph breaks within a form value.
- 3b00ae5: Cut rotated inline pictures at the content area of their table cell or text box instead of at their line, and cut the top of a picture that is taller than its exact line height. Table cells also cut inline shapes, groups, and text boxes at their content area, except rotated ones, and the tails of callouts that fit, in documents without compatibility mode 11, 14, or 15 and later. Fixes #3326.
- 3210160: Read linked document locations with `hyperlinkAt` and handle navigation with `hyperlinkNavigate`. Opening a document closes old link popups and prevents their actions from changing the new document.
- e1acded: Arrow keys move a floating picture that uses an alignment, such as centered. `nudgedImagePosition` gives custom overlays the same result. Fixes #3330.
- 6d93249: Display phonetic guides with their base text in the editor and PDF exports. Select and copy the base as one unit, and include the pronunciation in Markdown.
- 86c7a0f: A picture or chart that replaces the value of a content control is now inside the control, so the next typed letter no longer removes it. Formatted text that you paste over a control value or a placeholder also goes into the control. A control inside a paragraph holds one pasted paragraph, and more paragraphs go beside it. In a shared document, the caret now also goes after a picture that replaces a control value. The next letter after a picture, tab, or paste at a caret in a placeholder now goes after the new content. A suggested tab, line break, or paste in a block placeholder replaces the whole placeholder, also in a control that cannot be deleted. Text typed directly before a drop-down list, or before another control whose placeholder text cannot replace, stays outside the control. An empty paragraph that you add in a block or table cell placeholder stays when you type. Text in a placeholder inside another placeholder stays when you continue to edit. Fixes #3459, fixes #3460, fixes #3461, fixes #3462
- 30ee116: Open comments that mark a single position without range markers. The editor, editing API, and PDF export use the saved reference position.
- 02645a3: Show read-only text from simple embedded DOCX and XHTML documents. Show simple ink annotations when visible and identify unsupported content on the page.
- 95ecbdd: Choose whether to edit a file that recommends read-only access. The editor and server open write-protected files for viewing and preserve the setting on save.
- bc47464: Text, tabs, and breaks that replace a selection directly before a content control now stay outside the control, and a placeholder inside the selection is removed with its control. Text typed at the edge of a tracked deletion inside a control is no longer added to the deleted text, and typing continues after Enter replaces commented text or a note reference. Fixes #3431, fixes #3432
- 1dea2ed: The editor honors saved reading page sizes, text scaling, and hidden page boundaries. You can override the saved revision display without changing pending revisions.
- cadb463: A quarter turn of a tilted picture keeps the picture clear of the text around it, and a crop or resize of a picture at a quarter turn keeps the space that the file adds around it. Fixes #3314. Fixes #3323
- 491f97d: An inline group that contains only pictures and is turned about a quarter turn takes the height of its turned box in documents with compatibility mode 11, 14, or 15. Text no longer overlaps it, and the selection frame of a turned group of pictures fits the group. Fixes #3317
- 98b342d: Text, tabs, and breaks that you type beside hidden text are now visible. Typing over part of a placeholder replaces the whole placeholder, and replacing the text after a placeholder keeps the placeholder. A suggested replacement no longer takes the placeholder style. A tab or line break is no longer refused when it replaces a locked or partly selected placeholder together with nested content controls. A cancelled IME composition now deletes the selection as the Delete key does. Fixes #3453, fixes #3454, fixes #3455, fixes #3456
- 9915128: When you undo a paste in a shared document, a picture, style, footnote, or endnote that another participant's content uses stays in the document. `OoxmlPackage` has an optional `hiddenRelationships` field, which lists the relationships that shared state holds and the document does not show. Fixes #3344

### Patch Changes

- e547b30: Text, tabs, line breaks, pictures, and formatted text that you suggest in the placeholder of a block, table row, or table cell content control now stay when you accept them and continue to type. They also stay when you type in editing mode before you accept them, if the control holds a single paragraph with the placeholder style. Text that replaces a whole placeholder no longer has the gray placeholder style. When you undo a suggestion in a shared document, the placeholder no longer comes back beside text that another person added to the control. Fixes #3468
- dd013fb: You can crop, rotate, and flip a picture whose aspect ratio is locked. The resize handles still keep its aspect ratio, and a resize lock still refuses these edits. Fixes #3295
- 8fa8fa2: Double-clicking blank space beside or below text now places the caret without selecting a nearby word.
- c1e88a1: Highlight comments that surround paragraphs in custom XML. Keep each highlight with its text when you edit and reopen the document.
- 4d5cc7c: Clearing the value of a data-bound content control no longer removes the paragraph, table cell or table row inside other controls that show the same value. The same applies when a document opens with an empty bound value. Those controls show their placeholder and keep their formatting for the next value.
- 33bb6ef: A cleared content control shows the placeholder that the document defines for it, in the formatting of that placeholder, also when a script clears it. The next value takes the formatting that the control names, or the formatting of the removed value. Fixes #3302 and #3303
- 59abc5b: Text typed after deleted text stays in its paragraph for every participant when somebody splits the paragraph before it, and a later join no longer loses it. Fixes #3370
- 95a6be6: Respect saved comment boundaries around visible block XML tags. The highlight can include either tag without changing the selected text.
- 5576738: Replacing commented text in a content control in suggesting mode now keeps the comment on the new text after you accept the change. Fixes #3352
- dc9ab2f: Choose a new picture in a picture content control whose picture has an alternate version for older applications. The control now also skips shapes, charts, and symbols that come before its picture. Fixes #3315
- e488940: Typing next to a content control now works when hidden deleted text touches it. Typing or pasting over content directly before or after a placeholder no longer replaces the placeholder, and Backspace deletes text typed directly before a control. Fixes #3374, fixes #3375, fixes #3376
- bdb14e0: A copy of text beside a content control no longer takes an empty copy of the control or its placeholder text. Fixes #3463
- 1313d60: An edit over a whole block content control no longer leaves placeholder text in the document, and it works when the control holds more than one paragraph. In suggesting mode, the control stays until you accept or reject the change, so Reject restores it. Fixes #3470 and #3471
- 8bf54f6: A crop now sizes the picture to the part that stays visible, so the picture no longer stretches. A floating picture keeps the visible part in place, and removing the crop restores the size. The line height around a turned picture now follows its new size. The natural size of a cropped picture is the size of its visible part. In `setImageProperties`, size and position fields in the same command replace the values that the crop gives.
- f27bebf: Keep table rows and cells inside custom XML visible and editable. Table reads and text changes use each cell's position in the document.
- ebbad49: Cut of all the content of a content control now removes the control, and Cut of a word removes its extra space, also when another content control in the document shows its placeholder.
- 8ef7c02: With tracking off, you can delete ordinary table rows beside rows inside custom XML or content controls. After a deletion or a cell split, the caret skips hidden rows and paragraphs in undisplayed XML.
- 0ef6ddd: Keep editing session identifiers when you format part of a run or split a paragraph. Text edits mark proofing as pending, and saving clears the unused flag on list levels in use.
- 861d21e: Edit plain text in read-only documents where the author grants access to everyone. Other text stays protected.
- b645ef1: Keep variable styles, fraction bars, and superscripts around XML placeholders in equations. The equation popover blocks text replacements that would discard those references.
- 318e4de: Documents open faster, and a very long document shows a read-only first page while the rest of it loads. Edits show sooner in long tables and long lists, and the layout finishes sooner in documents with many floating tables or text frames.
- 88cf5ed: Long documents with many tables, lists, or formatted runs open faster. The first page shows sooner, and the later pages finish sooner.
- 84bca6c: Text that replaces a field takes the bookmark in the field's result, so links and references to the bookmark still work. Deleting such a field keeps a bookmark that starts or ends outside it, and links, Go To, and `getBookmarkRange` find the correct place of a bookmark in a field. Fixes #3311
- e50af6f: Find, `findMatches`, and Replace all search the text that the review view shows. In No Markup and Simple Markup, and in an editor without the review module, they skip tracked deletions. In Original, they skip tracked insertions. Replace refuses a match with a tracked change inside that the view hides, and changes nothing.
- ff69cde: When a form field requests calculation, edits update supported arithmetic results in the document body. This includes protected forms, changes in Field Options, and server edits.
- 7d27209: Keep inline XML content beside its original text when you format a word, split a paragraph, or paste multiple lines.
- 8099748: Keep replacement text inside inline custom XML elements, smart tags, and text direction elements when you type or paste.
- 745ab63: Deleting a row in a plain table keeps column bookmarks on the remaining rows. The editor refuses changes that split permission markers or transfer permissions to other columns.
- 68b9b70: Adding a link to part of an inline content control no longer splits the control or changes its data-bound value. The link goes inside a rich text control, and the editor refuses it in a plain text control. Custom nodes inserted in a control follow the same rule. When the selection cannot hold a link, the link popup no longer blames the address. Fixes #3281
- 66c1553: Show new links in the document's hyperlink color when the selected text has its own color or underline, or is inside a content control. Other formatting on the text stays.
- bf2d5e7: Show new content control placeholders in the document's own "Placeholder Text" style when a localized document gives that style another ID. Text typed over such a placeholder no longer keeps its style.
- 7514ee1: In a shared document, changing the text wrap of a picture or deleting it right after you move it to another paragraph now gives every participant the same result. The picture also stays when you change it after someone joined the paragraph it was moved to. Fixes #3327
- 99ba531: Documents open when a table inside a table cell merges text down from a row with an exact height and the page cannot hold that text. Typing in such a cell no longer fails at the end of the page.
- a5d4a2b: Vertically merged cells now continue across a page break beside their rows in nested tables and in two-row merges, and a last row with an exact height clips their text. A nested table no longer disappears when its outer cell merges down from a row with an exact height, its rows keep their height after a page break when the tables use cell spacing, and a row with an exact height that nearly fills the page no longer stops layout. Fixes #3297
- 4d9aab1: A document opens when a picture placed against the page moves the text of its own table row past the page bottom. The row now breaks across pages or moves to the next page.
- 121be1b: When a table row, table cell, or block content control shows a placeholder in the standard placeholder style in one paragraph and holds normal text in another, typing in one of them now keeps the other. Suggestions over a placeholder now replace all of it, and rejecting them makes it a placeholder again, also when the placeholder has no placeholder style. Fixes #3475, #3477, and #3478
- 6f9451c: Keep a picture for every participant when its text wrapping changes, and the page margins and columns when a section start changes, also in files that list these settings in an unusual order. Locks can also be set on pictures and shapes from such files, and from files that declare the drawing namespace on the graphic only. Fixes #3321
- 41e5eeb: A click on a selected floating picture, or on one of its resize handles, no longer moves or resizes the picture when the pointer shifts by less than four pixels.
- 39d36e2: A floating picture that you move on a page with several text columns now stays where you put it and keeps its anchor in that column. Fixes #3336
- 8b4222e: Replace, crop, rotate, and flip now change pictures that a document stores with alternate content, and pictures without a saved transform. Pictures in alternate content also show their saved rotation and flips. A picture that stands in for other content refuses these edits with a reason. Replace also refuses a picture with a resize lock when it suggests changes, and reports the lock before it runs.
- 0f17300: When a file stores a picture twice, once for applications that read a newer format and once as a fallback, a change of its image, crop, rotation, size, position, wrap, or alt text now applies to both copies, and a delete removes both. Before, an application that reads the fallback still showed the old picture. Fixes #3310
- 7bb9ca8: Image properties can now add, change, and remove the link of a picture that a document stores as alternate content. In a shared session, each participant's picture link keeps its own address, and a changed, removed, or undone link reaches every participant without changing other links. Fixes #3309
- 540b0b6: Table bookmarks select the specified columns inside custom XML and content controls. Column permissions allow text edits inside custom XML and unlocked rich-text or untyped controls.
- 846213a: In suggesting mode, `can()` and `exec()` now give the same `replaceMatch` refusal for a simple field whose result holds more than text, and the reason tells the reader to switch to editing. Fixes #3312
- b97153a: Replacing a search match on a field result no longer deletes a picture, equation, or symbol that the field also holds. The editor keeps the field, also when the view hides the object as a tracked change, and the Find panel says why the match was not replaced.
- e074448: Replacing a picture that also has an SVG version now removes the old SVG from the saved document, so other applications show the new picture. Replacing or deleting a picture also removes every image file that only this picture used. Fixes #3308
- f2fcef3: Keep table content when a cell spans more columns than the document lists. The editor also checks for rows inside content controls and custom XML before it removes a table.
- 61914b6: Right-to-left interface styles follow the `dir` attribute in builds that process CSS with Lightning CSS, such as Next.js with Turbopack. Icons, dialog lists, menus, and hex color fields no longer depend on the page language.
- 43fbea9: Show custom XML prompts and boundaries on the page. Honor the document settings for saved spelling and grammar marks.
- 76d60a7: The text caret no longer shows beside a selected picture, text box, or shape. It returns when the selection goes back to the text. Fixes #3318
- d4527eb: You can type before and after an inline content control in a header, a footer, or a note. The editor refused text there, because the control claimed its whole paragraph. Fixes #3324
- 9b95ffd: Move the caret style of an armed typing format into the caret module. Editor behavior does not change.
- 5e19e44: Table bookmarks now select and format only the specified columns. The document API refuses to replace or delete a column range as continuous text.
- b083543: Replacing the last content of a control that is removed on edit no longer replaces the placeholder in the next content control. Tabs and breaks also stay outside that next control. Fixes #3469
- ddbb35f: The `setContentControlValue` command now adds a tracked change in suggesting mode, as the control's own menu does. Accepting a value suggested over an inline control's placeholder keeps the control and the value. Suggesting over a placeholder in a shared document keeps the control's other properties. Fixes #3340
- dd774cf: An inline picture, shape, text box, or group that is turned about a quarter turn keeps the line height of its unturned size in documents with compatibility mode 12 or without a compatibility mode. A turned inline picture that is taller than its line is cut at the line in body, header, footer, and note text, and at the top of the content in a table cell or a text box. A turn, resize, or wrap change in the editor saves the room of the turned picture in these documents, so wrapped text also stays off a floating one. The selection frame and the click area of a turned picture leave that room out.
- 9de95e3: Show rotated legacy VML shapes, groups, and pictures that sit in line with text, and give their line the room that the rotated object takes. Rotated legacy text boxes take that room too, a negative bottom `wp:effectExtent` no longer makes a line too high, and a shape that a negative top one raises keeps its top on the first line of a page. Fixes #3316.
- 4f1baed: Text typed or pasted over a content control's placeholder in suggesting mode is now a suggested value inside the control. Accepting it keeps the control and the text, and rejecting it restores the placeholder. In a footnote or endnote, text typed over one of two adjacent placeholders now goes into the selected one. Fixes #3349
- 6dca306: The `setImagePosition` and `setImageProperties` commands now return `changed: false` and add no undo step when the picture already has that position. A move of a picture that uses page coordinates with `simplePos="true"` now moves the picture. Fixes #3313
- 3e59240: In a shared document, undoing an added picture or a text wrap change no longer stops the session when another participant moved, restored, or deleted the picture, or added one at the same time. The undo removes the whole picture or placement, and redo restores it, also after another participant deleted the picture and brought it back. Fixes #3320
- abca761: Find and Replace with **Whole words only**, and API searches with `matchWholeWord`, keep matching a word that directly follows an emoji, such as a warning sign or a keycap.
- 1d810c3: Find and Replace with **Whole words only** keep combining marks and supplementary letters and digits with their words.
- Updated dependencies: @docx-editor.dev/i18n@2.48.0

## 2.47.0

### Minor Changes

- b4a934c: Automation text reads and `search` accept the `noMarkup` projection, which shows pending insertions and hides pending deletions. A match in this view answers a model span, which can cover a hidden deletion. `getNoteText`, `getFieldResult`, and `getContentControlText` now refuse an unknown projection, as the other reads do.
- 8d168bb: Chart controls in both adapters reuse the selected chart's appearance. The chart pane reads the workbook once for the data fields.
- 24ffb44: Copy and cut keep charts, diagrams, and comments in a selection. You can cut individual shapes from groups and paste formatted text and pictures into editable text boxes.
- 3c4daaf: Equations draw script, fraktur, double-struck, sans-serif, and monospace letters from `m:scr`, such as ℝ and 𝔤, instead of plain letters. The `format` of an equation text expression has a new `script` field for this alphabet.
- a6ce09a: Scale the toolbar, menus, popovers, and dialogs with `--doc-ui-scale`. Set `baseScale` on a page-width fit to scale the document independently. Fixes #3200
- 62aecf4: Equations draw equation arrays aligned at their ampersands, fractions without a rule or with a slash, functions, lower and upper limits, accents, group characters, and phantoms, instead of showing their text. The expression API reads and writes these structures as new `EquationExpression` kinds. Fixes #3245
- 6de7295: Pages show the document's background color when the document turns on background display. Text with an automatic color turns white on a dark page. Fixes #3246
- ce1416a: Set `markRenumberedListItems: false` in `revisionMarkup` to show only the new number, without marks, on list items that a tracked change elsewhere renumbers. The Track changes options dialog has a matching checkbox. Fixes #3082
- d4b9a7c: The `reviewDecision` event lists each tracked change that a local decision accepts or rejects. Undo and redo of the decision fire it again with the same `decisionId`.
- 01cffaf: In suggesting mode, inserting or deleting a table column records one tracked change that you can accept or reject. A column change inside a merged cell is refused with a reason. Fixes #3237
- c4c2afe: In suggesting mode, deleting a whole table, deleting a row that another author suggested, and changing cell shading, borders, or vertical alignment record tracked changes that you can accept or reject. A suggested row is one tracked change without extra marks on its cells, and deleting your own suggested row or table takes the suggestion back.
- b0b9e94: The `getTableCellProperties` automation operation returns `gridColumn` and `gridSpan`, so you can find a table cell's grid column without a selection, including in rows that skip leading columns. Fixes #2928

### Patch Changes

- b4513ae: A line that opens with vertical `ADVANCE` fields now has the correct height, also when the moves cancel. Compressed and multiple line spacing no longer scale those moves.
- defa5ee: Update the dependencies for EMF images, PDF fonts, and text editing.
- b4513ae: Body table rows now grow when an aligned, square-wrapped shape or picture leaves no room for an empty paragraph mark. Rows with an exact height keep that height.
- b7c83ea: Some cell edits in AutoFit tables with tracked changes repeat fewer width measurements in views that hide revisions. If one layout update changes a list indent and edits another cell in the same table, the list column now uses the new indent.
- b4513ae: With `w:balanceSingleByteDoubleByteWidth`, character spacing now counts twice after full-width East Asian characters, except Hangul. A single space next to a tab or after a line break now takes the balanced width.
- b4513ae: With `w:balanceSingleByteDoubleByteWidth` in compatibility modes before 15, justified and distributed lines now stretch the spaces between East Asian characters by the same steps as the characters. Text around these spaces moves to its correct position.
- b4513ae: Adjacent paragraphs with matching outer borders share one box when their side bars differ. Each paragraph keeps its own bar.
- b4513ae: Adjacent paragraphs with matching outer borders share one box when only the border between them differs.
- b4513ae: An empty paragraph now moves to the next page when its line does not fit. A saved page position before the next text no longer prevents this move.
- b4513ae: A paragraph with only tabs, or tabs and spaces, now moves below floating tables that leave no room on its line. The text after it no longer starts one line too high.
- b5b6fc1: Go To checks a bookmark name without rebuilding the bookmark list. Panels that read the same selection share the results.
- 01215c8: Typing in a long document with data-bound content controls reads less of the document on each key. Some edits, such as typing in one of several controls that share a value, can still read all of it.
- 5344abb: A pointer press checks only the page under the pointer. A header or note clipped by its page cannot take a click on another page.
- a71977b: Large documents request fonts for the first pages sooner. The editor requests symbol fonts for later pages before it lays out those pages.
- ec066fb: Moving the caret or typing inside comment replies takes less time in documents with many comments.
- 0c898a8: Backspace and Delete now remove the correct character while a large document opens.
- e0b7937: After some edits, a toolbar formatting lookup can start on the paragraph's first page instead of the document's first page.
- 94e79c0: The editor keeps the caret in view when comments extend above the first page. Bookmark jumps and Undo also account for this space.
- b4513ae: Merged cells over fixed-height rows no longer lose text at a page break when they contain a nested table with header rows. Text in neighboring merged cells also stays visible.
- e53ed9b: The editor avoids repeated table checks when an edit moves content to another page. This also applies to headers, footers, notes, and text boxes.
- b4513ae: Table cells no longer show too much space when only the first of two same-style paragraphs uses contextual spacing. The first paragraph's removed space now reduces the space before the next paragraph, as in body text.
- b4513ae: Keep the first line of a paragraph inside a narrow table cell when its hanging indent is wider than the cell.
- b4513ae: Fix column widths in centered AutoFit tables in compatibility mode 15. A column that widens for its content no longer adds extra space for simple side borders.
- b4513ae: In compatibility mode 15, text in centered tables with automatic or absolute widths no longer shifts when a cell's left and right borders differ in width. Cell margins now start at the center of each border, as they do beside equal borders.
- b4513ae: Vertically centered text now aligns with a taller inline picture. In mode 15, single spacing also accounts for the font size of the picture run.
- b4513ae: When a paragraph centers its characters vertically and uses exact line spacing, text now sits in the middle of each line. The line height and page layout don't change.
- de199e9: Text wraps more consistently around floating pictures when you edit a paragraph or change the picture position.
- b4513ae: Text in sections with a `linesAndChars` document grid now adds the grid's `w:charSpace` after each character. With `w:balanceSingleByteDoubleByteWidth`, Latin letters, ASCII digits, and ASCII spaces add half of it. Runs that turn off `w:snapToGrid` keep their own spacing.
- b4513ae: Table rows now fit a legacy checkbox that is alone in its cell. A larger paragraph mark no longer makes the row taller.
- 8049a2d: Select All and Delete now clear numbered paragraphs in one step when bookmarks end between paragraphs and the selection contains manual breaks.
- 4f5d431: Keep document text aligned with the page and caret when the browser sets a minimum font size. Fixes #2946
- b4513ae: In Latin text, a line can now end at a space before a closing mark, such as `word ,next`, when the run sets a non-East Asian language in `w:eastAsia` or the paragraph turns off `w:kinsoku`. Table column widths use the same break.
- b4513ae: Columns with lines up to 12 points tall can fit more lines in the first column. The next continuous section starts below the tallest column.
- b4513ae: Compatibility modes before 15 balance plain paragraphs across columns before a continuous section, including columns with different widths.
- b4513ae: Compatibility mode 15 balances columns of different widths and lines taller than 12 points before a continuous section.
- b4513ae: Later columns of a continuous section that starts below the page top now open at the correct height. The space before the first paragraph collapses with the space after the last paragraph of the previous column.
- b4513ae: A paragraph that widow control or **Keep lines together** moves whole to a later column now keeps the space above it when the columns start below the page top. The space collapses with the space after the previous paragraph.
- 665cbcb: The editor spends less time positioning review cards when you open a long document with tracked changes.
- 825bfe2: The editor skips repeated checks for fields, text boxes, and symbol characters when it opens documents.
- b4513ae: Contextual spacing now applies between same-style paragraphs on either side of a section break, also when the next section starts with a table. Paragraphs also keep that spacing while a long document opens in parts.
- 04f943e: When a document opens, the editor uses continued list numbers to select fonts for each list marker.
- bf4631f: Copying a large selection does less work before its formatting reaches the clipboard, and divides that work into shorter steps. This includes long tables and content controls.
- cf88c4a: Copying text with many footnotes or endnotes takes less work. The clipboard gets the same notes, text, and formatting.
- 7cf0fb7: Long documents with repeated paragraphs open faster.
- 6c88374: Text that you copy into another application keeps `SYMBOL` fields and symbols that have no Unicode character. All caps and small caps no longer change characters from a symbol font, such as μ, on the page or in copied text.
- 2db54e8: Text that you copy into another application keeps ticked check boxes and symbols such as the degree sign. Before, the copied HTML left them out.
- 0526bf8: The editor checks long selections that include tables of contents faster, including after Undo and Redo.
- 24ffb44: Deleting or cutting a selection now removes the positional tabs in it. Rows of leader dots no longer stay behind after you select all and delete.
- 326edef: Decimal fields in React and Vue follow the editor locale and accept a comma or a period. Fixes #3103
- c5c6856: Dialog drop-down lists keep space between the chevron and the border, and share the `docx-dialog__select` class. The page numbers "Start at" field lines up with the other fields. Fixes #2943
- b4513ae: Paragraphs that hold only an inline drawing now follow a small minimum line height. Thin rules and shapes no longer take the height of a text line.
- f8cdd69: Line breaking does less work for each character in paragraphs with East Asian text or an East Asian language. Line breaks stay the same.
- 4334f4a: You can edit and save documents with missing parts, such as pictures. Other participants can also edit the document and undo their changes.
- b4513ae: An otherwise empty paragraph now keeps the space above it, once, below the last square-wrapped picture that blocks its mark. In compatibility mode 15 or later, its own pictures stay in place when an earlier picture moves the mark.
- b4513ae: In AutoFit tables with a stated width and automatic cells, an empty column now takes spare width for its cell margins plus 6 twips of content.
- b4513ae: An empty numbered paragraph at the end of a table cell no longer widens its AutoFit column. The list number still appears in the cell.
- b4513ae: An empty paragraph now moves below a floating table when its first-line indent exceeds the space on the right. It stays beside the table when the space matches the indent and is at least 0.25 inches wide.
- b4513ae: Text beside an object with tight or through wrapping now follows the object's explicit wrap polygon. Shadows and other effects no longer push the text farther away, and polygons that reach past the object keep their full width.
- 37a8815: The text shaper no longer keeps each finished document's copy of the font data after export.
- 3000c9e: Deleting, cutting, or replacing text that contains many bookmarks takes less time during local editing.
- af85ede: Large documents with many repeated XML elements use fewer temporary objects during opening.
- f7c493c: The editor checks fewer rows when you open a long table.
- e940da2: Large documents open faster when the editor fills in missing paragraph IDs or replaces duplicate IDs.
- 505dc43: Large documents with long paragraphs open and reflow faster. Line breaks, widths, and text offsets stay the same.
- c4e04ce: The editor avoids repeated measurements when it places rows with tracked text or sizes columns with Latin text.
- 632b583: The editor skips unnecessary property checks when it opens documents with many cross-references.
- 11c101d: The toolbar checks for fields faster when you move or extend a selection across ordinary paragraphs.
- b4513ae: In compatibility mode 15, justified text now narrows its spaces to keep a blank text form field at the end of a paragraph on its line. Previously, the field could wrap to the next line.
- 969288c: Find can show matches you add or remove before you stop typing in documents with headers, footers, or notes.
- eadd419: Find can show matches you add or remove before you stop typing. This applies to documents without headers, footers, or notes.
- e2e7bf4: Find updates matches sooner when you type in or after a table or content control.
- a03418f: The first search with a match in a header, footer, or note does less work, especially in documents with many notes.
- b4513ae: In compatibility mode 15, the first row's outer borders now size and position left-aligned AutoFit tables with automatic width. Wider, compound, or missing outer borders in later rows no longer shift text or change line breaks in other rows.
- b4513ae: In compatibility mode 15 or later, one floating picture followed by a page break now reserves the paragraph's space after. The picture and break move to the next page when that space does not fit, so no page is lost.
- b4513ae: A row of a text-anchored floating table that ends a page now moves to the next page when its bottom border does not fit above the bottom margin.
- b4513ae: In compatibility mode 15, the text distance above a full-width, text-anchored floating table now moves the earlier lines it covers below the table. The table keeps its place.
- b4513ae: From compatibility mode 14, the text in a floating table no longer wraps around a square-wrapped picture or shape anchored earlier in the body. The table keeps its row heights and its floating position.
- b4513ae: Floating tables with vertically merged cells now keep their authored vertical position when all rows fit on the page. This applies to tables positioned from the page or margin.
- b4513ae: Page- and margin-anchored tables that break across pages no longer count lines of a next row whose minimum height does not fit, or that cannot split. In compatibility mode 15, bottom alignment to the margin still counts the lines of a row that cannot split. In older compatibility modes, such a table now stays on its page when the lines it covers fit below its first part.
- b4513ae: In compatibility mode 15, body text right of a floating table now keeps its distance from the outer side borders. Wide floating tables with center or right alignment now keep that alignment past the left page edge.
- b4513ae: In compatibility mode 15, a footer that contains only a centered text frame with no vertical position prints that frame at the top margin, and the body starts below it.
- b4513ae: A page number in a page-positioned footer frame now sits beside footer text without moving body text to later pages. The number can cross the text's top border, which it shortens only in compatibility mode 15.
- 0f2c1eb: An edit that moves text in a long document with footnotes lays out the later pages with less work. The time for these pages now follows their number, not the length of the whole document, and a page-count header or footer adds less to it. Typing in an endnote no longer adds empty pages after the body text.
- 91c6c0a: Documents with many footnotes use less memory after opening and during export.
- 2688fd4: Formatting, list commands, Undo, and Redo locate selected paragraphs faster in long documents.
- 6102bd3: The editor spends less time checking for text frames and floating tables when opening or editing large documents.
- b4513ae: In compatibility mode 15, a table positioned by a page- or margin-anchored text frame now stays whole when it reaches into the bottom margin. It breaks across pages only when it reaches past the page edge.
- b4513ae: A text-anchored frame that holds a table and paragraphs now stacks them in document order. Text after the frame starts below their combined height, including empty paragraphs.
- 5d693bf: Content pasted from Google Docs keeps its hanging indents, text wrapping around pictures, picture rotation, and picture borders. A rotated picture in line with text keeps its proportions in every document, and one near a quarter turn takes its turned size on the line.
- b4513ae: A header table whose cell paragraphs share one text frame now sits at the frame position. It no longer adds its height to the header or moves the body text down.
- 10fd050: Open documents where a table that contains only header rows does not fit beside a footnote. The table moves to the next page.
- b4513ae: In compatibility mode 15 or later, header text now starts below a page-positioned, square-wrapped picture with no room beside it. That text stays visible when the picture ends near the middle of the page, and the body starts below it.
- b4513ae: In compatibility mode 15, a header picture in a page-positioned text frame now keeps its authored place. Header and body text wrap around the frame instead of moving below the picture.
- b4513ae: In compatibility mode 15, a table at the start of a header moves below a picture that overlaps it. The header text and body move with the table.
- 1bab165: Moving the caret and scrolling do less work in long documents while a paragraph highlight is visible.
- b4513ae: The East Asian font hint now allows line breaks between symbols and Latin labels. Narrow bullets reserve one em for wrapping and automatic column widths, while aligned tabs use the measured width.
- b4513ae: A selection set by the host right after a peer's edit now reaches other participants, even at unchanged offsets. Later peer edits no longer move that selection to its earlier text.
- b4513ae: With automatic hyphenation on, a word that changes text color or underline part of the way through now hyphenates at the same points as a word with one style.
- aaa110d: The editor does less work when you delete or replace a picture in a long document.
- 402ca75: Find updates results faster when you type in one body paragraph, including in documents with headers, footers, or notes. Undo and Redo can restore recent matches.
- a168554: The editor avoids repeated font checks when you open large documents with East Asian text or SYMBOL fields.
- e0065f3: The editor opens long comment threads faster when many replies refer to the same text.
- b4513ae: A standalone page break now uses the paragraph mark’s line height when both stay on the same page. The break moves to the next page if that line does not fit.
- d280a0b: Jumps, Undo, and Redo show the correct position when header, footer, or note paragraphs join in the displayed text. Bookmark marks show for each joined paragraph in a footnote or endnote.
- fb52ea6: The caret and arrow keys work correctly when typing in a table changes a column width and moves text of a joined paragraph to another page. Paragraphs join when the view hides a tracked paragraph mark, such as a deleted or moved one.
- 020249c: Find and `scrollToBlock` scroll to the correct height for a paragraph in a header, footer, footnote, or endnote. The view no longer stops above or below the target.
- dda77fc: In the Original and No Markup views, text typed in joined table paragraphs goes to the correct paragraph after a row moves or a column width changes. Without collaboration, typing in joined paragraphs no longer lays out other joined groups in the body again.
- 16d94f0: Typing in text with many comments or tracked changes updates the highlights with less work.
- 0b1d4de: Page numbers in headers and footers no longer keep a closed document in memory when your app keeps its pages. Drawings in headers and footers, and picture bullets anywhere in the document, can still keep it.
- b4513ae: In compatibility mode 15, a table or paragraph set to keep with next now moves with the text after it when that text's line spacing does not fit above the page's footnotes. Pages without a footnote reference keep their layout.
- b4513ae: Justified lines with balanced character widths now keep the full width of Korean punctuation, even beside Chinese text. Lines of only Korean-language ideographs, punctuation, and spaces stretch their spaces, not the gaps between characters.
- 639ecab: The editor repeats fewer row checks when you delete or cut many table rows in suggesting mode. The suggested deletions are unchanged.
- b4513ae: Text in a table cell wraps beside its paragraph's square-wrapped picture when a larger word on the same line reaches the picture.
- b4513ae: A line can now end after a zero-width non-joiner between Latin words, numbers, or parts of a URL. Arabic, Persian, and Indic words that contain the character stay whole.
- 965b737: Reduce the work for the first edit in a text box while a document opens.
- b4513ae: Text after a page- or margin-anchored floating table that opens a section now starts at the page top. Its space before no longer pushes it down.
- b4513ae: Tabs now stay with long words near floating objects, and opening center or right tabs add no width before them. In compatibility mode 15, opening tabs in body paragraphs now use center and right stops in order on each line.
- b4513ae: Before compatibility mode 15, fixed-width floating tables centered on the margin or page now center their cell content, also with merged cells, an automatic width, or a centered table alignment. Tables with uneven outer cell margins start at the correct position.
- b4513ae: Center single side borders on the grid lines of fixed-width floating tables before compatibility mode 15. Cell text gets the correct width and position beside those borders.
- b4513ae: In compatibility mode 14, fixed-layout floating tables with cell spacing respect numeric offsets from the page or margin. The first cell no longer starts too far right.
- b4513ae: Before compatibility mode 15, a page- or margin-anchored table that breaks across pages now moves the earlier lines it covers below its first part when they fit there. The table no longer moves to the next page in that case.
- b4513ae: In documents with compatibility mode 14 or earlier, or with no mode, AutoFit table columns keep their stated width when a negative trailing paragraph indent makes room for the text.
- de6ec3d: Repeated lookups of link and picture relationships in long lists use an index instead of searching the list each time. Targets and safety checks stay the same.
- c1b74ac: Changing the indent of a list level, for example with `List.setLevelIndents()`, now updates the column widths of AutoFit tables that contain the list. Previously, a table could keep its old widths until its next edit.
- 291dc7f: Edits in All Markup take less time in long documents with lists when no tracked change moves a list number.
- 85c900b: The editor checks fewer paragraphs when you type in a document with numbered lists or contextual spacing.
- f45f9f4: The editor does less work when you type near the end of a long paragraph, including after Undo.
- 50c8fcf: Documents with repeated long paragraphs open faster. The editor reuses their line breaks when text, formatting, and layout match.
- c295004: Left and Right respond sooner when the caret moves to a page that the editor has not yet shown.
- b4513ae: Rows beside a vertical merge now reserve space when the merged cells repeat the same bottom border.
- 50240cf: Opening a document takes less work for text that mixes Latin with other scripts of independent characters, such as Greek, Cyrillic, Chinese, Japanese, and Korean. Text with combining marks behaves as before.
- b4513ae: In compatibility mode 14, the size of tabs or spaces before an inline picture controls the extra line spacing.
- 278b273: Arrow keys move the caret before the next edit even when the editor has not yet shown the page.
- e2a4d82: The editor can reuse unchanged pages when an edit adds or removes a page before them.
- ad44f58: Display integrals and other n-ary operators with limits at the side place the upper limit near the top of the operator and the lower limit near its bottom.
- 8833903: Documents with long chains of comment replies or circular reply links open faster.
- b4513ae: A field whose instruction spans paragraphs no longer shows a blank line before its result. This applies when its first paragraph holds only field codes, including a nested field.
- b4513ae: Nested tables can continue on the next page without repeating header rows. In compatibility mode 15 and later, leading header rows stay together when possible.
- b4513ae: Nested table headers now stay whole when they fit on a fresh page. In mode 15, they also stay with the first line of the next row when possible.
- b4513ae: Nested table rows now move when the remaining space cannot hold their minimum height. Before mode 15, the first row can still start where one line fits.
- b4513ae: In older compatibility modes, `w:noLeading` now removes the font's extra line gap. Lines in body text, tables, headers, and footers move closer together.
- b4513ae: Paragraph borders set to `none` now keep their authored gap above, below, and between paragraphs without drawing a line. Borders set to `nil` still take no space.
- 39b9b82: Copying text with footnotes, endnotes, or fields needs fewer page searches.
- dadacc2: Pasting one line of plain text no longer copies every paragraph ID to find the last new paragraph.
- f7361dd: Start editing the first page sooner in large documents with a long table after the opening text.
- de23a95: The editor shows the first pages of a long table while the rest of the document loads.
- b4513ae: An empty first paragraph now keeps the correct height when a document has an unused picture bullet. The size of its paragraph mark no longer changes that height.
- 38d7082: Undo and Redo keep your caret at the selected bookmark while a document opens. If another editor removes that paragraph, the caret moves to the next paragraph or the end of the preceding one.
- b4513ae: Tables whose rows split the same columns differently now take their column widths from the overlapping cells. When such a table narrows, columns with only merged cells also shrink, and wide merged content spreads across its columns.
- b4513ae: In compatibility mode 15, a paragraph at the top of a page now keeps its space before when its first word doesn't fit beside its floating table and moves below it.
- f6de205: The first edit near the end of a document is faster when footnote numbering restarts on each page.
- b4513ae: The first line on a page now ignores its minimum line height when a legacy document turns on `w:suppressSpacingAtTopOfPage`.
- 171019a: The editor skips unnecessary table and image searches when you edit text.
- 9a49529: The editor locates the caret with fewer text reads after you paste a long paragraph.
- 23067ef: Content pasted from Google Docs keeps its paragraphs, empty lines, lists, and tables instead of landing in one paragraph. Headings, nested numbering, checklists, list marker formats, line spacing, page breaks, horizontal lines, and column widths also stay. Pasted HTML keeps picture alternative text, borders of merged cells, and the space inside paragraph borders. A whole line copied from Chrome no longer adds a line break when you paste it.
- 2827e95: In suggesting mode, a pasted paragraph and table form one review item. One rejection removes both and keeps the original text. Fixes #2944
- 09e89fa: PDF export uses loaded substitutes for text beyond the font request limit. Strict font checks include these families. Fixes #3153
- b4513ae: Columns contribute equal amounts when a merged cell needs more space in an automatically sized table with percentage widths.
- b4513ae: In compatibility modes 14 and later, a document's only inline picture bullet definition now reserves space on the first body line when that paragraph has no list marker. The first line and the text below it match the expected position, and no image or marker appears.
- b4513ae: The mark of a paragraph that holds only a picture without text wrapping now moves below an earlier picture or floating table that covers its line. The picture stays in place, and the following text starts below the mark.
- 8d5d44e: The picture command responds faster when you select many paragraphs of plain text.
- e8ddd29: Placing the caret in ordinary text no longer searches every page for a selected floating drawing. Selection listeners do less work in long documents.
- b4513ae: Right-aligned positional tabs align text and inline pictures beside a floating object in left-to-right paragraphs. A long label can continue on the other side of the object.
- 126c345: The picture command responds faster when you select many bookmarked paragraphs.
- bac39ba: The picture command responds faster when you select many paragraphs with styles, numbering, or direct text formatting.
- b4513ae: Full-width punctuation next to ordinary or ideographic spaces now compresses to fit a line, while the spaces keep their widths. Balanced spaces before a Simplified Chinese character also count as room for it.
- b4513ae: East Asian punctuation now compresses to fit full-width lines on pages that contain a floating table or another wrapped object, including in the paragraph that anchors the table. Lines beside the object keep natural punctuation.
- bfa5d35: Copying, replacing, and moving selected text takes less work near the end of long documents. Arrow keys also reuse paragraph positions in right-to-left text.
- c26b1c1: Typing, deleting, or inserting a picture now replaces the whole selection while a large document opens.
- e9c521d: The editor does less work when you extend a selection in a long document.
- b5df8c9: Selecting a pie or doughnut chart with many custom slice colors takes less time.
- 066dddd: The editor reads long comment threads with less work. Large conversations on a tracked change no longer exceed the browser's argument limit.
- 54f131e: The editor rejects hyperlink targets that contain vertical tabs or form feeds, including at either end.
- 818af84: When the editor refuses to copy or cut selected table cells or rows, they stay selected.
- 54f131e: Document export releases its font memory allowance before it reports a timeout or cancellation. You can retry immediately.
- 7e0172a: Opening a document can take less work when at least two data-bound content controls in the same part show outdated values. Typing can too, when an edit updates at least two other data-bound controls in one part.
- b544fe7: Documents with repeated tracked changes open faster. Each paragraph keeps its own review history.
- 314c810: Internal links keep keyboard focus and place the caret after leading page and column breaks while a document opens. Scrolling to a bookmark preserves the selected range.
- 14440e5: Bookmark and heading jumps stop reading pages when the editor finds the destination. Repeated jumps reuse the same results.
- db56ca6: An edit near the end of a long document no longer reads every earlier page to check for note-only sheets before layout resumes.
- 24ffb44: Pasting whole paragraphs immediately after a cut in the same document no longer duplicates tracked deletions at paragraph joins.
- a9b57d2: Select All, formatted copies, and saves run faster in large documents with tables. The editor shows the end of a long paste sooner.
- a907df7: Large documents open faster when they contain no comments, tracked changes, or drawings.
- e325ecd: After a large paste, the editor locates the caret without checking every text run on moved pages.
- 208616b: After an edit in a large table cell, Save reuses earlier checks of unchanged nested rows and paragraphs. Other parts of Save still read them.
- ed649a5: Documents with many footnotes open faster when the editor can reuse the space it reserved for each note.
- 85e7443: Typing in a paragraph that has a content control reads less of a long document when tracked changes and comments are on. Accepting or rejecting a change beside a content control also reads less.
- b2a1599: Typing in text with many comments updates the review queue faster. Edits keep comments in order and update replies when comment ranges change.
- b4513ae: In compatibility modes before 15, a row's outer borders no longer shift or resize left-aligned AutoFit tables with automatic width. This applies when the row changes only those borders, to single or thick lines within the cell margins.
- c8ab611: The npm package descriptions, keywords, and READMEs describe the packages as a DOCX editor SDK and name what each package does.
- b4513ae: Keep a continuous section directly below a page-anchored text frame when an empty section mark follows the frame. In compatibility modes 14 and 15, the mark no longer adds its height below the frame or moves text to an extra page.
- b4513ae: Continuous section breaks keep the space above their empty paragraph after any inline table in compatibility mode 15 or later. The space can come from the paragraph, a style, or the document defaults.
- cce6f64: Reduce the work to accept or reject tracked changes and to remove a section break. Suggested section breaks keep their behavior.
- fb71678: Chart toolbar controls reuse the selected chart’s settings. Opening the controls skips repeated reads of the embedded workbook.
- 197118f: Saving or copying a table cell that holds a long nested table or thousands of paragraphs no longer writes that cell in one uninterrupted step.
- ea16a1f: Bookmark and heading jumps can proceed during opening after a tracked table of contents or an unclosed field. Editing and automation preserve field codes across block-level custom XML.
- 69d420e: Documents with large tables open faster and finish laying out all pages sooner.
- 0b52047: The editor reuses style settings when you open a document with many paragraphs of the same style.
- 41998f8: The editor allocates fewer text spans when you open a document with repeated paragraphs.
- cceb3af: The editor does less work when it opens documents with numbered lists and many paragraph styles.
- cae8f89: Open documents where a table row fits in no column left on a page that two sections share, and move the row to the next page. Keep exact-height table rows whole when a section balances its columns.
- 76e2cbb: When you edit a later paragraph while a large document opens, the editor can show the caret page sooner.
- b4513ae: Floating drawings positioned from a left or right margin now align across that margin on odd, even, and mirrored pages. From compatibility mode 15, header and footer text wraps beside them, and square-wrapped header drawings affect only lines they cross.
- 67eb3e6: Typing in a long document without content controls no longer checks every page for content-control boundaries after each edit.
- b4513ae: In compatibility modes before 15, the last line of a paragraph now moves below an earlier full-width picture when the space after the paragraph reaches into that picture.
- b4513ae: Paragraphs that continue after a manual page or column break now share one gap with the next paragraph. The gap is the larger of the two spacing values, so later text no longer sits too low.
- b4513ae: Spaces between East Asian text and a full-width closing mark now take room on the line. Punctuation compression makes room for them, also on lines with symbols or Latin text; otherwise, the preceding character, its spaces, and the mark move to the next line together.
- b4513ae: Fixed-layout tables with cell spacing and an automatic width now count the spacing inside merged cells once. Cells after a merged cell no longer shift right, and the table keeps its grid width.
- b4513ae: Leader dots after a space now wrap together, even when the first period is in a separate run. The word before the dots stays on its line.
- 5670833: `setSelection` returns `notFound` for a range that names a removed paragraph, and the selection does not move. While a large document opens, page updates no longer move one missing end of a selection to the document start.
- 258f03d: In suggesting mode, `Paragraph.delete()`, `Range.delete()`, `Range.clear()`, `Body.clear()`, and `insertText(text, 'Replace')` in the browser editor API record paragraph removals as tracked changes that you can accept or reject, also when `changeTrackingMode` is `Off`. A removal that has no tracked form, such as the last paragraph of a story, refuses with `NotSupported` instead of deleting content.
- 21677be: Suggesting mode inserts continuous section breaks, and next-page breaks in sections that start another way. The break and the change to the following section are one tracked change. Reject removes the break and restores how that section started. Fixes #3087
- c135677: Pressing Tab in body text outside a table usually skips a search through every table cell.
- b4513ae: Custom tab stops listed out of order no longer take a tab, so titles and page numbers reach intended stops. A stop that repeats one from the paragraph style keeps it and does not block later stops.
- e4d3ef2: Pressing Tab or Shift+Tab repeatedly in a table no longer searches the cells of the other tables in the document.
- b4513ae: A wrapping picture that stands above its own paragraph no longer covers the table before that paragraph. The table moves below the picture, or beside it when there is space.
- f0cf6c9: Typing or moving through body text skips unrelated table handle checks.
- b0b4d3f: Changing the zoom hides the resize handle so a drag cannot resize the wrong table column. Each pointer move over a page now searches for a divider once.
- 44ce395: Table row, column, and select handles no longer appear when the pointer is over a dialog, menu, or toolbar that covers the page.
- b4513ae: A bottom border that is wider than the inside horizontal border now shares the top cell margin of the next row. The text of that row no longer starts too low, and more rows can fit on a page.
- b4513ae: Table cells now keep the space between same-style paragraphs when a document turns on `w:allowSpaceOfSameStyleInTable`. This applies only in compatibility modes before 15.
- b4513ae: In left-to-right paragraphs, a border around trailing spaces alone no longer draws a box or increases line height. Borders around text and spaces that precede text stay visible.
- b4513ae: Text after a floating table with vertically merged cells now fills the space above the table when all rows fit on the page. This applies to tables positioned from the text.
- b4513ae: A line that holds text or a tab before a floating picture now moves below an earlier wrapping picture that leaves it no room. The floating picture stays in place, and the following text starts below the line.
- 69e9e70: Selecting text skips repeated paragraph searches. Moving the pointer over a page without tables skips checks for tables on other pages.
- b4513ae: Text below a horizontal VML line with top and bottom wrapping now clears part of the stroke. Before mode 14 or without a declared mode, this applies to strokes of at least 1.5 points.
- b4513ae: Keep text wrapping within the picture frame when you change a picture to tight or through wrapping.
- 43040c9: Updating or inserting a table of contents keeps bold, italics, superscript, and other character formatting applied directly to words in a heading. Size, color, underline, and formatting from the heading style stay out of the entry, and so does a heading whose text is all hidden. Fixes #3271
- d2a7607: Updating or inserting a table of contents keeps the full text of headings and TC entries longer than 200 characters. An entry can hold up to 4,096 characters. Entries and the document outline also show the saved result of a field in a heading, and leave out note references and text with a tracked deletion. Fixes #3270
- 258f03d: Color and border pickers in the toolbar's More menu open inside the menu, which scrolls to show them completely.
- b4513ae: Full-width punctuation now compresses to fit lines that combine character spacing with digits or ASCII parentheses. The digits and parentheses keep their widths.
- b4513ae: Text with character spacing now keeps the automatic gaps between East Asian text and Latin letters or digits. The spacing widens or narrows each gap, so line breaks and table column widths match the document more closely.
- 8aa8ac6: Copying, cutting, or right-clicking a selected picture works in Next.js apps built with Turbopack. These actions failed with a `ReferenceError`, and a right-click replaced the page with an error screen. Fixes #3244
- 258f03d: In a shared document, undoing an added table, row, or column removes it completely when another participant moved or restored it, instead of leaving rows without cells. This includes rows that others put in the table, and redo restores them. Saved files leave out tables whose rows have no cells.
- b4513ae: Spaces that end a paragraph after an inline picture wider than the text column now stay on the picture's line, except in compatibility mode 14. They no longer add an empty line that moves the following paragraphs down.
- b4513ae: In compatibility mode 14, spaces that end a paragraph after an opening inline picture wider than the text column start a new line. When text or spaces wrap after such a picture, its line takes the height of the picture instead of a text line.
- f632966: Two text wrapping caches no longer hold a reference to the drawing provider of a closed document.
- b4513ae: Paragraphs with an explicit automatic line spacing of zero now take almost no height instead of a full line. Text after them no longer starts too low on the page.
- b4513ae: An explicit zero cell spacing on the table or every row keeps adjacent borders separate. Row heights and page breaks include both borders.
- b4513ae: Text and paragraph marks with a zero font size now use the smallest line height, not the inherited size. Forms that use them as thin spacers no longer stretch or add pages.
- b4513ae: Paragraphs with a minimum line height of zero now keep their natural line height in sections with a line grid. Table rows and pages that use this setting no longer grow too tall.
- b4513ae: Single table borders with a width of zero, or without a width, now display as quarter-point lines and take no space. Table text and the content below no longer shift.
- Updated dependencies: @docx-editor.dev/i18n@2.47.0

## 2.46.0

### Minor Changes

- 1d33566: Update page numbers to keep individual formatting, or rebuild the table of contents from its level styles. Customize all levels together or change a single level.
- 99869a3: PDF export keeps curved shape outlines smooth at high zoom. Vector shape points now expose optional cubic Bézier controls. Fixes #2891
- 61caf83: A proofing correction can proceed during a text edit in another paragraph. Move custom corrections into the synchronous `adoptPendingSelection(apply)` callback and check removed runs with `typingPending(range)`.
- 3b079b9: All Markup shows both numbers when tracked edits renumber list items. List marker records expose the old and new numbers in `change`. Fixes #2920

### Patch Changes

- b878311: Keep text clear of floating tables and correct empty cell widths, first-row border alignment, and section breaks. Show embedded pictures in drawing canvases and correct picture sizes, text alignment, line spacing, and list numbers in exported PDFs.
- 653e4a4: Increase the contrast of paragraph marks, break marks, and tracked formatting underlines in dark mode. Fixes #2896
- f9fdf4a: Update `fflate` to 0.8.4. If ZIP headers specify impossible compression sizes, opening the file returns `inflate-error` instead of `too-large`.
- 84d9aa1: You can edit the first pages of long documents sooner in JavaScript, React, and Vue. Next.js App Router pages can import `DocxEditor` directly.
- 8823653: The editor opens long documents and displays paragraph breaks faster. It updates offscreen page numbers in the background when the page count changes.
- ed1089e: PDF export reuses glyph positions and text encoding for repeated words. Layout skips unnecessary checks for plain text.
- f2ae7aa: Selection, auto-scroll, formatting, and clipboard actions respond faster in long documents with tables and bookmarks. Select All followed by Backspace clears these documents without freezing the editor.
- 6d1d63c: Paragraph-relative pictures and charts that wrap text keep their anchors when you move them to later paragraphs. Moving them within gaps above wrapped text also preserves their position and respects concurrent deletions.
- 1cb7668: Press F9 to update references, chapter captions, nested calculations, table totals, conditions, document properties, variables, counts, and dates. Running headers follow headings, and position labels use the field language.
- 6d1d63c: The editor groups background fonts that arrive while you type. This reduces repeated pauses when you edit a document during startup.
- 0678a5f: In a collaboration room, a new comment no longer takes the id of a comment that your session saw before it was deleted, so undo or an offline participant cannot bring back a second comment with the same id. A session can still take the id of a comment that it never saw: one deleted before the session opened, or one added and deleted while the session was offline or waiting for updates, and received in one sync.
- 38600f3: Text you type after a footnote or endnote number keeps the note text formatting, even after you delete the space. Fixes #2894
- 3b079b9: The numbering value dialog keeps its preview format for a list number that tracked changes move in All Markup.
- 3c49cdc: Selected pictures ignore input method composition without showing temporary text or moving. Fixes #2912
- d2e497e: You can resize inline embedded objects with supported VML previews in editing mode. The editor keeps the original preview and object data. Fixes #2900
- 08ad226: Review cards follow their text as pages load and stay accessible when many comments share a page. Drafts preserve unsent replies and track the selected words when a collaborator edits repeated text. Fixes #2887
- 67fa4e0: Keep composed text in the correct paragraph when you type at the start of a line with a tab leader. Fixes #2895
- eca1a97: You can drag table dividers immediately, including between merged cells and beside nested tables. The resize guide appears after 300 ms or as soon as you start dragging.
- 77cfff8: Update `emf-converter` to `5.0.14` and `prosemirror-view` to `^1.44.3`. The React adapter uses `@radix-ui/react-select` `^2.4.3`.
- 09a024d: Clarify source comments without changing editor behavior.
- b026cf4: A cell that continues a vertical merge no longer widens columns with established widths. The editor keeps the cell width when it cannot verify the merge or determine each column width.
- 93d8f8c: Visible inserted and deleted rows can continue a vertical merge. A row that the review view omits ends the merge.
- 76221f0: Keep text that you commit with an input method in Safari and macOS WKWebView. Fixes #2904
- 149da7a: Keep text that you compose in an empty paragraph or over a whole paragraph in WebKit. Fixes #2905
- Updated dependencies: @docx-editor.dev/i18n@2.46.0

## 2.45.1

### Patch Changes

- Updated dependencies: @docx-editor.dev/i18n@2.45.1

## 2.45.0

### Minor Changes

- 9a7380c: Data-bound plain text, checkbox, date, combo box, and dropdown content controls are now editable, and each edit writes the value back to the bound custom XML node, including XPath descendant steps such as `//field`. In content controls, Tab and Shift+Tab move between controls, Space toggles a checkbox, Alt+Down opens a list or calendar, Shift+Enter breaks a line in a plain text control, and the press after a value is emptied removes the control. Typing into one of several adjacent placeholder controls no longer clears the others.
- f163ceb: The automation API reads and writes the document hyphenation settings `autoHyphenation`, `hyphenateCaps`, `hyphenationZone`, and `consecutiveHyphensLimit`. `Range.languageId` reads the language of text through the styles and sets it by `LanguageId` name, so text an agent inserts hyphenates in its own language.
- f163ceb: Text that names no language can now hyphenate in a language that you choose, with the `defaultLanguage` option of `hyphenationModule()` and of exports. `blankDocumentBytes({ language })` gives a new document a language, and `inspectHyphenationSupport()` reports the default language of a document.
- f163ceb: Add a Format menu item that turns automatic hyphenation on or off, and a Review menu picker that sets the language of text, in React and Vue. Hosts can choose the offered languages with the `languages` prop and replace both controls like other toolbar parts. Developers also get `inspectHyphenationSupport()` and `hyphenation.*` diagnostics when hyphenation cannot work.
- d4c59e3: Text typed over the end or start of a hyperlink, content control, or editable field result now stays inside it letter by letter, also over your own pending insertion, in editing and suggesting modes. A caret placed at the end of a hyperlink still types after it, and the `TextInsertionBias` type names the side that inserted text joins.
- 9692f6c: Top-to-bottom table labels use the row height in the editor and PDF export. Carets and selections follow the direction of the text.

### Patch Changes

- d4c59e3: Emptying a content control by a deletion, or by accepting or rejecting a tracked change, keeps a control inside it that is locked against removal, such as `sdtLocked`. The locked control shows its placeholder, and the outer control shows no placeholder of its own.
- d5fe9e5: Keep blank text fields on the same line as their labels when they fit after an aligned tab.
- d5fe9e5: Table rows leave room for square-wrapped pictures aligned to the center or bottom of the cell margin. Text in the next row keeps its full width.
- d5fe9e5: Align automatic floating tables with their outer borders. Keep the cell margins relative to the grid.
- d5fe9e5: Forms keep balanced spacing beside checkbox symbols and page numbers, and before answer lines. Picture rules follow their alignment, and text wraps around pictures in cells or beside floating tables.
- de2efa2: A text border on a legacy check box form field no longer makes its line taller, so rows of bordered check boxes keep their authored spacing. The border stays inside the line of its check box.
- de2efa2: An empty paragraph that holds a section break before a continuous section takes no height also when it has paragraph borders, and it draws none of those borders.
- 2ad0ac3: A line break after text or an inline picture no longer makes that line taller: a picture line ended by a break keeps the picture height, and a larger run that holds the break does not raise the text line. Table cells with simple side borders in more table shapes now measure their margins from the border center, so their text sits and wraps correctly.
- de2efa2: A page or column break after text no longer raises its line when the run that holds the break has a larger font.
- d5fe9e5: Keep the leading paragraph's indent when a style separator joins text with no left indent.
- d5fe9e5: Reserve space for square-wrapped pictures positioned from a cell margin. Keep the picture with its anchor line when the row splits across pages.
- d5fe9e5: Vertically centered pages ignore a leading page break when the paragraph continues on the next page.
- 43cde73: Changing a chart's type keeps each series' data labels, data points, trendlines, and error bars when the new type supports them, and drops only the label positions and parts it cannot hold. Fixes #2844
- de2efa2: An automatically sized table cell measures a legacy check box at its drawn width, so the line that holds the box no longer wraps inside the cell.
- d5fe9e5: Legacy checkboxes display their saved state and accept edits when the field instruction ends with a separate group of underscores.
- de2efa2: A legacy check box after a right, center, or decimal tab stop aligns at the stop by its drawn width, so a stop at the right margin keeps the box on the line.
- 7e19da8: A Latin opening bracket, opening quote, or currency sign after Chinese or Japanese text no longer ends a line when no East Asian language is set. A citation such as `不平等[3]` stays whole.
- d5fe9e5: A section break can keep its spacing after a table with a bottom border or a specified final row height.
- d5fe9e5: Keep nested table columns aligned when rows have different side borders. Single-row tables and tables with horizontal grid lines reserve the widest closing border below exact rows.
- d4c59e3: Text composed with an input method while the caret is inside deleted text now leaves the caret after the composed text, so the next key follows it.
- dee2365: Reorganize internal content control code. Behavior does not change.
- d5fe9e5: Keep merged text and pictures together across pages in tables with both fixed and minimum row heights. Merges that end together can share extra space in the last row.
- 5a64a5e: Cutting and pasting whole words in the same editor keeps the spaces between neighboring words. This applies to body text and table cells.
- d5fe9e5: A missing display font can use its loaded base family. This keeps heading sizes closer to the original while preserving explicit font choices.
- d5fe9e5: Dotted and dot-dash borders leave the correct space for text in cells that share a grid line.
- 322d890: Backspace and Delete remove an emoji whole, also when it is more than one UTF-16 unit (a surrogate pair, a skin-tone sequence, a flag). Delete removes a letter with its combining marks, and Backspace removes one combining mark, such as a vowel sign or an accent, without its base letter. Arrow keys step over an emoji or a marked letter and do not put the caret inside it.
- d4c59e3: Removing or emptying a content control, and accepting a tracked deletion or rejecting a tracked insertion, keep each bookmark, comment, or permission range end in the removed content whose other end is outside it, also inside nested controls and links. An emptied control still shows its placeholder.
- d5fe9e5: A full-width floating table can move an earlier paragraph mark below it without moving the picture on that line.
- d5fe9e5: Keep narrow columns when an empty table paragraph has an end indent. This prevents extra line breaks in adjacent cells.
- a7f69f2: An exact-height table row that starts a new page no longer keeps the space of the border left on the previous page, so the rows below it sit at the correct height. Fixes #2805
- d4c59e3: A command that the document refuses, such as a section break over a locked content control, returns `locked` or `unsupported` with the reason, and the editor tells the reader why. Typing, delete, cut, and paste that the document refuses return `ok: false` instead of `ok: true` with `changed: false`, and `invalidArgs` and `notFound` stay for calls that the caller must fix.
- 27c6fc2: PDF export uses configured emoji fonts for SYMBOL fields, symbol characters, and list markers.
- d5fe9e5: Percentage tables keep fitted column widths when merged cells or rounded width preferences would shift the columns.
- d5fe9e5: Tables keep column alignment when later rows omit borders. Indents and merged cells can preserve the saved column widths.
- 051b247: Fixed tables can preserve single-column percentage widths beside automatic columns. This prevents extra line and page breaks.
- d5fe9e5: Keep independent paragraph gaps when a document adds adjacent spacing. Preserve tabs at custom stops between the right indent and the cell margin in mode 15.
- d5fe9e5: Tables with pictures, controls, or skipped columns keep space for the closing border below a fixed-height last row.
- d5fe9e5: Wrap text around a floating table that extends into the next column. Move text below the table when it blocks the column.
- d5fe9e5: Keep text aligned in fixed-width floating tables when some rows hide the borders between cells.
- d5fe9e5: Keep body text and paragraph spacing above footnotes that a floating table cites.
- d5fe9e5: Position left-aligned tables inside centered and right-aligned floating frames without changing column widths.
- d5fe9e5: Include explicit outer cell margins when sizing floating tables in older layout modes. This prevents unnecessary line breaks and extra pages.
- d5fe9e5: Floating tables with percentage widths account for equal side borders when positioning columns and cell text.
- 9692f6c: Older forms place pictures beside square images and keep punctuation inside table cells. Justified text stretches nonbreaking spaces before punctuation consistently across runs.
- 9692f6c: Use the document default for missing proportional Latin fonts with no known class. Keep framed headings above split tables and wrap cell text at the saved picture position.
- 9692f6c: Hidden instructions no longer leave an extra line when a character style hides both text and paragraph mark. Cross-references preserve placeholder spacing across split field instructions.
- 9692f6c: Older documents keep more accurate column widths and page breaks around table headers and merged cells. Pictures and punctuation in separate runs fit more accurately in frames and justified paragraphs.
- 9692f6c: Table borders, floating tables, continuous sections, and legacy page breaks now keep more forms on the correct pages. Scaled text preserves the line gap of the affected font.
- 9692f6c: Forms keep more consistent page breaks around pictures, tables, and text fields. Single-section documents recalculate wrapping headers and footers when edits change the page count.
- 9692f6c: Keep tight spacing between Latin letters and punctuation across matching text runs when the document enables kerning.
- 9692f6c: The editor accounts for table borders, hidden cell marks, and paragraphs that must stay together when it calculates page breaks. Bold and italic text can use intermediate font weights.
- d5fe9e5: Left-aligned tables keep their indent inside text frames. Tables and paragraphs stay in order when the frame has no separate body paragraph.
- d5fe9e5: Honor East Asian font hints for missing checkbox symbols when the Latin font has a different glyph.
- 9692f6c: Automatic hyphenation can now break a Latin word across matching text runs without changing the saved text.
- de2efa2: Automatic hyphenation breaks a word that ends its run with a space. Before, such a word stayed whole when the next run started with a letter.
- e3b2259: Arrow keys now move through committed text immediately after composition beside an inline picture. Fixes #2873
- d4c59e3: The editor refuses Enter, a page or section break, a table, and a paste with paragraph breaks inside an inline content control, with a reason, in editing and suggesting mode. These edits no longer split the control into two controls with the same `w:id`, and a break at either edge of the control still goes beside it.
- de2efa2: An inline picture after text on a line beside a wrapped floating object stays on that line when the space beside the object holds it.
- c2811f4: Inserting a picture while text is selected now replaces the selection, as typed text does, instead of failing as a stale insert target. In suggesting mode the selected text is proposed for deletion and the picture is proposed after it. A selection that reaches placeholder text in a content control is refused with a clear reason.
- d4c59e3: Typed text and the `insertText` command start a new paragraph at each `\n`, `\r`, `\r\n`, or form feed, as `replaceText` and a plain-text paste do, instead of writing the character into run text. Right-to-left letters in that text are marked as right-to-left, as typed text is, and text with a character that XML 1.0 does not allow is refused with `invalidArgs`.
- d5fe9e5: Justified lines can narrow spaces between words to fit part of a number up to a written hyphen.
- d5fe9e5: Justified left-to-right paragraphs keep a single nonbreaking space between letters at its original width across formatting changes.
- d5fe9e5: Justified lines align the last word with the margin even when multiple spaces follow it. When a word fits after a blank, each space keeps its caret position.
- d5fe9e5: Justified paragraphs distribute extra width according to the size of each space. PDF export keeps body text indents relative to the page margin.
- d5fe9e5: Keep ellipses and periods with the preceding word in justified text when formatting changes within the punctuation.
- d5fe9e5: Keep headings with the following text when a floating table leaves too little space for both.
- d5fe9e5: Keep a table together when it fits its fixed text frame and the frame fits on the page.
- 407439f: Typing in a table that follows a keep-with-next paragraph, such as a heading, updates the changed row in place instead of laying out the whole table again.
- 408175d: Backspace now clears the last letter of a Korean composition from the page before it deletes preceding text. Fixes #2874
- 3e135d9: The editor opens large documents with tables, footnotes, and form fields faster. It also responds faster when you type, scroll, or zoom.
- d5fe9e5: Keep the last word on its line when only the space after its final character crosses the margin. The caret stops at the margin.
- 991232f: A Latin letter, digit, or punctuation mark that a run's font lacks now draws in the text fallback face (Times New Roman or its substitute), in layout and in paint. It drew in Noto Sans Symbols 2, whose digits are 1.1 em wide, so `1.2` in a heading whose embedded font is a subset without digits showed as `1 . 2`. Symbols, mathematical operators, and joining scripts keep their fallback order.
- d5fe9e5: Missing Latin symbol fonts can use the document’s theme font for printable ASCII characters. Explicit font choices take priority.
- d5fe9e5: Keep the first line below a wide floating table when a paragraph starts with a line break.
- d5fe9e5: A number that starts with a period can wrap after a space. Table columns use the same rule when the period and digits have different formatting.
- 0e2ed51: A legacy check box form field takes the width of one text line at its size, so the text after it starts at the correct position. PDF export draws the box as a square of that size, with an X when it is checked.
- d5fe9e5: A missing legacy symbol keeps its placeholder width without changing the font of nearby characters. The editor preserves checkbox widths when it uses the bundled symbol fallback.
- d5fe9e5: Keep the final pair of tabs with right-aligned text. In mode 15, a hyphen after a space can end a line before a Latin letter.
- 6d63502: Selecting to the end of a paragraph includes its mark when another paragraph follows. At the end of a table cell, the shortcut selects the cell.
- de2efa2: Spaces at the end of a line beside a square-wrapped object hang at the edge of the passage. They no longer move to an empty line of their own, so form labels that end in spaces keep the text after them in place.
- d5fe9e5: Documents that request style updates without naming a template use the built-in Normal style for layout. Saved styles stay unchanged.
- 46eb501: Equations now align glyphs, rules, and vertically stretched delimiters and radical signs to the laid-out baseline in math faces with a non-zero line gap such as Latin Modern Math and STIX Two Math. Non-grown stacked n-ary limits and already-tall matched delimiters now place from glyph ink instead of font boxes.
- d5fe9e5: PDF export uses the same smaller capitals for line breaks and drawing. Copying the text preserves its original case.
- d5fe9e5: Text in a vertically merged cell clears the top border of the row that starts the next page.
- 9692f6c: Text stays visible and editable when a paragraph contains misplaced run properties. Saving keeps those properties in place.
- d5fe9e5: Keep lines with different font heights aligned by using the tallest run to set extra line spacing.
- de2efa2: A tab on the first line of a paragraph with a hanging indent stops at the left indent also when that indent is negative. Text after such tabs no longer moves one stop too far.
- d5fe9e5: Use the marker language for German, Polish, and French ordinal lists so text starts at the correct tab.
- d5fe9e5: Overlapping merged cells can continue across pages without stretching the first row. Each row must have a minimum height and stay on one page.
- d5fe9e5: Keep fixed-width page frames in position across text columns. Text wraps around the frame in each column it covers.
- d5fe9e5: Keep paired tabs with right-aligned text when the preceding text passes the center stop.
- de2efa2: A side-wrapping floating object positioned from its paragraph wraps the lines of that paragraph before its anchor too, on both of its sides.
- d5289b2: PDF exports use less memory when forms need several fallback fonts. Text layout and PDF painting create fewer copies of glyph data.
- 3a8f4c1: The editor and PDF export stop highlight, shading, underline, and strikethrough at the last visible character of a line. PDF export also draws adjacent highlights without a gap and keeps the highlight of a symbol character level with the text beside it. Fixes #2824. Fixes #2825.
- d5fe9e5: Percentage tables that extend into both margins keep their indent when the first cell has no leading border.
- d5fe9e5: Percentage-width tables keep their columns aligned when a full-width cell interrupts otherwise uniform side borders.
- d5fe9e5: A tab immediately after a full-width inline picture starts a new line, including in older documents.
- de2efa2: A page-positioned table that has exact-height rows and reaches below the bottom margin breaks across pages. Its rows past the first page are no longer cut off.
- d5fe9e5: Keep parenthesized labels when matching font families. This preserves text widths and line heights when a document uses a qualified family name.
- 4a21858: Text keeps its line height more reliably with substitute fonts, superscripts, and subscripts. Text aligns more accurately in tables, after tabs and numbered notes, and in italic Arabic runs.
- d5fe9e5: Keep split words together before tabs and line breaks in justified text. Honor zero default tab intervals while keeping custom stops and editable tabs.
- 07409d1: A radical sign now meets its rule and covers its radicand in any math face, including faces such as Latin Modern Math that hang the sign below the baseline. The rule keeps its gap from the radicand glyphs, not from the font box.
- d5fe9e5: Update footnote and endnote line breaks when hyphenation patterns load, including on the first export.
- 85c583b: The editor opens and saves large documents faster. Typing, formatting, and reviewing changes take less time in long documents with tables or tracked changes.
- d5fe9e5: Keep lines with repeated checkboxes aligned when an East Asian font sets the line height.
- 1c5041c: In a right-to-left paragraph, the period, parentheses, and right-to-left letters of a numbered list marker draw in the marker's complex-script font, and a taller font raises the line. Digits keep the Latin font, and bullets keep their own font.
- d5fe9e5: Tables with collapsed borders leave room for the widest bottom border below the tallest cell, even after vertical merges.
- d5fe9e5: Keep columns aligned when individual rows remove side borders. Left-aligned tables keep their indent when the first row skips columns and has no leading border.
- d5fe9e5: An empty paragraph mark can move below its floating table without moving its picture.
- d5fe9e5: Keep tables, captions, and signature lines in document order when they share a text frame.
- d4c59e3: A tracked deletion over an inline content control that holds one end of a bookmark or other range no longer splits the range on accept. An unlocked control keeps its range ends and only its content is proposed for deletion, and any other such control, or one that holds an `sdtLocked` or `sdtContentLocked` control, refuses the deletion.
- de2efa2: A line no longer breaks at a space before a closing mark such as `:`, `;`, `!`, `?`, `,`, `.`, `)`, or `%`. The mark wraps with the word before the space, as in French `mot :`, and an automatic table column is wide enough for both. A space before a leader such as `.....` still breaks.
- de2efa2: A table row that breaks across pages no longer adds an empty line for cells that already ended on the earlier page, so the rows below keep their position.
- d5fe9e5: A short table row can move to the next page with its footnote when the reference would remain alone.
- d5fe9e5: Text wraps at the picture edge even when a picture extends into the cell margin. A body cell moves the paragraph mark below a picture when square wrapping leaves no space beside it.
- 5c713a0: Links that do not name a host, links with control characters, and relative external links no longer open or copy as active links. Directory entries in a document archive count toward the archive entry limit, and a directory entry whose name leaves the archive refuses the document.
- 875429b: Removing a content control whole also removes a tracked change (`w:ins`, `w:del`, `w:moveFrom`, or `w:moveTo`) that held only that control, including a deletion inside an insertion. The empty tracked change no longer stays as a review item with no text.
- d4c59e3: Typing with the caret inside a content control that a tracked deletion removes now puts the text beside the deletion, as it does beside other deleted text. A write that targets such a control, such as `ContentControl.insertText` or `setValue`, is refused with `NotImplemented`.
- d4c59e3: Delete in suggesting mode moves the cursor past each character it strikes, so repeated presses strike the following characters instead of stopping after the first. Deleting a word forward and Delete at a paragraph end do the same, and Delete and Backspace step over a paragraph mark that is already deleted or moved.
- d4c59e3: In suggesting mode, deleting from the start of a paragraph through its paragraph mark proposes an inline content control at that start as one tracked deletion. Accepting the change no longer leaves an empty control in the joined paragraph.
- 63773c5: An empty check box drawn with a Wingdings or Webdings space keeps the width of that space and shows its strikethrough. The Wingdings check mark draws with a light stroke, and the Wingdings boxed X keeps its box. Fixes #2819
- d5fe9e5: Calculate table spacing in whole twips for each border stroke. This keeps text aligned across repeated rows without changing saved border widths.
- d40dd4c: Vertically merged table cells draw each row's own side borders and the last row's bottom border, keep the side spacing of their first row, and a merge that fits on a page no longer breaks early. Rows share their largest bottom cell margin, centered cells align anchored drawings with their text, and metafile pictures no longer show a dark bar where a bitmap's source area overreaches it. Fixes #2795, #2796, #2797, #2798, #2799, #2800, #2806
- de4df63: A table cell's right border no longer moves the text of the cell beside it. The cell on the right of a shared edge keeps the inset of its own left border. Fixes #2807
- 9692f6c: An empty section mark that anchors a floating table no longer adds a line before a continuous section.
- d5fe9e5: Table rows can move their last line to the next page to keep the bottom border above the margin.
- b1db315: Table rules of one width paint at one width on screen. A thin rule no longer looks thicker or thinner than its neighbors because of where it falls on the device pixel grid. Fixes #2820
- de2efa2: A page-positioned table taller than a page breaks across pages also when its anchor paragraph starts a new page or shares the anchor with another table. Rows below the first page are no longer cut off.
- d5fe9e5: Keep the full vertical offset of a table anchored to text. This prevents small position errors from accumulating across successive tables.
- de2efa2: A text frame positioned relative to its anchor paragraph measures its vertical offset from the top of that paragraph, above its space before, and the paragraph keeps its space before below a full-width frame.
- d5fe9e5: Keep text clear of a fixed-width frame when the frame moves with its anchor to another page.
- 10af290: Extend text-face-first glyph fallback beyond Basic Latin and Latin-1 to cover Latin Extended, spacing modifiers, combining diacritical marks, Greek and Cyrillic prose letters, typographic spaces, curly quotes, dashes, ellipsis, Euro, and plain trademark. Previously, Noto Sans Symbols 2 and Noto Sans Math intercepted these characters when a run's font lacked them, producing sans-serif letters, straight-tick quotes, and detached combining accents. Symbols, mathematical operators, Greek math variants, and joining scripts keep their fallback order.
- de2efa2: A line with multiple line spacing stays above a top-and-bottom wrapped object below it when only the extra line spacing reaches the object.
- 5d695f2: With TrackMineOnly, deleting or replacing your own pending inserted text in one paragraph through the editing API, such as a range that a tracked write returned, now revises that insertion as typing does: the words leave rather than being struck, and the new text joins your insertion. Typing over your own pending insertion that holds an equation also places the new text where the insertion was.
- 3389f12: With `TrackMineOnly`, `Paragraph.delete()`, `Range.delete()`, and `Range.insertText(text, 'Replace')` across paragraphs now propose the removal of an inline content control that the deletion holds whole, so accept removes the control with its paragraph and reject restores it. A control that the deletion can't remove whole, such as a locked, empty, or too deeply nested control, still refuses with `NotSupported`. Fixes #2784
- d4c59e3: Refused tracked and range edits report a `debugInfo.innerError.code` that names the cause, and the editor explains them in a sentence. A tracked deletion of a locked content control that holds a tracked change, and a plain replacement inside a tracked deletion, now fail with `NotImplemented` and `edit.revision-unsupported` instead of `GeneralException` or `InvalidArgument`.
- d5fe9e5: Keep floating tables together when preceding content moves their anchors to the next page.
- Updated dependencies: @docx-editor.dev/i18n@2.45.0

## 2.44.0

### Minor Changes

- 884a521: Dragging a column border or the right table edge in an autofit table starts from the displayed column widths and keeps the table autofit. The other columns keep their widths. The `commitTableColumnDividerResize` and `commitTableRightEdgeResize` commands, and their store operations, take optional `layoutWidthsTwips` for this. Fixes #2621
- 1de85e2: Characters that you type at the same place as another participant keep the order in which you typed them. Hosts can pass `flushPendingInput: true` to `surface.setSelection()` to place the caret after pending typing commits. Fixes #2673
- aa4e8c9: The context menu "Copy formatting" row now arms the format painter for one application, so the next selection receives the formatting, and Escape disarms it. The `copyFormatting` command accepts `arm: true` for the same behavior; without it, the command and the keyboard shortcut only copy. Fixes #2318
- fe8ec6f: Cutting all the text inside an unlocked text content control now removes the control too. A block control leaves an empty paragraph in its place, and an `sdtLocked` control stays, emptied. Fixes #2428.
- bf80f6c: Backspace over selected table cells deletes whole selected rows or columns at once, and for any other block of cells opens a Delete cells dialog that deletes the rows or the columns that the block spans. React and Vue include the dialog as `DocxEditor.DeleteCellsDialog` and the `deleteCells` popup, and `setDeleteCellsChrome` registers a custom one. Fixes #2456
- 04171fe: The Delete cells dialog offers Shift cells left (the default) and Shift cells up beside the row and column deletions, and shows an option it cannot run as disabled, with the reason. The new `deleteCells` command runs the same shifts from code as one undo step. Fixes #2495
- 987e488: Delete at the end of a paragraph that a table follows now joins the paragraph's text into the table's first cell, and removes an empty paragraph. A section break on that paragraph goes with it. When the paragraph sits between two tables, the two tables become one table that keeps the columns of both, unless they use different table styles. Fixes #2425.
- 22ced16: The `document.open` diagnostic reports `firstPageMs`, the time from the start of an open to the first paint of a laid-out page. For a large document this is much earlier than `durationMs`, which ends when the whole document is laid out. Fixes #2580
- 2ebb092: Drag selected text in the main document text to move it, or hold Option or Alt to copy it. A move is one undo step and is tracked in suggesting mode, and the drop caret shows where the text lands or why the drop is refused. Dropped HTML from other applications keeps its formatting. Fixes #2615
- 2f4744e: An edit-mode document update from `replaceDocument` or `applyUpdate` keeps the scroll position when the editor has focus. `PaginatedSurface.setSelection` accepts `{ preventScroll: true }` to set the selection without scrolling to the caret. Fixes #2398
- 1ac8234: An equation's element and the inline or block content-control boundary around it hold every painted part, including fraction parts and italic overhang, so frames drawn around an equation do not cut its glyphs. Equation layout records expose this extent as `paintBox`. Fixes #2519
- 2b53221: A highlight over a selection that contains an equation now highlights the equation too, and the selection shows a band over the equation. Equation expressions report the highlight of a structure's control characters as `controlHighlight`.
- 9465ed7: An editor without a `fonts` option now prints a console error when a document opens, so apps that omit fonts see a new error. Pass `fonts: []` to use no font files on purpose. The new `font.installed` diagnostic and `installedFontFamilies` snapshot field report families that the reader's computer supplies.
- 0754509: A face that a font source declares but fails to load now falls back instead of using another weight or style of its family, so regular text no longer measures, paints, or exports in the bold face. `onFontError` reports each failed face once per load, and the failure records of `packagedFonts()` and `googleFonts()` name the failed face in a new `request` field. Fixes #2598
- 744c5b4: The Find pane has a Replace field with Replace and Replace all, which Ctrl+H (Cmd+Shift+H on macOS) opens. Replacements are tracked in suggesting mode. `DocumentSearch`, `useDocumentSearch()`, and the Vue composable add `replace()` and `replaceAll()`. Fixes #2627
- 146128a: Latin letters typed right after or inside right-to-left text now go in a run without `w:rtl` and `w:cs`, so they keep the regular font, size, and direction. The run keeps its other formatting. Fixes #2426.
- 2e04b11: The `Toolbar` `tableContext` prop accepts `selectedRows` and `selectedColumns`, so the table "More" menu reads "Delete rows" and "Delete columns" when the selection covers several rows or columns. Fixes #2367
- 6b09686: The link panel says why it refuses a target: an empty target, a `#` without a valid bookmark name, or an address without an allowed scheme. `hyperlinkTargetProblem()` and the popup state's `errorReason` give the same reason to custom chrome. Fixes #2427.
- ec690a1: Add the `restartListNumbering` and `continueListNumbering` commands, with Restart at 1 and Continue numbering rows in the context menu of a numbered list item. `restartListNumbering` also takes a `startAt` value that sets the number of the item.
- 81263ba: With `localFonts: 'read'`, the font notice offers an Allow font access button while the reader can still grant the `local-fonts` permission, so the editor can measure installed fonts from their files. Hosts can hide the button with `fontAccessButton: false`, render their own with the new font notice context fields, or call `editor.requestLocalFontAccess()` from a click, and `snapshot().localFontAccess` reports the permission state. In `'read'` mode, a custom font notice can now render with an empty `fonts` list when it offers access for installed families; set `fontAccessButton: false` to keep it to substituted families.
- f560ec3: Add the `localFonts` option and prop, which controls whether the editor uses fonts installed on the reader's computer: `'detect'` (default), `'off'`, or `'read'`. Use `setLocalFonts()` to change it in place, and `localFontAccess()` to read the `local-fonts` permission that `'read'` uses; the editor never asks for that permission.
- 28ff0f1: At the first or last row of a table, the row-move keys and the `moveRow` command move the rows out of the table, past the next paragraph or content control, as a new table or into the table beyond it. Fixes #2397
- 219ac89: Move table rows and columns with the `moveRow` and `moveColumn` commands, Alt+Shift+Up and Alt+Shift+Down (Control+Shift+Up and Control+Shift+Down on macOS), a row grip you drag or press, toolbar slots, and context menu rows. In suggesting mode a row move is proposed as an inserted row and a deleted copy. Fixes #2313
- 1c25606: Documents with many sections, each with its own headers and footers, now open: a package can hold up to 10,000 XML parts and 50,000 relationships by default. A new `limits` option on `createDocxEditor`, and a `limits` prop on the React and Vue editors, sets the package budgets for the documents the editor opens, and a `replaceDocument` or refresh refusal over a budget reports the same `openFailure` code as a load. Fixes #2577
- 2e22c54: A package read now refuses a compound file with `legacy-binary-format` or `password-protected` instead of `inflate-error`, and the editor shows a message for a legacy `.doc` or a password-protected `.docx`. Packages with `\` entry names or percent-encoded relationship targets now open, a name that is percent-encoded twice is refused, and the editor opens a zero-byte document as a blank document. Fixes #2714 Fixes #2715
- 0df4cc6: Documents open with unreadable custom XML data or file properties, and save preserves those parts. Check the `document.open` diagnostic for `unreadParts` to identify them. Fixes #2575
- 61f8349: The page break command puts the break in a paragraph of its own between the text before and after the caret, and in a table cell it splits the table before the current row. Fixes #2403
- d8dc769: The context menu has an Insert page break row. Fixes #2317
- 495f15a: Add the `setPageNumbering` command and a Page numbers dialog that set the page number format and the first page number of a section. The Insert menu also gets Header, Footer, and Page numbers items. Fixes #2629
- ca07e0b: With formatting marks shown, a small square in the margin marks a paragraph that has "Page break before", "Keep with next", or "Keep lines together", with an accessible name that lists them. The context menu has a new `ContextMenu.Paragraph` row, and the Format menu row is now named "Paragraph…". Fixes #2614
- 55233d0: Ctrl+Up goes to the start of the paragraph, then to the previous paragraph, and Ctrl+Down goes to the next paragraph. Alt+Up and Alt+Down (Option on macOS) go to the start or end of the paragraph, and Shift extends the selection. Ctrl+Home and Ctrl+End, and Cmd+Up and Cmd+Down on macOS, still go to the start or end of the document. `NavigationCommand` adds `paragraphStart`, `nextParagraphStart`, and `paragraphEnd`. Fixes #2636
- 741baeb: Cells copied by a drag and pasted over the cells of selected rows replace the cell contents and keep the target cell properties, such as fill and width. Rows copied as rows and pasted over rows selected as rows still go above them. Fixes #2751
- ab8e03d: Pasting a table over whole selected table rows now inserts the pasted rows above the first selected row, in the same table, and the pasted table's properties apply. A table with a different table style splits the selected table instead, and suggesting mode proposes the pasted rows as insertions. Fixes #2479.
- 32096e4: Use `describeDocumentRejection` to explain why a package failed to open. PDF export, Markdown export, and document comparison identify the limit that stopped processing. Fixes #2692 and #2695
- 5bca7f2: The editor fires a `refusal` event when it refuses a reader's key, paste, or command, and announces the translated reason to assistive technology. The packaged React and Vue editors show the reason in a short notice that `refusalNotice` configures. Fixes #2505
- 929a3c6: Add a "Repeat as header row" command to the table context menu. It turns the selected top rows into header rows that repeat on each page, or turns them back into body rows. The `toggleHeaderRow` editor command and the `table.headerRow` chrome slot provide the same action. Fixes #2626
- 7ca7168: Delete a section break with Delete in front of it or from the context menu, and change a break between next page and continuous; the joined content takes the next section's page setup and headers. Backspace after a break keeps it, the `snapshot().sectionBreak` field reports the break at the selection, and the editor API reads and writes `PageSetup.sectionStart`. Fixes #2319
- 6c80120: Add a Set numbering value dialog to the context menu of a numbered list item, which restarts the list at a number or continues the previous list. `continueListNumbering` takes an optional `startAt` value, and out-of-range values are refused with `invalidArgs`. Fixes #2628
- 3407766: The paragraph style list shows the default style and the document's quick styles first, in their priority order. It hides hidden and semi-hidden styles that the selection does not use. `Editor.getDocumentStyles()` reports `quickStyle`, `uiPriority`, `semiHidden`, and `hidden` for each style. Fixes #2638
- 40610ff: Table columns get a hover pill on their top border with a grip that reorders the column by drag or the keyboard, an options menu, and an insert button. Row controls become a matching vertical pill with an options menu, and the table grip moves to the table's top-right corner. Fixes #2602
- 51c438e: The table context menu reads "Delete rows" and "Delete columns" when the selection covers several rows or columns. `snapshot().table` adds `selectedRows` and `selectedColumns`, which count the rows and columns those commands delete. Fixes #2322
- cc52e4f: The row pill of a table is horizontal and sits outside the table edge, and each row and column pill has one grip that drags to move and opens its menu on a press. The row, column, and table grip menus are customizable with `DocxEditor.TableMenu`, the `popups.tableMenu` entry, and the `useTableMenu` hook in React and Vue, or with `setTableMenuChrome` on the editor.
- 2d927ab: The table context menu has a Select submenu with Select cell, Select column, Select row, and Select entire table. The `selectTableRegion` command now selects a `cell`, `row`, or `column` region, and the new `ContextMenu.SelectCell`, `SelectColumn`, `SelectRow`, and `SelectSubmenu` parts let hosts place these rows. Fixes #2493
- 469d6c7: A right-click anywhere on a table of contents, including its heading and closing line, offers the refresh rows, and the Insert menu adds Refresh table of contents. The `insertToc` command refuses with `unsupported` while the document has a table of contents built from headings or entry fields. Fixes #2610
- ab8a602: `DocxEditor.Toolbar` shows a short status with the full reason while the editor refuses edits at the selection, so a disabled toolbar says why in any layout. Set the `writeLockStatus` prop to `false` to hide it, or place `DocxEditor.Toolbar.WriteLockStatus` yourself. The packaged editor shows the reason once, in its notice or in the toolbar. Fixes #2613
- cfaf34b: Add the `updateFields` command, the Update field and Update all fields context menu rows, and F9 to update stale REF, NOTEREF, and PAGEREF results as one undo step. A document that sets `w:updateFields` or marks a field dirty shows a notice that offers the update, and the editor never updates fields on open. Fixes #2611
- a5a576c: A variable font file now measures, paints, and exports to PDF at the weight of each font source, so the caret and line breaks match the painted text. A face whose shaping rules are only in `morx`, `kerx`, or `trak` tables, or that has an axis the browser sets from the text size or style, is measured by the browser that paints it and reported with the new `browserMeasuredFace` font notice (`font.browser-measured`). Fixes #2588
- 2641909: `snapshot().writeLock` reports why the editor refuses edits at the selection, with a stable code, and the editor announces each new state to assistive technology. The packaged React and Vue editors show it in a notice that `writeLockNotice` configures, and refused writes into data-bound content explain themselves. Fixes #2315

### Patch Changes

- f584060: Arabic text that draws in a glyph fallback face now paints in the same face that layout measured, so its letters join and the line keeps its laid-out width. Fixes #2635
- 917be65: The editor paints a format over a long document sooner. The font request after an edit waits for the next paint, and the write-lock announcement no longer finishes the background layout pass.
- b05ae2d: The between border of a paragraph border group sits below the space after, with its spacing above and below the rule, and opens the next page when the group breaks across pages. A footnote paragraph split across pages keeps its shading through the space after. Fixes #2730, fixes #2731
- c848d85: Deleting or typing over all the text inside a block content control keeps the control. Backspace and Delete leave its first and last paragraph empty, ready to type into, and an `sdtLocked` control no longer refuses the edit. Fixes #2399
- 16e97dc: A saved document body keeps one final section properties element (`w:sectPr`) as its last child when collaborators add it at the same time, for example when two people remove the same last section break. Fixes #2573
- 06c578c: Selected table cells show an edge in the accent color over a lighter tint, so they no longer look like cells with a light blue fill, and no caret shows while cells are selected. After Delete rows, the caret moves to the row that takes the deleted rows' place. Fixes #2637
- 96bcbcb: In a collaboration session, removing a header or footer that no other section uses removes its part, relationships, and content-type override for every collaborator. A collaborator who was editing that header or footer returns to the body. Fixes #2387
- 921f29d: In a collaboration session, text typed in a paragraph that another participant joins into the paragraph before it stays after the character it was typed after. Fixes #2378
- 7d277c8: In a collaboration session, a save refreshes stale `PAGEREF`, `REF`, and `NOTEREF` results the same way as outside a session, so the saved file, every participant, and a participant who joins later show the same result. Fixes #2450
- bd9a3a2: Delete or type over a selection of a whole long document without a long freeze, most of all in a collaboration session. Fixes #2599
- 879b9c3: In a collaboration session, text typed after inserting a table, a row, or a column goes into the new cell instead of being lost. Typing at a caret whose paragraph no longer exists is refused with a reason. Fixes #2435
- f5d69ea: A column move that a merged cell blocks now says so, instead of saying that the columns are already at the table edge. Fixes #2596
- 98adba7: In a collaboration session, undo of the comment or resolve that created a comments part no longer removes the comments that other participants added to that part later.
- 869a1d7: Each new comment writes its own thread record to `word/commentsExtended.xml`, so a comment added on the exact range of an existing comment starts its own thread instead of reading back as a reply, in the editor and after save and reopen. A reply keeps its markup beside its own thread, so other DOCX applications also keep a later comment on the same range separate. Fixes #2518
- 917be65: A click or right-click on the caret after a page break that ends a section now keeps the caret after the break, so a context-menu paste lands on the next page instead of before the break.
- 9194daa: Typing in a long document with a continuous section break is faster. An edit now keeps the unchanged pages, so the editor no longer rebuilds per-page data for the whole document on each keystroke. Fixes #2586
- 22ced16: Long documents with a continuous section break near the top no longer freeze on zoom or on an edit near the top. The editor shows the first pages and lays out the rest in the background, as it does for other section breaks. Fixes #2579
- 08fdee4: Deleting a block content control with its content no longer leaves a table cell, header, footer, or note without a paragraph. The removed control leaves an empty paragraph in its place.
- 8482472: Copying a block of table cells puts a table of those cells on the clipboard, with their borders, shading, widths, and row heights. Fixes #2489
- 2d2721d: Copying a large selection no longer blocks the page while the editor builds the rich clipboard format. The copy writes plain text at once and adds the formatted copy when it is ready; a paste before then gets the plain text. Fixes #2633
- bf80f6c: A text selection from inside one table cell into another cell, from Shift+Arrow keys, Shift+click, `setSelection`, or undo, selects the rectangle of cells between them, as a drag does. Delete and Cut clear those cells and keep the rows. Fixes #2456
- 89e3e49: `customFonts()` now downloads only the faces that the document's text uses, and downloads other faces when text starts to use them. Every configured family still appears in the font picker before any download. Fixes #2740
- 917be65: Concurrent replacements at the start of a paragraph follow its remaining text through a table move or paragraph join.
- ef93ee4: Moving a table by cut and paste keeps peer typing attached to the copied characters. Only the first matching paste in the editor that made the cut moves those edits.
- 03fb634: Saving leaves out a table with no rows, such as one that two collaborators empty by deleting its last rows at the same time. Fixes #2441
- fc96850: An empty table of contents now shows the note "Table of contents is empty." and its label tab with Refresh. A dirty table of contents asks for a field update, and Update fields rebuilds it in the same undo step. Fixes #2718
- a2b84d7: The editor engine no longer bundles every translation catalogue, so an app that uses only English ships less JavaScript before the editor opens. A `locale` setting still gives the translated table of contents title.
- bb4fc6a: A font face that fails to load now measures and paints in the fallback face of its family's class when a font source supplies that face, so the editor and PDF export break those lines in the same places. In both, a face that would use the failed face, such as regular italic, draws in the same fallback face, and the other faces keep the family's own files. Fixes #2662
- 21aefee: Bold and italic text that a fallback face draws, such as Hebrew in a face without Hebrew letters, uses the fallback family's bold or italic face when one is available, and synthesized bold no longer widens those glyphs a second time.
- 4425882: Pressing Enter or Shift+Enter in the Find box goes to the next or previous match and keeps focus in the box. Before, the second Enter replaced the selected match with a paragraph break. Fixes #2620
- bc773a0: The Replace toggle in the Find pane stays inside a narrow pane. It moves to the next line instead of past the pane's edge.
- 883d0b3: Turning on Different first page or Different odd and even pages while you edit a header or footer moves the editor into the header or footer that the page now shows, and creates it when it is missing. Turning the option off moves the editor back to the default header or footer, and one undo restores the previous state. Fixes #2512
- 5bdab1d: The editor logs one console warning in the browser when a document's text uses fonts that have no font file, and links to the recommended font setup. It also reports a `font.failed` diagnostic with the `font.missing` code for such a document, also when no font source is configured, and a host that listens for diagnostics gets no console warning.
- 917be65: A right-click in an open header or footer now moves the caret to the pointer, and the context menu offers Update field on a PAGE, NUMPAGES, or SECTIONPAGES field. The update keeps each page's number, adds no undo step, and keeps the caret on the clicked page.
- e2bd14a: A format change over a long selection now commits faster, and undo and redo of a format change lay out only the pages on screen before the rest. Fixes #2632
- 4f242d0: The header and footer Options menu opens above its button when it does not fit below and fits above, so every row stays visible for a footer near the bottom of the window. Fixes #2510
- 67e6107: The header and footer Options menu takes keyboard focus when it opens. The arrow keys, Home, and End move between its rows, Enter toggles a checkbox row, and Tab closes the menu without typing into the header or footer. Fixes #2501
- 9362a88: An editor without a canvas now lists the document font families that have no font file in `snapshot().fontSubstitutions`, so a host can read them when a `font.missing` diagnostic arrives. Such an editor also shows the font notice for those families. Fixes #2745
- 1945e31: Hex color fields and their messages show `#` before the digits in right-to-left interface languages. Fixes #2434
- 55a1fa1: The view stays on the page that you edit after Link to previous, Unlink, or opening an inherited header or footer. Unlink keeps the caret in place, and undo or redo of these changes keeps the header or footer of that section open.
- f0a6757: Creating the first header, footer, or watermark in a collaboration room no longer stops the session when the main document part does not declare the relationships namespace, and an undo of that change keeps the namespace that other references use. Fixes #2523
- 2a489ff: A `change` listener that throws no longer types buffered keys twice or drops the Enter or command that follows them, and other participants still receive the edit. Errors from document change or fit-zoom selection listeners no longer prevent further edits after a peer update. Fixes #2683
- a6ee5ae: When the host page finishes loading a font that the document uses and the editor has no font file for, the editor lays out the document again, so line and page breaks follow the loaded font.
- df1510d: `can({ type: 'insertHyperlink' })` now refuses an empty bookmark name, a relative or blank address, a scheme outside the allowlist, and empty or invalid link text, with the same reason that `exec()` returns. Fixes #2357
- fbc1021: Text composed with an input method at the end of a horizontally scaled run stays visible before an inline picture: the picture moves aside while the text is composed. Fixes #2470
- be49a92: New table rows and columns take the run formatting of the first character in each source cell, so text typed or written into them matches the row or column they come from. An empty source cell gives its own paragraph mark formatting, and a first character in a link, field, or note reference gives none. Fixes #2312
- ebb8851: Justified lines with an inline picture can now compress their spaces to keep one more word. The spaces next to the picture, and the spaces before the first character of a line, keep their full width when a line compresses.
- e5029ac: When another participant changes the document, the line you are reading stays in place in the view, and the view never stays past the end of a shorter document. Fixes #2484
- 64258a1: You can move a whole table with the keyboard. Press Up or Down while the table select handle has focus, or press the row-move keys while the whole table is selected. Each move passes one paragraph or table and is one undo step. The table can enter a block-level content control and stop between its paragraphs, by key or by drag, and a locked control stops it. At the top or the bottom of its story, the key says why the table stays. Fixes #2354
- 9fbdff7: Justified lines in documents with compatibility mode 14 or earlier stretch a no-break space that stands in its own run, as they stretch an ordinary space.
- f849275: Turning a list off with the bullet or numbering button takes the paragraph out of the List Paragraph style that the button added, so the list indent and spacing go too. Fixes #2609
- 5363f9b: The bullet and numbered list commands now continue a nearby list of the same kind: the item directly below, or an earlier list the command created, across plain paragraphs, tables, and breaks. A numbered item after one plain paragraph shows the next number instead of restarting at 1. Fixes #2564
- 65e61f9: The bullet and numbered list commands now rewrite a paragraph's own indent, so the list level indent applies. A first line at the margin or at the level's marker position takes the level indent, and any other first line keeps its position. Fixes #2560
- c3e3c9c: Use `can()` to disable commands that `exec()` refuses in locked or data-bound content controls. Both methods also refuse `removeHyperlink` when the caret has no link. Fixes #2321
- ad1f2cf: Typing or pasting over the whole content of a `contentLocked` content control now replaces the control with the new text, and an unlocked control around it stays. Backspace and Delete over a locked control that fills an unlocked control keep the unlocked control, emptied. Fixes #2402
- 00c63b4: Backspace, Delete, and Cut now remove a `contentLocked` content control with the other selected text when the selection holds the whole control, also when the selection stops at one end of an inline control. A block-level `contentLocked` control now goes whole when the selection covers all of its paragraphs; a table cell or an unlocked control that it fills keeps an empty paragraph. Fixes #2344
- 3bc4cf2: Apply a document refresh update with `mode: 'edit'` faster on long documents. An update without change locations no longer lays out every page before it returns. Fixes #2325
- 4b900b3: Internal editor modules move out of the surface module. Behavior does not change.
- 2b65701: Source comments, test names, and a few error and status messages describe the expected document behavior directly. Runtime behavior does not change.
- 82eb5db: New table rows write only the paragraph mark in cells that nobody types in, and the first text in a paragraph that holds only its mark takes the mark's run formatting. Fixes #2421
- 917be65: A double click on the text of a closed footnote or endnote now opens the note and selects the word, and a right-click on a field in that text offers Update field. Undo in an open header, footer, or note brings the change into view, and undo of a closed header edit from the body keeps the caret and the view in place.
- fd0cd71: A large document shows its first page sooner. The editor asks for the fonts of the first pages before the first paint, and asks for the fonts of later pages before it lays those pages out. Layout cache keys also hash less text per paragraph. Fixes #2590
- eb66a9c: Table cell edges that face an empty grid area, beside skipped grid columns in the row above or below, now show the table's top or bottom border. Fixes #2475.
- 40bc4fb: A refresh update, an undo on a shared store, or a collaborator's edit no longer runs its layout pass inside the task that applies it. While that pass is pending, `snapshot()`, `can()`, `isActive()`, and `getSelectedTable()` answer from the last finished layout, and the editor notifies again when the pass publishes. Fixes #2392
- 02b5fc4: A page reference field shows its stored result again after you undo a field update, and redo shows the updated page number.
- 917be65: Undo restores the previous page reference for participants who joined after the update. Paragraph change events identify the participant who performed the undo or redo.
- d147fb3: Undo and redo share one internal path. Their behavior does not change.
- 30f21ec: The format painter copies character formatting only from a caret or a part of a paragraph, so a word you paint in a list item keeps its numbering. A caret in an empty paragraph, or a selection of a whole paragraph, still copies paragraph formatting. Fixes #2608
- 1b91835: An armed format painter applies once to the final selection of a pointer gesture: a triple-click paints the whole paragraph, and a double-click paints the word. Fixes #2607
- 54f4e0f: A format painter click or a format command that changes nothing in the document no longer adds an undo step, so Undo stays disabled until an edit lands.
- 6a6235a: Boxed paragraphs whose box edges match now share one box when one of them has a hanging indent. Paragraph shading fills the space between paragraphs with the same fill, and stops short of a left rule that has no right rule. Fixes #2726
- e1097ea: The toolbar's paragraph values, such as alignment, style, spacing, indent, and direction, now skip the table of contents paragraphs that paragraph formats leave unchanged, so Center shows as pressed after Select All and Center. Removing a tab stop over a selection that includes a table of contents is now refused before the write. Fixes #2566
- 3b9d5e0: Pasting text over several selected table cells puts the text into every selected cell. Text with line breaks and tabs fills the cells as a grid, one line per row and one tab-separated value per column. Formatted text keeps its formatting in each cell, one pasted paragraph per row, and a pasted table fills each cell with the content and formatting of its source cell. Fixes #2454.
- bda4106: In a collaboration session, an undo no longer removes a header or footer that another participant typed in since it was created or unlinked, and says why. A table cell selection keeps the cells that are left after another participant deletes rows or columns. Fixes #2490. Fixes #2491
- 6f15344: Loading the same document again shows its picture bullets at once, like its other pictures, instead of a pending marker for one layout pass. Fixes #2383
- a392ce6: Loading the same document again, as a host does after each server update, shows its pictures at once instead of a loading placeholder. The editor keeps decoded pictures for its lifetime, keyed by their content, and reuses their image URLs across loads. Fixes #2324
- 4d69d03: An absolute position tab (`w:ptab`) at the current position takes no advance, and one whose position the text has passed moves the following text to that position on the next line.
- 2254af0: Backspace, Delete, and Cut over a selection that starts inside a paragraph keep the first and last paragraphs apart, each with its own formatting. A selection from the start of a paragraph removes the covered paragraphs, so the last paragraph keeps its formatting. Fixes #2400
- 7482736: A collaboration document port now refuses a remote package that holds one node id twice, instead of publishing it. Fixes #2372
- f2e52ab: A collaborator's edit no longer scrolls your view to your caret. Fixes #2623
- d92d202: `Range.insertText(text, 'Replace')` across paragraphs gives the new text the run properties of the first replaced character, as a replacement inside one paragraph does. Fixes #2606
- 9e4a499: `replaceDocument` and edit-mode document refreshes report `changed: false` and add no undo step when the file holds the open document in another XML form, such as the editor's own saved file. Fixes #2447
- 5b50143: Text typed, composed, or pasted as plain text over a selection keeps the font, size, and other run formatting of the first character it replaces, also when the selection covers the whole paragraph. Fixes #2311
- 4e390ce: Joining a collaboration room with a long document blocks the page for less time, and moving a table row while another participant is in the room responds faster. Fixes #2634
- e9f0cf4: In suggesting mode, table rows that hold other tracked changes or block content controls now move as a tracked move. Another author's insertions stay pending where the rows were and are accepted when the move is rejected, tracked deletions are dropped, rows with your own insertion move as inserted and deleted rows, and rows with a content-locked control move with an untracked destination. Changing the author of a moved content control now updates its move markers. Fixes #2476. Fixes #2477.
- bcd2ff2: Row moves keep repeating header rows at the top of their table: body rows stay below them, and header rows move only among themselves. A row that moves down into a table with header rows lands below them, and moving it up again takes it back out past them. Fixes #2600
- 94bb1c0: Saving no longer adds an undo step when it refreshes stale REF and PAGEREF field results, so the first undo after a save reverses the last edit. Fixes #2498
- cab1934: Removing a section break, or replacing the body's blocks, also removes the header and footer parts that only the removed sections used, with their relationships, content types, and the pictures, charts, and embedded objects that only those parts used. Parts that another section or the body uses stay, and a collaborator who edits a removed header or footer returns to the body. Fixes #2369
- bf3fff3: Removing a section break keeps the headers and footers that the following section inherited from the removed section. Fixes #2572
- 58a6bb0: Select All, formatting, and undo over a long document respond without a multi-second pause. The toolbar no longer reads every content control again for each selected paragraph.
- a6f4daf: The selection highlight covers only the story you edit. Select All in the body does not highlight header, footer, or note text, and a selection in a note does not highlight body text. A table of contents in the selection shows as selected, and Select All in a header or footer that starts with an anchored picture shows its highlight. Fixes #2534
- c016890: Select all in a long document paints the selection highlight only on the pages on screen, so it no longer slows down selection and formatting. Fixes #2631
- fa2abf9: `setAlignment` refuses a missing or unknown `align` value instead of saving an empty `w:jc`, and `can()` reports the same refusal. `can()` also refuses an unknown chart type for `insertChart` and `setChartType`. Fixes #2320
- bb12d36: Reorganize the editor entry point while preserving existing imports.
- 917be65: Formatting or undoing a change across a whole shared document takes less time on the editor that makes it and on each editor that receives it.
- 4c98a69: A header or footer that one participant creates in a collaboration session now saves the same paragraph identity attributes (`w14:paraId` and `w14:textId`) on every replica, as body paragraphs do. Fixes #2511
- 582300b: A footnote or endnote that one participant adds in a collaboration session now saves the same paragraph identity attributes (`w14:paraId` and `w14:textId`) on every replica, including the separator paragraphs of a new notes part. Fixes #2525
- e356c43: The notice for a caret in a table of contents is shorter: "The table of contents can't be edited."
- b95e304: A table of contents written as a simple field (`w:fldSimple`) is detected, read-only, and refreshable. A refresh rewrites it as a complex field that holds one paragraph per entry. Fixes #2316
- e8aec1d: Tables with cell spacing place cells that state their own borders by those borders, so narrow cells keep their full text width.
- b0b6f83: A formatting command over a whole long document, such as tracked Bold after Select All, applies its run changes faster: each change now costs the depth of the document tree, not the number of paragraphs in the body. Fixes #2377
- a868ace: Dragging across the rows of a table in a header, footer, or note selects the cells under the pointer. Fixes #2460.
- fe4d3a8: Up and Down Arrow in tables inside headers, footers, footnotes, and endnotes move the caret to the cell above or below, as in body tables. Fixes #2380
- 6b09672: Open Strict conformance DOCX documents, which were refused as not being DOCX files. The editor reads their identifiers, percentage values, and unit-suffixed measures, and saves them as Transitional documents. Fixes #2576
- 8aa5ca4: In suggesting mode, a table row move now saves as a tracked move, with moved paragraph marks and run content in the rows and one named move range for each side, instead of an inserted row and a deleted copy. Moving the arrived rows again moves the proposal. Fixes #2463.
- e51718a: Text with tab characters, pasted over selected table cells with or without formatting, now fills one part per cell, as other DOCX applications do. Copied cells that are not whole rows now overwrite a selection of whole rows instead of adding rows, and a copy that ends at the start of the next paragraph no longer clears the last selected row. Fixes #2727
- 11dd226: Backspace at the start of a table cell, or at the start of the paragraph after a table, no longer moves the caret into the previous cell. Fixes #2439.
- 15532f4: Place the table column pill above the table's top border, so it leaves header cell text clear.
- bedc3a8: A block-level content control around a table now draws its frame around an equation in a table cell that paints past the table.
- 17fc7a1: Deleting a table row or column no longer fails when the cell that receives the caret starts with a block-level content control or a nested table. Fixes #2414
- 917be65: A row dragged to the bottom of a page now drops below the last row there, and the column grip of a table continued below a page header table now moves its column. Rows pasted into a table of the other visual direction now join that table and take its direction.
- 6315fae: A small hand movement on the table select handle no longer moves the table. A drag starts after 8 px, and the drop line follows the table's top-left corner instead of the pointer. Fixes #2314
- 4efe78a: The row and column hover controls of a table no longer show a one-click delete button. To delete a row or a column, use the context menu or the delete commands. Fixes #2601
- 46e85e8: A table hover control that the editor would refuse now shows as unavailable, with the reason as its tooltip and accessible description. A refused edit from a hover control, a border drag, or the table handle now sets `snapshot().lastRejection` and is announced in the reader's language. Fixes #2352
- 017bc1d: Allow inserting table rows and columns beside cells that hold a locked content control, while still refusing inserts inside a content-locked control wrapping the table and refusing deletes of rows or columns with protected controls.
- 01daaf8: A refused table action from a row or column grip, a table control, or a table key now shows its reason in the refusal notice, such as a row move that would split merged cells. The reason is still announced once to screen readers.
- 0e17a7d: Show one set of row controls beside the hovered table row: a grip and an insert button in a single bar against the table edge. Tooltips open away from the table.
- 24341b3: Copied whole table rows pasted at a caret in a table cell now go above the caret's row in the same table, with their own row and cell properties, instead of a nested table. A cut of whole table rows now removes the rows, as Delete row does, so cut and paste move rows. Fixes #2539. Fixes #2540.
- c4c15c5: Row and column inserts and deletes now work in a table that holds a locked content control, away from that control. An edit that the lock does not allow is refused with code `locked` and a translated reason. Fixes #2413
- a6f3caf: Up and Down Arrow in a table move the caret to the cell above or below the caret, leave the table past its first or last row, and enter a table in the cell under the caret. Fixes #2347
- 82960de: A text drag that moves or copies selected text now commits one write and lays out the document once, without an HTML round trip. In a collaboration session, a move still makes two writes. Fixes #2743
- 917be65: Show a prohibited cursor over locations that cannot accept selected text. Show the reason when you release the pointer.
- d9073ae: A text drag of whole words keeps one space between words at the source and at the drop point. A selection that holds its own spaces, or part of a word, moves exactly as selected.
- 917be65: A right-click on a field in a body text box now opens the box with the caret at the field, so the context menu offers Update field. A right-click on a field in a footnote or endnote now does the same while a text box is open.
- 917be65: Update field, F9, and Update all fields now write the REF and PAGEREF results of fields in body text boxes, as one undo step.
- c09d441: You can edit tables inside text boxes: type in cells, move between cells with Tab, Shift+Tab, Up, and Down, and insert or delete rows and columns. A right-click in a text box now moves the caret to the clicked text. Fixes #2423
- 5e2dcc6: LISTNUM numbering, SYMBOL field fonts, page-field detection in headers and footers, and export fonts now treat the fields in the first entry of a table of contents like the fields in later entries. Fixes #2496
- 1f1636f: The first row of a table of contents now has a PAGEREF field like every other row: its page number follows the document, takes the save refresh, and is listed in `body.fields`. Fixes #2465
- 9ad7c53: The table of contents label tab shows while the caret is in the heading inside its content control, and the heading stays editable. Fixes #2722
- 386f026: When a table of contents starts below other content on its page, its label tab shows beside the page, level with the first line, so it no longer covers the text above the table of contents. When the window has no room beside the page, or other interface elements cover that place, the tab shows above the table of contents as before. The Refresh button tooltip shows the full command name in the interface language.
- 3504719: While the caret is in a table of contents, a label tab names the region and offers a Refresh button that runs the same refresh as the context menu. Fixes #2538
- 0872caf: A table of contents refresh is one undo step, also when new rows move the headings and the page numbers take more than one pass. In suggesting mode, `refreshToc` is refused with a reason instead of writing untracked rows. Fixes #2548
- 1796d5e: The caret moves into table of contents rows with a click, a right-click, the arrow keys, or a drag, so the context menu acts on the row under the pointer. The rows stay read-only, the margin comment button hides there, and Ctrl+click or Cmd+click goes to the entry's heading. Fixes #2533
- bc51f47: Selection changes that include a whole table of contents no longer slow down in long documents. Fixes #2630
- 415d1b5: The table of contents tab shows beside the page when the header reaches into the space above the table, so it no longer covers the header.
- 85c09f1: The table of contents tab shows on top of the table where it starts, not beside the page, and a page the table continues to shows no tab.
- 2e5d42a: Character formatting toggles such as Bold and Italic, and the toolbar's character formatting values, now read only the text a format changes. Over a selection that includes a table of contents, a refreshed one included, or an absolute position tab, the first press formats the other text and shows as on, and the second press clears it. Fixes #2561
- d199153: The toolbar shows the correct state after a format over a whole long document. When the pages after the screen finish layout in the background, the editor notifies again, so `snapshot()`, `isActive()`, and the toolbar buttons describe the formatted text. Fixes #2565
- 56f6de5: The review queue and the revision collection list a tracked table row move as two changes, one for the destination rows and one for the source rows. A moved row that holds a nested table is also recognized as moved, so a decision removes the whole row. Fixes #2461. Fixes #2462.
- b4fedb1: Accepting a tracked table row move now removes the source rows, and rejecting it removes the destination rows, or the destination table after a move at the table edge. A decision on one change of the move decides the whole move. Fixes #2455.
- 8dab913: Typing or Enter over several selected table cells replaces only the first cell and keeps the other cells, and Delete leaves each cleared cell with one empty paragraph. Fixes #2442.
- cb98ee6: Text that you type, compose, or paste as plain text over a selection keeps the character style, shading, and language of the first replaced character, including when the selection starts at a run boundary. Fixes #2605
- 037774e: Undo and redo of an edit made from selected table cells select the same cells again, also a single selected cell, including in a collaboration session. Fixes #2509
- 917be65: Undo restores consecutive characters removed by Backspace or Delete in one step. Changing direction starts a separate step.
- 60ebb47: Undo and redo keep the changed content in view. The view no longer jumps to the caret on another page after you undo a table border drag, and undo of a table deletion no longer scrolls to the end of the restored table. Fixes #2625
- a813f11: A header or footer that you unlink from the previous section in a collaboration session keeps its pictures and links on every participant. Fixes #2404
- b212513: Source comments in the clipboard, format painter, diagram, and equation modules describe the editor behavior directly. Runtime behavior does not change.
- 8ca0e96: Updating fields keeps the selection, a cell selection, and an armed caret format in place. A caret in a table of contents that the update rebuilds moves to its first row, or next to the table when it has no rows. Undo of the update restores a caret or a selection inside one paragraph. An update that writes one part and is refused for another succeeds with `changed: true` and reports the refused part in `snapshot().lastRejection`.
- 6a325b8: A VML text box that fits its text now saves the height that it is shown at, instead of its authored height. A save before the document's fonts finish loading keeps the authored height. Fixes #2448.
- 1fcad8e: Formatting a whole long document, such as Select All followed by Bold, no longer blocks the page for seconds. Pages after the screen finish laying out in the background, and a tracked format change over many runs updates the review queue in linear time. Fixes #2323
- a6ee5ae: Line and page breaks stay in place when the reader zooms, also for fonts that the editor has no font file for, and a zoom change repaints the pages without laying out the document again. The line height of such a font now equals the one measured from its file, so some documents break pages in slightly different places than before. Fixes #2578
- Updated dependencies: @docx-editor.dev/i18n@2.44.0

## 2.43.0

### Minor Changes

- 989c669: List markers, footnote marks, and endnote marks show custom zero-padded number formats, such as `0001, 0002, 0003, ...`, including list levels that store the format in `mc:AlternateContent`. `NumberingLevel` and the note properties gain an optional `format` member, and `formatNumFmt` takes the format as an optional third argument. Fixes #2245
- 01f6cf3: Embedded objects (`w:object`) can be listed, read, selected, and replaced through the `embeddedObjects` and `embeddedObject` queries and the `replaceEmbeddedObject` command, and suggesting mode records picture and object replacements as tracked changes. Picture inserts work before VML shapes and objects, `canExecuteImageCommand` predicts each insert refusal with a stable reason, and image commands refuse locked content with `locked`, data-bound content with `bound`, and a stale target or package revision with `notFound`, where some reported `invalidArgs` before. Fixes #2249
- 6a86784: Equations draw matrices (`m:m`), and equations of up to 2,048 OMML nodes draw instead of falling back at 256; you can edit a matrix in the equation popover as `■(a&b@c&d)`, or through a typed `matrix` expression in `applyEquation` and `setMathEquation`. `EquationExpression` gains the `matrix` kind, `EquationAction` the `replaceExpression` action, and `EquationCanResult` the `invalid` code, so exhaustive switches over them need new cases. Fixes #2248
- d6f7853: `paste`, `pasteWithoutFormatting`, and `insertTable` accept a `historyGroup`, so a paragraph split followed by a paste or a table is one undo step, also in collaboration. In collaboration, a rich or chart paste without a group is its own undo step and no longer joins the edits before it. Fixes #2246
- 6150d29: Arrow keys on a selected inline picture put the caret beside it, and pasted text or a pasted image replaces an inline picture that you select. A typed character, Enter, or composed text leaves a selected picture selected, typed text on a selected text box goes after its text, and the `leaveDrawingByOverlayKey` helper gives these keys to the text from focused chrome. Fixes #2231
- d9505ec: Insert › Table now places the table at the caret: before the paragraph at its start, after it at its end, and between the two halves of a split paragraph inside its text. The `insertTable` tree op accepts an optional `splitAt` offset for this. Fixes #2229
- 3430e45: Insert › Table of Contents now places the table of contents at the caret: before the paragraph at its start, after it at its end, and between the two halves of a split paragraph inside its text. The `insertToc` tree op accepts an optional `splitAt` offset for this.
- 83eaecb: Left-to-right paragraphs in Devanagari, Bengali, Tamil, Telugu, Gujarati, Khmer, Myanmar, and the other Brahmic and Southeast Asian scripts shape with their own script when the font has bytes, so their lines no longer run past the right margin or break early. List numbers and field results in these scripts shape with their own script too, and script items report the added scripts.
- a2c303d: Under a fitted zoom, the navigation pane covers the page when the page does not fit beside the pane at the fit's `minZoom`, so the page no longer scrolls sideways. `navigationPaneOverlays` accepts the page width at the fit floor as an optional third argument.
- 16962dd: The note editing bar and `editor.getNoteDisplayMark()` name a note by the mark that the pages show, and an open note closes when another participant deletes it. Note separators follow the compatibility mode, and each section's endnotes keep all their notes and their own separator.
- 549cf4d: N-ary operators with the grow property now grow to the height of their operand, and control properties color operators, delimiters, radical signs, and rules. Math runs draw their shading, more producer run properties render as math, and copied equations keep run color in MathML and leave hidden limits out.
- 582e9ec: Equations whose math runs set a color, a highlight, or a font hint, and n-ary operators with hidden limits or the grow property, now render as math instead of plain text. Math runs draw their color and highlight, a hidden empty limit takes no space, and content in a hidden limit still shows in the next limit place or before the operand. Fixes #2233
- 0483dda: In the Paragraph dialog, First line and Hanging start at 0.5 in (1.27 cm), and OK returns focus to the document. The `measurementUnit` option shows dialog and ruler lengths in inches or centimeters from the locale by default, `measurementUnit="inch"` keeps inches, and the `dialogs.pageSetup.pageSizes.*` and `dialogs.paragraph.unitInches` catalog keys are deprecated.
- 26921ae: In compatibility mode 11, 14, and 15 or later, quarter-turned floating objects align and wrap text by their turned outline, and in every mode their wrap polygons turn with them and turned pictures paint whole at every zoom. Floating objects that wrap text stay inside the page width or their table cell, and move and resize act on the frame that each object shows. Fixes #2281

### Patch Changes

- d36195b: ADVANCE fields move the text after them on their line: down, up, left, right, or to a position from the column edge. The field shows no saved result.
- 38523c6: Inline OMML equations after center, right, decimal, or positional tab stops align by their laid-out width. A numbered equation with a center tab stop and a trailing right tab stop centers on the stop and keeps its number at the right stop.
- 7131f95: In paragraphs that break lines at any character, line-end spaces now take room: a space that does not fit starts the next line, aligned and distributed lines count or spread the spaces that end them, and field results divide at the margin like other text. Latin words in such paragraphs still divide at the margin, as the standard specifies. Fixes #2232
- 5ad58dc: Place the bottom border of an exact-height last table row below the row in header and footer tables, in rows with page or column breaks in a cell, and in rows where only some cells have a bottom border. Body table rows with an exact height that end a page also take the border below the row in the last two cases, and a page or column break in a cell no longer stops the shared table border placement of other rows.
- f8a8f82: A floating table after a wrapping picture now keeps floating when the picture ends above the table, so the text after the table wraps beside it.
- 129b91e: A text box that resizes to fit its text now sizes its drawing group too, so text wraps around the fitted group instead of its saved size. A text box that fits its text also wraps, grows table cells, and clears line breaks at its fitted height.
- 2df53e1: Header and footer text frames now keep their frame position in more cases: empty frames, frames positioned against the page or the margin, frames with indents or spacing, frames from a paragraph style, and frames next to floating objects. A frame that keeps text off its sides moves the header lines it crosses below it.
- b074855: Text composed with an input method beside an inline picture stays visible while you compose and commits at the caret instead of being lost. Fixes #2228
- afc2c21: Enter and Escape that commit or cancel an input method composition in a dialog, popup, or widget field no longer also submit, apply, or close it, in both the React and Vue editors. Escape during a composition in a text box no longer leaves the text box.
- ab22fed: While an input method composition is active, Backspace, Delete, Enter, Tab, and Escape now act only on the composition. Backspace that empties a composition no longer deletes the character before it, Enter that commits one no longer splits the paragraph, and a Tab or arrow key that commits one still does its own action. Fixes #2226
- af3b2de: Text composed with an input method on a line with right-to-left text no longer paints over the text or picture beside it while you compose.
- 3c39606: Composition with an input method keeps every composed character, and keeps it in place, in an empty list item, in an empty paragraph that shows its paragraph mark or a section break label, on the line after a shown line break, and after a field result or note reference that ends a paragraph. List numbers and formatting marks look the same as before and need no extra stylesheet. Fixes #2227
- 7588bf4: Opening the navigation pane under a fitted zoom now settles on one zoom. The zoom no longer alternates between two values when the page reaches the 50% floor, or when `maxZoom` is not a finite number. Fixes #2289
- 4ac9330: A new footnote or endnote starts with a space after its number, and the caret goes after the space, so typed note text no longer touches the number.
- cefc27c: One click on a note reference places the caret beside it, and a double click opens the note. A tap, an assistive-technology click, or a slow double click also opens the note, with or without the packaged note controls.
- 0edadf3: Inserting or converting a footnote or endnote adds the note reference and note text styles when the document does not define them, so the reference number is superscript. A document without a styles part gets a new styles part that holds these styles. Fixes #2230
- d753c2b: Inserting a page break ends its paragraph, so the caret and the next typed or composed text start on the next page, and `exec` reports a break that locked content refuses. Ctrl+Enter or Cmd+Enter pressed during an input method composition inserts the break after the composed text. Fixes #2286
- 33d5309: In a collaboration session, an edit that splits a paragraph, such as a multi-paragraph paste or Enter, gives every replica the same paragraphs as a local edit, and its undo and redo keep every character in place. Fixes #2247
- 73a43fb: The caret goes after an inserted picture, so typed text follows it. Deleting a selection removes the floating pictures, empty simple fields, tables with vertically merged cells, and whole tables of contents inside it, so Select All then Delete removes the document content. Section breaks stay. Fixes #2301, #2302, #2303
- 85be6d7: A page number frame in a right-to-left header or footer keeps its frame position when its paragraph has no indents.
- 14cb72a: Shapes, lines, and groups resize like text boxes: drag a handle, or set a size in Image properties or with `setImageProperties`. The size is saved to the shape's frame, its own geometry, and its legacy VML copy, and turned shapes do not resize. Fixes #2299
- f155df2: A centered text box outline with no fill and a set width insets the text by half its width, as a painted outline of that width does.
- Updated dependencies: @docx-editor.dev/i18n@2.43.0

## 2.42.1

### Patch Changes

- c238bf0: Next.js apps that render the editor build again with Turbopack, the default bundler since Next.js 16. In 2.42.0, `next build` failed with `Module not found: Can't resolve '@napi-rs/canvas'`, or with `non-ecmascript placeable asset` when that package was installed. Update `emf-converter` to 5.0.4, whose Node build marks its optional `@napi-rs/canvas` import so that bundlers leave it alone. Fixes the build without a change to `next.config`.
- 119fbdb: A user-defined table style named `Table Normal` now applies as written. Only the built-in style with that name takes the built-in table properties.
- Updated dependencies: @docx-editor.dev/i18n@2.42.1

## 2.42.0

### Minor Changes

- 8981090: Double and triple table borders now take the room of their whole painted band, so rows and cell text sit where a single border of the same width puts them. Layout records describe such an edge as a `single` rule as wide as its band and name the style in `line`.
- ab70440: Deleting a selection that reaches past both ends of an inline content control now removes the control, and a deletion of all of its content inside its ends keeps it with its placeholder text instead of leaving it empty and invisible. `Range.delete()` follows the same rule. Fixes #2210
- 83cdde9: Range.insertField now inserts MergeField fields with a data field name and the MERGEFIELD switches. The editor never evaluates them. Fixes #2169
- c423c66: Documents with mirrored margins now swap the left and right page margins on even-numbered pages, and headers, footers, and page borders move with the body text. The binding gutter stays on the inside edge of facing pages, or takes the right side or the top of the page when the document sets that position.
- 1d807b6: Removing a link, or pasting a link whose target is refused, also removes the hyperlink character style, so the text no longer shows the link underline and color. Other formatting stays. Fixes #2213
- 69eab8a: Table styles now apply their cell margins and vertical alignment, including conditional formats such as the first row, and a cell margin side typed `nil`, `auto`, or `pct` no longer reads its number as a margin. In compatibility modes below 15, a table with an absolute width and no stated indent keeps its outer edge on the text edge, and a table style named `Table Normal` takes the built-in table properties in every mode.
- 3ea3e9e: Lines that hold text with a shadow or glow effect take the extra height that the effect needs, so the text after them no longer sits too high on the page. Layout line records report that room as `effectRise` and `effectDepth`.

### Patch Changes

- 59ae01a: End spaces of text at a center or right tab stop no longer move that text off the stop.
- 96770ff: In compatibility mode 15, text between an aligned tab stop past the margin and the next tab wraps at the right indent. A tab whose text has no room keeps a line to itself.
- 59ae01a: Text aligned at a center, right, or decimal tab stop no longer wraps before the right edge of its line. In compatibility mode 14 or earlier, a stop at or past the right indent keeps its place.
- 08e892c: Apply contextual spacing across the edges of a table. A paragraph before a table compares its style with the first paragraph of the table, and a paragraph after a table compares it with the end mark of the last row. This also applies to tables in headers, footers, and table cells.
- d426d25: Keep the first body paragraph with the final table row when their group spans multiple pages. Fixes #2216
- af0a63e: A continuous section whose left margin differs from the previous section now starts its text, tables, and columns at its own left margin on the page it shares. A drawing positioned from the margin stays on the margins of that page.
- 379c90c: Deleting all of the content of an inline content control that holds a checkbox control now shows the control's placeholder text wherever the checkbox sits, and `Range.delete()` over exactly an inline checkbox glyph removes the checkbox control, as the editor does. A Backspace or Delete that a content control lock refuses now announces that the content is locked.
- 7f3dc0a: In documents in compatibility mode 15 or later, a tab after text whose next stop is a custom left tab stop past the margin now starts the next line, so paragraphs that end in such a tab take the correct number of lines.
- bbacf63: A decimal tab stop aligns the first decimal character or the end of the first number, whichever comes first.
- a74e4d9: Update `emf-converter` to 5.0.0, which loads its image decoders on demand and makes browser bundles smaller. Update the ProseMirror, Vue, and Hocuspocus dependencies to their latest patch and minor releases.
- bdce49b: A character followed by the emoji variation selector, such as a heart with U+FE0F, and keycap and joined emoji sequences render from the color emoji face even when the run's font has a text glyph for them. Characters without the selector keep the run's font.
- 87338f4: Show the selection highlight on field results, note reference marks, and check box and drop-down form fields that a selection covers, in the body, headers, and footers. A browser selection that ends inside a field result selects the whole field.
- 7bc46f4: In documents below compatibility mode 15, a floating table now applies its table indent: the table and the text that wraps around it sit where the indent puts them.
- 4b8c345: Every footnote area reserves space for the continuation notice when the compatibility mode is below 15 or unspecified. Layout skips unlisted notices and notices containing only empty paragraphs with hidden paragraph marks.
- 41296bc: A page number in a self-sized text frame of a header or footer keeps its frame position in every number format, such as roman numerals, letters, or a number between dashes. The same applies to text beside several page fields, such as "Page 2 of 9". A click on such a frame places the caret in the frame.
- df56f16: A header or footer paragraph with no room beside its own wrapping floating object now starts below the object, and the header or footer grows with it. This also applies to an empty paragraph.
- 94c3985: Host style rules that select painted elements directly, such as `span { letter-spacing: 1px }` or `a { padding: 0 4px }`, no longer move document text away from the caret, selection, and highlights. Review classes (`spanClassName`) can no longer add margins, padding, or borders to painted text. Fixes #2224
- e46ae35: A line keeps the descent of its text when a taller inline picture, shape, or embedded object ends the line, and a line with an underlined inline object keeps the descent of the object's run. The content below these lines no longer sits too high.
- dda895a: A justified line with a tab now stretches only the spaces after its last tab, so text at a tab stop stays at the stop. Spaces at the start of a justified line, and spaces directly after its last tab, keep their natural width. Text that a center, right, or decimal tab stop places before a line break no longer stretches.
- 8f3daf2: A group of paragraphs kept with the next paragraph that does not fit its page breaks at the correct place. In compatibility mode 15, the nearest kept paragraph that can split moves only its last lines to the next page.
- 7d44a42: In documents that declare compatibility mode 14 or later, a line no longer breaks at a space beside a no-break space. The words on both sides of the no-break space wrap together, also when the space and the no-break space are in different runs, and autofit table columns keep them on one line.
- c13fb04: Painted document text no longer takes font weight, style, spacing, case, or indentation from the host page, so the caret, selection, and highlights stay on their words. Fixes #2223
- d426d25: Removing a link preserves unrelated character styles and extension attributes. Pasting text from a link with a refused target preserves them too.
- a8defb6: A paragraph that holds only superscript or subscript text, or an empty paragraph, now keeps the line height of its full font size when the paragraph mark is superscript or subscript too. Before, such lines were too short and the content after them sat too high.
- 4f546c6: The space between the paragraphs around an empty paragraph that only holds a continuous section break is now correct: the space after above it stays, and the next space before collapses against the space after of the empty paragraph. In compatibility mode 15 and later, such a paragraph directly after a table keeps its line.
- 45ba22a: Editor reads that land buffered typing, such as `snapshot()`, `isActive()`, and `getCurrentPage()`, notify listeners after the read returns. A component that reads editor state while it renders no longer updates other components during that render.
- d426d25: A larger font on a standalone page break no longer adds an empty page when the paragraph mark fits. Fixes #2218
- fc06252: Table rows whose row-level border exception removes or thins the inside horizontal border no longer reserve the height of the table border. Tables with such rows keep the correct row heights and page breaks.
- 526fd9c: An en space, an em space, or a four-per-em space at the end of a line now behaves as a regular space does: it stays on that line and takes no part in how the line aligns. The placeholder of an empty text form field keeps its room and stays with the text next to it.
- Updated dependencies: @docx-editor.dev/i18n@2.42.0

## 2.41.1

### Patch Changes

- 2d00144: Fix document layout when an app rebuilds the engine with a minifying bundler such as Vite 8. Documents with tables beside floating objects no longer fail to render or convert.
- Updated dependencies: @docx-editor.dev/i18n@2.41.1

## 2.41.0

### Minor Changes

- e4114c1: Drawing groups display their members in the saved order with rotation, flips, crop, shape clip, and color effects on pictures, so a group with a picture above a shape no longer shows an unsupported placeholder. A group with a member that cannot display shows its other members and reports the missing member, and header drawings in front of text stack in their saved order.
- f2a6ac2: Add a `fieldDate` option to `createDocxEditor`, `mountPaginatedSurface`, and layout, and a `fieldDate` prop to the React and Vue editors. `DATE` and `TIME` fields with a `\@` date-time picture show that date instead of their saved results; without it, fields show their saved results as before.
- 5474bfc: Print and PDF export from the editor pass its `fieldDate` to the PDF handler as `ChromeExportView.fieldDate`, and `exportPdf`, `exportMarkdown`, and `openDocumentForExport` take a `fieldDate` option, so exported `DATE` and `TIME` fields can show the same date as the editor. The saved document keeps its saved results.
- be3f18c: The context menu Paste now pastes the editor's last copy or cut, including a copied shape, line, or text box, when the browser refuses to read the clipboard. Custom Paste controls can use the new `readClipboardForPaste`, `hasEditorClipboardCopy`, and `writeTextToClipboard` functions. Fixes #2131
- 20c036e: The editor and PDF export now choose the same fallback face for a missing font family and for a character that a font lacks, so they break lines at the same places. Markdown export applies the same rules to a missing font family. `packagedFonts()` serves the symbol, mathematics, Arabic, and emoji fallback faces on demand; pass `fallbackFaces: false` to turn them off. A font resolver can receive one more request per document, for fallback faces by family name.

### Patch Changes

- 94f9a7d: Text in shapes of a drawing canvas or a group now lays out in the shape's text rectangle, inset by half the outline width, also when the shape or its group turns, flips, or scales, and in each vertical text mode. Character borders, effect extents, and the outlines of inline VML text boxes now take their room on the line, also in right-to-left text.
- c070fb7: Merged text over fixed-height rows keeps line breaks, inline pictures, and nested tables when the table breaks across pages. Merges that start in a row another merge covers also continue on the next page.
- a161ab2: Merged text over fixed-height rows keeps its vertical alignment when it moves wholly to the next page. The closing rule of a merged cell at a page break lines up with the cells beside it.
- 5e03d8f: The text before a field and the field result now share one line when the field instruction spans paragraphs. Text inserted at the start of the result goes before the field and takes the formatting of the text before it unless a format is armed. Up, Down, and presses past the end of a line that draws two paragraphs move the caret correctly.
- 660c102: A field nested in the field codes of a field whose instruction holds paragraph marks, such as `{ IF { QUOTE "A" } = "A" "..." }`, no longer shows its result on the merged line.
- dcc3bda: Paragraphs inside a field instruction, such as the text of an `IF` field that spans several paragraphs, no longer show as blank lines or list markers, and no longer advance list numbers. Backspace, Delete, and `mergeParagraphs` no longer join across those paragraph marks. Enter and automation writes that would add or remove a paragraph mark inside those field codes refuse.
- e1a91dd: A bold or italic face that stands in as a synthesized style of another face of its family again keeps the end-of-cell line height and East Asian punctuation fitting. A face that your font resolver substitutes for a family with its own faces now paints in that face. PDF export reports faces drawn from another face of their family as partial coverage, so strict font policy refuses them. An English family name such as `Meiryo` finds faces supplied under its localized name.
- e8370b7: A vertical merge that starts in a repeated header row and continues into body rows now shows all of its text across the rows it covers. The covered body rows stay with the header rows and repeat with them on each continuation page. Fixes #2147
- 8ea1be3: Text in a font family that your font resolver serves for some faces now paints at the width that layout measures, and its missing faces draw as a synthesized style of that family in the editor and in PDF export. A family whose faces your resolver maps to several target families still paints through the regular face's target.
- e958ad8: A list marker whose face rises above the text adds that height to its line once under automatic line spacing, instead of scaling it with the spacing multiple. Lists with large bullets no longer push later content down.
- e958ad8: A list marker in a right-to-left paragraph takes its size and bold or italic formatting from the complex-script run properties. Right-to-left lists with a larger Latin marker size no longer get extra line height.
- abb3bf0: A table row whose cells all continue a vertical merge now takes the height of its first cell's end-of-cell paragraph instead of its tallest cell. When the first cell of a row of merged cells hides its end mark, the row takes one line of the default paragraph style.
- 654625e: A table row of merged cells now treats a merge restart that no row continues as a merge head, and a row of continuations beside bottom-to-top text cells takes its first cell's end-of-cell paragraph. A first bottom-to-top cell counts its spacing before, and tables whose repeated header holds a row of continuations keep fast relayout when column widths change.
- 64ff906: A table row that holds only vertical merge heads and continuations now takes the height of its first cell's end-of-cell paragraph, or its minimum row height when that is taller. Before, it took one default text line or no height, so a footer with such a row could push a page-tall row onto a page of its own.
- c265760: Vertically merged cells over fixed-height rows keep their text when the table breaks across pages near the first row of the merge. The text continues in the part of the merge on the next page. Fixes #2143
- ac00a2c: A footnote that continues onto the next page keeps the space after its last paragraph there, so the next footnote on that page starts below that space.
- 51a12f4: Footnote separators keep the space after that their paragraph styles and default paragraph properties give them, so the first footnote starts below that space.
- bfd023e: A font family with faces under its own name, from your font resolver or embedded in the DOCX, now draws each face it lacks as a synthesized style of its nearest own face, in measurement, paint, and PDF export. Before, those faces measured in the class fallback while paint synthesized them.
- 660c102: A page field whose instruction alone is a tracked deletion, or an `=` formula whose `=` alone is deleted, now shows nothing, as the field has no instruction once the deletion is accepted.
- 660c102: An `=` formula field with arithmetic over `PAGE`, `NUMPAGES`, and `SECTIONPAGES` fields, such as `{ = { PAGE } + 1 }` or `{ = { NUMPAGES } - { PAGE } }`, now shows the value for each page instead of its saved result. Page fields and formulas inside another field's result also update in the body.
- eecb42c: An `=` formula field whose only operand is a `PAGE`, `NUMPAGES`, or `SECTIONPAGES` field, such as `{ = { PAGE } }`, now shows the value for each page instead of its saved result.
- e28af78: A `PAGEREF` field whose result contains spaces, such as a dashed page number (`- 1 -`) in a table of contents, now shows its page number once instead of once per word.
- 86c223e: Text beside an object with tight or through wrapping keeps clear of the wrap outline across the full height of each line, including lines that start at the top or bottom edge of the object, and tight wrap no longer flows into concave gaps of the outline. A wrapping object near the page bottom moves its line to the next page when lifting the object would overlap that line.
- 2d2ff95: An untracked `Range.delete()` that covers a whole field whose instruction spans paragraphs, from the start of the field through the end of its result, now removes the field and joins the paragraphs on each side. A delete that covers only part of such a field, or any tracked delete of it, still refuses with `NotSupported`.
- bce7f17: A vertically merged cell now shows all of its text when a longer merge starts in the same row and every row it covers has a fixed height. Before, its text was clipped at its first row.
- f5ac7e1: A numbered paragraph that holds only a section break no longer shows a list number or advances the count. Chapters in documents that put such a paragraph before each heading now show their own numbers, also in `STYLEREF` header fields.
- e573c65: A face that the editor draws as a synthesized style of a partly served family no longer counts as an installed face, so the real face still installs in the background before a bold or italic edit needs it.
- 9c7b69e: Vertical merges of different lengths from one row now size their rows correctly over rows that can grow, also when that row moves to the next page. Each merge grows its own last row to fit its text, and the first row keeps the height of its own cells. Fixes #2142
- de2932a: Bullets and symbol characters in the Symbol font, such as the dash, Greek letters, math signs, and arrows, now show their glyphs instead of missing-glyph boxes when the font is not available.
- cb5eaeb: A tab to a left stop moves down with an overflowing word, even when the word is wider than a line. The word then starts at the stop and breaks at the right edge. Fixes #2141
- 1405f1a: A tab before an aligned stop after the right indent stays on its line when the text after it fits before the stop. Contents lines whose page numbers sit on such a stop keep the number on the entry's line again.
- 4eacb1c: A tab now moves to the next line with the word after it when that word would overflow the line, and reaches its tab stop there. Before, the tab stayed at the line end and the word started the next line at the margin.
- a014fb4: Text with an automatic color paints white in a text box or group shape with a dark fill, and in a cell with dark shading or a dark tracked-change color. Light paragraph or cell shading turns it black again, and a text box with a light fill or no fill keeps black text, even inside a dark cell.
- 76f0d49: A paragraph with a negative left or right indent keeps that indent beside a floating object, also in table cells and headers. Text beside text boxes and pictures no longer stops at the column or cell edge and wraps early.
- 570f19b: Paragraph spacing of zero lines (`w:beforeLines="0"` or `w:afterLines="0"`) no longer removes the spacing in points beside it, so those paragraphs keep that space.
- Updated dependencies: @docx-editor.dev/i18n@2.41.0

## 2.40.0

### Minor Changes

- 8621cd0: Support copy, cut, and paste of a selected picture, shape, line, text box, or group. Fixes #2058
- 2331c00: Place pictures positioned from the top, bottom, inside, or outside margin at the correct height in the body, header, and footer, including center and bottom alignment, align pictures against the paragraph top and the line top, and show header and footer pictures that extend past the page margins in full. `AnchoredDrawingRecord` adds optional `verticalPageTop` and `horizontalPageLeft` fields for header and footer pictures placed from the page.
- ae07aa4: Drawing groups that contain nested groups now display their shapes, pictures, and text box text instead of a placeholder, and turned or flipped nested groups display their shapes and text. Group text boxes display vertical text, header and footer group pictures display in the correct position, and change bars and PDF links follow turned text-box text, whose painted position the `storyTurns` field and `turnStoryBox` helper give.
- f5cc27d: The React and Vue editors show the translated reason when they refuse to copy, cut, or paste on a selected drawing, in the same dialog as a refused picture insert. The `imageInsertError` dialog takes an optional `title` that names the refused action. Fixes #2087
- 34fbfa3: The font size − and + buttons stay enabled for a selection with several sizes, and each press grows or shrinks every run from its own size. New `increaseFontSize` and `decreaseFontSize` commands and Ctrl+Shift+> and Ctrl+Shift+< shortcuts do the same, and a header or footer paragraph reads its size from its paragraph style.

### Patch Changes

- 35a29d6: Accepting all changes in a document that holds formatting changes with no effect lays out only the paragraphs that changed. A formatting change that has no review card no longer keeps a change bar after an edit in another paragraph.
- a3e0f12: A body PAGE field without switches now reserves the width of the section's page number format, so a wide number such as `- 2 -` no longer paints over the text after it.
- 0189d05: A floating table in a table cell that is raised above the paragraph after it now moves the earlier lines of the cell it covers below it, or wraps them beside it when there is room. Text no longer overlaps the table, and the paragraphs after it start at the correct position.
- a3e0f12: Copied lists in Chinese, Japanese, Hebrew, Thai, and Devanagari number formats keep their format in the HTML clipboard flavor as the matching CSS counter style. Pasted HTML lists with these counter styles keep the format too.
- a8b090c: Copying part of a paragraph keeps its formatting and content controls when the same paragraph also holds a content-locked or data-bound control outside the selection, such as a second citation later in the sentence. Before, the copy wrote plain text only.
- 3400055: Documents whose styles part marks no paragraph style with `w:default` now lay out unstyled paragraphs in the paragraph style named "Normal", and style reads, copy, and paste resolve the same default. A later duplicate of the default paragraph style without `w:default` no longer removes the default.
- 42a0d83: Pasting an image file while a drawing is selected inserts it as an inline picture before the selected drawing's anchor. In suggesting mode, the editor refuses that paste and shows the reason, and the stale insert-target reasons no longer mention a drop. Fixes #2074
- 06af4f7: Lists, footnote and endnote marks, page numbers, and AUTONUM fields now show Chinese, Japanese, Korean, Thai, Hindi, Russian, Vietnamese, enclosed-digit, and full-width number formats in their own scripts instead of decimal digits. A heading list with `第%1章` now shows `第一章`, not `第1章`.
- 245212e: Source comments cite the ECMA-376 5th edition subclause numbers. Behavior does not change.
- b89bc8d: Large documents open faster because layout no longer repeats work for unchanged paragraphs on each pass.
- 43af190: Compress East Asian punctuation to fit justified lines in highlighted or shaded text.
- 242dca2: East Asian lines that hold inline pictures can fit by compressing punctuation, and each picture keeps its width and moves with the text before it.
- 5ad4c78: Fit East Asian punctuation on justified lines that also hold symbols such as `℃`, `‰`, or `①`, or Latin text with accents or symbols. These characters keep their widths.
- 69681df: Fit East Asian punctuation on lines with authored character spacing when the paragraph's Latin text is on other lines.
- 7ac99bc: With punctuation compression, a line-end mark that overflows by no more than its blank sides now hangs only its trailing blank side, and the text before it fills the rest of the line.
- 8253412: With punctuation compression, the highlight, shading, underline, strike, and tracked-change formatting of a hanging full-width punctuation mark end before its trailing blank, on screen and in PDF export. A justified line also ends at its margin when a closing mark in the next run carries its hanging mark to the next line.
- 0189d05: Text-anchored frames in headers and footers, such as page numbers in larger runs than their paragraph mark or frames offset below their anchor, now stay at their frame position. The frame no longer takes a line of its own or changes the height that the header or footer reserves.
- d7bed3e: Field results take automatic East Asian spacing and balanced space widths like other text, for every field type, simple fields, and results that continue into the next paragraph. Auto-fit tables count the same spacing.
- 2dd1059: Apply the run's baseline position to inline drawings. Size and position the full drawing line when it snaps to a section line grid.
- 87ca31c: Fill text highlight and character shading over the full content band of lines that hold an inline picture, and over the full line box of lines with exact spacing, in the editor and in PDF export.
- 2b88531: Tab between table cells and typing in long documents with many tracked changes respond faster.
- 0bbc19a: Keep a hyphen with the word after it in legacy compatibility modes when the document compresses punctuation, in paragraphs and in autofit table column widths. Autofit column widths also keep a dash that ends a run with the next run when line breaking does.
- 81da352: Keep the legacy table alignment when row property exceptions (`w:tblPrEx`) repeat the table's own properties, or when a tracked row property change records different earlier properties.
- 41fef2f: Support the alternate East Asian line-break compatibility setting: a full-width or curly line-end mark outside its language's hanging set no longer hangs, and only its blank half may pass the margin. An interior full-width semicolon now gives up its blank half when a justified line needs room.
- 9482cfa: In legacy compatibility modes (no declared mode, or mode 11, 12, or 14), lines at every alignment compress East Asian punctuation to fit, and each group of East Asian text that joins a line needs at most half its own width of compression beyond what its own marks give. Korean text wraps, Korean marks keep their widths, and a space before a wrapping word no longer compresses the line in any mode.
- a3e0f12: Letter lists continue with `AA`, `BB`, and `CC` instead of `AA`, `AB`, and `AC`, and Roman numeral lists continue past 3999 with repeated `M`. A list number of zero shows a space in these formats and nothing in Hebrew and Arabic letter formats.
- f96c7b0: Display the cached preview of an embedded object that carries refresh-lock metadata, of a picture-form embedded object with field codes, and of a legacy picture whose disabled outline names a join style.
- 1583c2a: A paragraph that removes its numbering with `w:numId w:val="0"` now starts at the margin instead of keeping the left and first-line indents of its style. A right indent or an indent stated on the paragraph itself still applies.
- aa385fa: Fill the automatic space between East Asian text and Latin letters or digits with the highlight or shading of the text before it, on screen and in PDF export.
- 90449d6: While a drawing is selected, a paste or an inserted picture goes in before the drawing's anchor, and text pasted on a selected text box replaces its text. Text pasted on a shape with no text body, and pasted content that holds a picture on a text box, refuse with a reason. Fixes #2076
- eb1ed9f: A full layout pass over unchanged content does less work in long documents, so the editor stays more responsive after a large document opens.
- 6f2b784: Adjacent East Asian punctuation pairs share a half-cell bearing according to each mark's run language. This covers semicolons, colons, exclamation marks, and the katakana middle dot in Chinese and Japanese text.
- 879d161: Keep the separate closing line of a populated table of contents in layout, and let the caret, Shift selection, typing, and section breaks reach it. Content inserted right before a table of contents or right after its end mark goes outside the field, so a refresh keeps it, and commands that would write into its entries report as unavailable in the toolbar, `can()`, and `exec()`.
- 20769c9: Header `STYLEREF` fields with the `\n` or `\w` switch now show the list number of the paragraph each page selects, such as `Chapter 2` or `2.1`. Before this change, these fields kept their saved result on every page.
- ad68657: A left tab after right-aligned text now reaches the next tab stop when the first line starts left of the margin. Tabs whose next stop lies past the right edge now start a new line in table cells and text frames, and after text aligned on a stop at the edge in compatibility mode 15 documents.
- cd76463: Row edits in a long table lay out only the pages from the edited row onward, so their cost follows the rows after the edit, not the whole table. Fixes #1797
- f5cc27d: Typing in a table cell no longer gives a layout that differs from a fresh layout in rows that split across pages, exact-height rows that end a page, and merged cells in exact-height rows. Fixes #2086
- 857a5a0: An accepted or rejected tracked change in a text box no longer stays in the review items, on the deciding editor and on collaborating peers. Typing next to a text box no longer lists its changes twice. Fixes #2101
- 5a2219b: Links in a table of contents no longer show the Hyperlink character style, also when the style has a localized or numeric ID. Text outside a link in a table of contents keeps the style, except in a table of contents that is a single paragraph.
- 628c1be: Vertically merged cells that cross a page break keep each row at its own height, and the merged text continues beside the rows on the next page.
- b1415b9: A text line that only touches the top or bottom edge of a wrapped picture keeps its full width instead of wrapping around the picture.
- b1415b9: Documents where each paragraph's last lines wrap the picture at the top of the next paragraph open in far fewer layout passes. Fixes #1803
- Updated dependencies: @docx-editor.dev/i18n@2.40.0

## 2.39.0

### Minor Changes

- 64f1990: Deleting a paragraph or table inside a footnote, endnote, comment, or text box now works when that story keeps another paragraph, and the caret stays in it. Deleting the last paragraph of a story or table cell, or the last row or column of a table, now fails with `NotSupported` and the new `edit.content-required` diagnostic instead of `GeneralException` and `edit.stale-target`. Fixes #2039
- 768aefd: Picture bullets now draw at their correct size relative to the image's pixel height, so a bullet from a large image no longer fills the page.
- 1d092ab: A rich paste leaves the caret at the end of the pasted content, so the next character you type follows it. Fixes #1990
- 9d4be8f: Table borders now display compound, three-dimensional, dash-dot-stroked, and dashed line styles the same on screen and in PDF output. Wide outer table borders now sit at the table indent, and negative cell margins no longer shift the table.

### Patch Changes

- c6566d9: A centered AutoFit table with a fixed width in a document before compatibility mode 15 now fills the text column correctly when its columns need more room than the column has.
- 6de128b: An AutoFit table cell with `w:noWrap` and no preferred width now keeps its text on one line and widens its column, instead of wrapping the text.
- 66f6efd: Tables now stand beside floating tables and text frames that leave room for them, and floating tables follow their saved alignment, vertical position, and keep-whole settings more closely.
- aa9a33b: Floating objects laid out in a table cell are positioned against the cell text area inside the cell margins, and legacy-mode column alignment keeps the paragraph indents.
- e080a79: Paragraphs with contextual spacing at the edge of a table cell now drop their space when the neighboring cell, the row end, or the paragraph before the table has the same style.
- eea8480: Numbered lists with automatic paragraph spacing in table cells keep the space before their first item and after their last.
- 38861ed: Raised floating tables in multi-column sections now keep their position, and the earlier text they cover moves below them or wraps beside them in each column they cross.
- 0127b12: Text composed with an input method editor (IME) over a selected word that sits between words in another script, such as a Latin code between Hangul words, now replaces the selection instead of disappearing.
- e6bd742: PDF export loads the fonts that empty paragraphs and empty table cells are measured with, so their lines have the correct height when no text uses those fonts.
- 708f28b: Equations with complex-script bold (`w:bCs`) or a complex-script size (`w:szCs`) that differs from `w:sz` now draw as math instead of plain text when their text has no complex-script characters.
- c49fad8: A paragraph at the top of a page now keeps its space before when a floating table it anchors covers it, or, in older compatibility modes, covers the top of the text area beside it.
- 0339cfc: A table positioned against the text now counts its offset from the top of its anchor paragraph, and the spacing around it no longer collapses across the table.
- 344b056: A page- or margin-positioned table on the first page of a continuous section now breaks at the bottom margin of that page.
- 7cfd7a9: Floating tables that share an anchor paragraph and rise above it are now placed in source order, and before compatibility mode 15 a paragraph's space after keeps it clear of a floating table.
- 5d64f9f: With the setting that allows text after a floating table break, the text after a split floating table now starts beside its first part, and every part wraps text on its page.
- e54cebf: A text-anchored floating table whose top distance or negative offset reaches above its anchor now keeps its place, and the earlier lines it meets wrap beside it.
- ece2438: Headers and footers taller than the page push the body by their full height and show only the lines that fit, and top and bottom margins taller than the page stay as authored. Pictures that a table cell anchors against the page take their vertical offset from their row and no longer wrap header or footer text.
- 1fbb476: A header or footer now takes at most half the page height, so a very tall picture in it no longer pushes the body text onto hundreds of pages.
- 9017bbf: Rows whose cells hide their end-of-cell mark and hold only an empty paragraph no longer reserve a line of height.
- 9728828: A floating table inside a table cell is positioned within its cell, and the cell text wraps around it.
- 42c6580: A right-click on a note now opens one menu: the document menu inside the note you are editing, and the note menu on another note or a reference mark. The note menu now has styled rows, keyboard navigation, and closes on an outside press, Escape, or a scroll.
- f6c3687: A selection that starts in a footnote or endnote now extends into the next notes of the same kind. Copy and formatting work across notes; typing, deletion, paste, and cut over such a selection are refused. Fixes #2010
- 4efad2c: The body starts at the authored top or bottom page margin, and a tall header or footer pushes it by its full height instead of stopping at two fifths of the page.
- 2ddc239: Tables follow row-level alignment and indent exceptions, and right-aligned rows in legacy compatibility modes end past the text edge by their first cell's left margin.
- fcb045f: Table rows apply their row-level cell margin exceptions, so a row with a minimum height is no longer padded by margins it does not have.
- 2cae153: Update code comments to cite the ECMA-376 specification.
- 7ca77a4: A table that opens the document now keeps one line in its first row when its cells hide their end marks.
- 764bd09: Table rows with an exact height now place the cell bottom margin below the row content, so the row keeps its full content height.
- 4658f94: Table header rows that do not fit below earlier content now break across pages correctly for the document's compatibility mode. AutoFit and fixed percentage-width tables size their columns more accurately around side rules and cell margins.
- 7daf054: Move the caret between cells of a large table without a pause while the toolbar checks its table controls.
- f4fcb4c: Column breaks in table cells, list markers in centered or styled cells, table style font sizes by compatibility mode, math runs with a kerning threshold, and pie chart legends with several series now lay out correctly.
- e00740b: Type faster in a large table when the edited row grows and pushes the rows below it to later pages.
- ed1f3a1: A heading that starts with a page break is placed on the page where its text appears in tables of contents, page references, links, the navigation pane, PDF links, and Markdown pages. Fixes #1997
- Updated dependencies: @docx-editor.dev/i18n@2.39.0

## 2.38.0

### Minor Changes

- 1f54ef6: Add the Format shape pane and `useSelectedShape` in React and Vue. Handle the added `EditorPaneId` value `shape` in exhaustive switches and `usePaneRequest` filters.
- b742cb2: Documents show sooner because `packagedFonts()` and `googleFonts()` first load the font faces that the text uses and load the other faces in the background. Set `loading: 'eager'` to load every face before the text shows, or `loading: 'lazy'` to load each face when the text first uses it.
- cdc64af: Add `editor.getParagraphs()`, `editor.getParagraphText()`, accepted-text offset helpers, and `replaceAcceptedText` for proofing tools. Update highlight counts as document layout completes.
- 5793d02: Add paragraph change events, accessible proofing highlights, highlight navigation, and editing API critique annotations. Keep keyboard context menus open during background layout.
- 24ce743: Add `replaceAllMatches` to replace matches across document stories in one undo step, with tracking in suggesting mode. Report replaced and skipped matches in `replacements`.
- 3a49612: Let `replaceMatch` and `selectMatch` accept computed ranges and refuse stale targets with `notFound`. Resolve stories from paragraphs and replace matches in closed headers, footers, and notes.
- 4e12c3c: Enable object selection for shapes, lines, groups, and drawings behind text where no text covers the pointer. Allow selection, movement, and deletion of anchor-locked drawings.
- 24ce743: Enable `replaceText`, `applyFormatting`, `splitParagraph`, `mergeParagraphs`, and `removeTabMark` at the selection. Each command creates one undo step and supports suggesting mode.
- ca0a4ad: Add `editor.getSelectionRange()`, `snapshot().selectionRange`, and `editor.getCaretRect()`, with `blockId` targets in `setSelection`. Place keyboard context menus at the caret and expose their trigger through `useContextMenuAnchor()`.
- 3f13fec: Render separate table and cell borders when cell spacing applies, in the editor and PDF export.
- fe49844: Render table and row exception shading in cell-spacing gaps, in the editor and PDF export. Fixes #1900
- c249c34: Add undoable DOCX replacement through `replaceDocument`, `Body.insertFileFromBase64(base64File, 'Replace')`, and document refresh `mode: 'edit'`. Remove collaborative comment thread records when undoing their replies. Fixes #1907, fixes #1934

### Patch Changes

- 948475b: Enable revision and comment editor commands through the review module. Tracked-changes protection refuses revision decisions but permits comments.
- f429ad2: Fix autofit table columns that widened for a long word in a compatibility mode 15 document with automatic hyphenation. The column now keeps its preferred width, and words in capitals stay whole when the document sets `w:doNotHyphenateCaps`.
- 90f044b: Keep autofit columns wide enough for `w:caps` and `w:smallCaps` words when `w:doNotHyphenateCaps` prevents hyphenation.
- dab9554: Preserve balanced spaces beside East Asian text when character spacing or scaling applies under `w:balanceSingleByteDoubleByteWidth`. Fixes #1913
- e2cbc55: Correct percentage widths and placement for right-to-left tables with cell spacing, including tables aligned to the visual left edge. Fixes #1948
- 0299e85: Bound EMF and WMF previews to 2,048 pixels per side while preserving embedded image conversion.
- 5a6e15c: Preserve content types for parts added during collaboration, so saved comments and headers remain readable after reopening.
- 313429a: Keep context menus above host controls and inside the window. Enable arrow-key scrolling when a menu exceeds the window height.
- 845bd85: Render equation delimiters (`m:d`) with brackets and separators sized to their contents.
- c92f662: End page content after a footnote reference when its note continues, moving later rows and paragraphs to the next page.
- e2cbc55: A gradient whose `rotWithShape` spells false with surrounding spaces now keeps its direction in a rotated group.
- 4644e6c: Keep input method composition visible at line ends and preserve it through collaborative edits. Fixes #1912
- 5db571e: Keep input method typing responsive in long documents by committing composed syllables after their display frame. Fixes #1931
- 59809e2: Fix mobile keyboard Backspace actions that removed incorrect characters or restored deleted words. Fixes #1896
- c92f662: Correct table placement with cell spacing or skipped grid columns outside compatibility mode 15. Remove excess height from empty paragraphs after nested tables.
- 0299e85: Keep paragraph notifications complete after listener edits, document replacement, and style removal. Ignore obsolete notifications after document loads.
- f041510: Shape pane number fields now parse long digit strings in linear time.
- e2cbc55: Report command-specific refusal reasons for rotation, flipping, replacement, and hyperlinks on selected shapes and text boxes. Fixes #1944
- ca8b82c: Spaced tables with a thicker outer rule on one side lay out their column widths, frame width, and alignment correctly. Spaced percentage-width tables get the correct width in older compatibility modes.
- 05856f6: Avoid unnecessary control renders and listener updates during typing and layout. Keep snapshot reads consistent with typed text.
- cd04dcc: Preserve an editable empty paragraph after tables that end a body, note, or text box, including during save.
- 414877c: Resolve table column widths correctly for stated table and cell widths, skipped grid columns, and tables with cell spacing.
- e2cbc55: Select callout text boxes through their tails and render complete tails on rotated text boxes. Fixes #1953
- e2cbc55: Render rotated and flipped shape groups with transformed members, and select the group through any painted member. Rotated members in a group that scales its axes unevenly no longer skew. Fixes #1945
- 479c556: Render and select rotated shapes and lines. Keep zero-size lines invisible but selectable. Fixes #1917
- e2cbc55: Render and select complete outlines and geometry outside text-free shape bounds, including callout tails and negative effect extents. Fixes #1946
- Updated dependencies: @docx-editor.dev/i18n@2.38.0

## 2.37.0

### Minor Changes

- 98c0537: Insert and edit charts through React, Vue, or editor commands. Resize, move, wrap, copy, and paste charts.
- 6ed6c40: Edit your own comments and replies through the actions menu or `content` property. Edits support undo, redo, and collaboration.
- 329587e: Resize, move, wrap, and delete DrawingML diagrams, and drag inline charts like inline images. A diagram resize scales its saved drawing to the new frame.
- 9eef508: Add image drops and inline image movement with destination previews, refusal messages, edge scrolling, and custom drop handling. Fixes #1136
- b19ea8f: Preserve content-control prompts during partial selection typing and rich paste. Add insertion bias for tabs, breaks, images, and charts.
- c5b12fb: Add `textRendering` to the canvas measurement context and align painted text with unhinted glyph advances. Canvas-measured text can change line and page breaks in Chromium on Linux.

### Patch Changes

- 32042df: Fix character spacing in distributed paragraphs with balanced space widths.
- 6eb82e6: Reduce browser startup work with native font hashing and remove unused JavaScript from consumer bundles.
- 67f463b: Respect content-control locks and data bindings when editing chart data and formatting.
- a095122: Speed up chart paste in documents with many parts.
- 5dc9dac: Synthesize bold text when an embedded bold font contains regular outlines.
- 6642951: Update `fast-xml-parser` to 5.12.0, which stops quadratic CPU use on unterminated stop-node tags.
- 13f0855: Preserve balanced space widths beside East Asian text and in repeated spaces, including justified lines.
- 329587e: Fix adding a hyperlink to a picture whose DrawingML namespace is declared on its graphic.
- 2294aa0: Delete and Backspace select content-control prompts before removing the control. Copy and cut include the complete prompt.
- Updated dependencies: @docx-editor.dev/i18n@2.37.0

## 2.36.0

### Minor Changes

- c8ed53d: Formatting cards describe tracked highlight changes, such as “Highlight: yellow”. `ReviewRevisionItem.formattingChanges` includes `highlight` with the `w:highlight` color name.

### Patch Changes

- bac199e: Floating objects that wrap text near page bottoms stay on the page when compatibility settings require it. Paragraph-relative and line-relative objects use the correct position on each page.
- 63a5c8f: AutoFit tables preserve cell margins and distribute width reductions proportionally when unbreakable text exceeds the available width. Fixes #1838
- fd9ee96: Input method composition at a text control’s end stays inside the control, including under forms protection. Typing and composition at placeholder boundaries keep the caret after inserted text, including in suggesting mode.
- b131138: Custom shape paths with no current point display nothing. Arcs that sweep more than one turn keep smooth outlines. Fixes #1833
- 44774ad: Shapes, text, charts, and diagrams support all DrawingML color models and transforms, including tints and shades. Fixes #1831
- 304dd92: Paragraphs joining lists with style-linked levels use their indent to select a level. Paragraphs joining ordinary lists use the preceding item’s level. Fixes #1847
- ede53f5: All-capital list numbers leave enough space before paragraph text. List numbers and bullets ignore small-capital formatting. Fixes #1834
- 4d9451d: List space suffixes keep consistent widths across marker fonts. The Normal Table style uses its built-in properties regardless of document overrides.
- e404652: List buttons start a separate list for selections containing list items and plain paragraphs. Selections starting with a plain paragraph join a preceding compatible ordinary list instead. Fixes #1851
- cf257ca: List buttons create independent lists without reusing heading numbering. Paragraphs joining numbered headings take the heading style for their level. Fixes #1842
- a0825f1: Active tracked changes display without an extra underline. Remove the unused `--doc-revision-insertion-active-border` and `--doc-revision-deletion-active-border` tokens.
- 5da2ca2: Saved documents keep paragraph and run properties in schema order, including after concurrent formatting changes. Fixes #1850
- 8eaccb6: Tables remain editable after concurrent formatting changes. Saved documents combine repeated table, row, and cell property elements and keep their contents in schema order. Fixes #1853
- b983305: Cells display table style shading, including after you clear a cell fill. Pattern shading blends the pattern and background colors. Fixes #1844, fixes #1848
- Updated dependencies: @docx-editor.dev/i18n@2.36.0

## 2.35.0

### Minor Changes

- 6c10913: File > Print now asks which markup to print and whether comments print, and passes the choice to the PDF handler as `view.displayMode` and `view.comments`. Set `printSettings: false` on the menu to print the current view without asking.
- 92097ea: Sections with vertical alignment place their text centered, at the bottom, or spread from top to bottom on each page, in the editor and in PDF export.

### Patch Changes

- 68ad495: In dark mode, headers, footers, footnotes, and floating drawings now use the same light colors as the body text.
- 2da039e: A content control that you empty now shows the placeholder that its `w:placeholder` glossary block defines, instead of the default English prompt.
- 2ad80e6: Opening or editing documents with many text-wrapped pictures is faster. Fixes #1795.
- 88fa746: A text-anchored floating table that fits the rest of the page now stays on that page when the paragraph after it starts a new page with a page break before.
- 43c2012: Pages with footnotes now lay out the same after an edit as when the document opens fresh, and editing long documents with footnotes is faster. Fixes #1761.
- 8aec65b: Large documents with footnotes open faster, and edits that move many pages, such as accepting or rejecting every change, lay out fewer pages again.
- cb318b3: An inline content control that you empty now shows the same glossary placeholder text that it shows when the document opens.
- e4823be: Pictures and shapes in a header or footer now stack in their z-order, so a picture watermark covers a picture that ranks below it.
- 1aa7918: When the toolbar collapses an image's controls into the "⋯" panel, Wrap text, Alt text, Image properties, and Insert image now show as full-width rows that open their menu, popover, or dialog on a click. Before, each showed a plain-text label beside a small icon, and only the icon took a click.
- 1e1dc0b: Paragraphs that allow lines to break inside words keep Latin words whole only in Korean text, where both the paragraph mark and the text use the Korean language, and break them at any character elsewhere.
- 7df7abb: Korean paragraphs that wrap by word no longer break a word at its parentheses, commas, digits, or Latin letters.
- 1b9779a: Typing in long tables with vertically merged cells is faster. Part of #1797.
- 80423a6: Deeply nested tables open and edit faster: each nested table's column needs are measured once per layout pass instead of once for every enclosing level. Fixes #1798
- 9ddf7f6: A nested table with vertically merged cells now breaks across pages between its rows, also inside a merge whose text fits its first row, instead of moving whole to the next page.
- 68ad495: A tracked insertion and a deletion from the same author that touch show as one replacement in either order.
- 8e1dc7e: Characters that a serif Korean font lacks now draw in a serif Hangul font such as Batang, instead of a Gothic font.
- 57a3ae1: In suggesting mode, typing in a text box and choosing a dropdown, combo box, date, or checkbox content control value now record tracked changes, as does `ContentControl.setValue` with change tracking on, Next and Previous Change now reach changes inside text boxes, and you can comment on text in a text box. Moving or resizing a picture or text box applies directly because it has no tracked form, and a legacy form checkbox or dropdown refuses the change with a reason instead of ignoring the press.
- 74592f0: Text typed or pasted on one line at the end of an inline text content control now stays in the control, and forms protection accepts it there.
- 049f4a2: Saved documents give each tracked change its own id across the body, headers, footers, and notes, keep one id for the pieces of one change, and replace ids outside the 32-bit range. Fixes #1429.
- 80cf09a: Documents whose text wrap around pictures does not settle now open instead of failing to lay out. Part of #1803.
- Updated dependencies: @docx-editor.dev/i18n@2.35.0

## 2.34.0

### Minor Changes

- 3934f6a: Inline equations place n-ary limits to the right of the operator as a subscript and superscript, display equations follow `m:limLoc`, and an n-ary with an `m:limLoc` of `subSup` displays as math; `EquationExpression` n-ary structures carry it as `limitLocation`. Fixes #1543.
- 3934f6a: Equation scripts and bars take their size from the structure's control properties, or from the text around the equation, and a tall subscript drops until its top meets the subscript limit; `EquationExpression` structures carry the control size as `controlFontSizePt`. Fixes #1539.
- f182c70: Close the link panel when another participant strikes its selected words in suggesting mode, and add `hyperlinks.selectionIsPendingDeletion()` to tell whether a selection is a pending deletion. Fixes #1643.
- 4e4d44d: Remove a generated table of contents from its context menu or with the `removeToc` command. Fixes #1223.
- bb84b35: A handle at a table's top-left corner selects the whole table, and dragging it moves the table between the blocks around it; `selectTableRegion` supports `region: 'table'`. Suggesting mode no longer deletes a whole table untracked. Fixes #1567, fixes #1568
- 9c02206: Equations render border boxes, text boxes that fit their shape to their text take the text height, paragraphs that name a missing or character style take the default paragraph style, and page borders held only in tracked section properties draw. PDF export uses fonts installed on the system, and Segoe UI resolves to a metric-compatible packaged substitute.

### Patch Changes

- ae0ccce: Backspace at the start of an indented paragraph now removes the indent before it joins the paragraph to the previous one, and keeps the right indent. Fixes #1690.
- 8671251: Backspace at the start of a list item now removes its bullet or number and keeps the text in place, and a second Backspace joins it to the previous paragraph. In suggesting mode, list changes are now tracked as suggestions. Fixes #1594.
- 5abd50f: In a legacy compatibility mode that compresses punctuation, a document that balances single-byte and double-byte widths now shrinks inter-word spaces down to a quarter of the font size to keep one more word on a line. Fixes #1667.
- 2b3abe6: Text inside `w:bdo` and `w:dir` wrappers now displays in the direction that the wrapper declares, and the caret, clicks, and arrow keys follow that order. Fixes #714.
- 6a8141c: Page number, page count, and section page count fields in the document body now show the page they are on, instead of the result saved in the file.
- 93fbd9b: Data-bound content controls open showing the current value of their custom XML or document property node instead of the saved text. Fixes #1684.
- f5cdd00: Paragraph formatting, such as indents, spacing, alignment, styles, and lists, now applies inside data-bound block content controls, and the bound text stays unchanged. In suggesting mode, indents, spacing, alignment, and styles become a suggestion that can be accepted or rejected. Fixes #1661.
- 98f3186: Text no longer disappears from runs, paragraphs, and tables whose markup is out of order, repeated, or nested, and repeated run, paragraph, and table properties now combine instead of only the first applying. Text in `w:t` without `xml:space="preserve"` now drops its leading and trailing spaces.
- 398963c: Formatting or clearing formatting at a caret inside a word applies to the whole word as one undo step, and a format painter click on a word with a tracked replacement paints the whole visible word.
- 5186d17: Replacing a checkbox content control's glyph with its checked or unchecked glyph now changes the checkbox state inside the control, and other replacement text is refused instead of emptying the control. Fixes #1144.
- 752d5fb: A long word with no break opportunity keeps its final period on the line, hanging past the margin, instead of moving it alone to a new line. Fixes #1639.
- 9e7a1ac: Justified and distributed lines with East Asian text give every character the same gap, including gaps next to punctuation, and spaces and automatic gaps between scripts take only a bounded share of the slack. Fixes #1542.
- a343e05: Lines drawn in a Chinese, Japanese, or Korean face that is taller than one em now take 1.3 times the height of that face, so documents that use such faces paginate correctly. A character in a run with the East Asian font hint that the East Asian face cannot draw now keeps the Latin face.
- 74b3b0e: In a collaboration session, moving a block toward the start of its container, or formatting text whose properties are stored out of order, no longer removes a neighboring block or property for every participant. A table moved after concurrent moves of the same table keeps the empty paragraph between it and the next table. Fixes #1572. Fixes #1606.
- f5cdd00: The Decrease Indent button state updates quickly when a long selection, such as a select-all in a long document, has no indented paragraph. Fixes #1660.
- d460053: Formatting stored on the default character style no longer changes text, so text keeps the size and color of its paragraph style.
- 3e928db: Distributed paragraphs stretch their final line, including table cells and passages beside floating objects. Fixes #1361.
- 9622f77: Distributed paragraphs spread their lines across every character in legacy compatibility modes and when the styles part defines run defaults, keep the letters of kerned runs together in modern modes, and center a line that has nothing to stretch.
- 752d5fb: A distributed line keeps the next word only when its spaces would lose at most a third of the stretch the shorter line takes, and hangs a final comma or period beside spaces at their limit. Fixes #1637.
- a990507: A distributed line with a tab stretches the text after its last tab from a left stop to the line end, and centers when that tab reaches a right, center, or decimal stop. Fixes #1541.
- b3f007c: Punctuation compression, kana compression, and hanging punctuation now turn on for documents whose default East Asian font is Osaka, Nanum Gothic, Klee Medium, Klee One, or a font named in East Asian characters, and turn off for Hiragino, PingFang, and Heiti unless the font table marks them as East Asian. Picking Osaka in the font menu now also sets the East Asian font. Fixes #1725.
- a4a765d: Documents whose default East Asian font is Noto Sans CJK JP now compress punctuation and shrink justified spaces like other Japanese defaults, also when the face is not installed and the font table has no entry for it. Fixes #1663.
- 00044e7: East Asian line-end punctuation hangs only where the line-start rules forbid it, at every alignment in legacy compatibility modes and in distributed paragraphs, kana compress to fit a line-start-prohibited character, and pair kerning leaves full-width East Asian text unkerned. Fixes #1574, #1575, #1577, #1578, #1581.
- fca265a: In documents with an East Asian language, a justified line shrinks its spaces to keep a line-end comma or period inside the margin, and hangs the mark only when the spaces cannot make room for it. Fixes #1605.
- 9e7a1ac: East Asian text on justified lines no longer spreads between its characters, and automatic spacing between East Asian and Latin text no longer opens, when the document's run defaults name no East Asian font. Fixes #1556.
- 677252d: Formatting at the caret of an empty paragraph applies to its paragraph mark as a document change with its own undo step, so Bold and other toggles turn off a format the mark already has. Fixes #1626.
- 7760eb5: When two participants type at the same place, each caret now stays after its own text, and later typing no longer lands inside text that was already typed. Fixes #1710.
- 598631e: Use authored text fonts for equation digits, except in bold math styles, and the paragraph font for unstyled normal text. Fixes #1307.
- f7baed2: An equation overline or underline keeps a fixed gap from the glyphs that it covers, and its stroke follows the rule thickness of the math font.
- f7baed2: Equation runs whose font slots name different faces render as math with their face, size, and math style instead of a text fallback.
- f7baed2: Inline equation fractions center their rule on the math axis, place their numerator and denominator by the math font constants, and add no side padding, so a line with a fraction is no taller than it needs to be; fractions in display equations keep their padded placement.
- 4d616ff: An equation whose runs differ in size no longer makes its line too tall: the first run keeps its full height, and a later, larger run adds only the height of its glyphs. Fixes #1540.
- 6505457: Equations space relations, binary operators, punctuation, fractions, and n-ary operators by their operator class, and a sign at the start of an argument or after another operator stays unspaced; a hyphen draws as the minus sign and `*` as the asterisk operator, and the saved text does not change. Fixes #1533.
- f7baed2: Equation runs that name a language render as math at their own size instead of a text fallback, and save keeps the language.
- f7baed2: Equation scripts draw at 73 percent of the run size in whole half points, or 60 percent inside another script, and superscripts rise a fixed share of the size, or higher over a tall base.
- 7e0a75f: Equation lines with scripts and fractions now take the height of their glyphs, later scripts and fractions take their offsets from the size of the first run, and multiple line spacing adds its share of the text height below an equation instead of keeping the equation as a minimum. Fixes #1591.
- f7baed2: Equation subscripts sit a fifth of an em below the baseline and keep a gap below a superscript on the same base, so a line with a subscript no longer gains extra height.
- 6505457: Equations with spaced operators paint each source run as one text span, and PDF export writes one text object per face and baseline, so pages with many operators paint faster and export smaller. Fixes #1560.
- c3e33c6: A fixed-height table row that ends a page now keeps its authored height with the table's bottom border below it, and moves to the next page when that border does not fit. A fixed-height row that opens a later page of its table grows by the extra width of the top border there. Fixes #1534.
- 31562fa: A fixed-height last table row keeps its authored height, with its bottom border placed below it and cell text aligned to the authored bottom. If the row does not fit with its border, it moves to the next page unless it starts the page, and repeated header rows that leave no room for the border are omitted in compatibility mode 15 and later.
- a67a4ed: Runs with `w:fitText` now take the width the property states, so a fitted phrase no longer wraps onto an extra line. Fixes #1646.
- 1c501ef: Documents that turn off automatic paragraph spacing now keep each paragraph's own space before and space after, including list items and paragraphs at the edges of table cells, headers, footers, and notes. An empty paragraph with a hidden mark before a table no longer keeps a blank line because of automatic space before alone.
- 924ec26: Compress spaces within each text passage so justified lines beside floating objects can keep the next word. Fixes #1360.
- 55e7541: Text whose font is written as a list, such as `Verdana, Geneva, sans-serif`, now renders in the first font of the list, and text whose font name no font can carry, such as `"Open Sans", sans-serif`, renders in Cambria instead of disappearing from PDF export.
- 5ffe967: Page numbers in header and footer frames that do not wrap text now sit at their frame position beside the header or footer text, instead of taking a line of their own.
- ad7c146: In documents that use the current compatibility mode, a line whose line spacing would reach into the footnote area now moves to the next page. A heading kept with a paragraph now returns to the previous page with the paragraph's opening lines when its footnote reference comes later.
- 0b4ada3: Pages with long footnotes now settle on one layout, so an edited document ends on the same pages as the same document opened fresh. Fixes #1747.
- 918aa35: A footnote cited beside indented text now continues on the next page instead of moving its paragraph, and a paragraph kept with the next one now moves with it when the next paragraph's space after does not fit above the footnote area. Fixes #1748
- 2b13781: A manual page break inside a text frame no longer moves the frame and the text after it to a new page.
- 233aeaa: Text in Garamond keeps the font's own line height when the font is not available, so its line spacing and page breaks no longer depend on the fallback font. Fixes #563.
- a67a4ed: List items in headers and footers now share one count across the document, so a footer list continues the header list instead of starting again at one. Fixes #1631.
- 802b03b: Headers and footers keep the automatic space after their last paragraph, so body text starts below the header and ends above the footer at the correct position.
- 3f3fc9a: Japanese kana no longer shrink in every overflowing paragraph when kana compression is enabled. Fixes #1303.
- fca265a: A combining kana voiced or semi-voiced sound mark takes a full cell in faces that space it, joins its base in faces that class it as a mark, and stays on the line of its base. Fixes #1576.
- 752d5fb: Kana compression keeps a kana and its spaced sound mark on a full line, and PDF text gives a kana and a joined sound mark as the precomposed character. Fixes #1638.
- 021c787: A keep-with-next paragraph or kept row before a table row that cannot break across pages and is taller than a page now moves to the next page instead of staying beside earlier content, and authored header rows no longer hold such a row on their page. Fixes #1529.
- 259b9e8: Follow the run language for hanging punctuation and fill the line before a hanging mark. Fixes #1323
- 37ef590: Long documents without East Asian text lay out faster again, because line layout no longer checks every word for East Asian text spacing.
- 752d5fb: In older compatibility modes with punctuation compression and an East Asian default font, a line at any alignment shrinks its spaces down to half the average character width of their font to keep one more word, unless the document balances single-byte and double-byte widths. Fixes #1635.
- 445382d: The Insert link context menu row and toolbar button now open the mounted link panel, and the context menu row shows the Ctrl+K shortcut. If no link panel is mounted, both are disabled with a reason and Ctrl+K is left to the browser. Fixes #1592.
- 4051150: Keep a list item in place when you switch it between bullets and numbers, using the indents of the list it leaves instead of default indents. Fixes #1705.
- f48510f: A list item with its own indent now moves to the indent of its new level when Tab, Shift+Tab, Increase Indent, Decrease Indent, Enter on an empty item, or `listItem.level` changes its level, and keeps its right indent. Fixes #1720.
- a886a00: Number list items correctly when several lists share one numbering definition and one of them restarts, and start each new list, and each list given a starting number, on its own. Lists that share a definition with no start override now continue one count, so lists that earlier versions started this way can renumber. Fixes #1597.
- 6a13d2f: A list item on a deeper level now counts the parent levels it skips, so the next parent item continues from there, and list numbers past 9999 show in full. Fixes #1662.
- a67a4ed: `LISTNUM` fields in the document body now show their list number, computed from the document's list definitions, also when the field has no saved result. Fixes #1644.
- 70b5641: Moving, deleting, double-click selecting, and format painting by word stop at both edges of every inline content control, including Shift selection and headers and footers. Fixes #1300.
- 3d74192: Allow paragraph alignment inside content-locked controls, including tracked changes. Fixes #1311.
- 01e6845: Refuse paragraph formatting other than alignment in content-locked controls with code `locked`, and let every participant edit, review, and accept or reject changes suggested during a collaboration session in every story, including headers, footers, and notes created in the session.
- f182c70: Allow alignment, indents, spacing, line spacing, and line and page break settings on paragraphs inside content-locked controls, plainly or as suggestions that can be accepted or rejected there, while styles, lists, direction, and tab stops stay locked. Fixes #1622.
- bd947a7: Preserve each item indent when converting mixed style-numbered and directly numbered items to bullets.
- 7e0a75f: In compatibility mode 14 and earlier, a repeated table header stays above a row that continues from the previous page when its next line or nested table does not fit below the header, and the rest of the row stays on that page. Fixes #1602.
- 1135d96: In compatibility mode 14 and earlier, a repeated table header stays above a row that opens with a nested table whose first row does not fit below it, also when the row is taller than a page, and that row stays whole past the bottom margin. Fixes #1582.
- 845e680: In compatibility mode 14 and earlier, a repeated table header stays above a splittable row whose first line does not fit below it, and that row stays whole past the bottom margin. Fixes #1565.
- 7408aad: An n-ary equation operator without an operator character draws and copies as an integral, and copied text, Markdown, PDF text, and accessible labels include each drawn n-ary operator. The equation popover disables replacement of an equation that has no linear form and shows the reason. Fixes #1564.
- c6f8f0f: The number at the head of a footnote or endnote now follows its renumbering. When a note was cited before an existing one, or the note number format changed, the notes area kept the existing note's old number until the document was reopened, while its citation in the text showed the new one.
- dbe57b9: Footnote and endnote numbering comes from each section's own note properties, including its start value, instead of the document-wide settings, and applying note properties to the whole document updates every section and keeps the values you did not change. Fixes #1527.
- 396296f: Keep text typed after a note reference out of the reference style and superscript. Fixes #1127.
- 233aeaa: Pages after a section's overflowing endnotes show the even or odd header and footer of their new page number. Fixes #515.
- 85f3a0f: Text typed after a note reference takes the formatting of the text before the reference, and toolbar presses there and beside locked content controls toggle the formatting that typing applies.
- b2f826b: In compatibility mode 15 and later, the content after a table whose last page leaves out the repeated header rows starts on the next page. Fixes #1559.
- c556512: Draw each supported equation run at its authored font size. Mixed sizes also set the equation line height.
- f182c70: Report a Paragraph dialog submission whose settings are already in force as a success with no change, as `can` already did.
- a886a00: Keep the number text, number formatting, symbol bullets, and indents of pasted list levels. Fixes #1596.
- 93fbd9b: Fields in pasted word-processor HTML stay fields, so a pasted table of contents keeps its entry styles and can be updated or removed. Fixes #50.
- 78abf89: PDF export draws highlight, shading, strikethrough, every underline style, and tracked-change marks continuously across the gaps of justified and distributed lines, as the editor does.
- cbff3e2: In a percentage AutoFit table whose cells state percentage widths, the columns that give way to a widened column now give up equal parts, so their text no longer changes their widths. Fixes #1754.
- b2213a6: When people type at the same place at the same time, your caret no longer jumps back into text you already typed. Fixes #1710.
- b2f826b: The first body row below a repeated table header reserves the wider of its own top border and the header's bottom border in compatibility mode 14 and earlier, and the border it shares with the row above it in mode 15 and later. Fixes #1561.
- b2f826b: In documents that declare compatibility mode 14 or earlier, or no mode, repeated header rows stay on a continuation page above a row that cannot split and does not fit below them, and that row runs past the bottom margin. Fixes #1538.
- 627e74a: A right-click (or Control-click on macOS) in document text outside the selection now moves the caret to the click, so the context menu acts on the text under the pointer instead of a selection elsewhere in the document. A right-click inside a selection keeps it.
- 6cf19f1: Right-to-left text beside a floating object fills the passage to the right of the object first and aligns each part inside its own passage, and square wrapping on the largest side with equal sides keeps text on the left in compatibility mode 15 and later. Fixes #1528.
- 1135d96: In compatibility mode 15 and later, justified left-to-right paragraphs beside floating objects compress their spaces also when they contain right-to-left runs. Fixes #1573.
- e16cdca: In a right-to-left interface, the vertical scroll bar of the editor viewport is now on the left, and a page wider than the viewport opens at its right edge. Fixes #1493.
- 8bc3cad: A section that authors its own footnote or endnote properties without a number format now numbers its notes in the default format instead of inheriting the document-wide format from settings.xml. A document whose settings use `chicago` for a title-page note no longer shows every body note as a symbol. The final section's note properties are also read from the body-level `w:sectPr` in the notes layout and NOTEREF numbering, as the note properties state already did.
- f182c70: Find the right header, note, section, or link for content another participant created during a collaboration session, so table controls, page setup, comments, custom nodes, and the content control at the caret act on it. Fixes #1633.
- fa9d0cb: Header STYLEREF fields that name a paragraph style now show the matching paragraph text for each page instead of the saved result.
- 0e0c430: Tables with an absolute width in older compatibility modes, and right-to-left tables, now align their borders and text with the text column edge.
- aa6e145: The table move handle shows again for the table that holds the caret after you drag a table to another page.
- 44647ff: Percentage-width, nested, and text-box tables now place their borders and text at the expected positions, including right-to-left tables.
- 6f4505a: In compatibility mode 14 and earlier, a page that holds a whole table row taller than the page keeps the first line of the first footnote that the row references. Fixes #1554.
- 6f4505a: In documents that declare compatibility mode 14 or earlier, or no mode, a text-only table row that cannot split and is taller than a page stays whole on one page and runs past the bottom margin instead of splitting. Fixes #1532.
- fa80cde: Pictures no longer blink while you type in a text box on the same page.
- a9c00f2: Applying many tracked edits in one transaction is much faster on long documents, especially when the batch also inserts content controls or splits paragraphs.
- 7539b23: With change tracking on, `Paragraph.split()` proposes each new paragraph mark, and `Range.insertBreak()` proposes page and next-page section breaks, as tracked changes that reject removes. Fixes #1617.
- e0c6488: Rejecting all changes after a table is inserted as a suggestion now gives back the original paragraphs, and a table inserted at the end of a paragraph no longer adds an empty paragraph after it. Splitting a paragraph right after a field that edits as one unit now keeps the whole field in the first paragraph. Fixes #1609.
- bafbf5a: Typing in large documents with tables, footnotes, and tracked changes responds faster, and saving does less repeated validation.
- 45cd6f8: The font notice lists a missing symbol face when a symbol in the document has no Unicode equivalent and would show as a missing-glyph box. Fixes #753.
- 94d7d1c: Table grid columns that no cell reaches no longer take width, so a one-cell row in a wider grid is as wide as its cell.
- bd3ffb7: Keep the hanging indent, number position, and number format of lists pasted from Word.
- 443b2ad: A header or footer page number in a text-wrapping frame without a set width now sits beside the text instead of taking a line of its own.
- Updated dependencies: @docx-editor.dev/i18n@2.34.0

## 2.33.0

### Minor Changes

- 0c90746: Add an Arabic interface translation, mirror the editor interface for Arabic and Hebrew, and export `localeDirection()` for composed hosts. Right-to-left text keeps its order beside floating objects and symbols, typed Arabic and Hebrew letters start a right-to-left run, and right-to-left sections place the first column at the right.
- 86b3e88: Picture edits on a chart are now refused whether it is drawn, shows its saved fallback, or shows a placeholder, deleting a chart removes it with its fallback, and `drawing.chart` is present on every chart drawing when the chart part can be read, with a new `shownAs` field that says how the page shows it.
- f85416f: A chart placeholder now carries the chart's title and plot types in `drawing.chart`, so a custom unsupported-content component can name the chart.
- 0c90746: `useChromeDir` in both adapters and `chromeDirection` in `@docx-editor.dev/i18n` report the direction the editor interface renders in, and a review column that scrolls sideways in a right-to-left interface keeps the page in view as the content widens.
- 22aee05: Large fonts can load after the document first paints: `cjkFonts()` does so by default, `googleFonts({ cjk: true })` serves regional Noto Sans faces for Chinese, Japanese, and Korean families, and `deferFonts()` moves any font origin to the background. Documents that use font resolvers also open sooner, because the text shaper downloads alongside the fonts.
- e914152: Let custom `UnsupportedElement` components also cover drawings that render without some features, and report how completely each drawing renders. A custom component that renders nothing now keeps the built-in placeholder or drawing visible.
- 469350a: The font picker lists a standard font that no font source serves only when the computer has it installed, and `packagedFonts()` serves Helvetica with the Liberation Sans faces of Arial. `PackagedFontsFragment.supportedFamilies` is now typed as `readonly string[]`, because it can list aliases such as Helvetica.
- f85416f: A drawing group with more than one picture now renders every picture, in document order with its own crop, together with its shapes and text box text, on screen and in PDF export.
- 26b5382: Edit text boxes in headers and footers: double-clicking one opens its header or footer, where you can type, format, paste, move, resize, and delete the box as in the body, including during collaboration. Legacy VML text boxes now move and resize, inline text boxes resize, and typing in a header or footer repaints only the header and footer of each page.
- 1df327c: Honor the noColumnBalance compatibility option in documents saved in compatibility mode 14 or earlier, or with no declared mode, and keep continuous sections below all preceding columns.
- f85416f: Glow, inner shadow, reflection, soft edge and bevel rim effects, WordArt outside watermarks, and EMF and WMF pictures in PDF export now render through `drawingModule()` from `@docx-editor.dev/pro/drawing`, which `reviewModule()` also installs. Without the module, shapes paint without these effects, WordArt keeps its placeholder, and the editor still rasterizes EMF and WMF pictures.
- 2b4c7b8: Render authored diagonal cell borders in the editor and PDF export.
- 0c90746: `useReviewRailMetrics` reports the page side of the review column as `side`, `LocaleProvider dir="ltr"` keeps a left-to-right interface on a right-to-left host page, and the review column and navigation pane follow an inherited host page direction.
- 0c90746: `blankDocumentBytes({ direction: 'rtl', bidiLanguage })` starts a new document right to left, and the header and footer hover hints follow the interface language.
- 0c90746: In a right-to-left interface, the comments and changes column sits on the left of the page, with its markers, add-comment button, and rulers mirrored to match.
- 0c90746: Ruler numbers count from the margin where the paragraph starts, the right margin for right-to-left paragraphs, and a right-to-left interface shows the vertical ruler on the right.
- f85416f: Render SmartArt diagrams, drawing canvases, legacy shape groups, all preset shapes, custom curves, gradient and pattern fills, shadows, glows, dashed and compound outlines, and all line-end types read-only in the editor and in PDF export, with pictures and text boxes in their own shapes and EMF and WMF pictures as PDF vectors. The new `drawingModule` from `@docx-editor.dev/pro/drawing` renders charts (including radar, bubble, stock, and of-pie charts with trendlines and error bars) and lays out SmartArt saved without its drawing, and PDF export includes it.
- f85416f: Documents that set the option to move the paragraph mark after a page break onto the next page now keep that mark as a line at the top of the new page in older compatibility modes.
- 241085f: Accepting and rejecting tracked changes now resolves formatting with its paragraph mark, nested changes, table and list changes, moves, content controls, fields, equations, and comment text as one decision, and counts changes the same way in every list. A change that stays pending reports why through the `reviewChangesResolved` event, `reviewCodeOfSkip`, and the new `review.locked-content` and `review.bound-content` codes. Fixes #1458, fixes #1459, fixes #1460

### Patch Changes

- ba742d7: Avoid duplicate export warnings for legacy drawings selected from alternative content while retaining page locations.
- f85416f: A floating object anchored after a page break in its paragraph now appears on the page after the break.
- f85416f: An empty paragraph that holds only one floating object now moves its paragraph mark below that object when the object leaves no room beside it, as a paragraph with several floating objects already did.
- f85416f: ASK and SET fields no longer show their stored result in the document text.
- b9cbb36: Table AutoFit now counts adjacent East Asian punctuation pairs at their compressed width when it sizes a column to its widest line.
- f85416f: An AutoFit table column no longer widens for content that fits once a negative paragraph indent moves it into the cell margin.
- 2677e94: Autofit table columns no longer widen for spaces that open a cell, keep `w:noWrap` cells at their preferred width, and size first-line indents by the document's compatibility mode. A top-level autofit table whose absolute width is past the text column is laid out at that width.
- f85416f: An AutoFit table whose stated width already exceeds the text column now widens to keep a word that cannot break on one line, instead of splitting the word.
- f85416f: Text with an automatic colour on dark character or paragraph shading now renders white in the editor and in PDF export.
- 9b1cfbc: Speed up deleting many comment threads and replies in one batch.
- 3933348: Inline pictures in the main document text that are wider than the text area extend into the left and right page margins instead of being cut at the text edge.
- f85416f: A paragraph that holds only a page break stays at the end of the page when its line fits, so it no longer leaves a blank page.
- de9e468: Make repeated text measurements in the browser faster.
- f85416f: A wrapped picture in a table cell now stays inside its cell: a negative offset stops at the cell top, and the row grows to hold the whole picture.
- b9cbb36: Inline pictures in table cells that are wider than the cell text extend over the cell margins and are cut at the cell edge instead of the text edge.
- f85416f: Centered and right-aligned lines now ignore all of their trailing spaces when they align their text, at a line wrap and at the paragraph end.
- 86b3e88: Chart data labels show their own saved text, wrap at a fifth of the chart width, keep labels moved by hand where they were placed, and use the theme's complex-script and East Asian fonts; 3-D pie charts size their pie and labels to match the saved layout more closely.
- 86b3e88: A click now selects a chart as an object without handles in every state, so Delete removes it, a chart whose fallback picture does not load shows a chart placeholder that says the chart is not shown, and copy or cut of a selection that includes a chart is refused. The editor and PDF export no longer wait for a drawn chart's fallback picture, and Markdown export leaves out a chart whose fallback picture does not load in time instead of failing.
- 41059e7: Use legal CJK paragraph breaks for table autofit minimum widths. Preserve contextual unwrapped maximum widths, paragraph-wide dash cuts, and zero-width-space handling.
- cf213e9: Table AutoFit minimum widths use the compressed width of adjacent full-width punctuation that shares a line. Fixes #1468
- d09efc6: Add automatic spacing between East Asian text and Latin letters or digits.
- d19e13b: East Asian punctuation now compresses to fit a line only in justified paragraphs, so left-aligned, centered, and right-aligned paragraphs wrap instead.
- 981b790: Add automatic spacing between Latin text and the East Asian text after it for common fonts that a substitute font draws.
- 8b69cf0: Collaborators see the same document after concurrent decisions on tracked changes and concurrent typing near moved or repaired text, and an emoji that concurrent edits split no longer stops the document from saving.
- f85416f: Text now wraps around the authored contour of a tight or through floating drawing that is stored with a compatibility fallback, instead of around its whole box.
- f85416f: Triple and thin-thick paragraph and page borders now draw each stroke and gap at its authored width in the editor and in PDF export, instead of an even double line or a dashed line.
- f85416f: A paragraph below one whose space after contextual spacing removes now keeps only the part of its space before that exceeds that space after.
- 6a1464d: Keep the first line of a continued section inside its page content area.
- f85416f: A continuous section now wraps its text around text frames from the earlier section on the same page instead of starting below them, and an empty section mark that anchors those frames keeps its line.
- f85416f: Text that a tight or through wrapped object leaves no room beside now moves down one line at a time until it clears the object, never puts a character into a gap narrower than that character, and horizontal rules keep their line beside floating objects.
- f85416f: Justified Cyrillic text now compresses its spaces to keep a word on the line, as justified Latin text already did.
- f85416f: A tab on a line that ends short of the right edge now moves to the next line when its next default stop lies past that edge, instead of stacking at the edge.
- f85416f: Charts now draw logarithmic value axes, PDF export keeps the opacity of each gradient stop, and EMF and WMF pictures over the image size limit stay refused in PDF export instead of replaying.
- 175c654: Large documents with pictures, charts, and diagrams no longer block the page while they open: a picture that finishes loading during the open is shown when the open completes instead of laying the opened pages out again.
- f85416f: Charts now format elapsed times, fractions of a second, and pie and legend category labels, and place monthly and yearly date axes at even steps. Malformed TIFF, EMF, WMF, and WordArt content can no longer stall or exhaust memory, and a filled shape with a double outline paints its fill once. A drawing record's `placeholderGraphicKind` is now typed as `DrawingPlaceholderKind`.
- cdd42c3: Curly quotes in runs with the East Asian font hint now compress beside East Asian characters, so these lines no longer wrap early.
- b9cbb36: Documents whose defaults name no East Asian font no longer compress East Asian punctuation to fit a justified line or hang punctuation past the margin.
- f85416f: EMF pictures that map their own window and viewport now draw in place instead of shifted off their frame, and an EMF stored under a `.wmf` name draws by its contents.
- 86b3e88: Exports no longer fail with a resource timeout when a slow layout pass uses up the resource time limit while shapes or charts are still settling.
- f85416f: The document's first paragraph no longer takes automatic space before when a tall header pushes the body below the top margin.
- f85416f: A floating table positioned relative to the text that comes directly before an ordinary table now stays at that table's place on the same page, and the ordinary table moves below it.
- 2677e94: A floating table with no vertical anchor now measures its vertical offset from the top margin instead of from the text before it.
- 2677e94: Floating tables no longer cover the text around them near page and column bottoms, adjacent floating tables with the same position stack into one table, and an edit near a page-positioned table or picture lays out the same as opening the document.
- ba742d7: Prevent foreign XML properties from changing floating table placement and stacking.
- 0c90746: Times New Roman version 7 lines take their legacy line spacing, plain characters in symbol fonts draw the symbol, and European digits in Arabic right-to-left text use the run's Latin font and line height.
- 469350a: A Latin font picked for East Asian text no longer replaces its East Asian font, and the font picker shows the East Asian font of a selection that contains East Asian text. Background font loading keeps the configured default font and reports every failure.
- fbc0d7e: The font picker shows and changes the font that East Asian text is drawn in, instead of the Latin font of its run.
- f85416f: A text frame without a set width that holds one single-line paragraph now fits the width of that line, so text beside it wraps at the right place.
- f85416f: A text frame with a negative vertical offset from its paragraph now sits above that paragraph, no higher than the page top, instead of flowing as ordinary text.
- f85416f: Embedded object previews inside text frames now draw at the frame's position instead of disappearing and leaving an empty line in the text.
- f85416f: Line ends of lines inside a scaled drawing group keep their own size instead of growing with the group.
- f85416f: Outlines of shapes inside a drawing group keep their own line width when the group is scaled, instead of growing or shrinking with the group.
- f85416f: Pictures inside a drawing group that have a solid outline now render with that outline, instead of the whole group being left out.
- b9cbb36: A justified East Asian line can now hang its final punctuation mark past the margin and compress the punctuation before it in the same line.
- b9cbb36: Line-end punctuation now hangs past the margin only in justified paragraphs, so Latin punctuation in East Asian language runs stays inside left-aligned, centered, and right-aligned lines.
- b9cbb36: Inline pictures in headers and footers that are wider than the text area extend into the left and right page margins up to the paper edge instead of being cut at the text edge.
- f85416f: A text frame with a set position and width in a header or footer now sits at its offset from the next paragraph or table, without taking room in the header or footer.
- f85416f: A header text frame with the default wrap setting no longer pushes the page body down.
- 86b3e88: Header picture watermarks whose picture frame template omits its formulas now render behind the text in the editor and in PDF export. Fixes #1001
- ba742d7: Keep header and footer text boxes editable after document pagination changes.
- f85416f: A table row marked hidden whose cells show nothing now takes no space on the page.
- f85416f: A line that holds only a soft hyphen or a zero-width character now takes the paragraph mark's height, like an empty line.
- f85416f: In documents saved in older compatibility modes, an inline picture that starts a line now stays on that line beside a floating table or picture even when it is wider than the space there, instead of moving below it.
- 3933348: Reduce layout work on lines that contain no inline picture.
- f85416f: A justified line that ends at a line break or a tab now compresses its spaces to keep its last word, instead of moving the word to a new line.
- f85416f: A keep-with-next paragraph before a section's empty closing paragraph now stays on its page, so a new-page section no longer leaves a blank page before it.
- b9cbb36: Text that East Asian line-break rules keep together now breaks at its last fitting character when it is wider than a whole line, instead of running past the margin.
- f85416f: Text after a page or column break that opens its paragraph now takes the paragraph's first-line or hanging indent.
- ba742d7: Keep text clear of leading paragraph-relative pictures after page breaks.
- 7265b38: Fix text overlapping leading floating pictures when paragraphs have spacing before them.
- f85416f: A custom left tab stop past the right indent now places the text after it on the same line, as in table-of-contents entries, instead of moving that text to a new line.
- f85416f: In documents saved in older compatibility modes, a column break at the start of a paragraph no longer leaves an empty line at the bottom of the column it ends.
- f85416f: More legacy shapes paint: paths with omitted coordinates, flat coordinate extents, explicit solid fills, through wrapping, shapes placed against their paragraph by name, and groups that hold a picture beside their text.
- f85416f: List numbers no longer take the underline of their paragraph mark; only an underline set on the numbering level underlines the number.
- 89b1ef0: Fit East Asian punctuation on lines that also contain Latin words or digits, without changing the widths of those words.
- f85416f: Left-aligned tables whose vertical cell borders differ in width now center each border on its column line and measure the cell margin from it, and the widest top border in a table's first row moves the text of every cell in that row down.
- f85416f: Paragraphs with a negative left or right indent now extend past the column edge also on pages that hold a wrapping picture or shape.
- f85416f: A wrapping picture or text box that a negative offset lifts above its paragraph no longer starts above the top margin in documents saved in compatibility mode 15 or later, and a top-and-bottom box now moves the earlier lines it covers below it.
- f85416f: A `num` tab stop in a paragraph without a list number now acts as an ordinary left tab stop.
- b0c962c: Fix the menu bar, link popup, header and footer options, note options, content control inspector, and dropdown menus staying open when you press the document.
- fc28dba: Open documents with large, markup-dense parts faster by reading their XML in one pass. Fixes #1464
- c82ecbc: The page counter shows the full page count as soon as a large document finishes laying out, and after edits that move pages.
- f85416f: A floating table positioned on the page or margin directly before an ordinary table moves the earlier text on its page below it, while a floating table positioned against the text takes the ordinary table's place.
- f85416f: Text before a text frame positioned on the page or margin now wraps around that frame when both share a page.
- f85416f: A page- or margin-anchored floating table that spans the text column now moves earlier lines on its page that it would cover below it, along with any text-anchored table that follows it.
- f85416f: Paragraph borders with a shadow now draw the shadow bands on the right and bottom edges and take the extra height the shadow adds, and left and right paragraph rules sit at their measured distance from the text.
- f85416f: PDF export now draws TIFF pictures, including black and white fax-compressed scans, and embeds grey and colour PNG pictures without decoding them, which makes exports with many scanned pages faster and smaller.
- f85416f: PDF export draws the underline of an underlined tab, so form lines made of tabs appear.
- f85416f: A line holding an inline picture under multiple line spacing no longer moves below a floating picture of the next paragraph that only touches it.
- 86b3e88: Unsupported drawing placeholders take their label from one translation key per kind, `image.placeholder.<kind>`, which replaces `image.nonPictureGraphic`; move an override of the old key to the new keys.
- b9cbb36: Justified East Asian lines now compress punctuation on every blank side, including both sides of adjacent marks, and can fit up to nearly one more full-width character.
- f85416f: Text after a column break in a narrower column no longer moves to the next page early.
- aaf6c34: Remote carets no longer slow the editor in long collaborative documents, and a collaborator's caret no longer lands on the later of two paragraphs that came to share an id. Fixes #1498
- 0c90746: The review column moves with the page in the same frame when the pane opens or closes, and the add-comment button keeps clear of cards and markers, responds to a press, and keeps no hover color after a tap.
- f85416f: Shape outlines without a join now draw round corners, and a miter join without a limit uses a limit of eight line widths, in the editor and in PDF export. Fixes #1321
- 0c90746: In a right-to-left interface, document text in the navigation pane, review cards, and link popup keeps its own reading order, and review dates follow the interface language.
- 0c90746: A justified right-to-left line with nothing to stretch, such as one word before a manual line break, stays at the right edge.
- 0c90746: Match reference layout for synthesized bold widths, table rows under a larger end-of-cell mark, list numbers that hang into the margin or sit in narrow right-to-left cells, numbering across vertically merged cells, lines under reduced line spacing, and justified right-to-left lines. PDF export now draws the numbers of empty list paragraphs, Webdings and Wingdings 2 symbols, and compound borders as parallel lines.
- 0c90746: In a right-to-left interface, submenus open to the left and take the left arrow key, the header, footer, and note bars mirror, and link address fields read left to right.
- 0c90746: In a right-to-left interface, the navigation pane moves the page away from its own side instead of under itself, a review column that scrolls sideways opens with the page in view, and the Vue review rail detects its compact mode correctly.
- c72b146: Document search no longer keeps a list of story paragraphs for every revision that the undo history holds.
- e01c2d9: `findMatches` builds each paragraph's searchable text once per paragraph node instead of once per query, so a paragraph an edit did not touch keeps its text across revisions. A host asking many queries of one document paid a walk of every story and a rebuild of every paragraph's text for each one: about 33 ms a query on a 120-page document with footnotes, now under 1 ms. The answers are the same.
- 2677e94: An empty paragraph that ends a section no longer pushes footnotes off its page, and before a section that starts on a new page it no longer draws borders or shading or adds a blank page.
- f85416f: Synthesized small capitals now take 0.8 of the run size rounded to a whole half-point, so lines with small caps wrap where the source document wraps them.
- f85416f: Spaces in synthesized small caps now take the small capital size, so small caps lines keep their source width.
- 0c90746: Kerned text applies the font's kerning pair between a space and the next letter, so kerned headings break their lines where the source document does.
- f85416f: Table rows now keep their correct heights when a vertically merged cell starts inside another merged cell and ends below it, and merged cells whose last row has an exact height are clipped at that row instead of growing an earlier row.
- 57819e9: Indent, outdent, Tab, Enter on an empty item, and the Bullets and Numbering toggles now work on a list item numbered through its paragraph style, such as List Bullet. Fixes #1461, fixes #1462
- f85416f: Text after a centered, right, or decimal tab now aligns together with the inline pictures in the same segment.
- f85416f: An ordinary table whose top falls inside a page-positioned floating table that spans the column now starts below that floating table instead of under it.
- ee62d4a: Tab and Shift+Tab in a table cell move to the next or previous cell and select its content, Tab in the last cell adds a row, and Option+Tab or Ctrl+Tab types a tab character in a cell.
- f85416f: Percentage cell widths in a table that states no width of its own now share the text column, instead of being ignored in favor of equal columns.
- f85416f: A horizontal border between two table rows now reserves the width of the rule it paints, also when one side of the boundary sets its border to none or authors a narrower rule.
- f85416f: Every cell in a table row now starts its text below the row's largest top cell margin, so a cell with a smaller top margin no longer sits higher than its neighbors.
- ba742d7: Prevent foreign XML properties from changing table widths, cell margins, and row geometry.
- 2677e94: Text-anchored floating tables break across pages, and split table rows keep their minimum height on the next page. Fixes #1489
- 2a72389: A drawing wrapped top and bottom and offset from its paragraph keeps its band where the drawing is painted when its anchor sits on a later line of the paragraph, so the paragraph's own lines that the band crosses move below it instead of running under the drawing.
- 6691767: Lines before the anchor of a drawing wrapped top and bottom and positioned from its paragraph now move below the drawing when its band crosses them.
- f85416f: An underline element without a style value no longer underlines text; it only recolours an inherited underline.
- ba742d7: Show a replaceable placeholder when visible alternative drawing content cannot render, while preserving its source and layout.
- ba742d7: Keep documents usable when unsupported header or footer drawings block the entire body area.
- f85416f: A text box whose text does not wrap grows only to the column width, and a longer line wraps there.
- f85416f: Paragraphs in a vertically merged continuation cell no longer take a list number.
- f85416f: Legacy shapes filled with a picture now draw that picture, and legacy shape groups that hold a picture keep their other shapes in front of or behind it.
- 24fdb13: Render legacy text boxes on ovals, rounded rectangles, and preset shapes, with turned boxes, vertical text, dashed outlines, shadows, and boxes that fit their text, in the editor and in PDF export.
- f85416f: Left-aligned tables whose outer vertical border is wider than their inside borders now center every vertical border on its column line, so cell text no longer starts too far left.
- f85416f: PDF export and the editor now draw the text of WMF pictures in the character set and face their fonts name, so Arabic, Hebrew, Cyrillic, and East Asian labels no longer turn into Latin letters.
- f85416f: With 1.5 or double line spacing, a floating picture now moves a line only when it overlaps the line's text or picture, not the extra space the line spacing adds below it.
- Updated dependencies: @docx-editor.dev/i18n@2.33.0

## 2.32.0

### Minor Changes

- b16195d: Packages ship task recipes in `docs/`, `DocxEditorReview.Draft` takes the host's position and can render inside custom cards, and review writes such as accept, reject, and comment no longer scroll the page. Editing API tracked changes save their dates to the second like editor edits, and refusals and toolbar reasons name the API to use instead.
- bad7784: Add compound UnsupportedElement renderers in React and Vue for generic unsupported OOXML content and existing drawing/equation fallbacks. Match source metadata, reserve layout dimensions, and preserve custom component state across repaints without changing saved content.
- b27446d: The editing API adds `Range.getTextRanges`, `Paragraph.getTextRanges`, `Range.expandTo`, and `Range.getRange`, so an agent can split a paragraph into word ranges and replace, delete, or insert after a run of words. `Range.getReviewedText` and `Paragraph.getReviewedText` read text as if every pending tracked change were accepted or rejected, and `Range.contentControls` and `Paragraph.contentControls` list the content controls a range or paragraph overlaps.
- e63b697: Add `setFonts()` to replace host fonts without resetting document edits, selection, or undo history.
- 9770e78: Merge and split table cells from the context menu, the table toolbar, and the automation object model through `Table.mergeCells` and `TableCell.split`. Column insertion, deletion, and resizing work on tables with merged cells.
- fb28d79: The `insertInlineContentControl` operation accepts a `revision` to propose the control as a tracked insertion, and `insertCustomNode` proposes the node as a tracked insertion in suggesting mode.
- 59e913c: Readers can select and copy text in viewing mode, and `snapshot().selection`, the `selectedText` query, and `getSelectionPlacement()` report that selection. Edits stay refused. Fixes #1455

### Patch Changes

- 017aaab: Fix missing embedded pictures in cached complex field results, including nested results.
- c85001c: Fix table pagination around wrapping pictures, oversized rows, captions, repeated headers, and empty header frames.
- 6df9b17: Preserve authored paragraph spacing at later column starts in continued regions.
- b192207: An inline `contentLocked` control can now be removed as a whole: by deleting its paragraph or table, by a selection across paragraphs, by typing over it, or by rejecting the insertion that holds it. In suggesting mode and through tracked editing, deleting the whole control proposes its removal. Joining two paragraphs next to a locked inline control is no longer refused. Fixes #1425, fixes #1427
- e658e4b: Fix extra or missing blank pages around continuous section restarts and restarted odd-page or even-page breaks.
- 0b9a319: Text typed right before or after a locked inline control, such as a custom node, now takes the formatting of the text beside the control instead of the control's own, and the toolbar shows that formatting at the caret.
- a91ff98: Copied pictures with an extension-style content type, such as `image/.png`, now carry the standard image type, so earlier editor versions also paste them.
- 1b19b22: Fix documents that stay gray and reject clicks after an external file refresh.
- 8759fed: Preserve empty-paragraph line height and wrapping below full-width floating tables.
- 7fda473: Restore paragraph spacing in continued columns and empty-paragraph placement below full-width floating tables.
- 8f541b3: Pictures whose content type carries the file extension, such as `image/.jpg`, now survive copy and paste, and documents that also declare a conflicting standard type still open.
- 017aaab: Fix extra pages after continuous sections with multiple columns. Keep paragraphs below preceding content when they move between columns.
- 9d171a6: Correct table border spacing, floating-table wrapping, rotated inline picture dimensions, and header drawing positions and text clearance.
- 90d101e: Text formatting over a selection that includes a content-locked control is now reported as unavailable by `can()` and the toolbar, and `exec` returns `ok: false` instead of reporting success with no change. Fixes #1426
- 3464f5e: Long documents take input as soon as their first pages show while the rest lays out in the background, and typing, new paragraphs, and accepting or rejecting all tracked changes are faster in long documents. A cross-reference whose target appears later in the document now updates after edits made right after opening.
- 7701301: Start continuous sections below all in-flow columns on the final page of a preceding multi-page section.
- 90370ef: Honor authored footer PAGE frame positions and keep supported exact-height floating frames out of normal footer flow.
- e14f744: A custom node inserted into a paragraph that held no control now appears in the review list at once. Fixes #1428
- c85001c: Fix blank pages and header selection after section numbering restarts, and missing borders beside omitted table cells.
- 73169ac: A tracked deletion or replacement that covers an equation now proposes removing the whole equation. Before, it struck the text around the equation and left the equation in place. Fixes #1424
- 500a5f0: `@docx-editor.dev/core/editor` exports `observeUnsupportedElements` and the unsupported-element types, which the React and Vue adapters now import from there.
- b6625f4: Lines now break after zero-width spaces and after a dash that starts a run, and Khmer and Myanmar stacked consonants and Myanmar spacing vowels stay together on one line.
- Updated dependencies: @docx-editor.dev/i18n@2.32.0

## 2.31.0

### Minor Changes

- f19be09: Add bookmarks: show, insert, delete, and go to bookmarks in the editor and the automation API.
- 61aa80e: Support picture insertion in collaborative automation runtimes and expose specific refusal reasons for scripted edits and review actions. Fixes #1348
- ffbe8cf: The Add comment control is disabled until something can open a comment draft, and the `useCommentDraftRequest` hook lets your own comment UI serve it.
- bc6b51a: Render text and picture watermarks in the editor and PDF export, and add a Watermark dialog.
- 2741998: Support pop-out windows and iframes while preserving edits, selection, undo history, and collaboration when the editor moves. Fixes #1312
- 02b31d7: Long documents with justified text, footnotes, tables, and SimSun text now break lines and pages more accurately. PDF export now completes long documents and uses installed Garamond and large CJK fonts.
- 173b73c: Show the applied paragraph spacing in the line-spacing menu. Expose the active language through `useTranslation().lang`.
- e42431e: Explain document opening failures in a customizable React and Vue dialog with stable error codes.
- bc6b51a: Show picture insertion failures in a customizable editor dialog.
- f94c8a5: The `replaceMatch` command now replaces a found match without moving the selection or the page, and records a tracked replacement in suggesting mode. Activating a review item with `reveal: false` no longer scrolls the page.
- 1bf0015: Group tracked replacements into one review item and navigation stop by default. Set `pairReplacements: false` to list each change separately.
- 72f2cc3: Group review decisions into one undo step. Keep note and comment removal with its related text edit during undo.
- 784b7d7: Preserve authored vector line caps and round or bevel joins in SVG and PDF output.

### Patch Changes

- 23b9fcf: Comments and replies created through the editing API now record when they were written, so `creationDate` reads a date and saved files keep it.
- a15181f: Preserve bookmark copies outside replaced text, and remove old copies when you move a bookmark across document stories.
- a15181f: Preserve protected bookmarks when a move or deletion targets locked or bound content controls.
- 722e648: Export the `TextMatch` type from `@docx-editor.dev/core/editor`, next to the other editor search and highlight types.
- 504a0e2: Allow equation editing with shared default control properties and preserve size, language, and complex-script italic during layout. Fixes #1335
- 504a0e2: Allow equation editing with shared default run formatting and apply run sizes during layout. Fixes #1340
- adee88a: Show merged cell text through every fixed-height row it covers and clip it at the bottom of the last row. Fixes #1305
- 8f68066: Report font shaping byte-limit refusals through the host font-error callback while retaining fallback measurement.
- 3c6a0d3: Inline pictures can change their text wrapping, and a floating wrap keeps the picture in place on the page.
- aaebb18: Open long documents faster and keep editing, review decisions, comments, and scrolling responsive in documents with thousands of pages, tracked changes, and footnotes. Pages with footnotes now paginate the same after edits as when the saved document is opened again.
- a15181f: Fix early line breaks before Latin punctuation in paragraphs with an East Asian run language.
- b5f9eff: Refuse control removal in suggesting mode. Support Ctrl+Backspace and selection deletion for selected content-locked controls.
- 29accef: Select adjacent content-locked controls before deletion, and refuse removal when the control itself is locked. Fixes #1299
- 68ee15c: Render equation structures with control properties and preserve those properties on save. Fixes #1306
- aaebb18: A font that is not available now falls back to a face of the same kind (serif, sans-serif, or monospace), and the editor draws that text with the same face it measures, including with a fixed font configuration such as `defaultFonts`.
- d92a3ac: Align text separately on each side of floating pictures and honor largest-side wrapping. Fixes #1351
- 05e53d3: Keep full-width punctuation pairs compressed when a full-width colon moves a line break.
- 17a2495: Compress full-width punctuation pairs only within one line and restrict hanging punctuation to justified paragraphs. Fixes #1302
- 7cd3776: Save long documents in short tasks and reuse unchanged paragraphs and table rows.
- Updated dependencies: @docx-editor.dev/i18n@2.31.0

## 2.30.0

### Minor Changes

- 8488733: Set `contentLockPolicy.allowFormattingInLockedContent` in `createDocxEditor`, `createServerAutomationHost`, or the React and Vue `contentLockPolicy` prop to let users format content-locked controls while their text stays protected.
- f09b44b: Add the `fontShaping` option, which sets the largest font file that text shaping accepts, separately from font loading limits.
- 4d55c5b: Set `lockedControlNavigation: 'atomic'` in `createDocxEditor`, or the React and Vue `lockedControlNavigation` prop, to make arrow keys, Shift selection, and clicks treat a content-locked inline control as one unit.
- 0c1b370: Apply both runs’ kerning thresholds and require an East Asian font as the default East Asian face for full-width punctuation compression, while honoring `w:noPunctuationKerning` and preserving Latin font kerning. Keep kana advances on non-full lines and preserve authored text, formatting, and collaboration operations.
- 306337a: Preserve supported equation run formatting and bars while refusing compact replacements that would discard source properties.

### Patch Changes

- bf0eb44: Keep cells inside their row bounds when merged text extends a table with cell spacing.
- 78a6f6a: Keep the visible part of a text line in a fixed-height table row without changing its authored height.
- 7d53f73: Paint the selected TrueType collection face while preserving its tables, including face signature tables.
- b25afe8: Stop stale font error delivery after a listener replaces the document or destroys the editor.
- b25afe8: Discard deferred font errors after document replacement or editor destruction.
- 38ce956: Release offscreen image elements and URLs, then recreate them when you return to the page.
- d5b1fdc: Render Office Math letters with their mathematical style while preserving source text and normal-text runs.
- 926bcdc: Refuse conflicting content control deletion and insertion before changing the document.
- 926bcdc: `insertContentControl` with `returnHandle`, and Office.js `range.insertContentControl()`, return a handle to their own control when one batch creates several controls.
- 49fe893: Hash complete blocks directly from the caller's byte view and allocate only the 64- or 128-byte padding tail. Preserve digest encoding, native hashing, and caller bytes while avoiding a payload-sized copy in the pure SHA-256 path.
- 7d53f73: Keep complete font collections for first-face painting and preserve selected signature tables for other faces.
- 306337a: Keep equations with unknown run properties or structure children in the bounded fallback.
- b0abf51: Editors report session starts and ends, active editing time, committed edits by origin, and each `save()` call, and telemetry records them as events and metrics for session counts, edit failure rates, and save success rates.
- f6b64cc: Use the authored hAnsi face for curly quotes without an East Asian font hint, while preserving complex-script overrides.
- 4c9da7e: Use the authored hAnsi face for en and em dashes, ellipses, low quotes, and middle dots beside Han text without an East Asian font hint. Fixes #1301
- bf0eb44: Keep text and cached fields visible when protected vertically merged body cells continue across pages. Measure the carried cursor again after each page cut and grow the last non-exact row for the remaining text.
- Updated dependencies: @docx-editor.dev/i18n@2.30.0

## 2.29.0

### Minor Changes

- e3f8337: Failed opens, refused edits, and skipped tracked changes now carry anonymous failure detail: the engine reason, the role of the part, the class of an unexpected exception, and the kind of tracked change. An open or a command that throws is now reported too.
- e3f8337: Report undo history and custom node payload diagnostics in the anonymous diagnostics stream, add the bucketed document shape to opened documents, and stop including font family and part names in font error messages.
- e3f8337: Report anonymous diagnostics with stable codes and fixed hints when a document fails to open, an edit or tracked change is refused, or a font fails, through `editor.on('diagnostic')` and a module `onDiagnostic` listener. Open failure messages no longer include names from inside the file.
- e3f8337: Editors report an anonymous `performance` diagnostic once per minute of use, with the time from a key press or click to the next frame and the engine layout and paint times, and the telemetry package records it in a new `performance` area.
- b6fdbf5: With paragraph marks shown, page breaks, column breaks, and section breaks show a labeled dotted line that names the break type.

### Patch Changes

- e3f8337: A collaboration status diagnostic reports a connect time only when the editor saw the room join, so a room that was ready before the editor attached no longer reports a connect time near zero.
- 75a3ce3: Text after a column break at the start of a paragraph now gets the paragraph's space before in the next column or page.
- f90ab3a: Copying a selected computed field now copies its whole result as plain text. Fixes #1245
- 838394b: Fix copied header and footer field results that repeat across pages.
- 7146830: The first paragraph of a document no longer starts below the top margin when it uses automatic space before.
- f397ea3: A table row with an exact height taller than the page now fills a page instead of failing the whole layout. Fixes #1220
- 3741111: Table rows no longer grow by an extra line when a cell hides its end mark and ends with an empty paragraph.
- 6dd82b5: Justified lines keep a word that contains a no-break space on the line when its spaces can shrink to fit.
- 6dd82b5: Justified lines that contain a tab keep their last word on the line when the spaces after the tab can shrink to fit.
- 4270ac9: Exact line spacing keeps the font baseline under `w:noExtraLineSpacing` in every compatibility mode, including mode 15. Fixes #1205
- 15bcf38: Lay out documents whose nested table rows, cell pictures, balanced column sections, or chains of wrapped floating objects do not fit on one page, instead of rejecting them. Separate table rows by their cell spacing, and drop hidden empty paragraphs before tables.
- 2f60b53: A page break directly followed by a line break no longer starts a new page, and a paragraph that opens with a column break keeps that break on a full page or column. Fixes #1219. Fixes #1222
- e3f8337: Inserting a picture while a picture is selected is refused with a clear reason, the toolbar button explains it, and refused picture inserts and replacements now reach diagnostics.
- 388c278: Table rows keep a minimum height when you drag their border, so a resized row can always be dragged back. Fixes #1270
- a16db3a: Selecting text next to a tracked change or comment no longer highlights that change as active.
- a768653: Formatting a selection that includes a generated table of contents now formats the rest of the selection instead of refusing the whole change.
- c78d733: Underlines, including tracked insertion underlines, now draw as one unbroken line across spaces and descenders.
- Updated dependencies: @docx-editor.dev/i18n@2.29.0

## 2.28.0

### Minor Changes

- 9535470: Home, End, Up, Down, and clicks at a wrapped line edge put the caret on the correct line, and typed text lands where the caret shows. `moveCaret` accepts and returns an optional `lineId` for the line the caret shows on.
- 9535470: Add `compactCollaborationState` and `checkCollaborationRoomGeneration`, so a Hocuspocus server keeps each room's size bounded by compacting it into a new generation when it loads the room. A replica that still holds the previous generation reports `room-generation-changed` and rejoins.
- 9535470: Add `loadingIndicator` to the packaged React editor and a `loadingIndicator` slot to the Vue editor, so you can replace the loading spinner, including on the first page while a large document opens.
- 9535470: Add a `fieldResults: 'editable'` option to `createDocxEditor` and the React and Vue editors, so readers can type, delete, and select inside the saved results of DATE, MERGEFIELD, HYPERLINK, and similar fields. Fixes #1197
- 9535470: Layout accepts a `fieldResults: 'editable'` option that lays out the saved results of DATE, MERGEFIELD, HYPERLINK, and similar fields as text, so the caret, hit testing, and selection work inside a result. The default `atomic` mode is unchanged.
- 9535470: The store can address the saved results of DATE, MERGEFIELD, HYPERLINK, and similar fields as editable text through a new `fieldResults: 'editable'` option on transactions, edit options, and `paragraphTextOf`. The default `atomic` mode keeps every field one unit, so existing offsets do not change.
- 9535470: Improve the layout of pictures, text boxes, drawing groups, and header and footer floating tables, honor clearing line breaks, and show embedded object and fallback previews that did not paint before.
- 9535470: A click at a line edge keeps the caret on the clicked line, in multi-line field results, wrapped text, right-to-left lines, and beside inline pictures. `caretAt` accepts an optional `preferredLineId` that selects which painted line shows a shared position.
- 9535470: The navigation pane now works inside `DocxEditor.Viewport`, covers the page on narrow screens, and captures the browser's find shortcut (Ctrl+F, or Cmd+F on macOS) while focus is in the editor; set `findShortcut` to `false` on the pane, or in the `navigation` prop, to leave the shortcut to the browser.
- 9535470: Change the author, and optionally the date, of pending tracked changes without accepting or rejecting them, with `useReview().adopt()`, the `setReviewChangesAuthor` editor command, or `RevisionCollection.setAuthor()`. Fixes #1145
- 9535470: Add tracked change balloons, comment marker styles, and horizontal review pane scrolling. Comment markers use icons by default; set `commentMarkers: 'initials'` to show author initials and reply counts.
- 9535470: Add the `reviewItemReveal` editor event, which fires when Next Change or Previous Change lands on a review item, or when `setActiveReviewItem` succeeds with `announce: true`, so a host can open its own balloon or card.
- 9535470: Add review pane settings, `getReviewItemsAt`, `getReviewItemRects`, `getActivatedReviewItemKey`, replacement pairing, and `scrollToBlock` scroll options for hosts that draw their own review interface. Fix the compact review card template, reply author colors, and `useReviewAuthor` outside the review rail.
- 9535470: With `revisionsIn: 'balloons'`, comments that reply to tracked changes no longer open an empty review pane, and the new `reviewPaneListsItem` export tells a custom review pane which items to list. PDF export marks text in tracked table rows inside text boxes.
- 9535470: Toolbar and menu popups close when focus moves elsewhere, such as to the find field, and the navigation pane stays docked beside a scrolling review column. `Toolbar.Button`, `Menu.Item`, and `ContextMenu.Slot` take `slotId`; `slot` is deprecated and still works with a development warning, and on `MenuItemProps` and `MenuSubmenuProps` both `slot` and `labelKey` are optional, because `slotId` and `label` can take their place.
- 9535470: Pressing Tab or Shift+Tab over selected paragraphs, or over a selection from a paragraph start, changes their indent and keeps the text, where Tab replaced the text with a tab before. Fixes #1172
- 9535470: PDF export marks text in tracked table rows, new table rows keep the source row's paragraph formatting, and tracked edits can start right after your own pending insertion. A range whose text changed since it was read now fails with `StaleDocument` instead of editing the wrong text.

### Patch Changes

- 9535470: Stop editing a long document from growing memory with every edit, most of all inside long tables, lists, and documents with headers or footers.
- 9535470: Keep your caret, and the carets of other participants, next to the same character when one remote update changes text on both sides of it.
- 9535470: Keep caret positions and selections before and after computed fields in field-only paragraphs.
- 9535470: A list level with empty number text keeps its suffix, so the first line and the caret in an empty item start at the tab stop, after the space, or at the number position.
- 63dde82: Keep saved fields with empty text elements selectable and removable in editable field-result mode.
- 9535470: Use less memory to open long documents, and release a closed document's memory, including after a PDF export whose result you keep.
- 9535470: Typing, pressing Enter, and turning paragraphs into lists respond faster in long documents.
- 9535470: Allow selecting listed font names that contain commas or semicolons, keep script default fonts in large documents, and ignore font-table alternate names longer than 31 characters.
- 9535470: The font substitution notice lists only fonts that the document's text renders in, so East Asian fonts named for Latin-only text and fonts overridden by a nearer style no longer appear.
- 9535470: Text uses the correct font for full-width characters, East Asian font hints, the no-break space, and font slots that no style names, and PDF export and the font substitution notice use the same fonts.
- 9535470: Keep a line on its page in a section with a document line grid when its text fits above the bottom margin and only the space below the text crosses it.
- 9535470: Lay out multiple and at-least line spacing in sections with a document line grid in whole grid lines, with the text centered.
- 9535470: Use the declared hAnsi font for eligible non-ASCII text when it differs from the ascii font.
- 9535470: Keep line-fitting spacing adjustments out of Format Painter writes.
- 9535470: Tables in older compatibility modes align their content with the text column for every alignment, indent, and layout, AutoFit tables without a width fit the room their indent leaves, and a compatibility mode declared outside the compat element applies.
- 9535470: Disable the menu bar while a large document opens, and show the loading indicator higher on the page.
- 9535470: Snap footnote and endnote lines to the document line grid of the section that holds them.
- 9535470: A paragraph border box now starts at the first line of a hanging indent, and adjacent bordered paragraphs share one box when their box edges match.
- 9535470: A paragraph that holds more than one `w:pPr` element now loads with its first one, shows, and saves, instead of disappearing from the editor.
- 9535470: Editor popups close when focus moves into a host's own modal dialog, and the Vue table toolbar keeps its menus in server-rendered apps after the selection leaves a table and returns.
- 9535470: Split mixed East Asian cached field text into font-specific display spans while preserving each field's atomic model range.

  Keep note navigation and measurement reservations unchanged. This changes font selection for displayed field results, without changing canonical data.

- 9535470: A selection that the host sets now stays where the host put it, also when a participant's earlier change is still showing.
- 9535470: A paragraph that opens with a page break followed by another page or column break no longer adds an extra blank page after a full page.
- 9535470: Tables draw the borders that a row's own table property exceptions set, so a row that clears its borders draws no rules.
- 9535470: Read run language only from WordprocessingML namespace elements and attributes. Keep foreign extensions in saved documents.
- 9535470: Read run and paragraph properties only from WordprocessingML namespace elements and attributes, and keep foreign extensions unchanged when you edit formatting.
- 9535470: Give a line with large superscript, subscript, or note reference text the full height of that text above and below the baseline on every line, which also corrects these lines on a document grid, and stop scaling raised text offsets with multiple line spacing. Fixes #1198
- 9535470: Open large documents faster without freezing the page as long, and reduce memory use and typing delays in large documents, including line breaks, numbered paragraph breaks before tables, table edits, undo, and redo.

  Fix row resizing in large documents, support column resizing below horizontal merged headers, keep empty cell carets inside their cells, and correct borders and excess wrapping in tables with partial borders.

- 9535470: Keep the page responsive while a large document opens by reading and laying it out in small steps, and show its first pages under the loading indicator until it is ready.
- 9535470: Keep symbol-font bullets and checkboxes visible when the symbol font is unavailable, and lay out their lines and glyph widths with the symbol font's own metrics.
- 9535470: Tables with a percentage width above 100% extend past the text column instead of shrinking to it, so their cells keep their line breaks.
- 9535470: AutoFit tables share width between columns by each column's spare room above its content. Tables with zero cell margins, in text boxes, nested without a width, or right to left take their correct width and position.
- 9535470: Preserve whole document font names and resolve unavailable faces through whole font-table alternate names.

  Use the same admitted substitute for editor measurement, painting, font notices, and font-backed export.

- 9535470: Render horizontal and vertical VML shape paths with one zero extent.
- Updated dependencies: @docx-editor.dev/i18n@2.28.0

## 2.27.0

### Minor Changes

- f4b7b73: Automation text reads report manual line breaks as `\v` and column breaks as U+000E instead of `\n`. Update text processing for these characters; paragraph separators remain `\r`.
- a2bd25c: Add local tracked-change styling with optional text backgrounds through shared API settings and an accessible review dialog in React and Vue. Fixes #1113

### Patch Changes

- 2137ed4: Automation can insert manual line breaks with `insertBreak` and `Line`, or with `\v` in inserted text, including with change tracking. Fixes #1124
- 2246044: Split typing undo groups after pauses and during continuous input to keep each undo step small.
- 2246044: Give caret formatting its own undo and redo step in standalone and collaborative editors.
- 4f19f31: Fix content after a floating table being pushed below the table: text in a following continuous section and text around no-overlap tables now flows beside floating tables. Fixes #1109
- f64b50a: Header and footer drawings set in front of text no longer cover body text or body drawings in the editor and in PDF export. Fixes #1126
- cd10695: Documents, scrolling, and zoom behave the same when the host page uses right-to-left direction. Fixes #1115
- 2a6d116: Render and edit the text of legacy VML text boxes, and render VML lines, stroked and rounded rectangles, and aligned VML shapes. Fixes #1108
- f00ea50: Open documents that contain a small, highly compressible entry, XML names with non-ASCII letters, or a malformed content type on a part the editor does not need. Fixes #1107
- 79f3595: PAGE, NUMPAGES, and SECTIONPAGES fields with the Arabic, roman, alphabetic, or ArabicDash format switch now show the computed value on each page instead of the saved result. A numeric picture switch now applies in sections with a roman or alphabetic page-number format, and alphabetic page numbers past 26 repeat one letter. Fixes #1110
- 7a3aa00: Require prosemirror-view 1.42.3 or later to include the paste security fix for GHSA-c8x8-7fp4-3x9w.
- 2246044: Rename the review dialog to Track changes options, complete translations, and keep controls within narrow screens. Keep text inside tracked placeholder controls when replacing their prompts. Fixes #1128
- 556210d: You can type before a locked custom node or content control at the start of a paragraph or between two of them, and typing next to a checkbox no longer writes into it.

  Fixes #1121

- 8fcab75: Undo and redo treat a run of typing as one step at any typing speed, in local and collaborative editing. Fixes #1114
- e965797: A custom node without a review card no longer shows the active highlight when you place the cursor inside it.
- 13785e8: Reads on a missing header or footer return empty results instead of refusing. Fixes #1125
- Updated dependencies: @docx-editor.dev/i18n@2.27.0

## 2.26.0

### Minor Changes

- 5799fda: Rename the default font exports to `DEFAULT_FONT`, `DefaultFontFamily`, `DEFAULT_FONT_FAMILIES`, and `ALL_DEFAULT_FONT_FAMILIES`. The previous names still work and are deprecated.
- 6f356f2: Inline pictures take their correct position, caret, and paragraph mark in left-to-right and right-to-left text and beside floating objects. Fixes #1058
- 9cceda8: The automation API exposes floating and inline shapes through `Body.shapes` and `Paragraph.shapes`, and a text box's `Shape.body` reads, searches, edits, and reviews its text like any body, so the owner story's tracked changes, `acceptAll`, and `rejectAll` no longer include text box changes. Saving writes edited text box text into the legacy VML copy too, and a paragraph that anchors a floating shape no longer reads an object character. Fixes #1070
- ffe4071: Render display equations, paste equations from Microsoft Word and MathML as editable equations, and copy equations to Microsoft Word and other applications. Fixes #1063

### Patch Changes

- 2a6d159: Size AutoFit table columns from their content: a column widens to hold its widest unbroken word, columns whose cells state no width take their content's width, a spanning cell widens the columns it spans, a nested fixed table fits its cell, and cell spacing separates cells by twice its value. Fixes #1067
- 4e9e3ef: Lay out a table cell paragraph that continues across many pages in time linear in its length, and keep a cell paragraph's indents next to a floating picture that sits beside the cell or above the paragraph. Fixes #1068
- ffe4071: Preserve equations and optional hyphens when rich paste merges paragraphs with local namespace declarations.
- 42c6c26: Lay out documents that declare compatibility mode 16 or later as mode 15, align fixed table content in every legacy mode, and split footnotes below their references in every mode.
- 03edc1d: Read decimal and unit-suffixed twips values in page, column, paragraph, tab, and table properties, so a document with decimal column widths no longer lays out one character per line, and keep stated column widths and gaps when they do not fit the page.
- 2399ed9: Documents that set `w:doNotExpandShiftReturn` keep the natural spacing of a justified line that ends in a manual line break. Fixes #1093
- 6da4b6a: Fix invisible input-method composition text in empty paragraphs and beside inline pictures on lines without text.
- 6da4b6a: Use available fallback fonts when an earlier export font exceeds the shaping limit, and report the rejected source.
- 5e6c3c5: Line breaks and page breaks inside a field result now break the line or page, and REF fields keep line breaks from their bookmarked text.
- 5955c48: Wrap an unbroken field result, such as a URL in a HYPERLINK field, at the line edge instead of painting it across neighboring table cells or past the right margin. A space after a word that is cut at the line edge now stays at the end of that line instead of starting the next one. Fixes #1065
- 8c2b7ed: Render, edit, and search inline text boxes, and inset text box content by half its outline width.
- 7803d5c: Justified right-to-left lines now fit between the margins, and the space at the end of a justified line hangs in the margin, also before a line break. A justified line that ends in a page or column break is no longer stretched. Fixes #1092
- 6cf7b9f: Lay out, copy, and paste documents that omit their default run or paragraph properties with 12pt text and the default paragraph spacing, instead of 10pt text with no spacing. Fixes #1075
- 774ea4d: Non-breaking and optional hyphens are now characters of paragraph text (U+001E and U+001F), so text reads, search, selection, and deletion include them, inserted U+001E and U+001F become hyphens, and deleting text across a symbol removes it. Paragraph offsets after a hyphen move by one. Fixes #1071
- a4d6f8d: Lines now break at optional hyphens when a word does not fit, and the line ends with a visible hyphen, including in right-to-left paragraphs. A U+00AD character in run text shows as a hyphen, copies as itself, and in search matches only itself.
- c6a061c: Documents that declare compatibility mode 14 or earlier, or no mode, stretch a justified line that ends in a page or column break to both margins. Fixes #1095
- cd0202f: Break tables positioned against the page or margin across pages when they reach below the bottom margin, so rows past the first page are no longer hidden below it. Fixes #1074
- 6da4b6a: Preserve right-to-left word order around field and note marks displayed with ASCII decimal digits. Fixes #1079
- 77e1010: Place the trailing spaces of mixed-direction lines beside the text they follow, so right-to-left paragraph lines no longer run past the right margin, and spaces whose direction differs from their run or paragraph take room on the line instead of hanging. Fixes #1061
- 7b96dfc: A symbol is now one character of paragraph text that reads as "(", so the caret steps over it in one move, Backspace and Delete remove it, and search never matches it. Paragraph offsets after a symbol move by one.
- 36390bf: Deleting the row where a vertical merge starts now moves the merge start to the next row instead of leaving a continuation with nothing to continue, `Table.deleteRows()` accepts tables with merged cells, and a continuation cell with no merged cell above it starts its own merge instead of hiding its content. Fixes #1069
- Updated dependencies: @docx-editor.dev/i18n@2.26.0

## 2.25.0

### Minor Changes

- 5d02def: Report document refresh location diagnostics and processor review summaries, match paragraph IDs without case sensitivity, and reject malformed metadata before replacement.
- 7ac4f41: Find highlights every match, and `useDocumentSearch()` and `createDocumentSearch()` search and highlight from code. Use `useHighlights`, `watchHighlights()`, or `setHighlights()` to highlight your own text ranges. Fixes #1042

### Patch Changes

- 5d02def: Remove unused empty comment parts when saving while preserving unknown metadata, live undo, and concurrent comment edits.
- 95fbca3: Reduce page scans when painting text highlights in long documents.
- e151687: Give every pasted paragraph a paragraph ID, and keep list numbering when you paste a list into a document that already has lists.
- 5d02def: Preserve content in unsupported revision wrappers.
- 95fbca3: Fix search results when single queries and query batches share an editor, and report exact search result limits.
- f098ae6: The `@docx-editor.dev/i18n` type declarations are now valid when a project type-checks its dependencies with `skipLibCheck` turned off. Some declared types print in a different form, such as `DocumentOutline` as a `MemoExoticComponent`, with the same meaning.
- a13f6a7: In viewing mode, clicks, drags, and caret keys no longer place a caret or select text, so the toolbar keeps its values and the pointer shows an arrow over text.
- 5d02def: Fix successive writer edits and mixed paragraph insertion order, and reject control suggestions over pending paragraph revisions.
- Updated dependencies [5d02def]
  - @docx-editor.dev/i18n@2.25.0

## 2.24.0

### Minor Changes

- 3a8853f: Support inserting, editing, deleting, moving, and resizing body textboxes, with synchronized edits and remote cursors during collaboration. Fix textbox pagination and caret visibility, and keep text direction commands in Format.
- de3aac8: Render bounded paragraph frames with authored height rules, automatic width, relative alignment, wrapping, supported drop caps, and locked anchors.

### Patch Changes

- de3aac8: Fix centered footer page numbers and premature page breaks with directly formatted paragraph frames. Fixes #1019
- 79d8bc1: Reduce text layout work during document rendering and export without changing glyph positions.
- 997814e: Fix fixed-table column widths when explicit cell preferences are smaller than the initial grid.
- Updated dependencies [3a8853f]
- Updated dependencies [567c1e5]
  - @docx-editor.dev/i18n@2.24.0

## 2.23.0

### Minor Changes

- 30bd2a8: Show cached previews for inline embedded objects outside paragraph frames, and refuse clipboard transfers that cannot preserve objects.
- 30bd2a8: Allow eligible text-anchored floating tables to split across pages while preserving anchor constraints.
- d04902a: Draw vertical and horizontal lines, and draw shape outlines at their full width, inside the shape where the outline is set to sit inside it, and at the width the document theme gives them. Fixes #972
- 30bd2a8: Support bounded body style-separator display flow and report unsupported joins through export content warnings.
- a2951cf: Add customizable paragraph highlights with `editor.highlightAnchor()` and `editor.clearAnchorHighlight()`. Add alignment, motion, and offset settings to `editor.scrollToAnchor()`.
- 30bd2a8: Keep footnote references with legal note openings and reserve authored continuation notices.
- 30bd2a8: In documents that use Word 2013 layout, left-aligned and right-aligned tables with an absolute width now place their outer side rule on the aligned edge and measure cell margins from the rule center, so their cells wrap text at the correct width.
- bf776f2: Numbered paragraphs now start their first line at a tab stop between the number and the text indent, so the line wraps with the width it has. Documents that set `w:doNotUseIndentAsNumberingTabStop` use the first tab stop past the number instead of the text indent.
- 30bd2a8: Resolve character-style header references from visible page text and adjust header height for each page.
- e608e2d: Right-to-left runs now render with their complex-script font, size, bold, and italic, and alignment, paste, and copy follow each paragraph's direction. A new `setParagraphDirection` command with `direction.ltr` and `direction.rtl` toolbar controls switches paragraph direction. Fixes #864
- 30bd2a8: Paragraph lines follow active section line grids. Paragraph overrides and table compatibility settings control snapping.
- 6794f4d: Odd-page and even-page sections, and sections that restart page numbering when odd and even pages differ, now start on a page of the correct parity, with one empty sheet inserted when needed and marked by `PageRecord.parityBlank`. Sheets after section-end note sheets or a continuous section now continue the running page number, and `w:evenAndOddHeaders` with the value `off` now turns different odd and even pages off.
- 30bd2a8: Render supported picture members in shape groups in the editor and PDF exports.
- 30bd2a8: Table row layout records report `placesWhole` for rows with `w:cantSplit` or an exact height, and `hasContinuation` for a row that continues on the next page.

### Patch Changes

- 30bd2a8: Documents with `doNotUseHTMLParagraphAutoSpacing` add adjacent paragraph gaps. Automatic spacing uses 5pt before and 10pt after.
- e608e2d: Arabic and other joining scripts now join across a formatting change inside a word, such as a color change, in layout and in PDF export.
- e608e2d: PDF export now joins Arabic letters when the run's font has no Arabic glyphs, and the exported text extracts as whole words in logical order.
- 30bd2a8: A line with at-least line spacing no longer extends past the bottom margin, so it moves to the next page when its full height does not fit.
- b981ea6: Wrap text around floating drawings that use `behindDoc` with `wrapSquare`, `wrapTight`, or another wrapping mode. These drawings still paint behind the text, while `wrapNone` watermarks remain unchanged.
- 30bd2a8: A bordered or shaded paragraph that starts with a manual page break no longer adds a blank page after a full page. The borders and the space before of a paragraph that starts with a manual page break go with the text after the break.
- 30bd2a8: Bottom-to-top table cell text wraps within the final row or merged cell height.
- 30bd2a8: Prevent manual page breaks inside table cells from adding empty lines or changing tab alignment, justification, and text wrap.
- 30bd2a8: Preserve visible field result formatting after leading direction marks.
- 30bd2a8: Fix footnote pagination after live headers change the available body space.
- 30bd2a8: A manual page break at the start of a table cell paragraph no longer adds an empty line before a word or picture that does not fit, and no longer moves the caret or line beside a floating picture.
- 30bd2a8: Manual page breaks inside table cells no longer reorder right-to-left text and numbers or move decimal tab alignment. Layout measures Arabic letters on both sides of such a break as one joined word when the font has Arabic glyphs.
- 30bd2a8: A manual page break inside a table cell no longer increases the height of a line that also holds an inline picture or equation with automatic line spacing.
- 30bd2a8: A manual page break inside a table cell no longer increases line height when the word that holds it wraps to the next line.
- 0e42c85: A continuous section with a different header or footer height, or with a different first page, now continues on the sheet where the previous section ended instead of starting a new sheet.
- 30bd2a8: Correct body pagination and placement for right-aligned footer page fields above empty anchor paragraphs.
- 30bd2a8: Fix blank space before returning paragraph continuations when their footnotes fit.
- 30bd2a8: Paragraphs ahead of a footnote reference that moves to the next page now stay on the earlier page when they fit, instead of leaving blank space above the footnotes.
- 30bd2a8: A footnote cited on the second line of a paragraph no longer moves to a later page without its first lines when the paragraphs ahead of the reference change pages.
- 30bd2a8: Fix footnote spacing when paragraph continuations and kept paragraph openings return to an earlier page.
- 30bd2a8: Footnotes referenced from table rows now stay on the page of their row. A long footnote continues on the next page when at least two of its lines fit below the row, or below the reference line where the row splits; otherwise the row moves to the next page with the footnote.
- 30bd2a8: Footnotes that fit below the text of the last line on a page no longer split or move to a later page.
- 30bd2a8: Place floating tables in headers and footers at their anchor positions, and stop spaces and tabs from making lines taller. Text below a top-and-bottom object now keeps its paragraph spacing before.
- 30bd2a8: A page number frame at the start of a header shares the first line of the header text instead of adding a line, so the body starts one line higher. Frames aligned inside or outside alternate margins by physical page, also after a page numbering restart.
- 30bd2a8: A vertically merged cell inside table header rows now sizes each header row by its own content, on the first page and on every repeated header.
- e608e2d: In exported PDFs, Hebrew lines drawn in a fallback font now take that font's line height, so they no longer take the extra height of the run's own font.
- 30bd2a8: Reserve wrapping space for unsupported floating drawing groups while their content stays hidden.
- 30bd2a8: Preserve host callback failures when checking whether hidden header or footer drawings require a layout retry.
- 30bd2a8: Justified paragraphs in documents that use modern compatibility settings can now fit their last word on the line by compressing the spaces between words.
- 30bd2a8: Preserve justified word wrapping and compressed spacing across formatting runs.
- 30bd2a8: A keep-with-next paragraph that does not fit in the space left on a page now splits there when its keep-lines and widow-control settings allow it, instead of moving whole to the next page. In documents that use Word 2013 or later layout, a paragraph in a keep-with-next chain that fits but leaves no room for the next paragraph also splits, and its last lines move to the next page.
- ab460dc: Keep headings with following paragraphs when widow control or keep-lines moves those paragraphs to the next page.
- 30bd2a8: Render known single-byte Symbol and Wingdings bullets when their font is unavailable.
- e633def: A plain paragraph that starts with a manual page break and has text after the break no longer adds a blank page when it follows a full page.
- 30bd2a8: Prevent blank lines before long words that follow leading tabs.
- 30bd2a8: Legacy checkbox form fields take their line height from the run font, so lines and table rows that hold them no longer grow taller.
- 30bd2a8: Render uniform single-line borders around inline legacy VML pictures and reserve their full size.
- 30bd2a8: A table row that continues a vertical merge in any column ignores "Page break before" and keeps its placement.
- cee5764: A paragraph that contains a line break outside a run now renders and stays editable, and the misplaced break is saved unchanged.
- 30bd2a8: Correct cell widths for automatic-width tables with simple borders in documents that use Word 2013 layout.
- 30bd2a8: In documents that use Word 2013 layout, centered tables with an absolute width no longer inset cell text by an extra half border width, so their cells wrap text at the correct width.
- 30bd2a8: A word that wraps to a line or float passage where only the word itself fits now keeps its trailing space at the end of that line, instead of starting the next line with the space or adding a line that holds only the space.
- 30bd2a8: A negative top or bottom page margin places the text at that exact distance from the page edge, and a taller header or footer overlaps the text instead of pushing it. In that overlap, text, links, note references, pictures, and form fields take the pointer, and a closed header or footer highlights only its part in the page margin.
- 390c177: A field nested inside another field's instruction no longer adds its saved result, including line breaks, to the displayed text, Find, or text reads.
- 30bd2a8: A vertically merged cell that contains another vertical merge in a different column now sizes each covered row by its own content instead of adding the merged height to its first row.
- ae1afe0: Preserve no-break space behavior across formatting runs and keep figure spaces attached to adjacent East Asian text.
- 30bd2a8: Numbered and bulleted paragraphs keep their markers with their text after a leading manual page break.
- 30bd2a8: A paragraph whose own top-and-bottom picture leaves no room for its text on a page no longer adds blank pages. The paragraph and its picture move to the next page once.
- d6c75d2: A manual page break followed by an empty section-break paragraph no longer adds a blank page before a section that starts on a new page.
- 2eea4de: A character style on a paragraph mark now sets the height of an empty paragraph and formats the paragraph's list number, so headers and footers with styled empty paragraphs leave the correct space for body text. Text typed into such a paragraph takes the same character style.
- 30bd2a8: A larger paragraph mark no longer makes the last line of its paragraph taller when that line holds text, superscript or subscript text, an inline picture, or an equation; a line with only inline pictures takes the text height of the runs that hold them, and a larger paragraph style size no longer makes a superscript or subscript last line taller. Empty paragraphs and empty last lines still take the mark's height.
- e040ff8: Runs, paragraphs, tables, and pictures written with indented XML under `xml:space="preserve"` now open as editable content, so their no-break spaces, tabs, and text appear in the layout instead of disappearing.
- 30bd2a8: Account for raised and lowered text when sizing automatic paragraph lines.
- aab4053: Render embedded rasters when their byte signature differs from the declared raster format. Format-class mismatches remain refused.
- 30bd2a8: Correct character-style header selection and preserve supported picture and table border boundaries.
- 30bd2a8: Right-aligned page numbers can share the following footer text line without adding footer height or reducing body space.
- e608e2d: Right-to-left paragraphs now take `w:left` indents from the right margin, place list markers on the right in right-to-left order, and number `hebrew1`, `hebrew2`, `arabicAlpha`, `arabicAbjad`, and `hindiNumbers` lists in their own scripts. For these paragraphs, `formatting.indent` reports the `w:left` value as `left` and sets `rtl`, and the ruler mirrors its indent handles.
- e608e2d: Tabs in right-to-left paragraphs now keep the text segments in reading order and measure tab stops from the right margin.
- 9afb832: An empty section-break paragraph with a page break before it no longer adds a blank page after the content of its section, also when the paragraph holds only bookmarks, proofing marks, permission or comment range markers, or empty text.
- 30bd2a8: Vertically merged cells that start and end in the same rows now share those rows, so the first row no longer grows to hold a merged cell's full content.
- 30bd2a8: Table indents now move left-aligned and right-to-left tables by the full stated amount, including negative indents and tables wider than the text column, and a zero indent on a table overrides the indent of its table style.
- 30bd2a8: A word that spans more than one run now wraps to the same place as the same word in one run when it fits the line or float passage it moves to, so it no longer splits around a floating picture, sits under it, or loses the height of an inline picture on the line it leaves.
- 30bd2a8: In a paragraph numbered through its style, the numbered style's own indents, spacing, alignment, and tab stops override the list level, and the level overrides that style's base styles.
- 30bd2a8: Table text in the default paragraph style keeps the font size of that style when the table style states no font size.
- 30bd2a8: A table row whose first cell starts with a keep-with-next paragraph now moves to the next page with the row or paragraph that follows it, and a keep-with-next paragraph before a table now moves with the rows it keeps with instead of staying alone at the bottom of a page.
- 30bd2a8: Move a table row to the next page when the remaining space cannot hold its minimum height. Keep preceding captions with the row.
- 30bd2a8: Start a table row on a new page when the first paragraph of its first cell has "Page break before" set, including through its paragraph or table style.
- 30bd2a8: Place tables below wrapping pictures when their rows would overlap the pictures, including header pictures on continuation pages.
- 30bd2a8: Keep terminal note citations with words that fit through justified space compression.
- 30bd2a8: Fix clipboard checks in headers, footers, and notes so they do not retain editing resources.
- 30bd2a8: A floating picture that may not overlap other objects no longer moves to a later page, or adds blank pages, when it reaches past the bottom margin without touching another object.
- 30bd2a8: PDF export no longer fails on a centered bottom-to-top cell that spans merged rows.
- 30bd2a8: Support visible hidden-mark paragraph joins with compatible paragraph geometry.
- 30bd2a8: Carry merged text to the next row when a two-row vertical merge breaks before its text can start.
- 30bd2a8: Floating drawings handle negative wrap distances without excess gaps. Changing a drawing's wrap mode preserves inherited anchor distances.
- Updated dependencies [5981e48]
- Updated dependencies [3b95523]
  - @docx-editor.dev/i18n@2.23.0

## 2.22.0

### Minor Changes

- 07718bd: Reserve the full height of a collapsed horizontal table border in the row below it. Draw each column's border downward from the shared boundary.
- fe66ece: Add safe DOCX refresh with scroll preservation, customizable timed change highlights, and configurable change navigation. Fixes #951
- 648f13c: Add optional File menu exports for continuous Markdown and PDF with clear setup and conversion errors. Customize export feedback with `popups.export` in React and Vue.
- 95c792f: Add File > Print and Ctrl+P, which print the document through the configured PDF converter. Customize print feedback with `popups.print` in React and Vue.
- 07718bd: Add `lastResortFonts` to `openFontBackedDocumentForExport`. These font sources resolve missing families after embedded fonts, preserving fonts supplied by the document.
- 07718bd: Add export capabilities for absolute span geometry, laid-out glyph shaping, glyph fallback, picture bullet records, and fixed picture opacity from `a:alphaModFix`.
- a893c05: Add `editor.scrollToAnchor()` to reveal paragraphs by `paraId` without changing selection or focus. Fixes #957

### Patch Changes

- 139688b: Improve screen reader labels and keyboard access for document pages, formatting controls, and vertical ruler margins.
- d98b6d8: Floating objects that must not overlap now move beside the object they collide with, as Word places them, and move down only when neither side has room.
- abc656b: Keep floating drawings whose anchor flags are spelled with surrounding whitespace. `behindDoc`, `locked`, `layoutInCell`, `allowOverlap`, `simplePos` and `hidden` are `xsd:boolean`, which carries a fixed `whiteSpace="collapse"` facet, so `1` and `true\n` are legal — the anchor gate compared the raw string and dropped the drawing instead. Schema-invalid spellings such as `yes` or `2` are still refused.
- 07718bd: Center `w:insideV` table borders on column boundaries, including the first and last columns.
- 07718bd: Center vertical table borders on column boundaries when `w:tblW` uses `w:type="auto"`.
- 07718bd: Support color fonts that include glyph outlines. Prefer color emoji fonts for emoji-presentation text while preserving symbol fonts for other characters.
- 9912e81: Fix slow download file names, layout, and Markdown conversion for text with long runs of spaces or dots. Download names also prefix Windows device names that have an extension, such as `_NUL.tar.docx`, and no longer double a padded `.docx` suffix.
- 7ff2004: When a section has other content, the empty paragraph that ends it before a continuous section no longer adds its line height or paragraph spacing, so the next section starts directly below the previous content.
- ac84ccf: Convert long documents to PDF about twice as fast, and shape text faster in the editor and in headless exports. Page content is unchanged, but compressed PDF stream bytes can differ.
- cde01d8: Enter, Backspace, and typing are faster in long documents, most of all in documents with many sections, tables, comments, or page-number footers.
- 07718bd: Include a floating table's outer border in its text-wrapping exclusion area.
- 07718bd: Use the run font's strikeout metrics to set the thickness and baseline offset of `w:separator` footnote rules.
- 07718bd: Draw a framed paragraph's bottom border at the frame's bottom edge, after the paragraph's trailing spacing.
- d98b6d8: Header and footer text outside tables in documents saved before Word 2013 compatibility mode no longer wraps around the floating objects in that header or footer, as Word lays it out.
- 23093e9: Empty paragraphs whose paragraph mark is hidden no longer add blank lines and spacing to the page, and they still count in list numbering.
- edfb06d: Justified paragraphs now compress inter-word spaces to fit a word when the space after that word is in a separate run or the paragraph uses an East Asian language, so these lines no longer wrap one word early. Justified lines that end in a double space split across runs now fill the full line width.
- 07718bd: Apply `w:widowControl` to footnotes and endnotes that span pages. Move a three-line note to the next page when splitting it would leave its final line alone.
- d98b6d8: Floating objects in a table cell now stay in the cell when `layoutInCell` is off in a document saved in Word 2013 or later compatibility mode, as Word lays them out. For such an object, `AnchoredDrawingRecord.layoutInCell` now reports where the layout placed it rather than the authored attribute.
- 07718bd: Exclude page-positioned floating objects with `w:layoutInCell="0"` from text wrapping inside their containing table cell.
- d98b6d8: In documents saved before Word 2013 compatibility mode, table rows now move below a floating object that a cell places against the page, and objects positioned against their own character or line stay in their cell, as Word lays them out.
- e6616fe: Table rows that cannot break across pages but are taller than a page now start on a new page and continue onto the following pages, instead of failing layout and export.
- 1bb2434: A page- or margin-anchored floating table that spans the text column now moves to the next page with its following paragraph when earlier text on the page would leave no room for that paragraph below the table.
- 07718bd: Keep picture bullets aligned with text when a bottom-aligned cell, frame, or note moves the paragraph. Apply fixed picture opacity in the editor and reject invalid character-border colors before rendering.
- 07718bd: Render `w:numPicBullet` picture bullets as image list markers in the editor and PDF export. Use the list level's bullet text when the image is unavailable.
- 139688b: Preserve accepted document refresh results when a change observer cancels processing.
- 07718bd: Use authored `w:tblGrid` column widths when the table specifies a total width. Apply absolute cell widths only to columns without a grid width.
- 07718bd: Reduce cumulative rounding errors in PDF text baselines across paragraph lines.
- 07718bd: Render list bullets and calculate their line height using the document's specified symbol font. Preserve Unicode text for copying.
- 07718bd: Apply automatic spacing between table-cell paragraphs when `w:beforeAutospacing` or `w:afterAutospacing` is enabled.
- 9db7eb3: Improve PDF conversion with reusable export sessions, configurable limits, typed errors, and font diagnostics.
- 07718bd: Include the anchor's vertical offset when positioning text below a drawing with top-and-bottom wrapping.
- 07718bd: Prevent extra line breaks at run boundaries after a drawing with top-and-bottom wrapping.
- 07718bd: Draw vertical table borders outward from their grid lines instead of inside the preceding cell.
- 07718bd: Apply modern justification and default ligatures to documents with `compatibilityMode` 16 or later.
- 07718bd: Expand `w:lineRule="atLeast"` line boxes upward when their minimum height exceeds the text height. Improve PDF baseline placement at rounding boundaries.
- 07718bd: Allow documents with wrapping exclusions to complete layout when they require more than eight reflow passes.
- @docx-editor.dev/i18n@2.22.0

## 2.21.1

### Patch Changes

- 0b06827: Update the wording of public documentation comments.
- 9c7ac7c: Prevent unformatted paragraph marks from inflating smaller text and adding extra pages. Preserve nested-table insertion controls while moving the pointer onto them.

  Reduce mount-time hash overhead, skip selection geometry for collapsed ranges, and reuse bounded serialization results when saving an unchanged document.

- 377882e: Keep the viewport still when a click places the caret, so a double-click in the blank header or footer margin creates and opens that story. Shift-extended keyboard moves and form-fill Tab now scroll to keep their target in view.
- 6a7b93a: Include tracked formatting in shared styles in document-wide review decisions, counts, and individual review commands. Commit style and story decisions atomically with protection, undo/redo, collaboration replay, and formatting-cache invalidation. Keep malformed authorless revisions visible instead of silently omitting them.
- 6a7b93a: Support accepting and rejecting table rows, independent cells, merge states, table grids, and structural property history. Preserve dependent and protected changes, restore cell geometry consistently, and keep historical markers out of the pending review queue.
- 6a7b93a: Match Word when resolving paragraph breaks before tables, numbering-reference insertion history, and partial section-property history. Preserve protection and selected-decision boundaries, and expose structural operation details and accurate table/cell review anchors.

  Show structural decisions in the React and Vue review sidebars by default, with descriptive row, cell, merge, and numbering labels. Keep run/paragraph formatting in balloons while showing formatting without a painted anchor in the sidebar.

- fc755da: Preserve list spacing when pressing Enter, including inherited styles, blank-paragraph separators, following styles, and automatic list margins.

  Resolve relocated style definitions through the document relationship when editing and creating list styles.

  Resolve line-unit paragraph margins, numbering-level formatting, and contextual spacing in body text and table cells. Preserve separator behavior across content controls and distinguish blank paragraphs from non-text content. Keep edits valid when XML namespace prefixes conflict.

- a023045: Fix grouping and resolution of tracked table changes, including nested rows, cell formatting, shared grid histories, widths, alignment, and row heights. Related changes resolve together while preserving independent revisions, protected content, and unknown metadata.

  Fix move-revision handling and partial-resolution reporting. Preserve existing nested tables when a row cannot be removed, and report `retained-structure` when its structural change remains pending.

- Updated dependencies [6a7b93a]
  - @docx-editor.dev/i18n@2.21.1

## 2.21.0

### Minor Changes

- db1b50c: Add keyboard-accessible content-control popups, regional date entry, replaceable React/Vue parts, picture replacement, and glossary building-block insertion with restored placeholders. Legacy checkboxes support click and Space toggling with larger pointer targets and matching caret geometry; symbol-only paragraphs now render.
- be94e1c: Add engine-owned history groups, shared React and Vue gesture bindings, and history outcomes so live formatting controls record one undo step per gesture while every value renders and replicates. Fixes #902
- f30cd6a: Legacy Word dropdown form fields (`FORMDROPDOWN`) use native select menus. Choices update the saved index and displayed text together, support undo and forms protection, and survive save/reopen. Disabled fields and viewing or suggesting mode refuse changes.
- 87b8b3d: Add Word's Simple Markup view: the proposed text with a red change bar beside every changed line, and a click on the bar that switches to All Markup and back. All Markup now draws one neutral gray hairline per page, halfway into the left margin, continuous across changed lines, for every story, and No Markup and Original no longer paint insertion or deletion markup.
- 06b79d7: Render section page borders with text-relative or page-relative offsets, first-page filters, and foreground or background placement. Art borders remain preserved without rendering, and page borders have no editing UI.

### Patch Changes

- ab9548d: Preserve empty paragraph typing formatting across caret moves and save/reopen, and update caret size immediately when the typing font changes.
- 424a121: Hash layout cache tokens and admitted font bytes with the host's native SHA-256 in Node and Bun, which cuts headless export time by about a tenth on long documents. Browsers keep the JavaScript implementation.
- 06b79d7: Fix dashed and dotted paragraph and page borders that incorrectly rendered as solid lines.
- 40ef065: Remove circular declaration re-export warnings from core package builds without changing public APIs.
- 14a3468: Use the shared page-margin revision bars for tables and drawings without duplicate colored row bars or image frames. All Markup uses gray bars; Simple Markup uses red bars. Remove unused legacy cell-revision styles and tint tokens. The Igloo demo also inherits the standard margin-bar colors.
- 424a121: Headless export no longer fails with "unsupported value type in comparator input: undefined" for a document whose theme has no East Asian, complex-script, or supplemental font scheme.
- 2d4e0e7: Resolve independent table and paragraph changes in bulk without blocking them on unsupported or excluded revisions. Preserve pending table properties when removing all rows, and group only the properties a selected revision can replace or remove.
- @docx-editor.dev/i18n@2.21.0

## 2.20.0

### Minor Changes

- c10916a: Resolve filtered or explicitly selected revisions in one undo unit. Skip unsupported groups and report remaining decisions; retain strict story-wide automation methods.

### Patch Changes

- a9034d4: Fix cross-reference links so clicking their results navigates to the target bookmark. Fixes #886.
- a9034d4: Keep continuous tracked insertions containing fields together in one review card. Fixes #890.
- a9034d4: Show pointer cursors on clickable document links in standalone hosts. Keep inert links and format-painter cursors distinct. Fixes #893.
- a9034d4: Fix editing and highlighting of ordinary text beside table-of-contents field boundaries. Fixes #887.
- a9034d4: Match Word's TOC link appearance while preserving explicit formatting and clickable targets. Fixes #892.
- a9034d4: Support the Word keyboard shortcut for switching between field instructions and results. Fixes #891.
- Updated dependencies [c10916a]
  - @docx-editor.dev/i18n@2.20.0

## 2.19.1

### Patch Changes

- ccd6bdd: Avoid an extra blank page when a page-break-before paragraph starts a new section. Fixes #870.
- ccd6bdd: Use Word's default C identifier for TOC source filtering and untyped TC entries. Fixes #878.
- ccd6bdd: Bound TOC detection work when documents contain excessive nested field markers. Fixes #879.
- ccd6bdd: Keep the first refreshed TOC entry beside its opening field markers, without adding a blank paragraph. Fixes #877.
- ccd6bdd: Fix numbered table-of-contents rows skipping the hanging-indent tab and wrapping page numbers. Fixes #867.
- ccd6bdd: Keep TOC hover highlights around the complete entry, including hanging clause numbers and right-aligned page numbers. Fixes #874.
- ccd6bdd: Refresh table-of-contents entries within field boundary paragraphs and detect single-paragraph tables of contents. Fixes #869.
- ccd6bdd: Preserve inline content controls during TOC refresh and respect locked cached page numbers. Fixes #875.
- ccd6bdd: Preserve stale tabbed TOC titles when page numbers are omitted by their TC source. Fixes #876.
- ccd6bdd: Preserve TC-based table-of-contents entries during refresh, including entry levels, identifiers, and page numbers. Fixes #868.
- @docx-editor.dev/i18n@2.19.1

## 2.19.0

### Patch Changes

- @docx-editor.dev/i18n@2.19.0

## 2.18.0

### Minor Changes

- ded420d: Render Arabic text paragraphs with script-aware measurement, inherited RTL alignment, and matching caret geometry. Fixes #773.
- 564182f: Add `customFonts()` to supply company fonts alongside packaged and Google fonts, with validation and failure reporting. Support cancellation in `loadFonts()` and custom font resolution, and match font names consistently during measurement and painting.
- f2dfcac: Style packaged dialogs with bordered inputs and visible buttons that withstand host CSS resets. Forward `id`, `aria-*`, and `data-*` attributes through popup parts, and omit decorative classes when using `asChild`.
- 758551b: Add Review > Protect Document for Forms to enable forms protection or stop an enforced restriction without a password. Each toggle supports undo and persists on save. Enforce read-only and comments-only restrictions, and disable suggesting mode under forms protection.
- 6eb1eb4: Expand the Office.js-compatible API for text, formatting, lists, tables, pictures, fields, and review workflows, with task guides and compatibility reports. Fix batching errors and preserve document content during structural edits.
- 9198848: Show configured providers’ supported fonts in the searchable font dropdown without preloading their bytes. Load newly selected fonts on demand while preserving selection and undo history.
- f23f974: Render visually RTL table columns, merged cells, borders, interaction geometry, and HTML clipboard direction in the correct order. Fixes #774.
- 040e653: Improve Word fidelity for theme fonts, RTL numbers, floating-table passages, and narrow CJK punctuation.

  Use editor-scoped fonts; `packagedFonts.install` and `installDefaultFontFaces()` are deprecated and inert, so configure app fonts separately.

### Patch Changes

- d2d3824: Add `activeBackground` to author styles to set the open change's highlight band per author.
- b5bf09f: Preserve table structure and formatting when toggling checkbox content controls. Fixes #817.
- 10a3d41: Fix automated checkbox updates to save Word symbol glyphs with the declared state font, matching editor toggles. Fixes #754.
- e78dc17: Keep the toolbar's standard font choices available in empty and populated documents. Merge configured and document-specific fonts into that list without loading unused font bytes.
- 84c4622: Preserve the table cell or row a text, dropdown, combo box, or date content control wraps when its value changes. Fixes #825.
- 452312f: Keep direct text formatting, including font family and size, when you press Enter after formatted text. Preserve paragraph style transitions, such as a heading followed by body text.
- 5598465: Fix CJK punctuation spacing and overlap when `characterSpacingControl` enables compression, while preserving authored spaces and paragraph boundaries.
- 60b9163: Release temporary font-discovery caches before export layout to keep large documents within constrained memory limits.
- 59520ce: Apply reviewer filters and display modes inside legacy text form fields and tracked positional tabs, and remove empty revision cards after nested changes are resolved. Fixes #826. Fixes #829.
- 95db5eb: Fix declaration builds and text-shaper initialization with bidi-js 1.1.0 and harfbuzzjs 1.6.1.
- 1e36856: Match Word's picture brightness and contrast so washout watermarks retain a white background. Fixes #821.
- 37be540: Allow adding, replying to, resolving, reopening, and deleting comments in comments-only documents. Disable commands that forms protection refuses and return a readable reason. Keep supported form fields, unlocked content controls, and unprotected sections editable.
- 2cea799: Resolve missing East Asian fonts from document theme languages, inherited language hints, and supplemental theme fonts. Load the selected Chinese, Japanese, and Korean fonts before shaping in editors and exports.
- 7c2b4aa: Keep typing at the end of an unprotected legacy text form field outside its result, matching Word. Preserve protected filling, surrounding locks, and tracked changes at the boundary.

  Treat unprotected form fields as complete units for word-delete shortcuts. Preserve Word’s select-then-delete behavior for Backspace and Shift+Backspace.

- 90ea211: Preserve the document's scroll position and text selection when picking or typing a font size, or dismissing the font-size input with Escape. Restore the saved selection when returning focus to the editor from toolbar inputs.
- f10341d: Prevent excessive processing time when documents contain malformed VML color values with long whitespace sequences.
- @docx-editor.dev/i18n@2.18.0

## 2.17.0

### Patch Changes

- 332494b: Dismiss content-control dropdown and date menus on outside press or Escape; re-pressing the widget toggles the menu shut.
- @docx-editor.dev/i18n@2.17.0

## 2.16.2

### Patch Changes

- d8c40b2: Set tracked insertion underlines slightly below the text like Word, with a CSS token for the gap.
- 02b77f6: Use a thin solid underline for tracked insertions and add CSS tokens for its style and thickness.
- @docx-editor.dev/i18n@2.16.2

## 2.16.1

### Patch Changes

- b2390c6: Improve Word review parity with grouped paragraph breaks, optional paragraph and manual line-break marks, detailed formatting cards, separate formatting decisions, navigation, bulk acceptance/rejection, and markup display controls. Fixes #793 and #794.
- @docx-editor.dev/i18n@2.16.1

## 2.16.0

### Minor Changes

- 0a3b35d: Fix East Asian wrapping across formatting changes, preserve full-width number groups, and apply CJK justification and document typography settings.
- 00666a8: Render, edit, search, and copy text inside smart tags, inline custom XML, and bidirectional run wrappers, and add text form selection, boundary deletion, replacement, field options in React and Vue, and protected filling; Fixes #710
- 19a420e: Render supported legacy VML photos, annotation groups, and straight WordArt while preserving original XML, shared media, and drawing offsets during edits.
- 6fac0e1: Keep symbol faces, such as the MS Gothic face a Word checkbox names, out of the font substitution notice, and report them to the font resolver so an app can supply them. Fixes #729, fixes #730
- 2c7a3c9: Use `locale` for regional date input in text form fields, including dotted dates and year-first patterns. Remove the unreleased `dateInputOrder` prop and setter. Preserve existing dates when locale changes.

  Form-field dialogs and accessibility labels now honor `i18n`, including live catalogue changes.

- 0a75175: Preserve pending form values when moving or remounting the editor. Add `PaginatedSurface.save()` to validate pending input and refresh REF fields before serialization. Browser automation and paginated React and Vue refs use this save path. Synchronous saves refuse active edits and destroyed surfaces. Field-exit callbacks can throw or remount the editor without changing date interpretation.

  Preserve nested simple-field results in clipboard HTML. Reject partial field quotes in the server-agent review example before an edit can affect additional text. Refuse tracked deletion or replacement of simple fields with nested result structures instead of leaving old text behind.

- 3ca855b: Add Office-shaped server redlining through `Document.changeTrackingMode` and standard `Range.insertText`, `delete`, and `clear`. Collaborative agents can author real Word revisions and replicate them to open editors, with atomic commits, revision checks, and typed refusals for unsupported targets. `TrackMineOnly` is host-local; `TrackAll` explicitly refuses.
- 1de0f64: Write a suggested replacement as Word does: the deletion first, then the insertion, each under its own revision id, wherever in the paragraph the replaced text sits. Add `replacementLanding` to the editor surface and the automation port, so a scripted replacement writes and reports the same position typing does. Fixes #691.

### Patch Changes

- 96d7e74: CJK text now wraps at the column width with UAX #14 ideographic break opportunities and basic kinsoku, instead of breaking only at run boundaries or spaces. Fixes #526
- 82b8e0c: Preserve regional dates during save, keep four-digit years, and reject tracked edits inside rows with pending revisions.
- 7a18c15: Render flipped DrawingML paths and open connectors with triangular line ends.
- 863680d: Honor explicit East Asian font hints for Latin-1 symbols, including middle dots, degree signs, multiplication and division signs. Keep ASCII text, model offsets and canonical run formatting unchanged.
- 62a6911: Keep floating image overlays visible beyond their anchor cells while preserving page clipping.
- 41a3bc7: Render checkbox states that omit their font with Word's default MS Gothic font instead of literal hexadecimal text. Fixes #752.
- e295e90: Report omitted legacy drawings and incomplete content scans during export. Preserve usable font faces after partial font-source failures while reporting those failures to strict policy.
- a4a9bbc: Search body, header, and footer text-box stories during Find navigation. Fixes #711
- 76a4c5d: Keep overflowing whitespace-only runs at the end of their current line instead of indenting the next line, preserving their canonical text and caret ranges.
- b7c82fa: Render JPEG photos with large metadata segments and validate their EXIF-oriented dimensions without changing the original media.
- 03b88ea: Position supported legacy PAGE footer frames without adding an extra footer line. Clip fixed-width frames above empty or PAGE anchors while preserving fields, selections, and document structure.
- 1f207f8: Preserve supported legacy full-width table alignment across body, header, footer, text-box, and note stories, with consistent compatibility settings and cache invalidation.
- 485bfd4: Render the DrawingML bilevel picture color mode.
- da01e25: Render numeric positioned text frames and wrap body text around supported floating tables without adding their height to paragraph flow.
- f416965: Avoid quadratic merge time when you paste many distinct images. Fixes #502.
- 954d9d1: Keep focus in outside controls when fonts finish loading, while preserving the editor's saved selection across the font remount.
- 85bfd9c: Keep joined emoji and combining marks intact under East Asian font hints, avoid premature word wrapping at trailing spaces, and preserve terminal floating tables beside empty anchors with bookmarks or paragraph spacing.
- 3641f1e: Improve fidelity for justified lines, East Asian font hints, explicit symbol fonts, drawing and textbox updates, EXIF-oriented JPEG photos, and clicks beside legacy centered PAGE footer frames.
- 10a0575: Fix shared-border spacing between repeated table headers and complete text rows without changing authored borders.
- 46c0de2: Render opaque solid Word 2010 text outlines with explicit RGB colors.
- fdd6045: Preserve pending date input when fonts load, wrap long words after protected text boundaries, and keep default document loads compatible with browser runtimes.
- eb0e520: Enabling suggesting mode without a configured author now returns a clear configuration error and raises it once through the `error` event, instead of entering the mode and silently ignoring keystrokes. Setting the author later enters the requested mode, and the toolbar's mode menu keeps the other modes available. Fixes #692
- 5505944: Request fonts used by SYMBOL fields and numbering markers when you open a document. Fixes #749.
- b5ab91b: Preserve floating-image text distances, and keep text out of narrow image side gaps.
- 6f7da01: Avoid an extra blank page after simple text-anchored tables with a terminal empty paragraph that fits the same page.
- Updated dependencies [00666a8]
  - @docx-editor.dev/i18n@2.16.0

## 2.15.1

### Patch changes

- @docx-editor.dev/i18n@2.15.1

## 2.15.0

### Minor changes

- 5284df5: Add `@docx-editor.dev/core/export` for document layout without a DOM. Export sessions share the browser editor's layout engine and return immutable pages, comments, tracked changes, and font-resolution reports.
- 0d81033: Add font resources, shaped text, embedded fonts, metadata, internal link targets, and comment and tracked-change positions to export sessions.
- 8e6133f: Apply author, mode, translation, and locale changes without rebuilding the editor, including Vue root and packaged components. Fixes #695 and #561.

### Patch changes

- e9baf4d: Search headers, footers, footnotes, endnotes, table cells, and saved field results. Fixes #703 and #694.
- 087bb78: Fix floating table positions, vertical cell text, stacked fractions, and inline pictures in later columns. Preserve equation size and pagination with automatic line spacing. Fixes #662.
- a3819aa: Wrap long words across tracked insertions in suggesting mode without splitting Unicode graphemes. Fixes #716.
- a53f75c: Render hyperlinks in headers, footers, and anchored text boxes. While editing a header or footer, use Control+K to edit or remove its links. Links in these regions do not navigate. Fixes #643.
- 36c1f04: Update list markers in text boxes inside tables and reduce repeated paragraph layout work. Fixes #639.
- 678fe91: Group tracked field controls into one review card for each insertion or deletion. Fixes #718.
- cfe3fe1: Allow on-demand font resolvers to return empty results without a configuration error.
- 0e1360d: Keep underlined trailing spaces and underscore tab leaders as single rules that reach the line margin.
- 2a8e57e: Show tracked field controls with their adjacent replacement instead of separate **Deleted** cards.
- @docx-editor.dev/i18n@2.15.0

## 2.14.1

### Patch Changes

- @docx-editor.dev/i18n@2.14.1

## 2.14.0

### Minor Changes

- 7633b2c: Add Review > Markup Options > Reviewers to filter tracked changes and comments by author without changing saved document data. Keep an optional composable toolbar shortcut with a host-provided icon. Fixes #666.
- 01022a4: CJK text now measures and paints in the `eastAsia` font the document names (`w:rFonts w:eastAsia` / `w:eastAsiaTheme`, including through `w:docDefaults` and the theme's `a:ea` typefaces) instead of the run's Latin face. `ResolvedRunStyle` gains `fontFamilyEastAsia`, and `StyleSpanRecord` gains `fontSlot`; the format painter copies the East Asian face into `w:eastAsia`, and the font catalog lists the theme's East Asian faces.
- 6b5bb8d: Add `setTrackedChangesFilter` with a predicate over complete revision items. Filtered revisions render as accepted without changing saved OOXML. Fixes #668.
- f731c52: Add an `accept` or `reject` content projection mode to `setTrackedChangesFilter`. Both modes remain view-only and preserve tracked changes in saved DOCX files.

### Patch Changes

- 1afc5f2: Treat contextual table controls as the first collapsible preset-toolbar group, so entering a table moves those controls into More before ordinary formatting controls instead of overlapping them. Keep table color pickers contained within the More panel so later controls remain clipped and scrollable while a picker is open. Fixes #669.
- @docx-editor.dev/i18n@2.14.0

## 2.13.0

### Minor Changes

- 3c66a7c: The font-substitution notice now reports only families that rendered text resolves to through the style cascade, so declarations in unused styles no longer trigger it. Adds `renderedFontFamilies()` to the tree session.
- 2ea6a9d: Saving now refreshes stale REF field results inside footnotes and endnotes as one undoable transaction with the body, so the exported note parts carry the values the pages paint; a field inside a locked or data-bound content control keeps its cached result without blocking the others, and collaborative sessions keep exporting cached results. Fixes #611
- 0860dd2: Let a font substitution carry the requested family's line box through `FontSourceSubstitution.lineMetrics`, so a substitute with different vertical metrics still paginates like the face the document names.
- b1fa0d6: REF cross-reference fields now compute their results live from the bookmark target and the resolved numbering, so references such as "Section 1.2" track renumbering edits instead of painting the saved result forever. Fixes #601.
- f1d3940: Saving now rewrites stale REF field results into the exported bytes, and REF fields inside footnotes and endnotes paint live values. Fixes #606.
- 96cdbe2: Preserve Word page breaks, paragraph flow, list formats, tables, inline controls, links, and mislabeled preview images during rich copy and paste.

### Patch Changes

- b360c3c: Paragraph spacing-after no longer counts toward the page-fit decision: a line that fits stays on its page and trailing space clips at the boundary, so an oversized `w:after` (the signature-block idiom) no longer mints blank trailing pages. Fixes #615.
- 845e38f: `AUTONUM`, `AUTONUMLGL`, and `AUTONUMOUT` fields now paint a synthesized sequential number (one counter per kind, in document order, with `\*` format switches and `\e`) instead of nothing, and `REF` number switches resolve against bookmarked auto-numbered paragraphs. Fixes #618.
- fe26cd4: Numbered lists inside text boxes in table cells and headers stay correct after a numbering edit. Headers no longer keep stale list markers or images. Fixes #622
- 16966b2: Keep a footnote whole with its reference: a note that cannot fit below its reference line moves to the next page with the line instead of splitting mid-sentence or trailing its reference as an unmarked continuation. Fixes #627
- 2d7dc10: Price the `w:keepNext` group-height lookahead at the placed column's width, so a keep group in a section with unequal explicit column widths breaks on the correct block. Fixes #623
- 346f7e6: Layout no longer eagerly measures per-character caret edges for every laid span; caret and hit-test positions are measured on demand through the same measurer, and the selection-rect APIs accept an optional measurer for exact intra-span edges. Repagination after a page-boundary edit costs about a third of before. Fixes #632
- 5cf6f08: Re-break a renumbered list paragraph when its wider ordinal overflows the hanging indent, so the first line moves to the next tab stop instead of keeping its pre-renumber position under the marker.
- 7ea84c3: Hyperlinks inside footnotes and endnotes now resolve their relationship ids against the notes part's own relationships instead of the body part's. Fixes #637
- e268614: Typing in a paragraph that carries a footnote reference no longer re-lays every note story in the document, and unchanged footnote pages keep their identity across passes so the painter keeps their DOM. Fixes #631
- 8107826: Body `PAGEREF` fields now compute the page number of their bookmark target at pagination time and refresh on save, so table-of-contents page numbers stay correct after edits and in exported files. Each field is calibrated against its authored cache; unsupported switches or a missing bookmark keep the cached result. Fixes #617.
- 0a6e44c: Resolve the REF `\t` switch and NOTEREF fields live from the document's numbering, so those references track edits instead of painting stale cached results. Fixes #612.
- 72ff41f: Footnotes taller than the remaining page now start on their reference page, share it correctly with other references, and release their space when drained, so footnote-heavy documents paginate at the correct density. A `w:cantSplit` table row taller than the band a footnote reserve leaves now takes the full page instead of failing the layout. Fixes #608.
- 8506a62: Numbered paragraphs now inherit the list id through the style chain when a style sets only the level, so multilevel heading numbering in legal templates renders. Fixes #600.
- 0d782e3: Invalidate a table's cached break correctly when drawing layout moves between its cell paragraphs: the drawing-token aggregate now preserves paragraph position instead of sorting, so two different token assignments can no longer alias. Fixes #626
- 7e85377: Declare the Node floor the text shaper needs (`^20.16.0 || >=22.3.0`) so an installer reports it before a run fails. Fixes #595.
- @docx-editor.dev/i18n@2.13.0

## 2.12.0

### Minor Changes

- 531759c: Paint theme-coloured DrawingML shapes and grouped vector graphics.

### Patch Changes

- 40699c8: Keep note overflow sheets in separate page rectangles after insertion. Fixes #513.
- 31780e5: Every authorable op kind and every accepted property, image-wrap, and content-control variant is now proven to replicate through collaboration by a journal replay-convergence fixture, or declared not-expressible with a reason. Adding an editing capability without one fails the coverage gate.
- 4c2c119: A collaborative edit that moves an existing node while changing its content — a hyperlink inserted across a tracked-change run — now replicates the change instead of duplicating the old text on every receiving peer. Fixes #557.
- 3755b98: Combine style toggle properties per level of the style hierarchy, shape small capitals with matching advances, and draw one frame around consecutive identically bordered paragraphs in a table cell. Fixes #505.
- 8fe5920: A relationship, content type, or extra part written through a transaction's `applyPackage` now survives into the package, the save, and one shared undo unit with the story edit, instead of replicating to peers while vanishing from the author's own document. Fixes #558.
- fe3b8a3: Pasting rich content into non-empty documents no longer degrades to plain text or inserts Word's macOS preview image. Word headings, captions, and image dimensions now retain their source semantics and physical size.
- @docx-editor.dev/i18n@2.12.0

## 2.11.0

### Minor Changes

- e4872fb: Replicate a cross-paragraph collaboration selection as an anchor and a head address.
- 1542e73: Fix toolbar and menu bar popups rendering behind the open navigation pane. Fixes #522
- 40578c6: Add a format painter: the `format.painter` toolbar slot, `copyFormatting` and `pasteFormatting` commands, `Ctrl+Alt+C` / `Ctrl+Alt+V` (`Command` on macOS), and Copy formatting / Paste formatting rows on the right-click menu. Clear formatting now leaves a paragraph alone when the selection only ends at its start. Fixes #519
- e4872fb: Add a provider-neutral collaboration port and session contracts so the editor can attach a replication implementation without importing a CRDT or transport.
- e4872fb: Share table-cell and header selection presence as two endpoints plus an optional cell kind.
- af77c9b: Tables match Word's default cell metrics: a table that names no style resolves the document's default table style, cell margins fall back to Word's own values, the paragraph Word writes to close a cell after a nested table takes no height, and a single-spaced line box includes the font's line gap. `StyleCascadeTable` gains `defaultTableStyleId`, and `DEFAULT_CELL_MARGINS` is no longer a uniform 3pt.
- dfaafc0: Live collaboration now reports every failure a room can reach, including a session that fails after connecting, and presence chrome finds its session through the editor rather than a prop. Adds `DocxEditorCollaborationRoot` for mounting a room and `readCollaborationDocument` for reading one on a server.

### Patch Changes

- e4872fb: Allocate bookmark ids per collaboration actor so concurrent table-of-contents edits cannot mint the same id.
- e4872fb: Give each picture its own `wp:docPr` id when two people insert an image into the same document at the same time, so Word no longer renumbers the drawings when it opens the merged file.
- e4872fb: Allocate revision, comment, relationship, bookmark, and numbering ids per collaboration actor so concurrent peers no longer mint the same id from a shared snapshot.
- e4872fb: Keep both footnotes when two people add the first one to the same document at the same time, so neither author's note becomes unreachable after the edits merge.
- e4872fb: Give each paste its own bookmark, revision, and `wp:docPr` ids when two people paste into the same document at the same time, so the merged file keeps every marker, tracked change, and drawing addressable on its own.
- e4872fb: Allocate table-of-contents bookmark names and content-control ids per collaboration actor so concurrent peers cannot mint the same value.
- e4872fb: Headless automation writes now publish to a collaboration replica before the call returns, so a script that edits and then reads a peer no longer sees the document as it stood before the edit.
- e4872fb: Insert Picture and Replace Picture now mint their `wp:docPr` and relationship ids under the collaboration actor, so two people adding an image to the same document at the same time no longer produce colliding ids. A single author still gets Word's dense numbering.
- e4872fb: A rich clipboard paste now replicates story content and imported package resources to collaboration peers.
- e4872fb: Attach a collaboration session after the editing surface finishes mounting, so a session no longer fails to start and report an error status.
- e4872fb: Comments, tracked-change decisions, tables of contents, and custom nodes now replicate while a collaboration replica is attached, so those writes are no longer refused.
- e4872fb: Comment writes now replicate the comments part, relationship, and content type to collaboration peers.
- e4872fb: Add the `create-or-join` collaboration bootstrap: every peer opens a room with the same options, the first peer seeds it and later peers join it, so hosts no longer decide out-of-band which peer creates the room. A room that two partitioned peers seeded concurrently reports the new terminal failure code `concurrent-seed` on every replica; recover by creating a new room from saved bytes.
- e4872fb: Concurrent first-create of a customXml store keeps both custom nodes on collaboration peers.
- e4872fb: Give each review author slot its own hue, so two authors no longer read as the same colour.
- 2015f33: Grow a vertically merged cell by one row when you insert a row inside its span, instead of breaking the merge and shifting the grid. In a merged table, a row that holds a cell inside a content control refuses the insert rather than marking the wrong column. Fixes #57.
- e4872fb: Minted external hyperlink relationships are indexed in both `relationships` and `externalTargets`, matching the shape after save and reopen.
- e4872fb: Image insert, list numbering, and hyperlink minting now replicate to collaboration peers instead of staying local.
- e4872fb: A collaborative replica now rebuilds only the nodes a received edit names, keeps the rest of the document by identity, and revalidates only the parts that changed.
- e4872fb: Joining a collaboration room keeps inline images, and the image selection frame sits on the selected drawing.
- e4872fb: Typing in a large document with a collaboration replica attached no longer costs a scan of every node id in the part on each edit, so an attached editor now runs at close to solo speed.
- e4872fb: Add an `offlineEditing` option to the collaboration factories and hooks: a disconnected replica keeps accepting local edits, and the buffered updates merge on reconnect.
- c4b4dab: Minify the shipped `dist/editor.css`, which halves it from 212 KiB to 109 KiB.
- e4872fb: Keep a queued collaboration edit when a remote update arrives during it, and flush each document's queue independently so two documents in one process no longer strand each other.
- e4872fb: Resolve collaboration presence addresses without scanning the document, so remote carets no longer slow down typing on long documents.
- e4872fb: Remote carets now follow a collaborator's typing instead of stopping at the last place they clicked.
- e4872fb: Remote presence highlights now measure only visible pages, so a large remote selection no longer walks the whole document on every keystroke.
- e4872fb: Rejected tracked deletions restore ordinary run text on collaboration peers, and custom-node create-part writes now carry their content-type overrides.
- e4872fb: Receiving a collaborative edit now costs the size of the edit instead of the size of the document, and a received keystroke reaches layout as the same paragraph-scoped change a local one does.
- e4872fb: Review chrome no longer commits queued typing while it reads, and a missing image at paint time shows a placeholder instead of throwing.
- d11816f: A cell merged over several rows now takes the height of the rows it covers instead of loading all of it onto the row it starts on, so the rows beside it keep their own heights and shading. A `w:cantSplit` row holding such a merge can now split across a page rather than failing the table's layout. Fixes #504
- 0d770d9: Header and footer variants resolve per page, so a title page with no first-page header starts its body at the top margin, and a sheet added for note overflow takes the variant its own page number resolves. `PAGE` and `NUMPAGES` fields evaluate the `\#` numeric picture switch instead of painting the result cached in the file.
- @docx-editor.dev/i18n@2.11.0

## 2.10.0

### Minor Changes

- 79170d8: Add continuous section breaks: `insertBreak` takes a new `sectionContinuous` kind, and the Insert > Break > Section break (continuous) menu row is live. A next-page break cut from a continuous section now really starts a page.
- 56848c8: Add an Image row to the packaged Insert menu that opens the shared file picker, and scale an inserted image down proportionally when its natural size does not fit its cell, column, or page content box. Fixes #276
- 8ac2e88: Word-like copy and paste: copy writes plain text plus HTML with an embedded document fragment, and paste restores styles, lists, tables, links, images, and footnotes — inside the editor and from external HTML. Adds a `pasteWithoutFormatting` command (Ctrl+Shift+V) and an optional `html` payload on `paste`.
- 0e3663d: Suggesting mode records a formatting change as a tracked change instead of applying it outright, so a reviewer can reject it and get the previous properties back. Formatting also reaches the same runs through the toolbar and the automation object model, and only the runs the current view shows. Fixes #495, fixes #497, fixes #498

### Patch Changes

- 99c7408: Press Enter at the end of a paragraph, and the new paragraph takes the style's `w:next` the way Word does, so a heading is followed by body text instead of a second heading.
- ab81336: Remove leftover stylesheet rules for class names the painter no longer emits, and restore the text cursor over the page content area. Fixes #239
- 0928951: Mark a drawing inside a tracked insertion or deletion with a revision outline, the standard revision datasets, and a margin change bar; a deleted picture stays visible and dimmed under all-markup and disappears from the proposed result. In suggesting mode, inserting an image proposes a tracked insertion, deleting a selected image proposes a tracked deletion, and Delete on a pointer-selected picture deletes the picture instead of the paragraph break beside it. Fixes #479
- b10d396: Run formatting (bold, italic, font family, font size, color) now applies to text inside tracked changes; it previously did nothing over runs wrapped in `w:ins` or `w:del`. Fixes #493
- 0e3663d: Double-clicking either half of a tracked replacement now selects that half. A word no longer runs through struck text, which Word paints immediately before the text proposed to replace it.
- @docx-editor.dev/i18n@2.10.0

## 2.9.2

### Patch Changes

- 541e16f: Reduce per-keystroke latency on documents with footnotes or endnotes: mutation-path note-reference scans reuse per-subtree results instead of re-walking the whole package.
- d459c9b: Refresh header and footer pages when a picture that a text box clips out of the baseline layout finishes decoding, so a page-specific projection of the box no longer keeps a loading placeholder. Fixes #467
- 88935e6: Smart text substitutions (macOS double-space period, autocorrect) now replace the text they target instead of inserting beside it, and the browser's selection fix-up around them no longer highlights a stale range or moves the caret.
- 3289402: Repaint a header or footer once a picture inside one of its text boxes finishes decoding, so the picture no longer stays a loading placeholder. Fixes #442
- af18283: Fix the image selection overlay keeping the drawing's old frame after a resize, move, wrap, or transform. Image ops now commit through the same layout/paint tail as keystrokes, and multi-section layout no longer republishes a previous pass's sheets for a section that changed inside a balancing or re-run pass.
- e01432d: Drawing selection now follows Word's object-selection rule: a document no longer opens with a drawing selected, typing beside a drawing's anchor no longer selects it, and the selection ring and resize handles align with the image instead of landing outside the page.
- ba2fd94: Reduce input delay while typing into very large documents: when the browser reports queued input behind an expensive layout pass, a keystroke commits in its own task and layout and paint follow in separate tasks, instead of one blocking flush.
- d043089: Reduce per-keystroke latency on very large documents: structural edits no longer re-derive whole-document indexes, and page-field projection reuses unchanged pages.
- a11911c: Fix footnote placement in multi-section documents: a citation on a full page of a later section now reserves space on that page, so the note sits under its citation instead of draining onto the following pages. Fixes #460
- 067cec6: Reduce per-keystroke scan work and memory use on documents with footnotes or endnotes.
- 9716e13: PAGE and NUMPAGES footers on reused pages now update when an edit changes the page count in a single-section document. Fixes #441
- e506262: Speed up typing and document open on large multi-section documents: each keystroke now pays for the edit instead of the document, and documents with footnotes open with one pagination pass instead of two.
- 0d572e0: Render list markers for numbered paragraphs inside anchored text boxes, in the body and in headers and footers, and refresh reused pages when a numbering change moves a marker inside a box. Fixes #466
- 950d5c5: Draw a thinner insertion caret with a translucent contrast ring, so the caret no longer shows a hard outline over highlighted or shaded text.
- bb31f97: Fix tracked replacements over a rectangle of table cells to land in the first cell after its struck content, and allow `proposeReplacement` to span paragraph marks with the same landing rule as typing. Text-carrying proposals (`proposeInsertion`, `proposeReplacement`, and the matching `proposeTextChange` kinds) now refuse empty or newline-containing text instead of committing it. Fixes #459
- da051fc: Suggesting mode now records page field, hyperlink, and footnote/endnote insertion as tracked changes, and an armed caret format survives an IME replacement. Fixes #463
- e568148: Fix replacements over a selection in tracked-changes mode: typing, paste, Enter, tab, breaks, and page fields now land after the struck words with the caret following, instead of reversed or in front of the strike. Multi-line paste now splits its paragraphs inside the tracked insertion, and typing over your own pending Enter merges it instead of doing nothing.
- 263ceb1: Suggesting mode now records inserted tabs, line breaks, and page breaks as tracked insertions, and an armed typing format is no longer dropped when the insert relocates past struck text. Fixes #458
- @docx-editor.dev/i18n@2.9.2

## 2.9.1

### Patch Changes

- 36ea49a: Show selected paragraph marks and empty lines with a small selection block.
- @docx-editor.dev/i18n@2.9.1

## 2.9.0

### Minor Changes

- 686a9d6: Add agent-safe document writing and revision APIs.
  - Add an explicit `original` text projection. Pending deletions remain visible, while pending insertions stay hidden. This matches Word's Original review view.
  - Add the atomic `replaceStoryBlocks` automation operation with stable paragraph identities.
  - Add the DocxEditor `revisionTextView` runtime option outside the Office.js object model.
  - Implement `proposeInsertion`, `proposeDeletion`, and `proposeReplacement` editor commands.

  Projected search ranges map back to editable model offsets and retain their projection for later range reads and searches.

- dfe6d27: Display and edit Word mathematical equations through a bounded linear-math editor.
- 0fb376a: The store entry point now exports the full review-item vocabulary: `ReviewCustomItem` joins the `ReviewItem` union, and `ReviewModelInput` carries the custom-node inputs.

### Patch Changes

- 1b7ce7c: API report snapshots now use a canonical member order, so `api:check` no longer fails across machines; no runtime changes.
- 71052d6: Internal unit-type hardening: twips and points values now carry branded types and share one conversion module, with no behavior change.
- 91d3797: Typing now skips unused note pagination and reuses unchanged document layout data in large documents. Fixes #391.
- 1367058: Typing in a long document no longer rebuilds the review paragraph-order index on every keystroke, and repeated state reads reuse the resolved caret content control instead of re-running the hit test. Replacing a block content-control placeholder now reports the paragraph swap, so review items anchored in the replacement stay activatable.
- 5d08027: Lists now suppress paragraph spacing between consecutive items when converted documents omit the built-in contextual spacing rule.
- 0f09123: List markers now reflow when the numbering level's face or size changes.
- 5fbddee: Keep font, spacing, and alignment menus visible in the responsive toolbar overflow panel.
- fae8055: The note-properties state now refreshes when a shared header or footer is re-entered from a different section, instead of reporting the previously opened section's numbering.
- 865637a: New ordered lists now start at one instead of continuing an earlier disconnected list.
- 808ffac: Typing in a multi-page section keeps the section's untouched sheets identical across passes, so paint skips them, and repaints no longer walk the whole document to collect drawing keys.
- abd2d27: Selection writes in a repeating table header now land on the page the user is looking at, so copy and typing no longer target the first painted copy.
- 94ec84e: Plain horizontal arrow keys now collapse a text selection to its start or end without moving one extra character.
- 44f11db: The editor snapshot now notifies subscribers when `hasReviewContent` changes.
- 03262fc: Review author colours now remain stable while you edit, remove, and undo comments or tracked changes in an attached document.
- 2704c4d: Speed up large-document typing by caching paragraph, section, list, and content-control lookups so keystrokes avoid repeated full-document walks.
  - @docx-editor.dev/i18n@2.9.0

## 2.8.0

### Minor Changes

- 5ae7f4d: A blank document now ships Word's built-in style gallery, so the style picker offers Heading 1 through Heading 9, Title, Subtitle, Quote, No Spacing, and List Paragraph. Turning a list on applies List Paragraph the way Word does, which closes the space between consecutive items and leaves the paragraph indented when you turn the list back off.
- 91fc4c8: Add `insertContentControl`, so an open editor can create a content control as well as fill and remove one, as a single undoable step.

  A collapsed selection inserts an empty control showing its type's prompt, the way Word does, and the first character typed replaces the prompt whole. The same position now works through the automation protocol, which refused it before.

- 91cb3e0: Added the Paragraph dialog, which sets alignment, indentation, spacing, line spacing, tab stops and the pagination flags by value as one undo step. Open it from **Line spacing options…** on the line-spacing menu, or drive it yourself with the new `setParagraphFormat` command and `useParagraphFormat` hook.
- dab6700: `selectionRects` and `spansInSelection` now require the story's paragraph order as a third argument, so a two-argument call no longer compiles. Pass the new `everyStoryOrder(layout)` when you have no story in hand: the body-only order they used to assume is what made `spansInSelection` read a selection in a header, footer or note as empty. `selectionRects` still walks body fragments only, so it returns no rectangles outside the body whichever order you give it.
- dab6700: `PaginatedSurface` gains `sectionAnchorParagraphAt` and `sectionAtPage`, `TreeDocxSessionView` gains `storyParts`, and `PlacedCell` gains `offsetX` and `offsetY`. All three are produced by the engine and consumed by hosts, so this is additive for callers.
- dab6700: Editing in a header, footer, footnote or endnote now behaves as it does in the body: lists, tables, content controls, page setup, formatting and indent all act on the story the caret is in, and every story's paragraphs are addressable by anchor. A comment authored in one of those stories is now related from the main document, so Word can see it. Pointer chrome follows too: content control outlines and the hyperlink popover resolve in the story they are painted in, and table row and column handles are offered in the story you are editing.

### Patch Changes

- ac5ec3f: Fixed bordered paragraphs drawing a separate box each instead of one box, in a section whose columns have different widths.
- 130ba52: Fixed bordered paragraphs drawing the wrong edges, and pages breaking in the wrong place, after you edited a bordered run. Fixed a refreshed table of contents losing its empty-TOC placeholder line until you reopened the document.
- 5ae7f4d: Fixed list items and other same-style paragraphs not closing up until you reopened the document.
- 7a58fb2: Fixed IME text being dropped when you compose into an empty paragraph, and fixed a composition deleting an inline image or hidden text elsewhere in the same paragraph. Composing over a selection that spans two paragraphs now replaces the whole range in one step. Text in a header, a repeating table header row, or a footnote referenced twice no longer duplicates when you compose into it.
- dab6700: A document protected with `w:documentProtection w:edit="forms"` now refuses edits in headers, footers and notes as it already did in the body. Form fields in those stories stay fillable.
  - @docx-editor.dev/i18n@2.8.0

## 2.7.0

### Minor Changes

- 010a327: Fixed paragraph formatting controls reading a paragraph's document defaults instead of its own formatting, which left "Add space before/after paragraph" with no effect on the page. `PaginatedDocxEditorHandle.setParagraphProperty` takes an `options.mergeAttributes` flag so a line-spacing pick keeps the paragraph's spacing. Fixes #360

### Patch Changes

- 4c907ed: Fixes a group of caret and scope defects: undo after editing a header no longer leaves the editor unable to type, opening a header while a footnote is open no longer refuses every keystroke, inserting a footnote over a selection replaces it instead of destroying the note on the next keystroke, redo puts the caret where the redone edit ends, resolving a tracked change keeps the caret on the text it was in, accepting the deletion of a table's only row removes the table, a selection ending at a field no longer collapses, Backspace after a table is a quiet no-op instead of a dropped keystroke, and the paragraph, delete-row and delete-column commands act on every cell of a selected rectangle.
- 447d983: Fixed the caret jumping back to the start of a header or footer after each character typed. The `change` event's revision and `getDocumentHandle().revision` now rise for every edit, including one made in a header, footer or note, and an explicit table target is no longer refused as stale after such an edit. Fixes #361
- 047b2c6: Entering a header or moving between shared header copies no longer rebuilds every visible page. The active band is retinted in place.
- 4c907ed: Typing no longer rebuilds every visible page. A document carrying a footnotes part — which is nearly every file Word writes, even with no notes in it — discarded every page record on every layout pass, and pressing Enter in a list re-measured every paragraph in the document.
- 25235c1: Pressing Enter or Backspace in a large multi-section document no longer re-lays the whole document; layout now reuses unchanged sections and whole pages shifted by the edit, and typing latency in 500+ page documents drops sharply.
- 25235c1: Typing in long documents with footnotes gets faster again: the notes pass reuses per-page footnote areas, reserves, reference hits, and mark contexts across keystrokes when nothing note-related changed, instead of re-deriving them for every page on every edit.
- 25235c1: Typing in a long document repaints only the paragraph that changed, instead of rebuilding whole pages: pages keep their identity when content controls or page-level indexes have not moved, and the document-wide indexes the toolbar and review rail read are now built per page and reused.
- 4c907ed: Typed characters now stay in order after a repaint. A repaint that followed an edit could read the browser's own selection back as the paragraph start, so the first character landed and every one after it was inserted in front of it.
- 4c907ed: Backspace now takes back a paragraph break you proposed a moment earlier, instead of proposing to delete your own proposal. Enter then Backspace in suggesting mode left an empty paragraph behind and two entries in the review pane.
- 4c907ed: Typing over your own pending suggestion now replaces it. The keystroke was refused and silently dropped, because a suggestion the same author retracts leaves the paragraph instead of staying struck in place.
- 25235c1: Typing latency in very long documents drops further: layout reuses each unchanged section's whole prepass, list numbering, font catalogs, drawing scans, and note-mark projection reuse memoized answers across keystrokes, and shaped text measurement stops rebuilding string keys per probe.
- 4c907ed: Fixes four write lanes that had drifted from the rules the others follow: Enter inside a tracked insertion now breaks the paragraph at the caret, a table inside a header or footer can be deleted, IME text in suggesting mode is proposed rather than written, and a multi-line paste proposes its paragraph breaks and leaves the caret after the pasted text.
  - @docx-editor.dev/i18n@2.7.0

## 2.6.1

### Patch Changes

- @docx-editor.dev/i18n@2.6.1

## 2.6.0

### Minor Changes

- 56bb68f: The font compatibility notice no longer reports a document that renders no text, or a family whose metric-compatible substitute is available on the platform.
- 622c4f9: `document` and `load()` now accept `'blank'` for an empty document. Omitting `document` still means no document at all, which holds the editor on its loading screen with every control disabled. Fixes #275
- c6529c8: ESM browser builds no longer fail with `Module not found: Can't resolve 'module'`, and the new `setHarfBuzzWasmUrl` points bundlers that emit no WASM asset (esbuild, Bun) at a self-hosted `harfbuzz.wasm`. Server-side shaping over ESM now needs Node 20.16 or 22.3 and later. Fixes #282
- 0452f9c: Opening a review card no longer selects the change's text: the caret moves to the start of the range and the card's own highlight marks it, so the reader keeps whatever they had selected. Read `item.ranges` (revisions) or `item.range` (comments) for what a card is about, rather than the selection after `setActive`.
- 0652ae4: Replace `PaginatedSurface.session` with the PM-free `TreeDocxSessionView` and remove unsupported projection methods from the public editor surface.
- 9a64477: Tracked changes are now colored per author by default, the way Word shows them, and review cards carry each author's color. Mount `DocxEditor.AuthorStyle` to give a named author their own color, background, class names, or avatar, or `DocxEditor.ColorByChangeType` to keep the previous green-and-red rendering.

  Comment authors share the same colors, and every element with an author — painted spans, comment highlights, cards, balloons, and markers — carries `data-review-author` and `data-review-author-slot`. This renames the painted span's `data-revision-author` and the `--doc-review-author` custom property, which is now `--doc-review-author-current`; update any CSS that used the old names. Read the roster with `useReviewAuthors()` or `editor.getReviewAuthors()`.

- 008243e: Viewing mode no longer offers write affordances it refuses: the header and footer hover invitation, content-control widgets, image resize handles, and the custom-node and comment context-menu rows. Content-control edits are now refused in viewing instead of committing.

### Patch Changes

- 7e59774: The caret now moves freely through tracked-deleted text, one character at a time, as Word does. Text typed with the caret inside a deletion lands beside the deletion instead of corrupting it.
- 3c80f4f: Fix inter-word gap painting on lines that merge two paragraphs in a resolved revision view: a drawing in one half no longer shifts or doubles gaps in the other half.
- 3c80f4f: Fix the selection highlight in justified paragraphs: the band is now continuous across stretched inter-word spaces instead of breaking into one block per word. Underline and character shading also continue across those spaces, as Word draws them.
- bc614bd: Anchored images in the document body now keep their place when a header or footer is taller than its margin. A page-relative image was pushed down the page by the header height, and a bottom-margin-relative one followed an oversized footer. Fixes #274.
- 1ce2f55: Resolved comment miniatures now show a hover fill, and the reply field shows a focus outline.
- 887f67f: Viewing mode refuses every path into header and footer editing, not only a double-click, and a document opened in viewing no longer comes up with an editable pages layer.
  - @docx-editor.dev/i18n@2.6.0

## 2.5.0

### Minor Changes

- d905af3: PAGE, NUMPAGES, and SECTIONPAGES fields in the document body (and body tables) now render the page number, document page count, or section page count when the field has no cached result, instead of showing blank.
- 5c65a88: Opening a large document now shows a loading screen instead of freezing the page: the engine mounts it behind one painted frame, `snapshot().isOpening` reports that window, and `DocxEditor.Loading` gains an `overlay` variant that the packaged React frame mounts by default.
- d905af3: Document-property fields (TITLE, AUTHOR, SUBJECT, KEYWORDS, LASTSAVEDBY, COMMENTS, and DOCPROPERTY for those names) now render their value from the document properties when the field has no cached result, instead of showing blank.
- d905af3: HYPERLINK field links now work with the link popover the same way typed links do: the popover opens read-only over one, Ctrl/Cmd+K reaches it, and it dismisses when the caret leaves the field. Two adjacent HYPERLINK fields that point at the same target now render as two separate links.
- 346cc78: Tracked changes on a paragraph mark now reach the page and the review pane: every decision on a mark is read rather than the first, a paragraph moved whole raises a card and resolves, a format change on the mark is published, a mark inside a table cell is drawn, the margin gets its change bar, and a resolved view draws no attribution. Renumbering a list or a footnote, and every field a fragment publishes, now take part in incremental layout reuse, so a reused page no longer shows a value the document has moved past.
- 289a7a1: Clicking a tracked-change card now opens that card, and text one reviewer inserted and another struck opens the deletion, as Word reads it.
- 5a2f3ed: A review card for a paragraph break now says which change it is. A deleted break read as "Inserted paragraph break", which is the reverse of what accepting that card does, and both halves of a moved paragraph read the same way.
- 5a2f3ed: The resolved display modes now merge the paragraphs their decisions merge, in the body, in table cells, and in headers and footers: a paragraph whose mark a tracked change deleted runs into the next one in the final view, as it does in Word and as accepting the change already did. Accepting a run of deleted paragraph marks also collapses them into one paragraph rather than into pairs, and no longer carries content past a table or a content control.
- 266a086: The `mode` option accepts `'suggesting'` and now decides the mode a document opens in; the React and Vue `<DocxEditor>` components default it to `'edit'`, so a document carrying `w:trackRevisions` opens ready to type there. Omit `mode` on `createDocxEditor` or `DocxEditor.Root` to keep following the document's request.
- d905af3: SYMBOL, MACROBUTTON, and GOTOBUTTON fields and w:sym symbol runs now render, legacy FORMCHECKBOX and FORMDROPDOWN fields paint their w:ffData state, and PAGE-family fields nested inside other fields evaluate per page. HYPERLINK fields are clickable links with the same target sanitization as typed hyperlinks.

### Patch Changes

- f3e5d58: Keystrokes arriving in a burst now land as one transaction and one layout flush instead of one per character, so fast typing in long documents stays responsive; a burst is also one undo step and one tracked change.
- 192c644: Pasting from an application that offers only an HTML flavour now recovers its text more faithfully: an attribute value holding a `>` no longer truncates the paste, unterminated markup is no longer pasted as literal text, and a very large table no longer blocks the page. Reading a document's content types no longer uses a pattern a crafted file could make backtrack.
- f811b44: Memoize package snapshots, section enumeration, and list resolution so a keystroke in a long document no longer rescans the whole tree; typing in large documents is significantly faster.
- 4a57eed: Update harfbuzzjs to 1.6.0 (HarfBuzz 14.3.0). Shaping output does not change.
  - @docx-editor.dev/i18n@2.5.0

## 2.4.1

### Patch Changes

- @docx-editor.dev/i18n@2.4.1

## 2.4.0

### Patch Changes

- @docx-editor.dev/i18n@2.4.0

## 2.3.1

### Patch Changes

- 1c9b6a2: Long documents now reuse pagination after explicit page and section breaks, avoiding full-document work for ordinary typing, wrap-inducing edits, and character, word, line, vertical, or document-edge caret movement. Rapid typing preserves input order while coalescing pending page, toolbar, and review-rail refreshes, and repeated tracked deletions stay compact instead of adding one OOXML run per keypress.
- 1c9b6a2: Rapid typing no longer reorders characters when a deferred paint leaves the DOM caret behind the model. Native and touch carets that return to that leftover offset still edit there.
  - @docx-editor.dev/i18n@2.3.1

## 2.3.0

### Patch Changes

- @docx-editor.dev/i18n@2.3.0

## 2.2.1

### Patch Changes

- 35f6d04: Fix exported comment replies opening as separate comments instead of a thread in Microsoft Word.
  - @docx-editor.dev/i18n@2.2.1

## 2.2.0

### Minor Changes

- 3096225: The document now fits its container by default, so a narrow window shrinks the page instead of overflowing it and opening the comments pane shrinks the document rather than pushing it off screen. Drive it with `Editor.setZoomMode` or React's new `useZoom` hook, and pass `zoomMode={{ type: 'fixed' }}` to keep the old behavior.

### Patch Changes

- 9c25492: Keep legacy FORMTEXT result text editable with character-accurate caret and selection offsets.
- 04c2379: Programmatic selections made while embedded fonts load now keep their range and visible highlight after the shaped-font remount.
- f0e4ab9: Tracked changes on a field's result now render as tracked. A deletion or insertion around the value of a cross-reference, page number or form field previously painted as ordinary unchanged text, so a reviewer saw no strikethrough or author colour on an edit the review sidebar was reporting correctly. A paragraph containing such a field also measured longer than what was laid out from it, which put the caret and the keystroke at different offsets — clicking after the field placed the cursor in one place and typing appeared in another. `w:fldSimple` now paints its cached result instead of blank space, allowlisted PAGE/NUMPAGES/SECTIONPAGES nested inside a non-page simple field evaluate per sheet rather than reusing the saved cache, and field results carry Word's grey field shading — always for legacy form fields unless the document sets `w:doNotShadeFormData`, and per the new `fieldShading` option (`never` / `when-selected` / `always`) for the rest.
- Updated dependencies [568ccf7]
  - @docx-editor.dev/i18n@2.2.0

## 2.1.3

### Patch Changes

- @docx-editor.dev/i18n@2.1.3

## 2.1.2

### Patch Changes

- efd3d76: Menus and popovers now paint above the editor's own furniture. Toolbar dropdowns, the menu bar, colour pickers and the hyperlink popover sat at a lower z-index than the navigation gutter and table chrome, so opening File put the menu underneath the navigation toggle. Layering is now three `--doc-z-*` tokens (`chrome`, `overlay`, `context`) rather than a dozen hand-picked numbers.
- 69a97f3: `setActiveReviewItem` and `useReview().setActive` take a `reveal` option, so a host can choose where an activated change lands instead of taking the engine's default: `'start'`, `'center'`, `'centerIfNeeded'`, `'nearest'`, or `false` to select the item without moving the viewport at all.
- ede69f6: Activating a review card now reports whether it landed. `setActiveReviewItem` returns an `ExecResult` and `useReview().setActive` a boolean, so a host walking the queue with next/previous controls can tell a step that did nothing from one that worked — activation is refused for an unknown key, an item with no range, a story that will not open, and a revision kind the rail excluded. Review items carry a matching `activatable` flag, so a card that cannot be clicked can be drawn that way instead of discovering it on click.
- 802ab3e: The collapsed review rail now draws a glyph for what each marker actually is — an insertion, a deletion, a formatting change, a comment or a custom node — instead of one comment bubble for every kind. A custom node names its own through `reviewCard`'s new `icon`, and the `Markers` part takes an `icon` of its own for a host that wants to draw all of them itself.
- 4fa91bd: The painted-document rules are now scoped to the editor. Around a hundred `.layout-*` and `.paged-editor*` selectors shipped unscoped, so a host with its own `.layout-page-header` or `.layout-page-content` had those elements restyled by the editor's stylesheet. The class names are unchanged; only the rules moved under `.docx-editor`. The stylesheet guard now exempts `.docx-` alone, so nothing else can ship unanchored.
- 4fa91bd: The y-prosemirror remote-cursor styles are now scoped to the editor. `.ProseMirror-yjs-cursor` is y-prosemirror's class name rather than one the engine mints, and it shipped unscoped, so a host running its own ProseMirror editor with Yjs on the same page had its remote cursors restyled. The stylesheet guard no longer treats `.ProseMirror-` as an engine-owned namespace.
  - @docx-editor.dev/i18n@2.1.2

## 2.1.1

### Patch Changes

- d74c5d6: Jumping to a tracked change or a selection now lands on it: the reveal was measuring caret geometry against the top of the sheet rather than the page's content box, so every jump stopped one page margin short and left the target just under the fold. Reveals that have to travel now centre their target instead of stopping the moment it clears the bottom edge, and one that is already on screen still does not move.
  - @docx-editor.dev/i18n@2.1.1

## 2.1.0

### Minor Changes

- a9fd363: BMP and WebP images now render instead of showing an unsupported-format placeholder.
- 3310029: Custom nodes can carry a payload larger than the 64-character `w:tag` cap, in a customXml data part an SDT binds to, with a sweep that collects payloads whose control was deleted and a removal that leaves no record of the store for documents exported outside the system.
- d116599: Custom nodes can be inserted, updated and removed inside a header, footer or note, including a node carrying a payload: the control lands in that story while its customXml store stays on the main document part, where Word looks for it. Which story a write targets now comes from the node or paragraph id rather than from wherever the reader happens to be, so a caller can address a node in a story it has left. Inserting, updating and removing all refuse a document open for viewing instead of editing it — these writes go through the store, below the editing-mode gate — and report the same `locked` code the engine's own refusal uses.
- dbf5501: Every remaining `ep-` prefixed CSS class and keyframe is renamed to `docx-editor-`, so the whole stylesheet shares one namespace with the `.docx-editor` root class. If your own CSS targets an `.ep-*` class or the `ep-caret-blink` keyframe, switch it to the same name under `docx-editor-` (`.ep-one-surface__caret` becomes `.docx-editor-one-surface__caret`).
- 8b4830e: Review navigation now goes where it says it does: activating a card selects the item's whole range and scrolls to it even when your own UI holds focus or the target page is not yet materialized, walking from a header change back to a body change leaves the header story so the body card activates again, and the `setSelection` command reveals its target. New `setReviewActivationExclusions` lets a host rail tell the engine which revision kinds it hides, so clicking tracked text never opens a card the rail does not render.
- 7a72c42: Tracked changes and comments inside footnotes and endnotes now reach the review queue. They get cards with real geometry, `getTrackedChanges` names the story holding them, the caret can make one active, opening a card enters that note, accept and reject resolve against the note's own part, and a note card can be replied to — commenting anywhere after a note reference was refused before, because the offset walk counted note marks as no characters. Commenting outside the body works the same way: a range selected in a header, footer or note offers the affordance and the comment lands in that story. `focus(scope)` honours its argument, and a scope it cannot open is refused without first closing the story the reader had open.
- 43c3e6a: The shipped stylesheet is now precompiled and fully namespaced: every Tailwind utility, editable-surface rule and keyframe is scoped under the renamed `.docx-editor` root class (previously `.ep-root`), so the CSS no longer collides with a host app's Tailwind setup and styles the chrome correctly in hosts without Tailwind. If your own CSS targets `.ep-root`, switch it to `.docx-editor`.
- d793994: TIFF images now render instead of reserving their extent behind a placeholder. The image decode port's `convertMetafile` hook is renamed to `convertPreserved` and receives TIFF alongside EMF and WMF.

### Patch Changes

- d793994: The caret now carries a contrasting ring, so it stays visible against dark content. Clicking beside a dark image, or arrowing onto the line one sits on, no longer leaves the insertion point invisible.
- 6dee1e3: Comment markers now land on the character they were asked for in paragraphs holding a drawing, a field or an inline content control, and a comment can be anchored inside a content control at all. The comment writer measured those paragraphs with a walk of its own that counted such elements as nothing, so commenting near one was either refused outright or, worse, placed the marker silently on the wrong character. A marker at the far edge of a complex field is also placed after the whole field rather than among its parts, where Word would drop it on the next field rebuild.
- f4eac0c: Update fast-xml-parser to 5.10.1.
- b3e3457: Pin the node and mark name unions on `treeSchema` so the generated type declaration is identical between builds.
- 7dce3ba: Keep sub-1pt drawing extents at full paint height so Word's hairline form-rule bars stay visible instead of shrinking to a sub-pixel clip.
- a758db1: Fix images in a header or footer staying on the loading placeholder forever. The picture decodes, but the page kept the furniture it was laid out with, so it never showed.
- 42406bc: Header and footer ink now overflows its band like Word instead of being clipped: anchored shapes offset past the content width or below the header text stay visible, and negative indents hang into the margin. Overflowing shapes stay inert until the band is edited, so they never swallow clicks meant for the body.
- d793994: Fix a band of blank space under an inline image in a paragraph using multiple line spacing. The multiple now scales the text line, as Word does, instead of the image's own height.
- d89ef55: Stop binding Cmd+R for right alignment on macOS: the browser reserves that chord for reload, so the old binding re-aligned the paragraph and the page still reloaded. Right alignment stays on Ctrl+R on every platform.
- d56b1a5: Speed up the document pipeline on long documents: opening, laying out, editing and saving a 500-page document is roughly a third faster end to end, and unchanged-document layout passes drop by more than half. Parsing, validation, layout keying and serialization now avoid recomputing facts already proven for unchanged, immutable nodes; no validation or security bound changed.
- 34be525: Apply Word's automatic paragraph spacing when `w:beforeAutospacing` or `w:afterAutospacing` is set, instead of the measurement the flag replaces. Documents written by Word's HTML filter carry it on every paragraph and were laid out 9pt tight per boundary, which moved page breaks.
- 765e617: Stop applying paragraph-mark `w:pPr/w:rPr` font size to content runs that inherit the paragraph style. Mark formatting still sizes empty lines and last-line mark height.
- 113ed44: Tracked changes from other editors now coalesce the way Word shows them: adjacent same-author deletions or insertions merge into one review card, and a deletion meeting an insertion pairs into a single Replaced card regardless of how far apart their timestamps are.
- 3f70246: Speed up comment and tracked-change derivation on heavily reviewed long documents: re-reading the review queue over an unchanged document is ~25x faster, and the re-derive after an accept, reject, comment write or undo drops by more than half. Derivation semantics are unchanged.
- 8b4830e: Review and navigation now land in the story they name: accepting or rejecting a header or footer card leaves the caret inside that story instead of throwing it into the body (after which every keystroke was silently refused), replying to a header or footer card writes into that part instead of being refused, and jumping to a body search hit or outline heading leaves an open header or note first.
- 585413d: Fix caret and hit-test drift on lines containing superscript or subscript text. The shaped measurer rounded the reduced super/subscript size to a whole half-point, measuring those runs up to 3% wider than they paint; the caret landed mid-glyph for the rest of the line.
- cc82d50: Pictures inside footnotes, endnotes and text boxes now render. They previously painted nothing at all, not even a placeholder.
- ec538fa: Fix suggesting mode dropping text typed at the start of a paragraph that carries properties, which made the keyboard look dead in the item Enter had just opened. An empty list item's marker also no longer paints over the item above it.
- 45c9b93: Anchored text boxes now render their content clipped inside the shape's extent in the body, headers, and footers, with PAGE / NUMPAGES / SECTIONPAGES fields inside header/footer text boxes evaluated per page. Editing a header or footer whose direct content is nearly empty now shows a full-height edit band instead of a hairline.
- 0a62c6d: Typing in a tracked table row no longer drops that row's tracked-change card, so the row insertion stays acceptable and rejectable.
- e215962: Trailing tabs no longer start a new line, so a header authored as tabbed columns keeps its own height and stops pushing the body down the page. Header and footer shapes marked `behindDoc` now paint beneath the body text instead of over it.
- 434454d: Paint form-blank underlines across tab advances: an underlined `w:tab` now draws a rule for the reserved stop width instead of relying on CSS text-decoration on an invisible tab glyph.
- Updated dependencies [232728c]
  - @docx-editor.dev/i18n@2.1.0

## 2.0.1

### Patch Changes

- 51f14f5: Add the `repository` field to the core package manifest so npm can verify its provenance statement on publish.
  - @docx-editor.dev/i18n@2.0.1

## 2.0.0

### Major Changes

- 26095c6: Initial release.

  A WYSIWYG `.docx` editor that runs entirely in the browser: it opens a Word file, paints the real paginated layout, edits it in place, and writes a `.docx` back out.
  - `@docx-editor.dev/react` — the React adapter. `<DocxEditor document={bytes} />` for the packaged editor, or compose `DocxEditor.Root` / `.Viewport` / `.Content` with the hooks (`useEditorState`, `useEditorCommand`, `useDocxEditor`) to build your own chrome.
  - `@docx-editor.dev/core` — the framework-agnostic engine: OPC/XML reading, the canonical OOXML tree, layout, paint, and the `Editor` contract the adapters render.
  - `@docx-editor.dev/i18n` — the shared string catalogue, with nine locales.
  - `@docx-editor.dev/editor-api` — a batching document object model for automating a document from a server or from an editor already open in a page.
  - `@docx-editor.dev/pro` — tracked changes, comments, and custom nodes.

  Word fidelity is structural: styles, theme colours, tables, headers and footers, section layout, numbering, and tab stops resolve through the same cascade Word uses, and content the editor does not model round-trips untouched.

- 26095c6: `setSelection` now types the forms it actually accepts. `EditorSelection` gained the `{ anchor, head }` paragraph-id pair the engine honours, and lost the `SemanticTarget` and `DocLocation` arms it never accepted, so the outline and any other caller can move the caret without a cast.

  Breaking if you passed a `SemanticTarget` or a `DocLocation`-ended range to `setSelection`: both were refused at runtime with `unsupported`, so working code is unaffected.

- 26095c6: Remove `EditorHost`, `EditorConfig` and `createEditor` from the public surface. They described a retired pipeline in which the adapter supplied DOM handles and a display sink; the editor has painted its own surface since `createDocxEditor` replaced it, and none of the three had a caller. Use `createDocxEditor` with `DocxEditorConfig`.

### Minor Changes

- 26095c6: Put the caret in the right place on an empty paragraph. A centred or right-aligned one drew it at the left margin, and one with a first-line indent ignored the indent; in both cases it only jumped to the correct position once a character was typed. Lines now publish their aligned content origin as `LineRecord.contentX`.
- 26095c6: The root entry and the `contracts/*` entries now export the types their own signatures hand out — `CanResult` from `can()`, `TextMatch` from `findText()`, `TableContext` from `query()` and around 60 more that were previously unnameable from the entry point that returns them. The root re-exports the whole `Editor` contract rather than a hand-listed subset, so it cannot drift from it again.

  Removes `@docx-editor.dev/core/contracts/plugin` and `@docx-editor.dev/core/contracts/mcp`. Every function in them threw, and `coreTools` had no runtime binding at all. Extensions and MCP are deferred to a separately specified contract; `EditorModule` is the supported seam.

### Patch Changes

- Updated dependencies [26095c6]
  - @docx-editor.dev/i18n@2.0.0
