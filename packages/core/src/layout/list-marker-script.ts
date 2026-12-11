// The script pieces of a list marker in a left-to-right paragraph.
//
// The marker text comes from `w:lvlText` (ECMA-376 Part 1, 17.9.11, `CT_LevelText`) and the
// level's run properties (17.9.24, `w:rPr` in `CT_Lvl`). Paragraph itemization never sees it, so
// a label such as `Part नम 1` reached the shaper as one run. The shaper then took the first
// complex script for all of it, and the Latin letters lost their own shaping.

import { bidiAlgorithm } from './bidi.ts';
import { hasComplexScriptText } from '../store/package/font-slot-classes.ts';
import { displayText, type ResolvedRunStyle } from './run-style.ts';
import { itemizeScriptFontSlots, styleForFontSlot } from './script-itemization.ts';
import type { LayoutBox, ListMarkerRecord, TextMeasurer } from './semantic-records.ts';

type MarkerPiece = NonNullable<ListMarkerRecord['pieces']>[number];

interface MarkerScriptPiece {
  readonly text: string;
  readonly style: ResolvedRunStyle;
}

/**
 * The marker text split where its script changes, each part with its own shaping script and
 * font slot. Undefined for text in one script, for text without a complex script, and for text
 * with right-to-left characters: those measure and paint as one run, as before.
 */
function markerScriptPieces(
  text: string,
  style: ResolvedRunStyle
): readonly MarkerScriptPiece[] | undefined {
  if (!hasComplexScriptText(text)) return undefined;
  let items;
  try {
    items = itemizeScriptFontSlots(text, 0, bidiAlgorithm.getEmbeddingLevels(text, 'ltr'));
  } catch {
    return undefined;
  }
  if (items.length < 2 || items.some((item) => item.bidiLevel !== 0)) return undefined;
  return items.map((item) => ({
    text: text.slice(item.from, item.to),
    style: {
      ...styleForFontSlot(style, item.slot),
      shaping: { script: item.script, direction: 'ltr', level: 0, baseLevel: 0 },
    },
  }));
}

/**
 * The width of a marker whose text mixes a complex script with other text: the sum of its
 * script pieces. Undefined when the marker measures as one run.
 */
export function markerScriptWidth(
  text: string,
  style: ResolvedRunStyle,
  measurer: TextMeasurer
): number | undefined {
  const pieces = markerScriptPieces(text, style);
  return pieces?.reduce(
    (sum, piece) => sum + measurer.measure(displayText(piece.text, piece.style), piece.style),
    0
  );
}

/**
 * A left-to-right marker's script pieces, placed from the left edge of `box`. Undefined when
 * the marker paints from its text as one run.
 */
export function ltrListMarkerPieces(
  text: string,
  style: ResolvedRunStyle,
  box: LayoutBox,
  measurer: TextMeasurer
): readonly MarkerPiece[] | undefined {
  const pieces = markerScriptPieces(text, style);
  if (!pieces) return undefined;
  let x = box.x;
  return pieces.map((piece) => {
    const width = measurer.measure(displayText(piece.text, piece.style), piece.style);
    const placed = { text: piece.text, style: piece.style, box: { ...box, x, width } };
    x += width;
    return placed;
  });
}
