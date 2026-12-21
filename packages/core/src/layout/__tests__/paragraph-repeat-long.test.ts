// Long repeated w:p (CT_P, ECMA-376 Part 1 §17.3.1.22) on one editing surface.
// A body clause often has more than 512 characters. Reuse its line break only
// when the runs (w:r, CT_R, §17.3.2.25), their text (w:t, CT_Text, §17.3.3.31),
// the paragraph properties and the geometry all match. Every result must equal
// a fresh layout without a cache.

import { describe, expect, test } from 'bun:test';
import { readOoxmlPart, type OoxmlElement, type OoxmlPart } from '@docx-editor.dev/core/store';
import { createFixedMeasurer, layoutSemanticDocument, type PageGeometry } from '../index.ts';
import { createSessionBreakCache } from '../layout-cache.ts';
import { resolveStoryListItems } from '../list-resolve.ts';
import { buildNumberingIndex } from '../numbering-index.ts';
import { matchingPlainParagraph } from '../paragraph-repeat.ts';
import { measuredParagraphTestRecorder } from '../paragraph-break-request.ts';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const measurer = createFixedMeasurer(6, 14);
const GEOMETRY: PageGeometry = {
  width: 600,
  height: 800,
  margin: { top: 20, right: 20, bottom: 20, left: 20 },
};

function load(body: string): OoxmlPart {
  const result = readOoxmlPart(`<w:document xmlns:w="${W}"><w:body>${body}</w:body></w:document>`, {
    name: '/word/document.xml',
    contentType: 'app/xml',
  });
  if (!result.ok) throw new Error(result.reason);
  return result.part;
}

const lay = (part: OoxmlPart, cache?: ReturnType<typeof createSessionBreakCache<never>>) =>
  layoutSemanticDocument(part, 0, {
    measurer,
    geometry: GEOMETRY,
    ...(cache ? { cache } : {}),
  });

const WORDS = ['service', 'level', 'credit', 'notice', 'period', 'report', 'measure', 'window'];
/** Deterministic clause text of exactly `length` UTF-16 units. */
function clause(length: number, seed = 0): string {
  let text = '';
  for (let i = seed; text.length < length; i++) text += WORDS[i % WORDS.length] + ' ';
  return text.slice(0, length);
}

const run = (text: string, rPr = '') =>
  `<w:r>${rPr ? `<w:rPr>${rPr}</w:rPr>` : ''}<w:t xml:space="preserve">${text}</w:t></w:r>`;
const paragraph = (runs: string, pPr = '') =>
  `<w:p>${pPr ? `<w:pPr>${pPr}</w:pPr>` : ''}${runs}</w:p>`;

/** Lay out once with a fresh surface cache. Return the measured paragraph count. */
function measured(part: OoxmlPart): number {
  const expected = lay(part).pages;
  const log = measuredParagraphTestRecorder();
  try {
    expect(lay(part, createSessionBreakCache<never>()).pages).toEqual(expected);
    return log.paragraphIds.length;
  } finally {
    log.dispose();
  }
}

describe('long repeated paragraphs', () => {
  test('breaks a repeated 2,000-character clause once and keeps each copy in place', () => {
    const long = paragraph(run(clause(1200)) + run(clause(800, 3), '<w:b/>'));
    expect(measured(load((long + paragraph(run('between'))).repeat(4)))).toBe(2);
  });

  test('measures every clause above the bound', () => {
    const long = paragraph(run(clause(2500)) + run(clause(1700, 5)));
    expect(measured(load(long.repeat(3)))).toBe(3);
  });

  test('measures clauses that differ only in the last character or a run boundary', () => {
    const text = clause(1500);
    const part = load(
      paragraph(run(text)) +
        paragraph(run(text.slice(0, -1) + 'X')) +
        paragraph(run(text.slice(0, 700)) + run(text.slice(700))) +
        paragraph(run(text.slice(0, 701)) + run(text.slice(701))) +
        paragraph(run(text)) +
        paragraph(run(text.slice(0, 700)) + run(text.slice(700)))
    );
    expect(measured(part)).toBe(4);
  });

  test('measures clauses again for other run or paragraph properties', () => {
    const text = clause(1500);
    const part = load(
      paragraph(run(text)) +
        paragraph(run(text, '<w:sz w:val="28"/>')) +
        paragraph(run(text), '<w:ind w:left="720"/>') +
        paragraph(run(text), '<w:jc w:val="both"/>') +
        paragraph(run(text), '<w:ind w:left="720"/>') +
        paragraph(run(text, '<w:sz w:val="28"/>'))
    );
    expect(measured(part)).toBe(4);
  });

  test('keeps the marker of each long list item when its counter gains a digit', () => {
    // w:numPr (CT_NumPr, §17.3.1.19) selects w:num (CT_Num, §17.9.15).
    // w:start (CT_DecimalNumber, §17.9.25) and w:lvlText (CT_LevelText,
    // §17.9.11) determine each marker independently of the repeated w:t.
    const numbering = readOoxmlPart(
      '<w:numbering xmlns:w="' +
        W +
        '"><w:abstractNum w:abstractNumId="0"><w:lvl w:ilvl="0">' +
        '<w:start w:val="9"/><w:numFmt w:val="decimal"/><w:lvlText w:val="%1."/>' +
        '</w:lvl></w:abstractNum><w:num w:numId="1"><w:abstractNumId w:val="0"/></w:num></w:numbering>',
      { name: '/word/numbering.xml', contentType: 'app/xml' }
    );
    if (!numbering.ok) throw new Error(numbering.reason);
    const props = '<w:numPr><w:ilvl w:val="0"/><w:numId w:val="1"/></w:numPr>';
    const part = load(paragraph(run(clause(920)), props).repeat(3));
    const body = part.root.children.find(
      (child): child is OoxmlElement => child.kind !== 'textValue' && child.localName === 'body'
    )!;
    const items = body.children.filter(
      (child): child is OoxmlElement => child.kind === 'paragraph'
    );
    const listItems = resolveStoryListItems(
      items,
      buildNumberingIndex(numbering.part.root),
      undefined
    );
    const options = { measurer, listItems, geometry: GEOMETRY };
    const expected = layoutSemanticDocument(part, 0, options);
    const actual = layoutSemanticDocument(part, 0, {
      ...options,
      cache: createSessionBreakCache<never>(),
    });
    expect(actual.pages).toEqual(expected.pages);
    const markers = actual.pages.flatMap((page) =>
      page.fragments.flatMap((f) => (f.kind === 'paragraph' && f.marker ? [f.marker.text] : []))
    );
    expect(markers).toEqual(['9.', '10.', '11.']);
  });

  test('measures a clause again in a cell of another width', () => {
    const text = clause(900);
    const cell = (width: number) =>
      `<w:tc><w:tcPr><w:tcW w:w="${width}" w:type="dxa"/></w:tcPr>${paragraph(run(text))}</w:tc>`;
    const table =
      '<w:tbl><w:tblPr><w:tblLayout w:type="fixed"/></w:tblPr>' +
      '<w:tblGrid><w:gridCol w:w="3000"/><w:gridCol w:w="5000"/></w:tblGrid>' +
      `<w:tr>${cell(3000)}${cell(5000)}</w:tr><w:tr>${cell(3000)}${cell(5000)}</w:tr></w:tbl>`;
    const part = load(paragraph(run(text)) + table + paragraph(run(text)));
    expect(measured(part)).toBe(3);
  });

  test('an edited copy breaks again and the other copies keep their own ranges', () => {
    const text = clause(1800);
    const cache = createSessionBreakCache<never>();
    const before = load(paragraph(run(text)).repeat(3));
    expect(lay(before, cache).pages).toEqual(lay(before).pages);
    const after = load(
      paragraph(run(text)) + paragraph(run(text.replace('notice', 'NOTICE'))) + paragraph(run(text))
    );
    const expected = lay(after).pages;
    const log = measuredParagraphTestRecorder();
    try {
      expect(lay(after, cache).pages).toEqual(expected);
      // A new parse gives new nodes. The unchanged copies reuse the break
      // of the earlier revision. Only the edited copy breaks again.
      expect(log.paragraphIds).toHaveLength(1);
    } finally {
      log.dispose();
    }
  });

  test('table AutoFit reuse keeps its own 512-character bound', () => {
    const paragraphs = (text: string) => {
      const body = load(paragraph(run(text)).repeat(2)).root.children.find(
        (child) => child.kind === 'body'
      ) as OoxmlElement;
      return body.children.filter((child) => child.kind === 'paragraph') as OoxmlElement[];
    };
    const owner = {};
    const [shortA, shortB] = paragraphs(clause(512));
    expect(matchingPlainParagraph(owner, shortA!)).toBeUndefined();
    expect(matchingPlainParagraph(owner, shortB!)).toBe(shortA!);
    const [longA, longB] = paragraphs(clause(513));
    expect(matchingPlainParagraph(owner, longA!)).toBeUndefined();
    expect(matchingPlainParagraph(owner, longB!)).toBeUndefined();
  });
});
