// The character pitch of a document grid, on text pieces.
//
// A section whose `w:docGrid` (CT_DocGrid, ECMA-376 Part 1 §17.6.5) has the type `linesAndChars`
// (ST_DocGrid, §17.18.14) adds `w:charSpace` (ST_DecimalNumber, §17.18.10) / 4096 points after
// each character, at every font size. The pitch joins the run's own `w:spacing`
// (CT_SignedTwipsMeasure, §17.3.2.35), so the first glyph of a line does not move, and one pitch
// follows each character across run boundaries. Measured rules:
//
// - A run opts out with `w:rPr/w:snapToGrid` (CT_OnOff, §17.3.2.34), stated or inherited.
//   `w:pPr/w:snapToGrid` (§17.3.1.32) selects the line grid only (`line-grid.ts`).
// - With `w:balanceSingleByteDoubleByteWidth` (CT_OnOff, §17.15.3.3), Latin letters, ASCII
//   digits and ASCII spaces add half the pitch. East Asian text, full-width digits included,
//   adds all of it. `w:useFELayout` does not change the pitch.
//
// The pitch is a derived style, so line fitting, alignment, carets, table AutoFit, paint and PDF
// export read one advance. Source text, offsets and authored formatting never change.
import type { OoxmlProperty } from '@docx-editor.dev/core/store';
import { classifyFontSlot } from '../store/package/font-slot-classes.ts';
import { carryWidenedStyle } from './balanced-space-widths.ts';
import type { CjkParagraphTypography } from './cjk-typography.ts';
import type { FieldAwarePiece } from './field-pieces.ts';
import { fieldResultMayCut, isFieldResultText } from './field-result-text.ts';
import { fitTextGroupOf } from './fit-text-groups.ts';
import { segmentGraphemes } from './grapheme.ts';
import { withCharacterGridPitch } from './layout-derived-spacing.ts';
import type { ResolvedRunStyle } from './run-style.ts';

/** Text that can hold a cluster of several UTF-16 units, or a character with no cell. */
const NEEDS_CLUSTERS =
  /[\p{M}\p{Cf}\u1100-\u11ff\ua960-\ua97f\ud7b0-\ud7ff\u{10000}-\u{10ffff}\ud800-\udfff]/u;
/** Marks and format characters alone: they have no cell of their own. */
const NO_CELL = /^[\p{M}\p{Cf}]+$/u;
const ASCII = /[\x00-\x7f]/;
const NON_ASCII = /[^\x00-\x7f]/;

/**
 * Whether a run keeps the character pitch. `props` is the flattened cascade, lowest precedence
 * first, so the last `w:snapToGrid` wins. An absent element keeps it.
 */
export function runSnapsToCharacterGrid(props: readonly OoxmlProperty[]): boolean {
  let snaps = true;
  for (const property of props)
    if (property.localName === 'snapToGrid')
      snaps = !['0', 'false', 'off'].includes(property.attributes?.val ?? '');
  return snaps;
}

/** Ordinary text: no object, tab, break, form control, page number, or note mark. */
function takesPitch(piece: FieldAwarePiece): boolean {
  const { style } = piece;
  return (
    piece.text !== '' &&
    piece.text !== '\t' &&
    (piece.fieldAtom ? isFieldResultText(piece) && fieldResultMayCut(piece) : !piece.projected) &&
    (piece.projected === true || piece.end - piece.start === piece.text.length) &&
    piece.measureText === undefined &&
    piece.noteAdvancePt === undefined &&
    !piece.noteNav &&
    !piece.noteSeparator &&
    !piece.breakKind &&
    !piece.equation &&
    !piece.inlineDrawing &&
    !piece.anchoredAtom &&
    !piece.unsupported &&
    !piece.positionalTab &&
    !piece.advance &&
    !piece.resolvedPageNumber &&
    !style.hidden &&
    // Complex scripts join their letters; their pitch was not measured.
    piece.fontSlot !== 'cs' &&
    !style.latinLane &&
    style.shaping?.direction !== 'rtl' &&
    // A fitted group computes its own spacing.
    fitTextGroupOf(piece) === undefined &&
    runSnapsToCharacterGrid(piece.props)
  );
}

interface PitchRange {
  to: number;
  readonly pitch: number;
  /** The UTF-16 units that share one pitch: more than one for a cluster of several units. */
  readonly units: number;
}

/**
 * Whether a character takes the full pitch when narrow text takes half. `slot` names the piece's
 * resolved face; it is absent when both scripts share one face, so the character then decides.
 */
function isWide(codePoint: number, slot: FieldAwarePiece['fontSlot']): boolean {
  if (codePoint < 0x80) return false;
  return slot === 'eastAsia' || classifyFontSlot(codePoint)?.slot === 'eastAsia';
}

/**
 * Ranges of equal pitch, cut only between grapheme clusters. Measurement adds spacing once per
 * UTF-16 unit, so a cluster of several units is a range of its own and divides its one pitch.
 */
function pitchRanges(
  { text, fontSlot }: FieldAwarePiece,
  full: number,
  narrow: number
): readonly PitchRange[] {
  if (!NEEDS_CLUSTERS.test(text)) {
    const whole = (pitch: number) => [{ to: text.length, pitch, units: 1 }];
    if (narrow === full || (fontSlot === 'eastAsia' && !ASCII.test(text))) return whole(full);
    if (!NON_ASCII.test(text)) return whole(narrow);
  }
  const pitchOf = (codePoint: number) =>
    narrow === full || isWide(codePoint, fontSlot) ? full : narrow;
  const ranges: PitchRange[] = [];
  for (const cluster of segmentGraphemes(text)) {
    const pitch = NO_CELL.test(cluster.text) ? 0 : pitchOf(cluster.text.codePointAt(0)!);
    const units = pitch === 0 ? 1 : cluster.text.length;
    const last = ranges.at(-1);
    if (last && units === 1 && last.units === 1 && last.pitch === pitch) last.to = cluster.utf16To;
    else ranges.push({ to: cluster.utf16To, pitch, units });
  }
  return ranges;
}

/** Pitched styles by run style, then by pitch and divisor, so equal text keeps one style. */
const pitchedStyles = new WeakMap<ResolvedRunStyle, Map<string, ResolvedRunStyle>>();

function pitchedStyle(style: ResolvedRunStyle, pitch: number, units: number): ResolvedRunStyle {
  // A condensing pitch of a full em or more leaves no advance to lay out; keep the text as is.
  if (pitch === 0 || -pitch >= style.fontSizePt) return style;
  let byPitch = pitchedStyles.get(style);
  if (!byPitch) pitchedStyles.set(style, (byPitch = new Map()));
  const key = `${pitch}/${units}`;
  let pitched = byPitch.get(key);
  if (!pitched) {
    pitched = withCharacterGridPitch(style, pitch, units);
    // A balanced space stays one, and compares with the pitched style it widened from.
    carryWidenedStyle(style, pitched, (source) => withCharacterGridPitch(source, pitch, units));
    byPitch.set(key, pitched);
  }
  return pitched;
}

/**
 * Add the section's character pitch to ordinary text. Pieces are returned as they are when the
 * section has no character pitch or no piece takes one.
 */
export function trackCharacterGrid(
  pieces: FieldAwarePiece[],
  typography: CjkParagraphTypography
): FieldAwarePiece[] {
  const full = typography.settings?.characterGridPt;
  if (!full) return pieces;
  const narrow = typography.settings?.balancedWidths === true ? full / 2 : full;
  let out: FieldAwarePiece[] | null = null;
  for (let index = 0; index < pieces.length; index += 1) {
    const piece = pieces[index]!;
    if (!takesPitch(piece)) {
      out?.push(piece);
      continue;
    }
    out ??= pieces.slice(0, index);
    let from = 0;
    for (const { to, pitch, units } of pitchRanges(piece, full, narrow)) {
      out.push({
        ...piece,
        style: pitchedStyle(piece.style, pitch, units),
        text: piece.text.slice(from, to),
        // A slice of an atomic field result keeps the whole atom range.
        start: piece.projected ? piece.start : piece.start + from,
        end: piece.projected ? piece.end : piece.start + to,
      });
      from = to;
    }
  }
  return out ?? pieces;
}
