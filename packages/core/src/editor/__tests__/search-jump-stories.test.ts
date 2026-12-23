// A jump puts the paragraph 24 CSS pixels below the top of the view in every story: the
// body, w:hdr and w:ftr (CT_HdrFtr, ECMA-376 Part 1 §17.10.4 and §17.10.3), w:footnote and
// w:endnote (CT_FtnEdn, §17.11.10 and §17.11.2).

import { afterEach, describe, expect, test } from 'bun:test';
import type { ViewScope } from '../../contracts/editor-scope.ts';
import { FILLER, mountAnchorEditor, replacePart } from './scroll-to-anchor-fixture.ts';
import {
  ENDNOTE_SCOPE_ID,
  FOOTER_R_ID,
  FOOTNOTE_SCOPE_ID,
  HEADER_R_ID,
  storyParityDocx,
} from './story-parity-fixture.ts';

const PADDING = 24;
const STORIES: Record<string, ViewScope | undefined> = {
  body: undefined,
  header: { kind: 'headerFooter', rId: HEADER_R_ID },
  footer: { kind: 'headerFooter', rId: FOOTER_R_ID },
  footnote: { kind: 'note', id: FOOTNOTE_SCOPE_ID },
  endnote: { kind: 'note', id: ENDNOTE_SCOPE_ID },
};

const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const cleanup of cleanups.splice(0).reverse()) cleanup();
});

function open(scope: ViewScope | undefined, zoom: number) {
  const mounted = mountAnchorEditor(
    replacePart(storyParityDocx(), 'word/document.xml', (xml) =>
      xml.replace('<w:body>', `<w:body>${FILLER}`)
    )
  );
  cleanups.push(mounted.destroy);
  const { editor, host } = mounted;
  expect(editor.setZoom(zoom).ok).toBe(true);
  const match = editor
    .findMatches('Beta')
    .find((entry) => JSON.stringify(entry.scope) === JSON.stringify(scope))!;
  expect(match).toBeDefined();

  /**
   * Where the painter put the paragraph's line, from the inline positions of the line and its
   * parents. It does not use the reveal's own geometry. A header and a footer repeat on every
   * page, and a jump shows the first copy.
   */
  const paintedTop = (): number => {
    const repeats = scope?.kind === 'headerFooter';
    const text = host.querySelector<HTMLElement>(
      `.docx-page${repeats ? '[data-page-index="0"]' : ''} ` +
        `[data-paragraph-id="${match.blockId}"] .docx-line`
    );
    expect(text?.textContent).toContain('Beta');
    let top = 0;
    let element: HTMLElement | null = text;
    for (; element; element = element.parentElement) {
      // A line inside a snapped paragraph is laid out larger, then scaled back.
      const snap = Number(
        element.parentElement?.closest<HTMLElement>('[data-docx-scaled]')?.dataset.docxScaled ?? 1
      );
      top += (Number.parseFloat(element.style.top) || 0) / snap;
      if (element.classList.contains('docx-page')) break;
    }
    expect(element).not.toBeNull();
    return top;
  };
  return { ...mounted, match, paintedTop };
}

describe('a jump to a match in each story', () => {
  for (const [story, scope] of Object.entries(STORIES)) {
    for (const zoom of [0.5, 1, 2]) {
      for (const from of [0, 50_000]) {
        test(`selectMatch shows the ${story} at zoom ${zoom} from ${from}`, () => {
          const { editor, scroller, match, paintedTop } = open(scope, zoom);
          scroller.scrollTop = from;
          expect(editor.selectMatch(match)).toEqual({ ok: true, changed: false });

          expect(paintedTop() - scroller.scrollTop).toBeCloseTo(PADDING, 3);
          expect(editor.getActiveScope()).toEqual(scope ?? { kind: 'body' });
          expect(editor.surface!.state().selection).toEqual({
            anchor: { paragraphId: match.blockId, offset: match.start },
            head: { paragraphId: match.blockId, offset: match.start + match.length },
          });
        });
      }
    }

    test(`scrollToBlock shows the ${story} and keeps the selection`, () => {
      const { editor, scroller, match, paintedTop } = open(scope, 1);
      const selection = editor.surface!.state().selection;
      scroller.scrollTop = 50_000;
      expect(editor.scrollToBlock(match.blockId)).toBe(true);
      expect(paintedTop() - scroller.scrollTop).toBeCloseTo(PADDING, 3);
      expect(editor.surface!.state().selection).toEqual(selection);
    });
  }
});
