/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/docx-to-pdf/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
import { expect, test } from 'bun:test';
import { getDocument, OPS } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { exportPdf } from '../src/index.ts';
import { docx } from './fixture.ts';

const M = 'http://schemas.openxmlformats.org/officeDocument/2006/math';

function equation(math: string): Uint8Array {
  return docx(
    `<w:p xmlns:m="${M}"><w:r><w:t xml:space="preserve">Before </w:t></w:r><m:oMath>${math}</m:oMath></w:p>`
  );
}

async function pageOf(bytes: Uint8Array) {
  const result = await exportPdf(bytes, { useSystemFonts: false });
  const pdf = await getDocument({ data: result.bytes.slice(), useSystemFonts: false }).promise;
  const page = await pdf.getPage(1);
  const content = await page.getTextContent();
  const operators = await page.getOperatorList();
  return { result, pdf, content, operators };
}

test('an overline equation paints its body and its bar', async () => {
  const { result, pdf, content, operators } = await pageOf(
    equation(
      '<m:bar><m:barPr><m:pos m:val="top"/></m:barPr><m:e><m:r><m:rPr><m:sty m:val="p"/></m:rPr><w:rPr><w:sz w:val="18"/></w:rPr><m:t>AB</m:t></m:r></m:e></m:bar>'
    )
  );
  try {
    expect(result.diagnostics.map((entry) => entry.code)).not.toContain('equation-unsupported');
    const text = content.items.map((item) => ('str' in item ? item.str : '')).join('');
    expect(text).toContain('AB');
    // The body text and the bar: the page holds one filled path besides the glyphs.
    const fills = operators.fnArray.filter((op, index) => {
      const painted = op === OPS.constructPath ? operators.argsArray[index]?.[0] : op;
      return painted === OPS.fill || painted === OPS.eoFill;
    });
    expect(fills.length).toBe(1);
  } finally {
    await pdf.loadingTask.destroy();
  }
});

test('equation digits paint in the authored text face that layout measured', async () => {
  const { pdf, content } = await pageOf(
    equation(
      '<m:r><w:rPr><w:rFonts w:ascii="Liberation Serif" w:hAnsi="Liberation Serif"/></w:rPr><m:t>x12</m:t></m:r>'
    )
  );
  try {
    const digits = content.items.find((item) => 'str' in item && item.str.includes('12'));
    expect(digits).toBeDefined();
    const letter = content.items.find((item) => 'str' in item && /𝑥/u.test(item.str));
    expect(letter).toBeDefined();
    // The digits and the math letter come from different embedded faces.
    expect('fontName' in digits! && digits.fontName).not.toBe(
      'fontName' in letter! && letter.fontName
    );
  } finally {
    await pdf.loadingTask.destroy();
  }
});

test('a border box paints its edges, its strikes, and a stroked diagonal', async () => {
  const { result, pdf, content, operators } = await pageOf(
    equation(
      '<m:borderBox><m:borderBoxPr><m:hideTop/><m:strikeH/><m:strikeBLTR/></m:borderBoxPr>' +
        '<m:e><m:r><m:t>abc</m:t></m:r></m:e></m:borderBox>'
    )
  );
  try {
    const codes = result.diagnostics.map((entry) => entry.code);
    expect(codes).not.toContain('equation-unsupported');
    expect(codes).not.toContain('equation-fallback');
    const text = content.items.map((item) => ('str' in item ? item.str : '')).join('');
    // Math italic letters, as layout draws them.
    expect(text).toContain('\u{1d44e}\u{1d44f}\u{1d450}');
    const painted = (wanted: readonly number[]) =>
      operators.fnArray.filter((op, index) => {
        const drawn = op === OPS.constructPath ? operators.argsArray[index]?.[0] : op;
        return wanted.includes(drawn as number);
      }).length;
    // Three shown edges and the horizontal strike fill; the diagonal strokes.
    expect(painted([OPS.fill, OPS.eoFill])).toBe(4);
    expect(painted([OPS.stroke])).toBe(1);
  } finally {
    await pdf.loadingTask.destroy();
  }
});

test('a delimiter around a fraction paints its characters scaled vertically', async () => {
  const { result, pdf, content, operators } = await pageOf(
    equation(
      '<m:d><m:dPr><m:begChr m:val="["/><m:endChr m:val="]"/></m:dPr><m:e>' +
        '<m:f><m:num><m:r><m:t>a</m:t></m:r></m:num><m:den><m:r><m:t>b</m:t></m:r></m:den></m:f>' +
        '</m:e></m:d>'
    )
  );
  try {
    const codes = result.diagnostics.map((entry) => entry.code);
    expect(codes).not.toContain('equation-unsupported');
    expect(codes).not.toContain('equation-fallback');
    const text = content.items.map((item) => ('str' in item ? item.str : '')).join('');
    expect(text).toContain('[');
    expect(text).toContain(']');
    // Each bracket draws under its own vertical scale; nothing else on the page is scaled.
    const scales = operators.fnArray.flatMap((op, index) => {
      if (op !== OPS.transform) return [];
      const [a, b, c, d] = operators.argsArray[index] as number[];
      return a === 1 && b === 0 && c === 0 && d! > 1 ? [d!] : [];
    });
    expect(scales).toHaveLength(2);
  } finally {
    await pdf.loadingTask.destroy();
  }
});

test('a delimiter character that cannot grow paints at its own size', async () => {
  const { result, pdf, content, operators } = await pageOf(
    equation(
      '<m:d><m:dPr><m:begChr m:val="−"/><m:endChr m:val="_"/></m:dPr><m:e>' +
        '<m:f><m:num><m:r><m:t>a</m:t></m:r></m:num><m:den><m:r><m:t>b</m:t></m:r></m:den></m:f>' +
        '</m:e></m:d>'
    )
  );
  try {
    expect(result.diagnostics.map((entry) => entry.code)).not.toContain('equation-fallback');
    const text = content.items.map((item) => ('str' in item ? item.str : '')).join('');
    expect(text).toContain('_');
    const scaled = operators.fnArray.some((op, index) => {
      if (op !== OPS.transform) return false;
      const [a, b, c, d] = operators.argsArray[index] as number[];
      return a === 1 && b === 0 && c === 0 && d! > 1;
    });
    expect(scaled).toBe(false);
  } finally {
    await pdf.loadingTask.destroy();
  }
});

test('a math run paints its own color and highlight', async () => {
  const { result, pdf, operators } = await pageOf(
    equation(
      '<m:r><w:rPr><w:color w:val="C00000"/><w:highlight w:val="yellow"/></w:rPr><m:t>x</m:t></m:r>' +
        '<m:r><m:t>y</m:t></m:r>'
    )
  );
  try {
    expect(result.diagnostics.map((entry) => entry.code)).not.toContain('equation-fallback');
    const colors = operators.fnArray
      .map((op, index) => (op === OPS.setFillRGBColor ? operators.argsArray[index]?.[0] : null))
      .filter((value): value is string => typeof value === 'string');
    // The yellow highlight fill and the red glyph color.
    expect(colors).toContain('#ffff00');
    expect(colors).toContain('#c00000');
  } finally {
    await pdf.loadingTask.destroy();
  }
});

test('control characters paint in their m:ctrlPr color, and a math run paints its shading', async () => {
  const { result, pdf, operators } = await pageOf(
    equation(
      '<m:f><m:fPr><m:ctrlPr><w:rPr><w:color w:val="00B050"/></w:rPr></m:ctrlPr></m:fPr>' +
        '<m:num><m:r><w:rPr><w:shd w:val="clear" w:color="auto" w:fill="FFC000"/></w:rPr>' +
        '<m:t>a</m:t></m:r></m:num><m:den><m:r><m:t>b</m:t></m:r></m:den></m:f>' +
        '<m:nary><m:naryPr><m:chr m:val="∑"/><m:grow/>' +
        '<m:ctrlPr><w:rPr><w:color w:val="0000FF"/></w:rPr></m:ctrlPr></m:naryPr>' +
        '<m:sub/><m:sup/><m:e><m:r><m:t>k</m:t></m:r></m:e></m:nary>'
    )
  );
  try {
    expect(result.diagnostics.map((entry) => entry.code)).not.toContain('equation-fallback');
    const colors = operators.fnArray
      .map((op, index) => (op === OPS.setFillRGBColor ? operators.argsArray[index]?.[0] : null))
      .filter((value): value is string => typeof value === 'string');
    // The green fraction rule, the orange run shading, and the blue operator.
    expect(colors).toContain('#00b050');
    expect(colors).toContain('#ffc000');
    expect(colors).toContain('#0000ff');
  } finally {
    await pdf.loadingTask.destroy();
  }
});

test('a matrix in parentheses paints every cell on its own row, and grown parentheses', async () => {
  const cell = (text: string) => `<m:e><m:r><m:t>${text}</m:t></m:r></m:e>`;
  const { result, pdf, content, operators } = await pageOf(
    equation(
      `<m:d><m:e><m:m><m:mr>${cell('a')}${cell('b')}</m:mr><m:mr>${cell('c')}${cell('d')}</m:mr>` +
        '</m:m></m:e></m:d>'
    )
  );
  try {
    const codes = result.diagnostics.map((entry) => entry.code);
    expect(codes).not.toContain('equation-unsupported');
    expect(codes).not.toContain('equation-fallback');
    const items = content.items.filter((item) => 'str' in item && /[𝑎𝑏𝑐𝑑]/u.test(item.str));
    const rows = new Set(
      items.map((item) => Math.round(('transform' in item ? item.transform[5] : 0) as number))
    );
    expect(rows.size).toBe(2);
    const scales = operators.fnArray.filter((op, index) => {
      if (op !== OPS.transform) return false;
      const [a, b, c, d] = operators.argsArray[index] as number[];
      return a === 1 && b === 0 && c === 0 && d! > 1;
    });
    expect(scales).toHaveLength(2);
  } finally {
    await pdf.loadingTask.destroy();
  }
});

test('a group brace widens across its body and keeps its left edge in place', async () => {
  const { result, pdf, operators } = await pageOf(
    equation('<m:groupChr><m:e><m:r><m:t>a+b+c+d</m:t></m:r></m:e></m:groupChr>')
  );
  try {
    expect(result.diagnostics.map((entry) => entry.code)).not.toContain('equation-unsupported');
    // The brace paints inside one `cm` that scales across and holds no skew.
    const widened = operators.fnArray
      .map((op, index) => (op === OPS.transform ? operators.argsArray[index] : undefined))
      .filter((matrix): matrix is number[] => Array.isArray(matrix) && matrix[0]! > 1.01);
    expect(widened).toHaveLength(1);
    const [across, skewB, skewC, , translateX] = widened[0]!;
    expect(skewB).toBe(0);
    expect(skewC).toBe(0);
    // A scale about the left edge x moves the origin by x * (1 - across), so x is on the page.
    const left = translateX! / (1 - across!);
    expect(left).toBeGreaterThan(0);
    expect(left).toBeLessThan(612);
  } finally {
    await pdf.loadingTask.destroy();
  }
});
