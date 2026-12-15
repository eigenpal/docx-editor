// Text with a shadow or glow effect (`w14:shadow`, `w14:glow`, extension children of `w:rPr`,
// CT_RPr, ECMA-376 Part 1 17.3.2.28) takes a taller line, so the effect has room above and
// below the glyphs. The on/off `w:shadow` (CT_OnOff, 17.3.2.31) leaves the line alone.
//
// An effect length reaches (font size / 72) ^ 0.7 of itself beyond the face box: a 4 pt blur adds 1.27 pt above and
// below 14 pt text, and 2.46 pt above and below 36 pt text. A shadow offset moves that room to
// the side the shadow points to. A glow reaches three quarters of its radius.

import { expect, test } from 'bun:test';
import { readOoxmlPart, type OoxmlPart } from '@docx-editor.dev/core/store';
import {
  buildStyleCascadeTable,
  layoutSemanticDocument,
  linesOf,
  type TextMeasurer,
} from '../index.ts';
import { everyStoryOrder } from '../document-order.ts';
import { buildNumberingIndex } from '../numbering-index.ts';
import { listMarkerExtents } from '../list-marker-geometry.ts';
import { resolveStoryListItems } from '../list-resolve.ts';
import { glyphSizeFactorOf, type ResolvedRunStyle } from '../run-style.ts';
import { paragraphRangeRects } from '../paragraph-range-rects.ts';
import { selectionRects } from '../selection-rects.ts';
import { hitTestPage } from '../semantic-hit-test.ts';
import { caretAt } from '../semantic-interaction.ts';
import { depthBelowGlyphs } from '../run-text-effect-extent.ts';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const W14 = 'http://schemas.microsoft.com/office/word/2010/wordml';
const NS = `xmlns:w="${W}" xmlns:w14="${W14}"`;

/** Size-aware metrics: line height 1.15em, baseline 0.9em, script text at its glyph size. */
const size = (style: ResolvedRunStyle) => style.fontSizePt * glyphSizeFactorOf(style);
const measurer: TextMeasurer = {
  measure: (text, style) => text.length * size(style) * 0.5,
  lineMetrics: (style) => ({ height: size(style) * 1.15, baseline: size(style) * 0.9 }),
};

function part(name: string, xml: string): OoxmlPart {
  const result = readOoxmlPart(xml, { name, contentType: 'app/xml' });
  if (!result.ok) throw new Error(result.reason);
  return result.part;
}
const body = (content: string) =>
  part('/word/document.xml', `<w:document ${NS}><w:body>${content}</w:body></w:document>`);

const PT = 12700;
const DEGREE = 60000;
/** A `w14:shadow` with lengths in points and its direction in degrees, clockwise from the right. */
const shadow = (blurPt: number, distancePt = 0, degrees = 0, more = '') =>
  `<w14:shadow w14:blurRad="${blurPt * PT}" w14:dist="${distancePt * PT}" ` +
  `w14:dir="${degrees * DEGREE}" w14:sx="100000" w14:sy="100000" w14:kx="0" w14:ky="0" ` +
  `w14:algn="tl"${more}><w14:srgbClr w14:val="000000"/></w14:shadow>`;
const glow = (radiusPt: number) =>
  `<w14:glow w14:rad="${radiusPt * PT}"><w14:srgbClr w14:val="FF0000"/></w14:glow>`;

const STYLES =
  '<w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:rPr><w:sz w:val="28"/></w:rPr></w:style>' +
  `<w:style w:type="paragraph" w:styleId="Shadowed"><w:basedOn w:val="Normal"/><w:rPr>${shadow(8)}</w:rPr></w:style>` +
  `<w:style w:type="character" w:styleId="Lit"><w:rPr>${shadow(4)}</w:rPr></w:style>`;
const styles = buildStyleCascadeTable(
  part('/word/styles.xml', `<w:styles ${NS}>${STYLES}</w:styles>`).root
);

const spacing = (line = 240, rule = 'auto') =>
  `<w:spacing w:before="0" w:after="0" w:line="${line}" w:lineRule="${rule}"/>`;
const paragraph = (content: string, pPr = spacing()) =>
  `<w:p><w:pPr>${pPr}</w:pPr>${content}</w:p>`;
const run = (text: string, rPr = '', halfPoints = 28) =>
  `<w:r><w:rPr><w:sz w:val="${halfPoints}"/>${rPr}</w:rPr><w:t xml:space="preserve">${text}</w:t></w:r>`;

function lines(content: string) {
  return linesOf(layoutSemanticDocument(body(content), 1, { measurer, styleCascade: styles }));
}
const firstLine = (content: string) => lines(content)[0]!;

/** How far one point of effect length reaches at a font size. */
const reach = (sizePt: number) => Math.pow(sizePt / 72, 0.7);
// 14pt text: 12.6 above the baseline, 3.5 below it.
const PLAIN = { baseline: 14 * 0.9, height: 14 * 1.15 };

test('a blurred shadow grows the line above and below the text by the same amount', () => {
  const line = firstLine(paragraph(run('Text', shadow(4))));
  expect(reach(14) * 4).toBeCloseTo(1.271, 3);
  expect(line.baseline).toBeCloseTo(PLAIN.baseline + reach(14) * 4, 5);
  expect(line.box.height).toBeCloseTo(PLAIN.height + 2 * reach(14) * 4, 5);
});

test('the same shadow reaches further at a larger font size', () => {
  const line = firstLine(paragraph(run('Text', shadow(4), 72)));
  expect(reach(36) * 4).toBeCloseTo(2.462, 3);
  expect(line.baseline).toBeCloseTo(36 * 0.9 + reach(36) * 4, 5);
  expect(line.box.height).toBeCloseTo(36 * 1.15 + 2 * reach(36) * 4, 5);
});

test('a shadow that points down grows the line below the text only', () => {
  const line = firstLine(paragraph(run('Text', shadow(0, 3, 90))));
  expect(line.baseline).toBeCloseTo(PLAIN.baseline, 5);
  expect(line.box.height).toBeCloseTo(PLAIN.height + reach(14) * 3, 5);
});

test('a shadow that points up grows the line above the text only', () => {
  const line = firstLine(paragraph(run('Text', shadow(0, 3, 270))));
  expect(line.baseline).toBeCloseTo(PLAIN.baseline + reach(14) * 3, 5);
  expect(line.box.height).toBeCloseTo(PLAIN.height + reach(14) * 3, 5);
});

test('an offset moves the blur room to the side the shadow points to', () => {
  // 4pt blur, 3pt offset at 45 degrees: 4 - 2.12 above, 4 + 2.12 below.
  const down = 3 * Math.SQRT1_2;
  const line = firstLine(paragraph(run('Text', shadow(4, 3, 45))));
  expect(line.baseline).toBeCloseTo(PLAIN.baseline + reach(14) * (4 - down), 5);
  expect(line.box.height).toBeCloseTo(PLAIN.height + reach(14) * 8, 5);
  // An offset larger than the blur leaves no room above.
  const far = firstLine(paragraph(run('Text', shadow(4, 6, 45))));
  expect(far.baseline).toBeCloseTo(PLAIN.baseline, 5);
  expect(far.box.height).toBeCloseTo(PLAIN.height + reach(14) * (4 + 6 * Math.SQRT1_2), 5);
});

test('a shadow that points sideways adds no height for its offset', () => {
  for (const degrees of [0, 180]) {
    const line = firstLine(paragraph(run('Text', shadow(0, 6, degrees))));
    expect(line.baseline).toBe(PLAIN.baseline);
    expect(line.box.height).toBe(PLAIN.height);
  }
});

test('a line break alone on its line takes the effect room of its run', () => {
  const breakOf = (rPr: string) => `<w:r><w:rPr><w:sz w:val="28"/>${rPr}</w:rPr><w:br/></w:r>`;
  const [first, second, third] = lines(
    paragraph(run('Text') + breakOf(shadow(8)) + breakOf(shadow(8)) + run('More'))
  );
  // After text the break adds nothing; on a line of its own it sizes the line.
  expect(first!.box.height).toBeCloseTo(PLAIN.height, 5);
  expect(second!.box.height).toBeCloseTo(PLAIN.height + 2 * reach(14) * 8, 5);
  expect(third!.box.height).toBeCloseTo(PLAIN.height, 5);
});

test('one shadowed run grows its own line only', () => {
  const [first, second] = lines(
    paragraph(run('Plain ') + run('lit', shadow(8)) + '<w:r><w:br/></w:r>' + run('More'))
  );
  expect(first!.box.height).toBeCloseTo(PLAIN.height + 2 * reach(14) * 8, 5);
  expect(second!.box.height).toBeCloseTo(PLAIN.height, 5);
});

test('a small shadowed run inside larger text grows the line only past the larger text', () => {
  // 10pt text with an 8pt blur stays inside the 24pt box.
  const inside = firstLine(paragraph(run('Large ', '', 48) + run('lit', shadow(8), 20)));
  expect(inside.baseline).toBeCloseTo(24 * 0.9, 5);
  expect(inside.box.height).toBeCloseTo(24 * 1.15, 5);
  // A 24pt blur reaches below the 24pt descent, but not above its ascent.
  const below = firstLine(paragraph(run('Large ', '', 48) + run('lit', shadow(24), 20)));
  expect(below.baseline).toBeCloseTo(24 * 0.9, 5);
  expect(below.box.height).toBeCloseTo(24 * 0.9 + 10 * 0.25 + reach(10) * 24, 5);
});

test('a superscript run takes the reach of its full font size', () => {
  const script = '<w:vertAlign w:val="superscript"/>';
  const line = firstLine(paragraph(run('Text') + run('1', script + shadow(8))));
  expect(line.baseline).toBeCloseTo(PLAIN.baseline + reach(14) * 8, 5);
  expect(line.box.height).toBeCloseTo(PLAIN.height + 2 * reach(14) * 8, 5);
});

test('a raised run moves its effect room with it', () => {
  // Raised 6pt: the room above adds to the raise, and the room below stays inside the line.
  const line = firstLine(
    paragraph(run('Text') + run('up', '<w:position w:val="12"/>' + shadow(8)))
  );
  expect(line.baseline).toBeCloseTo(PLAIN.baseline + 6 + reach(14) * 8, 5);
  expect(line.box.height).toBeCloseTo(PLAIN.height + 6 + reach(14) * 8, 5);
});

test('line spacing applies to the grown line box', () => {
  const grown = PLAIN.height + 2 * reach(14) * 4;
  // An auto multiple scales it.
  expect(firstLine(paragraph(run('Text', shadow(4)), spacing(360))).box.height).toBeCloseTo(
    grown * 1.5,
    5
  );
  // An atLeast floor below it does nothing, and a floor above it wins.
  expect(
    firstLine(paragraph(run('Text', shadow(4)), spacing(240, 'atLeast'))).box.height
  ).toBeCloseTo(grown, 5);
  expect(
    firstLine(paragraph(run('Text', shadow(4)), spacing(600, 'atLeast'))).box.height
  ).toBeCloseTo(30, 5);
});

test('an exact line keeps its height and its baseline', () => {
  const plain = firstLine(paragraph(run('Text'), spacing(400, 'exact')));
  const lit = firstLine(paragraph(run('Text', shadow(8, 3, 45)), spacing(400, 'exact')));
  expect(lit.box.height).toBe(plain.box.height);
  expect(lit.baseline).toBeCloseTo(plain.baseline, 5);
});

test('a glow reaches three quarters of its radius above and below', () => {
  const line = firstLine(paragraph(run('Text', glow(8))));
  expect(line.baseline).toBeCloseTo(PLAIN.baseline + reach(14) * 6, 5);
  expect(line.box.height).toBeCloseTo(PLAIN.height + 2 * reach(14) * 6, 5);
});

test('a shadow and a glow on one run add their room', () => {
  const line = firstLine(paragraph(run('Text', glow(4) + shadow(0, 6, 90))));
  expect(line.baseline).toBeCloseTo(PLAIN.baseline + reach(14) * 3, 5);
  expect(line.box.height).toBeCloseTo(PLAIN.height + reach(14) * (3 + 3 + 6), 5);
});

test('a paragraph style and a character style give their runs the effect', () => {
  const styled = (id: string) => `<w:pStyle w:val="${id}"/>${spacing()}`;
  const fromParagraph = firstLine(paragraph(run('Text'), styled('Shadowed')));
  expect(fromParagraph.box.height).toBeCloseTo(PLAIN.height + 2 * reach(14) * 8, 5);
  const fromCharacter = firstLine(paragraph(run('Text', '<w:rStyle w:val="Lit"/>')));
  expect(fromCharacter.box.height).toBeCloseTo(PLAIN.height + 2 * reach(14) * 4, 5);
  // The character style is the higher level: its 4pt shadow replaces the paragraph style's 8pt.
  const both = firstLine(paragraph(run('Text', '<w:rStyle w:val="Lit"/>'), styled('Shadowed')));
  expect(both.box.height).toBeCloseTo(PLAIN.height + 2 * reach(14) * 4, 5);
});

test('a direct shadow without blur and offset removes the shadow of the style', () => {
  const styled = `<w:pStyle w:val="Shadowed"/>${spacing()}`;
  const line = firstLine(paragraph(run('Text', shadow(0)), styled));
  expect(line.baseline).toBe(PLAIN.baseline);
  expect(line.box.height).toBe(PLAIN.height);
});

test('an empty paragraph takes the effect room of its paragraph mark', () => {
  const mark = `${spacing()}<w:rPr><w:sz w:val="28"/>${shadow(8)}</w:rPr>`;
  expect(firstLine(`<w:p><w:pPr>${mark}</w:pPr></w:p>`).box.height).toBeCloseTo(
    PLAIN.height + 2 * reach(14) * 8,
    5
  );
  // Under text the mark sets no height, with or without an effect.
  const line = firstLine(`<w:p><w:pPr>${mark}</w:pPr>${run('Text')}</w:p>`);
  expect(line.box.height).toBeCloseTo(PLAIN.height, 5);
});

test('a shadowed run in a table cell grows its line the same way', () => {
  const cell =
    '<w:tbl><w:tblGrid><w:gridCol w:w="4000"/></w:tblGrid><w:tr><w:tc>' +
    paragraph(run('Text', shadow(4))) +
    '</w:tc></w:tr></w:tbl>';
  const line = firstLine(cell);
  expect(line.baseline).toBeCloseTo(PLAIN.baseline + reach(14) * 4, 5);
  expect(line.box.height).toBeCloseTo(PLAIN.height + 2 * reach(14) * 4, 5);
});

/** The first line of a one-item list: the label's run properties, then the item's content. */
function listLine(labelRPr: string, content: string) {
  const numbering = part(
    '/word/numbering.xml',
    `<w:numbering ${NS}><w:abstractNum w:abstractNumId="1"><w:lvl w:ilvl="0">
      <w:start w:val="1"/><w:numFmt w:val="decimal"/><w:lvlText w:val="%1."/><w:lvlJc w:val="left"/>
      <w:pPr><w:ind w:left="720" w:hanging="360"/></w:pPr>
      <w:rPr>${labelRPr}</w:rPr></w:lvl></w:abstractNum>
      <w:num w:numId="1"><w:abstractNumId w:val="1"/></w:num></w:numbering>`
  );
  const numPr = '<w:numPr><w:ilvl w:val="0"/><w:numId w:val="1"/></w:numPr>';
  const document = body(paragraph(content, numPr + spacing()));
  const numberingIndex = buildNumberingIndex(numbering.root);
  const story = document.root.children.find((child) => child.localName === 'body')!;
  const items = resolveStoryListItems(
    story.children.filter((child) => child.kind === 'paragraph'),
    numberingIndex,
    undefined
  );
  const [line] = linesOf(
    layoutSemanticDocument(document, 1, { measurer, styleCascade: styles, numberingIndex })
  );
  return { line: line!, item: [...items.values()][0]! };
}

test('a shadowed list label raises the line above the text only', () => {
  const { line, item } = listLine(`<w:sz w:val="28"/>${shadow(8)}`, run('Item'));
  expect(listMarkerExtents(item, measurer).ascent).toBeCloseTo(PLAIN.baseline + reach(14) * 8, 5);
  expect(line.baseline).toBeCloseTo(PLAIN.baseline + reach(14) * 8, 5);
  expect(line.box.height).toBeCloseTo(PLAIN.height + reach(14) * 8, 5);
  // The room of the label is space above the glyphs of the label and of the text.
  expect(line.leading).toBeCloseTo(reach(14) * 8, 5);
  expect(line.effectDepth).toBeUndefined();
});

test('a taller plain list label takes up the room above shadowed text', () => {
  // A 48pt label stands 43.2pt above the baseline: more than the 14pt text with its room.
  const plain = listLine('<w:sz w:val="96"/>', run('Item')).line;
  const lit = listLine('<w:sz w:val="96"/>', run('Item', shadow(8))).line;
  expect(lit.baseline).toBeCloseTo(plain.baseline, 5);
  expect(lit.leading).toBe(plain.leading);
  expect(lit.effectDepth).toBeCloseTo(reach(14) * 8, 5);
  // A 15pt label takes up 0.9pt of the 2.54pt room.
  const near = listLine('<w:sz w:val="30"/>', run('Item', shadow(8))).line;
  expect(near.baseline).toBeCloseTo(PLAIN.baseline + reach(14) * 8, 5);
  expect(near.leading).toBeCloseTo(PLAIN.baseline + reach(14) * 8 - 15 * 0.9, 5);
  // A taller label with its own shadow: the room of the label is the space above the glyphs.
  const both = listLine(`<w:sz w:val="96"/>${shadow(8)}`, run('Item', shadow(8))).line;
  expect(both.baseline).toBeCloseTo(48 * 0.9 + reach(48) * 8, 5);
  expect(both.leading).toBeCloseTo(reach(48) * 8, 5);
});

test('a superscript run with a shadow leaves the glyph band between its rooms', () => {
  const script = '<w:vertAlign w:val="superscript"/>';
  const content = paragraph(run('Text') + run('1', script + shadow(8)));
  const layout = layoutSemanticDocument(body(content), 1, { measurer, styleCascade: styles });
  const [line] = linesOf(layout);
  expect(line!.leading).toBeCloseTo(reach(14) * 8, 5);
  expect(line!.effectDepth).toBeCloseTo(reach(14) * 8, 5);
  expect(line!.leading + PLAIN.height + line!.effectDepth!).toBeCloseTo(line!.box.height, 5);
  // The caret in the plain text stands on the glyphs, below the room above them.
  const paragraphId = line!.spans[0]!.range.paragraphId;
  const caret = caretAt(layout, { paragraphId, offset: 2 }, measurer)!;
  expect(caret.y).toBeCloseTo(line!.box.y + reach(14) * 8, 5);
  expect(caret.height).toBeCloseTo(PLAIN.height, 5);
  // A plain superscript of the same size publishes no room.
  const plain = firstLine(paragraph(run('Text') + run('1', script)));
  expect(plain.leading).toBe(0);
  expect(plain.effectDepth).toBeUndefined();
});

test('a line that holds only a shadowed line break publishes its rooms', () => {
  const breakOf = (rPr: string) => `<w:r><w:rPr><w:sz w:val="28"/>${rPr}</w:rPr><w:br/></w:r>`;
  const [first, second] = lines(paragraph(breakOf(shadow(8, 3, 45)) + run('More')));
  const above = reach(14) * (8 - 3 * Math.SQRT1_2);
  const below = reach(14) * (8 + 3 * Math.SQRT1_2);
  expect(first!.box.height).toBeCloseTo(PLAIN.height + above + below, 5);
  expect(first!.leading).toBeCloseTo(above, 5);
  expect(first!.effectDepth).toBeCloseTo(below, 5);
  expect(second!.leading).toBe(0);
  expect(second!.effectDepth).toBeUndefined();
});

test('line spacing below single fits the rooms inside the smaller line', () => {
  // 11/12 of the grown box: the rooms shrink, so the glyph band keeps the height of the text.
  const content = paragraph(run('Text', shadow(8)), spacing(220));
  const layout = layoutSemanticDocument(body(content), 1, { measurer, styleCascade: styles });
  const [line] = linesOf(layout);
  expect(line!.box.height).toBeCloseTo(((PLAIN.height + 2 * reach(14) * 8) * 220) / 240, 5);
  expect(line!.effectRise ?? 0).toBeLessThanOrEqual(line!.leading + 1e-9);
  const band = line!.box.height - line!.leading - depthBelowGlyphs(line!);
  expect(band).toBeCloseTo(PLAIN.height, 5);
  const paragraphId = line!.spans[0]!.range.paragraphId;
  const caret = caretAt(layout, { paragraphId, offset: 2 }, measurer)!;
  expect(caret.height).toBeCloseTo(PLAIN.height, 5);
});

test('an exact line that keeps its natural baseline stands on the glyphs, not on the room', () => {
  // Legacy `w:noExtraLineSpacing` keeps the natural baseline inside an exact box.
  const legacy = { ...styles, preserveExactLineBaseline: true as const };
  const lineOf = (content: string) =>
    linesOf(layoutSemanticDocument(body(content), 1, { measurer, styleCascade: legacy }))[0]!;
  const plain = lineOf(paragraph(run('Text'), spacing(400, 'exact')));
  const lit = lineOf(paragraph(run('Text', shadow(8)), spacing(400, 'exact')));
  expect(lit.box.height).toBe(plain.box.height);
  expect(lit.baseline).toBeCloseTo(plain.baseline, 5);
  expect(lit.leading).toBeCloseTo(plain.leading, 5);
  expect(lit.effectRise).toBeUndefined();
  expect(lit.effectDepth).toBeUndefined();
});

test('a click in the room below shadowed text places the caret on that line', () => {
  const layout = layoutSemanticDocument(
    body(paragraph(run('Plain shadowed', shadow(8))) + paragraph(run('Next'))),
    1,
    { measurer, styleCascade: styles }
  );
  const [first] = linesOf(layout);
  const paragraphId = first!.spans[0]!.range.paragraphId;
  for (const y of [1, first!.leading + 5, first!.box.height - 1]) {
    const hit = hitTestPage(layout, 0, { x: first!.spans[0]!.box.x + 15, y: first!.box.y + y });
    expect(hit?.position.paragraphId).toBe(paragraphId);
  }
});

test('the room above the text counts as space above the glyph bands', () => {
  // Paint places the glyph bands below the leading, so the text stands on the baseline.
  const lit = firstLine(paragraph(run('Plain ') + run('shadowed', shadow(8, 3, 45))));
  const above = reach(14) * (8 - 3 * Math.SQRT1_2);
  expect(lit.leading).toBeCloseTo(above, 5);
  for (const span of lit.spans) {
    expect(span.box.height).toBeCloseTo(PLAIN.height, 5);
    expect(span.box.height + lit.leading).toBeLessThanOrEqual(lit.box.height + 1e-9);
  }
  // A shadow that points down takes no room above, and plain text has none.
  expect(firstLine(paragraph(run('Text', shadow(0, 3, 90)))).leading).toBe(0);
  expect(firstLine(paragraph(run('Text'))).leading).toBe(0);
  // Larger plain text sets the baseline: the small shadowed run raised nothing.
  expect(firstLine(paragraph(run('Large ', '', 48) + run('lit', shadow(8), 20))).leading).toBe(0);
  // A shadowed run that is taller than the plain text raises the line by its own room only.
  const mixed = firstLine(paragraph(run('small ', '', 20) + run('Lit', shadow(4))));
  expect(mixed.leading).toBeCloseTo(reach(14) * 4, 5);
  // The second line of a wrapped paragraph without shadowed text has no leading.
  const [first, second] = lines(
    paragraph(run('lit', shadow(8)) + '<w:r><w:br/></w:r>' + run('More'))
  );
  expect(first!.leading).toBeCloseTo(reach(14) * 8, 5);
  expect(second!.leading).toBe(0);
});

test('the caret keeps the height of the text and stands on the glyphs', () => {
  // Plain text, the shadowed run, and plain text after it, on one line.
  const content = (effect: string) =>
    paragraph(run('Plain ') + run('shadowed', effect) + run(' words'));
  const layoutOf = (effect: string) =>
    layoutSemanticDocument(body(content(effect)), 1, { measurer, styleCascade: styles });
  const plain = layoutOf('');
  const lit = layoutOf(shadow(8, 3, 45));
  const [plainLine] = linesOf(plain);
  const [litLine] = linesOf(lit);
  const above = reach(14) * (8 - 3 * Math.SQRT1_2);
  expect(litLine!.baseline).toBeCloseTo(plainLine!.baseline + above, 5);
  const paragraphId = litLine!.spans[0]!.range.paragraphId;
  for (const offset of [2, 9, 16]) {
    const expected = caretAt(plain, { paragraphId, offset }, measurer)!;
    const caret = caretAt(lit, { paragraphId, offset }, measurer)!;
    expect(caret.lineId).toBe(litLine!.id);
    expect(caret.x).toBeCloseTo(expected.x, 5);
    // The face box of the 14pt text, not the taller line.
    expect(caret.height).toBeCloseTo(PLAIN.height, 5);
    // The same distance from the baseline: lower in the taller line by the room above.
    expect(caret.y - litLine!.box.y).toBeCloseTo(expected.y - plainLine!.box.y + above, 5);
  }
});

test('a selection covers the whole taller line', () => {
  const lit = layoutSemanticDocument(
    body(paragraph(run('Plain ') + run('shadowed', shadow(8)) + run(' words'))),
    1,
    { measurer, styleCascade: styles }
  );
  const [line] = linesOf(lit);
  const paragraphId = line!.spans[0]!.range.paragraphId;
  const rects = selectionRects(
    lit,
    { anchor: { paragraphId, offset: 2 }, head: { paragraphId, offset: 16 } },
    everyStoryOrder(lit),
    measurer
  );
  expect(rects.length).toBeGreaterThan(0);
  for (const rect of rects) {
    expect(rect.y).toBeCloseTo(line!.box.y, 5);
    expect(rect.height).toBeCloseTo(line!.box.height, 5);
  }
});

test('the room below the text is published as the effect depth of the line', () => {
  const lit = firstLine(paragraph(run('Plain ') + run('shadowed', shadow(8, 3, 45))));
  const below = reach(14) * (8 + 3 * Math.SQRT1_2);
  expect(lit.effectDepth).toBeCloseTo(below, 5);
  // Leading, glyph band and effect depth fill the line box.
  expect(lit.leading + PLAIN.height + lit.effectDepth!).toBeCloseTo(lit.box.height, 5);
  expect(lit.trailingSpacing).toBe(0);
  // Double spacing puts its own depth below the effect room.
  const spaced = firstLine(paragraph(run('Text', shadow(8)), spacing(480)));
  expect(spaced.effectDepth).toBeCloseTo(reach(14) * 8, 5);
  expect(spaced.leading + PLAIN.height + spaced.effectDepth! + spaced.trailingSpacing!).toBeCloseTo(
    spaced.box.height,
    5
  );
  // No room below: a shadow that points up, plain text, an exact pitch, deeper plain text.
  expect(firstLine(paragraph(run('Text', shadow(0, 3, 270)))).effectDepth).toBeUndefined();
  expect(firstLine(paragraph(run('Text'))).effectDepth).toBeUndefined();
  expect(
    firstLine(paragraph(run('Text', shadow(8)), spacing(400, 'exact'))).effectDepth
  ).toBeUndefined();
  expect(
    firstLine(paragraph(run('Large ', '', 96) + run('lit', shadow(4), 20))).effectDepth
  ).toBeUndefined();
});

test('the caret in an empty paragraph with a shadowed mark has the height of the text', () => {
  const mark = `${spacing()}<w:rPr><w:sz w:val="28"/>${shadow(8, 3, 45)}</w:rPr>`;
  const layout = layoutSemanticDocument(body(`<w:p><w:pPr>${mark}</w:pPr></w:p>`), 1, {
    measurer,
    styleCascade: styles,
  });
  const [line] = linesOf(layout);
  const above = reach(14) * (8 - 3 * Math.SQRT1_2);
  const below = reach(14) * (8 + 3 * Math.SQRT1_2);
  expect(line!.box.height).toBeCloseTo(PLAIN.height + above + below, 5);
  expect(line!.leading).toBeCloseTo(above, 5);
  expect(line!.effectDepth).toBeCloseTo(below, 5);
  // The caret stands where the first typed character goes: below the room above the text.
  const caret = caretAt(layout, { paragraphId: line!.range.paragraphId, offset: 0 }, measurer)!;
  expect(caret.y).toBeCloseTo(line!.box.y + above, 5);
  expect(caret.height).toBeCloseTo(PLAIN.height, 5);
  // Typed text keeps the baseline of the empty line.
  const typed = firstLine(`<w:p><w:pPr>${mark}</w:pPr>${run('a', shadow(8, 3, 45))}</w:p>`);
  expect(typed.baseline).toBeCloseTo(line!.baseline, 5);
  expect(typed.box.height).toBeCloseTo(line!.box.height, 5);
});

test('the band of a marked range on a shadowed line has the height of the text', () => {
  const layout = layoutSemanticDocument(
    body(paragraph(run('Plain ') + run('shadowed', shadow(8, 3, 45)) + run(' words'))),
    1,
    { measurer, styleCascade: styles }
  );
  const [line] = linesOf(layout);
  const paragraphId = line!.spans[0]!.range.paragraphId;
  const rects = paragraphRangeRects(
    layout,
    new Map([[paragraphId, [{ key: 1, start: 2, end: 16 }]]]),
    undefined,
    measurer
  );
  expect(rects.length).toBeGreaterThan(0);
  for (const rect of rects) {
    expect(rect.y).toBeCloseTo(line!.box.y + line!.leading, 5);
    expect(rect.height).toBeCloseTo(PLAIN.height, 5);
  }
});

test('a direction of more than a full turn counts from the start again', () => {
  // 450 degrees points down, as 90 degrees does.
  const line = firstLine(paragraph(run('Text', shadow(0, 3, 450))));
  expect(line.baseline).toBeCloseTo(PLAIN.baseline, 5);
  expect(line.box.height).toBeCloseTo(PLAIN.height + reach(14) * 3, 5);
  // More digits than any direction has: no effect.
  unchanged(
    paragraph(run('Text', '<w14:shadow w14:blurRad="50800" w14:dir="123456789" w14:sy="100000"/>'))
  );
});

// --- Controls: the plain line stays. ---

const unchanged = (content: string) => {
  const line = firstLine(content);
  expect(line.baseline).toBe(PLAIN.baseline);
  expect(line.box.height).toBe(PLAIN.height);
};

test('the on/off shadow, outline, emboss and imprint properties leave the line alone', () => {
  for (const name of ['shadow', 'outline', 'emboss', 'imprint']) {
    unchanged(paragraph(run('Text', `<w:${name}/>`)));
  }
});

test('a shadow without blur and offset leaves the line alone', () => {
  unchanged(paragraph(run('Text', shadow(0))));
  // The form that turns the effect off: no size at all.
  unchanged(
    paragraph(
      run(
        'Text',
        '<w14:shadow w14:blurRad="0" w14:dist="0" w14:dir="0" w14:sx="0" w14:sy="0" w14:kx="0" w14:ky="0" w14:algn="none"/>'
      )
    )
  );
});

test('a shadowed space or tab between plain words leaves the line alone', () => {
  unchanged(paragraph(run('Plain') + run(' ', shadow(8)) + run('words')));
  unchanged(
    paragraph(run('Plain') + `<w:r><w:rPr>${shadow(8)}</w:rPr><w:tab/></w:r>` + run('words'))
  );
});

test('hidden shadowed text leaves the line alone', () => {
  unchanged(paragraph(run('Text') + run('gone', '<w:vanish/>' + shadow(8))));
});

test('a scaled or skewed shadow keeps the plain line', () => {
  const scaled = shadow(4).replace('w14:sy="100000"', 'w14:sy="150000"');
  const skewed = shadow(4).replace('w14:ky="0"', 'w14:ky="600000"');
  unchanged(paragraph(run('Text', scaled)));
  unchanged(paragraph(run('Text', skewed)));
});

test('only the extension namespace sets an effect', () => {
  // The same attributes on the `w:` on/off property, and unqualified attributes, set nothing.
  unchanged(paragraph(run('Text', '<w:shadow w:blurRad="50800" w14:blurRad="50800"/>')));
  unchanged(
    paragraph(
      run('Text', '<w14:shadow blurRad="50800" w:blurRad="50800" sy="100000" w:sy="100000"/>')
    )
  );
  unchanged(paragraph(run('Text', '<w:glow w:rad="50800"/><w:textGlow w:rad="50800"/>')));
  // Elements of the main namespace with the names of other properties and valid values.
  for (const prefix of ['w', 'w14']) {
    const attributes = `${prefix}:blurRad="50800" ${prefix}:sy="100000" ${prefix}:rad="50800"`;
    unchanged(paragraph(run('Text', `<w:textShadow ${attributes}/><w:textGlow ${attributes}/>`)));
  }
});

test('a value that is not a non-negative integer sets no effect', () => {
  for (const bad of ['-50800', '4pt', '5.08e4', '', ' 50800', '0x10']) {
    const scale = 'w14:sy="100000"';
    unchanged(paragraph(run('Text', `<w14:shadow w14:blurRad="${bad}" ${scale}/>`)));
    unchanged(
      paragraph(run('Text', `<w14:shadow w14:blurRad="50800" w14:dist="${bad}" ${scale}/>`))
    );
    unchanged(
      paragraph(run('Text', `<w14:shadow w14:blurRad="50800" w14:dir="${bad}" ${scale}/>`))
    );
    unchanged(paragraph(run('Text', `<w14:glow w14:rad="${bad}"/>`)));
  }
});

test('an absent blur, offset or direction counts as zero', () => {
  const only = (attributes: string) => `<w14:shadow ${attributes} w14:sy="100000"/>`;
  const blurred = firstLine(paragraph(run('Text', only('w14:blurRad="50800"'))));
  expect(blurred.baseline).toBeCloseTo(PLAIN.baseline + reach(14) * 4, 5);
  expect(blurred.box.height).toBeCloseTo(PLAIN.height + 2 * reach(14) * 4, 5);
  // An offset without a direction points sideways.
  unchanged(paragraph(run('Text', only('w14:dist="38100"'))));
  const down = firstLine(paragraph(run('Text', only('w14:dist="38100" w14:dir="5400000"'))));
  expect(down.box.height).toBeCloseTo(PLAIN.height + reach(14) * 3, 5);
});

test('a shadow that does not state a full vertical scale keeps the plain line', () => {
  unchanged(paragraph(run('Text', '<w14:shadow w14:blurRad="50800"/>')));
});

test('a huge length is capped, so the line stays finite', () => {
  const capPt = 1584;
  for (const huge of ['20116801', '999999999999999']) {
    const line = firstLine(
      paragraph(run('Text', `<w14:shadow w14:blurRad="${huge}" w14:sy="100000"/>`))
    );
    expect(line.box.height).toBeCloseTo(PLAIN.height + 2 * reach(14) * capPt, 5);
  }
  // More digits than any length has: no effect.
  unchanged(
    paragraph(run('Text', `<w14:shadow w14:blurRad="${'9'.repeat(16)}" w14:sy="100000"/>`))
  );
  // A cap on the reach as well: large text with the largest length on both effects.
  const both =
    '<w14:glow w14:rad="20116800"/><w14:shadow w14:blurRad="20116800" w14:dist="20116800" w14:dir="5400000" w14:sy="100000"/>';
  const line = firstLine(paragraph(run('Text', both, 3276)));
  expect(line.box.height).toBeLessThanOrEqual(1638 * 1.15 + 2 * capPt);
});
