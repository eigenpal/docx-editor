// The line box of vertical ADVANCE fields (ECMA-376 Part 1, 17.16.5.2) before the text of a line.
//
// The fields are complex (`w:fldChar`, `CT_FldChar`, 17.16.18; `w:instrText`, `CT_Text`, 17.16.23)
// or simple (`w:fldSimple`, `CT_SimpleField`, 17.16.19). Line spacing is `w:spacing`
// (`CT_Spacing`, 17.3.1.33). The measurer gives a run of S points an S-point line box with an
// ascent of 0.8 S and a descent of 0.2 S, so every expected value follows by hand.

import { describe, expect, test } from 'bun:test';
import { readOoxmlPart, TreeDocumentStore, type OoxmlElement } from '@docx-editor.dev/core/store';
import { createLayoutSession } from '../layout-session.ts';
import { createParagraphLayoutCache } from '../layout-cache.ts';
import { createFixedMeasurer, layoutSemanticDocument } from '../semantic-layout.ts';
import { linesOf, type SemanticLayout } from '../semantic-records.ts';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const measurer = createFixedMeasurer(6, 11);
const SPACING = (line: number, rule = 'auto') =>
  `<w:spacing w:before="0" w:after="0" w:line="${line}" w:lineRule="${rule}"/>`;
const COMPRESSED = SPACING(192);

const size = (pt: number, more = '') => `<w:rPr>${more}<w:sz w:val="${pt * 2}"/></w:rPr>`;
const run = (text: string, pt: number, more = '') =>
  `<w:r>${size(pt, more)}<w:t xml:space="preserve">${text}</w:t></w:r>`;
const field = (code: string, pt: number, more = '') =>
  `<w:r>${size(pt, more)}<w:fldChar w:fldCharType="begin"/></w:r>` +
  `<w:r>${size(pt, more)}<w:instrText xml:space="preserve">ADVANCE ${code}</w:instrText></w:r>` +
  `<w:r>${size(pt, more)}<w:fldChar w:fldCharType="end"/></w:r>`;
const fields = (codes: readonly string[], pt: number) =>
  codes.map((code) => field(code, pt)).join('');
const para = (content: string, spacing: string, markPt = 14) =>
  `<w:p><w:pPr>${spacing}${size(markPt)}</w:pPr>${content}</w:p>`;

function load(body: string) {
  const result = readOoxmlPart(`<w:document xmlns:w="${W}"><w:body>${body}</w:body></w:document>`, {
    name: '/word/document.xml',
    contentType: 'app/xml',
  });
  if (!result.ok) throw new Error(result.reason);
  return result.part;
}

const lay = (body: string, compatibilityMode?: number): SemanticLayout =>
  layoutSemanticDocument(load(body), 1, {
    measurer,
    ...(compatibilityMode === undefined ? {} : { compatibilityMode }),
  });

/** Height, line baseline, and text baseline of the first line, rounded to hide float noise. */
function box(body: string, mode?: number) {
  const line = linesOf(lay(body, mode))[0]!;
  const text = line.spans.find((span) => span.text.trim())!;
  return [line.box.height, line.baseline, line.baseline - text.style.baselineShiftPt].map(
    (value) => Math.round(value * 1e4) / 1e4
  );
}

describe('successive vertical fields before the text of a line', () => {
  // [codes, field size, text size, natural height, natural depth]
  const cases: readonly (readonly [string[], number, number, number, number])[] = [
    [['\\d8'], 20, 10, 28, 12],
    [['\\d4', '\\d2', '\\d2'], 20, 10, 28, 12],
    // The text is larger, so it sets the depth and, at its moved place, shares the ascent.
    [['\\d4', '\\d2', '\\d2'], 10, 20, 20, 12],
    // The moves cancel. The deepest field still counts.
    [['\\d2', '\\d2', '\\u4'], 20, 10, 24, 8],
    [['\\d2', '\\d2', '\\u4'], 10, 20, 22, 6],
    [['\\u4', '\\d4'], 20, 10, 24, 4],
    [['\\u4'], 20, 10, 20, 0],
    [['\\u2', '\\u2'], 10, 20, 20, 0],
    [['\\d6', '\\u10'], 20, 10, 30, 10],
  ];

  test.each(cases)('%j, field %d pt, text %d pt', (codes, fieldPt, textPt, height, depth) => {
    const content = fields(codes, fieldPt) + run('Text', textPt);
    const drop = codes.reduce(
      (sum, code) => sum + (code[1] === 'd' ? 1 : -1) * Number(code.slice(2)),
      0
    );
    const natural = height - depth;
    for (const mode of [undefined, 14, 15]) {
      const band = mode === 15 ? Math.max(fieldPt, textPt) : textPt;
      expect(box(para(content, SPACING(240)), mode)).toEqual([height, natural, natural + drop]);
      expect(box(para(content, SPACING(360)), mode)).toEqual([
        height + band / 2,
        natural,
        natural + drop,
      ]);
      const compressed = Math.round((height - band / 5) * 1e4) / 1e4;
      const baseline = Math.round((height - band / 5 - 0.8 * depth) * 1e4) / 1e4;
      expect(box(para(content, COMPRESSED), mode)).toEqual([
        compressed,
        baseline,
        Math.round((baseline + drop) * 1e4) / 1e4,
      ]);
    }
  });

  test('the compressed boxes, stated in points', () => {
    const lowered = para(fields(['\\d4', '\\d2', '\\d2'], 20) + run('Text', 10), COMPRESSED);
    expect(box(lowered, 15)).toEqual([24, 14.4, 22.4]);
    expect(box(lowered, 14)).toEqual([26, 16.4, 24.4]);
    const cancelled = para(fields(['\\d2', '\\d2', '\\u4'], 20) + run('Text', 10), COMPRESSED);
    expect(box(cancelled, 15)).toEqual([20, 13.6, 13.6]);
    expect(box(cancelled, 14)).toEqual([22, 15.6, 15.6]);
  });

  test('the tallest of several text runs sets the band, and spaces do not', () => {
    const content = field('\\d8', 10) + run('a', 10) + run(' ', 60) + run('b', 20);
    // Ascent 8 from the field and from b (16 - 8); depth 4 + 8; b is the band.
    expect(box(para(content, COMPRESSED), 15)).toEqual([16, 6.4, 14.4]);
  });

  test('the paragraph mark does not size the line', () => {
    const content = fields(['\\d4', '\\d4'], 20) + run('Text', 10);
    for (const mode of [14, 15])
      expect(box(para(content, COMPRESSED, 60), mode)).toEqual(
        box(para(content, COMPRESSED, 6), mode)
      );
  });

  test('a simple field sizes the line as a complex field does', () => {
    const simple = `<w:fldSimple w:instr=" ADVANCE \\d 8 ">${run('x', 20)}</w:fldSimple>`;
    expect(box(para(simple + run('Text', 20), COMPRESSED), 15)).toEqual(
      box(para(field('\\d8', 20) + run('Text', 20), COMPRESSED), 15)
    );
  });

  test('an at-least minimum grows the natural box upward, and an exact height holds', () => {
    const content = fields(['\\d4', '\\d2', '\\d2'], 20) + run('Text', 10);
    for (const mode of [14, 15]) {
      expect(box(para(content, SPACING(200, 'atLeast')), mode)).toEqual([28, 16, 24]);
      expect(box(para(content, SPACING(800, 'atLeast')), mode)).toEqual([40, 28, 36]);
      expect(box(para(content, SPACING(600, 'exact')), mode)).toEqual([30, 24, 32]);
    }
  });

  test('only the line that the fields open changes', () => {
    const words = 'alpha beta gamma delta epsilon zeta eta theta iota kappa '.repeat(4);
    const body = para(fields(['\\d2', '\\d2', '\\u4'], 20) + run(words, 10), COMPRESSED);
    const [first, second] = linesOf(lay(body, 15));
    expect(first!.box.height).toBeCloseTo(20, 6);
    expect(second!.box.height).toBeCloseTo(8, 6);
    expect(second!.box.y - first!.box.y).toBeCloseTo(20, 6);
  });
});

describe('a lone zero move', () => {
  test('counts as the tallest run of an auto line in mode 15 only', () => {
    for (const code of ['\\d0', '\\u0', '\\d 0']) {
      const content = field(code, 20) + run('Text', 10);
      expect(box(para(content, SPACING(240)), 15)).toEqual([20, 18, 18]);
      expect(box(para(content, COMPRESSED), 15)).toEqual([16, 14.4, 14.4]);
      expect(box(para(content, COMPRESSED), 14)).toEqual([8, 6.4, 6.4]);
      for (const mode of [14, 15])
        expect(box(para(content, SPACING(240, 'atLeast')), mode)).toEqual([12, 10, 10]);
    }
  });

  test('changes nothing when the text is as tall, or for a horizontal zero', () => {
    const mixed = run('a', 10) + run('b', 20);
    const plain = box(para(mixed, COMPRESSED), 15);
    expect(box(para(field('\\d0', 20) + mixed, COMPRESSED), 15)).toEqual(plain);
    expect(box(para(field('\\r0', 40) + mixed, COMPRESSED), 15)).toEqual(plain);
    expect(box(para(field('\\y0', 40) + mixed, COMPRESSED), 15)).toEqual(plain);
  });
});

describe('lines outside the rule keep their box', () => {
  // Field ascent 16, moved 14 pt mark depth 2.8 + 8: 26.8 pt, and the multiple scales all of it.
  const scaled = [21.44, 12.8];

  test('a field after text, and fields that also move the pen', () => {
    for (const content of [
      run('a', 10) + field('\\d8', 20) + run('Text', 10),
      field('\\d4', 20) + run('a', 10) + field('\\d4', 20) + run('Text', 10),
      field('\\d8 \\r5', 20) + run('Text', 10),
      field('\\d8', 20) + field('\\r5', 20) + run('Text', 10),
    ]) {
      const [height, baseline] = box(para(content, COMPRESSED), 15);
      expect([height, baseline]).toEqual(scaled);
    }
  });

  test('a line that a manual break ends, and a line without text', () => {
    const br = `<w:r>${size(10)}<w:br/></w:r>`;
    const broken = lay(
      para(field('\\d8', 20) + run('Text', 10) + br + run('b', 10), COMPRESSED),
      15
    );
    // The moved break: 16 + (2 + 8), all of it scaled.
    expect(linesOf(broken)[0]!.box.height).toBeCloseTo(20.8, 6);
    const spaces = lay(para(field('\\d8', 20) + run('  ', 10), COMPRESSED), 15);
    expect(linesOf(spaces)[0]!.box.height).toBeCloseTo(21.44, 6);
  });

  test('a right-to-left paragraph, and a paragraph that centers its runs', () => {
    const content = field('\\d8', 20) + run('Text', 10);
    expect(box(para(content, `${COMPRESSED}<w:bidi/>`), 15).slice(0, 2)).toEqual(scaled);
    const centered = `${COMPRESSED}<w:textAlignment w:val="center"/>`;
    expect(box(para(content, centered), 15)).toEqual(box(para(content, centered), 14));
  });

  test('text with its own position or a script', () => {
    const raised = field('\\d8', 20) + run('Text', 10, '<w:position w:val="4"/>');
    expect(box(para(raised, COMPRESSED), 15).slice(0, 2)).toEqual(scaled);
    const script = field('\\d8', 20) + run('Text', 10, '<w:vertAlign w:val="superscript"/>');
    expect(box(para(script, COMPRESSED), 15).slice(0, 2)).toEqual(scaled);
  });
});

test('typing after cancelling fields lays out incrementally as a full layout does', () => {
  const store = new TreeDocumentStore(
    load(
      para(fields(['\\d2', '\\d2', '\\u4'], 20) + run('Text', 10), COMPRESSED) +
        para(run('Next', 10), COMPRESSED)
    )
  );
  const warmOptions = {
    measurer,
    compatibilityMode: 15,
    session: createLayoutSession(),
    cache: createParagraphLayoutCache(),
  };
  layoutSemanticDocument(store.part, 1, warmOptions);
  const target = (store.part.root.children[0] as OoxmlElement).children[0] as OoxmlElement;
  const typed = store.transact((tx) =>
    tx.apply({ op: 'insertText', paragraphId: target.id, offset: 5, text: 'x' })
  );
  expect(typed.ok).toBe(true);
  const shape = (layout: SemanticLayout) =>
    linesOf(layout).map((line) => [line.box, line.baseline, line.spans.map((span) => span.text)]);
  const warm = shape(layoutSemanticDocument(store.part, 2, warmOptions));
  expect(warm).toEqual(
    shape(layoutSemanticDocument(store.part, 2, { measurer, compatibilityMode: 15 }))
  );
  expect(linesOf(layoutSemanticDocument(store.part, 3, warmOptions))[0]!.box.height).toBeCloseTo(
    20,
    6
  );
});
