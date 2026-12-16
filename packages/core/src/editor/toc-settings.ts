import type { DocumentThemeColorEntry } from '../binding/document-theme.ts';
import { TAB_LEADER_GLYPH } from '../layout/paragraph-tabs.ts';
import { resolveRunStyle, type ThemeFonts } from '../layout/run-style.ts';
import { buildStyleCascadeTable, cascadeParagraphFormatting } from '../layout/style-cascade.ts';
import { readTwipsMeasure } from '../store/units.ts';
import { stylesPartOf } from '../store/package/ooxml-indexes.ts';
import type { OoxmlPackage } from '../store/package/ooxml-package.ts';
import type { OoxmlElement } from '../store/package/ooxml-tree.ts';
import { propertyElement } from '../store/store/tree-op-properties.ts';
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
  return tocSourceLevels(toc.instruction).map((level) => {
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
    const inherited = (key: string) => {
      let attrs: Record<string, string> | undefined;
      for (const prop of resolved.paragraphProperties)
        if (prop.localName === key) attrs = { ...attrs, ...prop.attributes };
      return attrs;
    };
    const spacing = { ...inherited('spacing'), ...direct.spacing };
    const ind = { ...inherited('ind'), ...direct.ind };
    // Resolve w:rFonts (CT_Fonts §17.3.2.26) in cascade order, including
    // its ST_Theme (§17.18.96) references to a:fontScheme (CT_FontScheme
    // §20.1.4.1.18). A later literal face can replace an inherited theme.
    const runs = [...resolved.runProperties];
    for (const key of ['rFonts', 'sz', 'b', 'i', 'color'] as const) {
      if (direct[key]) runs.push({ localName: key, attributes: direct[key] });
    }
    const run = resolveRunStyle(runs, fonts);
    const color = runs.reverse().find((prop) => prop.localName === 'color')?.attributes;
    const lineRule =
      spacing.lineRule === 'exact' || spacing.lineRule === 'atLeast' ? spacing.lineRule : 'auto';
    const stop = style?.stop ?? pageStop(direct);
    const leader = stop ? (stop.leader ?? 'none') : 'dot';
    return {
      level,
      font: run.fontFamily ?? 'Times New Roman',
      size: run.fontSizePt,
      color: displayedColor(color, palette),
      bold: run.bold,
      italic: run.italic,
      indent: points(ind.start ?? ind.left),
      before: points(spacing.before),
      after: points(spacing.after),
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
    const changed = (key: keyof TocSettings) => prior[key] !== value[key];
    const format: TocFormat = {};
    if (changed('font')) format.rFonts = { ascii: value.font, hAnsi: value.font };
    if (changed('size')) format.sz = { val: String(Math.round(value.size * 2)) };
    if (changed('bold')) format.b = { val: value.bold ? '1' : '0' };
    if (changed('italic')) format.i = { val: value.italic ? '1' : '0' };
    if (changed('color')) format.color = { val: value.color.toUpperCase() };
    if (changed('indent')) format.ind = { left: twipsOf(value.indent) };
    for (const key of ['before', 'after'] as const)
      if (changed(key)) (format.spacing ??= {})[key] = twipsOf(value[key]);
    if (changed('line') || changed('lineRule'))
      format.spacing = {
        ...format.spacing,
        lineRule: value.lineRule,
        line:
          value.lineRule === 'auto' ? String(Math.round(value.line * 240)) : twipsOf(value.line),
      };
    if (changed('leader') || changed('alignment') || changed('position'))
      format.tabs = [{ val: value.alignment, pos: twipsOf(value.position), leader: value.leader }];
    if (Object.keys(format).length) result.set(value.level, format);
  });
  return result;
}
