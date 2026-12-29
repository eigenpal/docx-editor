// The format painter on text that `w:textAlignment="center"` moves off its baseline
// (CT_TextAlignment, ECMA-376 Part 1, 17.3.1.39). The move is layout, so a copied format must
// not write it as `w:position` (CT_SignedHpsMeasure, 17.3.2.24).

import { GlobalRegistrator } from '@happy-dom/global-registrator';
if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();
import { expect, test } from 'bun:test';
import { serializeOoxmlPart } from '../../store/index.ts';
import { linesOf, type TextMeasurer } from '../../layout/semantic-records.ts';
import { mountPaginatedSurface } from '../paginated-surface.ts';
import { docx, picture, run, text } from './embedded-object-fixtures.ts';

const measurer: TextMeasurer = {
  measure: (value) => value.length * 6,
  lineMetrics: (style) => ({ height: style.fontSizePt * 1.4, baseline: style.fontSizePt * 1.1 }),
};
const big = run('<w:rPr><w:sz w:val="60"/></w:rPr><w:t>BIG</w:t>');
// `w:spacing` (CT_Spacing, 17.3.1.33) with `w:lineRule` `exact` (ST_LineSpacingRule, 17.18.48).
const EXACT = '<w:spacing w:line="800" w:lineRule="exact"/>';
const centered = (content: string, spacing = '') =>
  `<w:p><w:pPr>${spacing}<w:textAlignment w:val="center"/></w:pPr>${content}</w:p>`;

for (const [name, content, spacing] of [
  ['a taller picture', text('source') + run(picture), ''],
  ['larger text', text('source') + big, ''],
  ['an exact line', text('source'), EXACT],
] as const)
  test(`the format of text centered on ${name} copies without a position`, () => {
    const container = document.createElement('div');
    document.body.append(container);
    const opened = mountPaginatedSurface(
      container,
      docx([], {
        bare: true,
        paragraphs: centered(content, spacing) + `<w:p>${text('target')}</w:p>`,
      }),
      { measurer }
    );
    if (!opened.ok) throw new Error(opened.reason);
    const { surface } = opened;
    try {
      const [, source, target] = surface.session.paragraphIds() as [string, string, string];
      const riseOf = (paragraphId: string) =>
        linesOf(surface.layout()).find((line) => line.range.paragraphId === paragraphId)!.spans[0]!
          .style.baselineShiftPt;
      const select = (paragraphId: string) =>
        surface.setSelection({
          anchor: { paragraphId, offset: 0 },
          head: { paragraphId, offset: 3 },
        });
      const paragraphXml = () => serializeOoxmlPart(surface.session.part()).split('</w:p>');

      const rise = riseOf(source);
      expect(rise).toBeGreaterThan(0);
      const before = paragraphXml().find((xml) => xml.includes('source'));

      select(source);
      expect(surface.formatPainter.capture()).toBe(true);
      select(target);
      expect(surface.formatPainter.apply()).toBe('painted');

      // The painter states every property that it copies, so it writes the authored zero.
      const written = paragraphXml().join('</w:p>');
      const positions = [...written.matchAll(/<w:position w:val="([^"]*)"/g)];
      expect(positions.map(([, value]) => value)).toEqual(['0']);
      expect(riseOf(target)).toBe(0);
      expect(riseOf(source)).toBe(rise);
      expect(paragraphXml().find((xml) => xml.includes('source'))).toBe(before);
    } finally {
      surface.destroy();
      container.remove();
    }
  });
