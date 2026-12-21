## 1. Implementation and verification

- [x] 1.1 Check the first key during opening.
- [x] 1.2 Check consecutive column breaks.
- [x] 1.3 Check the deferred reveal.
- [x] 1.4 Compare layout-dependent positions, explicit paragraph marks, and fields across paragraphs.
- [x] 1.5 Check keyboard focus during the jump and preserve focus in other controls.
- [x] 1.6 Keep the opening layout pending for captions and headings with text before a tab.

A bookmark after the last break of a break-only paragraph can select the paragraph mark. The editor finishes layout for that jump, for a table after a break, or for an ambiguous field result.
