import { GlobalRegistrator } from '@happy-dom/global-registrator';
if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();

import { afterEach, describe, expect, test } from 'bun:test';
import type { LayoutProgress, LayoutSteps } from '../../layout/layout-steps.ts';
import type { SemanticLayout } from '../../layout/semantic-records.ts';
import { listResolveBlockVisitTestRecorder } from '../../layout/list-resolve.ts';
import { measuredParagraphTestRecorder } from '../../layout/paragraph-break-request.ts';
import { mountPaginatedSurface, type PaginatedSurface } from '../paginated-surface.ts';
import { paragraphLinesIndex } from '../../layout/paragraph-lines.ts';
import { createDeferredLayout, setDeferredLayoutForTest } from '../surface-deferred-layout.ts';
import {
  completeProgressiveOpen,
  continueProgressiveOpen,
  firstOpeningLayout,
  interimDue,
  OPENING_FIRST_SCREEN_PAGES,
  progressiveOpenPending,
} from '../surface-progressive-open.ts';
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate';
import { noteDoc } from './note-surface-fixture.ts';
import { anchor, documentBytes, EMU, SHAPE_URI, SOLID, wsp } from './shape-selection-fixture.ts';
import { docx, paragraph, putCaret } from './paginated-surface-fixtures.ts';

// A long w:tbl (CT_Tbl, ECMA-376 Part 1 §17.4.37) on the first page. The opening shows the
// pages its first pass completes before it places every later w:tr (CT_Row, §17.4.78). The
// same pass then finishes, so the final pages are those of a complete layout.

// One case opens 4096 rows. The others use fewer rows, to keep the file within its memory
// budget: a complete layout of 4096 rows needs about 2 GiB here.
const LONG = 4096;
const ROWS = 1024;
afterEach(() => Bun.gc(true));
const pageBreak = '<w:p><w:r><w:br w:type="page"/></w:r></w:p>';

/**
 * Rows of two cells. `w:tblLayout` (CT_TblLayoutType, §17.4.52) picks fixed or automatic
 * widths. `header` repeats the first row (w:tblHeader, CT_OnOff, §17.4.49). `merged` joins every
 * fourth cell with the next three by w:vMerge (CT_VMerge, §17.4.84), across page boundaries.
 */
function table(fixed: boolean, header = false, merged = false, count = ROWS, wide = false): string {
  const rows: string[] = [];
  for (let i = 0; i < count; i += 1) {
    const rowProps = header && i === 0 ? '<w:trPr><w:tblHeader/></w:trPr>' : '';
    const merge = merged
      ? `<w:tcPr><w:vMerge${i % 4 === 0 ? ' w:val="restart"' : ''}/></w:tcPr>`
      : '';
    const first = merged && i % 4 !== 0 ? '' : `<w:r><w:t>Item ${i}</w:t></w:r>`;
    rows.push(
      `<w:tr>${rowProps}<w:tc>${merge}<w:p>${first}</w:p></w:tc>` +
        `<w:tc><w:p><w:r><w:t>${wide && i === count - 1 ? 'W'.repeat(120) : `Value ${i * 7}`}</w:t></w:r></w:p></w:tc></w:tr>`
    );
  }
  return (
    `<w:tbl><w:tblPr>${fixed ? '<w:tblLayout w:type="fixed"/>' : ''}</w:tblPr>` +
    '<w:tblGrid><w:gridCol w:w="3000"/><w:gridCol w:w="3000"/></w:tblGrid>' +
    rows.join('') +
    '</w:tbl>'
  );
}

/** The cell and body paragraphs a layout broke into lines, each counted once. */
function measured() {
  const recorder = measuredParagraphTestRecorder();
  return {
    get count() {
      return new Set(recorder.paragraphIds).size;
    },
    dispose: () => recorder.dispose(),
  };
}

function mount(bytes: Uint8Array, progressiveOpen: boolean): PaginatedSurface {
  const mounted = mountPaginatedSurface(document.createElement('div'), bytes, {
    progressiveOpen,
  } as Parameters<typeof mountPaginatedSurface>[2]);
  if (!mounted.ok) throw new Error(mounted.reason);
  return mounted.surface;
}

const tableOnFirstPage = (layout: SemanticLayout): boolean =>
  layout.pages[0]!.fragments.some((block) => block.kind === 'table');

/** Every page `shown` holds is a page of `final`. */
function expectFinalPages(shown: SemanticLayout, final: SemanticLayout): void {
  expect(final.pages.length).toBeGreaterThan(shown.pages.length);
  // The page field sources for NUMPAGES and SECTIONPAGES (ECMA-376 Part 1
  // §17.16.5.42 and §17.16.5.55) describe the prefix, then the whole section.
  shown.pages.forEach((page, index) => {
    const complete = final.pages[index]!;
    expect(page.pageFieldSource?.sectionPageCount).toBe(shown.pages.length);
    expect(complete.pageFieldSource?.sectionPageCount).toBe(final.pages.length);
    expect(page).toEqual({
      ...complete,
      pageFieldSource: { ...complete.pageFieldSource, sectionPageCount: shown.pages.length },
    });
  });
}

/** The pages of a complete layout of `bytes`, after `edit`. */
function completeLayout(bytes: Uint8Array, edit?: (surface: PaginatedSurface) => void) {
  // The caller can force a pause after two pages. Finish every reference page
  // before comparing the result, even if a structural edit moves later rows.
  const restore = setDeferredLayoutForTest(Number.MAX_SAFE_INTEGER);
  let full: PaginatedSurface | undefined;
  try {
    full = mount(bytes, false);
    edit?.(full);
    full.flushPendingInput();
    return { pages: full.layout().pages, text: full.session.bodyText() };
  } finally {
    restore();
    full?.destroy();
  }
}

describe('opening a document with a long table on the first page', () => {
  // An automatic width can depend on the last row (w:tblLayout, CT_TblLayoutType, §17.4.52).
  for (const [label, fixed, header, merged, count, wide] of [
    ['4096 rows with fixed widths', true, false, false, LONG, false],
    ['automatic widths', false, false, false, ROWS, false],
    ['automatic widths and a wide last row', false, false, false, ROWS, true],
    ['a repeated header row and merged cells', true, true, true, ROWS, false],
  ] as const) {
    test(`shows its first pages before it places later rows (${label})`, () => {
      const bytes = docx(table(fixed, header, merged, count, wide) + paragraph('End'));
      const reads = measured();
      try {
        const sliced = mount(bytes, true);
        try {
          const shown = sliced.layout();
          expect(progressiveOpenPending(sliced)).toBe(true);
          expect(tableOnFirstPage(shown)).toBe(true);
          expect(shown.pages.length).toBe(OPENING_FIRST_SCREEN_PAGES);
          // Two cells in each row of the first pages and the open page, not of every row.
          expect(reads.count).toBeLessThan(320);
          expect(completeProgressiveOpen(sliced)).toBe(true);
          // Every row has a cell of its own text.
          expect(reads.count).toBeGreaterThan(count);
          const final = sliced.layout();
          expectFinalPages(shown, final);
          expect(final.pages).toEqual(completeLayout(bytes).pages);
        } finally {
          sliced.destroy();
        }
      } finally {
        reads.dispose();
      }
    }, 120_000);
  }

  test('an edit before the first pass ends keeps the table on screen', () => {
    const bytes = docx(table(true) + paragraph('End'));
    const restoreDeferral = setDeferredLayoutForTest(OPENING_FIRST_SCREEN_PAGES, 0);
    const reads = measured();
    try {
      const sliced = mount(bytes, true);
      try {
        const firstCount = reads.count;
        const edit = (surface: PaginatedSurface) => {
          putCaret(surface, 4, 0);
          surface.type('!');
        };
        edit(sliced);
        sliced.flushPendingInput();
        expect(sliced.session.bodyText().startsWith('Item!')).toBe(true);
        const shown = sliced.layout();
        expect(tableOnFirstPage(shown)).toBe(true);
        // Typing on the first page must not measure the next
        // page of rows. The pages on screen still contain the edited cell.
        expect(firstCount).toBeLessThan(640);
        expect(reads.count).toEqual(firstCount);
        expect(shown.pages).toHaveLength(OPENING_FIRST_SCREEN_PAGES);
        sliced.undo();
        sliced.redo();
        expect(completeProgressiveOpen(sliced)).toBe(true);
        const final = sliced.layout();
        const full = completeLayout(bytes, edit);
        expect(sliced.session.bodyText()).toBe(full.text);
        expect(final.pages).toEqual(full.pages);
      } finally {
        sliced.destroy();
      }
    } finally {
      reads.dispose();
      restoreDeferral();
    }
  }, 120_000);

  for (const fixed of [true, false]) {
    test(`deleting a cover break shows the table on the first page soon (fixed: ${fixed})`, () => {
      const bytes = docx(paragraph('Contract') + pageBreak + table(fixed) + paragraph('End'));
      const reads = measured();
      try {
        const sliced = mount(bytes, true);
        try {
          expect(tableOnFirstPage(sliced.layout())).toBe(false);
          // The cover paragraphs only.
          expect(reads.count).toBeLessThan(4);
          const edit = (surface: PaginatedSurface) => {
            putCaret(surface, 1, 1);
            surface.deleteBackward();
          };
          edit(sliced);
          sliced.flushPendingInput();
          // A budget of 0 ms stops each step at its first pause point. A longer step also
          // measures rows after the table shows, and a faster machine measures more of them.
          let steps = 0;
          while (!tableOnFirstPage(sliced.layout())) {
            expect(continueProgressiveOpen(sliced, 0)).toBe(false);
            steps += 1;
          }
          const shown = sliced.layout();
          // A step pauses between rows. The table shows once its first page is complete.
          expect(steps).toBeLessThan(64);
          expect(reads.count).toBeLessThan(320);
          expect(completeProgressiveOpen(sliced)).toBe(true);
          const final = sliced.layout();
          expectFinalPages(shown, final);
          const full = completeLayout(bytes, edit);
          expect(sliced.session.bodyText()).toBe(full.text);
          expect(final.pages).toEqual(full.pages);
        } finally {
          sliced.destroy();
        }
      } finally {
        reads.dispose();
      }
    }, 120_000);
  }
});

// A trial layout may still move text around a floating table (w:tblpPr, CT_TblPPr,
// ECMA-376 Part 1 §17.4.57) or text frame (w:framePr, CT_FramePr, §17.3.1.11).
// A drawing (w:drawing, CT_Drawing, §17.3.3.9) anchored to a paragraph
// (wp:anchor, CT_Anchor, §20.4.2.3) can also move text while wrapping
// (wp:wrapSquare, CT_WrapSquare, §20.4.2.17).
const lead = paragraph(
  'Lead text that wraps around the floating object on the first page. '.repeat(6)
);
const floating = table(true, false, false, 1).replace(
  '<w:tblLayout w:type="fixed"/>',
  '<w:tblpPr w:leftFromText="180" w:rightFromText="180" w:vertAnchor="page" w:horzAnchor="page" w:tblpX="7000" w:tblpY="1500"/>' +
    '<w:tblW w:w="3000" w:type="dxa"/>'
);
const frame =
  '<w:p><w:pPr><w:framePr w:w="2200" w:h="800" w:x="100" w:y="100" w:wrap="around" w:hAnchor="margin" w:vAnchor="margin"/></w:pPr>' +
  '<w:r><w:t>Framed text</w:t></w:r></w:p>';
const drawing = anchor({
  id: 1,
  name: 'Rectangle',
  x: 0,
  y: 0,
  cx: 170 * EMU,
  cy: 65 * EMU,
  graphic: wsp(170 * EMU, 65 * EMU, 'rect', SOLID('FFE699')),
  uri: SHAPE_URI,
}).replace('<wp:wrapNone/>', '<wp:wrapSquare wrapText="bothSides"/>');

for (const [label, prefix] of [
  ['a floating table', floating],
  ['a text frame', frame],
  ['an anchored drawing', '<w:p>' + drawing + '</w:p>'],
] as const) {
  test(
    'the first screen waits for wrapping around ' + label,
    () => {
      const bytes = documentBytes(
        prefix + lead + table(true, false, false, 300) + paragraph('End')
      );
      const sliced = mount(bytes, true);
      try {
        const shown = sliced.layout();
        const full = completeLayout(bytes);
        expect(shown.pages[0]).toEqual(full.pages[0]);
        completeProgressiveOpen(sliced);
        expect(sliced.layout().pages).toEqual(full.pages);
      } finally {
        sliced.destroy();
      }
    },
    60000
  );
}

test('the first key after opening a table with footnotes does not finish a second table pass', () => {
  // w:footnoteReference (CT_FtnEdnRef, ECMA-376 Part 1 §17.11.14) links to a
  // w:footnote (CT_FtnEdn, §17.11.10) in w:footnotes (CT_Footnotes, §17.11.15).
  const parts = unzipSync(noteDoc('Note text', 6));
  let id = 0;
  const body = table(true, false, false, 600).replace(
    /Item (?:0|[1-5]00)<\/w:t>/g,
    (text) => text + '<w:footnoteReference w:id="' + ++id + '"/>'
  );
  expect(id).toBe(6);
  parts['word/document.xml'] = strToU8(
    strFromU8(parts['word/document.xml']!).replace(
      /<w:body>.*<\/w:body>/s,
      '<w:body>' + body + paragraph('End') + '</w:body>'
    )
  );
  const bytes = zipSync(parts);
  const edit = (surface: PaginatedSurface) => {
    putCaret(surface, 4, 0);
    surface.type('!');
    surface.flushPendingInput();
  };
  const full = completeLayout(bytes, edit);
  const sliced = mount(bytes, true);
  try {
    const before = sliced.layout().pages;
    expect(before.length).toBeGreaterThan(OPENING_FIRST_SCREEN_PAGES);
    const recorder = measuredParagraphTestRecorder();
    try {
      edit(sliced);
      expect(recorder.paragraphIds.length).toBeLessThan(150);
    } finally {
      recorder.dispose();
    }
    completeProgressiveOpen(sliced);
    expect(sliced.session.bodyText().startsWith('Item!')).toBe(true);
    expect(sliced.session.bodyText()).toBe(full.text);
    expect(sliced.layout().pages).toEqual(full.pages);
  } finally {
    sliced.destroy();
  }
}, 60000);

test('only a new, completed body table page reads the viewport', () => {
  const { pages } = completeLayout(docx(paragraph('Front') + pageBreak + paragraph('Back')));
  const progress: LayoutProgress = {
    inTable: true,
    pages,
    finalize: (pages) => ({ revision: 0, pages }),
  };
  let reads = 0;
  let after = 1;
  const host = {
    shown: () => {
      reads++;
      return { pages: pages.length, after };
    },
  };
  expect(pages).toHaveLength(2);
  expect(interimDue(undefined, 0, host)).toBe(false);
  expect(interimDue({ pages }, 0, host)).toBe(false);
  expect(interimDue({ ...progress, inTable: false }, 0, host)).toBe(false);
  expect(interimDue({ ...progress, settled: true }, 0, host)).toBe(false);
  expect(interimDue({ ...progress, wrapUp: () => {} }, 0, host)).toBe(false);
  expect(interimDue(progress, pages.length, host)).toBe(false);
  expect(reads).toBe(0);
  expect(interimDue(progress, 0, host)).toBe(false);
  after++;
  expect(interimDue(progress, 0, host)).toBe(true);
  expect(reads).toBe(2);

  // A pass can become unrestorable before it reaches the table.
  function* steps(): LayoutSteps<SemanticLayout> {
    yield { pages: [], restorable: false };
    yield progress;
    return { revision: 3, pages };
  }
  expect(firstOpeningLayout(steps(), () => {})).toEqual({
    layout: { revision: 3, pages },
    paused: null,
  });
});

// A w:numPr (CT_NumPr, ECMA-376 Part 1 §17.3.1.19) in each cell uses the same
// w:numId (CT_DecimalNumber, §17.9.18). Its count still holds on a text edit.
function numberedTable(): Uint8Array {
  const num = '<w:pPr><w:numPr><w:numId w:val="1"/></w:numPr></w:pPr>';
  const bytes = docx(
    table(true, false, false, 300).replaceAll('<w:p>', '<w:p>' + num) + paragraph('End')
  );
  const files = unzipSync(bytes);
  const types = '[Content_Types].xml';
  files[types] = strToU8(
    strFromU8(files[types]!).replace(
      '</Types>',
      '<Override PartName="/word/numbering.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.numbering+xml"/></Types>'
    )
  );
  files['word/_rels/document.xml.rels'] = strToU8(
    '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
      '<Relationship Id="n" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/numbering" Target="numbering.xml"/></Relationships>'
  );
  files['word/numbering.xml'] = strToU8(
    '<w:numbering xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">' +
      '<w:abstractNum w:abstractNumId="0"><w:lvl w:ilvl="0"><w:numFmt w:val="decimal"/><w:lvlText w:val="%1."/></w:lvl></w:abstractNum>' +
      '<w:num w:numId="1"><w:abstractNumId w:val="0"/></w:num></w:numbering>'
  );
  return zipSync(files);
}

test('typing in the first numbered cell keeps the completed list count', () => {
  const bytes = numberedTable();
  const restore = setDeferredLayoutForTest(OPENING_FIRST_SCREEN_PAGES, 0);
  const counts = listResolveBlockVisitTestRecorder();
  const edit = (surface: PaginatedSurface) => {
    putCaret(surface, 4);
    for (const key of ['!', '?']) {
      surface.type(key);
      surface.flushPendingInput();
    }
  };
  try {
    counts.reset();
    const sliced = mount(bytes, true);
    try {
      expect(counts.blockScans).toBeGreaterThan(0);
      expect(sliced.layout().pages).toHaveLength(OPENING_FIRST_SCREEN_PAGES);
      counts.reset();
      edit(sliced);
      expect(counts.blockScans).toBe(0);
      expect(sliced.session.bodyText().startsWith('Item!?')).toBe(true);
      expect(completeProgressiveOpen(sliced)).toBe(true);
      expect(sliced.layout().pages).toEqual(completeLayout(bytes, edit).pages);
    } finally {
      sliced.destroy();
    }
  } finally {
    counts.reset();
    restore();
  }
}, 60_000);

test('waits for another table page when the first pages cannot place the caret', () => {
  const { pages } = completeLayout(docx(table(true, false, false, 300)));
  const previous = { pages: pages.slice(0, 2), revision: 0 };
  const lines = [...paragraphLinesIndex(previous).values()].flat();
  const first = lines.find(({ pageIndex }) => pageIndex === 0)!.line.range;
  const last = lines.find(({ pageIndex }) => pageIndex === 1)!.line.range;
  const start = { paragraphId: first.paragraphId, offset: first.start };
  const end = { paragraphId: last.paragraphId, offset: last.end };
  const later = { paragraphId: 'later', offset: 1 };

  function show(head: typeof start, anchor = head, partial = true): number {
    const deferred = createDeferredLayout({
      current: () => previous,
      now: () => 0,
      revision: () => 1,
      selection: () => ({ head, anchor }),
      partial: () => partial,
      pageAfterView: () => 2,
      snapshot: () => () => {},
      publish: () => {},
    });
    function* steps(): LayoutSteps<SemanticLayout> {
      yield { pages: previous.pages, finalize: (shown) => ({ pages: shown, revision: 1 }) };
      return { pages, revision: 1 };
    }
    try {
      return deferred.run(steps(), 1).pages.length;
    } finally {
      deferred.cancel();
    }
  }

  const restore = setDeferredLayoutForTest(2, 0);
  try {
    expect(pages.length).toBeGreaterThan(2);
    expect(show(start)).toBe(2);
    expect(show(end)).toBe(pages.length);
    expect(show(later)).toBe(pages.length);
    expect(show(start, end)).toBe(pages.length);
    expect(show(start, start, false)).toBe(pages.length);
  } finally {
    restore();
  }
}, 60_000);
