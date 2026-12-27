// A round of the footnote reserve walk may end at a page. Each page with a
// `w:footnoteReference` (CT_FtnEdnRef, ECMA-376 Part 1, 17.11.14) can need a round of its own,
// so a round that lays out blocks far past its page makes the work of one edit grow with the
// square of the pages after it. A stopped round must give the pages a whole layout gives, and
// the next pass over its session must not read it as the layout of the whole body.

import { describe, expect, test } from 'bun:test';
import { readOoxmlPackage } from '../../store/package/ooxml-package.ts';
import { resolveNotesPart } from '../../store/package/note-references.ts';
import {
  resolveEndnoteProperties,
  resolveFootnoteProperties,
} from '../../store/package/note-properties.ts';
import {
  TreeDocumentStore,
  type OoxmlElement,
  type OoxmlPart,
  type TreeDocOp,
} from '../../store/index.ts';
import {
  createFootnoteDocx,
  seeded,
  SENTENCE,
} from '../../export/__tests__/footnote-export-docx-fixture.ts';
import { bodyLinePlacementTestRecorder } from '../body-line-placement.ts';
import { createLayoutSession, type LayoutSession } from '../layout-session.ts';
import type { NoteRoundPageStop } from '../note-round-page-stop.ts';
import { createFixedMeasurer, layoutSemanticDocument } from '../semantic-layout.ts';
import type { SemanticLayout } from '../semantic-records.ts';
import { layoutContext, squareAnchorAtLeft } from './anchored-drawing-test-fixtures.ts';
import { lay as layPart, load, para, row, table } from './table-row-keep-fixtures.ts';

const PAGE =
  '<w:pgSz w:w="7000" w:h="4200"/><w:pgMar w:top="400" w:bottom="400" w:left="400" ' +
  'w:right="400" w:header="0" w:footer="0" w:gutter="0"/>';
const sectionEnd = (type: string, columns = 1) =>
  `<w:p><w:pPr><w:spacing w:line="280" w:lineRule="exact"/><w:sectPr><w:type w:val="${type}"/>${PAGE}` +
  `<w:cols w:num="${columns}" w:space="200"/></w:sectPr></w:pPr></w:p>`;
const FLOATING = '<w:tblpPr w:horzAnchor="margin" w:vertAnchor="text" w:tblpX="0" w:tblpY="0"/>';

/** A paragraph whose text wraps a 144 by 72 pt picture (`wp:wrapSquare`). */
function wrappedPicture(text: string): string {
  const document = squareAnchorAtLeft({ text });
  const names = document.match(/xmlns:(?!w=)\w+="[^"]*"/g)!.join(' ');
  return /<w:p>.*?<\/w:p>/s.exec(document)![0].replace('<w:drawing>', `<w:drawing ${names}>`);
}

const lay = (part: OoxmlPart, compatibilityMode = 15, extra: object = {}): SemanticLayout =>
  layPart(part, compatibilityMode, { inlineDrawingLayout: layoutContext(part), ...extra });

/** Paragraphs of one to five lines, some kept with the next, with other blocks between them. */
function body(next: () => number, count: number, between: (index: number) => string): string {
  return Array.from({ length: count }, (_, index) => {
    const options = { keep: next() < 0.2, widow: next() < 0.5, pageBreakBefore: next() < 0.05 };
    return para(`p${index}-`, 1 + Math.floor(next() * 5), options) + between(index);
  }).join('');
}

/** Pages without the section's page count, which only a layout of the whole section knows. */
const withoutPageCounts = (pages: SemanticLayout['pages']): string =>
  JSON.stringify(pages, (key, value: unknown) => (key === 'sectionPageCount' ? undefined : value));

describe('a round that ends at a page', () => {
  const shapes: Record<string, (next: () => number) => string> = {
    'one section': (next) => body(next, 90, () => ''),
    'tables that split over pages': (next) =>
      body(next, 60, (index) =>
        next() < 0.2
          ? table(
              Array.from({ length: 1 + Math.floor(next() * 9) }, (_, at) =>
                row(`r${index}-${at}`, {
                  lines: 1 + Math.floor(next() * 3),
                  cantSplit: at % 3 === 0,
                })
              )
            )
          : ''
      ),
    'sections of every type': (next) =>
      body(next, 90, (index) =>
        index % 17 === 16
          ? sectionEnd(['nextPage', 'continuous', 'oddPage', 'evenPage'][Math.floor(next() * 4)]!)
          : ''
      ),
    'page breaks before empty section marks': (next) =>
      body(next, 90, (index) =>
        index % 9 === 8
          ? para(`b${index}-`, 1 + Math.floor(next() * 3)).replace(
              '</w:p>',
              '<w:r><w:br w:type="page"/></w:r></w:p>'
            ) + sectionEnd('nextPage')
          : ''
      ),
    'pictures that wrap the text after the first pages': (next) =>
      body(next, 90, (index) =>
        index > 60 && index % 7 === 0 ? wrappedPicture('words of text '.repeat(12)) : ''
      ),
    'columns and a floating table': (next) =>
      body(next, 90, (index) =>
        index % 23 === 22
          ? sectionEnd('nextPage', 1 + (index % 2))
          : index === 50
            ? table([row('float')], FLOATING).replaceAll('3000', '1200')
            : ''
      ),
  };
  for (const [label, markup] of Object.entries(shapes))
    test(`gives the pages of a whole layout: ${label}`, () => {
      let stoppedRounds = 0;
      for (let seed = 1; seed <= 4; seed += 1) {
        const next = seeded(seed * 7919);
        const part = load(markup(next));
        const pageCount = lay(part).pages.length;
        expect(pageCount).toBeGreaterThan(12);
        const session = createLayoutSession();
        for (let round = 0; round < 16; round += 1) {
          const pageBottomReserves = new Map(
            Array.from({ length: pageCount }, (_, page): [number, number] => [
              page,
              next() < 0.3 ? 14 * Math.floor(next() * 5) : 0,
            ])
          );
          // Every fourth round is a whole one, as the walk's last round can be.
          const page = 1 + Math.floor(next() * pageCount);
          const noteRoundPageStop: NoteRoundPageStop | undefined =
            round % 4 === 3 ? undefined : { page, stopped: false };
          const warm = lay(part, 15, { session, pageBottomReserves, noteRoundPageStop }).pages;
          const whole = lay(part, 15, { pageBottomReserves }).pages;
          if (noteRoundPageStop?.stopped) {
            stoppedRounds += 1;
            expect(warm.length).toBeGreaterThanOrEqual(page);
            expect(withoutPageCounts(warm.slice(0, page))).toBe(
              withoutPageCounts(whole.slice(0, page))
            );
          } else {
            expect(warm).toEqual(whole);
          }
        }
      }
      // Wrapped text settles over the whole body, so most rounds there cannot stop.
      expect(stoppedRounds).toBeGreaterThan(label.startsWith('pictures') ? 0 : 20);
    }, 60000);

  test('is not read as the whole body when the body ends where the round stopped', () => {
    // The stopped round lays out some blocks of a longer body. A body of exactly those blocks,
    // or one more, must still get its last page.
    const paragraphs = Array.from({ length: 40 }, (_, index) => para(`p${index}-`, 3));
    for (let count = 5; count < 30; count += 1) {
      const session = createLayoutSession();
      const noteRoundPageStop: NoteRoundPageStop = { page: 4, stopped: false };
      lay(load(paragraphs.join('')), 15, { session, noteRoundPageStop });
      expect(noteRoundPageStop.stopped).toBe(true);
      const shorter = load(paragraphs.slice(0, count).join(''));
      expect(lay(shorter, 15, { session }).pages).toEqual(lay(shorter).pages);
    }
  });
});

const measurer = createFixedMeasurer(6, 14);
const footnoteProps = resolveFootnoteProperties(undefined, undefined);
const endnoteProps = resolveEndnoteProperties(undefined, undefined);

/** A document with notes and its layout session, laid out once. */
function openWithNotes(bytes: Uint8Array) {
  const loaded = readOoxmlPackage(bytes);
  if (!loaded.ok) throw new Error(loaded.reason);
  const footnotesPart = resolveNotesPart(loaded.package, 'footnote');
  const store = new TreeDocumentStore(loaded.package.parts.get(loaded.package.mainDocumentPart)!);
  let revision = 0;
  const layout = (session?: LayoutSession): SemanticLayout =>
    layoutSemanticDocument(store.part, (revision += 1), {
      measurer,
      notes: {
        footnotesPart,
        endnotesPart: null,
        footnotePropsBySection: [footnoteProps],
        endnotePropsBySection: [endnoteProps],
        documentFootnoteProps: footnoteProps,
        documentEndnoteProps: endnoteProps,
        measurer,
        producer: 'note-round-page-stop',
      },
      ...(session ? { session } : {}),
      producer: 'note-round-page-stop',
      compatibilityMode: 15,
    });
  const session = createLayoutSession();
  const pageCount = layout(session).pages.length;
  const paragraphIds = () =>
    (store.part.root.children[0] as OoxmlElement).children.flatMap((child) =>
      child.kind === 'paragraph' ? [child.id] : []
    );
  /** The body lines one edit places again, reuses, or moves. The pages must be a fresh pass's. */
  const edit = (op: TreeDocOp): number => {
    expect(store.transact((tx) => tx.apply(op)).ok).toBe(true);
    const recorder = bodyLinePlacementTestRecorder();
    let warm: SemanticLayout;
    try {
      warm = layout(session);
    } finally {
      recorder.dispose();
    }
    expect(JSON.stringify(warm.pages) === JSON.stringify(layout().pages)).toBe(true);
    return recorder.placed + recorder.reused + recorder.moved;
  };
  return { pageCount, paragraphIds, edit };
}

/** Chapters of 40 paragraphs. About one paragraph in five cites a note. */
function chapters(count: number, startsPage: boolean): Uint8Array {
  const next = seeded(11);
  const docx = createFootnoteDocx();
  const paragraphs = Array.from({ length: count * 40 }, (_, index) =>
    docx.paragraph(SENTENCE.repeat(1 + Math.floor(next() * 4)), {
      pPr: startsPage && index % 40 === 0 ? '<w:pageBreakBefore/>' : '',
      after: next() < 0.2 ? docx.noteReference(1 + Math.floor(next() * 3)) : '',
    })
  );
  return docx.bytes(paragraphs.join(''));
}

describe('the work of an edit in a document with footnotes', () => {
  test('does not grow with the chapters after it when each chapter starts a page', () => {
    const editLines = (chapterCount: number) => {
      const opened = openWithNotes(chapters(chapterCount, true));
      const [paragraphId, secondId] = [
        opened.paragraphIds()[45]!,
        () => opened.paragraphIds()[46]!,
      ];
      return {
        pageCount: opened.pageCount,
        enter: opened.edit({ op: 'splitParagraph', paragraphId, offset: 10 }),
        type: opened.edit({ op: 'insertText', paragraphId, offset: 0, text: 'x' }),
        join: opened.edit({ op: 'joinParagraphs', firstId: paragraphId, secondId: secondId() }),
      };
    };
    const small = editLines(4);
    const large = editLines(24);
    expect(large.pageCount).toBeGreaterThan(small.pageCount * 5);
    for (const action of ['enter', 'type', 'join'] as const)
      expect(large[action]).toBeLessThan(small[action] * 1.1);
  }, 60000);

  test('grows with the pages it moves, not with their square', () => {
    // Enter in the first chapter moves a line on each later page, so the walk decides each
    // of them again. Rounds that cut the block list place about 1.7 times as many lines for
    // a page of the long document as for a page of the short one.
    const linesPerPage = (chapterCount: number) => {
      const opened = openWithNotes(chapters(chapterCount, false));
      const paragraphId = opened.paragraphIds()[45]!;
      const lines = opened.edit({ op: 'splitParagraph', paragraphId, offset: 10 });
      return { pageCount: opened.pageCount, lines: lines / opened.pageCount };
    };
    const small = linesPerPage(20);
    const large = linesPerPage(80);
    expect(small.lines).toBeGreaterThan(100);
    expect(large.pageCount).toBeGreaterThan(small.pageCount * 3.5);
    expect(large.lines).toBeLessThan(small.lines * 1.25);
  }, 60000);
});
