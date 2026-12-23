/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/docx-to-pdf/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
import { expect, test } from 'bun:test';
import { PDFDocument, PDFRawStream, decodePDFRawStream } from 'pdf-lib';
import { exportPdf } from '../src/index.ts';
import { docx } from './fixture.ts';

// In All Markup, a list item after a deleted one (`w:del` on its mark, CT_TrackChange, ECMA-376
// Part 1 §17.13.5.15) shows its Original number struck and its Proposed number underlined. The
// deleted item's own number takes the author of that deletion. The number that only moved has
// no author, so it keeps the level's own color (`w:lvl/w:rPr`, §17.9.24): green here.
const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const STAMP = 'w:author="Reviewer" w:date="2026-12-16T10:00:00Z"';
const NUM_PR = '<w:numPr><w:ilvl w:val="0"/><w:numId w:val="1"/></w:numPr>';
const input = docx(
  `<w:p><w:pPr>${NUM_PR}<w:rPr><w:del w:id="1" ${STAMP}/></w:rPr></w:pPr>` +
    `<w:del w:id="2" ${STAMP}><w:r><w:delText>Deleted</w:delText></w:r></w:del></w:p>` +
    `<w:p><w:pPr>${NUM_PR}</w:pPr><w:r><w:t>Kept</w:t></w:r></w:p>`,
  {
    'word/_rels/document.xml.rels':
      '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rN" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/numbering" Target="numbering.xml"/></Relationships>',
    'word/numbering.xml':
      `<w:numbering xmlns:w="${W}"><w:abstractNum w:abstractNumId="0"><w:lvl w:ilvl="0">` +
      '<w:start w:val="1"/><w:numFmt w:val="lowerLetter"/><w:lvlText w:val="%1."/>' +
      '<w:pPr><w:ind w:left="720" w:hanging="360"/></w:pPr><w:rPr><w:color w:val="00FF00"/></w:rPr>' +
      '</w:lvl></w:abstractNum><w:num w:numId="1"><w:abstractNumId w:val="0"/></w:num></w:numbering>',
  }
);

async function commands(bytes: Uint8Array): Promise<string> {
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

/** The fill color of each text line drawn after `actualText`, and of the rules under it. */
function drawn(stream: string, actualText: string): string[] {
  const start = stream.indexOf(`/ActualText <FEFF${actualText}`);
  const end = stream.indexOf('/ActualText', start + 1);
  return [...stream.slice(start, end).matchAll(/^(.*) rg(?: .* re f)?$/gm)].map((match) =>
    match[0].endsWith(' re f') ? `${match[1]} rule` : match[1]!
  );
}

test('a changed list number draws the Original number struck and the Proposed one underlined', async () => {
  const stream = await commands((await exportPdf(input, { useSystemFonts: false })).bytes);
  const author = '0.443137 0.376471 0.909804';
  // The deleted item: its number `a.`, struck in the author's color.
  expect(drawn(stream, '0061002e0020> >> BDC')[0]).toBe(author);
  expect(drawn(stream, '0061002e0020> >> BDC')[1]).toBe(`${author} rule`);
  // The kept item: `b.` struck and `a.` underlined, both in the level's own green.
  expect(drawn(stream, '0062002e> >> BDC')).toEqual(['0 1 0', '0 1 0 rule']);
  const added = stream.slice(stream.indexOf('/ActualText <FEFF0062002e>'));
  expect(drawn(added, '0061002e0020> >> BDC').slice(0, 2)).toEqual(['0 1 0', '0 1 0 rule']);
  // The strike crosses the number, and the underline sits below its baseline.
  const rules = [...stream.matchAll(/^0 1 0 rg [\d.]+ ([\d.]+) [\d.]+ [\d.]+ re f$/gm)].map(
    (match) => Number(match[1])
  );
  const baselines = [...stream.matchAll(/^1 0 0 1 [\d.]+ ([\d.]+) Tm/gm)].map((match) =>
    Number(match[1])
  );
  const baseline = baselines.at(-1)!;
  expect(rules).toHaveLength(2);
  expect(rules[0]!).toBeGreaterThan(baseline);
  expect(rules[1]!).toBeLessThan(baseline);
  // The deleted item's strike runs on across the gap to its text, at the 36pt indent. The kept
  // item's two numbers fill the hanging indent, so its text moves on to the default tab stop at
  // 144pt. Only the underline of the proposed number crosses that gap.
  const TEXT_X = 72 + 36;
  const spans = (color: string) =>
    [
      ...stream.matchAll(
        new RegExp(
          `^${color.replaceAll('.', '\\.')} rg ([\\d.]+) [\\d.]+ ([\\d.]+) [\\d.]+ re f$`,
          'gm'
        )
      ),
    ].map((match) => ({ x: Number(match[1]), end: Number(match[1]) + Number(match[2]) }));
  expect(spans(author).find(({ x }) => x < TEXT_X)!.end).toBeCloseTo(TEXT_X, 0);
  const [strike, underline] = spans('0 1 0');
  expect(strike!.end).toBeCloseTo(underline!.x, 0);
  expect(underline!.end).toBeCloseTo(144, 0);
});

test('a configured revision color applies to a number that only moved', async () => {
  const stream = await commands(
    (
      await exportPdf(input, {
        useSystemFonts: false,
        revisionMarkup: { deletions: { color: 'red' }, insertions: { color: 'blue' } },
      })
    ).bytes
  );
  expect(drawn(stream, '0062002e> >> BDC')).toEqual(['1 0 0', '1 0 0 rule']);
  const added = stream.slice(stream.indexOf('/ActualText <FEFF0062002e>'));
  expect(drawn(added, '0061002e0020> >> BDC').slice(0, 2)).toEqual(['0 0 1', '0 0 1 rule']);
});

test('a renumbered item draws only its new number when its marks are off', async () => {
  const { bytes } = await exportPdf(input, {
    useSystemFonts: false,
    revisionMarkup: { markRenumberedListItems: false },
  });
  const stream = await commands(bytes);
  const author = '0.443137 0.376471 0.909804';
  expect(drawn(stream, '0061002e0020> >> BDC').slice(0, 2)).toEqual([author, `${author} rule`]);
  // The kept item draws `a.` in the level's own green, without the Original `b.` or a rule.
  expect(stream).not.toContain('/ActualText <FEFF0062002e');
  expect(stream).toMatch(/^0 1 0 rg$/m);
  expect(stream).not.toMatch(/^0 1 0 rg .* re f$/m);
});

test('a deleted item that spans pages strikes its number in the author color', async () => {
  // The marker is on the first page, and the mark's revisions belong to the last fragment.
  const spanning = docx(
    `<w:p><w:pPr>${NUM_PR}</w:pPr><w:r><w:t>Kept</w:t></w:r></w:p>` +
      `<w:p><w:pPr>${NUM_PR}<w:rPr><w:del w:id="1" ${STAMP}/></w:rPr></w:pPr>` +
      `<w:del w:id="2" ${STAMP}><w:r><w:delText>${'deleted words '.repeat(700)}</w:delText>` +
      '</w:r></w:del></w:p>',
    {
      'word/_rels/document.xml.rels':
        '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rN" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/numbering" Target="numbering.xml"/></Relationships>',
      'word/numbering.xml':
        `<w:numbering xmlns:w="${W}"><w:abstractNum w:abstractNumId="0"><w:lvl w:ilvl="0">` +
        '<w:start w:val="1"/><w:numFmt w:val="lowerLetter"/><w:lvlText w:val="%1."/>' +
        '<w:pPr><w:ind w:left="720" w:hanging="360"/></w:pPr></w:lvl></w:abstractNum>' +
        '<w:num w:numId="1"><w:abstractNumId w:val="0"/></w:num></w:numbering>',
    }
  );
  const result = await exportPdf(spanning, { useSystemFonts: false });
  expect(result.pageCount).toBeGreaterThan(1);
  const stream = await commands(result.bytes);
  const author = '0.443137 0.376471 0.909804';
  expect(drawn(stream, '0062002e0020> >> BDC').slice(0, 2)).toEqual([author, `${author} rule`]);
});
