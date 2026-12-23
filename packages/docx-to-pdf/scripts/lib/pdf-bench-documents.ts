/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/docx-to-pdf/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
import { strToU8, zipSync } from 'fflate';

export interface BenchDocument {
  readonly docx: Uint8Array;
  /** The text of each page in reading order. The checks compare the PDF with this list. */
  readonly pages: readonly string[];
}

export const BENCH_DOCUMENTS = ['repeated', 'varied'] as const;
export type BenchDocumentName = (typeof BENCH_DOCUMENTS)[number];

const PARAGRAPHS = 8;
const WORDS = 40;
const ROWS = 4;
const COLUMNS = 3;

/** A small seeded generator, so each run and each machine builds the same bytes. */
function seeded(seed: number): (below: number) => number {
  let state = seed;
  return (below) => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return Math.floor((state / 2 ** 32) * below);
  };
}

function makeWords(count: number): string[] {
  const random = seeded(1);
  const letters = 'eeettaaooiinnsshhrrddlucmfwygpbvk';
  return Array.from({ length: count }, () =>
    Array.from({ length: 5 + random(5) }, () => letters[random(letters.length)]).join('')
  );
}

/** The same letters in another order: new words with almost the same width. */
function rearrange(words: readonly string[], page: number): string[] {
  const random = seeded(page + 1);
  return words.map((word) => {
    const letters = word.split('');
    for (let last = letters.length - 1; last > 0; last--) {
      const other = random(last + 1);
      [letters[last], letters[other]] = [letters[other]!, letters[last]!];
    }
    return letters.join('');
  });
}

const run = (text: string, properties = '') =>
  `<w:r>${properties}<w:t xml:space="preserve">${text}</w:t></w:r>`;

/**
 * One page: a page number line, paragraphs with a bold phrase, and a bordered table.
 *
 * ECMA-376 Part 1, 17.3.1.23 pageBreakBefore (CT_OnOff) starts each page, so the expected page
 * count does not come from the converter. A page holds less text than its body area.
 * Part 1, 17.3.2.1 b (CT_OnOff) selects a second face. Part 1, 17.4.37 tbl (CT_Tbl) holds the
 * table. Part 1, 17.4.52 tblLayout (CT_TblLayoutType) fixes the widths of
 * Part 1, 17.4.16 gridCol (CT_TblGridCol).
 */
function pageContent(number: number, words: readonly string[]): { xml: string; text: string } {
  const text: string[] = [`Page ${number}`];
  const blocks = [
    `<w:p>${number > 1 ? '<w:pPr><w:pageBreakBefore/></w:pPr>' : ''}${run(text[0]!)}</w:p>`,
  ];
  for (let index = 0; index < PARAGRAPHS; index++) {
    const own = words.slice(index * WORDS, (index + 1) * WORDS);
    const parts = [own.slice(0, 15), own.slice(15, 20), own.slice(20)].map((part) =>
      part.join(' ')
    );
    blocks.push(
      `<w:p>${run(`${parts[0]} `)}${run(parts[1]!, '<w:rPr><w:b/></w:rPr>')}${run(` ${parts[2]}.`)}</w:p>`
    );
    text.push(`${parts.join(' ')}.`);
  }
  const cells = words.slice(PARAGRAPHS * WORDS);
  const rows = Array.from({ length: ROWS }, (_, row) =>
    cells.slice(row * COLUMNS, (row + 1) * COLUMNS)
  );
  const border = 'w:val="single" w:sz="4" w:space="0" w:color="auto"';
  blocks.push(
    '<w:tbl><w:tblPr><w:tblW w:w="9000" w:type="dxa"/><w:tblBorders>' +
      `<w:top ${border}/><w:bottom ${border}/><w:insideH ${border}/>` +
      '</w:tblBorders><w:tblLayout w:type="fixed"/></w:tblPr><w:tblGrid>' +
      '<w:gridCol w:w="3000"/>'.repeat(COLUMNS) +
      '</w:tblGrid>' +
      rows
        .map(
          (row) =>
            `<w:tr>${row
              .map(
                (cell) =>
                  `<w:tc><w:tcPr><w:tcW w:w="3000" w:type="dxa"/></w:tcPr><w:p>${run(cell)}</w:p></w:tc>`
              )
              .join('')}</w:tr>`
        )
        .join('') +
      '</w:tbl>'
  );
  text.push(...rows.flat());
  return { xml: blocks.join(''), text: text.join(' ') };
}

const WML = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';
const PACKAGE = 'http://schemas.openxmlformats.org/package/2006';
const OFFICE = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const CONTENT = 'application/vnd.openxmlformats-officedocument.wordprocessingml';

/**
 * Build one of two documents with the same pages, blocks, runs, and letters. `repeated` has the
 * same words on each page. `varied` rearranges the letters of each word on each later page. A
 * cache of words, lines, or paragraphs can help the first document much more than the second.
 *
 * ECMA-376 Part 1, 17.7.5.1 docDefaults (CT_DocDefaults) names a packaged font through
 * Part 1, 17.3.2.26 rFonts (CT_Fonts), so the text needs no substitute. The body ends with the
 * Part 1, 17.6.17 sectPr (CT_SectPr) that sets the page size and margins.
 */
export function benchDocument(name: BenchDocumentName, pages: number): BenchDocument {
  const words = makeWords(PARAGRAPHS * WORDS + ROWS * COLUMNS);
  const content = Array.from({ length: pages }, (_, page) =>
    pageContent(page + 1, name === 'varied' && page > 0 ? rearrange(words, page) : words)
  );
  const parts = {
    '[Content_Types].xml':
      `<Types xmlns="${PACKAGE}/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>` +
      `<Override PartName="/word/document.xml" ContentType="${CONTENT}.document.main+xml"/>` +
      `<Override PartName="/word/styles.xml" ContentType="${CONTENT}.styles+xml"/></Types>`,
    '_rels/.rels':
      `<Relationships xmlns="${PACKAGE}/relationships">` +
      `<Relationship Id="rId1" Type="${OFFICE}/officeDocument" Target="word/document.xml"/></Relationships>`,
    'word/_rels/document.xml.rels':
      `<Relationships xmlns="${PACKAGE}/relationships">` +
      `<Relationship Id="rId1" Type="${OFFICE}/styles" Target="styles.xml"/></Relationships>`,
    'word/styles.xml':
      `<w:styles ${WML}><w:docDefaults><w:rPrDefault><w:rPr>` +
      '<w:rFonts w:ascii="Liberation Sans" w:hAnsi="Liberation Sans"/><w:sz w:val="20"/>' +
      '</w:rPr></w:rPrDefault><w:pPrDefault><w:pPr><w:spacing w:after="80"/></w:pPr></w:pPrDefault>' +
      '</w:docDefaults></w:styles>',
    // ECMA-376 Part 1, 17.2.2 body (CT_Body) permits a table before the section properties. The
    // empty paragraph is a choice: each document ends with a paragraph, not with a table.
    'word/document.xml':
      `<w:document ${WML}><w:body>${content.map(({ xml }) => xml).join('')}<w:p/>` +
      '<w:sectPr><w:pgSz w:w="12240" w:h="15840"/><w:pgMar w:top="1440" w:right="1440" ' +
      'w:bottom="1440" w:left="1440" w:header="720" w:footer="720" w:gutter="0"/></w:sectPr>' +
      '</w:body></w:document>',
  };
  return {
    // A fixed entry time keeps the archive bytes, and so its hash, the same on each run.
    docx: zipSync(
      Object.fromEntries(Object.entries(parts).map(([path, xml]) => [path, strToU8(xml)])),
      { mtime: '2020-01-01T00:00:00' }
    ),
    pages: content.map(({ text }) => text),
  };
}
