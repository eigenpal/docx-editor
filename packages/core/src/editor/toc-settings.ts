import type { DocumentThemeColorEntry } from '../binding/document-theme.ts';
import { TAB_LEADER_GLYPH } from '../layout/paragraph-tabs.ts';
import { paragraphSpacing } from '../layout/paragraph-style.ts';
import { resolveRunStyle, type ThemeFonts } from '../layout/run-style.ts';
import { styleChain } from '../layout/style-chain.ts';
import {
  buildStyleCascadeTable,
  cascadeParagraphFormatting,
  type StyleCascadeTable,
} from '../layout/style-cascade.ts';
import { readTwipsMeasure } from '../store/units.ts';
import { stylesPartOf } from '../store/package/ooxml-indexes.ts';
import type { OoxmlPackage } from '../store/package/ooxml-package.ts';
import type { OoxmlElement } from '../store/package/ooxml-tree.ts';
import { propertyElement } from '../store/store/tree-op-properties.ts';
import type { OoxmlProperty } from '../store/store/tree-op-types.ts';
import {
  cachedTocFormats,
  tocRowStyles,
  pageStop,
  type TocFormat,
} from '../store/package/toc-format.ts';
import { defaultParagraphHalfPoints, newTocLevelFormat } from '../store/package/toc-style-edit.ts';
import { tocSourceLevels } from '../store/package/toc-sources.ts';
import type { DetectedToc } from '../store/package/toc-detect.ts';
import { resolveThemeColorHex } from './color-value-lower.ts';

const points = (s: string | undefined, fallback = 0) => (readTwipsMeasure(s) ?? fallback * 20) / 20;
const twipsOf = (pt: number) => String(Math.round(pt * 20));

// w:color (CT_Color §17.3.2.6): the theme slot (ST_ThemeColor §17.18.97)
// overrides the literal when the document supplies a:clrScheme (CT_ColorScheme
// §20.1.6.2). Tint and shade are bytes (ST_UcharHexNumber §17.18.98).
function displayedColor(
  color: Readonly<Record<string, string>> | undefined,
  palette: readonly DocumentThemeColorEntry[]
) {
  const literal = color?.val;
  const valid = literal && /^[a-f\d]{6}$/i.test(literal);
  if (color?.themeColor && (palette.length || !valid)) {
    const byte = (value?: string) =>
      value && /^[a-f\d]{2}$/i.test(value) ? Number.parseInt(value, 16) / 255 : undefined;
    const resolved = resolveThemeColorHex(
      {
        kind: 'theme',
        slot: color.themeColor,
        tint: byte(color.themeTint),
        shade: byte(color.themeShade),
      },
      palette
    );
    if (resolved.ok) return resolved.hex.toLowerCase();
  }
  return valid ? literal.toLowerCase() : '000000';
}

// w:tab/@w:leader (CT_TabStop §17.3.1.37, ST_TabTlc §17.18.85).
// Match layout for unknown leaders so the dialog cannot copy an invalid token.
export const TOC_LEADERS: readonly string[] = ['none', ...TAB_LEADER_GLYPH.keys()];

const latinSlots = ['ascii', 'hAnsi'] as const;
type Attributes = Readonly<Record<string, string>>;
const hasFace = (attrs: Attributes | undefined, slot: string) =>
  !!(attrs?.[slot] || attrs?.[slot + 'Theme']);

// Each slot of w:rFonts (CT_Fonts §17.3.2.26) inherits independently.
// In particular, a child with only w:eastAsia or w:cs still inherits
// both Latin faces. Keep the nearest literal and theme in each slot.
function inheritedFaces(
  nearestFirst: readonly OoxmlProperty[],
  fixed: ReadonlySet<string>,
  fallback: string
) {
  const faces: Record<string, string> = {};
  for (const slot of latinSlots) {
    if (fixed.has(slot)) continue;
    const source = nearestFirst.find(
      (prop) => prop.localName === 'rFonts' && hasFace(prop.attributes, slot)
    )?.attributes;
    const theme = slot + 'Theme';
    if (source?.[theme]) faces[theme] = source[theme];
    if (source?.[slot] || !faces[theme]) faces[slot] = source?.[slot] || fallback;
  }
  return Object.keys(faces).length ? faces : undefined;
}

// A level can inherit from another editable w:style (CT_Style §17.7.4.17).
// Follow w:basedOn (CT_String §17.7.4.3) to the nearest such level.
// Properties declared in between already shield this level from that edit.
function editableBase(
  cascade: StyleCascadeTable,
  id: string,
  indexes: ReadonlyMap<string, number>
) {
  const fixed = new Set<string>();
  const chain = styleChain(cascade, id, 'paragraph');
  for (let i = chain.length - 1; i >= 0; i--) {
    const style = chain[i]!;
    const index = indexes.get(style.styleId);
    if (style.styleId !== id && index !== undefined) return { index, fixed };
    for (const prop of style.runProperties) {
      if (prop.localName === 'rFonts') {
        for (const slot of latinSlots) if (hasFace(prop.attributes, slot)) fixed.add(slot);
      } else fixed.add(prop.localName);
    }
    for (const prop of style.paragraphProperties) {
      if (prop.localName === 'spacing') {
        for (const attr of Object.keys(prop.attributes ?? {})) fixed.add(attr);
      }
      if (prop.localName === 'ind' && (prop.attributes?.left ?? prop.attributes?.start))
        fixed.add('ind');
    }
  }
}

// Read inherited values. Applying a change writes only the edited properties,
// so opening the dialog never flattens a w:basedOn chain (CT_String §17.7.4.3).
export function tocSettings(
  pkg: OoxmlPackage,
  toc: DetectedToc,
  width: number,
  fonts: ThemeFonts,
  palette: readonly DocumentThemeColorEntry[]
) {
  const root = stylesPartOf(pkg)?.root;
  const styles = tocRowStyles(root);
  const body = pkg.parts.get(pkg.mainDocumentPart)!;
  const cached = cachedTocFormats(body, toc, width);
  const cascade = buildStyleCascadeTable(root ?? null, fonts);
  const halfPoints = root ? defaultParagraphHalfPoints(root) : 20;
  const levels = tocSourceLevels(toc.instruction);
  const indexes = new Map<string, number>();
  levels.forEach((level, index) => {
    const style = styles.get(level);
    if (style) indexes.set(style.id, index);
  });
  return levels.map((level) => {
    const style = styles.get(level);
    const id = style?.id;
    const pPr = id
      ? ({
          ...propertyElement({ localName: 'pPr' }, 'settings'),
          kind: 'paragraphProperties',
          children: [propertyElement({ localName: 'pStyle', attributes: { val: id } }, 'style')],
        } as OoxmlElement)
      : undefined;
    const resolved = cascadeParagraphFormatting(cascade, pPr);
    const direct: TocFormat = style
      ? {}
      : (cached.get(level) ?? newTocLevelFormat(level, halfPoints));
    const inherited = (key: 'ind' | 'spacing') => {
      let attrs: Record<string, string> = {};
      const properties = resolved.paragraphProperties
        .filter((prop) => prop.localName === key)
        .map((prop) => prop.attributes);
      for (const next of [...properties, direct[key]]) {
        if (!next) continue;
        // w:left and w:start describe the same leading indent (CT_Ind
        // §17.3.1.12). The nearer style wins regardless of spelling.
        if (key === 'ind' && (next.left !== undefined || next.start !== undefined)) {
          delete attrs.left;
          delete attrs.start;
        }
        attrs = { ...attrs, ...next };
      }
      return attrs;
    };
    const spacing = inherited('spacing');
    const ind = inherited('ind');
    const margins = paragraphSpacing([{ localName: 'spacing', attributes: spacing }]);
    // Resolve w:rFonts (CT_Fonts §17.3.2.26) in cascade order, including
    // its ST_Theme (§17.18.96) references to a:fontScheme (CT_FontScheme
    // §20.1.4.1.18). A later literal face can replace an inherited theme.
    const runs = [...resolved.runProperties];
    for (const key of ['rFonts', 'sz', 'b', 'i', 'color'] as const) {
      if (direct[key]) runs.push({ localName: key, attributes: direct[key] });
    }
    const run = resolveRunStyle(runs, fonts);
    runs.reverse();
    const color = runs.find((prop) => prop.localName === 'color')?.attributes;
    const base = id ? editableBase(cascade, id, indexes) : undefined;
    const font = run.fontFamily ?? 'Times New Roman';
    const lineRule =
      spacing.lineRule === 'exact' || spacing.lineRule === 'atLeast' ? spacing.lineRule : 'auto';
    const stop = style?.stop ?? pageStop(direct);
    const leader = stop ? (stop.leader ?? 'none') : 'dot';
    return {
      level,
      base: base
        ? { ...base, color, spacing, ind, faces: inheritedFaces(runs, base.fixed, font) }
        : undefined,
      font,
      size: run.fontSizePt,
      color: displayedColor(color, palette),
      bold: run.bold,
      italic: run.italic,
      indent: points(ind.left ?? ind.start),
      before: margins.before,
      after: margins.after,
      lineRule,
      line:
        lineRule === 'auto'
          ? Number(((Number(spacing.line) || 240) / 240).toFixed(3))
          : points(spacing.line, 12),
      position: points(stop?.pos, width),
      alignment:
        stop?.val === 'center'
          ? 'center'
          : stop?.val === 'left' || stop?.val === 'start'
            ? 'left'
            : 'right',
      leader: TOC_LEADERS.includes(leader) ? leader : 'none',
    };
  });
}
export type TocSettings = ReturnType<typeof tocSettings>[number];

export function tocChanges(initial: TocSettings[], draft: TocSettings[]) {
  const result = new Map<number, TocFormat>();
  draft.forEach((value, index) => {
    const prior = initial[index]!;
    // Keep an exception even when it matches the original value. For example,
    // changing TOC1 must not switch on w:i or w:b (CT_OnOff §§17.3.2.16,
    // 17.3.2.1, §17.7.3) in a TOC2 that inherits from it.
    const base = prior.base;
    const parent = base && draft[base.index];
    const previous = base && initial[base.index];
    const changed = (key: keyof TocSettings, property: string = key) =>
      prior[key] !== value[key] ||
      (base &&
        parent &&
        previous &&
        !base.fixed.has(property) &&
        previous[key] === prior[key] &&
        parent[key] !== value[key]);
    const format: TocFormat = {};
    if (prior.font !== value.font) format.rFonts = { ascii: value.font, hAnsi: value.font };
    else if (base?.faces && parent?.font !== previous?.font) format.rFonts = base.faces;
    if (changed('size', 'sz')) format.sz = { val: String(Math.round(value.size * 2)) };
    if (changed('bold', 'b')) format.b = { val: value.bold ? '1' : '0' };
    if (changed('italic', 'i')) format.i = { val: value.italic ? '1' : '0' };
    if (changed('color')) {
      format.color = { val: value.color.toUpperCase() };
      if (prior.color === value.color && base) {
        // The color input shows black for auto. Keep w:color (CT_Color
        // §17.3.2.6) automatic (ST_HexColor §17.18.38, ST_HexColorAuto
        // §17.18.39) when the user did not choose black.
        format.color.val = 'auto';
        for (const key of ['val', 'themeColor', 'themeTint', 'themeShade'])
          if (base.color?.[key]) format.color[key] = base.color[key];
      }
    }
    // The point controls cannot express automatic spacing (ST_OnOff
    // §22.9.2.7), line units or character units (ST_DecimalNumber §17.18.10).
    // Preserve those attributes on an unedited child of a changed style.
    // w:ind (CT_Ind §17.3.1.12), w:spacing (CT_Spacing §17.3.1.33).
    if (changed('indent', 'ind')) {
      const source = prior.indent === value.indent && base?.ind;
      format.ind =
        source && source.start ? { start: source.start } : { left: twipsOf(value.indent) };
      if (source) {
        for (const key of ['left', 'leftChars', 'startChars'])
          if (source[key]) format.ind[key] = source[key];
      }
    }
    for (const key of ['before', 'after'] as const) {
      if (!changed(key)) continue;
      const spacing = (format.spacing ??= {});
      spacing[key] = twipsOf(value[key]);
      if (prior[key] === value[key] && base) {
        for (const attr of [key, key + 'Lines', key + 'Autospacing'])
          if (base.spacing[attr]) spacing[attr] = base.spacing[attr];
      }
    }
    if (changed('line') || changed('lineRule'))
      format.spacing = {
        ...format.spacing,
        lineRule: value.lineRule,
        line:
          value.lineRule === 'auto' ? String(Math.round(value.line * 240)) : twipsOf(value.line),
      };
    const parentTabChanged =
      parent &&
      previous &&
      (previous.position !== parent.position ||
        previous.leader !== parent.leader ||
        previous.alignment !== parent.alignment);
    const competingStop = parentTabChanged && parent.position !== value.position;
    if (changed('leader') || changed('alignment') || changed('position') || competingStop) {
      format.tabs = [{ val: value.alignment, pos: twipsOf(value.position), leader: value.leader }];
    }
    if (Object.keys(format).length) result.set(value.level, format);
  });
  return result;
}
