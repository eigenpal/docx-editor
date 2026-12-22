// The caret keys after an edit moves a word of a joined table paragraph to the other page.
//
// A deleted paragraph mark (w:del, CT_TrackChange, ECMA-376 Part 1 §17.13.5.15) joins two
// paragraphs into one block. Typing in another row changes the column widths of an automatic
// table, and a line of the first paragraph can then move across the page break. Each key must
// reach the position that it reaches when nothing is kept from before the edit.
import { GlobalRegistrator } from '@happy-dom/global-registrator';
if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();

import { expect, test } from 'bun:test';
import { carryPageOrder } from '../../layout/document-order.ts';
import { carryParagraphPageRoutes, paragraphLinesFor } from '../../layout/paragraph-lines.ts';
import { caretStops, moveCaret, type SemanticPosition } from '../../layout/semantic-interaction.ts';
import { paragraphFragmentsOf, type SemanticLayout } from '../../layout/semantic-records.ts';
import { carryPageParagraphNames } from '../../layout/story-fragments.ts';
import { mountPaginatedSurface } from '../paginated-surface.ts';
import { docx, paragraph } from './paginated-surface-fixtures.ts';

const run = (text: string) => `<w:r><w:t xml:space="preserve">${text}</w:t></w:r>`;
const cell = (body: string) =>
  `<w:tc><w:tcPr><w:tcW w:w="0" w:type="auto"/></w:tcPr>${body}</w:tc>`;
const table = (inner: string) =>
  '<w:tbl><w:tblPr><w:tblW w:w="0" w:type="auto"/></w:tblPr><w:tblGrid><w:gridCol w:w="4000"/>' +
  `<w:gridCol w:w="4000"/></w:tblGrid><w:tr>${cell(paragraph('a'))}${cell(paragraph('bbbbbb'))}` +
  `</w:tr><w:tr>${cell(inner)}${cell(paragraph('cc'))}</w:tr></w:tbl>${paragraph('after')}`;
const KEEP = '<w:pPr><w:widowControl w:val="0"/></w:pPr>';
const JOIN =
  '<w:pPr><w:widowControl w:val="0"/><w:rPr><w:del w:id="1" w:author="A"/></w:rPr></w:pPr>';

function mount(body: string) {
  const container = document.body.appendChild(document.createElement('div'));
  const mounted = mountPaginatedSurface(container, docx(body), {
    scale: 1,
    revisionDisplayMode: 'proposed',
  });
  if (!mounted.ok) throw new Error(mounted.reason);
  return mounted.surface;
}

/** New page and fragment objects, so no kept page names, routes or lines apply. */
const fresh = (layout: SemanticLayout): SemanticLayout => ({
  ...layout,
  pages: layout.pages.map((page) => ({ ...page, fragments: [...page.fragments] })),
});

/** New objects with only what the edit kept for this layout, as the first key after it sees. */
function afterEdit(layout: SemanticLayout): SemanticLayout {
  const copy = fresh(layout);
  layout.pages.forEach((page, at) => {
    carryPageParagraphNames(page, copy.pages[at]!);
    carryPageOrder(page, copy.pages[at]!);
  });
  carryParagraphPageRoutes(layout, copy);
  return copy;
}

test('caret keys follow a joined paragraph after typing in another table row', () => {
  const text = Array.from({ length: 430 }, (_, at) =>
    'abcdefghijkl'.slice(0, 2 + ((at * at * 7 + at * 3) % 10))
  ).join(' ');
  const plain = mount(table(`<w:p>${KEEP}${run(text)}</w:p>`));
  const long = plain.session.paragraphIds()[2];
  // The first paragraph ends where the first page ends.
  const cut = paragraphFragmentsOf(plain.layout().pages[0]!)
    .flatMap((fragment) => fragment.lines)
    .filter((line) => line.range.paragraphId === long)
    .at(-1)!.range.end;
  plain.destroy();

  const surface = mount(
    table(`<w:p>${JOIN}${run(text.slice(0, cut))}</w:p><w:p>${KEEP}${run(text.slice(cut))}</w:p>`)
  );
  const ids = [...surface.session.paragraphIds()];
  for (const id of ids) paragraphLinesFor(surface.layout(), id);
  const pagesOf = (layout: SemanticLayout) =>
    new Set(paragraphLinesFor(layout, ids[2]!).map(({ pageIndex }) => pageIndex)).size;
  const spread = new Set([pagesOf(fresh(surface.layout()))]);
  const sequences = [
    ['lineEnd', 'down'],
    ['lineEnd', 'up', 'down'],
    ['down', 'up', 'lineEnd'],
  ] as const;
  for (let typed = 0; typed < 3; typed += 1) {
    const at = { paragraphId: ids[1]!, offset: 3 };
    surface.setSelection({ anchor: at, head: at });
    surface.type('w');
    const layout = surface.layout();
    spread.add(pagesOf(fresh(layout)));
    const stops = caretStops(fresh(layout));
    const edges = stops.filter(
      ({ lineId }, index) =>
        lineId !== stops[index - 1]?.lineId || lineId !== stops[index + 1]?.lineId
    );
    for (const { position } of edges)
      for (const keys of sequences) {
        const go = (from: SemanticLayout) => {
          let reached: SemanticPosition = position;
          let x: number | null = null;
          for (const key of keys) {
            const moved = moveCaret(from, reached, key, x);
            if (!moved) break;
            reached = moved.position;
            x = moved.desiredX;
          }
          return reached;
        };
        expect([typed, position, keys, go(afterEdit(layout))]).toEqual([
          typed,
          position,
          keys,
          go(fresh(layout)),
        ]);
      }
  }
  // The edits must move the first paragraph across the page break, or nothing was checked.
  expect(spread.size).toBeGreaterThan(1);
  surface.destroy();
}, 60_000);
