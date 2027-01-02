# @docx-editor.dev/pro

## 2.48.0

### Minor Changes

- e1a512e: Collaboration avatars and caret labels accept an `identify` function, so your app can show verified names and pictures instead of the names that participants publish. The React and Vue collaboration hooks also accept `licenseKey`. Fixes #535
- 9915128: When you undo a paste in a shared document, a picture, style, footnote, or endnote that another participant's content uses stays in the document. `OoxmlPackage` has an optional `hiddenRelationships` field, which lists the relationships that shared state holds and the document does not show. Fixes #3344

### Patch Changes

- a24cec1: Keep the right value in each content control when people suggest values in adjacent controls, or when one person undoes a suggestion that another person accepts. Fixes #3367. Fixes #3369.
- 2758301: Collaborative sessions no longer stop when two people change the title, tag, or lock of one content control at the same time, or both clear its value. An undo during concurrent formatting no longer hides another property of the same paragraph or content control from one participant.
- d29b4f8: When two people set the same dropdown, combo box, date, or checkbox content control at the same time, one of the two values stays. The values no longer join, and placeholder text no longer becomes part of a value. Fixes #3301
- df3fb5f: Collaborative sessions no longer stop when two people crop, rotate, or flip one picture at the same time. Two people who set the link or the locks of one picture at the same time no longer leave a duplicate element in the saved document.
- dd774cf: Collaborative sessions no longer stop when one person rotates or locks a picture while another changes its text wrap.
- f829ce8: A content control within a line stays and shows its placeholder text when two people each delete a different part of its value at the same time, and an undo returns the deleted text. Sessions no longer exchange updates without end when one person clears a control in which two others set values. Fixes #3363, fixes #3366, fixes #3419
- 67e6c57: A picture that you move to another paragraph stays in the document when another participant joins that paragraph to the one before it at the same time. Fixes #3331
- f829ce8: Text that one person types or joins to a paragraph stays when another person joins that paragraph to the one before it and deletes the letters beside the new text. Text in a joined paragraph no longer appears twice when two people type there at the same time. Fixes #3388, #3393, and #3408.
- f829ce8: Text no longer disappears when two participants join paragraphs on both sides of one that looks empty after an Enter met another participant's typing. Fixes #3427.
- 53a62bb: When two people join neighboring paragraphs at the same time, text next to deleted or replaced characters no longer disappears. Text typed in a paragraph that another person joined no longer appears twice after a split. Fixes #3380 and #3391.
- 2f4886f: A picture that you move to another paragraph stays in the document when another participant deletes the whole paragraph it left at the same time. Fixes #3364.
- 705a252: When two people delete overlapping parts of the same text and both undo, the text returns in its original order. Before, the text that followed the deleted part could move into the middle of a word. Fixes #3414
- d4ddcda: In a shared document, undoing a paste no longer breaks another participant's link to the same address. Fixes #3322
- f829ce8: A tab, line break, or picture no longer moves away from its text when several participants split or type in the same paragraph at the same time, and it stays when one of them joins those paragraphs while another edits the line before. Deleting it on its own removes it everywhere, but deleting a whole paragraph can still leave it in another one. Fixes #3420 and #3423.
- f829ce8: A collaboration room created from a document now shows the placeholder text of an empty content control to every participant, as a document opened without collaboration does. Fixes #3384.
- 45689c1: Values that two people suggest for one content control at the same time stay in one control. When one person accepts a suggested value while another rejects it, the control stays and keeps one of the two values. Fixes #3350, fixes #3351
- f829ce8: Undoing a typed letter no longer removes or moves the text after a tab or picture when other participants joined paragraphs at the same time. Text typed in joined words no longer hides the letters behind it. Fixes #3416 and #3417.
- 46374e4: Keep typed text in front of a content control when another person changes the control's value, and keep the formatting of text typed after text that another person undoes. Fixes #3406. Fixes #3451. Fixes #3452.
- 758cace: In a shared document, text typed over the placeholder of a content control now keeps every letter when two people type at once, and an undo returns the complete placeholder. Before, a letter that the text and the placeholder both had could be lost. Fixes #3497
- f829ce8: Text that one person types after joined text stays in its place when that person deletes the joined text and another person splits the paragraph at the same time. Fixes #3386.
- c4f27f7: Text that you type in a joined paragraph stays after the join was undone and done again. Before, the text could disappear and the collaboration session could stop. Fixes #3404.
- f829ce8: Text that one person types stays when another person empties its paragraph and joins it to a paragraph that holds only a tab, break, or picture, and that paragraph is joined further up at the same time. Fixes #3412.
- f829ce8: Text that one person types in a paragraph stays when another person joins that paragraph to the one before it. This includes text typed next to a tab, break, picture, field, link, content control, or deleted letter in a paragraph that also has other text, and in an empty paragraph. An undo of a join beside a picture no longer stops the session. A letter typed after an undone join and a split stays in its paragraph. A tab or picture that is deleted after two people joined its paragraph at the same time stays deleted. Fixes #3362, #3383, #3387, #3392, #3403, and #3405.
- f829ce8: Text that one person types in a paragraph that holds only a tab, a break, or a picture stays when another person joins that paragraph to the one before it. Text joined behind such a tab also stays. Fixes #3401.
- 551cb80: Text typed inside or right behind a paragraph that two participants joined at the same time stays beside the letter it follows. Before, later typing could move in front of it, or the letter could show outside the word. Fixes #3418.
- 61de38e: Undoing text typed in a content control placeholder no longer puts the placeholder back over text that another person added to the control. Fixes #3474
- 18476df: A tab, a break, or a picture stays in the document when two people join the same paragraphs at the same time, another person types there, and one of the joins is undone. Fixes #3410
- Updated dependencies: @docx-editor.dev/core@2.48.0, @docx-editor.dev/react@2.48.0, @docx-editor.dev/vue@2.48.0

## 2.47.0

### Minor Changes

- 755a2f8: [Breaking collaboration upgrade](https://www.docx-editor.dev/docs/2.x/pro/collaboration-versions#upgrade-rooms-to-format-1772). Rooms compress the starting document to reduce storage and initial sync traffic. The server upgrades eligible rooms when it loads them.
- 755a2f8: Listener edits reach the room before the call returns, and each undo or redo sends one update. Custom `CollaborationDocumentPort` implementations can use `afterPendingJournals` to report when an edit ends without a journal.
- 755a2f8: [Breaking collaboration upgrade](https://www.docx-editor.dev/docs/2.x/pro/collaboration-versions#upgrade-rooms-to-format-1672). Concurrent typing stays in the document when another participant joins an empty paragraph into the previous paragraph. Fixes #2947
- 755a2f8: [Breaking collaboration upgrade](https://www.docx-editor.dev/docs/2.x/pro/collaboration-versions#upgrade-rooms-to-format-1672). Keep text visible when two people type offline and join adjacent empty paragraphs.
- 755a2f8: [Breaking collaboration upgrade](https://www.docx-editor.dev/docs/2.x/pro/collaboration-versions#upgrade-rooms-to-format-1672). Keep joined text visible when two people edit it and one undoes and redoes an edit.
- 4b7e977: Open collaboration rooms faster. The editor takes the document from the collaboration session, so you can mount it without `document`, and the room writes its DOCX bytes only when you read `document`. In React and Vue, check `session` instead of `document` to know when a room is ready.
- b4513ae: The hyphenation `patterns` option accepts keys with a script or region, such as `en-GB`. The longest matching key applies, and other text in the language uses the primary key, such as `en`.
- c8d5c87: Use `createServerCollaboration` to open a shared document for server automation. The host can read the room's parts without building a complete DOCX archive.

### Patch Changes

- 755a2f8: Stop a saved room upgrade if updates are missing or the export disagrees with the document in the previous format.
- f52450f: Prevent redo from deleting text another participant added to a restored text box, footnote, or endnote. This includes equation text.
- 755a2f8: Room compaction keeps the stored state while it holds an edit that waits for a missing update. Previously, the compacted room lost that edit.
- 9f5c24e: Prevent an edit in an early Yjs listener from deleting text that another participant just sent.
- b4513ae: A selection set by the host right after a peer's edit now reaches other participants, even at unchanged offsets. Later peer edits no longer move that selection to its earlier text.
- 3d937ca: The collaboration server preserves out-of-order edits and the last complete export when a room closes. Isolate waiting rooms from older servers and their export jobs before rollback.
- 755a2f8: Keep the picture and any unsent edits in a local draft if a custom picture reader throws. Save the draft before you rejoin the room.
- d098393: Compaction keeps the original room when updates are missing. The server refuses upgrades, and `migrateCollaborationRoom` throws `remote-apply-failed` until those updates arrive.
- 7c5c6df: Keep the next paragraph’s text when you join it to an empty paragraph that a peer’s Undo restored during reconnection.
- 517750a: The editor does less work when placing text from long paragraphs after a shared edit.
- 767d35e: The editor avoids repeated paragraph scans when you edit joined text after Undo or Redo.
- 3d937ca: The collaboration server preserves edits that arrive when a participant reconnects during the last room save. It keeps the last complete DOCX while the room waits for missing updates.
- 9c76581: Keep another participant's typing when you redo a document replacement that removed a header, footer, footnotes, or endnotes part.
- f519315: Prevent redo of a cell merge from hiding text received in a previously blank cell.
- 6106b5e: Block redo when a cell merge would move text to or from a cell that another participant removed.
- a0675a3: Keep text when a listener interrupts collaborative Undo or Redo. Keep the local draft available if a listener stops a write before it reaches the room.
- ec08c2c: Keep text changes visible in the editor and saved DOCX when a split triggers a listener that joins paragraphs.
- 9efd4c8: Keep edits from collaboration listeners in the same server undo group. Keep adjacent typing in its own step.
- a2eac17: Keep text that another participant sends while the editor records paragraph joins for Undo.
- 230c4d3: Keep listener edits visible after reconnect, including paragraph joins and text changes during a join repair. Refuse edits until the document port can publish them.
- 90d8694: Keep restored paragraph text visible in the editor and saved DOCX when a collaborator’s undo and redo arrive together.
- e4b0900: Keep a collaborator’s text visible when updates for undoing a paragraph break arrive out of order.
- 755a2f8: Keep offline typing visible when you redo a paragraph join that another participant also made. Redo waits if the destination no longer exists.
- 3d937ca: The collaboration server checks saves between exports and keeps live edits available for repair if an export fails.
- 75f819e: Review cards for later pages wait for their text while a large document opens. The active card stays visible.
- d4b9a7c: The `reviewDecision` event lists each tracked change that a local decision accepts or rejects. Undo and redo of the decision fire it again with the same `decisionId`.
- 5601b9f: Comment controls do fewer button lookups when a thread opens and when a comment is deleted. After a comment edit closes, focus stays in the document if you move there before the comment's actions button gets focus.
- 15e326c: Undo in a collaborative document no longer leaves a tracked paragraph mark on the paragraph above when the undone edit inserted tracked paragraphs and deleted the empty paragraph after them, or inserted a tracked table. Fixes #3076
- 755a2f8: An undo of a paste over a selection keeps the text that another participant joined to the selected paragraph at the same time. Previously, that text could disappear for everyone.
- 12b383a: Keep typing in the restored paragraph when another participant undoes a short word before you undo a join.
- Updated dependencies: @docx-editor.dev/core@2.47.0, @docx-editor.dev/react@2.47.0, @docx-editor.dev/vue@2.47.0

## 2.46.0

### Minor Changes

- 0678a5f: [Breaking collaboration upgrade to format 1.6.6.2](https://www.docx-editor.dev/docs/2.x/pro/collaboration-versions#upgrade-rooms-to-format-1662). Participants keep [concurrent changes to different section properties](https://www.docx-editor.dev/docs/2.x/pro/collaboration-versions#upgrade-rooms-to-format-1661), including header and footer distances. Fixes #2679
- 0678a5f: [Breaking collaboration upgrade to format 1.6.6.2](https://www.docx-editor.dev/docs/2.x/pro/collaboration-versions#upgrade-rooms-to-format-1662). [Concurrent comment deletion](https://www.docx-editor.dev/docs/2.x/pro/collaboration-versions#upgrade-rooms-to-format-1661) leaves no orphaned thread entry, and simultaneous replies remain available as separate comments.
- 0678a5f: [Breaking collaboration upgrade to format 1.6.6.2](https://www.docx-editor.dev/docs/2.x/pro/collaboration-versions#upgrade-rooms-to-format-1662). [Text typed at the start of a cell](https://www.docx-editor.dev/docs/2.x/pro/collaboration-versions#upgrade-rooms-to-format-1661) stays before the moved text when another participant removes the table.
- 0678a5f: [Breaking collaboration upgrade to format 1.6.6.2](https://www.docx-editor.dev/docs/2.x/pro/collaboration-versions#upgrade-rooms-to-format-1662). [Simultaneous first replies](https://www.docx-editor.dev/docs/2.x/pro/collaboration-versions#upgrade-rooms-to-format-1661) share one thread entry, so you can resolve, reopen, and delete the comment.
- 0678a5f: [Breaking collaboration upgrade to format 1.6.6.2](https://www.docx-editor.dev/docs/2.x/pro/collaboration-versions#upgrade-rooms-to-format-1662). Rooms use less memory by storing each unedited theme, font table, web settings, and effects style part once.
- 0678a5f: [Breaking collaboration upgrade to format 1.6.6.2](https://www.docx-editor.dev/docs/2.x/pro/collaboration-versions#upgrade-rooms-to-format-1662). [Concurrent paragraph splits](https://www.docx-editor.dev/docs/2.x/pro/collaboration-versions#upgrade-rooms-to-format-1561), multiline inserts, and undo preserve text order and other participants’ changes. Fixes #1972
- 0678a5f: Clients confirm a room drain only after the server acknowledges their edits. The server reports incompatible connections and backup status, and preserves the original room if a backup fails.
- 0678a5f: Deploy the 2.45.1 bridge before a [live upgrade from format 1.5.5.1 to 1.6.6.2](https://www.docx-editor.dev/docs/2.x/pro/collaboration-versions#upgrade-rooms-to-format-1662). Verify participant recovery, backups, and exports before you switch room servers.
- 0678a5f: [Breaking collaboration upgrade to format 1.6.6.2](https://www.docx-editor.dev/docs/2.x/pro/collaboration-versions#upgrade-rooms-to-format-1662). [Smaller room records](https://www.docx-editor.dev/docs/2.x/pro/collaboration-versions#upgrade-rooms-to-format-1661) reduce room size by 5% to 18%, so participants download less data when they join.
- 0678a5f: [Breaking collaboration upgrade to format 1.6.6.2](https://www.docx-editor.dev/docs/2.x/pro/collaboration-versions#upgrade-rooms-to-format-1662). Undo restores an accepted deletion suggestion for everyone, and concurrent edits preserve the remaining deleted text when you save.
- 0678a5f: [Breaking collaboration upgrade to format 1.6.6.2](https://www.docx-editor.dev/docs/2.x/pro/collaboration-versions#upgrade-rooms-to-format-1662). A content control keeps its identity when participants suggest removing it and editing its contents at the same time. Fixes #2787
- 0678a5f: In collaboration, an undo of a comment that another participant replied to, or deleted, changes nothing, and an undo of the first comment or first reply keeps the comment parts, so replies keep their thread. `isNewCommentJournal` in `@docx-editor.dev/core/collaboration/replication` tells a collaboration port which journal adds one comment or reply and nothing else.
- 0678a5f: [Breaking collaboration upgrade to format 1.6.6.2](https://www.docx-editor.dev/docs/2.x/pro/collaboration-versions#upgrade-rooms-to-format-1662). [Undo and redo](https://www.docx-editor.dev/docs/2.x/pro/collaboration-versions#upgrade-rooms-to-format-1661) preserve other participants’ paragraph formatting and page setup. Fixes #2685

### Patch Changes

- 61caf83: Run Pro Vue components in one app on Vue 3.3 and 3.4 to prevent duplicate label IDs. Keep component creation order consistent during hydration and set a distinct `app.config.idPrefix` per Vue 3.5 app.
- 61caf83: Browser spellcheck keeps Korean syllables in order when you start typing immediately after you click in a paragraph. A whole-run correction targets the removed word even if the editor still shows an earlier selection.
- d6cf0d1: Keep focused comment drafts and replies above floating controls when the editor uses bottom scroll padding.
- 6d1d63c: The collaboration examples resolve the React adapter after a workspace install. The WebRTC demo avoids redrawing the editor for each acknowledgment.
- 6d1d63c: The [SQLite recovery example](https://www.docx-editor.dev/docs/2.x/pro/collaboration-server#check-your-storage-implementation) retries a delayed drain once and saves accepted edits before shutdown. Update the recovery script in the bridge installation to use this behavior.
- 0678a5f: In collaboration, a comment keeps its text when its author undoes it while another participant restores it at the same time. Before, the comment could come back empty and its thread refused a resolve.
- Updated dependencies: @docx-editor.dev/core@2.46.0, @docx-editor.dev/react@2.46.0, @docx-editor.dev/vue@2.46.0

## 2.45.1

No changes in this release.

## 2.45.0

### Minor Changes

- f163ceb: Add the `@docx-editor.dev/pro/hyphenation` module, which hyphenates words at line ends in documents that turn on automatic hyphenation. Your app supplies the patterns of each language with the `patterns` option, and each language loads only when a document needs it. Fixes #2689
- 58b8195: Add `browserSpellcheckModule()` to `@docx-editor.dev/pro`, which lets the browser spellchecker and proofing extensions such as Grammarly, LanguageTool, and Harper check the document. Accepted fixes support undo, tracked changes, and collaboration, and painted text carries each run's language and no-proofing setting.
- fe7b925: Add the `keepOriginalRevisions` option to document compare, which keeps the original's tracked changes and records the differences from its accepted text on top of them. Text that the original inserts and the revised document drops becomes a deletion inside that insertion, and the Compare documents dialog offers the option when the open document has tracked changes. Fixes #2852
- f163ceb: `parseTexPatterns()` and `parseHyphenDic()` read TeX hyphenation pattern files and hyphen dictionaries into the data that the `patterns` option of the hyphenation module takes, and refuse features that the engine cannot apply.
- 662c3e7: The collaboration client pauses editing during a room upgrade and tells you when to reload. The Hocuspocus server can drain clients, backfill exports, and coordinate room ownership with compatible storage.

### Patch Changes

- 32ba277: Use the collaboration bridge in the Hocuspocus examples. Try PostgreSQL or S3 with one server per room.
- 88c847d: The collaboration server releases the lock when a room load fails. A queued save from that load cannot overwrite later edits.
- d4c59e3: In a collaboration room, one participant can propose deleting a whole content control while another types inside it. The control stays one control, and the typed text joins the proposed deletion.
- Updated dependencies: @docx-editor.dev/core@2.45.0, @docx-editor.dev/react@2.45.0, @docx-editor.dev/vue@2.45.0

## 2.44.0

### Minor Changes

- 32096e4: Use `describeDocumentRejection` to explain why a package failed to open. PDF export, Markdown export, and document comparison identify the limit that stopped processing. Fixes #2692 and #2695

### Patch Changes

- 50c24f3: In a collaboration session, a relationship that a participant adds to a header or footer part while another participant removes that part no longer stays in saved copies or in a new part with the same name. Fixes #2391
- 6cbf46f: In a collaboration session, text typed after joined text goes back with that text when the join is undone, also after a participant deleted the character the text was typed after. Fixes #2481
- 76e9113: In a collaboration session, text that a participant types in joined text stays with that text when another participant undoes a later deletion across paragraphs, also after an earlier join and its undo. Fixes #2408
- fac1e20: In a collaboration session, undo of a deletion across paragraphs puts the deleted text back at the end of the first paragraph. Fixes #2371
- 9a4aad7: In a collaboration session, undoing a new paragraph that has its own paragraph properties no longer blocks the page in a long document. Fixes #2659
- d556ab1: In a collaboration session, undoing a new paragraph in a long document no longer blocks the page. The undo now takes about as long as the same undo outside a session, for the participant who undoes and for every other participant. Fixes #2595
- 0ec0251: In a collaboration session, text that a participant types at the end of joined text while another participant undoes the join stays with the paragraph that the undo restores. Fixes #2469
- fa9c653: In a collaboration session, a participant who undoes a deletion in joined text gets the characters back in their own paragraph when another participant has undone the join. Fixes #2422
- e8cc7a7: In a collaboration session, undo of a paste keeps a paragraph that a peer split off a pasted paragraph after the restored paragraphs, also after an earlier undo by that peer. Fixes #2389
- 32096e4: `compareDocuments` compares documents whose `mc:Ignorable`, `xsi:type`, or `Requires` values name a namespace prefix declared on an element below the part root, and a read error during a compare returns a typed refusal instead of throwing. Fixes #2693
- ab724a1: Document compare no longer shows text in a mix of both documents' default fonts, sizes, and spacing when their document defaults differ. The result keeps the original defaults. When the default paragraph style also differs, the result records the revised look in that style as tracked formatting changes, so Accept all shows the revised look and Reject all shows the original look. Fixes #2706
- e720c28: Document compare refuses fewer document pairs. It now handles section breaks that only one document has, with their headers and footers, range markers between table rows or cells, and page borders or section note settings that only the revised document adds. A comment anchored in a removed row or table stays anchored and balanced. Fixes #2702
- 3aed012: Document compare keeps bookmark and comment ranges paired, and keeps each comment's reference, when an input deletes content or a table row that holds a range marker or when a comment range ends between two blocks. Fixes #2697
- 32096e4: A compare deletes or inserts a trailing paragraph as a whole, so each paragraph keeps its own text and punctuation when you accept or reject the changes. Fixes #2694
- 524e782: Document compare shows a rewritten passage as its new paragraphs followed by its old ones, instead of alternating them, and keeps unchanged words in lightly edited paragraphs. Fixes #2700
- ef93ee4: Moving a table by cut and paste keeps peer typing attached to the copied characters. Only the first matching paste in the editor that made the cut moves those edits.
- 917be65: When you cut whole table rows and paste them at a cell caret or over selected rows, concurrent typing in the cut cells follows the rows to their new location.
- 917be65: When you drag whole paragraphs in a collaboration session, text that another participant types into them follows the paragraphs to their new location.
- 989fe3f: A participant that joins a collaboration room reads the room in shorter tasks, so a long document blocks the joining page for less time. An abort while the join reads the room now ends the join. Part of #2634
- a713550: In a collaboration session, a paragraph or table that a participant adds to a block content control while another participant removes the control and keeps its content now stays where the control was. Fixes #2395
- a9e3405: Fix interactions between recent editing fixes: published reads no longer write, a save refresh of field results adds no undo step in collaboration, data-bound lock refusals name their reason, and text that a peer deleted with its paragraph stays deleted for every participant.
- bda4106: In a collaboration session, an undo no longer removes a header or footer that another participant typed in since it was created or unlinked, and says why. A table cell selection keeps the cells that are left after another participant deletes rows or columns. Fixes #2490. Fixes #2491
- 1c80f1b: An edit that gives a removed node's id to a different element in another place now reaches every collaboration participant instead of being rolled back or hidden from one peer. Fixes #2343
- 24b74f2: Presence returns after a collaboration provider reconnects, and the unsynced change count includes edits made while disconnected. Fixes #2624
- 6805511: When tracked changes use balloons, the empty review pane explains where visible changes open.
- 917be65: Formatting or undoing a change across a whole shared document does less work on each editor, because paragraphs without text from a concurrent move are no longer scanned character by character.
- 917be65: Formatting or undoing a change across a whole shared document takes less time on the editor that makes it and on each editor that receives it.
- 0300b76: A table of contents that the editor inserts or refreshes ends each row with a PAGEREF field to the heading's bookmark, so the row's page number follows its heading. Fixes #2350
- 96234e5: Inserted and refreshed table of contents rows carry only their TOC1 to TOC9 paragraph style, so the styles set the level indent, spacing, and alignment. A refresh no longer keeps the direct paragraph formatting of the old rows. Fixes #2374
- 4af4152: Inserting or rebuilding a table of contents defines the TOC1 to TOC9 paragraph styles its rows use when the document lacks them. Fixes #2353
- Updated dependencies: @docx-editor.dev/core@2.44.0, @docx-editor.dev/react@2.44.0, @docx-editor.dev/vue@2.44.0

## 2.43.0

### Patch Changes

- d4b675d: In a collaboration session, undo keeps text that it lost after a peer split, joined, or deleted the paragraphs that the undone edit changed, and restores paragraph order after a peer splits a pasted paragraph. Fixes #2283, Fixes #2284, Fixes #2285.
- 2a6a86c: You can select and copy text in the review rail and in review balloons: comments, replies, author names, dates, and tracked-change text. Buttons and other card controls keep the document caret. Fixes #2293
- Updated dependencies: @docx-editor.dev/core@2.43.0, @docx-editor.dev/react@2.43.0, @docx-editor.dev/vue@2.43.0

## 2.42.1

### Patch Changes

- c238bf0: Next.js apps that render the editor build again with Turbopack, the default bundler since Next.js 16. In 2.42.0, `next build` failed with `Module not found: Can't resolve '@napi-rs/canvas'`, or with `non-ecmascript placeable asset` when that package was installed. Update `emf-converter` to 5.0.4, whose Node build marks its optional `@napi-rs/canvas` import so that bundlers leave it alone. Fixes the build without a change to `next.config`.

## 2.42.0

### Patch Changes

- Updated dependencies: @docx-editor.dev/core@2.42.0, @docx-editor.dev/react@2.42.0, @docx-editor.dev/vue@2.42.0

## 2.41.1

No changes in this release.

## 2.41.0

### Patch Changes

- 4eab3ae: In Safari, a click in a scrolled document after focus left the editor no longer scrolls back to the previous caret position. Fixes #2116
- Updated dependencies: @docx-editor.dev/core@2.41.0, @docx-editor.dev/react@2.41.0, @docx-editor.dev/vue@2.41.0

## 2.40.0

### Minor Changes

- 3a0b802: Add `collaborationServerExtension`, a Hocuspocus extension that checks client and room formats, prepares and stores rooms with a DOCX export, and upgrades a stored room of an earlier collaboration format when the server loads it. The Hocuspocus provider now sends its collaboration format in the `collaborationFormat` query parameter of the server URL. A server with the extension refuses clients that do not send the parameter, so update clients first.

### Patch Changes

- 9457ed7: Vue review cards show the `Card` children that you pass after the first render, and their labels follow a locale change.
- 9457ed7: The review rail renders a card only when its own content or position changes, so scrolling and typing beside many comments and tracked changes stay responsive. A card template (a React `List` render prop, or a Vue `#item` or default slot) runs again only when its item, its function, or the reactive state it reads changes.
- Updated dependencies: @docx-editor.dev/core@2.40.0, @docx-editor.dev/react@2.40.0, @docx-editor.dev/vue@2.40.0

## 2.39.0

### Minor Changes

- 274a917: Breaking collaboration upgrade (format `docx-collaboration:1.5.5.1`): set the text wrap of text boxes, shapes, lines, and groups, such as Behind Text or In Front of Text, and resize the height of a text box that fits its text; export saved rooms with your current release and reseed them, see [Upgrade rooms to format 1.5.5.1](https://www.docx-editor.dev/docs/2.x/pro/collaboration-versions#upgrade-rooms-to-format-1551). Fixes #2000

### Patch Changes

- ba1cc64: Table style header rows, banding, and first and last column formats now follow the table's `w:tblLook` settings and repeated header rows.
- Updated dependencies: @docx-editor.dev/core@2.39.0, @docx-editor.dev/react@2.39.0, @docx-editor.dev/vue@2.39.0

## 2.38.0

### Minor Changes

- 592db9f: Add shape and chart controls for custom toolbars and panes, with a shared color picker and outline dash control. Correct theme tint and shade swatches in font and table color pickers.
- 05856f6: Prevent React review rail render loops and keep resolved comments open during keyboard navigation. Add `useReviewCardHeights()` for custom review cards in React and Vue. Fixes #1981
- a1c7a8f: Add shape fill and outline editing through `setShapeFill`, `setShapeOutline`, and `Shape.fill`, with concurrent edit support. Breaking collaboration upgrade (format `docx-collaboration:1.5.4.1`): this requires exporting existing rooms before upgrade and [reseeding them afterward](https://www.docx-editor.dev/docs/2.x/pro/collaboration-versions#upgrade-rooms-to-format-1541).

### Patch Changes

- 30ee904: Keep the caret after typed text when collaborators concurrently join paragraphs and split them offline. Fixes #1941
- 2c9fa77: Preserve split paragraph text when collaborators merge the same table cell and undo a merge. Fixes #1940
- 9812818: Allow collaborative edits in paragraphs that share an inline element after a split.
- b166f8c: In a collaborative session, text typed while participants split and join the same paragraph at once no longer shows twice. Fixes #1962
- 3376544: In a collaborative session, text a participant typed no longer shows twice after concurrent joins of the same paragraphs. Fixes #1973
- 0f262d8: Keep deleted text hidden when another collaborator splits the same paragraph immediately after it. Fixes #1964
- 87360b9: In a collaborative session, splitting a paragraph that an undo of a join put back keeps the paragraphs in order. Fixes #1966
- 0ab7d97: Prevent collaboration errors when undoing a picture resize after another participant resizes the same picture. Fixes #1965
- Updated dependencies: @docx-editor.dev/core@2.38.0, @docx-editor.dev/react@2.38.0, @docx-editor.dev/vue@2.38.0

## 2.37.0

### Patch Changes

- Updated dependencies: @docx-editor.dev/core@2.37.0, @docx-editor.dev/react@2.37.0, @docx-editor.dev/vue@2.37.0

## 2.36.0

### Patch Changes

- 01211a9: Update HarfBuzz to 15.0.0 and refresh patch and minor dependency versions.
- f189d65: EMF+ pictures display without clipping. Small EMF and WMF pictures remain sharp in the editor.
- c0a36f9: PDF export draws more EMF and WMF picture content, and places each EMF picture in its frame.
- b4623d4: Published JavaScript files include license headers for `pro`, `editor-api`, `docx-to-pdf`, and `telemetry`. The `core`, `pro`, `react`, and `vue` packages include license texts for bundled third-party material.
- Updated dependencies: @docx-editor.dev/core@2.36.0, @docx-editor.dev/react@2.36.0, @docx-editor.dev/vue@2.36.0

## 2.35.0

### Minor Changes

- 68ad495: Add Compare documents, which records the differences between two documents as tracked changes, in the editor, through `Document.compareFromBase64`, or with `compareDocuments`. The dialog compares in a worker by default, with progress and cancel.
- 5ab8978: A new link in a collaboration session now adds the hyperlink style when the document has a styles part without one, as it does outside a session. Undo of that link keeps the style for links that other participants made, and participants who add the style while apart end with one copy.

### Patch Changes

- 5993bd2: Stop the browser from suggesting saved form entries in the comment and reply fields.
- 29535a6: Correct the `customNodesOf` reference documentation, which now states that it reads every story, including headers, footers, and notes.
- e61aaec: Formatting a paragraph that has many differently formatted runs, and opening such a paragraph, now takes time in proportion to its length. Fixes #1796.
- Updated dependencies: @docx-editor.dev/core@2.35.0, @docx-editor.dev/react@2.35.0, @docx-editor.dev/vue@2.35.0

## 2.34.0

### Minor Changes

- 502d273: Breaking collaboration upgrade (format `docx-collaboration:1.5.3.1`): concurrent paragraph splits show in text order, Reject All restores a paragraph that peers split, rejecting a proposed paragraph break keeps the first paragraph, undoing an inserted paragraph keeps text that others typed in it, and typing beside deleted, moved, or redone text keeps its place; export saved rooms with your current release and reseed them, see [Upgrade rooms to format 1.5.3.1](https://www.docx-editor.dev/docs/2.x/pro/collaboration-versions#upgrade-rooms-to-format-1531). Fixes #1652, #1654, #1398, #1607, #1394, #1354.
- 230afcf: Collaboration format `docx-collaboration:1.5.3.1` preserves review decisions, deletions, block order, and caret placement during concurrent edits. Export saved rooms with the previous compatible release, then reseed them: [Upgrade rooms to format 1.5.3.1](https://www.docx-editor.dev/docs/2.x/pro/collaboration-versions#upgrade-rooms-to-format-1531).
- 0282006: Breaking collaboration upgrade (format `docx-collaboration:1.5.3.1`): moving a paragraph that a concurrent split created keeps the text of both new paragraphs; see [Upgrade rooms to format 1.5.3.1](https://www.docx-editor.dev/docs/2.x/pro/collaboration-versions#upgrade-rooms-to-format-1531).
- 6907dc9: A new link in a document without a hyperlink style now shows in the link color with an underline, except in a collaboration session. Insert link or Add comment with the caret inside a word applies to that word, and undo after Remove or Refresh table of contents from its menu returns the caret to the table of contents.
- 04b4619: Received footnote and endnote edits now match the author before the receiving participant opens the note, and `subscribeResourcePressure` notifies hosts before a collaboration room reaches a size limit, which the failure detail names when it ends the room. Fixes #580.

### Patch Changes

- 795c6c6: In a collaboration session, undoing a format change over text that another participant typed before an undone split keeps that text.
- 74b3b0e: In a collaboration session, moving a block toward the start of its container, or formatting text whose properties are stored out of order, no longer removes a neighboring block or property for every participant. A table moved after concurrent moves of the same table keeps the empty paragraph between it and the next table. Fixes #1572. Fixes #1606.
- 2a69317: In a collaboration session, rejecting every change of a paragraph that holds a tracked break and a tracked paragraph mark rejects both in one call. Fixes #1655.
- 2a69317: In a collaboration session, text that a participant types in the middle paragraph of a split into three paragraphs stays when the author of the split undoes it.
- 3235b53: Paragraphs from concurrent splits of one paragraph keep their order when a participant deletes or joins one of them, and every participant shows the same order after a peer's moved text arrives.
- c5f6f77: Removing a hyperlink or content control, accepting or rejecting a change, and a tracked deletion inside a container keep one tracked change as one piece, so typing and decisions reach all of it; in a collaboration session, a concurrent accept, reject, or deletion also reaches every character it names. Fixes #1701
- aa81fb2: In a collaboration session, text that a participant types in a paragraph of a split that trims its delimiters stays when the author of the split undoes it.
- 4fbfb16: In a collaboration session, a table row, column, table, or paragraph that two participants delete at the same time stays deleted when one of them undoes, and typing that a participant undoes no longer shows again in a copy that a concurrent join made. An undo next to moved blocks no longer removes another participant's text or leaves a moved table's empty paragraph without the identity that remote carets need. Fixes #1601.
- d9e6873: A letter that an undo puts back stays after the letter typed before it, instead of also showing in another participant's paragraph.
- bd947a7: Keep numbering definitions in schema order across participants when one edit creates multiple list definitions.
- e2800c7: When two people type at the same place at the same time, each person's characters now stay in the order they typed them. Fixes #1693.
- 9c02206: Equation border boxes and fitted text boxes render; collaboration is unchanged.
- 0648f54: Keep collaboration recoverable when a list, comment, or note edit is refused while a peer's update is still arriving.
- f182c70: Find the right header, note, section, or link for content another participant created during a collaboration session, so table controls, page setup, comments, custom nodes, and the content control at the caret act on it. Fixes #1633.
- 26d02bd: Collaboration undo and redo keep the same behavior after an internal code move.
- Updated dependencies: @docx-editor.dev/core@2.34.0, @docx-editor.dev/react@2.34.0, @docx-editor.dev/vue@2.34.0

## 2.33.0

### Minor Changes

- 86b3e88: The `drawingModule` now renders waterfall, funnel, histogram, Pareto, and box and whisker charts read-only in the editor and in PDF export, and a chart that does not render shows its saved fallback picture, or else a labeled chart placeholder whose `drawing.chart` names its title and plot type.
- f85416f: WordArt drawn along arches, triangles and the other legacy text path shapes now renders in the editor and in PDF export, with gradient fills, shadows and 3-D extrusion, and right-to-left WordArt text now joins and orders its letters correctly.

### Patch Changes

- ba742d7: Show placeholders for charts with invalid caches or numeric overflow instead of rendering incomplete data.
- ba742d7: Preserve chart series colors when individual data points override their outlines.
- f85416f: 3-D, series-axis, surface, and contour charts now render with shaded faces, walls, and axis labels instead of a placeholder or a flat chart, and crowded pie labels spread around the pie on bent leader lines.
- 9b1cfbc: Fix comment and reply deletion in large documents and prevent partial deletion after scan exhaustion. Fixes #1509
- fdeee55: Long documents with many tracked changes or comments open faster, typing in them responds sooner, and accepting or rejecting a change updates the review cards faster.
- f85416f: SmartArt diagrams saved without a drawing now size their text and boxes to fit the diagram, show the fills and lines set on their data points, and lay out pyramids instead of keeping a placeholder.
- f85416f: SmartArt diagrams saved without their drawing now give text that the layout keeps at one size the same font size in every shape.
- f85416f: SmartArt hierarchies saved without their drawing now keep a shape the user moved sideways in a vertical branch where the user put it.
- f85416f: SmartArt organization charts saved without their drawing now indent stacked leaf branches, keep shapes that move with a moved shape together, and place short connectors under their source.
- f85416f: SmartArt hierarchies saved without their drawing now nest smaller branches beside deeper ones, and lists with custom text sizes give each box the room its text needs.
- d00c1a4: Keep tracked changes and formatting when you paste rich text, including in suggesting mode, where the paste becomes one proposed insertion. Deleting a field in suggesting mode proposes the deletion, and copied plain text leaves out deleted text. Fixes #1475. Fixes #1397.
- Updated dependencies: @docx-editor.dev/core@2.33.0, @docx-editor.dev/react@2.33.0, @docx-editor.dev/vue@2.33.0

## 2.32.0

### Minor Changes

- 81831a7: Add `createCollaborationState`, which seeds a new collaboration room on the server, so no participant uploads the document or receives its own seed back. A seed document whose expanded size is over the limit now reports `baseline-too-large` instead of `invalid-baseline`, an aborted join now rejects with `initialization-aborted`, also when the room is already present or the server still loads it, and a server refusal after a join keeps the server's reason in the failure detail. Fixes #1383
- 5442d87: Collaboration sessions add `beginUndoGroup()`, so a server agent can make each operation exactly one undo step and undo exactly that operation. An undo of typing that another participant moved by splitting its paragraph now removes only that typing, also without undo groups. Fixes #1385
- 3bcca6e: In collaboration, accepting or rejecting a tracked change applies to all of that change while another participant types or deletes inside or right after it, and the editing API no longer refuses those edits with `edit.tracked-foreign-revision-unsupported`. Breaking collaboration upgrade: this ships with collaboration format 1.5.2.1; see [Upgrade rooms to format 1.5.2.1](https://www.docx-editor.dev/docs/2.x/pro/collaboration-versions#upgrade-rooms-to-format-1521). Fixes #1363

### Patch Changes

- dcc2295: Fix stale rewrite results, report a failed rollback when another edit moves the rewritten paragraph, and preserve collaboration undo group checks after host callbacks. Undo group refusals now say what to do in their message.
- 52ee66b: The review list no longer lists property changes that leave the formatting unchanged, lists one change for the same paragraph formatting applied to consecutive paragraphs, and joins insertions and deletions across a tracked paragraph mark whatever their dates. Fixes #1377
- Updated dependencies: @docx-editor.dev/core@2.32.0, @docx-editor.dev/react@2.32.0, @docx-editor.dev/vue@2.32.0

## 2.31.0

### Minor Changes

- f2b71d4: Add `useReviewRailMetrics` for React and Vue to position custom review columns.
- 73ae2fa: Require explicit WebRTC `signaling` settings as a security compatibility exception; configure your servers or explicitly select demo endpoints. Isolate each room's signaling connections. Fixes #1345

### Patch Changes

- ec393d3: Support undo and redo shortcuts with selected pictures. Close the context menu before requesting clipboard access.
- aaebb18: A paragraph with a tracked formatting change now tints while the pointer is over it and while its review balloon is open, so you can see which paragraph the balloon describes.
- a15181f: Preserve header text, fields, and pictures when removing or replacing a watermark.
- Updated dependencies: @docx-editor.dev/core@2.31.0, @docx-editor.dev/react@2.31.0, @docx-editor.dev/vue@2.31.0

## 2.30.0

### Patch Changes

- Updated dependencies: @docx-editor.dev/core@2.30.0, @docx-editor.dev/react@2.30.0, @docx-editor.dev/vue@2.30.0

## 2.29.0

### Patch Changes

- Updated dependencies: @docx-editor.dev/core@2.29.0, @docx-editor.dev/react@2.29.0, @docx-editor.dev/vue@2.29.0

## 2.28.0

### Minor Changes

- 9535470: Add `collaborationMigrationNeed` and `migrateCollaborationRoom`, which move a saved room of an earlier collaboration format to the current format from its export, keep the room's document ID, and return the new room only when it matches the export. See [Upgrade saved rooms](https://www.docx-editor.dev/docs/2.x/pro/collaboration-versions#upgrade-saved-rooms).
- 9535470: Add `DocxEditorCollaboration.Status`, which tells users when the document is connecting, offline, waiting for changes, out of sync, or refused an edit. The collaboration hooks also report `waiting`, `recovering`, and `failureCount`, and the Hocuspocus and WebRTC hooks report `unsyncedChanges` so you can warn before a page with unsent edits closes.
- 9535470: Add `compactCollaborationState` and `checkCollaborationRoomGeneration`, so a Hocuspocus server keeps each room's size bounded by compacting it into a new generation when it loads the room. A replica that still holds the previous generation reports `room-generation-changed` and rejoins.
- 9535470: Keep collaboration rooms working when people edit the same paragraphs at the same time, keep your caret in place while others type, and recover from a bad remote update without leaving the room. Editing continues while disconnected by default, and `offlineEditing: false` pauses it. Fixes #579
- 9535470: Text one participant deletes now stays deleted when another participant moves it or undoes a change around it at the same time. `CollaborationResourceUsage` reports `formattingMarkers`, so hosts can see a room's formatting history grow.
- 9535470: Collaboration keeps every participant's typing and formatting when edits conflict, including typing in text another participant deletes, reformats, splits, or joins at the same time. Breaking collaboration upgrade: rooms of earlier formats must be exported and reseeded; see [Upgrade rooms to format 1.4.2.1](https://www.docx-editor.dev/docs/2.x/pro/collaboration-versions#upgrade-rooms-to-format-1421).
- 9535470: Add `prepareCollaborationServerDocument` for servers that hold a room's document, such as Hocuspocus. Call it when the server creates or loads the document, so the server never removes formatting from text that participants type.
- 9535470: Change the author, and optionally the date, of pending tracked changes without accepting or rejecting them, with `useReview().adopt()`, the `setReviewChangesAuthor` editor command, or `RevisionCollection.setAuthor()`. Fixes #1145
- 9535470: Remove the experimental `createTextCollaboration` factory; use `createDocumentCollaboration`, which now refuses an insert longer than the shared text limit before the edit applies, instead of dropping it.
- 9535470: Add tracked change balloons, comment marker styles, and horizontal review pane scrolling. Comment markers use icons by default; set `commentMarkers: 'initials'` to show author initials and reply counts.
- 63dde82: Keep comment icons as the default markers, move Track changes options to the Review menu, and open comments when you click their text. Preserve text selection and handled link clicks.
- 9535470: Add review pane settings, `getReviewItemsAt`, `getReviewItemRects`, `getActivatedReviewItemKey`, replacement pairing, and `scrollToBlock` scroll options for hosts that draw their own review interface. Fix the compact review card template, reply author colors, and `useReviewAuthor` outside the review rail.

### Patch Changes

- 9535470: Keep one collaboration room for each hook call, so pages with several hydrated React roots, or Vue stores that hold a room for each tenant, no longer close each other's rooms.
- 9535470: Typing in a collaboration room writes each keystroke to shared state directly, which makes typing faster in long documents. Fixes #1168
- 9535470: Collaborative documents hold less memory for each paragraph, and a room migration needs less heap.
- 63dde82: Validate current-format rooms before the migration example reports success, and document recovery after partial migrations.
- 63dde82: Preserve deprecated public text-only collaboration constants and the session type for existing imports.
- 9535470: With `revisionsIn: 'balloons'`, comments that reply to tracked changes no longer open an empty review pane, and the new `reviewPaneListsItem` export tells a custom review pane which items to list. PDF export marks text in tracked table rows inside text boxes.
- 63dde82: Refuse incompatible or damaged saved rooms in the server review example.
- Updated dependencies: @docx-editor.dev/core@2.28.0, @docx-editor.dev/react@2.28.0, @docx-editor.dev/vue@2.28.0

## 2.27.0

### Patch Changes

- 1e1b513: Text that another participant types into a run at the same time as a line break or tab is inserted in that run is no longer lost. Fixes #1129
- 9318dc1: Keep replacement halves and revisions separated by unchanged text independently reviewable. Fixes #1139
- 2246044: Keep separate editing commands in separate undo steps and restore text selections during undo and redo.
- Updated dependencies: @docx-editor.dev/core@2.27.0, @docx-editor.dev/react@2.27.0, @docx-editor.dev/vue@2.27.0

## 2.26.0

### Patch Changes

- Updated dependencies: @docx-editor.dev/core@2.26.0, @docx-editor.dev/react@2.26.0, @docx-editor.dev/vue@2.26.0

## 2.25.0

### Minor Changes

- 5d02def: Support native rich text, paragraph, list, and table suggestions, date-picker creation, and safer collaborative editing through the document API.

### Patch Changes

- Updated dependencies [5d02def]
- Updated dependencies [95fbca3]
- Updated dependencies [e151687]
- Updated dependencies [5d02def]
- Updated dependencies [5d02def]
- Updated dependencies [95fbca3]
- Updated dependencies [7ac4f41]
- Updated dependencies [f098ae6]
- Updated dependencies [a13f6a7]
- Updated dependencies [5d02def]
  - @docx-editor.dev/core@2.25.0
  - @docx-editor.dev/react@2.25.0
  - @docx-editor.dev/vue@2.25.0

## 2.24.0

### Patch Changes

- Updated dependencies [3a8853f]
- Updated dependencies [de3aac8]
- Updated dependencies [79d8bc1]
- Updated dependencies [997814e]
- Updated dependencies [de3aac8]
  - @docx-editor.dev/core@2.24.0
  - @docx-editor.dev/react@2.24.0
  - @docx-editor.dev/vue@2.24.0

## 2.23.0

### Patch Changes

- 30bd2a8: Preserve existing consecutive-tab placement when wrapping table-cell text.
- 30bd2a8: Preserve grouped header text frame positions, borders, and body spacing.
- 1bd31d4: Apply font formatting to text with inherited complex-script properties.
- 1bd31d4: Reduce typing delays, refresh table pagination after field or numbering changes, and refuse unsupported grouped drawing effects.
- 30bd2a8: Correct content alignment and cell padding in supported fixed legacy tables.
- 1bd31d4: Keep long consecutive paragraph groups together across page breaks.
- 30bd2a8: Keep longer table row groups and closed vertical merges together during pagination.
- 30bd2a8: Preserve wrapped left-tab advances in table cells.
- Updated dependencies [30bd2a8]
- Updated dependencies [e608e2d]
- Updated dependencies [e608e2d]
- Updated dependencies [30bd2a8]
- Updated dependencies [b981ea6]
- Updated dependencies [30bd2a8]
- Updated dependencies [30bd2a8]
- Updated dependencies [30bd2a8]
- Updated dependencies [30bd2a8]
- Updated dependencies [30bd2a8]
- Updated dependencies [30bd2a8]
- Updated dependencies [30bd2a8]
- Updated dependencies [30bd2a8]
- Updated dependencies [30bd2a8]
- Updated dependencies [0e42c85]
- Updated dependencies [30bd2a8]
- Updated dependencies [30bd2a8]
- Updated dependencies [30bd2a8]
- Updated dependencies [30bd2a8]
- Updated dependencies [30bd2a8]
- Updated dependencies [30bd2a8]
- Updated dependencies [30bd2a8]
- Updated dependencies [30bd2a8]
- Updated dependencies [30bd2a8]
- Updated dependencies [d04902a]
- Updated dependencies [30bd2a8]
- Updated dependencies [30bd2a8]
- Updated dependencies [30bd2a8]
- Updated dependencies [e608e2d]
- Updated dependencies [30bd2a8]
- Updated dependencies [30bd2a8]
- Updated dependencies [a2951cf]
- Updated dependencies [30bd2a8]
- Updated dependencies [30bd2a8]
- Updated dependencies [30bd2a8]
- Updated dependencies [30bd2a8]
- Updated dependencies [ab460dc]
- Updated dependencies [30bd2a8]
- Updated dependencies [e633def]
- Updated dependencies [30bd2a8]
- Updated dependencies [30bd2a8]
- Updated dependencies [30bd2a8]
- Updated dependencies [30bd2a8]
- Updated dependencies [4fafb7c]
- Updated dependencies [30bd2a8]
- Updated dependencies [cee5764]
- Updated dependencies [30bd2a8]
- Updated dependencies [30bd2a8]
- Updated dependencies [30bd2a8]
- Updated dependencies [30bd2a8]
- Updated dependencies [30bd2a8]
- Updated dependencies [390c177]
- Updated dependencies [30bd2a8]
- Updated dependencies [ae1afe0]
- Updated dependencies [30bd2a8]
- Updated dependencies [bf776f2]
- Updated dependencies [30bd2a8]
- Updated dependencies [d6c75d2]
- Updated dependencies [2eea4de]
- Updated dependencies [30bd2a8]
- Updated dependencies [e040ff8]
- Updated dependencies [30bd2a8]
- Updated dependencies [30bd2a8]
- Updated dependencies [aab4053]
- Updated dependencies [30bd2a8]
- Updated dependencies [30bd2a8]
- Updated dependencies [e608e2d]
- Updated dependencies [e608e2d]
- Updated dependencies [e608e2d]
- Updated dependencies [30bd2a8]
- Updated dependencies [9afb832]
- Updated dependencies [6794f4d]
- Updated dependencies [30bd2a8]
- Updated dependencies [30bd2a8]
- Updated dependencies [30bd2a8]
- Updated dependencies [30bd2a8]
- Updated dependencies [30bd2a8]
- Updated dependencies [30bd2a8]
- Updated dependencies [30bd2a8]
- Updated dependencies [30bd2a8]
- Updated dependencies [30bd2a8]
- Updated dependencies [30bd2a8]
- Updated dependencies [30bd2a8]
- Updated dependencies [30bd2a8]
- Updated dependencies [30bd2a8]
- Updated dependencies [30bd2a8]
- Updated dependencies [30bd2a8]
- Updated dependencies [30bd2a8]
- Updated dependencies [30bd2a8]
- Updated dependencies [30bd2a8]
  - @docx-editor.dev/core@2.23.0
  - @docx-editor.dev/react@2.23.0
  - @docx-editor.dev/vue@2.23.0

## 2.22.0

### Patch Changes

- Updated dependencies [139688b]
- Updated dependencies [d98b6d8]
- Updated dependencies [abc656b]
- Updated dependencies [07718bd]
- Updated dependencies [07718bd]
- Updated dependencies [07718bd]
- Updated dependencies [07718bd]
- Updated dependencies [9912e81]
- Updated dependencies [7ff2004]
- Updated dependencies [fe66ece]
- Updated dependencies [ac84ccf]
- Updated dependencies [cde01d8]
- Updated dependencies [648f13c]
- Updated dependencies [95c792f]
- Updated dependencies [07718bd]
- Updated dependencies [07718bd]
- Updated dependencies [07718bd]
- Updated dependencies [d98b6d8]
- Updated dependencies [23093e9]
- Updated dependencies [edfb06d]
- Updated dependencies [07718bd]
- Updated dependencies [07718bd]
- Updated dependencies [d98b6d8]
- Updated dependencies [07718bd]
- Updated dependencies [d98b6d8]
- Updated dependencies [e6616fe]
- Updated dependencies [1bb2434]
- Updated dependencies [07718bd]
- Updated dependencies [07718bd]
- Updated dependencies [07718bd]
- Updated dependencies [139688b]
- Updated dependencies [a893c05]
- Updated dependencies [07718bd]
- Updated dependencies [07718bd]
- Updated dependencies [07718bd]
- Updated dependencies [07718bd]
- Updated dependencies [9db7eb3]
- Updated dependencies [07718bd]
- Updated dependencies [07718bd]
- Updated dependencies [07718bd]
- Updated dependencies [95c792f]
- Updated dependencies [07718bd]
- Updated dependencies [07718bd]
- Updated dependencies [07718bd]
  - @docx-editor.dev/core@2.22.0
  - @docx-editor.dev/vue@2.22.0
  - @docx-editor.dev/react@2.22.0

## 2.21.1

### Patch Changes

- 6a7b93a: Match Word when resolving paragraph breaks before tables, numbering-reference insertion history, and partial section-property history. Preserve protection and selected-decision boundaries, and expose structural operation details and accurate table/cell review anchors.

  Show structural decisions in the React and Vue review sidebars by default, with descriptive row, cell, merge, and numbering labels. Keep run/paragraph formatting in balloons while showing formatting without a painted anchor in the sidebar.

## 2.21.0

### Patch Changes

- 2d4e0e7: Resolve independent tracked changes in bulk while preserving excluded and unsupported table and paragraph revisions.
- Updated dependencies [ab9548d]
- Updated dependencies [db1b50c]
- Updated dependencies [be94e1c]
- Updated dependencies [f30cd6a]
- Updated dependencies [424a121]
- Updated dependencies [87b8b3d]
- Updated dependencies [06b79d7]
- Updated dependencies [06b79d7]
- Updated dependencies [40ef065]
- Updated dependencies [14a3468]
- Updated dependencies [424a121]
- Updated dependencies [2d4e0e7]
  - @docx-editor.dev/core@2.21.0
  - @docx-editor.dev/react@2.21.0
  - @docx-editor.dev/vue@2.21.0

## 2.20.0

### Patch Changes

- c10916a: Resolve filtered or explicitly selected revisions in one undo unit. Skip unsupported groups and report remaining decisions; retain strict story-wide automation methods.
- Updated dependencies [a9034d4]
- Updated dependencies [c10916a]
- Updated dependencies [a9034d4]
- Updated dependencies [a9034d4]
- Updated dependencies [a9034d4]
- Updated dependencies [a9034d4]
- Updated dependencies [a9034d4]
  - @docx-editor.dev/core@2.20.0
  - @docx-editor.dev/react@2.20.0
  - @docx-editor.dev/vue@2.20.0

## 2.19.1

## 2.19.0

### Patch Changes

- fb596a6: Preserve formatted text when splitting a paragraph in a collaboration room.
- af15667: Reject oversized collaboration edits before allocating their shared-state projection.
- @docx-editor.dev/core@2.19.0
  - @docx-editor.dev/react@2.19.0
  - @docx-editor.dev/vue@2.19.0

## 2.18.0

### Minor Changes

- c6a829d: Add collaboration format checks for clients and saved rooms, with errors linking to the upgrade guide. Preserve Hocuspocus server error codes during connection and reconnection to distinguish version mismatches from rejected credentials.
- f56f0b6: Preserve text across repeated concurrent formatting, typing, deletion, and undo, and add collaboration compatibility checks. This is a breaking collaboration upgrade: export existing rooms with the previous release, then create replacement rooms with fresh collaboration undo history; fixes #592.

### Patch Changes

- Updated dependencies [ded420d]
- Updated dependencies [d2d3824]
- Updated dependencies [b5bf09f]
- Updated dependencies [10a3d41]
- Updated dependencies [e78dc17]
- Updated dependencies [84c4622]
- Updated dependencies [564182f]
- Updated dependencies [d4daf40]
- Updated dependencies [f2dfcac]
- Updated dependencies [758551b]
- Updated dependencies [452312f]
- Updated dependencies [5598465]
- Updated dependencies [60b9163]
- Updated dependencies [59520ce]
- Updated dependencies [95db5eb]
- Updated dependencies [1e36856]
- Updated dependencies [6eb1eb4]
- Updated dependencies [37be540]
- Updated dependencies [9198848]
- Updated dependencies [2cea799]
- Updated dependencies [f23f974]
- Updated dependencies [7c2b4aa]
- Updated dependencies [90ea211]
- Updated dependencies [f10341d]
- Updated dependencies [040e653]
  - @docx-editor.dev/core@2.18.0
  - @docx-editor.dev/react@2.18.0
  - @docx-editor.dev/vue@2.18.0

## 2.17.0

### Patch Changes

- Updated dependencies [332494b]
- Updated dependencies [d1d8043]
  - @docx-editor.dev/core@2.17.0
  - @docx-editor.dev/react@2.17.0
  - @docx-editor.dev/vue@2.17.0

## 2.16.2

## 2.16.1

## 2.16.0

### Patch Changes

- Updated dependencies [96d7e74]
- Updated dependencies [0a3b35d]
- Updated dependencies [82b8e0c]
- Updated dependencies [7a18c15]
- Updated dependencies [863680d]
- Updated dependencies [62a6911]
- Updated dependencies [41a3bc7]
- Updated dependencies [e295e90]
- Updated dependencies [00666a8]
- Updated dependencies [a4a9bbc]
- Updated dependencies [76a4c5d]
- Updated dependencies [b7c82fa]
- Updated dependencies [03b88ea]
- Updated dependencies [1f207f8]
- Updated dependencies [19a420e]
- Updated dependencies [485bfd4]
- Updated dependencies [da01e25]
- Updated dependencies [f416965]
- Updated dependencies [954d9d1]
- Updated dependencies [6fac0e1]
- Updated dependencies [2c7a3c9]
- Updated dependencies [85bfd9c]
- Updated dependencies [3641f1e]
- Updated dependencies [10a0575]
- Updated dependencies [0a75175]
- Updated dependencies [3ca855b]
- Updated dependencies [46c0de2]
- Updated dependencies [fdd6045]
- Updated dependencies [eb0e520]
- Updated dependencies [5505944]
- Updated dependencies [b5ab91b]
- Updated dependencies [1de0f64]
- Updated dependencies [6f7da01]
  - @docx-editor.dev/core@2.16.0
  - @docx-editor.dev/react@2.16.0
  - @docx-editor.dev/vue@2.16.0

## 2.15.1

## 2.15.0

### Patch changes

- 7dc8b22: Preserve concurrent text edits when another collaborator formats the same run. Fixes #590.
- Updated dependencies [5284df5]
- Updated dependencies [e9baf4d]
- Updated dependencies [087bb78]
- Updated dependencies [0d81033]
- Updated dependencies [a3819aa]
- Updated dependencies [a53f75c]
- Updated dependencies [36c1f04]
- Updated dependencies [8e6133f]
- Updated dependencies [678fe91]
- Updated dependencies [cfe3fe1]
- Updated dependencies [0e1360d]
- Updated dependencies [2a8e57e]
  - @docx-editor.dev/core@2.15.0
  - @docx-editor.dev/react@2.15.0
  - @docx-editor.dev/vue@2.15.0

## 2.14.1

## 2.14.0

### Patch Changes

- Updated dependencies [7633b2c]
- Updated dependencies [1afc5f2]
- Updated dependencies [01022a4]
- Updated dependencies [6b5bb8d]
- Updated dependencies [f731c52]
  - @docx-editor.dev/core@2.14.0
  - @docx-editor.dev/react@2.14.0
  - @docx-editor.dev/vue@2.14.0

## 2.13.0

### Patch Changes

- 66fcc36: Two people formatting the same paragraph at once no longer duplicate its text. A concurrent run-property edit now converges deterministically — one peer's formatting wins and the text stays intact — instead of silently doubling it on every replica. Fixes #581.
- Updated dependencies [b360c3c]
- Updated dependencies [845e38f]
- Updated dependencies [fe26cd4]
- Updated dependencies [3c66a7c]
- Updated dependencies [16966b2]
- Updated dependencies [2d7dc10]
- Updated dependencies [346f7e6]
- Updated dependencies [5cf6f08]
- Updated dependencies [7ea84c3]
- Updated dependencies [2ea6a9d]
- Updated dependencies [e268614]
- Updated dependencies [8107826]
- Updated dependencies [0860dd2]
- Updated dependencies [b1fa0d6]
- Updated dependencies [f1d3940]
- Updated dependencies [0a6e44c]
- Updated dependencies [72ff41f]
- Updated dependencies [8506a62]
- Updated dependencies [0d782e3]
- Updated dependencies [7e85377]
- Updated dependencies [96cdbe2]
  - @docx-editor.dev/core@2.13.0
  - @docx-editor.dev/react@2.13.0
  - @docx-editor.dev/vue@2.13.0

## 2.12.0

### Minor Changes

- 9f1b924: Collaboration rooms report their replicated size: `session.resourceUsage()` and the server-side `readCollaborationResourceUsage(ydoc)` return node, tombstone, relationship, part, and media-byte counts next to the hard limits, so a host can archive and re-room before growth turns terminal.

### Patch Changes

- ce9c5cc: Harden the collaboration receive path against a hostile peer: a malformed shared node record no longer crashes `applyUpdate`, the derived-index rebuild, or the materializer on every replica. A crafted value now degrades to an absent node instead of throwing. Fixes #567.
- 71bc4e0: Collaboration rooms recover cleanly from failure: a failed seed no longer marks the room initialized, `readCollaborationDocument` and session teardown release their document observers, refusal recovery keeps a disconnected status instead of reporting ready, and undo obeys the same gate as every other edit. Fixes #541, #542, #544, #545.
- b779bb8: An edit committed by a change subscriber while the session installs a remote package now replicates instead of staying on one replica behind a healthy status. Fixes #553.
- Updated dependencies [531759c]
- Updated dependencies [40699c8]
- Updated dependencies [31780e5]
- Updated dependencies [4c2c119]
- Updated dependencies [3755b98]
- Updated dependencies [8fe5920]
- Updated dependencies [fe3b8a3]
  - @docx-editor.dev/core@2.12.0
  - @docx-editor.dev/react@2.12.0
  - @docx-editor.dev/vue@2.12.0

## 2.11.0

### Minor Changes

- e4872fb: Add `useDocumentCollaboration` and `useCollaborationParticipants` for React and Vue, expose `ydoc` and `provider` plus a `rejoin` recovery on the WebRTC hooks, and add `session.setIdentity` for live name and color changes. `leave` now requires the saved document bytes so nothing typed in the room is lost.
- e4872fb: Collaboration hooks now return a host-facing `CollaborationSession` and typed `CollaborationFailure` errors, and the shared room bootstrap type is `CollaborationBootstrap`.
- e4872fb: Add the `DocxEditorCollaboration` compound to the React and Vue entries: `CaretLabels` renders your own component inside each remote-caret label with full adapter context, and `Avatars`/`Avatar` ship a participant stack whose colors match the review author colors automatically.
- e4872fb: Add the `create-or-join` collaboration bootstrap: every peer opens a room with the same options, the first peer seeds it and later peers join it, so hosts no longer decide out-of-band which peer creates the room. A room that two partitioned peers seeded concurrently reports the new terminal failure code `concurrent-seed` on every replica; recover by creating a new room from saved bytes.
- e4872fb: Add an experimental API that replicates full-document canonical edits across Yjs peers. A typing run undoes as one step.
- e4872fb: Add `useHocuspocusCollaboration` (React and Vue) and `createHocuspocusCollaboration` on new `hocuspocus` subpaths, so a Hocuspocus server room works the same way a WebRTC room does. The `token` option accepts a renewal callback, and a rejected token fails fast instead of waiting out the sync timeout.
- e4872fb: Add an `offlineEditing` option to the collaboration factories and hooks: a disconnected replica keeps accepting local edits, and the buffered updates merge on reconnect.
- e4872fb: Realtime collaboration is available from `@docx-editor.dev/pro`. Register `collaborationModule({ session })` on the editor module list.
- e4872fb: Add `useWebrtcCollaboration` for React and Vue so a host can open a WebRTC room without owning its StrictMode lifecycle.

### Patch Changes

- e4872fb: A collaboration session that cannot accept the document no longer throws out of the editor's mount path, so the editor stays mounted and reports that it is out of sync instead of going blank.
- e4872fb: Verify shared media bytes against their content digest before use, so a peer cannot substitute the bytes behind an image that every replica already trusts.
- e4872fb: Report a collaboration status of `error` when shared state can only be materialized by leaving content out, instead of repairing the document silently while the session still reads `ready`.
- e4872fb: Hold remote collaboration updates to the same node, part, relationship, and blob limits as local writes, so one peer can no longer drive unbounded allocation on every replica in the room.
- e4872fb: Collaboration status now keeps a typed last-failure reason after the session recovers, so a host can learn why a replica failed. The session factory that always received `"document"` is removed; pass a ready session instead.
- e4872fb: Resolving, reopening, and deleting a comment now replicate to collaboration peers without dropping the anchored text.
- e4872fb: Keep both authors' work when two collaborators add the first footnote or endnote at the same time, instead of dropping one of them.
- e4872fb: Keep a collaborative room editable and converged when two people press Enter or paste in the same paragraph at the same time, instead of leaving each author on their own copy.
- e4872fb: A cross-paragraph type-over now replicates to peers. Joining no longer adopts the removed paragraph's properties onto the survivor.
- e4872fb: A character-format command no longer duplicates selected text. New text nodes fill by replacing their current value, so a replay cannot insert the same characters again.
- e4872fb: Inserting an image in a collaborative document now copies only that image's bytes into the room, instead of serializing the whole document.
- e4872fb: An incomplete WebRTC chunked message now times out and moves the replica to error instead of stalling later updates behind a silent gap.
- e4872fb: Fix silent data loss where a local edit that a remote update raced could overwrite text or delete a paragraph nobody touched, by replicating each edit on the commit that makes it.
- e4872fb: Keep a keystroke in a collaborative document proportional to the edit rather than to the document, so typing in a long file costs what typing in a short one does.
- e4872fb: Maintaining a node's child listing is now linear in its child count, which removes a slowdown when typing in a long document or a wide table.
- e4872fb: Keep both relationships when two people add the first one to the same part at the same time, so a concurrently inserted image or hyperlink no longer ends up permanently broken.
- e4872fb: A collaborative edit that replaces a run no longer sends the text it replaced to the other replicas, so formatting, tracked deletion, and hyperlink edits over previously edited text converge.
- e4872fb: Undo no longer destroys text a collaborator typed into the same node while the undone edit was being made.
- e4872fb: WebRTC room encryption no longer uses the public room id as the password; pass a `#collab=` URL fragment secret or signaling stays unencrypted.
- Updated dependencies [e4872fb]
- Updated dependencies [e4872fb]
- Updated dependencies [e4872fb]
- Updated dependencies [e4872fb]
- Updated dependencies [e4872fb]
- Updated dependencies [e4872fb]
- Updated dependencies [e4872fb]
- Updated dependencies [e4872fb]
- Updated dependencies [e4872fb]
- Updated dependencies [e4872fb]
- Updated dependencies [e4872fb]
- Updated dependencies [e4872fb]
- Updated dependencies [e4872fb]
- Updated dependencies [e4872fb]
- Updated dependencies [e4872fb]
- Updated dependencies [e4872fb]
- Updated dependencies [2015f33]
- Updated dependencies [1542e73]
- Updated dependencies [40578c6]
- Updated dependencies [e4872fb]
- Updated dependencies [e4872fb]
- Updated dependencies [e4872fb]
- Updated dependencies [e4872fb]
- Updated dependencies [e4872fb]
- Updated dependencies [e4872fb]
- Updated dependencies [e4872fb]
- Updated dependencies [c4b4dab]
- Updated dependencies [e4872fb]
- Updated dependencies [e4872fb]
- Updated dependencies [e4872fb]
- Updated dependencies [e4872fb]
- Updated dependencies [e4872fb]
- Updated dependencies [e4872fb]
- Updated dependencies [e4872fb]
- Updated dependencies [e4872fb]
- Updated dependencies [af77c9b]
- Updated dependencies [d11816f]
- Updated dependencies [0d770d9]
- Updated dependencies [dfaafc0]
  - @docx-editor.dev/core@2.11.0
  - @docx-editor.dev/react@2.11.0
  - @docx-editor.dev/vue@2.11.0

## 2.10.0

### Patch Changes

- Updated dependencies [79170d8]
- Updated dependencies [99c7408]
- Updated dependencies [56848c8]
- Updated dependencies [2af5fea]
- Updated dependencies [df91189]
- Updated dependencies [ab81336]
- Updated dependencies [8ac2e88]
- Updated dependencies [6b1b045]
- Updated dependencies [0928951]
- Updated dependencies [0e3663d]
- Updated dependencies [b10d396]
- Updated dependencies [0e3663d]
  - @docx-editor.dev/core@2.10.0
  - @docx-editor.dev/react@2.10.0
  - @docx-editor.dev/vue@2.10.0

## 2.9.2

## 2.9.1

### Patch Changes

- Updated dependencies [36ea49a]
  - @docx-editor.dev/core@2.9.1
  - @docx-editor.dev/react@2.9.1
  - @docx-editor.dev/vue@2.9.1

## 2.9.0

## 2.8.0

### Patch Changes

- 25b8714: Derive the third-party notice for `@docx-editor.dev/pro` from every bundle it ships, not only the Vue one.
- dab6700: Editing a custom node in a header, footer or note keeps its payload. Updating one and naming only its text used to drop the stored data, which then disappeared the next time the document opened.

## 2.7.0

## 2.6.1

## 2.6.0

### Minor Changes

- e9a35d0: Add `@docx-editor.dev/pro/vue` with the review rail, review composables, author styling, and custom-node chip and context-menu chrome.

## 2.5.0

### Patch Changes

- f993cf9: Markers in the collapsed review rail now stack below each other when their anchors are closer than a marker is tall, instead of overlapping.

## 2.4.1

## 2.4.0

### Minor Changes

- 525dca9: Add public review-hook and card actions for resolving and reopening comment threads, including viewing-mode refusal state.

### Patch Changes

- 525dca9: Disable review mutation controls while a document is open for viewing instead of presenting actions the engine will refuse.

## 2.3.1

## 2.3.0

## 2.2.1

### Patch Changes

- dd78558: Allow custom Add Comment controls, review lists, card templates, and empty states to compose without replacing one another.

## 2.2.0

## 2.1.3

## 2.1.2

## 2.1.1

## 2.1.0

### Minor Changes

- 3310029: Defining a custom node is an identity, a shape and what the document shows: `defineCustomNode({ name, tagPrefix, schema, text })`. `text` replaces the `toDocx` hook that returned an attrs-and-text pair, and `tagAttrs` covers the rarer case of putting identity in the `w:tag` as well. `defineCustomNode` returns a `CustomNode` carrying `dataOf`, which narrows a node to that definition and validates its payload against that definition's schema — so a host reads a typed value from the chip, the review rail or its own state without writing a parse at the call site.
- 3310029: `defineCustomNode` takes `schema`, declaring a node's payload shape as a zod (or any Standard Schema) schema, and `preserveOnExport`, declaring whether the node survives a document leaving the system that made it.
- 3310029: A custom node can now be written with a payload: `insertCustomNode` and `updateCustomNode` take `data`, typed by the definition's `schema` and stored in a customXml data part the control binds to, so a node is no longer limited to the 64 characters `w:tag` holds. Recognition hands that payload back typed, `prepareForExport` applies `preserveOnExport`, and `customNodeXml` answers the store parts a server-side splice has to add.
- 3310029: `customNodesOf(editor)` answers every recognized custom node in the document with its payload, so reading them no longer means reaching for three engine internals. Diagnostics are now scoped to the editor whose module registered them: two editors on one page hear only their own documents, and a listener goes when its editor does.
- 7a72c42: Custom-node writes now target the story the reader is in, so a chip inside a header can be removed and updated rather than reporting that no node has that id, and all of them refuse a document open for viewing instead of editing it. The context menu reports a refused Remove through the new `onRemoveRefused` prop instead of closing with the node still there. `useStackedReviewPositions` now places an entry whose anchor has not resolved yet, matching the packaged rail. Previously such an entry was dropped and took no room; cards after it now shift down by whatever the entry reserves (its measured height, or `defaultHeight`, plus the gap).
- 3310029: Custom node writes now return the id of the control they authored, so a host can follow a node across a rewrite. Clicking a chip also activates reliably: activation is driven by the press and release rather than `click`, which the browser does not fire at all when the press repaints the control.
- 3310029: `insertCustomNode` and `updateCustomNode` now take a single input object, and a definition can declare `toDocx` to derive its tag attrs and document text from its payload — so `insertCustomNode(editor, Citation, { data })` is the whole call and the three representations of a node cannot disagree. A payload the schema rejects returns `issues` carrying each failing field's path, and `prepareForExport` takes a `destination` so one call site covers both the copy you keep and the copy that leaves.
- dbf5501: Every remaining `ep-` prefixed CSS class and keyframe is renamed to `docx-editor-`, so the whole stylesheet shares one namespace with the `.docx-editor` root class. If your own CSS targets an `.ep-*` class or the `ep-caret-blink` keyframe, switch it to the same name under `docx-editor-` (`.ep-one-surface__caret` becomes `.docx-editor-one-surface__caret`).
- 8b4830e: `useReview().accept` and `.reject` now report whether the resolution landed, like `remove` and `reply` already did. `readOnly` is not the only way the engine refuses one — a document open for viewing refuses every one — and swallowing the result left hosts rendering live buttons that did nothing when clicked.
- 21e9b30: `saveForExport(editor)` produces the copy of a document that leaves your system, applying each definition's `preserveOnExport` to every node type registered on the editor; `editor.save()` is unchanged and still keeps every node. The bytes-level entry point, for a server with no editor, is now `prepareForExport`.

### Patch Changes

- 3310029: Fixes three ways a custom node's payload could be lost: exporting a node with `preserveOnExport: false` no longer leaves its payload in a store a surviving node keeps alive, the open-time orphan sweep no longer collects a payload a header or footer still binds, and `updateCustomNode` without `data` now carries the existing payload forward instead of dropping it (pass `data: null` to remove one). A definition no longer needs a `reviewCard` for its nodes to carry `data`, and a binding naming a payload the document does not hold is reported through `onDiagnostic` rather than arriving as silence.
- 3310029: `prepareForExport` now strips every payload store for a namespace rather than the first, so a document whose nodes were authored server-side with `customNodeXml` — which writes one store per call — no longer ships the payloads of nodes it removed.
- d116599: Custom nodes can be inserted, updated and removed inside a header, footer or note, including a node carrying a payload: the control lands in that story while its customXml store stays on the main document part, where Word looks for it. Which story a write targets now comes from the node or paragraph id rather than from wherever the reader happens to be, so a caller can address a node in a story it has left. Inserting, updating and removing all refuse a document open for viewing instead of editing it — these writes go through the store, below the editing-mode gate — and report the same `locked` code the engine's own refusal uses.
- 3310029: Fixes four ways a write could lose data. `text` and `tagAttrs` now derive from the schema's output rather than the caller's argument, so a `.default()` or `.transform()` no longer writes a document describing a value it does not hold; a hook that throws is a typed refusal instead of an exception; `updateCustomNode` carries the tag attrs, the alias and the lock forward when they are not mentioned, and refuses a node belonging to another definition rather than converting it; and `prepareForExport` unwraps every story before cleaning up stores, so a chip in a header no longer ships the payload it was asked to strip.
- 8b4830e: The review rail's `structural` and `formatting` filters now also govern which changes a click in the document can activate, so clicking tracked text always opens a card the rail actually shows.
- 03f57f3: Chrome that describes the document no longer renders before one is present. The review rail keeps its empty state and host furniture off screen until a document opens instead of floating them over the loading screen, the ruler parts render nothing rather than default Letter-size ticks for a page that does not exist, and the navigation pane and document outline no longer report "no headings" about an absent document. The same applies after a parse failure or a detach, not only while loading. `useReview().ready` reports false until a document is present and the hook now re-derives when a load fails.

## 2.0.1

### Patch Changes

- Updated dependencies [51f14f5]
  - @docx-editor.dev/core@2.0.1
  - @docx-editor.dev/react@2.0.1

## 2.0.0

### Minor Changes

- 26095c6: Deleting text that carried comments or tracked changes now clears them from the review rail instead of leaving empty cards behind, matching Word: the comment record goes with the words it covered, and an untracked delete drops the `w:ins`/`w:del` it emptied. A reply to a tracked change renders inside that change's card rather than as a separate card beside it, replies included. Every card carries a delete control on the open card — it removes a comment thread, a single reply, or discards a suggestion — through the new `Editor.deleteReviewItem`, `DocxEditor.Review.Delete` and `useReview().remove`. Also fixes a card dismissed from its reply box refusing to reopen.

### Patch Changes

- Updated dependencies [26095c6]
- Updated dependencies [26095c6]
- Updated dependencies [26095c6]
- Updated dependencies [26095c6]
- Updated dependencies [26095c6]
- Updated dependencies [26095c6]
- Updated dependencies [26095c6]
- Updated dependencies [26095c6]
- Updated dependencies [26095c6]
- Updated dependencies [26095c6]
- Updated dependencies [26095c6]
- Updated dependencies [26095c6]
- Updated dependencies [26095c6]
- Updated dependencies [26095c6]
  - @docx-editor.dev/react@2.0.0
  - @docx-editor.dev/core@2.0.0
