// A table row that moves, or gets a new column width, keeps the source paragraph of its
// joined text.
//
// A tracked paragraph mark (w:ins or w:del in w:pPr/w:rPr, CT_TrackChange, ECMA-376 Part 1
// §§17.13.5.20 and 17.13.5.15) joins its paragraph to the next one in a resolved view. When
// the paragraph that stays is empty, all text on the line belongs to the joined paragraph.

import { GlobalRegistrator } from '@happy-dom/global-registrator';
if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();

import { describe, expect, test } from 'bun:test';
import { createFixedMeasurer } from '@docx-editor.dev/core/layout';
import { strFromU8, unzipSync } from 'fflate';
import { writeOoxmlPackage } from '@docx-editor.dev/core/store';
import type { BlockFragmentRecord } from '../../layout/semantic-records.ts';
import {
  movedRowsTestRecorder,
  shiftedRowsTestRecorder,
} from '../../layout/table-row-geometry-reuse.ts';
import { mountPaginatedSurface, type PaginatedSurface } from '../paginated-surface.ts';
import { docx } from './paginated-surface-fixtures.ts';

const run = (text: string) => (text ? `<w:r><w:t>${text}</w:t></w:r>` : '');
const p = (text: string, mark = '') =>
  `<w:p>${mark ? `<w:pPr><w:rPr><w:${mark} w:id="1" w:author="Ada"/></w:rPr></w:pPr>` : ''}${run(text)}</w:p>`;
const cell = (content: string) =>
  `<w:tc><w:tcPr><w:tcW w:w="4000" w:type="dxa"/></w:tcPr>${content}</w:tc>`;
const table = (content: string) =>
  '<w:tbl><w:tblPr><w:tblW w:w="8000" w:type="dxa"/><w:tblLayout w:type="fixed"/></w:tblPr>' +
  '<w:tblGrid><w:gridCol w:w="4000"/><w:gridCol w:w="4000"/></w:tblGrid>' +
  `<w:tr>${cell(p('Top'))}${cell(p('Right'))}</w:tr>` +
  `<w:tr>${cell(content)}${cell(p('Side'))}</w:tr></w:tbl>${p('After.')}`;

/** Paragraph texts in document order, from the saved XML and not from the editor. */
function savedTexts(surface: PaginatedSurface): string[] {
  const parts = unzipSync(writeOoxmlPackage(surface.session.currentPackage()));
  return strFromU8(parts['word/document.xml']!)
    .split(/<w:p[ >/]/)
    .slice(1)
    .map((xml) => [...xml.matchAll(/<w:t[^>]*>([^<]*)<\/w:t>/g)].map((m) => m[1]).join(''));
}

/** Each span as its text and the text that its source range names in the saved document. */
function sources(surface: PaginatedSurface) {
  const texts = savedTexts(surface);
  const ids = surface.session.paragraphIds();
  const read = (blocks: readonly BlockFragmentRecord[]): (readonly [string, string])[] =>
    blocks.flatMap((block) =>
      block.kind === 'paragraph'
        ? block.lines.flatMap((line) =>
            line.spans.map((span) => {
              const { paragraphId, start, end } = span.range;
              return [span.text, texts[ids.indexOf(paragraphId)]!.slice(start, end)] as const;
            })
          )
        : block.rows.flatMap((row) => row.cells.flatMap((c) => read(c.blocks)))
    );
  return surface.layout().pages.flatMap((page) => read(page.fragments));
}

/** Fits on two lines of its cell. Only digits can move with more than one line. */
const DIGITS = '1234567890'.repeat(6);

const EDITS: Record<string, (surface: PaginatedSurface) => void> = {
  Enter: (surface) => surface.splitParagraph(),
  'typing that wraps': (surface) =>
    surface.type(' with enough words to need a second line in this cell'),
};

describe.each([
  ['original', 'ins'],
  ['proposed', 'del'],
] as const)('a row moves in the %s view', (view, mark) => {
  test.each([
    ['Enter', 'joined', 1],
    ['typing that wraps', 'joined', 1],
    ['Enter', 'joined', 2],
    ['typing that wraps', 'joined', 2],
    ['Enter', 'plain', 1],
    ['Enter', 'plain', 2],
  ])('after %s in the row above with %s text, lines: %i', (edit, kind, lineCount) => {
    const text = lineCount === 2 ? DIGITS : 'hello';
    const content = kind === 'joined' ? p(text, mark) + p('') : p(text);
    const container = document.body.appendChild(document.createElement('div'));
    const opened = mountPaginatedSurface(container, docx(table(content)), {
      revisionDisplayMode: view,
      measurer: createFixedMeasurer(6, 14),
    });
    if (!opened.ok) throw new Error(opened.reason);
    const { surface } = opened;
    const moves = shiftedRowsTestRecorder();
    try {
      const top = { paragraphId: surface.session.paragraphIds()[0]!, offset: 3 };
      surface.setSelection({ anchor: top, head: top });
      EDITS[edit]!(surface);
      const spans = sources(surface);
      const shown = spans.map(([value]) => value);
      expect(shown.join('')).toContain(text);
      expect(shown.filter((value) => value && text.includes(value))).toHaveLength(lineCount);
      expect(spans.map(([, source]) => source)).toEqual(shown);
      // A plain row still moves without a new layout.
      if (kind === 'plain') expect(moves.moved).toBeGreaterThan(0);
    } finally {
      moves.dispose();
      surface.destroy();
      container.remove();
    }
  });
});

/** Every box, line and text on the pages, without paragraph ids. A saved copy can change ids. */
function geometry(surface: PaginatedSurface): unknown {
  const ids = surface.session.paragraphIds();
  const read = (blocks: readonly BlockFragmentRecord[]): unknown[] =>
    blocks.map((block) =>
      block.kind === 'paragraph'
        ? [
            block.box,
            block.lines.map((line) => [
              line.box,
              line.spans.map(({ text, box, range }) => [
                text,
                box,
                ids.indexOf(range.paragraphId),
                range.start,
                range.end,
              ]),
            ]),
          ]
        : [
            block.box,
            block.columnEdges,
            block.rows.map((row) => [row.box, row.cells.map((c) => [c.box, read(c.blocks)])]),
          ]
    );
  return surface.layout().pages.map((page) => read(page.fragments));
}

// AutoFit (w:tblLayout, CT_TblLayoutType, §17.4.52) fits a column to its longest word. A longer
// word in the first column makes that column wider. The digits already fill the page, so a longer
// word in the second column makes the first one narrower.
const autoCell = (content: string) =>
  `<w:tc><w:tcPr><w:tcW w:w="0" w:type="auto"/></w:tcPr>${content}</w:tc>`;
const small = (text: string) =>
  `<w:p><w:r><w:rPr><w:sz w:val="4"/></w:rPr><w:t>${text}</w:t></w:r></w:p>`;
const autoTable = (content: string) =>
  '<w:tbl><w:tblPr><w:tblW w:w="0" w:type="auto"/></w:tblPr>' +
  '<w:tblGrid><w:gridCol w:w="4000"/><w:gridCol w:w="4000"/></w:tblGrid>' +
  `<w:tr>${autoCell(p('Topmost'))}${autoCell(small('Right'))}</w:tr>` +
  `<w:tr>${autoCell(content)}${autoCell(small('Side'))}</w:tr></w:tbl>${p('After.')}`;

describe.each([
  ['original', 'ins'],
  ['proposed', 'del'],
] as const)('a column width changes in the %s view', (view, mark) => {
  test.each([
    ['joined', 1],
    ['joined', 2],
    ['plain', 1],
    ['plain', 2],
  ] as const)('with %s text, lines: %i', (kind, lineCount) => {
    const text = lineCount === 2 ? DIGITS : 'hello';
    const content = kind === 'joined' ? p(text, mark) + p('') : p(text);
    const opened: PaginatedSurface[] = [];
    const open = (bytes: Uint8Array) => {
      const result = mountPaginatedSurface(document.createElement('div'), bytes, {
        revisionDisplayMode: view,
        measurer: createFixedMeasurer(8, 14),
      });
      if (!result.ok) throw new Error(result.reason);
      opened.push(result.surface);
      return result.surface;
    };
    const surface = open(docx(autoTable(content)));
    const table = () => {
      const block = surface.layout().pages[0]!.fragments[0]!;
      if (block.kind !== 'table') throw new Error('no table');
      return block;
    };
    const typeAt = (paragraphId: string, offset: number, value: string) => {
      const at = { paragraphId, offset };
      surface.setSelection({ anchor: at, head: at });
      surface.type(value);
    };
    const moves = movedRowsTestRecorder();
    try {
      const width = table().columnEdges[1]!;
      typeAt(surface.session.paragraphIds()[lineCount - 1]!, 3, 'mm');
      const changed = table().columnEdges[1]! - width;
      expect(lineCount === 2 ? -changed : changed).toBeGreaterThan(0.5);
      // A plain row still takes the new width without a new layout.
      if (kind === 'plain') expect(moves.moved).toBeGreaterThan(0);

      const block = table().rows[1]!.cells[0]!.blocks[0]!;
      if (block.kind !== 'paragraph') throw new Error('no text');
      const spans = block.lines.flatMap((line) => line.spans);
      expect(block.lines).toHaveLength(lineCount);
      expect(spans.map((span) => span.text).join('')).toBe(text);
      expect(sources(surface).map(([, source]) => source)).toEqual(
        sources(surface).map(([shown]) => shown)
      );
      expect(geometry(surface)).toEqual(
        geometry(open(writeOoxmlPackage(surface.session.currentPackage())))
      );

      // Type at the start of the last line, through the source that the page gives.
      const { paragraphId, start } = spans.at(-1)!.range;
      typeAt(paragraphId, start, 'X');
      const typed = text.slice(0, start) + 'X' + text.slice(start);
      expect(savedTexts(surface)[2]).toBe(typed);
    } finally {
      moves.dispose();
      for (const each of opened) each.destroy();
    }
  });
});
