// The pages a multi-section pass reports before it ends: a continuous section reports them as
// every other section does, and each reported page is the page the finished pass publishes.
import { describe, expect, test } from 'bun:test';
import {
  WML_NAMESPACE_URI,
  readOoxmlPart,
  type OoxmlPart,
} from '../../store/package/ooxml-tree.ts';
import {
  createFixedMeasurer,
  createLayoutSession,
  layoutSemanticDocument,
  layoutSemanticDocumentSteps,
} from '../semantic-layout.ts';
import type { PageRecord, SemanticLayout } from '../semantic-records.ts';

const W = WML_NAMESPACE_URI;
// 11pt text is 14pt per line; a 4000-twip page with 400-twip margins holds 11 lines.
const measurer = createFixedMeasurer(6, 14);

interface SectionSpec {
  readonly paragraphs: number;
  /** `w:type` of the section (ECMA-376 §17.6.22); absent is nextPage. */
  readonly type?: 'continuous' | 'nextPage' | 'evenPage' | 'oddPage';
  readonly start?: number;
  readonly columns?: number;
  /** Left margin in twips; the default is 400. */
  readonly left?: number;
}

function sectPr(spec: SectionSpec): string {
  return (
    `<w:sectPr>${spec.type ? `<w:type w:val="${spec.type}"/>` : ''}` +
    '<w:pgSz w:w="4000" w:h="4000"/><w:pgMar w:top="400" w:right="400" w:bottom="400" ' +
    `w:left="${spec.left ?? 400}" w:header="200" w:footer="200" w:gutter="0"/>` +
    (spec.start !== undefined ? `<w:pgNumType w:start="${spec.start}"/>` : '') +
    (spec.columns ? `<w:cols w:num="${spec.columns}" w:space="200" w:sep="1"/>` : '') +
    '</w:sectPr>'
  );
}

const run = (text: string) => `<w:r><w:t xml:space="preserve">${text}</w:t></w:r>`;

/** One paragraph per line of text, so page breaks fall between paragraphs and inside none. */
function document(sections: readonly SectionSpec[], edited = -1): OoxmlPart {
  const body: string[] = [];
  let counter = 0;
  sections.forEach((spec, index) => {
    const last = index === sections.length - 1;
    for (let line = 0; line < spec.paragraphs; line += 1) {
      const text = counter === edited ? 'edited text that wraps onto a second line' : `p${counter}`;
      counter += 1;
      const mark = !last && line === spec.paragraphs - 1 ? `<w:pPr>${sectPr(spec)}</w:pPr>` : '';
      body.push(`<w:p>${mark}${run(text)}</w:p>`);
    }
  });
  const xml = `<w:document xmlns:w="${W}"><w:body>${body.join('')}${sectPr(
    sections[sections.length - 1]!
  )}</w:body></w:document>`;
  const read = readOoxmlPart(xml, { name: '/word/document.xml', contentType: 'application/xml' });
  if (!read.ok) throw new Error(read.reason);
  return read.part;
}

const round = (value: number) => Math.round(value * 1000) / 1000;
const boxOf = (box: { x: number; y: number; width: number; height: number }) =>
  [box.x, box.y, box.width, box.height].map(round);

/**
 * What a reader sees of a page: its sheet and content area, its lines, its column rules,
 * anchored drawings, furniture and note areas, and its page number and section page count.
 */
function signature(page: PageRecord): unknown {
  return {
    index: page.index,
    box: boxOf(page.box),
    contentBox: boxOf(page.contentBox),
    columnSeparators: page.columnSeparators?.map(boxOf),
    anchoredDrawings: page.anchoredDrawings?.length,
    header: page.header ? boxOf(page.header.box) : undefined,
    footer: page.footer ? boxOf(page.footer.box) : undefined,
    footnotes: page.footnotes ? boxOf(page.footnotes.box) : undefined,
    pageNumber: page.pageFieldSource?.pageNumber,
    parityBlank: page.parityBlank === true,
    fragments: page.fragments.map((fragment) =>
      fragment.kind === 'paragraph'
        ? fragment.lines.map((line) => [
            line.range.start,
            line.range.end,
            round(line.box.x),
            round(line.box.y),
          ])
        : fragment.kind
    ),
  };
}

/** Runs a live pass, finalizing each report with the previous pass's pages after it. */
function progressLayouts(
  source: OoxmlPart,
  previous: SemanticLayout | null,
  session = createLayoutSession()
): { readonly shown: { layout: SemanticLayout; count: number }[]; readonly final: SemanticLayout } {
  const steps = layoutSemanticDocumentSteps(source, 2, { measurer, session });
  const shown: { layout: SemanticLayout; count: number }[] = [];
  let next = steps.next();
  while (!next.done) {
    const progress = next.value;
    if (progress?.finalize && progress.pages.length > 0) {
      const tail = previous?.pages.slice(progress.pages.length) ?? [];
      shown.push({
        layout: progress.finalize([...progress.pages, ...tail]),
        count: progress.pages.length,
      });
    }
    next = steps.next();
  }
  return { shown, final: next.value };
}

function expectReportsMatchFinal(
  shown: readonly { layout: SemanticLayout; count: number }[],
  final: SemanticLayout
): void {
  for (const { layout, count } of shown) {
    expect(count).toBeLessThanOrEqual(final.pages.length);
    for (let index = 0; index < count; index += 1) {
      expect(signature(layout.pages[index]!)).toEqual(signature(final.pages[index]!));
    }
  }
}

const cases: readonly (readonly [string, readonly SectionSpec[]])[] = [
  [
    'a continuous section on the first sheet',
    [{ paragraphs: 3 }, { paragraphs: 120, type: 'continuous' }],
  ],
  ['a next-page section', [{ paragraphs: 3 }, { paragraphs: 120, type: 'nextPage' }]],
  [
    'even and odd page sections',
    [
      { paragraphs: 14 },
      { paragraphs: 30, type: 'evenPage' },
      { paragraphs: 25, type: 'oddPage' },
      { paragraphs: 40, type: 'evenPage' },
    ],
  ],
  [
    'many continuous sections, some across several sheets',
    [
      { paragraphs: 5 },
      { paragraphs: 2, type: 'continuous' },
      { paragraphs: 40, type: 'continuous' },
      { paragraphs: 3, type: 'continuous' },
      { paragraphs: 4, type: 'continuous' },
      { paragraphs: 35, type: 'continuous' },
      { paragraphs: 30, type: 'continuous' },
    ],
  ],
  [
    'mixed sections with restarts and columns',
    [
      { paragraphs: 4 },
      { paragraphs: 30, type: 'continuous', start: 5 },
      { paragraphs: 20, type: 'nextPage' },
      { paragraphs: 24, type: 'continuous', columns: 2 },
      // Ends the two-column section with a continuous break, so its columns balance.
      { paragraphs: 30, type: 'continuous', columns: 2 },
      { paragraphs: 5, type: 'continuous' },
      { paragraphs: 6, type: 'oddPage', start: 1 },
      { paragraphs: 40, type: 'continuous' },
    ],
  ],
  [
    'a continuous section with its own left margin',
    [
      { paragraphs: 4 },
      { paragraphs: 60, type: 'continuous', left: 900 },
      { paragraphs: 50, type: 'continuous', left: 200 },
    ],
  ],
];

describe('multi-section progress', () => {
  for (const [name, sections] of cases) {
    test(`reports pages before the pass ends, and they match it: ${name}`, () => {
      const { shown, final } = progressLayouts(document(sections), null);
      expect(final.pages).toEqual(
        layoutSemanticDocument(document(sections), 2, { measurer }).pages.map(
          (page) => expect.objectContaining({ index: page.index, box: page.box }) as PageRecord
        )
      );
      expect(final.pages.length).toBeGreaterThan(8);
      // Reports start well before the end: the first one covers at most the first few sheets.
      expect(shown.length).toBeGreaterThan(0);
      expect(shown[0]!.count).toBeLessThanOrEqual(3);
      expect(shown[shown.length - 1]!.count).toBeGreaterThan(final.pages.length - 4);
      expectReportsMatchFinal(shown, final);
    });

    test(`reports after an edit near the top match the pass: ${name}`, () => {
      const session = createLayoutSession();
      const first = layoutSemanticDocument(document(sections), 1, { measurer, session });
      const { shown, final } = progressLayouts(
        document(sections, sections[0]!.paragraphs + 1),
        first,
        session
      );
      expect(shown.length).toBeGreaterThan(0);
      expectReportsMatchFinal(shown, final);
    });
  }

  test('a continued section reports its first sheet merged into the sheet it continues', () => {
    const sections: SectionSpec[] = [{ paragraphs: 3 }, { paragraphs: 40, type: 'continuous' }];
    const { shown, final } = progressLayouts(document(sections), null);
    const report = shown.find((entry) => entry.count >= 2)!;
    // Sheet 0 carries the first section's three lines and the continued section's first lines.
    const fragments = report.layout.pages[0]!.fragments.length;
    expect(fragments).toBe(final.pages[0]!.fragments.length);
    expect(fragments).toBeGreaterThan(3);
    expect(report.layout.pages[1]!.index).toBe(1);
  });
});
