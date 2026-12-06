// Page record identity across edits in a document with continuous sections.
//
// A continuous section (`w:type`, `CT_SectType`, ECMA-376 §17.6.22, with the `ST_SectionMark`
// value `continuous`, §17.18.77) starts on the sheet the previous section ended. Its first
// page merges into that host sheet, and its later pages stack after it. An edit that moves
// nothing must keep every untouched page record by identity, as a single-section document
// does: paint, caret lookup, and the review summaries cache by page record. Each pass must
// also equal a cold layout of the same document.
import { describe, expect, test } from 'bun:test';
import { readOoxmlPart, type OoxmlPart } from '@docx-editor.dev/core/store';
import {
  createFixedMeasurer,
  createLayoutSession,
  layoutHeaderFooterStory,
  layoutSemanticDocument,
  type LayoutSession,
  type PageFurniture,
  type SemanticLayout,
} from '../index.ts';
import { layoutSemanticDocumentSteps } from '../semantic-layout.ts';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
// 11pt text is 14pt per line; a 4000-twip page with 400-twip margins holds about 11 lines.
const measurer = createFixedMeasurer(6, 14);

type Page = SemanticLayout['pages'][number];
type Edit = 'none' | 'inPlace' | 'wrap';

interface SectionSpec {
  readonly paragraphs: number;
  /** `w:type` of the section; absent is nextPage. */
  readonly type?: 'continuous' | 'nextPage';
  /** `w:pgNumType/@w:start`. */
  readonly start?: number;
  /** Body page fields at the end of each paragraph of this section. */
  readonly fields?: boolean;
  /** `w:pgMar/@w:left` in twips; the default is 400. */
  readonly left?: number;
}

function sectPr(spec: SectionSpec): string {
  return (
    `<w:sectPr>${spec.type ? `<w:type w:val="${spec.type}"/>` : ''}` +
    '<w:pgSz w:w="4000" w:h="4000"/><w:pgMar w:top="400" w:right="400" w:bottom="400" ' +
    `w:left="${spec.left ?? 400}" w:header="200" w:footer="200" w:gutter="0"/>` +
    (spec.start !== undefined ? `<w:pgNumType w:start="${spec.start}"/>` : '') +
    '</w:sectPr>'
  );
}

const run = (text: string) => `<w:r><w:t xml:space="preserve">${text}</w:t></w:r>`;
const field = (instr: string) => `<w:fldSimple w:instr=" ${instr} ">${run('0')}</w:fldSimple>`;

function paragraphText(index: number, edit: Edit): string {
  if (edit === 'wrap') return `edited p${index} text that wraps onto a second line`;
  // Same width as the original: the edit moves no line.
  return edit === 'inPlace' ? `q${index}` : `p${index}`;
}

/** One body paragraph per line. `edits` maps a document paragraph index to its edit. */
function document(
  sections: readonly SectionSpec[],
  edits: ReadonlyMap<number, Edit> = new Map()
): OoxmlPart {
  const body: string[] = [];
  let counter = 0;
  sections.forEach((spec, index) => {
    const last = index === sections.length - 1;
    for (let line = 0; line < spec.paragraphs; line += 1) {
      const text = paragraphText(counter, edits.get(counter) ?? 'none');
      counter += 1;
      const mark = !last && line === spec.paragraphs - 1 ? `<w:pPr>${sectPr(spec)}</w:pPr>` : '';
      const fields = spec.fields ? `${field('PAGE')}${field('SECTIONPAGES')}` : '';
      body.push(`<w:p>${mark}${run(text)}${fields}</w:p>`);
    }
  });
  const xml = `<w:document xmlns:w="${W}"><w:body>${body.join('')}${sectPr(
    sections[sections.length - 1]!
  )}</w:body></w:document>`;
  const read = readOoxmlPart(xml, { name: '/word/document.xml', contentType: 'application/xml' });
  if (!read.ok) throw new Error(read.reason);
  return read.part;
}

/** A footer with PAGE and NUMPAGES, so each sheet projects its own number. */
function pageNumberFooter(): PageFurniture {
  const part = readOoxmlPart(
    `<w:ftr xmlns:w="${W}"><w:p>${run('Page ')}${field('PAGE')}${run(' of ')}${field(
      'NUMPAGES'
    )}</w:p></w:ftr>`,
    {
      name: '/word/footer1.xml',
      contentType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.footer+xml',
    }
  );
  if (!part.ok) throw new Error(part.reason);
  const footer = layoutHeaderFooterStory(part.part, 160, measurer, '/word/footer1.xml');
  return {
    titlePage: false,
    evenAndOddHeaders: false,
    headers: new Map(),
    footers: new Map([['default', footer]]),
  };
}

const textOf = (fragments: Page['fragments']): string[] =>
  fragments.flatMap((fragment) =>
    fragment.kind === 'paragraph'
      ? [fragment.lines.flatMap((line) => line.spans.map((span) => span.text)).join('')]
      : []
  );

/** Everything a reader sees of a page. */
function signature(page: Page): unknown {
  return {
    index: page.index,
    box: page.box,
    contentBox: page.contentBox,
    columnSeparators: page.columnSeparators,
    anchoredDrawings: page.anchoredDrawings?.length,
    footnotes: page.footnotes?.box,
    pageFieldSource: page.pageFieldSource,
    footer: textOf(page.footer?.fragments ?? []),
    fragments: page.fragments.map((fragment) => ({
      id: fragment.id,
      box: fragment.box,
      lines:
        fragment.kind === 'paragraph'
          ? fragment.lines.map((line) => ({
              id: line.id,
              box: line.box,
              range: line.range,
              text: line.spans.map((span) => span.text).join(''),
            }))
          : [],
    })),
  };
}

interface Fixture {
  readonly sections: readonly SectionSpec[];
  readonly furniture?: boolean;
}

function lay(
  fixture: Fixture,
  part: OoxmlPart,
  revision: number,
  session?: LayoutSession
): SemanticLayout {
  const footer = fixture.furniture ? pageNumberFooter() : undefined;
  return layoutSemanticDocument(part, revision, {
    measurer,
    ...(footer ? { sectionFurniture: fixture.sections.map(() => footer) } : {}),
    ...(session ? { session } : {}),
  });
}

/** Lays out each step on one session; checks it against a cold pass and returns both. */
function walk(
  fixture: Fixture,
  steps: readonly (readonly [readonly SectionSpec[], ReadonlyMap<number, Edit>])[]
): { readonly live: SemanticLayout[]; readonly kept: number[] } {
  const session = createLayoutSession();
  const live: SemanticLayout[] = [];
  const kept: number[] = [];
  steps.forEach(([sections, edits], step) => {
    const part = document(sections, edits);
    const layout = lay({ ...fixture, sections }, part, step + 1, session);
    const cold = lay({ ...fixture, sections }, document(sections, edits), step + 1);
    expect(layout.pages.map(signature)).toEqual(cold.pages.map(signature));
    const previous = live[live.length - 1];
    kept.push(previous ? layout.pages.filter((page, i) => page === previous.pages[i]).length : 0);
    live.push(layout);
  });
  return { live, kept };
}

// The same bound as a single-section document: the edited page, plus the page the
// incremental pass resumed from or the last page of the edited section.
const NEW_PAGES = 2;

const none = new Map<number, Edit>();
const at = (index: number, edit: Edit) => new Map<number, Edit>([[index, edit]]);

/** Section 0: 25 lines (host sheet is its third). Section 1, continuous: 60 lines. Then 30. */
const MIXED: readonly SectionSpec[] = [
  { paragraphs: 25 },
  { paragraphs: 60, type: 'continuous' },
  { paragraphs: 30, type: 'nextPage' },
];

describe('continued sections keep page identity on an edit that moves nothing', () => {
  const editPoints: readonly (readonly [string, number])[] = [
    ['before the continuous section', 3],
    ['on the host sheet, in the host section', 23],
    ['on the host sheet, in the continuous section', 26],
    ['on an overflow page of the continuous section', 60],
    ['in the section after it', 100],
  ];
  for (const [label, index] of editPoints) {
    test(label, () => {
      const { live, kept } = walk({ sections: MIXED }, [
        [MIXED, none],
        [MIXED, at(index, 'inPlace')],
        [MIXED, none],
      ]);
      const total = live[0]!.pages.length;
      expect(total).toBeGreaterThan(8);
      expect(kept[1]).toBeGreaterThanOrEqual(total - NEW_PAGES);
      expect(kept[2]).toBeGreaterThanOrEqual(total - NEW_PAGES);
    });
  }

  test('a chain of continuous sections and a document made only of them', () => {
    const chain: readonly SectionSpec[] = [
      { paragraphs: 5 },
      { paragraphs: 3, type: 'continuous' },
      { paragraphs: 40, type: 'continuous' },
      { paragraphs: 2, type: 'continuous' },
      { paragraphs: 30, type: 'continuous' },
    ];
    for (const index of [1, 6, 9, 40, 50, 70]) {
      const { live, kept } = walk({ sections: chain }, [
        [chain, none],
        [chain, at(index, 'inPlace')],
      ]);
      expect(kept[1]).toBeGreaterThanOrEqual(live[0]!.pages.length - NEW_PAGES);
    }
  });

  test('a continued section with its own left margin, and an empty one in a chain', () => {
    const shifted: readonly SectionSpec[] = [
      { paragraphs: 5 },
      // A section with only its mark paragraph hands its host on unchanged.
      { paragraphs: 1, type: 'continuous' },
      { paragraphs: 40, type: 'continuous', left: 900 },
      { paragraphs: 30, type: 'continuous', left: 200 },
    ];
    for (const index of [2, 10, 50]) {
      const { live, kept } = walk({ sections: shifted }, [
        [shifted, none],
        [shifted, at(index, 'inPlace')],
        [shifted, none],
      ]);
      expect(kept[1]).toBeGreaterThanOrEqual(live[0]!.pages.length - NEW_PAGES);
      expect(kept[2]).toBeGreaterThanOrEqual(live[0]!.pages.length - NEW_PAGES);
    }
  });

  test('the stepped pass with progress reports keeps identity too', () => {
    // The editor lays out through the stepped pass, whose progress reports merge an interim
    // first page into the host before the final publish merges.
    const session = createLayoutSession();
    const stepped = (part: OoxmlPart, revision: number): SemanticLayout => {
      const steps = layoutSemanticDocumentSteps(part, revision, { measurer, session });
      let next = steps.next();
      while (!next.done) {
        next.value?.finalize?.(next.value.pages);
        next = steps.next();
      }
      return next.value;
    };
    const first = stepped(document(MIXED), 1);
    const second = stepped(document(MIXED, at(60, 'inPlace')), 2);
    const cold = lay({ sections: MIXED }, document(MIXED, at(60, 'inPlace')), 2);
    expect(second.pages.map(signature)).toEqual(cold.pages.map(signature));
    const kept = second.pages.filter((page, i) => page === first.pages[i]).length;
    expect(kept).toBeGreaterThanOrEqual(first.pages.length - NEW_PAGES);
  });

  test('an edit that wraps and moves later pages still equals a cold pass', () => {
    const steps: (readonly [readonly SectionSpec[], ReadonlyMap<number, Edit>])[] = [[MIXED, none]];
    for (const index of [3, 23, 26, 60, 100]) {
      steps.push([MIXED, at(index, 'wrap')], [MIXED, none]);
    }
    const { kept, live } = walk({ sections: MIXED }, steps);
    // After each undo the sheets of the first pass come back from the memos.
    for (let step = 2; step < steps.length; step += 2) {
      expect(kept[step]).toBeGreaterThan(0);
      expect(live[step]!.pages.length).toBe(live[0]!.pages.length);
    }
  });
});

describe('continued sections with section-mark edits and page numbers', () => {
  test('changing the section type and the numbering restart equals a cold pass', () => {
    const nextPage = MIXED.map((spec, i) =>
      i === 1 ? { ...spec, type: 'nextPage' as const } : spec
    );
    const restarted = MIXED.map((spec, i) => (i === 1 ? { ...spec, start: 7 } : spec));
    const { live, kept } = walk({ sections: MIXED }, [
      [MIXED, none],
      [nextPage, none],
      [MIXED, none],
      [restarted, none],
      [restarted, at(60, 'inPlace')],
      [MIXED, none],
      [MIXED, at(60, 'inPlace')],
    ]);
    // A next-page section leaves the host sheet with the first section's text only.
    expect(textOf(live[1]!.pages[2]!.fragments).length).toBeLessThan(
      textOf(live[0]!.pages[2]!.fragments).length
    );
    // The restart renumbers the continued sheets but keeps the edit-only identity.
    expect(live[3]!.pages[4]!.pageFieldSource?.pageNumber).not.toBe(
      live[2]!.pages[4]!.pageFieldSource?.pageNumber
    );
    expect(kept[4]).toBeGreaterThanOrEqual(live[3]!.pages.length - NEW_PAGES);
    expect(kept[6]).toBeGreaterThanOrEqual(live[5]!.pages.length - NEW_PAGES);
  });

  test('body PAGE and SECTIONPAGES fields and a PAGE / NUMPAGES footer', () => {
    const fielded: readonly SectionSpec[] = [
      { paragraphs: 25, fields: true },
      { paragraphs: 60, type: 'continuous', start: 3, fields: true },
      { paragraphs: 30, type: 'nextPage', fields: true },
    ];
    const fixture = { sections: fielded, furniture: true };
    const { live, kept } = walk(fixture, [
      [fielded, none],
      [fielded, at(60, 'inPlace')],
      [fielded, at(60, 'wrap')],
      [fielded, none],
      [fielded, at(3, 'inPlace')],
    ]);
    const footers = live[0]!.pages.map((page) => textOf(page.footer?.fragments ?? []).join(''));
    expect(footers[0]).toMatch(/^Page 1 of \d+$/);
    expect(new Set(footers).size).toBe(footers.length);
    expect(kept[1]).toBeGreaterThanOrEqual(live[0]!.pages.length - NEW_PAGES);
    expect(kept[4]).toBeGreaterThanOrEqual(live[3]!.pages.length - NEW_PAGES);
  });

  test('an edit that adds a sheet renumbers NUMPAGES on every sheet', () => {
    const fielded: readonly SectionSpec[] = [
      { paragraphs: 25 },
      { paragraphs: 59, type: 'continuous' },
    ];
    const fixture = { sections: fielded, furniture: true };
    const wraps = new Map<number, Edit>(
      Array.from({ length: 12 }, (_, i) => [30 + i, 'wrap'] as const)
    );
    const { live } = walk(fixture, [
      [fielded, none],
      [fielded, wraps],
      [fielded, none],
    ]);
    expect(live[1]!.pages.length).toBeGreaterThan(live[0]!.pages.length);
    const lastFooter = (layout: SemanticLayout) =>
      textOf(layout.pages[0]!.footer?.fragments ?? []).join('');
    expect(lastFooter(live[1]!)).toBe(`Page 1 of ${live[1]!.pages.length}`);
    expect(lastFooter(live[2]!)).toBe(`Page 1 of ${live[0]!.pages.length}`);
  });
});
