// Placement from the block lists agrees with the laid-out pages.
//
// `bodyParagraphPlacement` answers "is this body paragraph on a page" without laying pages out,
// so a refresh update does not finish a long document's layout in one task to locate its
// changes. Every `true` it gives must match a fragment on the finished pages, in every revision
// view, for every shape layout treats specially. Shapes it cannot prove answer `undefined`.

import { GlobalRegistrator } from '@happy-dom/global-registrator';
if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();

import { afterEach, describe, expect, test } from 'bun:test';
import { strToU8, zipSync } from 'fflate';
import { mountPaginatedSurface, type PaginatedSurface } from '../paginated-surface.ts';
import { createSurfaceStyleDeps } from '../surface-pages.ts';
import { bodyParagraphPlacement } from '../../layout/paragraph-placement.ts';
import { paragraphFragmentsOf } from '../../layout/semantic-record-queries.ts';
import { paragraphTextOf } from '../../store/index.ts';
import { allParagraphs } from '../../binding/story-paragraphs.ts';
import { layoutProjectionOf, type ReviewDisplayMode } from '../../layout/revision-projection.ts';
import { createDocxEditor } from '../docx-editor.ts';
import { createDocumentRefresh } from '../document-refresh.ts';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const DATE = 'w:author="Processor" w:date="2030-01-01T00:00:00Z"';
let revisionId = 100;
const rid = () => `w:id="${revisionId++}"`;
const p = (text: string, pPr = '') =>
  `<w:p>${pPr ? `<w:pPr>${pPr}</w:pPr>` : ''}<w:r><w:t xml:space="preserve">${text}</w:t></w:r></w:p>`;
const hiddenEmpty = '<w:p><w:pPr><w:rPr><w:vanish/></w:rPr></w:pPr></w:p>';
const cell = (content: string, tcPr = '') =>
  `<w:tc><w:tcPr><w:tcW w:w="2000" w:type="dxa"/>${tcPr}</w:tcPr>${content}</w:tc>`;
const row = (cells: string, trPr = '') =>
  `<w:tr>${trPr ? `<w:trPr>${trPr}</w:trPr>` : ''}${cells}</w:tr>`;
const table = (rows: string) =>
  `<w:tbl><w:tblPr><w:tblW w:w="4000" w:type="dxa"/></w:tblPr><w:tblGrid><w:gridCol w:w="2000"/><w:gridCol w:w="2000"/></w:tblGrid>${rows}</w:tbl>`;

/** Every shape that layout removes, merges, or places specially, with a plain neighbour. */
function shapes(round: number): string {
  return [
    p(`Plain ${round}`),
    hiddenEmpty,
    p(`After hidden ${round}`),
    `<w:p><w:pPr><w:rPr><w:vanish/></w:rPr></w:pPr><w:r><w:t>Joined ${round}</w:t></w:r></w:p>`,
    p(`Joined target ${round}`),
    `<w:p><w:pPr><w:rPr><w:del ${rid()} ${DATE}/></w:rPr></w:pPr><w:del ${rid()} ${DATE}><w:r><w:delText>Deleted ${round}</w:delText></w:r></w:del></w:p>`,
    `<w:p><w:pPr><w:rPr><w:del ${rid()} ${DATE}/></w:rPr></w:pPr><w:r><w:t>Mark deleted ${round}</w:t></w:r></w:p>`,
    p(`Survivor ${round}`),
    `<w:p><w:pPr><w:rPr><w:ins ${rid()} ${DATE}/></w:rPr></w:pPr><w:ins ${rid()} ${DATE}><w:r><w:t>Inserted ${round}</w:t></w:r></w:ins></w:p>`,
    `<w:p><w:r><w:t xml:space="preserve">Partly </w:t></w:r><w:ins ${rid()} ${DATE}><w:r><w:t>inserted ${round}</w:t></w:r></w:ins></w:p>`,
    `<w:sdt><w:sdtPr/><w:sdtContent>${p(`In control ${round}`)}${hiddenEmpty}${p(`In control after ${round}`)}</w:sdtContent></w:sdt>`,
    `<w:customXml w:element="item">${p(`In custom XML ${round}`)}</w:customXml>`,
    `<w:p><w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText xml:space="preserve">QUOTE "a</w:instrText></w:r></w:p>`,
    `<w:p><w:r><w:instrText xml:space="preserve">b"</w:instrText></w:r><w:r><w:fldChar w:fldCharType="separate"/></w:r><w:r><w:t>ab ${round}</w:t></w:r><w:r><w:fldChar w:fldCharType="end"/></w:r></w:p>`,
    `<w:p><w:pPr><w:rPr><w:vanish/><w:specVanish/></w:rPr></w:pPr><w:r><w:t>Run-in ${round}</w:t></w:r></w:p>`,
    p(`Run-in body ${round}`),
    // A frame (`w:framePr`, 17.3.1.11) and a drop cap, which layout positions apart from the flow.
    p(
      `Framed ${round}`,
      '<w:framePr w:w="2000" w:hSpace="180" w:wrap="around" w:vAnchor="text" w:hAnchor="margin" w:x="1" w:y="1"/>'
    ),
    p(
      `D`,
      '<w:framePr w:dropCap="drop" w:lines="3" w:wrap="around" w:vAnchor="text" w:hAnchor="text"/>'
    ),
    p(`Drop cap body ${round}`),
    table(
      row(cell(p(`Cell A ${round}`)) + cell(hiddenEmpty + p(`Cell B ${round}`))) +
        row(
          cell(p(`Merge top ${round}`), '<w:vMerge w:val="restart"/>') + cell(p(`Right ${round}`))
        ) +
        row(cell(p(''), '<w:vMerge/>') + cell(p(`Right 2 ${round}`))) +
        row(cell(p(`Deleted row ${round}`)) + cell(p('x')), `<w:del ${rid()} ${DATE}/>`) +
        row(cell(p(`Inserted row ${round}`)) + cell(p('y')), `<w:ins ${rid()} ${DATE}/>`) +
        row(cell(hiddenEmpty) + cell(hiddenEmpty), '<w:hidden/>') +
        row(
          cell(table(row(cell(p(`Nested ${round}`)) + cell(p('n'))))) +
            cell(
              `<w:sdt><w:sdtPr/><w:sdtContent>${p(`Cell control ${round}`)}</w:sdtContent></w:sdt>`
            )
        )
    ),
    p(`After table ${round}`),
    ...Array.from({ length: 30 }, (_, index) => p(`Filler ${round}.${index} `.repeat(12))),
  ].join('');
}

function docx(body = Array.from({ length: 4 }, (_, round) => shapes(round)).join('')): Uint8Array {
  return zipSync({
    '[Content_Types].xml': strToU8(
      '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>'
    ),
    '_rels/.rels': strToU8(
      '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>'
    ),
    'word/document.xml': strToU8(
      `<w:document xmlns:w="${W}"><w:body>${body}<w:sectPr><w:pgSz w:w="12240" w:h="15840"/><w:pgMar w:top="1440" w:bottom="1440" w:left="1440" w:right="1440"/></w:sectPr></w:body></w:document>`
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

function mount(): PaginatedSurface {
  const container = document.createElement('div');
  document.body.append(container);
  const opened = mountPaginatedSurface(container, docx(), { scale: 1 });
  if (!opened.ok) throw new Error(opened.reason);
  mounted.push({ surface: opened.surface, container });
  return opened.surface;
}

const laidOutIds = (surface: PaginatedSurface) =>
  new Set(
    surface
      .layout()
      .pages.flatMap((page) => paragraphFragmentsOf(page).map((fragment) => fragment.paragraphId))
  );

describe('paragraph placement from block lists', () => {
  for (const mode of ['all-markup', 'simple-markup', 'proposed', 'original'] as const) {
    test(`agrees with the laid-out pages in ${mode}`, () => {
      const surface = mount();
      surface.setRevisionDisplayMode(mode as ReviewDisplayMode);
      const placed = laidOutIds(surface);
      const { styleCascade, numberingIndex } = createSurfaceStyleDeps(surface.session);
      const part = surface.session.part();
      const view = {
        displayMode: layoutProjectionOf(mode),
        authorFilter: undefined,
        styles: styleCascade(),
        numberingIndex: numberingIndex(),
      };
      const ids = allParagraphs(part).map((paragraph) => paragraph.id);
      const answered = ids.filter((id) => bodyParagraphPlacement(part, id, view) === true);
      // Every proven placement is on a page.
      expect(answered.filter((id) => !placed.has(id))).toEqual([]);
      // The rule answers the ordinary paragraphs, so a refresh rarely needs the pages.
      // The rule answers ordinary paragraphs, in the body, in controls, and in table cells.
      const ordinary = ids.filter((id) =>
        /^(Plain|Filler|After table|In control|In custom XML|Cell A|Cell control|Right)/.test(
          paragraphTextOf(part, id) ?? ''
        )
      );
      expect(ordinary.length).toBeGreaterThan(130);
      expect(ordinary.filter((id) => !answered.includes(id))).toEqual([]);
    });
  }

  test('a refresh update locates its tracked changes without finishing the layout', async () => {
    const plain = Array.from({ length: 300 }, (_, index) => p(`Line ${index} `.repeat(10))).join(
      ''
    );
    const scroll = document.createElement('div');
    scroll.className = 'docx-editor__scroll-container';
    const container = document.createElement('div');
    scroll.append(container);
    document.body.append(scroll);
    const editor = createDocxEditor({ container, document: docx(plain) });
    const refresh = createDocumentRefresh(editor);
    try {
      const submission = await refresh.capture();
      // Tracked insertions (w:ins, 17.13.5.18) at five places through the document.
      const marked = [10, 80, 150, 220, 290].reduce(
        (xml, index) =>
          xml.replace(
            p(`Line ${index} `.repeat(10)),
            `<w:p><w:ins ${rid()} ${DATE}><w:r><w:t xml:space="preserve">New </w:t></w:r></w:ins>` +
              `<w:r><w:t xml:space="preserve">${`Line ${index} `.repeat(10)}</w:t></w:r></w:p>`
          ),
        plain
      );
      // Count whole-layout reads after the update's edit: saving the submission before it
      // reads the layout too.
      const surface = editor.surface!;
      const read = surface.layout;
      const before = surface.session.packageRevision();
      let layoutReads = 0;
      surface.layout = () => {
        if (surface.session.packageRevision() !== before) layoutReads += 1;
        return read();
      };
      const result = await refresh.applyUpdate({
        submission,
        sequence: 1,
        bytes: docx(marked),
        mode: 'edit',
        // A host that names its changes; without a review module the tracked ones are not read.
        changes: [10, 80, 150, 220, 290].map((index) => ({
          id: `change-${index}`,
          location: { paragraphIndex: index, start: 0, end: 4, text: 'New ' },
        })),
      });
      expect(result.ok).toBe(true);
      if (!result.ok) return;
      expect(result.changes.map((change) => change.status)).toEqual(Array(5).fill('available'));
      // Locating the changes did not read the whole layout, which runs the pending layout
      // pass inside the update's task.
      expect(layoutReads).toBe(0);
      surface.layout = read;
      expect(refresh.highlightChanges()).toBe(5);
      // The paragraphs the lists placed are on the finished pages.
      const finished = laidOutIds(surface);
      const placedIds = allParagraphs(surface.session.part()).filter((_, index) =>
        [10, 80, 150, 220, 290].includes(index)
      );
      expect(placedIds.every((paragraph) => finished.has(paragraph.id))).toBe(true);
    } finally {
      editor.destroy();
      scroll.remove();
    }
  });
});
