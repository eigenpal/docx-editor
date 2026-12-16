import { describe, expect, test } from 'bun:test';
import { zipSync, strToU8 } from 'fflate';
import type { PageRecord } from '../semantic-records.ts';
import { readOoxmlPackage } from '../../store/package/ooxml-package.ts';
import { resolveNotesPart } from '../../store/package/note-references.ts';
import {
  resolveEndnoteProperties,
  resolveFootnoteProperties,
} from '../../store/package/note-properties.ts';
import { createFixedMeasurer } from '../fixed-measurer.ts';
import { createLayoutSession } from '../layout-session.ts';
import { layoutSemanticDocument } from '../semantic-layout.ts';
import { applyTreeOp } from '../../store/store/tree-ops.ts';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const CT = 'http://schemas.openxmlformats.org/package/2006/content-types';
const REL = 'http://schemas.openxmlformats.org/package/2006/relationships';
/** Page height; the note area is a 12pt separator plus one 12pt note line. */
const PAGE = 100;
const AREA_TOP = PAGE - 24;
const LINE = 12;

const run = (text: string) => `<w:r><w:rPr><w:sz w:val="22"/></w:rPr>${text}</w:r>`;
const p = (text: string, after = 0, height = LINE, keepNext = false) =>
  `<w:p><w:pPr>${keepNext ? '<w:keepNext/>' : ''}<w:spacing w:before="0" w:after="${after * 20}" w:line="${height * 20}" w:lineRule="exact"/></w:pPr>${run(text)}</w:p>`;

/** `null` stands for a document that declares no compatibility mode. */
function load(body: string, declared: number | null = 15, separator = '<w:separator/>') {
  const compatibilityMode = declared ?? undefined;
  const entries = {
    '[Content_Types].xml': `<Types xmlns="${CT}"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/><Override PartName="/word/footnotes.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.footnotes+xml"/></Types>`,
    '_rels/.rels': `<Relationships xmlns="${REL}"><Relationship Id="rId1" Type="${R}/officeDocument" Target="word/document.xml"/></Relationships>`,
    'word/_rels/document.xml.rels': `<Relationships xmlns="${REL}"><Relationship Id="rIdFn" Type="${R}/footnotes" Target="footnotes.xml"/></Relationships>`,
    'word/document.xml': `<w:document xmlns:w="${W}"><w:body>${body}<w:sectPr><w:pgSz w:w="4000" w:h="${PAGE * 20}"/><w:pgMar w:top="0" w:right="0" w:bottom="0" w:left="0"/></w:sectPr></w:body></w:document>`,
    'word/footnotes.xml': `<w:footnotes xmlns:w="${W}"><w:footnote w:type="separator" w:id="-1">${p(separator)}</w:footnote><w:footnote w:type="continuationSeparator" w:id="0">${p('<w:continuationSeparator/>')}</w:footnote><w:footnote w:id="1">${p('<w:t>Note</w:t>')}</w:footnote></w:footnotes>`,
  };
  const bytes = zipSync(
    Object.fromEntries(Object.entries(entries).map(([k, v]) => [k, strToU8(v)]))
  );
  const loaded = readOoxmlPackage(bytes);
  if (!loaded.ok) throw Error(loaded.reason);
  const part = loaded.package.parts.get(loaded.package.mainDocumentPart)!;
  const fn = resolveFootnoteProperties(undefined, undefined);
  const en = resolveEndnoteProperties(undefined, undefined);
  const measurer = createFixedMeasurer(5, LINE);
  const options = (session = createLayoutSession()) => ({
    measurer,
    session,
    compatibilityMode,
    notes: {
      compatibilityMode,
      footnotesPart: resolveNotesPart(loaded.package, 'footnote'),
      endnotesPart: null,
      documentFootnoteProps: fn,
      footnotePropsBySection: [fn],
      documentEndnoteProps: en,
      endnotePropsBySection: [en],
      measurer,
      producer: 'footnote-space-after-fit-test',
    },
  });
  return { part, options };
}

function layout(body: string, declared: number | null = 15) {
  const { part, options } = load(body, declared);
  return layoutSemanticDocument(part, 1, options());
}

const pageOf = (pages: readonly PageRecord[], text: string): number =>
  pages.findIndex((page) =>
    page.fragments.some(
      (fragment) =>
        fragment.kind === 'paragraph' &&
        fragment.lines.some((line) => line.spans.some((span) => span.text.includes(text)))
    )
  );

describe('space after above a footnote area', () => {
  // A spacer pushes the contested line so `room` points remain between its box and the area.
  const spacer = (room: number) => p('<w:t>Spacer</w:t>', 0, AREA_TOP - room - LINE);

  test('a citing line stays only when its space after fits too', () => {
    const cited = (room: number, after: number) =>
      layout(spacer(room) + p('<w:t>Cited</w:t><w:footnoteReference w:id="1"/>', after));
    expect(pageOf(cited(5, 10).pages, 'Cited')).toBe(1);
    expect(pageOf(cited(10, 10).pages, 'Cited')).toBe(0);
    expect(pageOf(cited(1, 0).pages, 'Cited')).toBe(0);
  });

  test('a plain closing line above the notes needs its space after', () => {
    const plain = (room: number, after: number) =>
      layout(
        p('<w:t>Opening</w:t><w:footnoteReference w:id="1"/>') +
          p('<w:t>Spacer</w:t>', 0, AREA_TOP - room - 2 * LINE) +
          p('<w:t>Closing</w:t>', after) +
          p('<w:t>Next</w:t>')
      );
    expect(pageOf(plain(5, 10).pages, 'Closing')).toBe(1);
    expect(pageOf(plain(12, 10).pages, 'Closing')).toBe(0);
  });

  test('a citation in a table cell makes the closing space after count', () => {
    const cell = (text: string) =>
      `<w:tbl><w:tblPr><w:tblW w:w="2000" w:type="dxa"/></w:tblPr><w:tblGrid><w:gridCol w:w="2000"/></w:tblGrid><w:tr><w:tc><w:tcPr><w:tcW w:w="2000" w:type="dxa"/></w:tcPr>${p(text)}</w:tc></w:tr></w:tbl>`;
    const tabled = (room: number, cite = true) =>
      layout(
        cell(`<w:t>Opening</w:t>${cite ? '<w:footnoteReference w:id="1"/>' : ''}`) +
          p('<w:t>Spacer</w:t>', 0, AREA_TOP - room - 2 * LINE) +
          p('<w:t>Closing</w:t>', 10) +
          p('<w:t>Next</w:t>')
      ).pages;
    expect(pageOf(tabled(5), 'Closing')).toBe(1);
    expect(pageOf(tabled(12), 'Closing')).toBe(0);
    // Without the citation no note area opens, and the space after stays out of the fit.
    expect(pageOf(tabled(5, false), 'Closing')).toBe(0);
  });

  test('a kept heading moves with a successor whose space after does not fit', () => {
    // Opening, spacer, heading and body leave `room` points above the note area.
    const kept = (room: number, cite = true) =>
      layout(
        p(`<w:t>Opening</w:t>${cite ? '<w:footnoteReference w:id="1"/>' : ''}`) +
          p('<w:t>Spacer</w:t>', 0, AREA_TOP - room - 3 * LINE) +
          p('<w:t>Heading</w:t>', 0, LINE, true) +
          p('<w:t>Body</w:t>', 10) +
          p('<w:t>Next</w:t>')
      ).pages;
    const moved = kept(5);
    expect(pageOf(moved, 'Heading')).toBe(1);
    expect(pageOf(moved, 'Body')).toBe(1);
    const stays = kept(12);
    expect(pageOf(stays, 'Heading')).toBe(0);
    expect(pageOf(stays, 'Body')).toBe(0);
    // Without a citation there is no note area, and the space after stays out of the fit.
    expect(pageOf(kept(5, false), 'Heading')).toBe(0);
  });

  test('a kept heading moves with a successor that cites the page note', () => {
    // The body carries the page's only citation, so its own line makes the page cite it.
    const pages = layout(
      p('<w:t>Opening</w:t>') +
        p('<w:t>Spacer</w:t>', 0, AREA_TOP - 5 - 3 * LINE) +
        p('<w:t>Heading</w:t>', 0, LINE, true) +
        p('<w:t>Body</w:t><w:footnoteReference w:id="1"/>', 10) +
        p('<w:t>Next</w:t>')
    ).pages;
    expect(pageOf(pages, 'Heading')).toBe(1);
    expect(pageOf(pages, 'Body')).toBe(1);
  });

  test('a kept pair before a page break keeps the space after of its last member', () => {
    const pages = layout(
      p('<w:t>Opening</w:t><w:footnoteReference w:id="1"/>') +
        p('<w:t>Spacer</w:t>', 0, AREA_TOP - 5 - 3 * LINE) +
        p('<w:t>Heading</w:t>', 0, LINE, true) +
        p('<w:t>Body</w:t>', 10, LINE, true) +
        '<w:p><w:pPr><w:pageBreakBefore/></w:pPr><w:r><w:t>Later</w:t></w:r></w:p>'
    ).pages;
    expect(pageOf(pages, 'Heading')).toBe(1);
    expect(pageOf(pages, 'Body')).toBe(1);
  });

  test('a kept paragraph gives its last line to a successor whose space after does not fit', () => {
    // From compatibility mode 15 a kept paragraph that may split gives its successor its last
    // line rather than moving whole; the successor's space after decides it here too.
    const pages = layout(
      p('<w:t>Opening</w:t><w:footnoteReference w:id="1"/>') +
        p('<w:t>Spacer</w:t>', 0, AREA_TOP - 2 - 6 * LINE) +
        p(
          '<w:t>Ka</w:t><w:br/><w:t>Kb</w:t><w:br/><w:t>Kc</w:t><w:br/><w:t>Kd</w:t>',
          0,
          LINE,
          true
        ) +
        p('<w:t>Body</w:t>', 10) +
        p('<w:t>Next</w:t>'),
      15
    ).pages;
    expect(pageOf(pages, 'Ka')).toBe(0);
    expect(pageOf(pages, 'Kc')).toBe(1);
    expect(pageOf(pages, 'Kd')).toBe(1);
    expect(pageOf(pages, 'Body')).toBe(1);
  });

  test('a page without a citation keeps the space after out of the fit', () => {
    const pages = layout(
      p('<w:t>Spacer</w:t>', 0, PAGE - 2 * LINE) +
        p('<w:t>Closing</w:t>', 10) +
        p('<w:t>Next</w:t>')
    ).pages;
    expect(pageOf(pages, 'Closing')).toBe(0);
  });
});

describe('space after above a footnote area in legacy modes', () => {
  // Legacy modes let a paragraph that cites nothing carry its space after into the area.
  for (const mode of [null, 12, 14]) {
    test(`mode ${mode}: a plain closing line keeps its place`, () => {
      const pages = layout(
        p('<w:t>Opening</w:t><w:footnoteReference w:id="1"/>') +
          p('<w:t>Spacer</w:t>', 0, AREA_TOP - 4 - 2 * LINE) +
          p('<w:t>Closing</w:t>', 10) +
          p('<w:t>Next</w:t>'),
        mode
      ).pages;
      expect(pageOf(pages, 'Closing')).toBe(0);
      expect(pageOf(pages, 'Next')).toBe(1);
    });

    test(`mode ${mode}: a kept heading stays with a successor that stays`, () => {
      const pages = layout(
        p('<w:t>Opening</w:t><w:footnoteReference w:id="1"/>') +
          p('<w:t>Spacer</w:t>', 0, AREA_TOP - 4 - 3 * LINE) +
          p('<w:t>Heading</w:t>', 0, LINE, true) +
          p('<w:t>Body</w:t>', 10) +
          p('<w:t>Next</w:t>'),
        mode
      ).pages;
      expect(pageOf(pages, 'Heading')).toBe(0);
      expect(pageOf(pages, 'Body')).toBe(0);
    });

    test(`mode ${mode}: a citing line still needs its space after`, () => {
      const pages = layout(
        p('<w:t>Opening</w:t>') +
          p('<w:t>Spacer</w:t>', 0, AREA_TOP - 4 - 3 * LINE) +
          p('<w:t>Heading</w:t>', 0, LINE, true) +
          p('<w:t>Body</w:t><w:footnoteReference w:id="1"/>', 10) +
          p('<w:t>Next</w:t>'),
        mode
      ).pages;
      expect(pageOf(pages, 'Heading')).toBe(1);
      expect(pageOf(pages, 'Body')).toBe(1);
    });
  }
});

test('a retained session matches a cold pass as a citing paragraph grows', () => {
  // The citing opening paragraph wraps as it grows and pushes the closing paragraph down
  // across its space-after threshold above the note area.
  const doc = load(
    p('<w:t xml:space="preserve">Opening </w:t><w:footnoteReference w:id="1"/>') +
      p('<w:t>Spacer</w:t>', 0, AREA_TOP - 20 - 2 * LINE) +
      p('<w:t>Closing</w:t>', 10) +
      p('<w:t>Next</w:t>')
  );
  let part = doc.part;
  const session = createLayoutSession();
  let result = layoutSemanticDocument(part, 1, doc.options(session));
  const opening = result.pages[0]!.fragments[0]!;
  if (opening.kind !== 'paragraph') throw new Error('expected a paragraph');
  for (let index = 0; index < 50; index++) {
    const edit = applyTreeOp(part, {
      op: 'insertText',
      paragraphId: opening.paragraphId,
      offset: index,
      text: 'w',
    });
    if (!edit.ok) throw new Error(edit.reason);
    part = edit.part;
    result = layoutSemanticDocument(part, 2 + index, doc.options(session));
    expect(result.pages).toEqual(layoutSemanticDocument(part, 2 + index, doc.options()).pages);
  }
  expect(pageOf(result.pages, 'Closing')).toBe(1);
});

for (const mode of [15, 14]) {
  test(`mode ${mode}: a retained session matches a cold pass as a kept pair nears the area`, () => {
    // The citing opening paragraph wraps as it grows and pushes a kept heading and its
    // successor down across the successor's space-after threshold above the note area.
    const doc = load(
      p('<w:t xml:space="preserve">Opening </w:t><w:footnoteReference w:id="1"/>') +
        p('<w:t>Spacer</w:t>', 0, AREA_TOP - 20 - 3 * LINE) +
        p('<w:t>Heading</w:t>', 0, LINE, true) +
        p('<w:t>Body</w:t>', 10) +
        p('<w:t>Next</w:t>'),
      mode
    );
    let part = doc.part;
    const session = createLayoutSession();
    let result = layoutSemanticDocument(part, 1, doc.options(session));
    const opening = result.pages[0]!.fragments[0]!;
    if (opening.kind !== 'paragraph') throw new Error('expected a paragraph');
    for (let index = 0; index < 50; index++) {
      const edit = applyTreeOp(part, {
        op: 'insertText',
        paragraphId: opening.paragraphId,
        offset: index,
        text: 'w',
      });
      if (!edit.ok) throw new Error(edit.reason);
      part = edit.part;
      result = layoutSemanticDocument(part, 2 + index, doc.options(session));
      expect(result.pages).toEqual(layoutSemanticDocument(part, 2 + index, doc.options()).pages);
      expect(pageOf(result.pages, 'Heading')).toBe(pageOf(result.pages, 'Body'));
    }
    // Legacy modes let the successor's space after cross the area, so the pair stays.
    expect(pageOf(result.pages, 'Heading')).toBe(mode === 15 ? 1 : 0);
  });
}

describe('a footnote cited only by a floating table', () => {
  const table = (cite: boolean) =>
    '<w:tbl><w:tblPr><w:tblpPr w:horzAnchor="text" w:vertAnchor="text" w:tblpX="2100" w:tblpY="1"/>' +
    '<w:tblW w:w="1800" w:type="dxa"/></w:tblPr><w:tblGrid><w:gridCol w:w="1800"/></w:tblGrid>' +
    '<w:tr><w:tc>' +
    p('<w:t>Cell</w:t>' + (cite ? '<w:footnoteReference w:id="1"/>' : '')) +
    '</w:tc></w:tr></w:tbl>';
  const before = (room: number, cite = true) =>
    table(cite) + p('<w:t>Anchor</w:t>') + p('<w:t>Spacer</w:t>', 0, AREA_TOP - LINE - room);
  const closing = '<w:t>Closing</w:t>';
  const doubled = p(closing).replace(
    'w:line="240" w:lineRule="exact"',
    'w:line="480" w:lineRule="auto"'
  );
  const tail = p('<w:t>Tail</w:t>');

  for (const [name, paragraph, need] of [
    ['line spacing', doubled, 24],
    ['space after', p(closing, 10), 22],
  ] as const) {
    test(`the last line must fit its ${name} above the note`, () => {
      const pages = layout(before(need - 1) + paragraph + tail).pages;
      expect(pages[0]!.footnotes?.notes.map((n) => n.noteId)).toEqual([1]);
      expect(pageOf(pages, 'Closing')).toBe(1);
      expect(pageOf(layout(before(need) + paragraph + tail).pages, 'Closing')).toBe(0);
      expect(pageOf(layout(before(need - 1, false) + paragraph + tail).pages, 'Closing')).toBe(0);
      expect(pageOf(layout(before(need - 1) + paragraph + tail, 14).pages, 'Closing')).toBe(0);
    });
  }

  test('a retained session drops the citation when its table no longer cites the note', () => {
    const session = createLayoutSession();
    for (const [revision, cite] of [true, false, true].entries()) {
      const doc = load(before(20, cite) + doubled + tail);
      const current = layoutSemanticDocument(doc.part, revision + 1, doc.options(session));
      const fresh = layoutSemanticDocument(doc.part, revision + 1, doc.options());
      expect(current.pages).toEqual(fresh.pages);
      expect(pageOf(current.pages, 'Closing')).toBe(cite ? 1 : 0);
    }
  });

  test('a kept heading moves with a paragraph whose space after crosses the note', () => {
    const body = before(LINE + 20) + p('<w:t>Heading</w:t>', 0, LINE, true) + p(closing, 10) + tail;
    const pages = layout(body).pages;
    expect(pageOf(pages, 'Heading')).toBe(1);
    expect(pageOf(pages, 'Closing')).toBe(1);
  });
});

describe('a footnote below a floating table at a section break', () => {
  // w:tblpPr (CT_TblPPr, ECMA-376 Part 1, 17.4.57) starts the table 15pt
  // down. The rule starts at 82.85pt and the note text at 88pt.
  const body = (height: number, border = 0, suffix = '') =>
    '<w:tbl><w:tblPr><w:tblpPr w:horzAnchor="margin" w:vertAnchor="page" w:tblpX="0" w:tblpY="300"/>' +
    '<w:tblW w:w="4000" w:type="dxa"/></w:tblPr><w:tblGrid><w:gridCol w:w="4000"/></w:tblGrid>' +
    '<w:tr><w:trPr><w:trHeight w:hRule="exact" w:val="' +
    height * 20 +
    '"/></w:trPr><w:tc>' +
    (border
      ? '<w:tcPr><w:tcBorders><w:bottom w:val="single" w:sz="' +
        border * 8 +
        '"/></w:tcBorders></w:tcPr>'
      : '') +
    p('<w:t>Cell</w:t><w:footnoteReference w:id="1"/>') +
    '</w:tc></w:tr></w:tbl>' +
    p('<w:t>Anchor</w:t>') +
    '<w:p><w:pPr><w:spacing w:line="240" w:lineRule="exact"/><w:sectPr><w:pgSz w:w="4000" w:h="2000"/>' +
    '<w:pgMar w:top="0" w:right="0" w:bottom="0" w:left="0"/></w:sectPr></w:pPr>' +
    suffix +
    '</w:p>' +
    p('<w:t>Next</w:t>');

  test('the rule can meet a closing border without moving the note text', () => {
    for (const border of [0, 3]) {
      const pages = layout(body(67, border), 14).pages;
      const first = pages[0]!,
        table = first.fragments[0]!;
      const end = table.box.y + table.box.height;
      expect(pages).toHaveLength(2);
      expect(first.footnotes?.notes.map((note) => note.noteId)).toEqual([1]);
      expect(first.footnotes!.separator!.box.y).toBeGreaterThanOrEqual(end - border);
      expect(first.footnotes!.notes[0]!.box.y).toBeGreaterThanOrEqual(end);
      expect(pages[1]!.footnotes?.notes ?? []).toHaveLength(0);
    }
  });

  test('a taller table leaves no room for the rule, and later modes keep the full separator', () => {
    for (const [height, mode] of [
      [68, 14],
      [67, 15],
    ] as const) {
      const pages = layout(body(height), mode).pages;
      expect(pages[0]!.footnotes?.notes ?? []).toHaveLength(0);
      expect(pages[1]!.footnotes?.notes.map((note) => note.noteId)).toEqual([1]);
    }
  });

  test('a separator with text keeps its entire height', () => {
    const { part, options } = load(body(67), 14, '<w:t>Notes</w:t>');
    const { pages } = layoutSemanticDocument(part, 1, options());
    expect(pages[0]!.footnotes?.notes ?? []).toHaveLength(0);
    expect(pages[1]!.footnotes?.notes.map((note) => note.noteId)).toEqual([1]);
  });

  test('the closing paragraph still reserves space for its text', () => {
    const pages = layout(body(67, 0, run('<w:t>Hint</w:t>')), 14).pages;
    expect(pageOf(pages, 'Hint')).toBe(1);
    expect(pageOf(pages, 'Next')).toBe(2);
  });
});
