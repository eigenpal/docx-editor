import { describe, expect, test } from 'bun:test';
import { readOoxmlPart } from '../../store/package/ooxml-tree.ts';
import { createFixedMeasurer } from '../fixed-measurer.ts';
import { layoutHeaderFooterStory, type HeaderFooterStoryLayout } from '../hf-layout.ts';
import type { TextMeasurer } from '../text-measurer.ts';
import { measuredParagraphTestRecorder } from '../paragraph-break-request.ts';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const field = (code: string) =>
  `<w:r><w:fldChar w:fldCharType="begin"/><w:instrText>${code}</w:instrText>` +
  '<w:fldChar w:fldCharType="separate"/><w:fldChar w:fldCharType="end"/></w:r>';
const label = '<w:r><w:t>Chapter</w:t><w:tab/></w:r>';
const fields =
  field('PAGE') + '<w:r><w:t xml:space="preserve"> of </w:t></w:r>' + field('NUMPAGES');
const counters = fields + '<w:r><w:t xml:space="preserve"> / </w:t></w:r>' + field('SECTIONPAGES');
const fixed = createFixedMeasurer();

function story(content: string, measurer: TextMeasurer = fixed, kind = 'ftr', width = 300) {
  const part = readOoxmlPart(
    `<w:${kind} xmlns:w="${W}"><w:p>` +
      '<w:pPr><w:tabs><w:tab w:val="right" w:pos="4000"/></w:tabs></w:pPr>' +
      label +
      content +
      `</w:p></w:${kind}>`,
    {
      name: '/word/' + (kind === 'ftr' ? 'footer' : 'header') + '1.xml',
      contentType: 'application/xml',
    }
  );
  if (!part.ok) throw new Error(part.reason);
  return layoutHeaderFooterStory(part.part, width, measurer, 'test');
}

function spans(story: HeaderFooterStoryLayout) {
  return story.fragments.flatMap((block) =>
    block.kind === 'paragraph' ? block.lines.flatMap((line) => line.spans) : []
  );
}

describe('page-dependent header and footer lines', () => {
  test('reuse an unchanged line while all three page fields change', () => {
    for (const kind of ['hdr', 'ftr']) {
      const first = story(counters, fixed, kind).withPageContext({
        pageNumber: 21,
        pageCount: 38,
        sectionPageCount: 17,
      });
      const next = { pageNumber: 22, pageCount: 39, sectionPageCount: 18 };
      const fresh = story(counters, fixed, kind).withPageContext(next);
      const measured = measuredParagraphTestRecorder();
      try {
        const second = first.withPageContext(next);
        expect(measured.paragraphIds).toEqual([]);
        expect(second.fragments).toEqual(fresh.fragments);
        expect(second.flowHeight).toBe(fresh.flowHeight);
        expect(
          spans(second)
            .map((s) => s.text)
            .join('')
        ).toBe('Chapter\t22 of 39 / 18');
        expect(
          spans(first)
            .map((s) => s.text)
            .join('')
        ).toBe('Chapter\t21 of 38 / 17');
        expect(second.withPageContext(next)).toBe(second);
      } finally {
        measured.dispose();
      }
    }
  });

  test('different digit widths, heights, formats, and wrapping use fresh geometry', () => {
    const varying: TextMeasurer = {
      measure: (text, style) => fixed.measure(text, style) + (text === '28' ? 4 : 0),
      lineMetrics: (style, text) =>
        text === '29' ? { height: 20, baseline: 15 } : fixed.lineMetrics(style, text),
    };
    for (const width of [300, 55]) {
      const start = story(fields, varying, 'ftr', width);
      for (const context of [
        { pageNumber: 27, pageCount: 91 },
        { pageNumber: 28, pageCount: 91 },
        { pageNumber: 29, pageCount: 91 },
        { pageNumber: 29, pageCount: 91, format: 'lowerRoman' },
        { pageNumber: 100, pageCount: 123 },
        { pageNumber: 8, pageCount: 9 },
      ]) {
        const fresh = story(fields, varying, 'ftr', width).withPageContext(context);
        const projected = start.withPageContext(context);
        expect(projected.fragments).toEqual(fresh.fragments);
        expect(projected.flowHeight).toBe(fresh.flowHeight);
      }
    }
  });

  test('a number switch or an unrelated field with saved digits never becomes a plain page number', () => {
    for (const extra of [
      field('PAGE \\# "00"'),
      field('PAGE \\* ROMAN'),
      '<w:fldSimple w:instr="UNSUPPORTED"><w:r><w:t>12</w:t></w:r></w:fldSimple>',
      '<w:r><w:fldChar w:fldCharType="begin"/><w:instrText>REF missing</w:instrText><w:fldChar w:fldCharType="separate"/><w:t>12</w:t><w:fldChar w:fldCharType="end"/></w:r>',
    ]) {
      const content = fields + extra;
      const first = story(content).withPageContext({ pageNumber: 12, pageCount: 17 });
      const next = { pageNumber: 13, pageCount: 18 };
      const fresh = story(content).withPageContext(next);
      const measured = measuredParagraphTestRecorder();
      try {
        const second = first.withPageContext(next);
        expect(measured.paragraphIds.length).toBeGreaterThan(0);
        expect(second.fragments).toEqual(fresh.fragments);
      } finally {
        measured.dispose();
      }
    }
  });
});
