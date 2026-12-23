// The floating drawing at the caret, checked against a scan of every page.
//
// A wp:anchor (CT_Anchor, ECMA-376 Part 1 §20.4.2.3) is published on its page under the w:p
// (CT_P, §17.3.1.22) that anchors it. The lookup skips the pages when placement proves that a
// paragraph anchors nothing. The scan here reads only the published pages, so it shares no
// step with that proof or with the index behind it.

import { GlobalRegistrator } from '@happy-dom/global-registrator';
if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();

import { afterEach, describe, expect, test } from 'bun:test';
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate';
import { createDocxEditor } from '../docx-editor.ts';
import { resolveSelectedDrawingRecord } from '../selected-drawing-record.ts';
import type { PaginatedSurface } from '../paginated-surface.ts';
import { paragraphHasNoDrawing } from '../../layout/drawing-paragraph-change.ts';
import { anchoredDrawingsOfParagraph as readDrawings } from '../../layout/paragraph-anchored-drawings.ts';
import { paragraphLinesFor } from '../../layout/paragraph-lines.ts';
import { paragraphFragmentsOnPage, placedWithoutAnchors } from '../../layout/story-fragments.ts';
import type { AnchoredDrawingRecord, SemanticLayout } from '../../layout/semantic-records.ts';
import { findNode } from '../../store/package/ooxml-edit.ts';
import {
  INLINE_PICTURE,
  PICTURE,
  TEXT_BOX,
  VML_BOX,
  editors,
  open,
} from './drawing-paste-fixture.ts';
import {
  A,
  BEHIND,
  EMU,
  GROUP,
  LINE,
  MC,
  W,
  WP,
  WPS,
  documentBytes,
  p,
  text,
} from './shape-selection-fixture.ts';

afterEach(() => {
  for (const editor of editors.splice(0)) editor.destroy();
  document.body.replaceChildren();
});

/** Every drawing of the paragraph, so the index reads each page. */
const allOf = (layout: SemanticLayout, paragraphId: string) => [
  ...readDrawings(layout, paragraphId),
];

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
/**
 * A tracked mark (CT_TrackChange) in the mark's `w:rPr` (CT_ParaRPr, §17.3.1.29) joins the next
 * paragraph in one view: `w:del` and `w:moveFrom` (§§17.13.5.15 and 17.13.5.21) in the proposed
 * view, `w:ins` and `w:moveTo` (§§17.13.5.20 and 17.13.5.26) in the original view.
 */
const trackedMark = (name: 'del' | 'ins' | 'moveFrom' | 'moveTo') =>
  `<w:pPr><w:rPr><w:${name} w:id="70" w:author="A"/></w:rPr></w:pPr>`;
const DELETED_MARK = trackedMark('del');
/** `w:vanish` with `w:specVanish` (CT_OnOff, §§17.3.2.41 and 17.3.2.36) joins the text too. */
const HIDDEN_MARK = '<w:pPr><w:rPr><w:vanish/><w:specVanish/></w:rPr></w:pPr>';
const words = (label: string, count: number) => text(`${label} `.repeat(count));

/** The first answer, as the editor reads it: the walk stops there. */
function take(layout: SemanticLayout, paragraphId: string, answers: Answer) {
  for (const drawing of readDrawings(layout, paragraphId)) if (answers(drawing)) return drawing;
  return undefined;
}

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
  const growing: SemanticLayout = { ...layout };
  const wrong: { id: string; offset: number; wanted: string | null }[] = [];
  let proven = 0;
  let found = 0;
  for (const id of ids) {
    // The same pages under a new layout identity: no answer from the previous paragraph.
    const fresh: SemanticLayout = { ...layout };
    const first = allOf(fresh, id);
    expect(allOf(fresh, id)).toEqual(first);
    // An index that another paragraph needed gives the same answer as the proof.
    const indexed: SemanticLayout = { ...layout };
    allOf(indexed, 'absent');
    expect(allOf(indexed, id)).toEqual(first);
    const nodes = layout.pages.flatMap((page) =>
      paragraphFragmentsOnPage(page).filter((fragment) => fragment.paragraphId === id)
    );
    if (nodes.some((fragment) => placedWithoutAnchors(fragment))) proven++;
    for (const offset of offsets)
      for (const wanted of names) {
        const answer = at(id, offset, wanted);
        const expected = scan(layout, answer);
        if (first.find(answer) !== expected) wrong.push({ id, offset, wanted });
        // One layout that keeps the partly built index of every earlier question.
        if (take(growing, id, answer) !== expected) wrong.push({ id, offset, wanted });
        if (expected) found++;
      }
  }
  expect(wrong).toEqual([]);
  // The proof never covers a paragraph that this layout publishes a drawing for.
  const anchors = new Set(drawings.map((drawing) => drawing.anchorParagraphId));
  for (const page of layout.pages)
    for (const fragment of paragraphFragmentsOnPage(page))
      if (anchors.has(fragment.paragraphId)) expect(placedWithoutAnchors(fragment)).toBe(false);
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

/** `body` with a header, a footer, and two footnotes that each hold a drawing. */
function withStories(body: string): Uint8Array {
  const NOTES = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/footnotes';
  const TYPE = 'application/vnd.openxmlformats-officedocument.wordprocessingml.footnotes+xml';
  const PAGE = '<w:fldSimple w:instr=" PAGE "><w:r><w:t>1</w:t></w:r></w:fldSimple>';
  const files = unzipSync(documentBytes(body, p(LINE + PAGE), p(BEHIND + text('Footer') + PAGE)));
  const append = (name: string, end: string, markup: string) => {
    files[name] = strToU8(strFromU8(files[name]!).replace(end, markup + end));
  };
  append(
    'word/_rels/document.xml.rels',
    '</Relationships>',
    `<Relationship Id="rIdN" Type="${NOTES}" Target="footnotes.xml"/>`
  );
  append(
    '[Content_Types].xml',
    '</Types>',
    `<Override PartName="/word/footnotes.xml" ContentType="${TYPE}"/>`
  );
  files['word/footnotes.xml'] = strToU8(
    `<w:footnotes xmlns:w="${W}" xmlns:wp="${WP}" xmlns:a="${A}" xmlns:wps="${WPS}">` +
      `<w:footnote w:id="2">${p(text('Note one') + LINE)}</w:footnote>` +
      `<w:footnote w:id="3">${p(words('note', 80)) + p(BEHIND + text('Note two'))}</w:footnote>` +
      '</w:footnotes>'
  );
  return zipSync(files);
}
const noteReference = (id: number) => `<w:r><w:footnoteReference w:id="${id}"/></w:r>`;

describe('the floating drawing at a caret', () => {
  test('matches a page scan in page-field furniture, notes, and repeated table headers', () => {
    const container = document.body.appendChild(document.createElement('div'));
    const row = (content: string, header = '') =>
      `<w:tr>${header}<w:tc>${content}</w:tc><w:tc>${p(text('Cell'))}</w:tc></w:tr>`;
    const editor = createDocxEditor({
      container,
      fonts: [],
      document: withStories(
        p(text('One') + noteReference(2)) +
          fill(0, 40) +
          p(LINE + text('Two') + noteReference(3)) +
          '<w:tbl><w:tblGrid><w:gridCol w:w="4000"/><w:gridCol w:w="4000"/></w:tblGrid>' +
          row(p(LINE + text('Header row')), '<w:trPr><w:tblHeader/></w:trPr>') +
          Array.from({ length: 90 }, (_, i) => row(plain(i))).join('') +
          '</w:tbl>' +
          fill(50, 20)
      ),
    });
    editors.push(editor);
    const { pages } = editor.surface!.layout();
    // Each story kind is on more than one page, so the case covers what its name says.
    const count = (has: (page: (typeof pages)[number]) => unknown) => pages.filter(has).length;
    expect(count((page) => page.header?.anchoredDrawings?.length)).toBe(pages.length);
    expect(count((page) => page.footer?.anchoredDrawings?.length)).toBe(pages.length);
    expect(count((page) => page.footnotes?.notes.length)).toBe(2);
    expect(
      count((page) =>
        page.fragments.some((block) => block.kind === 'table' && block.rows[0]!.isHeaderRepeat)
      )
    ).toBeGreaterThan(1);
    expect(compare(editor.surface!).found).toBeGreaterThan(4);
    press(editor.surface!);
  }, 60_000);

  test('matches a page scan through typing, a split, a deletion, Undo, and Redo', async () => {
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
            expect(allOf({ ...layout }, id)).toEqual([drawing]);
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
        const [absorbed, survivor] = surface.session.paragraphIds().slice(before);
        for (const id of [absorbed!, survivor!])
          for (const offset of [1, 2, 200, 400, 0]) {
            caret(surface, id, offset);
            const { paragraphId, offset: shown } = surface.state().selection.head;
            expect(resolveSelectedDrawingRecord(surface) ?? undefined).toBe(
              scan(surface.layout(), at(paragraphId, shown, null))!
            );
          }
        press(surface);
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

  /** A wide picture of `height` points, `y` points below the margin, that allows no overlap. */
  const tall = (height: number, y: number) =>
    PICTURE.replace('allowOverlap="1"', 'allowOverlap="0"')
      .replaceAll(`cx="${100 * EMU}"`, `cx="${400 * EMU}"`)
      .replaceAll(`cy="${60 * EMU}"`, `cy="${height * EMU}"`)
      .replace(`<wp:posOffset>${150 * EMU}<`, `<wp:posOffset>${y * EMU}<`);
  const tracked = (name: 'ins' | 'del', run: string) =>
    `<w:${name} w:id="80" w:author="A">${run}</w:${name}>`;
  const FRAME = '<w:pPr><w:framePr w:w="3000" w:h="1500" w:hRule="exact" w:wrap="around"/></w:pPr>';
  const COLUMNS = '<w:sectPr><w:cols w:num="2" w:space="720"/></w:sectPr>';

  // Each way that a body w:p gives layout a drawing: `published` counts its floating drawings in
  // the all-markup, proposed, and original views. `proven` is whether the paragraph has the proof.
  for (const [name, markup, published, proven] of [
    ['a paragraph with only a drawing', p(PICTURE), [1, 1, 1], false],
    ['a legacy drawing', p(text('Legacy') + VML_BOX), [1, 1, 1], false],
    [
      'an alternate content drawing',
      p(
        text('Choice') +
          `<w:r><mc:AlternateContent xmlns:mc="${MC}"><mc:Choice Requires="wps">` +
          TEXT_BOX.replace(/^<w:r>|<\/w:r>$/g, '') +
          '</mc:Choice><mc:Fallback>' +
          VML_BOX.replace(/^<w:r>|<\/w:r>$/g, '') +
          '</mc:Fallback></mc:AlternateContent></w:r>'
      ),
      [1, 1, 1],
      false,
    ],
    ['an inline picture', p(text('Inline') + INLINE_PICTURE), [0, 0, 0], true],
    ['inline and floating pictures', p(INLINE_PICTURE + text('Both') + PICTURE), [1, 1, 1], false],
    [
      'a hidden drawing',
      p(text('Hidden') + PICTURE.replace('<wp:docPr ', '<wp:docPr hidden="1" ')),
      [0, 0, 0],
      false,
    ],
    ['an inserted drawing', p(text('Inserted') + tracked('ins', PICTURE)), [1, 1, 0], false],
    ['a deleted drawing', p(text('Deleted') + tracked('del', PICTURE)), [1, 0, 1], false],
    [
      'a drawing in a content control',
      p(text('Control') + `<w:sdt><w:sdtContent>${PICTURE}</w:sdtContent></w:sdt>`),
      [1, 1, 1],
      false,
    ],
    ['a drawing in a paragraph frame', p(FRAME + text('Frame') + PICTURE), [1, 1, 1], false],
    ['a drawing past the page edge', p(text('Clipped') + tall(60, 2000)), [1, 1, 1], false],
    // Two pictures that may not overlap and do not fit on one page: layout defers the second.
    [
      'a drawing on a later page than its text',
      p(text('Moves') + tall(400, 0) + tall(400, 0)),
      [2, 2, 2],
      false,
    ],
    ['a drawing on the last page of its text', p(words('split', 1500) + PICTURE), [1, 1, 1], false],
    [
      'a drawing on the first page of its text',
      p(PICTURE + words('split', 1500)),
      [1, 1, 1],
      false,
    ],
    ['a drawing in columns', p(PICTURE + words('column', 900)) + COLUMNS, [1, 1, 1], false],
  ] as const)
    test(`matches a page scan for ${name}`, async () => {
      const last = markup.endsWith(COLUMNS);
      const { surface } = await open(
        fill(0, 18) + markup.replace(COLUMNS, '') + fill(18, 30) + (last ? COLUMNS : '')
      );
      const id = surface.session.paragraphIds()[18]!;
      for (const [at, view] of (['all-markup', 'proposed', 'original'] as const).entries()) {
        surface.setRevisionDisplayMode(view);
        compare(surface);
        const layout = surface.layout();
        const all = allOf({ ...layout }, id);
        expect(all).toHaveLength(published[at]!);
        const own = layout.pages.flatMap((page) =>
          paragraphFragmentsOnPage(page).filter((fragment) => fragment.paragraphId === id)
        );
        expect(own.length).toBeGreaterThan(0);
        if (name.includes('later page')) {
          const [first, second] = [0, 1].map((nth) =>
            layout.pages.findIndex((page) => page.anchoredDrawings?.includes(all[nth]!))
          );
          expect(second).toBeGreaterThan(first!);
          expect(layout.pages[second!]!.fragments).not.toContain(own[0]!);
        }
        for (const fragment of own) expect(placedWithoutAnchors(fragment)).toBe(proven);
        press(surface);
      }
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
    expect(allOf(rebuilt, first!)).toEqual([moved]);
    expect(allOf({ ...layout }, first!)).toEqual([]);
    expect(allOf({ ...layout }, second!)).toEqual([record!]);
  });
});

describe('page visits of the floating drawing lookup', () => {
  /**
   * `layout` with each numeric page read counted, and each read of a page's body drawing list.
   * The page copies keep their fragments, so the placement proof still applies.
   */
  function counted(layout: SemanticLayout) {
    const visits = Array<number>(layout.pages.length).fill(0);
    const lists = [...visits];
    const copies = layout.pages.map((page, at) =>
      Object.defineProperty({ ...page }, 'anchoredDrawings', {
        enumerable: true,
        get() {
          lists[at]!++;
          return page.anchoredDrawings;
        },
      })
    );
    const pages = new Proxy(copies, {
      get(target, key, receiver) {
        if (typeof key === 'string' && /^\d+$/.test(key)) visits[Number(key)]!++;
        return Reflect.get(target, key, receiver);
      },
    });
    const view: SemanticLayout = { ...layout, pages };
    /** Page reads of `run`, after the caret's line lookup that always comes first. */
    function count(paragraphId: string, run: () => unknown): number {
      paragraphLinesFor(view, paragraphId);
      visits.fill(0);
      run();
      return visits.reduce((sum, value) => sum + value, 0);
    }
    return {
      view,
      lists,
      count,
      visits,
      read(paragraphId: string, offset: number, wanted: string | null, extra: 0 | 1 = 0) {
        const answer = at(paragraphId, offset, wanted);
        let found: AnchoredDrawingRecord | undefined;
        const used = count(paragraphId, () => (found = take(view, paragraphId, answer)));
        // The plain page search that this lookup replaces: it stops at the first answer.
        let search = 0;
        let expected: AnchoredDrawingRecord | undefined;
        for (const page of layout.pages) {
          search++;
          expected = scan({ ...layout, pages: [page] }, answer);
          if (expected) break;
        }
        expect(found).toBe(expected!);
        // A read costs no more than that search, whatever came before it. Only a paragraph that
        // starts after its drawing's page passes `extra`, and the cost is then exact.
        if (extra) expect(used).toBe(search + extra);
        else expect(used).toBeLessThanOrEqual(search);
        return used;
      },
    };
  }

  const BREAK = '<w:pPr><w:pageBreakBefore/></w:pPr>';

  for (const pageCount of [8, 128])
    test(`stops at the answer and never reads a page twice on ${pageCount} pages`, async () => {
      const middle = pageCount / 2;
      const last = pageCount - 1;
      const { surface } = await open(
        Array.from({ length: pageCount }, (_, i) => {
          if (i === 2)
            return (
              p(BREAK + text('Table')) + TABLE.replace(PICTURE + text('Cell anchor'), text('A'))
            );
          if (i === middle + 1)
            return p(DELETED_MARK + PICTURE + text('First half ')) + p(BREAK + text('second half'));
          const drawing = [0, middle, last].includes(i) ? PICTURE : '';
          return p((i ? BREAK : '') + drawing + text(`Page ${i}`));
        }).join(''),
        'edit',
        p(LINE + text('Header'))
      );
      surface.setRevisionDisplayMode('proposed');
      const real = surface.layout();
      expect(real.pages).toHaveLength(pageCount);
      const on = (index: number) => {
        const drawing = real.pages[index]!.anchoredDrawings![0]!;
        return [drawing.anchorParagraphId, drawing.start, drawing.drawingNodeId] as const;
      };
      const plainOn = (index: number) =>
        real.pages[index]!.fragments[0]! as { paragraphId: string };
      const header = real.pages[0]!.header!.anchoredDrawings![0]!;
      const logo = [header.anchorParagraphId, header.start, header.drawingNodeId] as const;
      const table = real.pages[2]!.fragments.find((block) => block.kind === 'table')!;
      const cell = table.rows[0]!.cells[0]!.blocks[0]! as { paragraphId: string };
      // The joined page: its drawing is published under a paragraph whose node holds none.
      const joined = findNode(surface.session.part(), on(middle + 1)[0])!;
      expect(paragraphHasNoDrawing(joined)).toBe(true);

      // Here each paragraph starts on or before its drawing's page. A first read then costs what
      // the plain search costs, and a repeated read costs nothing.
      for (const [target, cost] of [
        [on(0), 1],
        [on(middle), middle + 1],
        [on(middle + 1), middle + 2],
        [on(last), pageCount],
        [logo, 1],
      ] as const) {
        const { read, lists } = counted(real);
        expect(read(...target)).toBe(cost);
        for (let again = 0; again < 5; again++) expect(read(...target)).toBe(0);
        expect(lists).toEqual(real.pages.map((_, index) => Number(index < cost)));
      }

      // The editor's own reader costs the same, from the first press on the first page.
      const pressed = counted(real);
      const [firstId, , firstDrawing] = on(0);
      expect(surface.selectDrawing(firstDrawing, firstId)).toBe(true);
      const mounted = { ...surface, layout: () => pressed.view };
      expect(pressed.count(firstId, () => resolveSelectedDrawingRecord(mounted))).toBe(1);
      expect(pressed.count(firstId, () => resolveSelectedDrawingRecord(mounted))).toBe(0);

      // A caret in ordinary text reads its own page and builds no index.
      const wordsOnly = counted(real);
      expect(wordsOnly.read(plainOn(last - 1).paragraphId, 1, null)).toBe(1);
      expect(wordsOnly.read(plainOn(last - 1).paragraphId, 2, null)).toBe(0);
      expect(wordsOnly.read(plainOn(1).paragraphId, 1, null)).toBe(1);
      expect(wordsOnly.lists.every((count) => count === 0)).toBe(true);

      // A miss must read every page once: a cell, a wrong offset, and an unknown drawing.
      for (const [id, offset, wanted] of [
        [cell.paragraphId, 0, null],
        [on(0)[0], 5, null],
        [on(last)[0], 5, null],
        [logo[0], 5, null],
        [on(middle)[0], 0, 'absent'],
      ] as const) {
        const { read, lists } = counted(real);
        expect(read(id, offset, wanted)).toBe(pageCount);
        expect(read(id, offset, wanted)).toBe(0);
        expect(read(...on(last))).toBe(0);
        expect(lists).toEqual(real.pages.map(() => 1));
      }

      // Different selections on one layout continue the same index.
      const mixed = counted(real);
      expect(mixed.read(...on(0))).toBe(1);
      expect(mixed.read(...logo)).toBe(0);
      expect(mixed.read(...on(middle))).toBe(middle);
      expect(mixed.read(...on(0))).toBe(0);
      expect(mixed.read(...on(middle + 1))).toBe(1);
      expect(mixed.read(plainOn(1).paragraphId, 1, null)).toBe(1);
      expect(mixed.lists).toEqual(real.pages.map((_, index) => Number(index < middle + 2)));
      // The cell's own page is indexed, so ruling the cell out reads that page once more.
      expect(mixed.read(cell.paragraphId, 0, null)).toBe(pageCount - middle - 2 + 1);
      expect(mixed.read(...on(last))).toBe(0);
      expect(mixed.lists).toEqual(real.pages.map(() => 1));
    }, 60_000);

  /** A move container (CT_MoveBookmark, §§17.13.5.24 and 17.13.5.28), as a moved mark requires. */
  const container = (name: 'moveFrom' | 'moveTo', id: number, content: string) =>
    `<w:${name}RangeStart w:id="${id}" w:name="move" w:author="A" w:date="2026-01-01T00:00:00Z"/>` +
    `${content}<w:${name}RangeEnd w:id="${id}"/>`;
  const absorbed = PICTURE + words('absorbed', 900);
  const survivorText = words('survivor', 900);
  /** The joined pair with its mark in one end of a move, then the other end of that move. */
  const moved = (name: 'moveFrom' | 'moveTo', other: 'moveFrom' | 'moveTo') =>
    container(name, 71, p(trackedMark(name) + absorbed)) +
    p(survivorText) +
    container(other, 72, p(trackedMark(other)));

  for (const [name, view, before, pair] of [
    ['w:del on page 1', 'proposed', 0, p(DELETED_MARK + absorbed) + p(survivorText)],
    ['w:del on a later page', 'proposed', 60, p(DELETED_MARK + absorbed) + p(survivorText)],
    // The surviving paragraph then starts its own line, which does not show the join.
    [
      'w:del after a line break',
      'proposed',
      60,
      p(DELETED_MARK + absorbed + '<w:r><w:br/></w:r>') + p(survivorText),
    ],
    ['w:moveFrom', 'proposed', 60, moved('moveFrom', 'moveTo')],
    ['w:ins', 'original', 60, p(trackedMark('ins') + absorbed) + p(survivorText)],
    ['w:moveTo', 'original', 60, moved('moveTo', 'moveFrom')],
    ['Enter while suggesting', 'original', 60, null],
  ] as const)
    test(`a paragraph that starts after its drawing's page costs one extra page once per layout: ${name}, ${view} view`, async () => {
      const { surface } = await open(
        p(PICTURE + text('First')) +
          fill(0, before) +
          (pair ?? p(absorbed + survivorText)) +
          fill(60, 60)
      );
      if (!pair) {
        surface.setEditingMode('suggest');
        caret(surface, surface.session.paragraphIds()[before + 1]!, 1 + 'absorbed '.length * 900);
        surface.splitParagraph();
        surface.setEditingMode('edit');
      }
      // Only the view that leaves the mark out joins the two paragraphs.
      surface.setRevisionDisplayMode(view === 'proposed' ? 'original' : 'proposed');
      const apart = surface.session.paragraphIds().slice(before + 1, before + 3);
      expect(
        surface
          .layout()
          .pages.flatMap((page) => page.anchoredDrawings ?? [])
          .map((drawing) => drawing.anchorParagraphId)
      ).toContain(apart[0]!);
      surface.setRevisionDisplayMode(view);
      const ids = surface.session.paragraphIds();
      const survivor = ids[before + 2]!;
      const lastPlain = ids.at(-1)!;

      function check() {
        const real = surface.layout();
        const pageOf = (id: string) =>
          real.pages.findIndex((page) =>
            page.anchoredDrawings?.some((drawing) => drawing.anchorParagraphId === id)
          );
        const holder = pageOf(survivor);
        const drawing = real.pages[holder]!.anchoredDrawings!.find(
          (entry) => entry.anchorParagraphId === survivor
        )!;
        const target = [survivor, drawing.start, drawing.drawingNodeId] as const;
        const own = paragraphLinesFor(real, survivor)[0]!.pageIndex;
        expect(holder > 0).toBe(before > 0);
        expect(own).toBeGreaterThan(holder);

        // Pages 1 to the drawing, then the page where the surviving paragraph starts. Each once.
        const first = counted(real);
        expect(first.read(...target, 1)).toBe(holder + 2);
        expect(first.visits).toEqual(
          real.pages.map((_, index) => Number(index <= holder || index === own))
        );
        for (let again = 0; again < 5; again++) expect(first.read(...target)).toBe(0);
        // The index stopped before that page, so its drawing list stays unread.
        expect(first.lists).toEqual(real.pages.map((_, index) => Number(index <= holder)));

        // The editor's own reader costs the same.
        expect(surface.selectDrawing(drawing.drawingNodeId, survivor)).toBe(true);
        const pressed = counted(real);
        const mounted = { ...surface, layout: () => pressed.view };
        const press = () => resolveSelectedDrawingRecord(mounted);
        const caretAt = surface.state().selection.anchor.paragraphId;
        expect(caretAt).toBe(survivor);
        expect(pressed.count(caretAt, press)).toBe(holder + 2);
        expect(pressed.count(caretAt, press)).toBe(0);

        // A read of ordinary text starts no index, so the extra visit still occurs once.
        const afterText = counted(real);
        expect(afterText.read(lastPlain, 1, null)).toBe(1);
        expect(afterText.read(...target, 1)).toBe(holder + 2);
        expect(afterText.read(...target)).toBe(0);

        // After any read that starts the index, no read passes the plain search.
        const other = real.pages[0]!.anchoredDrawings!.find(
          (entry) => entry.anchorParagraphId === ids[0]
        )!;
        const started = counted(real);
        expect(started.read(ids[0]!, other.start, other.drawingNodeId)).toBe(1);
        expect(started.read(...target)).toBe(holder ? holder + 1 : 0);
        expect(started.read(...target)).toBe(0);

        // No other paragraph has the extra visit, even as the first read of the layout.
        for (const id of ids) if (id !== survivor) counted(real).read(id, 1, null);
        return real;
      }

      const start = check();
      // Each layout starts a new index, so the first read has the extra visit again.
      caret(surface, lastPlain, 0);
      surface.type('Typed ');
      surface.flushPendingInput();
      const typed = check();
      expect(typed).not.toBe(start);
      surface.undo();
      expect(check()).not.toBe(typed);
    }, 60_000);

  test('a paragraph with a proof on only some of its pages still reads each page once', async () => {
    const { surface } = await open(fill(0, 60) + p(words('long', 3000)) + fill(60, 60));
    const id = surface.session.paragraphIds()[60]!;
    const layout = surface.layout();
    const own = layout.pages.filter((page) =>
      page.fragments.some((block) => block.kind === 'paragraph' && block.paragraphId === id)
    );
    expect(own.length).toBeGreaterThan(3);
    expect(counted(layout).read(id, 0, null)).toBe(own.length);
    // Rebuild the last of its pages, so that page alone carries no proof.
    const rebuilt = own.at(-1)!;
    const pages = layout.pages.map((page) =>
      page === rebuilt
        ? { ...page, fragments: page.fragments.map((fragment) => ({ ...fragment })) }
        : page
    );
    const view = counted({ ...layout, pages });
    expect(view.read(id, 0, null)).toBe(pages.length);
    expect(view.read(id, 0, null)).toBe(0);
    expect(view.lists).toEqual(pages.map(() => 1));
  }, 60_000);

  test('a new layout starts a new index and keeps the old answers', async () => {
    const { surface } = await open(fill(0, 60) + p(PICTURE + text('Anchor')) + fill(60, 60));
    const id = surface.session.paragraphIds()[60]!;
    const before = surface.layout();
    const [old] = allOf(before, id);
    expect(surface.selectDrawing(old!.drawingNodeId, id)).toBe(true);
    expect(resolveSelectedDrawingRecord(surface)).toBe(old!);
    // Two pages of text before the anchor move the drawing to a later page.
    caret(surface, surface.session.paragraphIds()[0]!, 0);
    surface.type('word '.repeat(1200));
    surface.flushPendingInput();
    const after = surface.layout();
    expect(after).not.toBe(before);
    const page = (layout: SemanticLayout) =>
      layout.pages.findIndex((entry) => entry.anchoredDrawings?.length);
    expect(page(after)).toBeGreaterThan(page(before));
    expect(surface.selectDrawing(old!.drawingNodeId, id)).toBe(true);
    const now = resolveSelectedDrawingRecord(surface);
    expect(now).toBe(after.pages[page(after)]!.anchoredDrawings![0]!);
    expect(allOf(before, id)).toEqual([old!]);
    surface.undo();
    expect(surface.selectDrawing(old!.drawingNodeId, id)).toBe(true);
    expect(resolveSelectedDrawingRecord(surface)).toBe(
      surface.layout().pages[page(before)]!.anchoredDrawings![0]!
    );
  }, 60_000);
});
