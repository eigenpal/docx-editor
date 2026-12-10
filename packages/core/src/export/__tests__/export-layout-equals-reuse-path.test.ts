// A byte export lays a document out once and keeps no state for a later revision. It takes
// export-only shortcuts: a fixed block-limit step in the footnote reserve search, breaks kept
// between the rounds of that search, section results replayed between complete rounds, and
// layout keys from node identity. The pages must stay the pages of a session that keeps its
// state across revisions, as the editor does.
//
// The documents cite footnotes (`w:footnoteReference`, CT_FtnEdnRef, ECMA-376 Part 1,
// 17.11.14), chain `w:keepNext` and `w:keepLines` (CT_OnOff, 17.3.1.15 and 17.3.1.14), start
// sections (`w:sectPr`, CT_SectPr, 17.6.18) of each `w:type` (CT_SectType, 17.6.22) with page number
// restarts (`w:pgNumType`, CT_PageNumber, 17.6.12), and split a table (`w:tbl`, CT_Tbl,
// 17.4.37) with footnotes in its cells across pages.

import { describe, expect, test } from 'bun:test';
import { openDocumentForExport } from '../export-session.ts';
import {
  createFootnoteDocx,
  longFootnoteDocx,
  sectPr,
  seeded,
  SENTENCE,
} from './footnote-export-docx-fixture.ts';
import type { SemanticLayout } from '../../layout/semantic-records.ts';

async function layoutOf(bytes: Uint8Array, reuseAcrossRevisions: boolean): Promise<SemanticLayout> {
  const opened = openDocumentForExport(bytes, { reuseAcrossRevisions });
  if (!opened.ok) throw new Error(`The document did not open: ${String(opened.reason)}`);
  try {
    return await opened.session.layout();
  } finally {
    opened.session.dispose();
  }
}

/** Lay `bytes` out on both paths and require the same pages. Return the export layout. */
async function expectSamePages(bytes: Uint8Array): Promise<SemanticLayout> {
  const exported = await layoutOf(bytes, false);
  const retained = await layoutOf(bytes, true);
  expect(exported.pages.length).toBe(retained.pages.length);
  // Page by page first, so a failure names the first page that differs.
  for (let index = 0; index < exported.pages.length; index += 1) {
    expect(JSON.stringify(exported.pages[index])).toBe(JSON.stringify(retained.pages[index]));
  }
  return exported;
}

const pagesWithFootnotes = (layout: SemanticLayout): number =>
  layout.pages.filter((page) => (page.footnotes?.notes.length ?? 0) > 0).length;

/** Text paragraphs where chains of `w:keepNext` end at a cited paragraph. */
function keepChainDocx(paragraphs: number, seed: number): Uint8Array {
  const rnd = seeded(seed);
  const docx = createFootnoteDocx();
  const body: string[] = [];
  while (body.length < paragraphs) {
    const roll = rnd();
    if (roll < 0.35) {
      // A chain of two to four headings kept with a cited paragraph.
      const links = 2 + Math.floor(rnd() * 3);
      for (let link = 0; link < links; link += 1) {
        body.push(docx.paragraph(`Heading ${body.length}`, { pPr: '<w:keepNext/>' }));
      }
      body.push(
        docx.paragraph(SENTENCE.repeat(2 + Math.floor(rnd() * 4)), {
          after: docx.noteReference(1 + Math.floor(rnd() * 4)),
        })
      );
    } else if (roll < 0.5) {
      // A long paragraph kept on one page that cites two notes.
      body.push(
        docx.paragraph(SENTENCE.repeat(6 + Math.floor(rnd() * 6)), {
          pPr: '<w:keepLines/>',
          after: docx.noteReference(2) + docx.noteReference(1),
        })
      );
    } else {
      body.push(docx.paragraph(SENTENCE.repeat(1 + Math.floor(rnd() * 4))));
    }
  }
  return docx.bytes(body.join(''));
}

/** Sections of each break type with page restarts and page fields in the body. */
function sectionsDocx(sections: number, perSection: number, seed: number): Uint8Array {
  const rnd = seeded(seed);
  const docx = createFootnoteDocx();
  const body: string[] = [];
  const kinds = [
    { type: 'nextPage', pageStart: 1 },
    { type: 'continuous' },
    { type: 'nextPage' },
    { type: 'continuous', columns: 2 },
    { type: 'oddPage', pageStart: 5 },
  ];
  for (let section = 0; section < sections; section += 1) {
    body.push(
      docx.paragraph(`Section ${section}, page `, {
        after:
          '<w:fldSimple w:instr=" PAGE "/><w:r><w:t xml:space="preserve"> of </w:t></w:r>' +
          '<w:fldSimple w:instr=" NUMPAGES "/><w:r><w:t xml:space="preserve">, section pages </w:t></w:r>' +
          '<w:fldSimple w:instr=" SECTIONPAGES "/>',
      })
    );
    for (let index = 1; index < perSection; index += 1) {
      const after = rnd() < 0.3 ? docx.noteReference(1 + Math.floor(rnd() * 3)) : '';
      const last = index === perSection - 1 && section < sections - 1;
      // The next section's `w:type` sits on the `w:sectPr` that ends this one.
      const next = kinds[(section + 1) % kinds.length]!;
      body.push(
        docx.paragraph(SENTENCE.repeat(1 + Math.floor(rnd() * 4)), {
          after,
          ...(last ? { pPr: sectPr(next) } : {}),
        })
      );
    }
  }
  return docx.bytes(body.join(''), sectPr({ type: 'nextPage' }));
}

/** Text, then a table whose rows cite footnotes in their cells and cross pages. */
function tableDocx(rows: number, seed: number): Uint8Array {
  const rnd = seeded(seed);
  const docx = createFootnoteDocx();
  const cell = (content: string) =>
    `<w:tc><w:tcPr><w:tcW w:w="4500" w:type="dxa"/></w:tcPr>${content}</w:tc>`;
  const tableRows: string[] = [
    `<w:tr><w:trPr><w:tblHeader/></w:trPr>${cell(docx.paragraph('Term'))}${cell(docx.paragraph('Meaning'))}</w:tr>`,
  ];
  for (let row = 0; row < rows; row += 1) {
    const after = row % 3 === 1 ? docx.noteReference(1 + Math.floor(rnd() * 3)) : '';
    tableRows.push(
      `<w:tr>${cell(docx.paragraph(`Term ${row}`))}` +
        `${cell(docx.paragraph(SENTENCE.repeat(1 + Math.floor(rnd() * 3)), { after }))}</w:tr>`
    );
  }
  const text = (count: number) =>
    Array.from({ length: count }, () =>
      docx.paragraph(SENTENCE.repeat(2), { after: rnd() < 0.3 ? docx.noteReference(2) : '' })
    ).join('');
  const table =
    '<w:tbl><w:tblPr><w:tblW w:w="9000" w:type="dxa"/><w:tblLayout w:type="fixed"/></w:tblPr>' +
    '<w:tblGrid><w:gridCol w:w="4500"/><w:gridCol w:w="4500"/></w:tblGrid>' +
    `${tableRows.join('')}</w:tbl>`;
  return docx.bytes(text(30) + table + text(30) + table + text(10));
}

describe('a byte export lays out the pages of a session that keeps its state', () => {
  test('one long section with footnotes past the finest block limit grid', async () => {
    // More than eight steps of 64 blocks, so the coarse grid step and the fixed one differ.
    const layout = await expectSamePages(longFootnoteDocx(720, 4, 5));
    expect(layout.pages.length).toBeGreaterThan(60);
    expect(pagesWithFootnotes(layout)).toBeGreaterThan(40);
  });

  test('keep chains and kept lines next to footnote references', async () => {
    const layout = await expectSamePages(keepChainDocx(640, 3));
    expect(layout.pages.length).toBeGreaterThan(30);
    expect(pagesWithFootnotes(layout)).toBeGreaterThan(20);
  });

  test('sections of each break type with page restarts and page-count fields', async () => {
    const layout = await expectSamePages(sectionsDocx(10, 40, 9));
    expect(layout.pages.length).toBeGreaterThan(15);
    expect(pagesWithFootnotes(layout)).toBeGreaterThan(8);
  });

  test('a table with footnotes in its cells that crosses pages', async () => {
    const layout = await expectSamePages(tableDocx(70, 13));
    expect(layout.pages.length).toBeGreaterThan(8);
    expect(pagesWithFootnotes(layout)).toBeGreaterThan(5);
  });
});
