// The room a footnote area keeps for the continuation notice footnote
// (`w:footnote w:type="continuationNotice"`, CT_FtnEdn; ECMA-376 Part 1, 17.11.10 and 17.18.33).
// The legacy compatibility modes keep it in every area; mode 15 only where a note continues. A
// notice that the special footnote list of settings.xml does not name (Part 1, 17.11.9) is not
// in use.

import { describe, expect, test } from 'bun:test';
import { collectNoteReferences } from '../../store/package/note-references.ts';
import { readOoxmlPart } from '../../store/package/ooxml-tree.ts';
import {
  listedSpecialFootnoteIds,
  resolveEndnoteProperties,
  resolveFootnoteProperties,
} from '../../store/package/note-properties.ts';
import { createFixedMeasurer } from '../fixed-measurer.ts';
import { createLayoutSession } from '../layout-session.ts';
import { adoptNoticeBuildReasons, keepSeparatorReason } from '../note-continuation-notice.ts';
import { bodyOnlyPage } from '../note-fragment-geometry.ts';
import { fingerprintNotesInput } from '../note-input-fingerprint.ts';
import {
  buildPageRefHits,
  computeFootnoteReserves,
  provisionalNoteMarks,
  type NotePaginationFallbackReason,
} from '../note-pagination.ts';
import { footnoteReservesEqual } from '../note-reserves.ts';
import { caretAt } from '../semantic-interaction.ts';
import { layoutSemanticDocument } from '../semantic-layout.ts';
import type { PageRecord } from '../semantic-records.ts';
import { noticeFixture } from './note-continuation-fixture.ts';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const LINE = 12;

function read(xml: string, name: string) {
  const parsed = readOoxmlPart(xml, { name, contentType: 'application/xml' });
  if (!parsed.ok) throw new Error(parsed.reason);
  return parsed.part;
}

const paragraph = (runs: string, mark = '') =>
  `<w:p><w:pPr><w:spacing w:before="0" w:after="0" w:line="${LINE * 20}" w:lineRule="exact"/>${mark}</w:pPr>${runs}</w:p>`;
const text = (value: string) => `<w:r><w:t>${value}</w:t></w:r>`;
const cite = (id: number) => `<w:r><w:footnoteReference w:id="${id}"/></w:r>`;

interface Fixture {
  readonly mode: number | undefined;
  /** The paragraphs of the notice story; null for a document without one. */
  readonly notice: string | null;
  /** The special footnote list of settings.xml; undefined for a hand-built input without it. */
  readonly listed?: readonly number[];
  readonly bodyParagraphs?: number;
  /** One-based body paragraphs that cite notes 2 and 3. */
  readonly cites?: readonly [number, number];
  /** One-line paragraphs of note 2. */
  readonly firstNoteLines?: number;
  /** The citation of note 2 sits in a one-row table instead of a paragraph. */
  readonly citesFromTable?: boolean;
  /** Extra section properties, such as `w:cols`. */
  readonly section?: string;
  /** The section places its footnotes beneath the text. */
  readonly beneathText?: boolean;
}

/**
 * A page holds 54 lines of 12 pt. Body paragraphs 2 and 58 each cite a note of one line, so
 * page 1 and page 2 each have a footnote area, and no note continues.
 */
function fixture({
  mode,
  notice,
  listed,
  bodyParagraphs = 60,
  cites = [2, 58],
  firstNoteLines = 1,
  citesFromTable = false,
  section = '',
  beneathText = false,
}: Fixture) {
  const row = (content: string) =>
    `<w:tbl><w:tblPr><w:tblW w:w="0" w:type="auto"/></w:tblPr><w:tblGrid><w:gridCol w:w="9360"/></w:tblGrid><w:tr><w:tc><w:tcPr><w:tcW w:w="9360" w:type="dxa"/></w:tcPr>${content}</w:tc></w:tr></w:tbl>`;
  const body = Array.from({ length: bodyParagraphs }, (_, index) => {
    const line = paragraph(
      text(`Body ${index + 1}`) +
        (index + 1 === cites[0] ? cite(2) : index + 1 === cites[1] ? cite(3) : '')
    );
    return citesFromTable && index + 1 === cites[0] ? row(line) : line;
  }).join('');
  const document = read(
    `<w:document xmlns:w="${W}"><w:body>${body}<w:sectPr><w:pgSz w:w="12240" w:h="15840"/><w:pgMar w:top="1440" w:bottom="1440" w:left="1440" w:right="1440"/>${section}</w:sectPr></w:body></w:document>`,
    '/word/document.xml'
  );
  const footnotesPart = read(
    `<w:footnotes xmlns:w="${W}">` +
      `<w:footnote w:type="separator" w:id="-1">${paragraph('<w:r><w:separator/></w:r>')}</w:footnote>` +
      `<w:footnote w:type="continuationSeparator" w:id="0">${paragraph('<w:r><w:continuationSeparator/></w:r>')}</w:footnote>` +
      (notice === null
        ? ''
        : `<w:footnote w:type="continuationNotice" w:id="1">${notice}</w:footnote>`) +
      `<w:footnote w:id="2">${Array.from({ length: firstNoteLines }, (_, line) => paragraph(text(`First note ${line + 1}`))).join('')}</w:footnote>` +
      `<w:footnote w:id="3">${paragraph(text('Second note'))}</w:footnote>` +
      '</w:footnotes>',
    '/word/footnotes.xml'
  );
  const footnotes = resolveFootnoteProperties(beneathText ? { pos: 'beneathText' } : undefined);
  const endnotes = resolveEndnoteProperties();
  const measurer = createFixedMeasurer(5, LINE);
  const options = {
    measurer,
    session: createLayoutSession(),
    compatibilityMode: mode,
    notes: {
      footnotesPart,
      endnotesPart: null,
      ...(listed ? { listedSpecialFootnoteIds: listed } : {}),
      documentFootnoteProps: footnotes,
      documentEndnoteProps: endnotes,
      footnotePropsBySection: [footnotes],
      endnotePropsBySection: [endnotes],
      measurer,
      compatibilityMode: mode,
      producer: 'notice-room',
    },
  };
  return { document, options };
}

const EMPTY_NOTICE = paragraph('');
const TEXT_NOTICE = paragraph(text('Continued'));
const HIDDEN_NOTICE = paragraph('', '<w:rPr><w:vanish/></w:rPr>');

const bodyLines = (page: PageRecord) =>
  page.fragments.reduce(
    (count, block) => count + (block.kind === 'paragraph' ? block.lines.length : 0),
    0
  );

/** The room between the last note and the bottom of the content box. */
function roomBelowNotes(page: PageRecord): number {
  const last = page.footnotes!.notes.at(-1)!;
  return page.contentBox.y + page.contentBox.height - (last.box.y + last.box.height);
}

/** The reserves a pass used give the same reserves when computed again from its layout. */
function reservesReproduce(source: ReturnType<typeof fixture>): boolean {
  const layout = layoutSemanticDocument(source.document, 0, source.options);
  const used = source.options.session.notePageBottomReserves ?? new Map<number, number>();
  const references = collectNoteReferences(source.document);
  const hits = buildPageRefHits(
    references,
    new Map(references.map((reference) => [reference.paragraphId, 0]))
  );
  const computed = computeFootnoteReserves(
    { ...layout, pages: layout.pages.map(bodyOnlyPage) },
    hits,
    source.options.notes,
    provisionalNoteMarks(hits, source.options.notes),
    undefined,
    used
  );
  return computed.stable && footnoteReservesEqual(computed.reserves, used);
}

describe('room for the continuation notice below the footnotes', () => {
  for (const mode of [undefined, 11, 12, 14]) {
    test(`compatibility mode ${String(mode)} keeps the notice height in every footnote area`, () => {
      const { document, options } = fixture({ mode, notice: EMPTY_NOTICE, listed: [-1, 0, 1] });
      const layout = layoutSemanticDocument(document, 0, options);
      expect(layout.pages).toHaveLength(2);
      for (const page of layout.pages) {
        // Separator, one note line, and the room of the notice.
        expect(page.footnotes?.box.height).toBe(3 * LINE);
        expect(roomBelowNotes(page)).toBeCloseTo(LINE, 6);
        // No note continues, so the room stays empty.
        expect(page.footnotes?.continuationNotice).toBeUndefined();
      }
      // The body gives the room up: 54 lines less the three of the area.
      expect(bodyLines(layout.pages[0]!)).toBe(51);
    });
  }

  test('the room is the height of the whole notice story', () => {
    const notice = TEXT_NOTICE + EMPTY_NOTICE + paragraph(text('See the next page'));
    const { document, options } = fixture({ mode: 14, notice, listed: [-1, 0, 1] });
    const layout = layoutSemanticDocument(document, 0, options);
    expect(roomBelowNotes(layout.pages[0]!)).toBeCloseTo(3 * LINE, 6);
    expect(bodyLines(layout.pages[0]!)).toBe(49);
  });

  test('compatibility mode 15 keeps no room where no note continues', () => {
    const { document, options } = fixture({ mode: 15, notice: EMPTY_NOTICE, listed: [-1, 0, 1] });
    const layout = layoutSemanticDocument(document, 0, options);
    for (const page of layout.pages) {
      expect(page.footnotes?.box.height).toBe(2 * LINE);
      expect(roomBelowNotes(page)).toBeCloseTo(0, 6);
    }
    expect(bodyLines(layout.pages[0]!)).toBe(52);
  });

  test('a document without a notice keeps no room', () => {
    const { document, options } = fixture({ mode: 14, notice: null, listed: [-1, 0] });
    const layout = layoutSemanticDocument(document, 0, options);
    expect(roomBelowNotes(layout.pages[0]!)).toBeCloseTo(0, 6);
    expect(bodyLines(layout.pages[0]!)).toBe(52);
  });

  test('a notice that the settings list does not name keeps no room', () => {
    for (const listed of [[-1, 0], []]) {
      const { document, options } = fixture({ mode: 14, notice: TEXT_NOTICE, listed });
      const layout = layoutSemanticDocument(document, 0, options);
      expect(roomBelowNotes(layout.pages[0]!)).toBeCloseTo(0, 6);
      expect(bodyLines(layout.pages[0]!)).toBe(52);
    }
  });

  test('a notice of hidden paragraph marks alone keeps no room', () => {
    const { document, options } = fixture({ mode: 14, notice: HIDDEN_NOTICE, listed: [-1, 0, 1] });
    const layout = layoutSemanticDocument(document, 0, options);
    expect(roomBelowNotes(layout.pages[0]!)).toBeCloseTo(0, 6);
    expect(bodyLines(layout.pages[0]!)).toBe(52);
  });

  test('a hidden paragraph mark that ends the notice story adds no room', () => {
    const notice = TEXT_NOTICE + HIDDEN_NOTICE + HIDDEN_NOTICE;
    const { document, options } = fixture({ mode: 14, notice, listed: [-1, 0, 1] });
    const layout = layoutSemanticDocument(document, 0, options);
    expect(roomBelowNotes(layout.pages[0]!)).toBeCloseTo(LINE, 6);
    expect(bodyLines(layout.pages[0]!)).toBe(51);
  });

  test('a hand-built input without the settings list keeps the notice of the footnotes part', () => {
    const { document, options } = fixture({ mode: 14, notice: EMPTY_NOTICE });
    const layout = layoutSemanticDocument(document, 0, options);
    expect(roomBelowNotes(layout.pages[0]!)).toBeCloseTo(LINE, 6);
  });
});

describe('a citation whose line fits only without the notice room', () => {
  // Body paragraph 51 cites the only note of page 1. Without the room, the line and its area
  // take 53 of the 54 lines of the page: 51 body lines, the separator, and one note line. The
  // notice is two lines tall, so with the room they need 55.
  const cites = [51, 60] as const;
  const notice = EMPTY_NOTICE + EMPTY_NOTICE;
  const listed = [-1, 0, 1];

  test('compatibility mode 15 keeps the citing line on the page', () => {
    const { document, options } = fixture({ mode: 15, notice, listed, cites });
    const layout = layoutSemanticDocument(document, 0, options);
    expect(bodyLines(layout.pages[0]!)).toBe(52);
    expect(layout.pages[0]!.footnotes?.notes.map((note) => note.noteId)).toEqual([2]);
  });

  test('a legacy mode moves the line and its note to the next page', () => {
    const { document, options } = fixture({ mode: 14, notice, listed, cites });
    const layout = layoutSemanticDocument(document, 0, options);
    expect(layout.pages).toHaveLength(2);
    expect(bodyLines(layout.pages[0]!)).toBe(50);
    expect(layout.pages[0]!.footnotes).toBeUndefined();
    const second = layout.pages[1]!;
    expect(second.footnotes?.notes.map((note) => note.noteId)).toEqual([2, 3]);
    expect(roomBelowNotes(second)).toBeCloseTo(2 * LINE, 6);
    expect(layout.pages.every((page) => !page.footnotes?.fallbackReason)).toBe(true);
    expect(
      layoutSemanticDocument(document, 0, { ...options, session: createLayoutSession() }).pages
    ).toEqual(layout.pages);
  });

  test('the reserve that holds the moved line out reproduces itself', () => {
    const { document, options } = fixture({ mode: 14, notice, listed, cites });
    const layout = layoutSemanticDocument(document, 0, options);
    const used = options.session.notePageBottomReserves ?? new Map<number, number>();
    // Page 1 has four free lines. The citing line, the separator and the note take three, so
    // only a hold that also counts the room keeps the line out.
    expect(used.get(0)).toBeGreaterThan(3 * LINE);
    const references = collectNoteReferences(document);
    const hits = buildPageRefHits(
      references,
      new Map(references.map((reference) => [reference.paragraphId, 0]))
    );
    const computed = computeFootnoteReserves(
      { ...layout, pages: layout.pages.map(bodyOnlyPage) },
      hits,
      options.notes,
      provisionalNoteMarks(hits, options.notes),
      undefined,
      used
    );
    expect(computed.stable).toBe(true);
    expect(footnoteReservesEqual(computed.reserves, used)).toBe(true);
  });
});

describe('a tall note cited from a line with no room for a note line below it', () => {
  // Body paragraph 52 cites a note. Below the line, the page has room for the separator and
  // one more line, and the notice is two lines tall: no note line fits beside the room.
  const base = { mode: 14, notice: EMPTY_NOTICE + EMPTY_NOTICE, listed: [-1, 0, 1] } as const;
  const cites = [52, 999] as const;

  test('a note that fits the next page with the room moves there whole, with its line', () => {
    const source = fixture({ ...base, cites, bodyParagraphs: 80, firstNoteLines: 48 });
    const layout = layoutSemanticDocument(source.document, 0, source.options);
    expect(bodyLines(layout.pages[0]!)).toBe(51);
    expect(layout.pages[0]!.footnotes).toBeUndefined();
    const second = layout.pages[1]!;
    expect(second.footnotes?.notes.map((note) => note.box.height)).toEqual([48 * LINE]);
    expect(roomBelowNotes(second)).toBeCloseTo(2 * LINE, 6);
    expect(
      reservesReproduce(fixture({ ...base, cites, bodyParagraphs: 80, firstNoteLines: 48 }))
    ).toBe(true);
  });

  test('the whole-note test and the reserve hold count the same room', () => {
    // One line more: the note fits a page only without the room. The area builder and the
    // hold must agree on that, or the reserves do not reproduce themselves.
    for (const firstNoteLines of [49, 50]) {
      expect(
        reservesReproduce(fixture({ ...base, cites, bodyParagraphs: 80, firstNoteLines }))
      ).toBe(true);
    }
  });
});

describe('a paragraph that must open with two lines, beside notes that fit one line only', () => {
  // Paragraphs 1 and 9 cite notes of three lines. The next paragraph has five lines and cites
  // a note of 21 lines and a note of two lines on its first line. Beside that one line the
  // notes fit whole; beside the two lines the paragraph must open with, they do not.
  function make(mode: number | undefined, before: number, noticeLines: number) {
    const note = (id: number, lines: number) =>
      `<w:footnote w:id="${id}">${Array.from({ length: lines }, (_, line) => paragraph(text(`Note ${id} line ${line + 1}`))).join('')}</w:footnote>`;
    const body =
      Array.from({ length: before }, (_, index) =>
        paragraph(text(`Body ${index + 1}`) + (index === 0 ? cite(2) : index === 8 ? cite(3) : ''))
      ).join('') +
      paragraph(
        text('Citing') +
          cite(4) +
          cite(5) +
          [2, 3, 4, 5].map((line) => `<w:r><w:br/><w:t>line ${line}</w:t></w:r>`).join('')
      ) +
      Array.from({ length: 30 }, (_, index) => paragraph(text(`After ${index + 1}`))).join('');
    const document = read(
      `<w:document xmlns:w="${W}"><w:body>${body}<w:sectPr><w:pgSz w:w="12240" w:h="15840"/><w:pgMar w:top="1440" w:bottom="1440" w:left="1440" w:right="1440"/></w:sectPr></w:body></w:document>`,
      '/word/document.xml'
    );
    const footnotesPart = read(
      `<w:footnotes xmlns:w="${W}">` +
        `<w:footnote w:type="separator" w:id="-1">${paragraph('<w:r><w:separator/></w:r>')}</w:footnote>` +
        `<w:footnote w:type="continuationSeparator" w:id="0">${paragraph('<w:r><w:continuationSeparator/></w:r>')}</w:footnote>` +
        (noticeLines > 0
          ? `<w:footnote w:type="continuationNotice" w:id="1">${TEXT_NOTICE.repeat(noticeLines)}</w:footnote>`
          : '') +
        note(2, 3) +
        note(3, 3) +
        note(4, 21) +
        note(5, 2) +
        '</w:footnotes>',
      '/word/footnotes.xml'
    );
    const source = fixture({ mode, notice: null, listed: [-1, 0, 1] });
    return {
      document,
      options: { ...source.options, notes: { ...source.options.notes, footnotesPart } },
    };
  }

  test('the reserve settles with the notice room, in a legacy compatibility mode', () => {
    expect(reservesReproduce(make(14, 20, 3))).toBe(true);
    expect(reservesReproduce(make(14, 22, 1))).toBe(true);
    expect(reservesReproduce(make(undefined, 20, 3))).toBe(true);
  });

  test('the reserve settles without a notice, in every compatibility mode', () => {
    expect(reservesReproduce(make(14, 23, 0))).toBe(true);
    expect(reservesReproduce(make(15, 23, 0))).toBe(true);
  });

  test('no note line is lost, and every note starts on the page of its citation', () => {
    const source = make(14, 20, 3);
    const layout = layoutSemanticDocument(source.document, 0, source.options);
    const heights = new Map<number, number>();
    for (const page of layout.pages) {
      for (const note of page.footnotes?.notes ?? []) {
        heights.set(note.noteId, (heights.get(note.noteId) ?? 0) + note.box.height);
      }
    }
    expect([...heights].sort((a, b) => a[0] - b[0])).toEqual([
      [2, 3 * LINE],
      [3, 3 * LINE],
      [4, 21 * LINE],
      [5, 2 * LINE],
    ]);
    expect(layout.pages[1]!.footnotes?.notes.map((note) => note.noteId)).toEqual([4, 5]);
  });
});

describe('a tall note that cannot keep the room on the page of its citation', () => {
  const listed = [-1, 0, 1];

  test('a note with no room for a line, with or without the notice room, opens the next page', () => {
    // Body paragraph 53 leaves one line: the separator takes it in both builds.
    const make = () =>
      fixture({
        mode: 14,
        notice: EMPTY_NOTICE,
        listed,
        cites: [53, 999],
        bodyParagraphs: 80,
        firstNoteLines: 50,
      });
    const layout = layoutSemanticDocument(make().document, 0, make().options);
    expect(bodyLines(layout.pages[0]!)).toBe(54);
    expect(layout.pages[0]!.footnotes).toBeUndefined();
    const opened = layout.pages[1]!.footnotes!;
    expect(opened.notes[0]).toMatchObject({ noteId: 2 });
    expect(opened.notes[0]!.continuation).toBeUndefined();
    expect(opened.fallbackReason).toBeUndefined();
    expect(roomBelowNotes(layout.pages[1]!)).toBeCloseTo(LINE, 6);
    expect(reservesReproduce(make())).toBe(true);
  });

  test('a room that leaves no note line is given up on that page, and the area reports it', () => {
    // Body paragraph 52 leaves two lines: the separator and one note line fit, the notice
    // room of two lines does not. The note starts beside its citation without the room.
    const make = () =>
      fixture({
        mode: 14,
        notice: EMPTY_NOTICE + EMPTY_NOTICE,
        listed,
        cites: [52, 999],
        bodyParagraphs: 80,
        firstNoteLines: 50,
      });
    const layout = layoutSemanticDocument(make().document, 0, make().options);
    const first = layout.pages[0]!;
    expect(bodyLines(first)).toBe(52);
    expect(first.footnotes?.notes.map((note) => note.box.height)).toEqual([LINE]);
    expect(roomBelowNotes(first)).toBeCloseTo(0, 6);
    expect(first.footnotes?.fallbackReason).toBe('note-continuation-notice-height-cap');
    // The page that ends the note keeps the room again.
    expect(roomBelowNotes(layout.pages[1]!)).toBeCloseTo(2 * LINE, 6);
    expect(reservesReproduce(make())).toBe(true);
  });
});

describe('the notice room with other footnote placements', () => {
  const base = { mode: 14, notice: EMPTY_NOTICE, listed: [-1, 0, 1] } as const;

  test('footnotes beneath the text stay under the text, and the body gives the room up', () => {
    const short = fixture({ ...base, beneathText: true, bodyParagraphs: 10, cites: [2, 999] });
    const page = layoutSemanticDocument(short.document, 0, short.options).pages[0]!;
    expect(page.footnotes?.placement).toBe('beneathText');
    expect(page.footnotes!.box.y).toBeCloseTo(page.contentBox.y + 10 * LINE, 6);
    expect(page.footnotes!.box.height).toBe(3 * LINE);

    const full = fixture({ ...base, beneathText: true });
    const layout = layoutSemanticDocument(full.document, 0, full.options);
    expect(bodyLines(layout.pages[0]!)).toBe(51);
    expect(reservesReproduce(fixture({ ...base, beneathText: true }))).toBe(true);
  });

  test('a citation in a table row keeps the room below its note', () => {
    const make = () => fixture({ ...base, citesFromTable: true, cites: [40, 58] });
    const layout = layoutSemanticDocument(make().document, 0, make().options);
    const first = layout.pages[0]!;
    expect(first.fragments.some((block) => block.kind === 'table')).toBe(true);
    expect(first.footnotes?.notes.map((note) => note.noteId)).toEqual([2]);
    expect(roomBelowNotes(first)).toBeCloseTo(LINE, 6);
    expect(reservesReproduce(make())).toBe(true);
  });

  test('a two-column page keeps the room once below its footnotes', () => {
    const make = () =>
      fixture({
        ...base,
        section: '<w:cols w:num="2" w:space="720"/>',
        bodyParagraphs: 130,
        cites: [2, 60],
      });
    const layout = layoutSemanticDocument(make().document, 0, make().options);
    const first = layout.pages[0]!;
    expect(first.footnotes?.notes.map((note) => note.noteId)).toEqual([2, 3]);
    // Separator, two note lines, and the room.
    expect(first.footnotes?.box.height).toBe(4 * LINE);
    expect(roomBelowNotes(first)).toBeCloseTo(LINE, 6);
    expect(reservesReproduce(make())).toBe(true);
  });
});

describe('a notice too tall for the page, in a legacy compatibility mode', () => {
  test('is reported only for a footnote area with a continuing note', () => {
    // 53 lines of notice leave less than the minimum body band of the 54-line page.
    const tall = Array.from({ length: 53 }, () => EMPTY_NOTICE).join('');
    const { document, options } = fixture({ mode: 14, notice: tall, listed: [-1, 0, 1] });
    const layout = layoutSemanticDocument(document, 0, options);
    for (const page of layout.pages) {
      expect(page.footnotes?.fallbackReason).toBeUndefined();
      expect(roomBelowNotes(page)).toBeCloseTo(0, 6);
    }

    const continuing = noticeFixture('Continued', 1000);
    const legacy = {
      ...continuing.options,
      compatibilityMode: 14,
      notes: { ...continuing.options.notes, compatibilityMode: 14 },
    };
    const pages = layoutSemanticDocument(continuing.document, 0, legacy).pages;
    expect(
      pages.some((page) => page.footnotes?.fallbackReason === 'note-continuation-notice-height-cap')
    ).toBe(true);
    expect(pages.every((page) => !page.footnotes?.continuationNotice)).toBe(true);
  });
});

describe('a note that continues, in a legacy compatibility mode', () => {
  const legacy = (listed?: readonly number[]) => {
    const { document, options } = noticeFixture('Continued');
    return {
      document,
      options: {
        ...options,
        compatibilityMode: 14,
        notes: {
          ...options.notes,
          compatibilityMode: 14,
          ...(listed ? { listedSpecialFootnoteIds: listed } : {}),
        },
      },
    };
  };

  test('the notice paints in the kept room, and the page that ends the note keeps the room', () => {
    const { document, options } = legacy([-1, 0, 1]);
    const layout = layoutSemanticDocument(document, 0, options);
    const [first, second] = layout.pages;
    const notice = first!.footnotes?.continuationNotice;
    expect(notice?.box.height).toBe(LINE);
    // The room is counted once: the notice ends at the bottom of the content box.
    expect(notice!.box.y + notice!.box.height).toBeCloseTo(
      first!.contentBox.y + first!.contentBox.height,
      6
    );
    expect(roomBelowNotes(first!)).toBeCloseTo(LINE, 6);
    expect(second!.footnotes?.continuationNotice).toBeUndefined();
    expect(second!.footnotes?.separator?.kind).toBe('continuationSeparator');
    expect(roomBelowNotes(second!)).toBeCloseTo(LINE, 6);
  });

  test('a note over three pages keeps the room on each page and loses no line', () => {
    const source = noticeFixture('Continued', LINE, false, 120);
    const options = {
      ...source.options,
      compatibilityMode: 14,
      notes: {
        ...source.options.notes,
        compatibilityMode: 14,
        listedSpecialFootnoteIds: [-1, 0, 1],
      },
    };
    const layout = layoutSemanticDocument(source.document, 0, options);
    const areas = layout.pages.filter((page) => page.footnotes);
    expect(areas.length).toBeGreaterThanOrEqual(3);
    let lines = 0;
    for (const [index, page] of areas.entries()) {
      for (const note of page.footnotes!.notes)
        for (const block of note.fragments)
          lines += block.kind === 'paragraph' ? block.lines.length : 0;
      expect(roomBelowNotes(page)).toBeCloseTo(LINE, 6);
      // The notice shows on every page that the note leaves unfinished.
      expect(page.footnotes!.continuationNotice !== undefined).toBe(index < areas.length - 1);
      expect(page.footnotes!.fallbackReason).toBeUndefined();
    }
    expect(lines).toBe(120);
    expect(
      layoutSemanticDocument(source.document, 0, { ...options, session: createLayoutSession() })
        .pages
    ).toEqual(layout.pages);
  });

  test('compatibility mode 15 also leaves out a notice that the settings list does not name', () => {
    const { document, options } = noticeFixture('Continued');
    const unlisted = { ...options, notes: { ...options.notes, listedSpecialFootnoteIds: [-1, 0] } };
    const layout = layoutSemanticDocument(document, 0, unlisted);
    expect(layout.pages.every((page) => !page.footnotes?.continuationNotice)).toBe(true);
    for (const page of layout.pages) {
      if (page.footnotes) expect(roomBelowNotes(page)).toBeCloseTo(0, 6);
    }
  });

  test('a notice that the settings list does not name is not shown', () => {
    const { document, options } = legacy([-1, 0]);
    const layout = layoutSemanticDocument(document, 0, options);
    expect(layout.pages.every((page) => !page.footnotes?.continuationNotice)).toBe(true);
    for (const page of layout.pages) {
      if (page.footnotes) expect(roomBelowNotes(page)).toBeCloseTo(0, 6);
    }
  });
});

describe('editing beside a footnote area that keeps the notice room', () => {
  test('a warm pass after a body edit equals a cold pass', () => {
    const before = fixture({ mode: 14, notice: EMPTY_NOTICE, listed: [-1, 0, 1] });
    layoutSemanticDocument(before.document, 0, before.options);
    // Three more body paragraphs move the second citation and its note.
    const after = fixture({
      mode: 14,
      notice: EMPTY_NOTICE,
      listed: [-1, 0, 1],
      bodyParagraphs: 63,
    });
    const warm = layoutSemanticDocument(after.document, 0, {
      ...after.options,
      session: before.options.session,
    });
    const cold = layoutSemanticDocument(after.document, 0, after.options);
    expect(warm.pages).toEqual(cold.pages);
    expect(layoutSemanticDocument(after.document, 0, after.options).pages).toEqual(cold.pages);
  });

  test('the caret resolves in a note and on the last body line above the area', () => {
    const { document, options } = fixture({ mode: 14, notice: EMPTY_NOTICE, listed: [-1, 0, 1] });
    const layout = layoutSemanticDocument(document, 0, options);
    const page = layout.pages[0]!;
    const note = page.footnotes!.notes[0]!;
    const block = note.fragments[0]!;
    if (block.kind !== 'paragraph') throw new Error('expected a note paragraph');
    const caret = caretAt(layout, { paragraphId: block.paragraphId, offset: 0 });
    // The caret of a note is in the coordinate space of its own line box.
    expect(caret).toMatchObject({ pageIndex: 0, lineId: block.lines[0]!.id });
    expect(caret!.height).toBe(LINE);
    // The last body line still has a caret, and its line ends above the area.
    const last = page.fragments.at(-1)!;
    if (last.kind !== 'paragraph') throw new Error('expected a body paragraph');
    const line = last.lines.at(-1)!;
    const bodyCaret = caretAt(layout, { paragraphId: last.paragraphId, offset: 0 });
    expect(bodyCaret).toMatchObject({ pageIndex: 0, lineId: line.id });
    expect(page.contentBox.y + line.box.y + line.box.height).toBeLessThanOrEqual(
      page.footnotes!.box.y + 0.001
    );
  });
});

describe('the fallback reasons of the build with the notice', () => {
  test('an adopted build reports each reason once more than the first build did', () => {
    const reasons: NotePaginationFallbackReason[] = ['note-overflow-stalled', 'missing-note-body'];
    const built = adoptNoticeBuildReasons('built', reasons, 1, [
      'missing-note-body',
      'missing-note-body',
      'note-continuation-notice-height-cap',
    ]);
    expect(built).toBe('built');
    expect(reasons).toEqual([
      'note-overflow-stalled',
      'missing-note-body',
      'missing-note-body',
      'note-continuation-notice-height-cap',
    ]);
  });

  test('an unused build still reports a separator that it was the first to lay out', () => {
    const reasons: NotePaginationFallbackReason[] = [];
    keepSeparatorReason(reasons, ['missing-note-body']);
    expect(reasons).toEqual([]);
    keepSeparatorReason(reasons, ['missing-note-body', 'note-separator-height-cap']);
    expect(reasons).toEqual(['note-separator-height-cap']);
  });
});

describe('the special footnote list of settings.xml', () => {
  const settings = (inner: string) =>
    read(`<w:settings xmlns:w="${W}">${inner}</w:settings>`, '/word/settings.xml');

  test('lists the ids in document order and skips an id that is not a number', () => {
    const part = settings(
      '<w:footnotePr><w:pos w:val="pageBottom"/><w:footnote w:id="-1"/><w:footnote w:id="0"/>' +
        '<w:footnote w:id="x"/><w:footnote w:id="1"/></w:footnotePr>'
    );
    expect(listedSpecialFootnoteIds(part)).toEqual([-1, 0, 1]);
  });

  test('is empty without the element, without the part, and bounded for a long list', () => {
    expect(listedSpecialFootnoteIds(settings(''))).toEqual([]);
    expect(listedSpecialFootnoteIds(null)).toEqual([]);
    const long = Array.from({ length: 500 }, (_, id) => `<w:footnote w:id="${id}"/>`).join('');
    expect(listedSpecialFootnoteIds(settings(`<w:footnotePr>${long}</w:footnotePr>`))).toHaveLength(
      64
    );
  });

  test('counts a repeated id once, so repeats cannot push a later id past the bound', () => {
    const repeats = Array.from({ length: 200 }, () => '<w:footnote w:id="-1"/>').join('');
    const part = settings(`<w:footnotePr>${repeats}<w:footnote w:id="1"/></w:footnotePr>`);
    expect(listedSpecialFootnoteIds(part)).toEqual([-1, 1]);
  });

  test('is part of the notes input fingerprint', () => {
    const { options } = fixture({ mode: 14, notice: EMPTY_NOTICE, listed: [-1, 0, 1] });
    const other = { ...options.notes, listedSpecialFootnoteIds: [-1, 0] };
    expect(fingerprintNotesInput(options.notes)).not.toBe(fingerprintNotesInput(other));
  });
});
