// PAGEREF fields through full layout: the page number of the bookmark target's page.
//
// The value is a property of pagination, so the paragraph walk paints the cached result (or
// the placeholder digit) and marks the span; `finalizePageFieldProjection` substitutes the
// number of the page hosting the target's first fragment. The document's own cache is the
// calibration oracle, exactly as it is for REF: a cache the computed number cannot reproduce
// keeps painting verbatim, and the verdict is sticky in the live direction only.

import { describe, expect, test } from 'bun:test';
import { readOoxmlPart, type OoxmlElement, type OoxmlPart } from '@docx-editor.dev/core/store';
import {
  createFixedMeasurer,
  layoutSemanticDocument,
  layoutSemanticDocumentSteps,
} from '../semantic-layout.ts';
import { createLayoutSession } from '../layout-session.ts';
import { createParagraphLayoutCache } from '../layout-cache.ts';
import { paragraphFragmentsOf, type PageGeometry, type SemanticLayout } from '../index.ts';
import { planRefFieldResultRefresh } from '../field-ref-refresh.ts';
import { pageRefCalibrationVerdict } from '../field-page-furniture.ts';
import { applyRefreshFieldResults } from '../../store/store/tree-op-field-results.ts';
import { serializeOoxmlPart } from '../../store/package/ooxml-serialize.ts';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const measurer = createFixedMeasurer(6, 14);

// Content height 80pt at 14pt per fixed-measurer line: five lines per page.
const SMALL: PageGeometry = {
  width: 200,
  height: 100,
  margin: { top: 10, right: 10, bottom: 10, left: 10 },
};

function load(body: string): OoxmlPart {
  const result = readOoxmlPart(`<w:document xmlns:w="${W}"><w:body>${body}</w:body></w:document>`, {
    name: '/word/document.xml',
    contentType: 'application/xml',
  });
  if (!result.ok) throw new Error(result.reason);
  return result.part;
}

const filler = (count: number, prefix = 'filler') =>
  Array.from(
    { length: count },
    (_, i) => `<w:p><w:r><w:t xml:space="preserve">${prefix} ${i}</w:t></w:r></w:p>`
  ).join('');

const heading = (name: string, text: string) =>
  `<w:p><w:bookmarkStart w:id="1" w:name="${name}"/><w:r><w:t xml:space="preserve">${text}</w:t></w:r>` +
  `<w:bookmarkEnd w:id="1"/></w:p>`;

const pageRefField = (instr: string, cached = '') =>
  '<w:r><w:fldChar w:fldCharType="begin"/></w:r>' +
  `<w:r><w:instrText>${instr}</w:instrText></w:r>` +
  '<w:r><w:fldChar w:fldCharType="separate"/></w:r>' +
  (cached ? `<w:r><w:t xml:space="preserve">${cached}</w:t></w:r>` : '') +
  '<w:r><w:fldChar w:fldCharType="end"/></w:r>';

const pageRefParagraph = (instr: string, cached = '') =>
  `<w:p><w:r><w:t xml:space="preserve">page </w:t></w:r>${pageRefField(instr, cached)}</w:p>`;

const textsOf = (layout: SemanticLayout): string[] =>
  layout.pages.flatMap((page) =>
    paragraphFragmentsOf(page).map((fragment) =>
      fragment.lines
        .flatMap((line) => line.spans.map((span) => span.text))
        .join('')
        .trim()
    )
  );

function layoutOf(body: string): SemanticLayout {
  return layoutSemanticDocument(load(body), 1, { measurer, geometry: SMALL });
}

// Six 14pt lines fit the 80pt content box (a boundary line's trailing spacing may cross the
// bottom text margin). The PAGEREF paragraph opens the document; five filler lines fill
// page 1; the bookmarked heading opens page 2.
const TWO_PAGE_BODY = (cached = '', instr = ' PAGEREF target \\h ') =>
  pageRefParagraph(instr, cached) + filler(5) + heading('target', 'The heading');

describe('body PAGEREF fields compute the target page at finalize', () => {
  test('an empty cache paints the computed page number', () => {
    const layout = layoutOf(TWO_PAGE_BODY());
    expect(layout.pages).toHaveLength(2);
    expect(textsOf(layout)).toContain('page 2');
  });

  test('a cache the computed number reproduces goes live', () => {
    const layout = layoutOf(TWO_PAGE_BODY('2'));
    expect(textsOf(layout)).toContain('page 2');
  });

  test('a cache the computed number cannot reproduce paints verbatim', () => {
    const layout = layoutOf(TWO_PAGE_BODY('9'));
    expect(textsOf(layout)).toContain('page 9');
    expect(textsOf(layout).join('|')).not.toContain('page 2');
  });

  test('an unsupported switch keeps the cached result', () => {
    // `\p` (relative "above/below") is out of the grammar on purpose.
    const layout = layoutOf(TWO_PAGE_BODY('9', ' PAGEREF target \\p '));
    expect(textsOf(layout)).toContain('page 9');
  });

  test('a missing bookmark keeps the cached result', () => {
    const layout = layoutOf(TWO_PAGE_BODY('9', ' PAGEREF nowhere \\h '));
    expect(textsOf(layout)).toContain('page 9');
  });

  test('a result with spaces paints once, not once per word', () => {
    // A dashed page number (`ST_NumberFormat` `numberInDash`, ECMA-376 Part 1, 17.18.59)
    // breaks into several spans at its spaces; every span carries the same PAGEREF marker,
    // and only the first may paint.
    expect(textsOf(layoutOf(TWO_PAGE_BODY('- 2 -')))).toContain('page - 2 -');
    expect(textsOf(layoutOf(TWO_PAGE_BODY('- 9 -')))).toContain('page - 9 -');
  });

  test('a simple PAGEREF resolves the same way', () => {
    const body =
      `<w:p><w:r><w:t xml:space="preserve">page </w:t></w:r><w:fldSimple w:instr=" PAGEREF target \\h "/></w:p>` +
      filler(5) +
      heading('target', 'The heading');
    const layout = layoutOf(body);
    expect(textsOf(layout)).toContain('page 2');
  });
});

/**
 * Replace the body's block list while keeping every surviving node BY IDENTITY — the shape a
 * `TreeDocumentStore` commit publishes (the same helper `field-ref-layout.test.ts` uses).
 */
function withBlocks(
  part: OoxmlPart,
  edit: (blocks: readonly OoxmlElement[]) => readonly OoxmlElement[]
): OoxmlPart {
  const body = part.root.children.find(
    (child): child is OoxmlElement => child.kind !== 'textValue' && child.localName === 'body'
  )!;
  const blocks = body.children.filter(
    (child): child is OoxmlElement => child.kind === 'paragraph' || child.kind === 'table'
  );
  const edited = edit(blocks);
  const nextChildren = [
    ...edited,
    ...body.children.filter(
      (child) =>
        child.kind === 'textValue' || (child.kind !== 'paragraph' && child.kind !== 'table')
    ),
  ];
  const nextBody = { ...body, children: nextChildren } as OoxmlElement;
  const nextRoot = {
    ...part.root,
    children: part.root.children.map((child) => (child === body ? nextBody : child)),
  } as OoxmlElement;
  return { ...part, root: nextRoot };
}

describe('a repagination repaints dependent PAGEREF fields in a warm session', () => {
  test('a reference on a completed page does not replay the original document', () => {
    let removed = false;
    const measuring = {
      ...measurer,
      measure: (...args: Parameters<typeof measurer.measure>) => {
        if (removed && args[0].includes('deleted')) throw new Error('measured deleted paragraph');
        return measurer.measure(...args);
      },
    };
    const before = load(
      pageRefParagraph(' PAGEREF target ', '1') +
        heading('target', 'The heading') +
        filler(1, 'deleted') +
        filler(100)
    );
    const options = { measurer: measuring, geometry: SMALL, session: createLayoutSession() };
    layoutSemanticDocument(before, 1, { ...options, bodyBlockLimit: 18 });
    const after = withBlocks(before, (blocks) => blocks.filter((_, index) => index !== 2));
    removed = true;
    expect(textsOf(layoutSemanticDocument(after, 2, options))).toContain('page 1');
  });

  test('an interrupted opening never measures later pages with a released font', () => {
    let released = false;
    let measuredHeading = false;
    const fallback = createFixedMeasurer(6, 10);
    const first = {
      ...fallback,
      measure: (...args: Parameters<typeof measurer.measure>) => {
        if (released) throw new Error('released font');
        if (args[0].includes('heading')) measuredHeading = true;
        return fallback.measure(...args);
      },
    };
    // The target would be on page 13 in fallback. The first complete layout
    // uses the new font, which puts it on page 17 before the edit and 16 after.
    const before = load(
      pageRefParagraph(' PAGEREF target ', '17') +
        pageRefParagraph(' PAGEREF target ', '13') +
        filler(99) +
        heading('target', 'The heading')
    );
    const options = { measurer: first, geometry: SMALL, session: createLayoutSession() };
    const prefix = { ...options, bodyBlockLimit: 8 };
    layoutSemanticDocument(before, 1, prefix);
    const after = withBlocks(before, (blocks) => [...blocks.slice(0, 2), ...blocks.slice(8)]);
    layoutSemanticDocument(after, 2, prefix);
    layoutSemanticDocument(after, 2, { ...options, bodyBlockLimit: 12 });
    expect(measuredHeading).toBe(false);
    const growing = layoutSemanticDocumentSteps(after, 2, { ...options, bodyBlockLimit: 102 });
    expect(growing.next().done).toBe(false);
    released = true;
    const complete = layoutSemanticDocument(after, 2, { ...options, measurer });
    expect(textsOf(complete).slice(0, 2)).toEqual(['page 16', 'page 13']);
  });

  test('joined paragraphs at both ends keep the original bookmark page', () => {
    const join =
      '<w:p><w:pPr><w:rPr><w:vanish/><w:specVanish/></w:rPr></w:pPr><w:r><w:t>*</w:t></w:r></w:p>';
    const before = load(
      join +
        pageRefParagraph(' PAGEREF target ', '3') +
        filler(11) +
        heading('target', 'The heading') +
        join +
        filler(1)
    );
    const options = { measurer, geometry: SMALL, session: createLayoutSession() };
    layoutSemanticDocument(before, 1, { ...options, bodyBlockLimit: 8 });
    const after = withBlocks(before, (blocks) => [...blocks.slice(0, 2), ...blocks.slice(8)]);
    const complete = layoutSemanticDocument(after, 2, options);
    expect(complete.pages).toHaveLength(2);
    expect(textsOf(complete)).toContain('*page 2');
  });

  for (const [cached, expected] of [
    ['3', '2'],
    ['9', '9'],
  ] as const) {
    test(`an edit before the bookmark opens changes a cached ${cached} to ${expected}`, () => {
      // The target starts on page 3. Delete a page before the opening pass
      // reaches it. Only a cache matching the original page may follow it.
      const before = load(
        pageRefParagraph(' PAGEREF target ', cached) + filler(11) + heading('target', 'The heading')
      );
      const options = { measurer, geometry: SMALL, session: createLayoutSession() };
      const prefix = { ...options, bodyBlockLimit: 8 };
      expect(textsOf(layoutSemanticDocument(before, 1, prefix))).not.toContain('The heading');
      const after = withBlocks(before, (blocks) => [blocks[0]!, ...blocks.slice(7)]);
      expect(textsOf(layoutSemanticDocument(after, 2, prefix))).not.toContain('The heading');
      const complete = layoutSemanticDocument(after, 2, options);
      expect(complete.pages).toHaveLength(2);
      expect(textsOf(complete)).toContain(`page ${expected}`);
    });
  }

  test('the target moving a page updates the painted number, live past its cache', () => {
    // The cache says 2 and the target IS on page 2, so the field calibrates live. The edit
    // pushes the heading to page 3 while the PAGEREF paragraph survives by identity — only
    // the finalize substitution can repaint it, and the sticky live verdict must hold even
    // though the computed value now diverges from the cache.
    const before = load(TWO_PAGE_BODY('2'));
    const options = {
      measurer,
      geometry: SMALL,
      session: createLayoutSession(),
      cache: createParagraphLayoutCache(),
    };
    const first = layoutSemanticDocument(before, 1, options);
    expect(textsOf(first)).toContain('page 2');

    const inserted = load(filler(6, 'insert'));
    const insertedBlocks = inserted.root.children
      .flatMap((child) => (child.kind === 'textValue' ? [] : child.children))
      .filter((child): child is OoxmlElement => child.kind === 'paragraph');
    const after = withBlocks(before, (blocks) => [
      blocks[0]!,
      ...insertedBlocks,
      ...blocks.slice(1),
    ]);
    const warm = layoutSemanticDocument(after, 2, options);
    expect(warm.pages).toHaveLength(3);
    expect(textsOf(warm)).toContain('page 3');
    expect(textsOf(warm).join('|')).not.toContain('page 2');
  });
});

describe('the calibration latch is provisional within a revision, sticky across them', () => {
  test('a same-revision re-finalize that moved the target revokes the latch', () => {
    // The body finalize matches the cache; the note pass then re-finalizes the SAME revision
    // with the target shifted by an inserted overflow sheet. The pass's last word is that the
    // cache is not reproduced, so the field must stay cached.
    const cell = {};
    expect(pageRefCalibrationVerdict(cell, '5', '5', 7)).toBe(true);
    expect(pageRefCalibrationVerdict(cell, '5', '6', 7)).toBe(false);
    expect(pageRefCalibrationVerdict(cell, '5', '6', 7)).toBe(false);
  });

  test('a later revision cannot revoke: an edit diverges the live value by design', () => {
    const cell = {};
    expect(pageRefCalibrationVerdict(cell, '5', '5', 7)).toBe(true);
    expect(pageRefCalibrationVerdict(cell, '5', '6', 8)).toBe(true);
    expect(pageRefCalibrationVerdict(cell, '5', '9', 9)).toBe(true);
  });

  test('an empty cache is always live and never revoked', () => {
    const cell = {};
    expect(pageRefCalibrationVerdict(cell, '', '5', 7)).toBe(true);
    expect(pageRefCalibrationVerdict(cell, '', '6', 7)).toBe(true);
  });

  test('a failed first compare re-checks and can go live on the post-note numbering', () => {
    const cell = {};
    expect(pageRefCalibrationVerdict(cell, '6', '5', 7)).toBe(false);
    expect(pageRefCalibrationVerdict(cell, '6', '6', 7)).toBe(true);
    expect(pageRefCalibrationVerdict(cell, '6', '9', 8)).toBe(true);
  });

  // A stored text that failed calibration ends the latch when an undo restores it. Any other
  // change of the stored text keeps the latch.
  test('an undo that restores the old cache paints it, and the redo latches again', () => {
    const cell = {};
    expect(pageRefCalibrationVerdict(cell, '99', '26', 1)).toBe(false);
    expect(pageRefCalibrationVerdict(cell, '26', '26', 2)).toBe(true);
    expect(pageRefCalibrationVerdict(cell, '99', '26', 3)).toBe(false);
    expect(pageRefCalibrationVerdict(cell, '26', '26', 4)).toBe(true);
    expect(pageRefCalibrationVerdict(cell, '26', '27', 5)).toBe(true);
    expect(pageRefCalibrationVerdict(cell, '99', '27', 6)).toBe(false);
  });

  test('two updates in a row keep the field live on the next page move', () => {
    const cell = {};
    const verdicts = [
      pageRefCalibrationVerdict(cell, '3', '2', 1),
      pageRefCalibrationVerdict(cell, '2', '2', 2), // update writes 2
      pageRefCalibrationVerdict(cell, '2', '3', 3), // a page break moves the target
      pageRefCalibrationVerdict(cell, '3', '3', 4), // update writes 3
      pageRefCalibrationVerdict(cell, '3', '4', 5), // another page break
    ];
    expect(verdicts).toEqual([false, true, true, true, true]);
  });

  test('a save that writes the shown number keeps the latch', () => {
    const cell = {};
    expect(pageRefCalibrationVerdict(cell, '1', '1', 1)).toBe(true);
    expect(pageRefCalibrationVerdict(cell, '1', '2', 2)).toBe(true); // the target moves
    expect(pageRefCalibrationVerdict(cell, '2', '2', 3)).toBe(true); // a save writes 2
    expect(pageRefCalibrationVerdict(cell, '2', '1', 4)).toBe(true); // undo of the move
  });

  // A reconnecting editor gets the move, the saved 2, and the undo in one update. It never laid
  // out page 2, and it keeps the latch as the editor that did.
  test('an editor that skipped the pass after the move keeps the latch', () => {
    const cell = {};
    expect(pageRefCalibrationVerdict(cell, '1', '1', 1)).toBe(true);
    expect(pageRefCalibrationVerdict(cell, '2', '1', 4)).toBe(true);
  });

  // Two concurrent saves that each write 2 merge into the stored text 22.
  test('a merged cache that never failed keeps the latch', () => {
    const cell = {};
    expect(pageRefCalibrationVerdict(cell, '1', '1', 1)).toBe(true);
    expect(pageRefCalibrationVerdict(cell, '1', '2', 2)).toBe(true);
    expect(pageRefCalibrationVerdict(cell, '22', '2', 3)).toBe(true);
  });

  test('a save-time verdict neither takes, ends, nor revokes the latch', () => {
    const cell = {};
    expect(pageRefCalibrationVerdict(cell, '9', '1', 1)).toBe(false);
    expect(pageRefCalibrationVerdict(cell, '1', '1', 2)).toBe(true);
    expect(pageRefCalibrationVerdict(cell, '9', '2', Number.NaN)).toBe(false);
    expect(pageRefCalibrationVerdict(cell, '1', '3', 3)).toBe(true);
    const fresh = {};
    expect(pageRefCalibrationVerdict(fresh, '4', '4', Number.NaN)).toBe(true);
    expect(pageRefCalibrationVerdict(fresh, '4', '5', 1)).toBe(false);
  });

  test('a field remembers a bounded number of failed texts', () => {
    const cell = {};
    for (let page = 10; page < 30; page += 1) {
      expect(pageRefCalibrationVerdict(cell, String(page), '1', page)).toBe(false);
    }
    expect(pageRefCalibrationVerdict(cell, '1', '1', 30)).toBe(true);
    // The oldest failed texts are gone; the newest still end the latch.
    expect(pageRefCalibrationVerdict(cell, '10', '1', 31)).toBe(true);
    expect(pageRefCalibrationVerdict(cell, '29', '1', 32)).toBe(false);
  });

  // An undo or redo that puts a stored result back ends the latch, whatever the text: the field
  // shows the stored result until the next update.
  test('a result that an undo put back calibrates again', () => {
    const cell = {};
    const undone = {};
    const redone = {};
    expect(pageRefCalibrationVerdict(cell, '1', '1', 1)).toBe(true);
    expect(pageRefCalibrationVerdict(cell, '1', '2', 2)).toBe(true); // the target moves
    expect(pageRefCalibrationVerdict(cell, '2', '2', 3)).toBe(true); // an update writes 2
    expect(pageRefCalibrationVerdict(cell, '1', '2', 4, undone)).toBe(false); // undo
    expect(pageRefCalibrationVerdict(cell, '1', '2', 5, undone)).toBe(false); // other edits
    expect(pageRefCalibrationVerdict(cell, '2', '2', 6, redone)).toBe(true); // redo
    expect(pageRefCalibrationVerdict(cell, '2', '3', 7, redone)).toBe(true); // the target moves
    // A second undo puts the same text element back: it still counts.
    expect(pageRefCalibrationVerdict(cell, '1', '3', 8, undone)).toBe(false);
  });

  test('a field that first meets a restored result calibrates as on open', () => {
    expect(pageRefCalibrationVerdict({}, '99', '2', 1, {})).toBe(false);
    expect(pageRefCalibrationVerdict({}, '2', '2', 1, {})).toBe(true);
  });

  test('a save-time verdict reads a restored result and leaves the latch', () => {
    const cell = {};
    const undone = {};
    expect(pageRefCalibrationVerdict(cell, '1', '1', 1)).toBe(true);
    expect(pageRefCalibrationVerdict(cell, '1', '2', Number.NaN, undone)).toBe(false);
    expect(pageRefCalibrationVerdict(cell, '1', '2', 2)).toBe(true);
    expect(pageRefCalibrationVerdict(cell, '1', '2', 3, undone)).toBe(false);
  });
});

describe('a bookmark edit re-resolves the target in a warm session', () => {
  test('removing the winning declaration moves the field to the next one', () => {
    // Two paragraphs declare the same name; first declaration wins, so the field paints the
    // page of the FIRST. Removing that paragraph re-resolves the name to the survivor on the
    // next page — while the field's own paragraph survives the edit by identity, so only the
    // target id folded into its ref token can invalidate its cached fragment.
    const before = load(
      pageRefParagraph(' PAGEREF target \\h ') +
        filler(5) +
        heading('target', 'First winner') +
        filler(6, 'gap') +
        `<w:p><w:bookmarkStart w:id="2" w:name="target"/><w:r><w:t>Second</w:t></w:r>` +
        `<w:bookmarkEnd w:id="2"/></w:p>`
    );
    const options = {
      measurer,
      geometry: SMALL,
      session: createLayoutSession(),
      cache: createParagraphLayoutCache(),
    };
    const first = layoutSemanticDocument(before, 1, options);
    expect(textsOf(first)).toContain('page 2');

    const after = withBlocks(before, (blocks) => blocks.filter((block) => block !== blocks[6]));
    const warm = layoutSemanticDocument(after, 2, options);
    const oracle = layoutSemanticDocument(after, 1, { measurer, geometry: SMALL });
    expect(textsOf(oracle)).toContain('page 3');
    expect(textsOf(warm)).toContain('page 3');
    expect(textsOf(warm).join('|')).not.toContain('page 2');
  });
});

describe('save-time PAGEREF result refresh', () => {
  test('a fresh result plans nothing; a moved target plans the painted value', () => {
    const part = load(TWO_PAGE_BODY('2'));
    // Paint first: the layout finalize is what latches the calibration (a save-time check
    // alone never latches — its NaN revision could not be revoked by the note pass).
    layoutSemanticDocument(part, 1, { measurer, geometry: SMALL });
    // Computed equals the cache: the field is live and nothing needs rewriting.
    expect(planRefFieldResultRefresh(part, { pageRefPageNumberOf: () => '2' })).toBeNull();
    // Same document object, so the sticky live verdict carries; the target now reports
    // page 3 and the plan rewrites the result to what the pages paint.
    const op = planRefFieldResultRefresh(part, { pageRefPageNumberOf: () => '3' });
    expect(op).not.toBeNull();
    expect(op!.updates).toHaveLength(1);
    expect(op!.updates[0]!.text).toBe('3');
  });

  test('a field that failed calibration keeps its cached result on save', () => {
    const part = load(TWO_PAGE_BODY('9'));
    expect(planRefFieldResultRefresh(part, { pageRefPageNumberOf: () => '2' })).toBeNull();
  });

  test('a plan without a page-number source keeps every PAGEREF result as loaded', () => {
    const part = load(TWO_PAGE_BODY('9'));
    expect(planRefFieldResultRefresh(part, {})).toBeNull();
  });
});

describe('the PAGEREF of the first TOC row', () => {
  // A TOC field (ECMA-376 Part 1, §17.16.5.68) starts in the first row's paragraph and ends in
  // the last row's paragraph. Each row's PAGEREF (§17.16.5.45) is a field of its paragraph.
  const tocStart =
    '<w:r><w:fldChar w:fldCharType="begin"/></w:r>' +
    '<w:r><w:instrText xml:space="preserve"> TOC \\o "1-3" \\h </w:instrText></w:r>' +
    '<w:r><w:fldChar w:fldCharType="separate"/></w:r>';
  const tocRow = (index: number, cached: string) =>
    `<w:hyperlink w:anchor="_Toc${index}"><w:r><w:t>Row ${index}</w:t></w:r>` +
    `${pageRefField(` PAGEREF _Toc${index} \\h `, cached)}</w:hyperlink>`;
  const target = (index: number) =>
    `<w:p><w:bookmarkStart w:id="${index}" w:name="_Toc${index}"/><w:r><w:t>Target ${index}</w:t></w:r>` +
    `<w:bookmarkEnd w:id="${index}"/></w:p>`;
  // Three rows and three filler lines fill page 1; the targets are on page 2.
  const body = (cached: string) =>
    `<w:p>${tocStart}${tocRow(1, cached)}</w:p><w:p>${tocRow(2, cached)}</w:p>` +
    `<w:p>${tocRow(3, cached)}<w:r><w:fldChar w:fldCharType="end"/></w:r></w:p>` +
    filler(3) +
    target(1) +
    target(2) +
    target(3);

  test('paints the computed page number like the other rows', () => {
    const layout = layoutOf(body(''));
    expect(textsOf(layout).slice(0, 3)).toEqual(['Row 12', 'Row 22', 'Row 32']);
  });

  test('takes the save refresh like the other rows', () => {
    const part = load(body('2'));
    layoutSemanticDocument(part, 1, { measurer, geometry: SMALL });
    const op = planRefFieldResultRefresh(part, { pageRefPageNumberOf: () => '3' });
    expect(op?.updates.map((update) => update.text)).toEqual(['3', '3', '3']);
    const applied = applyRefreshFieldResults(part, op!);
    if (!applied.ok) throw new Error(applied.reason);
    const xml = serializeOoxmlPart(applied.part);
    // Every row's PAGEREF takes the new result; the TOC instruction and markers stay.
    expect(xml.match(/<w:t>3<\/w:t>/g)).toHaveLength(3);
    expect(xml.split('</w:p>')[0]).toContain('TOC \\o');
    expect(xml.match(/fldCharType="begin"/g)).toHaveLength(4);
  });
});
