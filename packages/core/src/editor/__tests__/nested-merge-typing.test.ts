// Typing in a merged cell of a nested table until its text passes the end of the page.

import { afterEach, expect, test } from 'bun:test';
import { mountPaginatedSurface } from '../paginated-surface.ts';
import { formatDefaultsDocx } from './paginated-surface-fixtures.ts';

const LINE = '<w:pPr><w:spacing w:before="0" w:after="0" w:line="280" w:lineRule="exact"/></w:pPr>';
const p = (text: string) => `<w:p>${LINE}<w:r><w:t>${text}</w:t></w:r></w:p>`;
const cell = (width: number, content: string, merge = '') =>
  `<w:tc><w:tcPr><w:tcW w:w="${width}" w:type="dxa"/>${merge}</w:tcPr>${content}</w:tc>`;
const table = (widths: readonly number[], rows: string) =>
  `<w:tbl><w:tblPr><w:tblLayout w:type="fixed"/></w:tblPr><w:tblGrid>${widths.map((width) => `<w:gridCol w:w="${width}"/>`).join('')}</w:tblGrid>${rows}</w:tbl>`;

const BODY_LINES = 36;
const form = table(
  [9000],
  `<w:tr>${cell(
    9000,
    table(
      [5000, 3000],
      `<w:tr><w:trPr><w:trHeight w:val="400" w:hRule="exact"/></w:trPr>${cell(5000, p('Notes'), '<w:vMerge w:val="restart"/>')}${cell(3000, p('Name'))}</w:tr>` +
        `<w:tr>${cell(5000, '<w:p/>', '<w:vMerge/>')}${cell(3000, p('Signature'))}</w:tr>`
    ) + '<w:p/>'
  )}</w:tr>`
);
const SECTION =
  '<w:sectPr><w:pgSz w:w="12240" w:h="15840"/><w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440" w:header="720" w:footer="720" w:gutter="0"/></w:sectPr>';

afterEach(() => document.body.replaceChildren());

function mount(bytes: Uint8Array) {
  const container = document.createElement('div');
  document.body.append(container);
  const result = mountPaginatedSurface(container, bytes, { scale: 1 });
  if (!result.ok) throw new Error(result.reason);
  return result.surface;
}

test('the merged cell of a nested table takes new lines past the page, and the file reopens', () => {
  const body = Array.from({ length: BODY_LINES }, (_, index) => p(`Clause ${index}`)).join('');
  const surface = mount(formatDefaultsDocx(body + form + p('End') + SECTION));
  const caret = { paragraphId: surface.session.paragraphIds()[BODY_LINES]!, offset: 5 };
  surface.setSelection({ anchor: caret, head: caret });
  expect(surface.layout().pages).toHaveLength(1);
  for (let line = 0; line < 12; line += 1) surface.splitParagraph();
  expect(surface.layout().pages).toHaveLength(2);

  const reopened = mount(surface.session.save());
  expect(reopened.layout().pages).toHaveLength(2);
  reopened.destroy();
  surface.destroy();
});
