import { TAB_LEADER_GLYPH } from '../layout/paragraph-tabs.ts';
import { buildStyleCascadeTable, cascadeParagraphFormatting } from '../layout/style-cascade.ts';
import { readHalfPointMeasure, readTwipsMeasure } from '../store/units.ts';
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
import { defaultParagraphHalfPoints } from '../store/package/toc-style-edit.ts';
import type { DetectedToc } from '../store/package/toc-detect.ts';

const points = (s: string | undefined, fallback = 0) => (readTwipsMeasure(s) ?? fallback * 20) / 20;
const flag = (a: Record<string, string> | undefined) =>
  !!a && !['0', 'false', 'off'].includes(a.val ?? '');
const twipsOf = (pt: number) => String(Math.round(pt * 20));

// w:tab/@w:leader (CT_TabStop §17.3.1.37, ST_TabTlc §17.18.85).
// Match layout for unknown leaders so linking cannot copy an invalid token.
export const TOC_LEADERS: readonly string[] = ['none', ...TAB_LEADER_GLYPH.keys()];

// Read inherited values. Applying a change writes only the edited properties,
// so opening the dialog never flattens a w:basedOn chain (CT_String §17.7.4.3).
export function tocSettings(pkg: OoxmlPackage, toc: DetectedToc, width: number) {
  const root = stylesPartOf(pkg)?.root;
  const styles = tocRowStyles(root);
  const body = pkg.parts.get(pkg.mainDocumentPart)!;
  const cached = cachedTocFormats(body, toc, width);
  const cascade = buildStyleCascadeTable(root ?? null);
  const size = root ? defaultParagraphHalfPoints(root) / 2 : 10;
  return Array.from({ length: 9 }, (_, level) => {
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
      : { spacing: { after: '100' }, ind: { left: twipsOf(level * size) }, ...cached.get(level) };
    const inherited = (key: string, run = false) => {
      let attrs: Record<string, string> | undefined;
      for (const prop of run ? resolved.runProperties : resolved.paragraphProperties)
        if (prop.localName === key) attrs = { ...attrs, ...prop.attributes };
      return attrs;
    };
    const spacing = { ...inherited('spacing'), ...direct.spacing };
    const ind = { ...inherited('ind'), ...direct.ind };
    const font = direct.rFonts ?? inherited('rFonts', true);
    const color = (direct.color ?? inherited('color', true))?.val;
    const lineRule =
      spacing.lineRule === 'exact' || spacing.lineRule === 'atLeast' ? spacing.lineRule : 'auto';
    const stop = style?.stop ?? pageStop(direct);
    const leader = stop ? (stop.leader ?? 'none') : 'dot';
    return {
      font: font?.ascii ?? font?.hAnsi ?? 'Times New Roman',
      size: (readHalfPointMeasure((direct.sz ?? inherited('sz', true))?.val) ?? size * 2) / 2,
      color: color && /^[a-f\d]{6}$/i.test(color) ? color.toLowerCase() : '000000',
      bold: flag(direct.b ?? inherited('b', true)),
      italic: flag(direct.i ?? inherited('i', true)),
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

export function tocChanges(initial: TocSettings[], draft: TocSettings[], sharedLeader?: string) {
  const result = new Map<number, TocFormat>();
  draft.forEach((value, level) => {
    const prior = initial[level]!;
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
    const leader = sharedLeader ?? value.leader;
    if (leader !== prior.leader || changed('alignment') || changed('position'))
      format.tabs = [{ val: value.alignment, pos: twipsOf(value.position), leader }];
    if (Object.keys(format).length) result.set(level, format);
  });
  return result;
}
