// The pagination mark beside a paragraph with `w:pageBreakBefore` (§17.3.1.23), `w:keepNext`
// (§17.3.1.15), or `w:keepLines` (§17.3.1.14), shown with the formatting marks (#2614).
import { GlobalRegistrator } from '@happy-dom/global-registrator';
if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();
import { expect, test } from 'bun:test';
import { readOoxmlPart } from '../../store/index.ts';
import { createFixedMeasurer, layoutSemanticDocument } from '../../layout/index.ts';
import { paintSemanticLayout } from '../semantic-paint.ts';
import { breakMarkStringsFromTranslate } from '../semantic-break-marks.ts';
import { PAGINATION_MARK_CLASS } from '../semantic-pagination-mark.ts';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const SECT =
  '<w:sectPr><w:pgSz w:w="6000" w:h="6000"/>' +
  '<w:pgMar w:top="400" w:bottom="400" w:left="400" w:right="400"/></w:sectPr>';

function paint(body: string, options: Parameters<typeof paintSemanticLayout>[2] = {}) {
  const result = readOoxmlPart(
    `<w:document xmlns:w="${W}"><w:body>${body}${SECT}</w:body></w:document>`,
    { name: '/word/document.xml', contentType: 'app/xml' }
  );
  if (!result.ok) throw new Error(result.reason);
  const layout = layoutSemanticDocument(result.part, 0, { measurer: createFixedMeasurer(6, 14) });
  const container = document.createElement('div');
  paintSemanticLayout(container, layout, { scale: 1, showParagraphMarks: true, ...options });
  return { layout, container };
}

const marks = (container: HTMLElement) =>
  [...container.querySelectorAll<HTMLElement>(`.${PAGINATION_MARK_CLASS}`)].map((mark) => ({
    text: mark.closest('.docx-line')?.textContent?.replace(/[¶]/g, ''),
    name: mark.getAttribute('aria-label'),
  }));

const p = (text: string, pPr = '') =>
  `<w:p>${pPr ? `<w:pPr>${pPr}</w:pPr>` : ''}<w:r><w:t>${text}</w:t></w:r></w:p>`;

test('a paragraph with a pagination property shows a named mark beside its first line', () => {
  const { container } = paint(
    p('plain') +
      p('broken', '<w:pageBreakBefore/>') +
      p('kept', '<w:keepNext/><w:keepLines/>') +
      p('off', '<w:keepNext w:val="0"/>')
  );
  expect(marks(container)).toEqual([
    { text: 'broken', name: 'Page break before' },
    { text: 'kept', name: 'Keep with next, Keep lines together' },
  ]);
  const mark = container.querySelector<HTMLElement>(`.${PAGINATION_MARK_CLASS}`)!;
  expect(mark.getAttribute('role')).toBe('img');
  expect(mark.getAttribute('contenteditable')).toBe('false');
  expect(mark.hasAttribute('data-docx-marker')).toBe(true);
  expect(mark.style.pointerEvents).toBe('none');
  expect(mark.textContent).toBe('');
  // In the margin, left of the line's column edge.
  expect(parseFloat(mark.style.left)).toBeLessThan(0);
});

test('the mark is hidden with the formatting marks', () => {
  expect(marks(paint(p('kept', '<w:keepNext/>'), { showParagraphMarks: false }).container)).toEqual(
    []
  );
});

test('a paragraph split over two pages shows the mark only on its first fragment', () => {
  const long = Array.from({ length: 300 }, (_, index) => `word${index}`).join(' ');
  const { layout, container } = paint(p(long, '<w:keepNext/>'));
  expect(layout.pages.length).toBeGreaterThan(1);
  expect(container.querySelectorAll(`.${PAGINATION_MARK_CLASS}`)).toHaveLength(1);
});

test('the accessible name uses the translated strings', () => {
  const strings = breakMarkStringsFromTranslate((key) =>
    key === 'formattingMarks.keepWithNext' ? 'Mit nächstem zusammenhalten' : key
  );
  expect(strings.keepWithNext).toBe('Mit nächstem zusammenhalten');
  expect(strings.pageBreakBefore).toBe('Page break before');
  const { container } = paint(p('kept', '<w:keepNext/>'), { breakMarkStrings: strings });
  expect(marks(container)).toEqual([{ text: 'kept', name: 'Mit nächstem zusammenhalten' }]);
});
