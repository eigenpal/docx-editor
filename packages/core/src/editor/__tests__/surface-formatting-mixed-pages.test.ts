// An edit can publish the pages it has laid out with the previous layout's pages after them
// (`surface-deferred-layout.ts`). A paragraph that moved up is then on a new page and on an old
// one. A toolbar read must answer as a scan from the first page of the same layout.

import { expect, test } from 'bun:test';
import { formattingAt } from '../surface-formatting.ts';
import { paragraphFormattingEntry } from '../surface-formatting-index.ts';
import { formattingReference } from './surface-formatting-reference.ts';
import { lay, load } from '../../layout/__tests__/table-row-keep-fixtures.ts';
import { paragraphLinesFor } from '../../layout/paragraph-lines.ts';
import { pageNamedParagraphs } from '../../layout/story-fragments.ts';
import type { SemanticLayout } from '../../layout/semantic-records.ts';

interface Text {
  readonly lines: number;
  /** w:jc (CT_Jc, ECMA-376 Part 1 §17.3.1.13). */
  readonly jc: 'left' | 'center' | 'right' | 'both';
  /** A deleted paragraph mark (w:del, CT_TrackChange, §17.13.5.15) joins the next paragraph. */
  readonly joins?: true;
}
const layoutOf = (paragraphs: readonly Text[], displayMode: 'all-markup' | 'proposed') =>
  lay(
    load(
      paragraphs
        .map(({ lines, jc, joins }, at) => {
          const mark = joins ? '<w:rPr><w:del w:id="1" w:author="A"/></w:rPr>' : '';
          const text = Array.from({ length: lines }, (_, line) => `<w:t>p${at}-${line}</w:t>`);
          return (
            '<w:p><w:pPr><w:widowControl w:val="0"/>' +
            '<w:spacing w:before="0" w:after="0" w:line="280" w:lineRule="exact"/>' +
            `<w:jc w:val="${jc}"/>${mark}</w:pPr>` +
            `${lines ? `<w:r>${text.join('<w:br/>')}</w:r>` : ''}</w:p>`
          );
        })
        .join('')
    ),
    15,
    { displayMode }
  );
const fill = (count: number, lines: number): Text[] =>
  Array.from({ length: count }, () => ({ lines, jc: 'left' }));
const toolbar = (layout: SemanticLayout, paragraphId: string) => {
  const caret = { paragraphId, offset: 0 };
  return formattingAt(layout, { anchor: caret, head: caret }, undefined, undefined, null, [
    paragraphId,
  ]);
};

// The text before paragraph 7 gets shorter, so the paragraph moves to an earlier page.
const TARGET = 7;
const tail = fill(12, 6);
const document = (before: number, joining: Text, target: Text) => [
  ...fill(6, before),
  joining,
  target,
  ...tail,
];
const EDITS = {
  'text is deleted': [
    document(10, { lines: 3, jc: 'center', joins: true }, { lines: 2, jc: 'right' }),
    document(2, { lines: 3, jc: 'center', joins: true }, { lines: 0, jc: 'both' }),
  ],
  'an empty paragraph is joined': [
    document(10, { lines: 3, jc: 'center' }, { lines: 0, jc: 'right' }),
    document(2, { lines: 3, jc: 'center', joins: true }, { lines: 0, jc: 'both' }),
  ],
  'two empty paragraphs are joined': [
    document(10, { lines: 0, jc: 'center' }, { lines: 0, jc: 'right' }),
    document(2, { lines: 0, jc: 'center', joins: true }, { lines: 0, jc: 'both' }),
  ],
  'text moves up': [
    document(10, { lines: 3, jc: 'center' }, { lines: 2, jc: 'right' }),
    document(2, { lines: 3, jc: 'center' }, { lines: 2, jc: 'both' }),
  ],
} as const;

for (const [name, [before, after]] of Object.entries(EDITS))
  test(`toolbar formatting while old pages follow new ones: ${name}`, () => {
    let laterCopies = 0;
    for (const displayMode of ['all-markup', 'proposed'] as const) {
      const old = layoutOf(before, displayMode);
      const next = layoutOf(after, displayMode);
      for (let count = 1; count < Math.min(old.pages.length, next.pages.length); count += 1) {
        const pages = [...next.pages.slice(0, count), ...old.pages.slice(count)];
        const ids = [...new Set(pages.flatMap((page) => [...pageNamedParagraphs(page)]))];
        const target = ids.find((id) => id.endsWith(`.${TARGET}`))!;
        const named = pages.flatMap((page, at) =>
          pageNamedParagraphs(page).has(target) ? [at] : []
        );
        const layout = { ...next, pages } as SemanticLayout;
        const reference = formattingReference();
        // The target first, then every paragraph from the last one, then the target again.
        for (const id of [target, ...ids.slice().reverse(), target]) {
          // A separate copy reads the paragraph from the first page before its toolbar read.
          const scanned = { ...layout };
          const scan = reference(scanned, id)!;
          expect(paragraphFormattingEntry(scanned, id)!.fragment).toBe(scan.fragment);
          expect(toolbar(layout, id)).toEqual(toolbar(scanned, id));
          expect(paragraphFormattingEntry(layout, id)!.fragment).toBe(scan.fragment);
        }
        if (named.length < 2) continue;
        // The new page has the new alignment. Only the old copy has the previous one.
        expect(toolbar({ ...layout }, target).alignment).toBe('both');
        const firstLine = paragraphLinesFor(layout, target)[0]?.pageIndex;
        if (firstLine !== undefined && firstLine > named[0]!) laterCopies += 1;
      }
    }
    // Except for plain text, the new page draws the empty paragraph without a line of its own.
    if (name !== 'text moves up') expect(laterCopies).toBeGreaterThan(0);
  });
