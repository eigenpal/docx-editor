## 1. Implementation and verification

- [x] 1.1 Check the first key during opening.
- [x] 1.2 Check consecutive column breaks.
- [x] 1.3 Check the deferred reveal.
- [x] 1.4 Compare layout-dependent positions, explicit paragraph marks, and fields across paragraphs.
- [x] 1.5 Check keyboard focus during the jump and preserve focus in other controls.
- [x] 1.6 Keep the opening layout pending for captions and headings with text before a tab.
- [x] 1.7 Compare bookmarks in field codes in the body and in table cells.
- [x] 1.8 Check tracked fields and tables of contents in each review view and after a view change.
- [x] 1.9 Check unclosed fields and fields that end after the target.
- [x] 1.10 Check field codes across block-level custom XML in the body and in table cells.
- [x] 1.11 Refuse a bookmark wholly inside field codes without complete layout.
- [x] 1.12 Compare forward and backward range edits before and after the document opens.
- [x] 1.13 Check paragraph reads per command and test concurrent edits inside the selection.
- [x] 1.14 Compare character and word deletion at a caret beyond the opening pages, including repeated edits in Suggesting mode.
- [x] 1.15 Check caret reads after a package or review view change and when two editors work in the same paragraph.
- [x] 1.16 Compare keyboard motion before and after opening, including grapheme clusters, direction changes, and Shift.
- [x] 1.17 Check shared style reads and concurrent edits at a moved caret.
- [x] 1.18 Bound the blocks that Left and Right read before the caret page appears. Check the next edit and concurrent changes.

A bookmark after the last break of a break-only paragraph can select the paragraph mark. The editor finishes layout for that jump, for a table after a break, or for an ambiguous field result.
