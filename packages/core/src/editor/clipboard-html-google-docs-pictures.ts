// The text wrapping, turn, and border of a picture in a Google Docs copy.
//
// Google Docs writes "Wrap text" as `float:left` or `float:right` and "Break text" as
// `display:block`. A picture behind or in front of the text looks the same as one in line with
// the text, so both paste in line. A crop is already cut out of the picture bytes.

import { turnedBoxSize } from '../layout/turned-float-layout.ts';
import { quarterTurned } from '../store/package/drawing-group-transform.ts';
import { parseCssColor, parseCssLengthPt, splitBorderTokens } from './clipboard-html-styles.ts';

const EMU_PER_POINT = 12_700;
const EMU_PER_TWIP = EMU_PER_POINT / 20;
/** The margin that Google Docs gives a picture with text around it: 1/8 inch. */
const WRAP_DISTANCE_EMU = 114_300;
const BASE_RELATIVE_HEIGHT = 251_658_240;
/** The widest border that Google Docs offers. */
const MAX_BORDER_PT = 24;
/** `ST_PresetLineDashVal` (ECMA-376 Part 1 §20.1.10.49) for each CSS border style. */
const BORDER_DASHES: ReadonlyMap<string, string> = new Map([
  ['solid', 'solid'],
  ['dotted', 'sysDot'],
  ['dashed', 'dash'],
]);

/** The parts of a `w:drawing` that depend on how the picture sits in the text. */
export interface PictureFrameXml {
  readonly open: string;
  /** `wp:effectExtent` and the wrap element, which follow `wp:extent`. */
  readonly afterExtent: string;
  /** The `rot` attribute of `a:xfrm`, with its leading space, or nothing. */
  readonly turn: string;
  readonly outline: string;
  readonly close: string;
}

export const INLINE_PICTURE: PictureFrameXml = {
  open: '<wp:inline distT="0" distB="0" distL="0" distR="0">',
  afterExtent: '',
  turn: '',
  outline: '',
  close: '</wp:inline>',
};

export interface GoogleDocsPicture {
  readonly style: ReadonlyMap<string, string>;
  /** The size before the turn. */
  readonly cx: number;
  readonly cy: number;
  /** A later picture sits above an earlier one. */
  readonly order: number;
  /** How far the first line of the paragraph is below the top of the paragraph. */
  readonly firstLineTopTwips: number;
  /** Nothing in the lines of the paragraph comes before the picture. */
  readonly startsParagraph: boolean;
}

/**
 * How far the first line of a paragraph is below the top of the paragraph. The space before
 * (`w:before`, `CT_Spacing`, ECMA-376 Part 1 §17.3.1.33) starts at the end of the paragraph above
 * and shares the space after of that paragraph, so only the rest of it is inside this paragraph.
 */
export function firstLineTopTwips(before: number, blockAbove: string | undefined): number {
  const format = /^<w:p><w:pPr>(?:(?!<\/w:pPr>)[\s\S])*? w:after="(\d{1,5})"/.exec(
    blockAbove ?? ''
  );
  return Math.max(0, before - Number(format?.[1] ?? 0));
}

/** The frame of one Google Docs picture. */
export function googleDocsPictureXml(picture: GoogleDocsPicture): PictureFrameXml {
  const { style, order } = picture;
  const border = pictureBorder(style.get('border'));
  const degrees = turnDegrees(style.get('transform'));
  const effectExtent = effectExtentXml(picture, degrees, border?.widthEmu ?? 0);
  const look = {
    turn: degrees === 0 ? '' : ` rot="${degrees * 60_000}"`,
    outline: border?.xml ?? '',
  };
  const float = style.get('float')?.trim().toLowerCase();
  const breaks = style.get('display')?.trim().toLowerCase() === 'block';
  if (float !== 'left' && float !== 'right' && !breaks) {
    return { ...INLINE_PICTURE, ...look, afterExtent: effectExtent };
  }
  const wrapped = float === 'left' || float === 'right';
  // `ST_RelFromV` (§20.4.3.5). A picture is level with the text beside it. The first line of a
  // paragraph starts at the top of the paragraph, above the space before, so a picture there needs
  // an offset. A picture that breaks the text always follows its paragraph.
  const [from, offset] =
    wrapped && !picture.startsParagraph
      ? ['line', 0]
      : ['paragraph', picture.firstLineTopTwips * EMU_PER_TWIP];
  return {
    ...look,
    // `CT_Anchor` (§20.4.2.3). Overlap is off: two pictures on one side of a paragraph have the
    // same position here, and one must not hide the other.
    open:
      `<wp:anchor distT="${wrapped ? 0 : WRAP_DISTANCE_EMU}" distB="${WRAP_DISTANCE_EMU}"` +
      ` distL="${WRAP_DISTANCE_EMU}" distR="${WRAP_DISTANCE_EMU}" simplePos="0"` +
      ` relativeHeight="${BASE_RELATIVE_HEIGHT + order}" behindDoc="0" locked="0"` +
      ' layoutInCell="1" allowOverlap="0"><wp:simplePos x="0" y="0"/>' +
      `<wp:positionH relativeFrom="column"><wp:align>${float === 'right' ? 'right' : 'left'}</wp:align></wp:positionH>` +
      `<wp:positionV relativeFrom="${from}"><wp:posOffset>${offset}</wp:posOffset></wp:positionV>`,
    // `CT_WrapSquare` (§20.4.2.17) or `CT_WrapTopBottom` (§20.4.2.20).
    afterExtent:
      effectExtent + (wrapped ? '<wp:wrapSquare wrapText="bothSides"/>' : '<wp:wrapTopAndBottom/>'),
    close: '</wp:anchor>',
  };
}

/**
 * The angle of `transform:rotate(0.52rad)` for `a:xfrm/@rot` (`CT_Transform2D`, §20.1.7.6). Google
 * Docs rounds to 0.01 radian, so the nearest whole degree is the angle the user set.
 */
function turnDegrees(transform: string | undefined): number {
  const match = /^rotate\((-?\d{1,3}(?:\.\d{1,6})?)rad\)$/.exec(transform?.trim() ?? '');
  if (match === null) return 0;
  const degrees = Math.round((Number.parseFloat(match[1]!) * 180) / Math.PI);
  return ((degrees % 360) + 360) % 360;
}

/**
 * The room that a turn and a border need outside the picture (`wp:effectExtent`,
 * `CT_EffectExtent`, §20.4.2.6). A picture nearer a quarter turn already lies across its axes.
 */
function effectExtentXml(picture: GoogleDocsPicture, degrees: number, border: number): string {
  const size = { width: picture.cx, height: picture.cy };
  const turned = turnedBoxSize(degrees, size);
  const base = quarterTurned(degrees) ? { width: size.height, height: size.width } : size;
  const room = (outer: number, inner: number): number =>
    Math.max(0, Math.round((outer - inner) / 2)) + border;
  const x = room(turned.width, base.width);
  const y = room(turned.height, base.height);
  return x === 0 && y === 0 ? '' : `<wp:effectExtent l="${x}" t="${y}" r="${x}" b="${y}"/>`;
}

/** `border:3pt dotted #000000` as the outline of the picture (`a:ln`, §20.1.2.2.24). */
function pictureBorder(value: string | undefined): { widthEmu: number; xml: string } | null {
  if (value === undefined || value.length > 128) return null;
  let dash: string | undefined;
  let points = 0;
  let color = '000000';
  for (const token of splitBorderTokens(value)) {
    dash = BORDER_DASHES.get(token.toLowerCase()) ?? dash;
    points = parseCssLengthPt(token) ?? points;
    color = parseCssColor(token) ?? color;
  }
  if (dash === undefined || points <= 0) return null;
  const widthEmu = Math.round(Math.min(points, MAX_BORDER_PT) * EMU_PER_POINT);
  return {
    widthEmu,
    xml:
      `<a:ln w="${widthEmu}"><a:solidFill><a:srgbClr val="${color}"/></a:solidFill>` +
      `<a:prstDash val="${dash}"/></a:ln>`,
  };
}
