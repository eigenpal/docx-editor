## Why

Each step that extends a selection checks every page to find the ones that hold the range. The work grows with the document, even when the selection stays on one page.

## What Changes

Record the paragraph positions on each page while the editor composes the display order. A range finds its pages from those positions. The pages stay the same as with a check of every page.

The first use of a layout still composes the display order from every page, so that work grows with the document. For another paragraph order, such as a new model order, the first range read also looks up each paragraph on each page once. Later reads reuse both results while the order and the pages stay the same.

A resolved view can join two paragraphs where a page ends. The first page then draws only the first paragraph, but its fragment has the name of the second one. Keep that page for a range in the second paragraph. Nothing paints there, and formatting reads the first fragment of a paragraph.

A range with an end outside the body order keeps every page. A paragraph in a nested table row that an exact row height hides has no position there.

## Capabilities

### New Capabilities

- `range-page-reads` — Find the pages of a range without reading the others.

## Impact

Keep existing public APIs, saved document formats, and collaboration operations. Use generated documents for work checks. Follow the [engine plan](../incremental-document-reads/roadmap.md).

A caret move to another line still builds line and table indexes for the layout. This change does not cover that read.
