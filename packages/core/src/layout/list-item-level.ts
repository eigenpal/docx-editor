// Everything of a list item that its paragraph and its numbering level decide, without its number.
//
// An edit renumbers every later item of a list, and only the number of each one is new. The rest
// is resolved once per paragraph and kept on its prelude.

import { framedTokenJoin } from './framed-token.ts';
import { mergeListIndent } from './list-indent-merge.ts';
import type { ListCounterAdvance } from './list-counters.ts';
import { markerComplexStyleFor } from './list-marker-complex-face.ts';
import { listMarkerRunStyle } from './list-marker-lane.ts';
import { markerMeasureToken } from './list-marker-measure-key.ts';
import type { ListItemShape } from './list-marker-reuse.ts';
import { markerFaceOf } from './list-marker-sizes.ts';
import type { ParagraphListPrelude } from './list-paragraph-prelude.ts';
import { bulletMarkerStyle } from './marker-symbol-face.ts';
import type { NumberingIndex, NumberingLevel, NumberingLevelIndent } from './numbering-index.ts';
import { numberingParagraphToken } from './numbering-paragraph-properties.ts';
import { resolvePictureBullet, type ResolvedPictureBullet } from './numbering-picture-bullet.ts';
import type { ResolvedRunStyle } from './run-style.ts';
import { cascadeRunProperties, type StyleCascadeTable } from './style-cascade.ts';

export interface ListItemLevel {
  readonly level: NumberingLevel;
  readonly numId: string;
  /** The declared picture bullet that `picBullet` was resolved from. */
  readonly picture: object | undefined;
  readonly indent: NumberingLevelIndent;
  readonly markerStyle: ResolvedRunStyle;
  /** The face of the marker's right-to-left characters in a right-to-left paragraph. */
  readonly complexStyle: ResolvedRunStyle | undefined;
  readonly picBullet: ResolvedPictureBullet | undefined;
  /** The parts of the item's cache token before and after the marker text. */
  readonly tokenBefore: string;
  readonly tokenAfter: string;
  readonly shape: ListItemShape;
}

/** What `paragraph`, known by `prelude`, takes from the level it counted on. */
export function listItemLevelOf(
  prelude: ParagraphListPrelude,
  advanced: ListCounterAdvance,
  linked: NumberingIndex,
  styleCascade: StyleCascadeTable | undefined
): ListItemLevel {
  const { level, numId } = advanced;
  // `w:lvlPicBulletId` names a `w:numPicBullet` of the SAME part. A level naming one the
  // part never declared, or one whose VML this projection could not read, keeps its
  // `w:lvlText` — a missing image must never cost the reader the marker entirely.
  const picture =
    level.picBulletId === undefined ? undefined : linked.pictureBullets?.get(level.picBulletId);
  const known = prelude.itemLevel;
  if (known && known.level === level && known.numId === numId && known.picture === picture)
    return known;
  // Split, not flattened: the merge needs the tiers below and above the level apart.
  const indent = mergeListIndent(level.indent, prelude.belowLevel, prelude.aboveLevel);
  // ECMA-376 Part 1, 17.9.17 w:numFmt (CT_NumFmt) makes a bullet
  // literal w:lvlText (CT_LevelText, 17.9.11). In measured bullet lists,
  // w:b and w:i (CT_OnOff, 17.3.2.1 and 17.3.2.16) come from the level's
  // w:rPr (CT_RPr, 17.9.24). Ignore those two properties on the paragraph
  // mark (w:rPr, CT_ParaRPr, 17.3.1.29). Keep its size and complex-script properties.
  const bullet = level.numFmt === 'bullet';
  const inherited = bullet
    ? prelude.inheritedMarkProps.filter((p) => p.localName !== 'b' && p.localName !== 'i')
    : prelude.inheritedMarkProps;
  const markerProps = cascadeRunProperties(inherited, level.runProperties, styleCascade);
  // A marker never draws in small capitals; `w:caps` still applies.
  const resolved = {
    ...listMarkerRunStyle(markerProps, prelude.paragraphProperties, styleCascade?.themeFonts),
    smallCaps: false,
  };
  const authored = bullet ? bulletMarkerStyle(resolved, advanced.markerText) : resolved;
  // A right-to-left paragraph draws the marker's right-to-left characters in its
  // complex-script face (`list-marker-complex-face.ts`).
  const face = markerFaceOf(
    level,
    authored,
    markerComplexStyleFor(level.numFmt, authored, prelude.paragraphProperties)
  );
  const { style: markerStyle, complexStyle } = face;
  const picBullet = picture
    ? (resolvePictureBullet(picture, markerStyle.fontSizePt) ?? undefined)
    : undefined;
  // Length-framed: `numFmt`, `lvlText`, and the marker are verbatim file text that can
  // carry any printable separator, so a separator join lets two different level
  // geometries serialize to one token and share a break-cache entry.
  const tokenBefore = framedTokenJoin(
    [
      numId,
      advanced.ilvl,
      level.numFmt,
      level.lvlText,
      indent.left,
      indent.right,
      indent.hanging,
      indent.firstLine,
      level.lvlJc,
      level.suff,
      level.vanish ? 1 : 0,
      numberingParagraphToken(level),
    ].map(String)
  );
  const tokenAfter = framedTokenJoin([
    // The FACE, not just the glyphs. `listFirstLineOffset` measures with `markerStyle`,
    // so a level `w:sz` or font change moves the wrap while the text and indent stay put.
    markerMeasureToken(markerStyle),
    // The picture marker's identity and DRAWN extent. It replaces the marker glyph, so
    // it decides both the first line's start and the first line's height.
    picBullet ? `${picBullet.relationshipId}:${picBullet.width}:${picBullet.height}` : '',
    // The face of the marker's right-to-left characters, which sizes and places them too.
    complexStyle ? markerMeasureToken(complexStyle) : '',
  ]);
  const itemLevel: ListItemLevel = {
    level,
    numId,
    picture,
    indent,
    markerStyle,
    complexStyle,
    picBullet,
    tokenBefore,
    tokenAfter,
    // Everything but the marker text, for keys that read its geometry instead.
    shape: { token: tokenBefore + tokenAfter, face },
  };
  prelude.itemLevel = itemLevel;
  return itemLevel;
}

/**
 * The cache token of an item with the marker `markerText`.
 *
 * It holds the MARKER ITSELF, not its length. The first line starts where the marker ends
 * whenever the marker overflows its hanging slot, so `9.` and `10.` break differently —
 * and so do `ii.` and `vi.`, which the length cannot tell apart. A warm cache then
 * served the previous marker's width to the new one, and the line wrapped a word late.
 */
export function listItemCacheToken(itemLevel: ListItemLevel, markerText: string): string {
  return `${itemLevel.tokenBefore}${markerText.length}:${markerText}${itemLevel.tokenAfter}`;
}
