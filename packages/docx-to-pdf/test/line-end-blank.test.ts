/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/docx-to-pdf/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// The spaces that end a line carry none of its highlight (`w:highlight`, §17.3.2.15), shading
// (`w:shd`, §17.3.2.32), underline (`w:u`, §17.3.2.40), or strikethrough (`w:strike`,
// §17.3.2.37): each stops at the line's last visible character. Every case is checked against
// a twin paragraph that ends at the same character without the spaces.
import { expect, test } from 'bun:test';
import { PDFDocument, PDFRawStream, decodePDFRawStream } from 'pdf-lib';
import { exportPdf } from '../src/index.ts';
import { docx } from './fixture.ts';

const HIGHLIGHT = '<w:highlight w:val="yellow"/>';
const SHADING = '<w:shd w:val="clear" w:color="auto" w:fill="00FF00"/>';
const UNDERLINE = '<w:u w:val="single" w:color="FF0000"/>';
const STRIKE = '<w:strike/><w:color w:val="0000FF"/>';
const WORDS = 'aaaa bbbb cccc dddd eeee ffff gggg hhhh iiii kkkk llll mmmm nnnn oooo';
const LONG = 'p'.repeat(32);

const run = (text: string, properties: string) =>
  `<w:r><w:rPr><w:rFonts w:ascii="Arial" w:hAnsi="Arial"/><w:sz w:val="24"/>${properties}</w:rPr>` +
  `<w:t xml:space="preserve">${text}</w:t></w:r>`;
const para = (runs: string) => `<w:p><w:pPr><w:spacing w:after="240"/></w:pPr>${runs}</w:p>`;
const SECTION =
  '<w:sectPr><w:pgSz w:w="12240" w:h="15840"/>' +
  '<w:pgMar w:top="1440" w:right="1800" w:bottom="1440" w:left="1800" w:header="0" w:footer="0" w:gutter="0"/></w:sectPr>';

interface Fill {
  readonly x: number;
  readonly right: number;
  readonly line: number;
}

/** Every filled rectangle of one colour, in page order, with its line (its top, rounded). */
async function fills(body: string, colour: string, thinOnly = false): Promise<Fill[]> {
  const result = await exportPdf(docx(body + SECTION));
  const parsed = await PDFDocument.load(result.bytes);
  const commands = parsed.context
    .enumerateIndirectObjects()
    .flatMap(([, object]) =>
      object instanceof PDFRawStream
        ? [new TextDecoder().decode(decodePDFRawStream(object).decode())]
        : []
    )
    .join('\n');
  const found: Fill[] = [];
  for (const m of commands.matchAll(
    new RegExp(`${colour} rg ([\\d.-]+) ([\\d.-]+) ([\\d.-]+) ([\\d.-]+) re f`, 'g')
  )) {
    if (thinOnly && Number(m[4]) > 2) continue;
    found.push({
      x: Number(m[1]),
      right: Number(m[1]) + Number(m[3]),
      line: Math.round(Number(m[2]) + Number(m[4])),
    });
  }
  return found;
}

/** The right edge of the marks on each line, top line first. */
function lineEnds(found: readonly Fill[]): number[] {
  const byLine = new Map<number, number>();
  for (const fill of found) byLine.set(fill.line, Math.max(byLine.get(fill.line) ?? 0, fill.right));
  return [...byLine.entries()].sort((a, b) => b[0] - a[0]).map(([, right]) => right);
}

test('the marks of a wrapped line stop before the space that ends it', async () => {
  for (const [properties, colour, thin] of [
    [HIGHLIGHT, '1 1 0', false],
    [SHADING, '0 1 0', false],
    [UNDERLINE, '1 0 0', true],
    [STRIKE, '0 0 1', true],
  ] as const) {
    // The first paragraph wraps after "oooo ", the second breaks after "oooo" on purpose.
    const wrapped = await fills(
      para(run(`${WORDS} `, properties) + run(LONG, properties)),
      colour,
      thin
    );
    const broken = await fills(
      para(run(WORDS, properties) + '<w:r><w:br/></w:r>' + run(LONG, properties)),
      colour,
      thin
    );
    expect(lineEnds(wrapped)[0]).toBeCloseTo(lineEnds(broken)[0]!, 1);
    expect(lineEnds(wrapped)[1]).toBeCloseTo(lineEnds(broken)[1]!, 1);
  }
});

test('the marks of a paragraph stop before the spaces that end it', async () => {
  for (const [properties, colour, thin] of [
    [HIGHLIGHT, '1 1 0', false],
    [UNDERLINE, '1 0 0', true],
    [STRIKE, '0 0 1', true],
  ] as const) {
    const spaced = await fills(para(run('end of paragraph   ', properties)), colour, thin);
    const bare = await fills(para(run('end of paragraph', properties)), colour, thin);
    expect(lineEnds(spaced)[0]).toBeCloseTo(lineEnds(bare)[0]!, 1);
  }
});

test('spaces inside a line keep their highlight', async () => {
  const found = await fills(
    para(run('mid ', HIGHLIGHT) + run('   ', HIGHLIGHT) + run('line', HIGHLIGHT)),
    '1 1 0'
  );
  const sorted = [...found].sort((a, b) => a.x - b.x);
  expect(sorted.length).toBeGreaterThanOrEqual(3);
  for (let index = 1; index < sorted.length; index++)
    expect(sorted[index]!.x).toBeLessThanOrEqual(sorted[index - 1]!.right + 1e-6);
});

test('the highlights of two abutting words share one edge', async () => {
  const found = await fills(para(run(WORDS, HIGHLIGHT)), '1 1 0');
  const sorted = [...found].sort((a, b) => a.x - b.x);
  expect(sorted.length).toBeGreaterThan(10);
  // Each fill starts exactly where the one before it ends: no hairline between words.
  for (let index = 1; index < sorted.length; index++)
    expect(sorted[index]!.x).toBeCloseTo(sorted[index - 1]!.right, 6);
});

test('a highlighted symbol-face check mark sits on the band of the text beside it', async () => {
  // `w:sym` (CT_Sym, §17.3.3.30): Wingdings 0xFC is held as U+2713, which a glyph fallback face
  // paints when no Wingdings face is supplied. The band is split at the Wingdings baseline that
  // layout publishes, not at the fallback face's ascent, so it stays level with the text.
  const body = para(
    '<w:r><w:rPr><w:highlight w:val="yellow"/><w:sz w:val="24"/></w:rPr>' +
      '<w:sym w:font="Wingdings" w:char="F0FC"/></w:r>' +
      run(' includes residential property', HIGHLIGHT)
  );
  const result = await exportPdf(docx(body + SECTION), { useSystemFonts: false });
  const parsed = await PDFDocument.load(result.bytes);
  const commands = parsed.context
    .enumerateIndirectObjects()
    .flatMap(([, object]) =>
      object instanceof PDFRawStream
        ? [new TextDecoder().decode(decodePDFRawStream(object).decode())]
        : []
    )
    .join('\n');
  const tops = [...commands.matchAll(/1 1 0 rg ([\d.-]+) ([\d.-]+) ([\d.-]+) ([\d.-]+) re f/g)].map(
    (m) => ({ x: Number(m[1]), top: Number(m[2]) + Number(m[4]) })
  );
  tops.sort((a, b) => a.x - b.x);
  expect(tops.length).toBeGreaterThan(1);
  expect(Math.abs(tops[0]!.top - tops[1]!.top)).toBeLessThan(0.6);
});
