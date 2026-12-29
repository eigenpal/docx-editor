// The style cascade of a section whose document grid has a character pitch.
//
// The pitch (`w:docGrid/@w:charSpace`, CT_DocGrid, ECMA-376 Part 1 §17.6.5) belongs to one
// section, but every text width depends on it. Each pitch therefore gets a cascade of its own,
// with its own cache token: line breaks, table widths and layout sessions of one section never
// serve a section with another pitch.
import { buildStyleCascadeTable, type StyleCascadeTable } from './style-cascade.ts';
import { cjkTypographyFromSettings } from './cjk-typography.ts';

const derived = new WeakMap<StyleCascadeTable, Map<number, StyleCascadeTable>>();
let standalone: StyleCascadeTable | undefined;

/**
 * The cascade that body text of a section lays out under. Without a pitch it is `base` itself.
 * Equal inputs return the same object, so memos keyed by cascade identity stay warm.
 */
export function characterGridCascade(
  base: StyleCascadeTable | undefined,
  pitchPt: number | undefined
): StyleCascadeTable | undefined {
  if (!pitchPt || !Number.isFinite(pitchPt)) return base;
  const source = base ?? (standalone ??= buildStyleCascadeTable(null));
  let byPitch = derived.get(source);
  if (!byPitch) derived.set(source, (byPitch = new Map()));
  let cascade = byPitch.get(pitchPt);
  if (!cascade) {
    cascade = Object.freeze({
      ...source,
      cacheToken: `${source.cacheToken}|char-grid:${pitchPt}`,
      typography: Object.freeze({
        ...(source.typography ?? cjkTypographyFromSettings(null)),
        characterGridPt: pitchPt,
      }),
    });
    byPitch.set(pitchPt, cascade);
  }
  return cascade;
}
