/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/docx-to-pdf/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
import { expect, test } from 'bun:test';
import { markerLogicalText } from '../src/marker-markup.ts';
import { PDFDocument, PDFRawStream, decodePDFRawStream } from 'pdf-lib';
import { exportPdf, PdfFidelityError } from '../src/index.ts';
import { docx } from './fixture.ts';
import {
  directions,
  importPackage,
  marker,
} from '../../core/src/layout/__tests__/document-import-fixtures.ts';

const ARIAL = '<w:rFonts w:ascii="Arial" w:hAnsi="Arial" w:cs="Arial"/>';
const run = (text: string, properties = '') =>
  `<w:r><w:rPr>${ARIAL}${properties}</w:rPr><w:t xml:space="preserve">${text}</w:t></w:r>`;
const NUMBERING =
  '<w:numbering xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">' +
  '<w:abstractNum w:abstractNumId="1"><w:lvl w:ilvl="0"><w:start w:val="1"/>' +
  '<w:numFmt w:val="decimal"/><w:lvlText w:val="%1."/><w:lvlJc w:val="left"/>' +
  `<w:pPr><w:ind w:left="720" w:hanging="360"/></w:pPr><w:rPr>${ARIAL}</w:rPr></w:lvl>` +
  '</w:abstractNum><w:num w:numId="1"><w:abstractNumId w:val="1"/></w:num></w:numbering>';
const listParts = {
  'word/_rels/document.xml.rels':
    '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rN" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/numbering" Target="numbering.xml"/></Relationships>',
  'word/numbering.xml': NUMBERING,
};
const input = docx(
  // A tab in its own run, a tab inside a run, hidden text, and a numbered paragraph.
  `<w:p>${run('Label:')}<w:r><w:rPr>${ARIAL}</w:rPr><w:tab/></w:r>${run('Value one')}</w:p>` +
    `<w:p><w:r><w:rPr>${ARIAL}</w:rPr><w:t>Name</w:t><w:tab/><w:t>Value two</w:t></w:r></w:p>` +
    `<w:p>${run('Shown ')}${run('hidden ', '<w:vanish/>')}${run('after')}</w:p>` +
    `<w:p><w:pPr><w:numPr><w:ilvl w:val="0"/><w:numId w:val="1"/></w:numPr></w:pPr>${run('Item text')}</w:p>`,
  listParts
);

async function pageStream(bytes: Uint8Array): Promise<string> {
  const pdf = await PDFDocument.load(bytes);
  return pdf.context
    .enumerateIndirectObjects()
    .flatMap(([, object]) =>
      object instanceof PDFRawStream
        ? [new TextDecoder().decode(decodePDFRawStream(object).decode())]
        : []
    )
    .filter((stream) => stream.includes(' Tm '))
    .join('\n');
}

const decode = (hex: string) =>
  String.fromCharCode(...(hex.match(/.{4}/g) ?? []).map((unit) => parseInt(unit, 16)));

function textRegions(stream: string) {
  return [
    ...stream.matchAll(/\/Span << \/ActualText <FEFF([0-9A-Fa-f]*)> >> BDC\n([\s\S]*?)\nEMC/g),
  ].map(([, hex, body]) => ({
    text: decode(hex!),
    glyphs: [...body!.matchAll(/<([0-9A-Fa-f]{4})>/g)].length,
  }));
}

const label = (text: string) => `<w:p>${run(text)}</w:p>`;
const table = (contents: string, position = '') =>
  `<w:tbl><w:tblPr>${position}<w:tblW w:type="dxa" w:w="2600"/></w:tblPr>` +
  '<w:tblGrid><w:gridCol w:w="2600"/></w:tblGrid>' +
  `<w:tr><w:tc>${contents}</w:tc></w:tr></w:tbl>`;

async function copiedText(input: Uint8Array) {
  const result = await exportPdf(input, { useSystemFonts: false });
  return textRegions(await pageStream(result.bytes))
    .map((region) => region.text)
    .join('');
}

test('copy read-only import text and an XML notice in document order', async () => {
  expect(await copiedText(directions())).toBe('BeginCross the bridge.Up[XML]hill');
});

test('strict export refuses a preview or a placeholder', async () => {
  const input = directions();
  const options = { useSystemFonts: false };
  const { diagnostics } = await exportPdf(input, options);
  expect(diagnostics).toContainEqual(
    expect.objectContaining({
      code: 'embedded-content-preview',
      severity: 'approximation',
      pageIndex: 0,
    })
  );
  expect(diagnostics).toContainEqual(
    expect.objectContaining({
      code: 'embedded-content-omitted',
      severity: 'unsupported',
      pageIndex: 0,
    })
  );
  await expect(exportPdf(input, { ...options, fidelityPolicy: 'strict' })).rejects.toBeInstanceOf(
    PdfFidelityError
  );
});

test.each(['text', 'margin'])('copy the body before a table anchored to %s', async (anchor) => {
  const position = `<w:tblpPr w:vertAnchor="${anchor}" w:tblpX="5000" w:tblpY="100"/>`;
  const bytes = docx(
    label('Start') +
      table(label('Side') + table(label('Nested')) + '<w:p/>', position) +
      label('Middle') +
      table(label('Inline')) +
      label('End')
  );
  expect(await copiedText(bytes)).toBe('StartMiddleInlineEndSideNested');
});

test('copy a table in a shared cell frame after the body', async () => {
  const frame =
    '<w:framePr w:wrap="around" w:vAnchor="page" w:hAnchor="page" w:x="5000" w:y="2000"/>';
  const framed = (text: string) => `<w:p><w:pPr>${frame}</w:pPr>${run(text)}</w:p>`;
  const bytes = docx(
    framed('Title') + table(framed('Left') + framed('Right')) + framed('Note') + label('Body')
  );
  expect(await copiedText(bytes)).toBe('BodyTitleLeftRightNote');
});

test('a drop cap stays with its opening text when copying the page', async () => {
  const cap =
    '<w:p><w:pPr><w:framePr w:dropCap="drop" w:lines="3"/></w:pPr>' +
    run('S', '<w:sz w:val="88"/>') +
    '</w:p>';
  const aside = table(
    label('Note'),
    '<w:tblpPr w:vertAnchor="page" w:tblpX="7500" w:tblpY="2000"/>'
  );
  expect(await copiedText(docx(aside + cap + label('tart here')))).toBe('Start hereNote');
});

test('copy separate floating tables in order on their own page', async () => {
  const aside = (text: string, y: number) =>
    table(label(text), `<w:tblpPr w:vertAnchor="margin" w:tblpX="5000" w:tblpY="${y}"/>`);
  const bytes = docx(
    aside('First', 100) +
      label('One') +
      aside('Second', 1800) +
      label('Two') +
      '<w:p><w:r><w:br w:type="page"/></w:r></w:p>' +
      aside('Third', 100) +
      label('Next')
  );
  expect(await copiedText(bytes)).toBe('OneTwoFirstSecondNextThird');
});

// Extractors give a region's ActualText characters to its glyphs in order. A character with
// no glyph of its own would move every later character onto the next glyph.
test('each ActualText region has one character per painted glyph', async () => {
  const stream = await pageStream((await exportPdf(input, { useSystemFonts: false })).bytes);
  const regions = textRegions(stream);
  const texts = regions.map((region) => region.text);
  expect(texts.join('')).not.toMatch(/[\t\n\r\f]/);
  expect(texts.join('')).not.toContain('hidden');
  expect(texts).toEqual(expect.arrayContaining(['Label:', 'Value ', 'Name', 'after']));
  expect(texts).toContain('1. ');
  for (const region of regions) {
    expect({ text: region.text, glyphs: region.glyphs }).toEqual({
      text: region.text,
      glyphs: [...region.text].length,
    });
  }
});

test.each([
  ['space', 'Item', '1. '],
  ['nothing', 'Item', '1.'],
  ['space', ' Item', '1.'],
] as const)(
  'a list with suffix %s and text "%s" copies one gap at most',
  async (suffix, item, marker) => {
    const bytes = docx(
      `<w:p><w:pPr><w:numPr><w:numId w:val="1"/></w:numPr></w:pPr>${run(item)}</w:p>`,
      {
        ...listParts,
        'word/numbering.xml': NUMBERING.replace(
          '<w:lvlText',
          `<w:suff w:val="${suffix}"/><w:lvlText`
        ),
      }
    );
    const output = await exportPdf(bytes, { useSystemFonts: false });
    const regions = textRegions(await pageStream(output.bytes));
    expect(regions).toContainEqual({ text: marker, glyphs: marker.length });
    expect(regions.map(({ text }) => text).join('')).toBe(marker + item);
  }
);

test('a private marker slot copies as Unicode only for a known encoding', () => {
  expect(markerLogicalText('\uF0B7', 'Symbol', true)).toBe('• ');
  expect(markerLogicalText('\uF0A7', 'Wingdings', false)).toBe('▪');
  expect(markerLogicalText('\uF0B7', 'Other', false)).toBe('\uF0B7');
  expect(markerLogicalText('1.', null, true)).toBe('1. ');
});

test('an n-ary equation region carries the operator it draws', async () => {
  const M = 'http://schemas.openxmlformats.org/officeDocument/2006/math';
  const bytes = docx(
    `<w:p xmlns:m="${M}"><m:oMath><m:nary><m:naryPr/>` +
      '<m:sub><m:r><m:t>a</m:t></m:r></m:sub><m:sup><m:r><m:t>b</m:t></m:r></m:sup>' +
      '<m:e><m:r><m:t>y</m:t></m:r></m:e></m:nary></m:oMath></w:p>'
  );
  const stream = await pageStream((await exportPdf(bytes, { useSystemFonts: false })).bytes);
  const texts = [...stream.matchAll(/\/Span << \/ActualText <FEFF([0-9A-Fa-f]*)> >> BDC/g)].map(
    ([, hex]) => decode(hex!)
  );
  // Without m:chr the operator is an integral, and copied PDF text includes it.
  expect(texts).toEqual(['∫aby']);
});

test('copy equation text around a content part exactly once', async () => {
  const math = '<m:oMath><m:r><m:t>x</m:t>' + marker + '<m:t>y</m:t></m:r></m:oMath>';
  const bytes = importPackage(`<w:p>${math}</w:p>`);
  const stream = await pageStream((await exportPdf(bytes, { useSystemFonts: false })).bytes);
  expect(textRegions(stream).map((region) => region.text)).toEqual(['x[XML]y']);
});

test('repeated tab leaders keep the glyph positions of the decorated paint path', async () => {
  async function positions(decoration: string) {
    const body =
      '<w:p><w:pPr><w:tabs><w:tab w:val="left" w:pos="3000" w:leader="dot"/></w:tabs></w:pPr>' +
      run('Contents') +
      `<w:r><w:rPr>${ARIAL}${decoration}</w:rPr><w:tab/></w:r>` +
      run('1') +
      '</w:p>';
    const stream = await pageStream((await exportPdf(docx(body), { useSystemFonts: false })).bytes);
    const leader = stream.match(/ re W n\n([\s\S]*?)\nQ(?:\n|$)/)?.[1] ?? '';
    return Array.from(leader.matchAll(/1 0 0 1 ([\d.-]+) ([\d.-]+) Tm <([\da-f]+)> Tj/gi), (m) => ({
      x: Number(m[1]),
      y: Number(m[2]),
      code: m[3],
    }));
  }
  const plain = await positions('');
  expect(plain.length).toBeGreaterThan(10);
  expect(plain).toEqual(await positions('<w:strike/>'));
  for (let i = 1; i < plain.length; i++) expect(plain[i]!.x).toBeGreaterThan(plain[i - 1]!.x);
});

test.each(['center', 'rightVertical', 'distributeLetter'])(
  'a %s phonetic guide copies once after its base',
  async (alignment) => {
    const data = docx(
      '<w:p>' +
        run('a') +
        '<w:r><w:ruby><w:rubyPr><w:rubyAlign w:val="' +
        alignment +
        '"/>' +
        '<w:hps w:val="12"/><w:hpsRaise w:val="24"/><w:hpsBaseText w:val="24"/>' +
        '<w:lid w:val="en-US"/></w:rubyPr><w:rt>' +
        run('WIL-oh') +
        '</w:rt>' +
        '<w:rubyBase>' +
        run('wil') +
        run('low') +
        '</w:rubyBase></w:ruby></w:r>' +
        run('b') +
        '</w:p>'
    );
    const { bytes } = await exportPdf(data, { useSystemFonts: false });
    const stream = await pageStream(bytes);
    const regions = textRegions(stream);
    expect(regions.map((region) => region.text).join('')).toBe('awillow (WIL-oh)b');
    const group = regions.find((region) => region.text.includes('willow'));
    expect(group?.glyphs).toBeGreaterThanOrEqual(10);
    expect(stream.includes('0 -1 1 0 ')).toBe(alignment === 'rightVertical');
  }
);

function coloredGuide(alignment: string, guideText: string) {
  const dark = '<w:shd w:val="clear" w:color="auto" w:fill="000000"/>';
  return docx(
    '<w:p><w:r><w:ruby><w:rubyPr><w:rubyAlign w:val="' +
      alignment +
      '"/>' +
      '<w:hps w:val="12"/><w:hpsRaise w:val="24"/><w:hpsBaseText w:val="24"/>' +
      '<w:lid w:val="en-US"/></w:rubyPr><w:rt>' +
      run(guideText, '<w:highlight w:val="yellow"/>' + dark) +
      '</w:rt>' +
      '<w:rubyBase>' +
      run('leaf', dark) +
      '</w:rubyBase></w:ruby></w:r></w:p>'
  );
}

test.each(['center', 'rightVertical'])(
  'the %s guide and base have their own fills and automatic text colors',
  async (alignment) => {
    const { bytes } = await exportPdf(coloredGuide(alignment, 'LEEF'), { useSystemFonts: false });
    const stream = await pageStream(bytes);
    const fills = [...stream.matchAll(/([\d.]+ [\d.]+ [\d.]+) rg ([\d. -]+) re f/g)];
    const top = fills.find((m) => m[1] === '1 1 0');
    expect(top).toBeDefined();
    expect(fills.some((m) => m[1] === '0 0 0')).toBe(true);
    expect(stream).toContain('1 1 1 rg');
    const [, , width, height] = top![2]!.split(' ').map(Number);
    expect(height! > width!).toBe(alignment === 'rightVertical');
    expect(textRegions(stream).map((region) => region.text)).toEqual(['leaf (LEEF)']);
  }
);

test('a missing guide glyph cannot appear in the copied text', async () => {
  const { bytes, diagnostics } = await exportPdf(coloredGuide('center', '\uf071'), {
    useSystemFonts: false,
    fidelityPolicy: 'best-effort',
  });
  expect(diagnostics.some((entry) => entry.code === 'missing-glyph')).toBe(true);
  const stream = await pageStream(bytes);
  expect(stream).toContain(' Tm ');
  expect(
    textRegions(stream)
      .map((region) => region.text)
      .join('')
  ).not.toContain('\uf071');
});
