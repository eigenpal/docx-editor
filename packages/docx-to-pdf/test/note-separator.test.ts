/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/docx-to-pdf/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
import { expect, test } from 'bun:test';
import { PDFDocument, PDFRawStream, decodePDFRawStream } from 'pdf-lib';
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { exportPdf } from '../src/index.ts';
import { docx } from './fixture.ts';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const marker = (color: string) =>
  `<w:r><w:rPr><w:color w:val="${color}"/></w:rPr><w:separator/></w:r>`;
export function mixedSeparatorDocx(
  separator:
    | string
    | null = `<w:p><w:r><w:t>Before</w:t></w:r>${marker('FF0000')}<w:r><w:t>After</w:t></w:r>${marker('0000FF')}</w:p>`
) {
  return docx('<w:p><w:r><w:t>Body</w:t><w:footnoteReference w:id="1"/></w:r></w:p>', {
    'word/_rels/document.xml.rels':
      '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="fn" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/footnotes" Target="footnotes.xml"/></Relationships>',
    'word/footnotes.xml': `<w:footnotes xmlns:w="${W}">${separator === null ? '' : `<w:footnote w:type="separator" w:id="-1">${separator}</w:footnote>`}<w:footnote w:id="1"><w:p><w:r><w:footnoteRef/><w:t>Note content</w:t></w:r></w:p></w:footnote></w:footnotes>`,
  });
}

test('PDF retains both colored rules and surrounding text in a mixed separator story', async () => {
  const result = await exportPdf(mixedSeparatorDocx(), { useSystemFonts: false });
  expect(result.diagnostics).toEqual([]);
  const parsed = await PDFDocument.load(result.bytes);
  const commands = parsed.context
    .enumerateIndirectObjects()
    .flatMap(([, object]) =>
      object instanceof PDFRawStream
        ? [new TextDecoder().decode(decodePDFRawStream(object).decode())]
        : []
    )
    .filter((stream) => stream.includes(' Tm '))
    .join('\n');
  const rectangles = [
    ...commands.matchAll(
      /([\d.]+) ([\d.]+) ([\d.]+) rg ([\d.-]+) ([\d.-]+) ([\d.-]+) ([\d.-]+) re f/g
    ),
  ].map((match) => ({ color: match.slice(1, 4).join(' '), box: match.slice(4).map(Number) }));
  const rules = rectangles.filter((rectangle) => ['1 0 0', '0 0 1'].includes(rectangle.color));
  expect(rules.map((rule) => rule.color)).toEqual(['1 0 0', '0 0 1']);
  // 0.48, not 0.5: painted rule thickness goes down to the 0.24pt device grid.
  for (const rule of rules) expect(rule.box.slice(2)).toEqual([144, 0.48]);
  expect(rules[1]!.box[0]!).toBeGreaterThan(rules[0]!.box[0]! + 144);
  expect(rules[1]!.box[1]).toBe(rules[0]!.box[1]);
  const pdf = await getDocument({ data: result.bytes.slice(), useSystemFonts: false }).promise;
  try {
    const text = await (await pdf.getPage(1)).getTextContent();
    const strings = text.items
      .filter((item) => 'str' in item)
      .map((item) => ('str' in item ? item.str : ''))
      .join('');
    expect(strings).toContain('Before');
    expect(strings).toContain('After');
    expect(strings).toContain('Note content');
    expect(strings).not.toContain('\uFFFC');
  } finally {
    await pdf.loadingTask.destroy();
  }
});

for (const separator of [
  '',
  '<w:p/>',
  '<w:p><w:r><w:rPr><w:vanish/></w:rPr><w:separator/></w:r></w:p>',
  null,
]) {
  test(`PDF distinguishes missing and empty separator stories: ${separator}`, async () => {
    const result = await exportPdf(mixedSeparatorDocx(separator), { useSystemFonts: false });
    expect(result.diagnostics).toEqual([]);
    const parsed = await PDFDocument.load(result.bytes);
    const commands = parsed.context
      .enumerateIndirectObjects()
      .flatMap(([, object]) =>
        object instanceof PDFRawStream
          ? [new TextDecoder().decode(decodePDFRawStream(object).decode())]
          : []
      )
      .filter((stream) => stream.includes(' Tm '))
      .join('\n');
    expect([...commands.matchAll(/144 0\.48 re f/g)]).toHaveLength(separator === null ? 1 : 0);
    expect(parsed.getPageCount()).toBe(1);
  });
}

// Two sections whose endnotes (endnotePr pos sectEnd, ECMA-376 Part 1, 17.11.4 and 17.11.22)
// end on one page: each run of endnotes keeps its own separator rule.
test('PDF draws one separator rule for each endnote run on the page', async () => {
  const rel = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
  const section = (continuous: boolean) =>
    `<w:sectPr>${continuous ? '<w:type w:val="continuous"/>' : ''}</w:sectPr>`;
  const bytes = docx(
    `<w:p><w:pPr>${section(false)}</w:pPr><w:r><w:t>One</w:t><w:endnoteReference w:id="1"/></w:r></w:p>` +
      `<w:p><w:r><w:t>Two</w:t><w:endnoteReference w:id="2"/></w:r></w:p>${section(true)}`,
    {
      'word/_rels/document.xml.rels':
        '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
        `<Relationship Id="en" Type="${rel}/endnotes" Target="endnotes.xml"/>` +
        `<Relationship Id="st" Type="${rel}/settings" Target="settings.xml"/></Relationships>`,
      'word/settings.xml': `<w:settings xmlns:w="${W}"><w:endnotePr><w:pos w:val="sectEnd"/></w:endnotePr></w:settings>`,
      'word/endnotes.xml':
        `<w:endnotes xmlns:w="${W}"><w:endnote w:type="separator" w:id="-1"><w:p>${marker('FF0000')}</w:p></w:endnote>` +
        [1, 2]
          .map(
            (id) =>
              `<w:endnote w:id="${id}"><w:p><w:r><w:endnoteRef/><w:t>Endnote ${id}</w:t></w:r></w:p></w:endnote>`
          )
          .join('') +
        '</w:endnotes>',
    }
  );
  const result = await exportPdf(bytes, { useSystemFonts: false });
  expect(result.diagnostics).toEqual([]);
  const parsed = await PDFDocument.load(result.bytes);
  expect(parsed.getPageCount()).toBe(1);
  const commands = parsed.context
    .enumerateIndirectObjects()
    .flatMap(([, object]) =>
      object instanceof PDFRawStream
        ? [new TextDecoder().decode(decodePDFRawStream(object).decode())]
        : []
    )
    .join('\n');
  const rules = [...commands.matchAll(/1 0 0 rg ([\d.-]+) ([\d.-]+) 144 [\d.]+ re f/g)];
  expect(rules).toHaveLength(2);
  expect(Number(rules[0]![2])).toBeGreaterThan(Number(rules[1]![2]));
});
