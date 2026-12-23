// Real edits in one cell of an AutoFit table with tracked changes, in each revision view. Only
// the edited cell is measured again, and the page equals the saved document opened afresh.

import { GlobalRegistrator } from '@happy-dom/global-registrator';
if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();

import { afterEach, expect, test } from 'bun:test';
import { strToU8, zipSync } from 'fflate';
import { writeOoxmlPackage } from '@docx-editor.dev/core/store';
import { createFixedMeasurer, type SemanticLayout } from '@docx-editor.dev/core/layout';
import type { ReviewDisplayMode } from '../../contracts/editor.ts';
import { mountPaginatedSurface, type PaginatedSurface } from '../paginated-surface.ts';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const PKG = 'http://schemas.openxmlformats.org/package/2006';
const DOC = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument';
const STAMP = 'w:author="Ada" w:date="2026-01-01T00:00:00Z"';
const ROWS = 10;
/** The word of one cell. No other cell holds it, so a measured word names its cell. */
const word = (row: number, column: number) => `cell${String.fromCharCode(97 + row)}x${column}`;
const run = (text: string) => `<w:r><w:t xml:space="preserve">${text}</w:t></w:r>`;

function docx(): Uint8Array {
  const tracked =
    `<w:del w:id="5" ${STAMP}><w:r><w:delText>removedcontent</w:delText></w:r></w:del>` +
    `<w:ins w:id="6" ${STAMP}>${run('added')}</w:ins>`;
  const rows = Array.from({ length: ROWS }, (_, row) => {
    const cells = [0, 1, 2].map(
      (column) =>
        '<w:tc><w:tcPr><w:tcW w:w="0" w:type="auto"/></w:tcPr>' +
        `<w:p>${run(word(row, column))}${row === 0 && column === 2 ? tracked : ''}</w:p></w:tc>`
    );
    return `<w:tr>${cells.join('')}</w:tr>`;
  });
  return zipSync({
    '[Content_Types].xml': strToU8(
      `<Types xmlns="${PKG}/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>` +
        '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>'
    ),
    '_rels/.rels': strToU8(
      `<Relationships xmlns="${PKG}/relationships"><Relationship Id="rId1" Type="${DOC}" Target="word/document.xml"/></Relationships>`
    ),
    'word/document.xml': strToU8(
      `<w:document xmlns:w="${W}"><w:body><w:tbl><w:tblPr><w:tblW w:w="0" w:type="auto"/></w:tblPr>` +
        `<w:tblGrid>${'<w:gridCol w:w="900"/>'.repeat(3)}</w:tblGrid>${rows.join('')}</w:tbl><w:p/>` +
        '<w:sectPr/></w:body></w:document>'
    ),
  });
}

const mounted: { surface: PaginatedSurface; container: HTMLElement }[] = [];
afterEach(() => {
  for (const { surface, container } of mounted.splice(0)) {
    surface.destroy();
    container.remove();
  }
});

function mount(bytes: Uint8Array, revisionDisplayMode: ReviewDisplayMode) {
  const container = document.createElement('div');
  document.body.append(container);
  const fixed = createFixedMeasurer(6, 14);
  const words = new Set<string>();
  const opened = mountPaginatedSurface(container, bytes, {
    revisionDisplayMode,
    measurer: {
      ...fixed,
      measure(text, style) {
        if (text.startsWith('cell')) words.add(text.trim());
        return fixed.measure(text, style);
      },
    },
  });
  if (!opened.ok) throw new Error(opened.reason);
  const { surface } = opened;
  mounted.push({ surface, container });
  surface.layout();
  return {
    surface,
    /** The cell words that `edit` and its layout measured. */
    measuredBy(edit: () => void): string[] {
      words.clear();
      edit();
      surface.layout();
      return [...words];
    },
  };
}

const geometry = (layout: SemanticLayout) =>
  layout.pages.map((page) =>
    page.fragments.flatMap((fragment) =>
      fragment.kind !== 'table'
        ? []
        : fragment.rows.map((row) => ({
            box: row.box,
            cells: row.cells.map((placed) => ({
              box: placed.box,
              lines: placed.blocks.flatMap((block) =>
                block.kind === 'paragraph'
                  ? block.lines.map((line) => [
                      line.box,
                      line.spans.map((span) => span.text).join(''),
                    ])
                  : []
              ),
            })),
          }))
    )
  );

test.each(['all-markup', 'simple-markup', 'proposed', 'original'] as const)(
  'edits in one cell keep the measured widths of the others in the %s view',
  (mode) => {
    const { surface, measuredBy } = mount(docx(), mode);
    const edited = word(4, 1);
    const caret = (offset: number) => {
      const paragraphId = surface.session.paragraphIds()[4 * 3 + 1]!;
      surface.setSelection({ anchor: { paragraphId, offset }, head: { paragraphId, offset } });
    };
    const matchesSaved = () => {
      const saved = writeOoxmlPackage(surface.session.currentPackage());
      expect(geometry(surface.layout())).toEqual(geometry(mount(saved, mode).surface.layout()));
    };
    const opened = geometry(surface.layout());
    const others = (words: string[]) => words.filter((text) => !text.startsWith(edited));

    caret(edited.length);
    // Enter changes the structure of the cell, so the table reads every cell again.
    const steps: [string, () => void][] = [
      ['type', () => surface.type('Z')],
      ['type a wide word', () => surface.type('W'.repeat(30))],
      ['split', () => surface.splitParagraph()],
      ['type after the split', () => surface.type('next')],
      ['undo', () => surface.undo()],
      ['undo the split', () => surface.undo()],
      ['redo the split', () => surface.redo()],
      ['redo', () => surface.redo()],
    ];
    for (const [name, step] of steps) {
      expect({ name, others: others(measuredBy(step)) }).toEqual({ name, others: [] });
      matchesSaved();
    }
    expect(geometry(surface.layout())).not.toEqual(opened);
  }
);

test('switching views after an edit lays each view out as a fresh open does', () => {
  const { surface } = mount(docx(), 'proposed');
  const paragraphId = surface.session.paragraphIds()[4 * 3 + 1]!;
  surface.setSelection({ anchor: { paragraphId, offset: 2 }, head: { paragraphId, offset: 2 } });
  for (const mode of ['original', 'all-markup', 'proposed', 'simple-markup', 'original'] as const) {
    surface.setRevisionDisplayMode(mode);
    surface.type('wide');
    const saved = writeOoxmlPackage(surface.session.currentPackage());
    expect(geometry(surface.layout())).toEqual(geometry(mount(saved, mode).surface.layout()));
  }
});
