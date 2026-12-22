// The floating drawing at the caret, checked against a scan of every page.
//
// A wp:anchor (CT_Anchor, ECMA-376 Part 1 §20.4.2.3) is published on its page under the w:p
// (CT_P, §17.3.1.22) that anchors it. The lookup skips the pages when placement proves that a
// paragraph anchors nothing. The scan here reads only the published pages, so it shares no
// step with that proof or with the index behind it.

import { GlobalRegistrator } from '@happy-dom/global-registrator';
if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();

import { afterEach, describe, expect, test } from 'bun:test';
import { resolveSelectedDrawingRecord } from '../selected-drawing-record.ts';
import type { PaginatedSurface } from '../paginated-surface.ts';
import { paragraphHasNoDrawing } from '../../layout/drawing-paragraph-change.ts';
import { anchoredDrawingsOfParagraph } from '../../layout/paragraph-anchored-drawings.ts';
import { paragraphLinesFor } from '../../layout/paragraph-lines.ts';
import { paragraphFragmentsOnPage, placedParagraph } from '../../layout/story-fragments.ts';
import type { AnchoredDrawingRecord, SemanticLayout } from '../../layout/semantic-records.ts';
import { findNode } from '../../store/package/ooxml-edit.ts';
import { INLINE_PICTURE, PICTURE, TEXT_BOX, editors, open } from './drawing-paste-fixture.ts';
import { BEHIND, GROUP, LINE, p, text } from './shape-selection-fixture.ts';

afterEach(() => {
  for (const editor of editors.splice(0)) editor.destroy();
  document.body.replaceChildren();
});

type Answer = (drawing: AnchoredDrawingRecord) => boolean;

const at =
  (paragraphId: string, offset: number, wanted: string | null): Answer =>
  (drawing) =>
    drawing.anchorParagraphId === paragraphId &&
    !drawing.accessibility.hidden &&
    (wanted === null || drawing.drawingNodeId === wanted) &&
    (drawing.start === offset || drawing.start + 1 === offset);

function* published(layout: SemanticLayout) {
  for (const page of layout.pages) {
    yield* page.anchoredDrawings ?? [];
    yield* page.header?.anchoredDrawings ?? [];
    yield* page.footer?.anchoredDrawings ?? [];
  }
}

function scan(layout: SemanticLayout, answers: Answer): AnchoredDrawingRecord | undefined {
  for (const drawing of published(layout)) if (answers(drawing)) return drawing;
  return undefined;
}

const plain = (n: number) => p(text(`Paragraph ${n}`));
const fill = (from: number, count: number) =>
  Array.from({ length: count }, (_, i) => plain(from + i)).join('');
/** `w:del` in the mark's `w:rPr` (CT_ParaRPr, §§17.13.5.15 and 17.3.1.29) joins the next one. */
const DELETED_MARK = '<w:pPr><w:rPr><w:del w:id="70" w:author="A"/></w:rPr></w:pPr>';
/** `w:vanish` with `w:specVanish` (CT_OnOff, §§17.3.2.41 and 17.3.2.36) joins the text too. */
const HIDDEN_MARK = '<w:pPr><w:rPr><w:vanish/><w:specVanish/></w:rPr></w:pPr>';
const words = (label: string, count: number) => text(`${label} `.repeat(count));

/** Compare every paragraph, offset, and drawing name, from an empty cache for each paragraph. */
function compare(surface: PaginatedSurface) {
  const layout = surface.layout();
  const drawings = [...published(layout)];
  const ids = new Set(surface.session.paragraphIds());
  for (const page of layout.pages)
    for (const fragment of paragraphFragmentsOnPage(page)) ids.add(fragment.paragraphId);
  for (const drawing of drawings) ids.add(drawing.anchorParagraphId);
  const names = [null, 'absent', ...new Set(drawings.map((drawing) => drawing.drawingNodeId))];
  const offsets = new Set([
    0,
    1,
    2,
    ...drawings.flatMap(({ start: s }) => [s - 1, s, s + 1, s + 2]),
  ]);
  const wrong: { id: string; offset: number; wanted: string | null }[] = [];
  let proven = 0;
  let found = 0;
  for (const id of ids) {
    // The same pages under a new layout identity: no answer from the previous paragraph.
    const fresh: SemanticLayout = { ...layout };
    const first = anchoredDrawingsOfParagraph(fresh, id);
    expect(anchoredDrawingsOfParagraph(fresh, id)).toEqual(first);
    // An index that another paragraph needed gives the same answer as the proof.
    const indexed: SemanticLayout = { ...layout };
    anchoredDrawingsOfParagraph(indexed, 'absent');
    expect(anchoredDrawingsOfParagraph(indexed, id)).toEqual(first);
    const nodes = layout.pages.flatMap((page) =>
      paragraphFragmentsOnPage(page).filter((fragment) => fragment.paragraphId === id)
    );
    if (nodes.some((fragment) => placedParagraph(fragment))) proven++;
    for (const offset of offsets)
      for (const wanted of names) {
        const answer = at(id, offset, wanted);
        const expected = scan(layout, answer);
        if (first.find(answer) !== expected) wrong.push({ id, offset, wanted });
        if (expected) found++;
      }
  }
  expect(wrong).toEqual([]);
  return { proven, found, pages: layout.pages.length };
}

function caret(surface: PaginatedSurface, paragraphId: string, offset: number) {
  const position = { paragraphId, offset };
  surface.setSelection({ anchor: position, head: position }, { selectsDrawing: true });
}

/** A press on each published body drawing selects that exact record. */
function press(surface: PaginatedSurface) {
  const layout = surface.layout();
  for (const page of layout.pages)
    for (const drawing of page.anchoredDrawings ?? []) {
      if (!surface.selectDrawing(drawing.drawingNodeId, drawing.anchorParagraphId)) continue;
      const { anchor } = surface.state().selection;
      expect(resolveSelectedDrawingRecord(surface)).toBe(
        scan(layout, at(anchor.paragraphId, anchor.offset, drawing.drawingNodeId))!
      );
    }
}

const TABLE =
  '<w:tbl><w:tblGrid><w:gridCol w:w="4000"/><w:gridCol w:w="4000"/></w:tblGrid>' +
  `<w:tr><w:tc>${p(PICTURE + text('Cell anchor'))}</w:tc><w:tc>${p(text('Cell'))}</w:tc></w:tr>` +
  '</w:tbl>';
const MIXED =
  p(text('Head ') + BEHIND + LINE + text('two adjacent')) +
  fill(0, 40) +
  p(INLINE_PICTURE + text('inline')) +
  TABLE +
  p(words('long', 1500) + GROUP) +
  fill(40, 40) +
  p(TEXT_BOX + words('later', 1500)) +
  plain(99);

describe('the floating drawing at a caret', () => {
  test('matches a page scan in every story and after edits, Undo, and Redo', async () => {
    const { surface } = await open(MIXED, 'edit', p(LINE + text('Header')));
    const start = compare(surface);
    expect(start.pages).toBeGreaterThan(4);
    expect(start.proven).toBeGreaterThan(80);
    expect(start.found).toBeGreaterThan(10);
    press(surface);
    const step = (run: () => void) => {
      run();
      const result = compare(surface);
      press(surface);
      return result;
    };
    const [head, next] = surface.session.paragraphIds();
    const anchored = surface.layout().pages[0]!.anchoredDrawings!.length;
    expect(anchored).toBe(2);
    // Type before the anchors: each drawing keeps its paragraph and takes a later offset.
    step(() => {
      caret(surface, head!, 0);
      surface.type('Typed ');
      surface.flushPendingInput();
    });
    // Split between the text and the anchors: they leave with the new paragraph.
    step(() => {
      caret(surface, head!, 11);
      surface.splitParagraph();
    });
    expect(surface.layout().pages[0]!.anchoredDrawings![0]!.anchorParagraphId).not.toBe(next);
    step(() => surface.undo());
    step(() => surface.redo());
    step(() => surface.undo());
    // Delete the paragraph text with both anchors in it, then bring them back.
    step(() => {
      surface.setSelection({
        anchor: { paragraphId: head!, offset: 0 },
        head: { paragraphId: next!, offset: 3 },
      });
      expect(surface.deleteSelection()).toBe(true);
    });
    expect(surface.layout().pages[0]!.anchoredDrawings ?? []).toHaveLength(0);
    step(() => surface.undo());
    expect(surface.layout().pages[0]!.anchoredDrawings).toHaveLength(anchored);
    step(() => surface.redo());
  }, 60_000);

  for (const [name, mark, modes] of [
    ['a tracked deletion', DELETED_MARK, ['all-markup', 'proposed', 'original']],
    ['a hidden mark', HIDDEN_MARK, ['all-markup']],
  ] as const)
    for (const [place, length] of [
      ['on one page', 4],
      ['across a page boundary', 900],
    ] as const)
      test(`finds the drawing of a paragraph joined by ${name} ${place}`, async () => {
        // A deleted mark leaves the last paragraph's identity, a hidden mark the first one's.
        // The drawing belongs to the other half, so the surviving node never holds it.
        const joined = (drawing: string, tail: string) => {
          const [absorbed, survivor] = [
            drawing + words('absorbed', length) + tail,
            words('survivor', length),
          ];
          return mark === DELETED_MARK
            ? p(mark + absorbed) + p(survivor)
            : p(mark + survivor) + p(absorbed);
        };
        const { surface } = await open(
          fill(0, 20) + joined(PICTURE, '') + plain(20) + joined('', TEXT_BOX) + fill(21, 20)
        );
        for (const mode of [...modes, 'all-markup'] as const) {
          surface.setRevisionDisplayMode(mode);
          const { found } = compare(surface);
          expect(found).toBeGreaterThan(0);
          press(surface);
          const layout = surface.layout();
          const all = [...published(layout)];
          expect(all).toHaveLength(2);
          if (mark === DELETED_MARK && mode !== 'proposed') continue;
          for (const drawing of all) {
            // The surviving node holds no drawing, so its own content cannot answer.
            const survivor = findNode(surface.session.part(), drawing.anchorParagraphId)!;
            expect(paragraphHasNoDrawing(survivor)).toBe(true);
            const { anchorParagraphId: id, start } = drawing;
            expect(anchoredDrawingsOfParagraph({ ...layout }, id)).toEqual([drawing]);
            const drawn = layout.pages.filter((page) =>
              paragraphFragmentsOnPage(page).some((fragment) => fragment.paragraphId === id)
            );
            expect(drawn.length > 1).toBe(length > 100);
            caret(surface, id, start);
            const shown = surface.state().selection.head;
            expect(resolveSelectedDrawingRecord(surface) ?? undefined).toBe(
              scan(layout, at(shown.paragraphId, shown.offset, null))!
            );
          }
        }
      }, 60_000);

  test('finds the drawing on each side of a page break inside a joined paragraph', async () => {
    const sides = new Set<string>();
    for (let before = 40; before < 50; before++)
      for (const first of [true, false]) {
        const { surface } = await open(
          fill(0, before) +
            p(
              DELETED_MARK + (first ? PICTURE : '') + words('absorbed', 60) + (first ? '' : PICTURE)
            ) +
            p(words('survivor', 60)) +
            plain(99)
        );
        surface.setRevisionDisplayMode('proposed');
        compare(surface);
        const { pages } = surface.layout();
        const holder = pages.find((page) => page.anchoredDrawings?.length)!;
        const id = holder.anchoredDrawings![0]!.anchorParagraphId;
        const drawn = pages.filter((page) =>
          paragraphFragmentsOnPage(page).some((fragment) => fragment.paragraphId === id)
        );
        if (drawn.length === 2) sides.add(holder === drawn[0] ? 'before' : 'after');
      }
    expect([...sides].sort()).toEqual(['after', 'before']);
  }, 60_000);

  test('the proof does not follow a copied fragment or an edited paragraph', async () => {
    const { surface } = await open(p(text('Plain')) + p(PICTURE + text('Anchor')));
    const [first, second] = surface.session.paragraphIds();
    const layout = surface.layout();
    const page = layout.pages[0]!;
    const [record] = page.anchoredDrawings!;
    const moved = { ...record!, anchorParagraphId: first!, paragraphId: first! };
    // A record that placement never published for this paragraph is found once a page or a
    // fragment is rebuilt, because the copy carries no proof.
    const rebuilt: SemanticLayout = {
      ...layout,
      pages: [
        {
          ...page,
          fragments: page.fragments.map((fragment) => ({ ...fragment })),
          anchoredDrawings: [moved],
        },
      ],
    };
    expect(anchoredDrawingsOfParagraph(rebuilt, first!)).toEqual([moved]);
    expect(anchoredDrawingsOfParagraph({ ...layout }, first!)).toEqual([]);
    expect(anchoredDrawingsOfParagraph({ ...layout }, second!)).toEqual([record!]);
  });
});

describe('page visits of the floating drawing lookup', () => {
  /** `layout` with every numeric page read counted. */
  function counted(layout: SemanticLayout) {
    const visits = Array<number>(layout.pages.length).fill(0);
    const pages = new Proxy(layout.pages, {
      get(target, key, receiver) {
        if (typeof key === 'string' && /^\d+$/.test(key)) visits[Number(key)]!++;
        return Reflect.get(target, key, receiver);
      },
    });
    return { layout: { ...layout, pages } as SemanticLayout, visits };
  }

  for (const pageCount of [8, 128])
    test(`reads only the caret's page, or each page once, on ${pageCount} pages`, async () => {
      const BREAK = '<w:pPr><w:pageBreakBefore/></w:pPr>';
      const { surface } = await open(
        p(PICTURE + text('Anchor')) +
          Array.from({ length: pageCount - 1 }, (_, i) => p(BREAK + text(`Page ${i}`))).join('')
      );
      const ids = surface.session.paragraphIds();
      const real = surface.layout();
      expect(real.pages).toHaveLength(pageCount);
      const last = pageCount - 1;
      const only = (index: number) => real.pages.map((_, at) => Number(at === index));

      const { layout, visits } = counted(real);
      // The caret's line lookup already placed the paragraph when the drawing lookup runs.
      for (const id of [ids[last]!, ids[1]!, ids[0]!]) paragraphLinesFor(layout, id);
      const measure = (id: string) => {
        visits.fill(0);
        const found = anchoredDrawingsOfParagraph(layout, id).length;
        return { found, visits: [...visits] };
      };
      const none = real.pages.map(() => 0);
      expect(measure(ids[last]!)).toEqual({ found: 0, visits: only(last) });
      expect(measure(ids[last]!)).toEqual({ found: 0, visits: none });
      expect(measure(ids[1]!)).toEqual({ found: 0, visits: only(1) });
      // A paragraph with a drawing reads its own page, then indexes each page once.
      expect(measure(ids[0]!)).toEqual({
        found: 1,
        visits: real.pages.map((_, at) => (at === 0 ? 2 : 1)),
      });
      expect(measure(ids[0]!)).toEqual({ found: 1, visits: none });
      expect(measure(ids[last]!)).toEqual({ found: 0, visits: none });
    }, 60_000);
});
