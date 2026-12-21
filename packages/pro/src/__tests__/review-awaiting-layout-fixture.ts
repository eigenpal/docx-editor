/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// A commented cover page, a page break, then a long table with a tracked insertion in each
// row. The main part is large enough that the editor lays out the pages over several tasks,
// so the cover has layout before any row does. Shared by
// review-awaiting-layout.test.tsx and its Vue twin.

import { expect } from 'bun:test';
import type { DocxEditorInstance } from '@docx-editor.dev/core/editor';
import { reviewDocument } from './review-late-card-fixture.ts';
import {
  VIEW_HEIGHT,
  cardOf,
  mountedCards,
  scrollTo,
  scrollerOf,
} from './review-rail-render-work-harness.ts';

/**
 * Short paragraphs before the table. They pass the blocks of the first opening prefix, so the
 * open lays out the cover before the table.
 */
const COVER_PARAGRAPHS = 80;

/** The rows of the table. Each holds one insertion. */
export const TABLE_ROWS = 160;

/**
 * Words in each row. With them the main part passes the size at which the editor opens a
 * document progressively.
 */
const ROW_TEXT = 'schedule entry text '.repeat(90);

/**
 * The cover holds the range of comment 1 (commentRangeStart, CT_MarkupRange, ECMA-376 Part 1,
 * 17.13.4.4). The break (br, CT_Br, 17.3.3.1) ends the cover page. Each table row (tbl, CT_Tbl,
 * 17.4.37) holds an insertion (ins, CT_RunTrackChange, 17.13.5.18).
 */
export function coverAndTrackedTableDocx(): Uint8Array {
  const cell = (content: string) =>
    '<w:tc><w:tcPr><w:tcW w:type="dxa" w:w="4500"/></w:tcPr>' + content + '</w:tc>';
  const rows: string[] = [];
  for (let row = 0; row < TABLE_ROWS; row += 1) {
    rows.push(
      '<w:tr>' +
        cell(`<w:p><w:r><w:t>Item ${row} ${ROW_TEXT}</w:t></w:r></w:p>`) +
        cell(
          '<w:p><w:r><w:t xml:space="preserve">Limit </w:t></w:r>' +
            `<w:ins w:id="${100 + row}" w:author="Synthetic Reviewer" w:date="2026-01-01T00:00:00Z">` +
            `<w:r><w:t>shall not exceed ${row % 7}</w:t></w:r></w:ins></w:p>`
        ) +
        '</w:tr>'
    );
  }
  const cover: string[] = [];
  for (let line = 0; line < COVER_PARAGRAPHS; line += 1) {
    cover.push(`<w:p><w:r><w:t>Cover line ${line}</w:t></w:r></w:p>`);
  }
  const body =
    '<w:p><w:commentRangeStart w:id="1"/><w:r><w:t>Cover title</w:t></w:r>' +
    '<w:commentRangeEnd w:id="1"/><w:r><w:commentReference w:id="1"/></w:r></w:p>' +
    cover.join('') +
    '<w:p><w:r><w:br w:type="page"/></w:r></w:p>' +
    '<w:tbl><w:tblPr><w:tblW w:type="dxa" w:w="9000"/><w:tblLayout w:type="fixed"/></w:tblPr>' +
    '<w:tblGrid><w:gridCol w:w="4500"/><w:gridCol w:w="4500"/></w:tblGrid>' +
    rows.join('') +
    '</w:tbl><w:p><w:r><w:t>End of schedule</w:t></w:r></w:p>';
  return reviewDocument(body, ['Cover note.']);
}

/** The keys of the review items with and without an anchor, as the editor reports them. */
export function placementsOf(editor: DocxEditorInstance): {
  placed: string[];
  unplaced: string[];
} {
  const placed: string[] = [];
  const unplaced: string[] = [];
  for (const item of editor.getReviewItems()) {
    (item.anchorY === null ? unplaced : placed).push(item.key);
  }
  return { placed, unplaced };
}

/** Less than the height of a letter page at 100% zoom, in CSS pixels. */
const COVER_PAGE_PX = 600;

/** The `top` of the slot that holds the card `key`, in CSS pixels. */
function slotTop(container: Element, key: string): number {
  const slot = cardOf(container, key)!.closest<HTMLElement>('.docx-review__slot')!;
  return Number.parseFloat(slot.style.top);
}

/**
 * Follow the open to its end. While the cover has layout and the rows have none, the placed
 * cover comment has its card and no row has one. Answers how many such states it saw.
 */
export async function followOpening(
  container: Element,
  editor: () => DocxEditorInstance | null,
  tick: () => Promise<void>
): Promise<number> {
  // Before the mount the snapshot says so, after it the surface's mark does.
  const opening = () =>
    editor()?.snapshot().isOpening === true ||
    container.querySelector('[data-docx-opening-preview]') !== null;
  let partial = 0;
  let mounted = false;
  const deadline = Date.now() + 30_000;
  while (Date.now() < deadline && !(mounted && !opening())) {
    const instance = editor();
    if (instance?.surface) mounted = true;
    if (instance && opening()) {
      const { placed, unplaced } = placementsOf(instance);
      if (placed.length > 0 && unplaced.length > 0) {
        partial += 1;
        const shown = mountedCards(container);
        for (const key of placed) expect(shown).toContain(key);
        for (const key of unplaced) expect(shown).not.toContain(key);
      }
    }
    await tick();
  }
  return partial;
}

/**
 * After the open, every row has an anchor, and the first row's card sits beside its row on a
 * later page, not on the cover. `act` runs a scroll step as the adapter needs it.
 */
export async function expectRowsBesideTheirPages(
  container: Element,
  editor: DocxEditorInstance,
  scrollStep: (run: () => void) => Promise<void>
): Promise<void> {
  const { placed, unplaced } = placementsOf(editor);
  expect(unplaced).toEqual([]);
  expect(placed.length).toBe(TABLE_ROWS + 1);
  const [comment, firstRow] = editor.getReviewItems();
  expect(firstRow!.pageIndex).toBeGreaterThan(0);
  const commentTop = slotTop(container, comment!.key);
  // Scroll down a view at a time until the rail mounts the row's card.
  const scroller = scrollerOf(container);
  for (let step = 1; step <= 20 && !mountedCards(container).includes(firstRow!.key); step++) {
    await scrollStep(() => scrollTo(scroller, step * VIEW_HEIGHT));
  }
  expect(slotTop(container, firstRow!.key) - commentTop).toBeGreaterThan(COVER_PAGE_PX);
}
