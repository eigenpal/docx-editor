// A font answer that changes no face of the laid-out text keeps the layout.
//
// A large open asks for the faces of later blocks while it lays them out
// (`opening-font-scan.ts`), and an on-demand resolver can answer a family that only later
// pages use. Each answer installs a new measurement, and a new measurement had a new geometry
// producer, so the whole document laid out again: each answer during an opening laid out the
// prefix again, and an answer after the opening cost one more full pass. The new measurement
// keeps the producer of the one before when it measures every face that the layout measured
// in the same way. The surface then keeps its layout (`surface-measurement.ts`).

import type { FontConfiguration } from '../contracts/editor.ts';
import { FontResolutionError, fontRequestKey } from '../layout/index.ts';
import type { FontRequest, LayoutShapingOptions } from '../layout/index.ts';
import { documentStandInFaces } from '../layout/document-font-substitution.ts';
import { MAX_USED_FONT_FACES, type UsedFontFace } from './font-face-usage.ts';
import { glyphFallbackStackOf } from '../layout/glyph-fallback-aliases.ts';
import { glyphFallbackChainOf } from './shared-fallback-fonts.ts';

/** An installed measurement: the shaping and fonts it measures with, and its producer. */
export interface InstalledFontMeasurement {
  readonly shaping: LayoutShapingOptions;
  readonly fonts: FontConfiguration;
  readonly producer: string;
  /**
   * The paint alias lookup of the fallback measurer. The browser measures a face that the
   * shaping has no bytes for, with a font stack that starts with the alias of its family.
   */
  readonly alias?: (family: string) => string | undefined;
}

/**
 * A producer without the parts that name the font set: the hash of the font configuration and
 * the install count (see `resolvedFontMeasurement`). The faces that the layout measured stand
 * for them in {@link laidOutFontProducer}.
 */
const sameShaper = (producer: string): string =>
  producer.replace(/^shaped:font-config:[^+]*/, 'shaped:').replace(/\+fonts:\d+$/, '');

/** What `shaping` measures `request` with: the face bytes, or the refusal. */
function answerOf(
  shaping: LayoutShapingOptions,
  standIns: ReadonlySet<string>,
  request: FontRequest
): string {
  try {
    const font = shaping.fonts.resolve(request);
    if (font instanceof FontResolutionError) return `!${font.code}`;
    const standIn = standIns.has(fontRequestKey(request)) ? 'stand-in' : '';
    return `${font.hash}:${font.faceIndex}:${standIn}:${JSON.stringify(font.substitution)}`;
  } catch {
    return '!refused';
  }
}

/**
 * The producer for `next`: the producer of `previous` when `next` measures each face in `faces`
 * as `previous` does, else the producer of `next`. `faces` are the faces that the layout
 * measured (`usedFontFacesOf`); undefined when they are not known, or when a held pick changes
 * the face of laid-out text (`font-pick-hold.ts`).
 *
 * Measured the same means: the same shaper, fallback measurer, default font, and language, the same
 * glyph fallback families, and the same face for each laid-out face and for each glyph fallback
 * face in each laid-out weight and style. A face that the shaping has no bytes for is measured
 * by the browser: it also needs the same font stack, so the same paint alias for its family and
 * the same aliases of the glyph fallback faces. A run (`w:r`, `CT_R`, ECMA-376 Part 1 §17.3.2.25)
 * names its face with `w:rFonts` (`CT_Fonts`, §17.3.2.26), `w:b` (§17.3.2.1), and `w:i`
 * (§17.3.2.16).
 */
export function laidOutFontProducer(
  previous: InstalledFontMeasurement | undefined,
  next: InstalledFontMeasurement,
  faces: readonly UsedFontFace[] | undefined
): string {
  if (!previous || !faces || faces.length >= MAX_USED_FONT_FACES) return next.producer;
  if (sameShaper(previous.producer) !== sameShaper(next.producer)) return next.producer;
  const { defaultFont, language, epoch } = next.fonts;
  if (
    epoch !== previous.fonts.epoch ||
    language !== previous.fonts.language ||
    defaultFont.family !== previous.fonts.defaultFont.family ||
    defaultFont.sizeHalfPoints !== previous.fonts.defaultFont.sizeHalfPoints
  )
    return next.producer;
  const defaultFamily = defaultFont.family;
  const chain = glyphFallbackChainOf(next.shaping);
  if (chain === undefined || glyphFallbackChainOf(previous.shaping) !== chain) return next.producer;
  const requests: FontRequest[] = faces.map((face) => ({
    family: face.family ?? defaultFamily,
    weight: face.weight,
    style: face.style,
  }));
  const styles = new Map(faces.map((face) => [`${face.weight}${face.style}`, face]));
  for (const family of chain ? chain.split('\u0002') : []) {
    requests.push({ family, weight: 400, style: 'normal' });
    for (const { weight, style } of styles.values()) requests.push({ family, weight, style });
  }
  const before = documentStandInFaces(previous.fonts);
  const after = documentStandInFaces(next.fonts);
  const sameStacks =
    glyphFallbackStackOf(previous.alias) === glyphFallbackStackOf(next.alias) &&
    ((family: string) => previous.alias?.(family) === next.alias?.(family));
  for (const request of requests) {
    if (request.family.trim().length === 0) continue;
    const old = answerOf(previous.shaping, before, request);
    if (old !== answerOf(next.shaping, after, request)) return next.producer;
    if (old.startsWith('!') && !(sameStacks && sameStacks(request.family))) return next.producer;
  }
  return previous.producer;
}
