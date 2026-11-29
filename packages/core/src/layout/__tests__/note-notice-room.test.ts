// The room a footnote area keeps for the continuation notice footnote
// (`w:footnote w:type="continuationNotice"`, CT_FtnEdn; ECMA-376 Part 1, 17.11.10 and 17.18.33).
// The legacy compatibility modes keep it in every area; mode 15 only where a note continues. A
// notice that the special footnote list of settings.xml does not name (Part 1, 17.11.9) is not
// in use.

import { describe, expect, test } from 'bun:test';
import { readOoxmlPart } from '../../store/package/ooxml-tree.ts';
import {
  listedSpecialFootnoteIds,
  resolveEndnoteProperties,
  resolveFootnoteProperties,
} from '../../store/package/note-properties.ts';
import { createFixedMeasurer } from '../fixed-measurer.ts';
import { createLayoutSession } from '../layout-session.ts';
import { fingerprintNotesInput } from '../note-input-fingerprint.ts';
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
}

/**
 * A page holds 54 lines of 12 pt. Body paragraphs 2 and 58 each cite a note of one line, so
 * page 1 and page 2 each have a footnote area, and no note continues.
 */
function fixture({ mode, notice, listed, bodyParagraphs = 60 }: Fixture) {
  const body = Array.from({ length: bodyParagraphs }, (_, index) =>
    paragraph(text(`Body ${index + 1}`) + (index === 1 ? cite(2) : index === 57 ? cite(3) : ''))
  ).join('');
  const document = read(
    `<w:document xmlns:w="${W}"><w:body>${body}<w:sectPr><w:pgSz w:w="12240" w:h="15840"/><w:pgMar w:top="1440" w:bottom="1440" w:left="1440" w:right="1440"/></w:sectPr></w:body></w:document>`,
    '/word/document.xml'
  );
  const footnotesPart = read(
    `<w:footnotes xmlns:w="${W}">` +
      `<w:footnote w:type="separator" w:id="-1">${paragraph('<w:r><w:separator/></w:r>')}</w:footnote>` +
      `<w:footnote w:type="continuationSeparator" w:id="0">${paragraph('<w:r><w:continuationSeparator/></w:r>')}</w:footnote>` +
      (notice === null
        ? ''
        : `<w:footnote w:type="continuationNotice" w:id="1">${notice}</w:footnote>`) +
      `<w:footnote w:id="2">${paragraph(text('First note'))}</w:footnote>` +
      `<w:footnote w:id="3">${paragraph(text('Second note'))}</w:footnote>` +
      '</w:footnotes>',
    '/word/footnotes.xml'
  );
  const footnotes = resolveFootnoteProperties();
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

  test('is part of the notes input fingerprint', () => {
    const { options } = fixture({ mode: 14, notice: EMPTY_NOTICE, listed: [-1, 0, 1] });
    const other = { ...options.notes, listedSpecialFootnoteIds: [-1, 0] };
    expect(fingerprintNotesInput(options.notes)).not.toBe(fingerprintNotesInput(other));
  });
});
