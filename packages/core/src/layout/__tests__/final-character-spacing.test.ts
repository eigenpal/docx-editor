import { expect, test } from 'bun:test';
import { loadBody } from './float-over-table-harness.ts';
import { createFixedMeasurer, layoutSemanticDocument } from '../semantic-layout.ts';
import { linesOf } from '../semantic-records.ts';
import { caretAt, hitTestSemantic } from '../semantic-interaction.ts';

const run = (text: string, spacing = 20) =>
  `<w:r><w:rPr><w:spacing w:val="${spacing}"/><w:sz w:val="22"/></w:rPr><w:t xml:space="preserve">${text}</w:t></w:r>`;

function place(xml: string, width: number) {
  const part = loadBody(
    `<w:p>${xml}</w:p><w:sectPr><w:pgSz w:w="${(width + 50) * 20}" w:h="6000"/>` +
      '<w:pgMar w:left="500" w:right="500" w:top="500" w:bottom="500"/></w:sectPr>'
  );
  return layoutSemanticDocument(part, 0, {
    compatibilityMode: 15,
    measurer: createFixedMeasurer(6, 14),
  });
}

test('the last glyph fits when only the space after it crosses the margin', () => {
  // Five 6 pt glyphs and four 1 pt gaps need 34 pt.
  for (const xml of [
    run('aa bb'),
    run('aa ') + run('bb'),
    run('aa b') + run('b') + run(' '),
    run('aa bb '),
  ]) {
    const layout = place(xml, 34.25);
    const lines = linesOf(layout);
    expect(lines).toHaveLength(1);
    const line = lines[0]!;
    expect(
      line.spans
        .map((s) => s.text)
        .join('')
        .trimEnd()
    ).toBe('aa bb');
    expect(line.spans.every((s) => s.text.length > 0)).toBe(true);
    const end = caretAt(
      layout,
      { paragraphId: line.range.paragraphId, offset: 5 },
      createFixedMeasurer(6, 14)
    );
    expect(end?.lineId).toBe(line.id);
    expect(end!.x - line.spans[0]!.box.x).toBeCloseTo(34.25, 5);
    const hit = hitTestSemantic(layout, { x: end!.x - 0.1, y: end!.y + 1, pageIndex: 0 });
    expect(hit?.position).toEqual(end!.position);
    expect(linesOf(place(xml, 33.95))).toHaveLength(2);
  }
});

test('only the final positive gap can fit outside the paragraph', () => {
  expect(linesOf(place(run('aa bb'), 34))).toHaveLength(1);
  expect(linesOf(place(run('aa bb', 0), 29.95))).toHaveLength(2);
  expect(linesOf(place(run('aa bb', -10), 27.45))).toHaveLength(2);
  const fits = place(run('aa bb'), 40);
  const line = linesOf(fits)[0]!;
  expect(caretAt(fits, { paragraphId: line.range.paragraphId, offset: 5 })!.x).toBe(35);
  const wrapped = linesOf(place(run('aa bb') + run('cc'), 34.25));
  expect(
    wrapped[0]!.spans
      .map((s) => s.text)
      .join('')
      .trimEnd()
  ).toBe('aa');
});
