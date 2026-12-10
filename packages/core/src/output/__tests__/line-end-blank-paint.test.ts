// The spaces that end a line carry no highlight, shading, underline, or strikethrough on screen:
// layout publishes their advance, and screen paint clips the formatting before it.
import { GlobalRegistrator } from '@happy-dom/global-registrator';
if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();
import { expect, test } from 'bun:test';
import { readOoxmlPart } from '../../store/index.ts';
import { layoutSemanticDocument, linesOf, type TextMeasurer } from '../../layout/index.ts';
import { paintSemanticLayout } from '../semantic-paint.ts';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';

/** Every character is half an em wide, so a 12 pt word of four letters is 24 pt. */
const measurer: TextMeasurer = {
  measure: (text, style) => text.length * style.fontSizePt * 0.5,
  lineMetrics: (style) => ({ height: style.fontSizePt * 1.2, baseline: style.fontSizePt }),
};

function layout(
  text: string,
  widthPt: number,
  properties = '<w:highlight w:val="yellow"/><w:u w:val="single"/>'
) {
  const parsed = readOoxmlPart(
    `<w:document xmlns:w="${W}"><w:body><w:p><w:pPr><w:spacing w:before="0" w:after="0"/></w:pPr>` +
      `<w:r><w:rPr><w:sz w:val="24"/>${properties}</w:rPr>` +
      `<w:t xml:space="preserve">${text}</w:t></w:r></w:p>` +
      `<w:sectPr><w:pgSz w:w="${widthPt * 20}" w:h="16000"/>` +
      '<w:pgMar w:top="0" w:bottom="0" w:left="0" w:right="0"/></w:sectPr></w:body></w:document>',
    { name: '/word/document.xml', contentType: 'app/xml' }
  );
  if (!parsed.ok) throw new Error(parsed.reason);
  return layoutSemanticDocument(parsed.part, 1, { measurer });
}

function paintedLines(result: ReturnType<typeof layout>): HTMLElement[][] {
  const container = document.createElement('div');
  paintSemanticLayout(container, result, { scale: 2 });
  return [...container.querySelectorAll<HTMLElement>('.docx-line')].map((line) => [
    ...line.querySelectorAll<HTMLElement>('.layout-run-text'),
  ]);
}

test('layout publishes the advance of the space that ends a wrapped line', () => {
  // "aaaa bbbb " is 60 pt on a 66 pt line; "cccccccccc" wraps.
  const lines = linesOf(layout('aaaa bbbb cccccccccc', 66));
  expect(lines.length).toBe(2);
  const first = lines[0]!.spans;
  expect(first.at(-1)!.text).toBe('bbbb ');
  expect(first.at(-1)!.lineEndBlankPt).toBeCloseTo(6, 6);
  for (const span of first.slice(0, -1)) expect(span.lineEndBlankPt).toBeUndefined();
  for (const span of lines[1]!.spans) expect(span.lineEndBlankPt).toBeUndefined();
});

test('screen paint clips the formatting of a wrapped line before its final space', () => {
  const [first, second] = paintedLines(layout('aaaa bbbb cccccccccc', 66));
  // "bbbb" keeps 24 pt of its 30 pt box: 48 px at scale 2.
  expect(first!.at(-1)!.style.clipPath).toBe('inset(-1em calc(100% - 48px) -1em -1em)');
  for (const run of first!.slice(0, -1)) expect(run.style.clipPath).toBe('');
  for (const run of second!) expect(run.style.clipPath).toBe('');
});

test('spaces that end a paragraph paint no formatting, and inner spaces keep theirs', () => {
  const [line] = paintedLines(layout('mid   end   ', 400));
  // The inner spaces keep their formatting. "end" keeps 18 pt of its 24 pt box (36 px): its
  // underline is clipped there. The spaces after it lose fill and decoration; their only clip is
  // the vertical one that every space past the margin already has.
  expect(
    line!.map((run) => [run.textContent, run.style.clipPath, run.style.textDecorationLine])
  ).toEqual([
    ['mid ', '', 'underline'],
    [' ', '', 'underline'],
    [' ', '', 'underline'],
    ['end ', 'inset(-1em calc(100% - 36px) -1em -1em)', 'underline'],
    [' ', 'inset(-1em 0)', 'none'],
    [' ', 'inset(-1em 0)', 'none'],
  ]);
  for (const run of line!.slice(-2)) expect(run.style.backgroundColor).toBe('');
});

test('a highlight alone stops as a sized background, with no clip on the glyphs', () => {
  const [line] = paintedLines(layout('mid end ', 400, '<w:highlight w:val="yellow"/>'));
  const last = line!.at(-1)!;
  expect(last.textContent).toBe('end ');
  expect(last.style.clipPath).toBe('');
  expect(last.style.backgroundColor).toBe('');
  expect(last.style.backgroundSize).toBe('36px 100%');
  expect(last.style.backgroundRepeat).toBe('no-repeat');
  expect(line![0]!.style.backgroundColor).not.toBe('');
});
