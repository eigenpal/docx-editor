// Moving laid-out blocks to another origin.
//
// A story laid out against its own box (a continued section, a text box story) joins the page
// by a change of origin: every record it publishes moves by the same offset.

import { translateParagraphFragment } from './paragraph-frame.ts';
import type { BlockFragmentRecord, LayoutBox } from './semantic-records.ts';

function moveBox(box: LayoutBox, dx: number, dy: number): LayoutBox {
  return { ...box, x: box.x + dx, y: box.y + dy };
}

/**
 * `blocks` moved by (`dx`, `dy`), with every box they publish: lines, spans, list markers and
 * their right-to-left pieces, borders, shading, inline drawings, text frames, table rows,
 * cells, and the blocks nested in cells. Cell borders and column edges are relative to their
 * cell and table, and tab stops to their paragraph, so they stay as they are.
 */
export function translateBlocks(
  blocks: readonly BlockFragmentRecord[],
  dx: number,
  dy: number
): readonly BlockFragmentRecord[] {
  if (dx === 0 && dy === 0) return blocks;
  return blocks.map((block): BlockFragmentRecord => {
    if (block.kind === 'table') {
      return {
        ...block,
        box: moveBox(block.box, dx, dy),
        rows: block.rows.map((row) => ({
          ...row,
          box: moveBox(row.box, dx, dy),
          cells: row.cells.map((cell) => ({
            ...cell,
            box: moveBox(cell.box, dx, dy),
            blocks: translateBlocks(cell.blocks, dx, dy),
          })),
        })),
      };
    }
    const moved = translateParagraphFragment(block, dx, dy);
    const pieces = moved.marker?.pieces;
    if (!moved.positionedFrame && !pieces) return moved;
    return {
      ...moved,
      // Right-to-left marker pieces share the marker's coordinate space.
      ...(moved.marker && pieces
        ? {
            marker: {
              ...moved.marker,
              pieces: pieces.map((piece) => ({ ...piece, box: moveBox(piece.box, dx, dy) })),
            },
          }
        : {}),
      ...(moved.positionedFrame
        ? {
            positionedFrame: {
              ...moved.positionedFrame,
              box: moveBox(moved.positionedFrame.box, dx, dy),
            },
          }
        : {}),
    };
  });
}
