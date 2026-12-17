// Moving a published list marker with every box it holds.

import type { LayoutBox, ListMarkerRecord } from './semantic-records.ts';

/**
 * `marker` with each of its boxes moved: its own, its picture bullet's, and its pieces'. They
 * share one coordinate space, so code that moves only the marker box leaves the picture or the
 * pieces painting where the marker was.
 */
export function movedListMarker(
  marker: ListMarkerRecord,
  move: (box: LayoutBox) => LayoutBox
): ListMarkerRecord {
  return {
    ...marker,
    box: move(marker.box),
    ...(marker.picture ? { picture: { ...marker.picture, box: move(marker.picture.box) } } : {}),
    ...(marker.pieces
      ? { pieces: marker.pieces.map((piece) => ({ ...piece, box: move(piece.box) })) }
      : {}),
  };
}
