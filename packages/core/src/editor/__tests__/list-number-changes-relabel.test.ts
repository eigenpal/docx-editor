// A reused page relabels the changed list numbers of its markers, and they match a cold layout.
//
// In All Markup, a list paragraph after a deleted one (`w:del` on its mark, CT_TrackChange,
// ECMA-376 Part 1 §17.13.5.15) shows its Original number struck and its Proposed number
// underlined. Inserting an item renumbers both. When the two numbers keep their width, the
// editor reuses the later pages and only relabels their markers: the relabel has to carry the
// change, or a reused page shows one number.

import { GlobalRegistrator } from '@happy-dom/global-registrator';
if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();

import { describe, expect, test } from 'bun:test';
import { strToU8, zipSync } from 'fflate';
import type { BlockFragmentRecord } from '../../layout/semantic-records.ts';
import { DEFAULT_REVISION_MARKUP } from '../../contracts/revision-markup.ts';
import { mountPaginatedSurface, type PaginatedSurface } from '../paginated-surface.ts';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const CT = 'http://schemas.openxmlformats.org/package/2006/content-types';
const REL = 'http://schemas.openxmlformats.org/package/2006/relationships';
const OD = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument';
const NUMREL = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/numbering';

// [100] .. [300]: every number keeps three digits before and after an insert.
/** The list; `complex` gives the marker a complex-script face (`w:rFonts` `w:cs`, 17.3.2.26). */
const numbering = (complex: boolean, format: string) =>
  `<w:numbering xmlns:w="${W}"><w:abstractNum w:abstractNumId="0"><w:lvl w:ilvl="0">` +
  `<w:start w:val="100"/><w:numFmt w:val="${format}"/><w:lvlText w:val="[%1]"/>` +
  (complex ? '<w:rPr><w:rFonts w:ascii="Latin" w:hAnsi="Latin" w:cs="Wide"/></w:rPr>' : '') +
  '<w:pPr><w:ind w:left="2160" w:hanging="1800"/></w:pPr></w:lvl></w:abstractNum>' +
  '<w:num w:numId="1"><w:abstractNumId w:val="0"/></w:num></w:numbering>';

const NUM_PR = '<w:numPr><w:ilvl w:val="0"/><w:numId w:val="1"/></w:numPr>';
const STAMP = 'w:author="Reviewer" w:date="2026-12-16T10:00:00Z"';

const STYLES_REL = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles';

/** A table style that sets 8 pt text in both faces, which reaches a list marker in its cells (17.7.6). */
const STYLES =
  `<w:styles xmlns:w="${W}"><w:docDefaults><w:rPrDefault><w:rPr>` +
  '<w:lang w:val="en-US"/></w:rPr></w:rPrDefault></w:docDefaults>' +
  '<w:style w:type="table" w:styleId="Small"><w:name w:val="Small"/>' +
  '<w:rPr><w:sz w:val="16"/><w:szCs w:val="16"/><w:lang w:val="fr-FR"/></w:rPr></w:style></w:styles>';

/** `paragraph` alone in a one-cell table with the 8 pt style. */
const inSmallTable = (paragraph: string) =>
  '<w:tbl><w:tblPr><w:tblStyle w:val="Small"/><w:tblW w:w="5000" w:type="dxa"/></w:tblPr>' +
  `<w:tblGrid><w:gridCol w:w="5000"/></w:tblGrid><w:tr><w:tc>${paragraph}</w:tc></w:tr></w:tbl>`;

function body(rtl: boolean, tables = false): string {
  const bidi = rtl ? '<w:bidi/>' : '';
  const items = [
    `<w:p><w:pPr>${bidi}${NUM_PR}<w:rPr><w:del w:id="1" ${STAMP}/></w:rPr></w:pPr>` +
      `<w:del w:id="2" ${STAMP}><w:r><w:delText>Deleted item</w:delText></w:r></w:del></w:p>`,
  ];
  for (let index = 0; index < 200; index += 1) {
    // A page break lets the flow line up again after the inserted item.
    if (index === 20) items.push('<w:p><w:r><w:br w:type="page"/></w:r></w:p>');
    const paragraph = `<w:p><w:pPr>${bidi}${NUM_PR}</w:pPr><w:r><w:t>Item ${index}</w:t></w:r></w:p>`;
    // Every tenth item after the break sits in a table, so reused pages hold table markers.
    items.push(tables && index > 20 && index % 10 === 0 ? inSmallTable(paragraph) : paragraph);
  }
  return items.join('') + '<w:sectPr/>';
}

function docx(rtl: boolean, tables = false, complex = false, format = 'decimal'): Uint8Array {
  return zipSync({
    '[Content_Types].xml': strToU8(
      `<Types xmlns="${CT}"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>` +
        '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>' +
        '<Override PartName="/word/numbering.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.numbering+xml"/>' +
        '<Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/></Types>'
    ),
    '_rels/.rels': strToU8(
      `<Relationships xmlns="${REL}"><Relationship Id="rId1" Type="${OD}" Target="word/document.xml"/></Relationships>`
    ),
    'word/_rels/document.xml.rels': strToU8(
      `<Relationships xmlns="${REL}"><Relationship Id="rId9" Type="${NUMREL}" Target="numbering.xml"/>` +
        `<Relationship Id="rId8" Type="${STYLES_REL}" Target="styles.xml"/></Relationships>`
    ),
    'word/numbering.xml': strToU8(numbering(complex, format)),
    'word/styles.xml': strToU8(STYLES),
    'word/document.xml': strToU8(
      `<w:document xmlns:w="${W}"><w:body>${body(rtl, tables)}</w:body></w:document>`
    ),
  });
}

/** Every marker: its text, change, and pieces with their sides and places. */
function markersOf(surface: PaginatedSurface): string[] {
  const out: string[] = [];
  const visit = (blocks: readonly BlockFragmentRecord[]): void => {
    for (const block of blocks) {
      if (block.kind === 'table') {
        for (const row of block.rows) for (const cell of row.cells) visit(cell.blocks);
        continue;
      }
      if (block.kind !== 'paragraph' || !block.marker) continue;
      const { text, change, pieces, box } = block.marker;
      const placed = pieces?.map(
        (piece) =>
          `${piece.text}:${piece.change}@${piece.box.x}/${piece.style.fontSizePt}/${piece.style.fontFamily}`
      );
      out.push(`${text}|${JSON.stringify(change)}|${box.x},${box.width}|${placed?.join(';')}`);
    }
  };
  for (const page of surface.layout().pages) visit(page.fragments);
  return out;
}

const PLAIN = { ...DEFAULT_REVISION_MARKUP, markRenumberedListItems: false };

function mount(
  bytes: Uint8Array,
  revisionMarkup = DEFAULT_REVISION_MARKUP
): { surface: PaginatedSurface; dispose(): void } {
  const container = document.createElement('div');
  document.body.append(container);
  const opened = mountPaginatedSurface(container, bytes, { revisionMarkup });
  if (!opened.ok) throw new Error(opened.reason);
  return {
    surface: opened.surface,
    dispose() {
      opened.surface.destroy();
      container.remove();
    },
  };
}

function coldMarkers(
  surface: PaginatedSurface,
  revisionMarkup = DEFAULT_REVISION_MARKUP
): string[] {
  const cold = mount(surface.session.save(), revisionMarkup);
  try {
    return markersOf(cold.surface);
  } finally {
    cold.dispose();
  }
}

describe('changed list numbers on reused pages', () => {
  test('plain renumbered items follow the setting, an insert, undo, and redo', () => {
    const { surface, dispose } = mount(docx(false, true));
    try {
      const marked = markersOf(surface);
      surface.setRevisionMarkup(PLAIN);
      const plain = markersOf(surface);
      expect(plain[0]).toStartWith('[100]|{"removed":"[100]"}');
      expect(plain[1]).toStartWith('[100]|undefined|');
      expect(plain.at(-1)).toStartWith('[299]|undefined|');
      expect(plain).toEqual(coldMarkers(surface, PLAIN));
      const first = surface.session.paragraphIds()[1]!;
      const position = { paragraphId: first, offset: 4 };
      surface.setSelection({ anchor: position, head: position });
      surface.splitParagraph();
      const after = markersOf(surface);
      expect(after.at(-1)).toStartWith('[300]|undefined|');
      expect(after).toEqual(coldMarkers(surface, PLAIN));
      expect(surface.state().perf!.reusedPages).toBeGreaterThan(0);
      surface.undo();
      expect(markersOf(surface)).toEqual(plain);
      surface.redo();
      expect(markersOf(surface)).toEqual(after);
      surface.undo();
      surface.setRevisionMarkup(DEFAULT_REVISION_MARKUP);
      expect(markersOf(surface)).toEqual(marked);
    } finally {
      dispose();
    }
  });

  test('keeps the language of table ordinals after a same-width edit', () => {
    const { surface, dispose } = mount(docx(false, true, false, 'ordinal'));
    try {
      const firstCell = () => markersOf(surface).find((marker) => marker.includes('/8'));
      expect(firstCell()).toStartWith('[131e][130e]|');
      const first = surface.session.paragraphIds()[1]!;
      const position = { paragraphId: first, offset: 4 };
      surface.setSelection({ anchor: position, head: position });
      surface.splitParagraph();
      expect(firstCell()).toStartWith('[132e][131e]|');
      expect(markersOf(surface)).toEqual(coldMarkers(surface));
      surface.undo();
      expect(firstCell()).toStartWith('[131e][130e]|');
    } finally {
      dispose();
    }
  });

  for (const rtl of [false, true])
    test(`keep the table style face of a marker in a table cell (rtl=${rtl})`, () => {
      const { surface, dispose } = mount(docx(rtl, true, rtl));
      try {
        const small = (markers: string[]) => markers.filter((marker) => marker.includes('/8'));
        expect(small(markersOf(surface)).length).toBeGreaterThan(5);
        const first = surface.session.paragraphIds()[1]!;
        surface.setSelection({
          anchor: { paragraphId: first, offset: 4 },
          head: { paragraphId: first, offset: 4 },
        });
        surface.splitParagraph();
        const after = markersOf(surface);
        expect(after).toEqual(coldMarkers(surface));
        expect(surface.state().perf!.reusedPages).toBeGreaterThan(0);
      } finally {
        dispose();
      }
    });

  for (const rtl of [false, true])
    test(`match a cold layout after an insert, undo, and redo (rtl=${rtl})`, () => {
      const { surface, dispose } = mount(docx(rtl));
      try {
        expect(surface.layout().pages.length).toBeGreaterThan(3);
        const before = markersOf(surface);
        expect(before[0]).toStartWith('[100]|{"removed":"[100]"}');
        expect(before.at(-1)).toStartWith('[300][299]|{"removed":"[300]","added":"[299]"}');
        // Enter in the first item that is not deleted.
        const first = surface.session.paragraphIds()[1]!;
        surface.setSelection({
          anchor: { paragraphId: first, offset: 4 },
          head: { paragraphId: first, offset: 4 },
        });
        surface.splitParagraph();
        const after = markersOf(surface);
        expect(after.at(-1)).toStartWith('[301][300]|{"removed":"[301]","added":"[300]"}');
        expect(after).toEqual(coldMarkers(surface));
        // The renumbered tail was reused and relabelled, not laid out again.
        expect(surface.state().perf!.reusedPages).toBeGreaterThan(0);

        surface.undo();
        expect(markersOf(surface)).toEqual(before);
        surface.redo();
        expect(markersOf(surface)).toEqual(after);
      } finally {
        dispose();
      }
    });
});
