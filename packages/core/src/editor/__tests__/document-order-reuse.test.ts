// Every layout has a paragraph order, and a keystroke publishes a new layout. The order of a
// long document is kept while its pages list the same paragraphs, and is built again when an
// edit adds or removes one.

import { GlobalRegistrator } from '@happy-dom/global-registrator';
if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();

import { expect, test } from 'bun:test';
import { strToU8, zipSync } from 'fflate';
import { documentOrder, documentOrderIndex } from '../../layout/document-order.ts';
import { paragraphTextFromLayout } from '../../layout/semantic-interaction.ts';
import type { PageRecord } from '../../layout/semantic-records.ts';
import { createDocxEditor } from '../docx-editor.ts';
import { docx as bodyDocx, openLayout, paragraph } from './paginated-surface-fixtures.ts';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const CT = 'http://schemas.openxmlformats.org/package/2006/content-types';
const REL = 'http://schemas.openxmlformats.org/package/2006/relationships';
const OD = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument';

function docx(): Uint8Array {
  const body: string[] = [];
  for (let index = 0; index < 120; index += 1)
    body.push(`<w:p><w:r><w:t>Paragraph ${index} with some words to wrap.</w:t></w:r></w:p>`);
  return zipSync({
    '[Content_Types].xml': strToU8(
      `<Types xmlns="${CT}"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>`
    ),
    '_rels/.rels': strToU8(
      `<Relationships xmlns="${REL}"><Relationship Id="rId1" Type="${OD}" Target="word/document.xml"/></Relationships>`
    ),
    'word/document.xml': strToU8(
      `<w:document xmlns:w="${W}"><w:body>${body.join('')}</w:body></w:document>`
    ),
  });
}

test('a keystroke keeps the paragraph order, and a new paragraph rebuilds it', () => {
  const container = document.createElement('div');
  document.body.append(container);
  const editor = createDocxEditor({ container, document: docx() });
  try {
    const surface = editor.surface!;
    const caret = (index: number, offset: number) => {
      const paragraphId = surface.session.paragraphIds()[index]!;
      surface.setSelection({ anchor: { paragraphId, offset }, head: { paragraphId, offset } });
    };
    const first = surface.layout();
    const order = documentOrder(first);
    const index = documentOrderIndex(first);
    expect(order).toEqual([...surface.session.paragraphIds()]);

    caret(60, 3);
    surface.type('x');
    const typed = surface.layout();
    expect(typed).not.toBe(first);
    expect(documentOrder(typed)).toBe(order);
    expect(documentOrderIndex(typed)).toBe(index);

    caret(60, 5);
    surface.splitParagraph();
    const split = surface.layout();
    expect(documentOrder(split)).not.toBe(order);
    expect(documentOrder(split)).toEqual([...surface.session.paragraphIds()]);
    expect(documentOrderIndex(split).size).toBe(order.length + 1);
  } finally {
    editor.destroy();
    container.remove();
  }
});

type Blocks = PageRecord['fragments'];

/** The same pages in a new list, with the number of reads of each position. */
function counted(pages: readonly PageRecord[]) {
  const reads = pages.map(() => 0);
  const list = [...pages];
  pages.forEach((page, i) =>
    Object.defineProperty(list, i, {
      get() {
        reads[i]! += 1;
        return page;
      },
    })
  );
  return { list, reads };
}

/**
 * Order a layout of four pages, then a layout that replaces its third page. A w:p (CT_P,
 * ECMA-376 Part 1 §17.3.1.22) with w:pageBreakBefore (CT_OnOff, §17.3.1.23) starts each new page.
 */
function orderAfterPageChange(change: (blocks: Blocks) => Blocks) {
  const pageBreak = '<w:p><w:pPr><w:pageBreakBefore/></w:pPr>';
  const pages = [0, 1, 2, 3].map((i) => paragraph(`a${i}`) + paragraph(`b${i}`));
  const body = pages.map((page, i) => (i ? page.replace('<w:p>', pageBreak) : page)).join('');
  const { layout } = openLayout(bodyDocx(body));
  expect(layout.pages).toHaveLength(4);
  const previous = counted(layout.pages);
  const first = documentOrder({ ...layout, pages: previous.list });
  // A first order reads its own pages, and can compare them with the order of another document.
  previous.reads.fill(0);
  const current = counted(
    layout.pages.map((page, i) => (i === 2 ? { ...page, fragments: change(page.fragments) } : page))
  );
  const order = documentOrder({ ...layout, revision: 1, pages: current.list });
  return {
    kept: order === first,
    texts: order.map((id) => paragraphTextFromLayout(layout, id)),
    previous: Math.max(...previous.reads),
    current: Math.max(...current.reads),
  };
}

test('a page with the same paragraphs keeps the order for one read of each page list', () => {
  const { kept, texts, previous, current } = orderAfterPageChange((blocks) => [...blocks]);
  expect(texts).toEqual(['a0', 'b0', 'a1', 'b1', 'a2', 'b2', 'a3', 'b3']);
  // A rebuild gives the same texts, and reads neither list more than once.
  expect(kept, 'the first order is kept').toBe(true);
  expect(previous, 'reads of a page in the previous list').toBeLessThanOrEqual(1);
  expect(current, 'reads of a page in the current list').toBeLessThanOrEqual(1);
});

test('a page with its paragraphs in another order gives a new order', () => {
  const { kept, texts, previous, current } = orderAfterPageChange((blocks) =>
    [...blocks].reverse()
  );
  expect(texts).toEqual(['a0', 'b0', 'a1', 'b1', 'b2', 'a2', 'a3', 'b3']);
  expect(kept, 'the first order is kept').toBe(false);
  expect(previous, 'reads of a page in the previous list').toBeLessThanOrEqual(1);
  // One read to compare the pages, and one to build the new order.
  expect(current, 'reads of a page in the current list').toBeLessThanOrEqual(2);
});
