// Repeated tracked w:p (CT_P, ECMA-376 Part 1 §17.3.1.22) on one editing
// surface. Each copy has w:ins (CT_RunTrackChange, §17.13.5.18) and w:del
// (CT_RunTrackChange, §17.13.5.14) records with its own w:id, w:author and
// w:date (CT_TrackChange). A copy may reuse the line break of another copy,
// but every span and line must carry its own records. Every result must equal
// a fresh layout without a cache, in each display mode.

import { describe, expect, test } from 'bun:test';
import { readOoxmlPart, type OoxmlPart } from '@docx-editor.dev/core/store';
import { createFixedMeasurer, layoutSemanticDocument, type PageGeometry } from '../index.ts';
import { createSessionBreakCache } from '../layout-cache.ts';
import { measuredParagraphTestRecorder } from '../paragraph-break-request.ts';
import {
  revisionAuthorFilter,
  withPlainResolvedMarkup,
  type RevisionAuthorFilter,
  type RevisionDisplayMode,
} from '../revision-projection.ts';
import { withHiddenRevisionSites } from '../revision-hidden-sites.ts';
import { DEFAULT_REVISION_MARKUP, resolveRevisionMarkup } from '../../contracts/revision-markup.ts';
import type { SemanticLayout, StyleSpanRecord } from '../semantic-records.ts';
import { projectTrackedLines, trackedParagraphLabel } from '../paragraph-repeat-tracked.ts';
import { revisionAttributionOf } from '../revision-projection.ts';
import type { PendingLine } from '../pending-line.ts';
import type { OoxmlElement } from '@docx-editor.dev/core/store';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const measurer = createFixedMeasurer(6, 14);
const GEOMETRY: PageGeometry = {
  width: 600,
  height: 800,
  margin: { top: 20, right: 20, bottom: 20, left: 20 },
};

function load(body: string): OoxmlPart {
  const result = readOoxmlPart(`<w:document xmlns:w="${W}"><w:body>${body}</w:body></w:document>`, {
    name: '/word/document.xml',
    contentType: 'app/xml',
  });
  if (!result.ok) throw new Error(result.reason);
  return result.part;
}

type View = { displayMode?: RevisionDisplayMode; revisionAuthorFilter?: RevisionAuthorFilter };
const lay = (
  part: OoxmlPart,
  view: View,
  cache?: ReturnType<typeof createSessionBreakCache<never>>
) =>
  layoutSemanticDocument(part, 0, {
    measurer,
    geometry: GEOMETRY,
    ...view,
    ...(cache ? { cache } : {}),
  });

const WORDS = ['service', 'level', 'credit', 'notice', 'period', 'report', 'measure', 'window'];
function clause(length: number, seed = 0): string {
  let text = '';
  for (let i = seed; text.length < length; i++) text += WORDS[i % WORDS.length] + ' ';
  return text.slice(0, length);
}

const run = (text: string, rPr = '') =>
  `<w:r>${rPr ? `<w:rPr>${rPr}</w:rPr>` : ''}<w:t xml:space="preserve">${text}</w:t></w:r>`;
const deletedRun = (text: string, rPr = '') =>
  `<w:r>${rPr ? `<w:rPr>${rPr}</w:rPr>` : ''}<w:delText xml:space="preserve">${text}</w:delText></w:r>`;
type Record = { id: number; author?: string; date?: string };
const record = ({ id, author = 'Reviewer A', date = '2020-01-01T00:00:00Z' }: Record) =>
  `w:id="${id}" w:author="${author}" w:date="${date}"`;
const del = (r: Record, runs: string) => `<w:del ${record(r)}>${runs}</w:del>`;
const ins = (r: Record, runs: string) => `<w:ins ${record(r)}>${runs}</w:ins>`;
const paragraph = (content: string, pPr = '<w:jc w:val="both"/>') =>
  `<w:p>${pPr ? `<w:pPr>${pPr}</w:pPr>` : ''}${content}</w:p>`;

const LEAD = clause(700);
const TAIL = clause(900, 3);
/** One clause with a mid-sentence replacement, as a review document has. */
function tracked(n: number, options: { author?: string; deleted?: string } = {}): string {
  const { author = n % 2 ? 'Reviewer A' : 'Reviewer B', deleted = 'not exceed 3 in a month' } =
    options;
  const date = `2020-01-${String((n % 28) + 1).padStart(2, '0')}T00:00:00Z`;
  return paragraph(
    run(LEAD) +
      del({ id: n * 2, author, date }, deletedRun(deleted)) +
      ins({ id: n * 2 + 1, author, date }, run('not exceed 4 in a month')) +
      run(TAIL)
  );
}

const VIEWS: readonly [string, View][] = [
  ['all markup', {}],
  ['proposed', { displayMode: 'proposed' }],
  ['original', { displayMode: 'original' }],
  // Simple Markup and No Markup lay out the proposed text as plain text.
  [
    'simple markup',
    { displayMode: 'proposed', revisionAuthorFilter: withPlainResolvedMarkup(undefined) },
  ],
  [
    'plain original',
    { displayMode: 'original', revisionAuthorFilter: withPlainResolvedMarkup(undefined) },
  ],
  [
    'all markup with settings',
    {
      revisionAuthorFilter: {
        hiddenAuthors: new Set<string>(),
        revisionMarkup: DEFAULT_REVISION_MARKUP,
        cacheKey: 'markup',
      },
    },
  ],
  [
    'all markup with caret deletions',
    {
      revisionAuthorFilter: {
        hiddenAuthors: new Set<string>(),
        revisionMarkup: resolveRevisionMarkup({ deletions: { mark: 'caret' } }),
        cacheKey: 'caret',
      },
    },
  ],
  [
    'all markup with bold insertions',
    {
      revisionAuthorFilter: {
        hiddenAuthors: new Set<string>(),
        revisionMarkup: resolveRevisionMarkup({ insertions: { mark: 'bold' } }),
        cacheKey: 'bold',
      },
    },
  ],
];

/** Lay out with a fresh surface cache. Compare all pages with an uncached layout. */
function measured(part: OoxmlPart, view: View): { count: number; layout: SemanticLayout } {
  const expected = lay(part, view);
  const log = measuredParagraphTestRecorder();
  try {
    const layout = lay(part, view, createSessionBreakCache<never>());
    // Full geometry, text, spans, ranges, records, deleted ranges and change sites.
    expect(layout.pages).toEqual(expected.pages);
    return { count: log.paragraphIds.length, layout };
  } finally {
    log.dispose();
  }
}

/** Each span names records of its own paragraph only. */
function expectOwnRecords(part: OoxmlPart, layout: SemanticLayout): void {
  const wrapperParent = new Map<string, string>();
  const body = part.root.children.find((child) => child.kind === 'body');
  if (!body || body.kind === 'textValue') throw new Error('no body');
  for (const p of body.children) {
    if (p.kind !== 'paragraph') continue;
    for (const child of p.children)
      if (child.kind === 'revisionInsert' || child.kind === 'revisionDelete')
        wrapperParent.set(child.id, p.id);
  }
  let checked = 0;
  for (const page of layout.pages)
    for (const fragment of page.fragments)
      for (const line of 'lines' in fragment ? fragment.lines : []) {
        for (const span of line.spans)
          for (const revision of [...(span.revisions ?? []), ...(span.changeSites ?? [])]) {
            expect(wrapperParent.get(revision.nodeId)).toBe(span.range.paragraphId);
            checked++;
          }
        for (const revision of line.changeSites ?? []) {
          expect(wrapperParent.get(revision.nodeId)).toBe(line.range.paragraphId);
          checked++;
        }
      }
  expect(checked).toBeGreaterThan(0);
}

describe('repeated tracked paragraphs', () => {
  for (const [name, view] of VIEWS) {
    test(`breaks repeated tracked clauses once in ${name}`, () => {
      const body = Array.from({ length: 6 }, (_, n) => tracked(n + 1) + paragraph(run('gap'))).join(
        ''
      );
      const part = load(body);
      const { count, layout } = measured(part, view);
      // One tracked clause and one short paragraph.
      expect(count).toBe(2);
      if (name === 'proposed' || name === 'original') return;
      expectOwnRecords(part, layout);
    });
  }

  test('whole changes and adjacent records keep their own IDs in each view', () => {
    const copies = Array.from({ length: 3 }, (_, n) => {
      const id = n * 4 + 1;
      return (
        paragraph(del({ id }, deletedRun(LEAD))) +
        paragraph(ins({ id: id + 1 }, run(TAIL))) +
        paragraph(del({ id: id + 2 }, deletedRun(LEAD)) + ins({ id: id + 3 }, run(TAIL)))
      );
    }).join('');
    for (const [, view] of VIEWS) {
      const part = load(copies + paragraph(run('gap')));
      const { count, layout } = measured(part, view);
      expect(count).toBe(4);
      expectOwnRecords(part, layout);
    }
  });

  test('measure hidden text, paragraph marks and run property changes separately', () => {
    // w:vanish (CT_OnOff, ECMA-376 Part 1 §17.3.2.41), a paragraph mark
    // w:ins (CT_TrackChange, §17.13.5.20), and a w:rPrChange in a run
    // (CT_RPrChange, §17.13.5.31) each need their own projection.
    const copies = Array.from({ length: 3 }, (_, n) => {
      const id = n * 3 + 1;
      const mark = '<w:rPr><w:ins ' + record({ id: 98 }) + '/></w:rPr>';
      const format = '<w:rPrChange ' + record({ id: 99 }) + '><w:rPr/></w:rPrChange>';
      return (
        paragraph(run(LEAD) + ins({ id }, run('hidden', '<w:vanish/>'))) +
        paragraph(run(LEAD) + ins({ id: id + 1 }, run('mark')), mark) +
        paragraph(run(LEAD) + ins({ id: id + 2 }, run('format', format)))
      );
    }).join('');
    for (const [, view] of VIEWS) {
      const { count } = measured(load(copies + paragraph(run('gap'))), view);
      // In original text, each inserted paragraph mark disappears and the
      // following paragraph joins this one. The three pairs become three paragraphs.
      expect(count).toBe(view.displayMode === 'original' ? 7 : 10);
    }
  });

  test('projects the records of each copy in simple markup change sites', () => {
    const view = VIEWS[3]![1];
    const part = load(tracked(1) + tracked(2) + tracked(3));
    const { count, layout } = measured(part, view);
    expect(count).toBe(1);
    expectOwnRecords(part, layout);
  });

  test('measures again for other text, kind, properties or record pattern', () => {
    const same = (n: number, a: string, b: string) =>
      paragraph(run(LEAD) + del({ id: n }, deletedRun(a)) + ins({ id: n + 1 }, run(b)) + run(TAIL));
    const part = load(
      tracked(1) +
        // The same pattern with other records: the only reuse.
        same(80, 'not exceed 3 in a month', 'not exceed 4 in a month') +
        // The two records share an id, unlike the other copies.
        paragraph(
          run(LEAD) +
            del({ id: 70 }, deletedRun('not exceed 3 in a month')) +
            ins({ id: 70 }, run('not exceed 4 in a month')) +
            run(TAIL)
        ) +
        tracked(2, { deleted: 'not exceed 5 in a month' }) +
        // Insertion and deletion in the other order.
        paragraph(
          run(LEAD) +
            ins({ id: 40 }, run('not exceed 4 in a month')) +
            del({ id: 41 }, deletedRun('not exceed 3 in a month')) +
            run(TAIL)
        ) +
        // Other run properties inside the record.
        paragraph(
          run(LEAD) +
            del({ id: 50 }, deletedRun('not exceed 3 in a month', '<w:b/>')) +
            ins({ id: 51 }, run('not exceed 4 in a month')) +
            run(TAIL)
        ) +
        // Other paragraph properties.
        paragraph(
          run(LEAD) +
            del({ id: 60 }, deletedRun('not exceed 3 in a month')) +
            ins({ id: 61 }, run('not exceed 4 in a month')) +
            run(TAIL),
          '<w:jc w:val="left"/>'
        ) +
        // Plain text with no record.
        paragraph(run(LEAD) + run('not exceed 4 in a month') + run(TAIL))
    );
    for (const [, view] of VIEWS.slice(0, 3)) expect(measured(part, view).count).toBe(7);
  });

  test('never reuses a break under a reviewer filter', () => {
    const part = load(tracked(1) + tracked(2) + tracked(3) + tracked(4));
    for (const displayMode of ['all-markup', 'proposed', 'original'] as const) {
      const hidden = revisionAuthorFilter(['Reviewer B']);
      expect(measured(part, { displayMode, revisionAuthorFilter: hidden }).count).toBe(4);
      const body = part.root.children.find((child) => child.kind === 'body');
      const first = body && body.kind !== 'textValue' ? body.children[0] : undefined;
      const site = first && first.kind !== 'textValue' ? first.children[2]! : undefined;
      const unlisted = withHiddenRevisionSites(undefined, {
        sites: new Set([site!.id]),
        paragraphs: new Map([[first!.id, site!.id]]),
        key: 'k',
      });
      expect(measured(part, { displayMode, revisionAuthorFilter: unlisted }).count).toBe(4);
    }
  });

  test('an edited copy breaks again and the other copies keep their own records', () => {
    const cache = createSessionBreakCache<never>();
    const before = load(tracked(1) + tracked(2) + tracked(3));
    expect(lay(before, {}, cache).pages).toEqual(lay(before, {}).pages);
    const after = load(
      tracked(1) + tracked(2, { deleted: 'not exceed 9 in a month' }) + tracked(3) + tracked(4)
    );
    const expected = lay(after, {});
    const log = measuredParagraphTestRecorder();
    try {
      const layout = lay(after, {}, cache);
      expect(layout.pages).toEqual(expected.pages);
      // A new parse gives new nodes and records. Only the edited copy breaks again.
      expect(log.paragraphIds).toHaveLength(1);
      expectOwnRecords(after, layout);
    } finally {
      log.dispose();
    }
  });

  test('another author or date on the same text keeps the reuse', () => {
    const part = load(
      tracked(1, { author: 'Reviewer A' }) +
        tracked(2, { author: 'Reviewer B' }) +
        tracked(3, { author: '' })
    );
    const { count, layout } = measured(part, {});
    expect(count).toBe(1);
    expectOwnRecords(part, layout);
  });
});

describe('tracked line projection', () => {
  const paragraphsOf = (part: OoxmlPart) => {
    const body = part.root.children.find((child) => child.kind === 'body') as OoxmlElement;
    return body.children.filter((child) => child.kind === 'paragraph') as OoxmlElement[];
  };
  const recordsOf = (p: OoxmlElement) =>
    p.children.flatMap((child) => {
      const record = revisionAttributionOf(child);
      return record ? [record] : [];
    });
  const span = (paragraphId: string, extra: Partial<StyleSpanRecord>) =>
    ({ range: { paragraphId, start: 0, end: 1 }, text: 'x', ...extra }) as StyleSpanRecord;
  const line = (spans: StyleSpanRecord[], extra: Partial<PendingLine> = {}) =>
    ({ spans, drawings: [], start: 0, end: 1, ...extra }) as unknown as PendingLine;

  test('carries its own records, shared as in a fresh break, and shares plain spans', () => {
    const [prior, content] = paragraphsOf(load(tracked(1) + tracked(2)));
    const [oldDel, oldIns] = recordsOf(prior!);
    const [newDel, newIns] = recordsOf(content!);
    const shared = [oldDel!];
    const source = [
      line([span(prior!.id, { revisions: shared }), span(prior!.id, { revisions: shared })], {
        changeSites: [oldDel!, oldIns!],
      }),
      line([
        span(prior!.id, { revisions: [oldIns!], changeSites: [oldIns!] }),
        Object.freeze(span(prior!.id, {})),
      ]),
    ];
    const result = projectTrackedLines(source, prior!, content!)!;
    expect(result).toHaveLength(2);
    const [first, second] = result;
    // Ranges keep the source paragraph. Placement names the placed paragraph.
    for (const item of [...first!.spans, ...second!.spans])
      expect(item.range.paragraphId).toBe(prior!.id);
    // A span without a record is the source span itself.
    expect(second!.spans[1]).toBe(source[1]!.spans[1]!);
    expect(first!.spans[0]).not.toBe(source[0]!.spans[0]!);
    expect(first!.spans[0]!.revisions).toEqual([newDel!]);
    // One list for one wrapper, one record object for one wrapper.
    expect(first!.spans[0]!.revisions).toBe(first!.spans[1]!.revisions);
    expect(first!.changeSites![0]).toBe(first!.spans[0]!.revisions![0]);
    expect(first!.changeSites).toEqual([newDel!, newIns!]);
    expect(second!.spans[0]!.changeSites).toEqual([newIns!]);
    expect(second!.spans[0]!.changeSites![0]).toBe(first!.changeSites![1]);
    // The source stays unchanged.
    expect(source[0]!.spans[0]!.range.paragraphId).toBe(prior!.id);
    expect(source[0]!.changeSites).toEqual([oldDel!, oldIns!]);
  });

  test('refuses a record of another node and a line with other node references', () => {
    const [prior, content, other] = paragraphsOf(load(tracked(1) + tracked(2) + tracked(3)));
    const [foreign] = recordsOf(other!);
    const [oldDel] = recordsOf(prior!);
    const project = (lines: PendingLine[]) => projectTrackedLines(lines, prior!, content!);
    expect(project([line([span(prior!.id, { revisions: [foreign!] })])])).toBeUndefined();
    expect(
      project([line([span(prior!.id, { revisions: [{ ...oldDel!, author: 'Someone else' }] })])])
    ).toBeUndefined();
    expect(project([line([span(prior!.id, { changeSites: [foreign!] })])])).toBeUndefined();
    expect(project([line([span(prior!.id, {})], { changeSites: [foreign!] })])).toBeUndefined();
    expect(project([line([span(prior!.id, {})], { anchorRevisions: [oldDel!] })])).toBeUndefined();
    expect(
      project([line([span(prior!.id, { link: { kind: 'internal' } as never })])])
    ).toBeUndefined();
    expect(project([line([span(prior!.id, { revisions: [oldDel!] })])])).toBeDefined();
  });

  test('labels only bounded paragraphs with records and ordinary runs', () => {
    const label = (body: string) =>
      trackedParagraphLabel(paragraphsOf(load(body))[0]!, undefined, 4096);
    expect(label(tracked(1))).toBeNumber();
    expect(label(tracked(1))).toBe(label(tracked(2)));
    expect(label(paragraph(run(LEAD) + run(TAIL)))).toBeUndefined();
    // A w:t inside a deletion, a w:delText inside an insertion.
    expect(label(paragraph(del({ id: 1 }, run('a'))))).toBeUndefined();
    expect(label(paragraph(ins({ id: 1 }, deletedRun('a'))))).toBeUndefined();
    // A nested record, a format record in the run properties, another attribute.
    expect(label(paragraph(ins({ id: 1 }, del({ id: 2 }, deletedRun('a')))))).toBeUndefined();
    expect(
      label(
        paragraph(
          ins({ id: 1 }, run('a', `<w:b/><w:rPrChange ${record({ id: 3 })}><w:rPr/></w:rPrChange>`))
        )
      )
    ).toBeUndefined();
    expect(
      label(paragraph(`<w:ins ${record({ id: 1 })} w:rsid="00AB">${run('a')}</w:ins>`))
    ).toBeUndefined();
    // A paragraph mark record in w:pPr.
    expect(
      label(paragraph(ins({ id: 1 }, run('a')), `<w:rPr><w:ins ${record({ id: 4 })}/></w:rPr>`))
    ).toBeUndefined();
    // Text above the bound.
    expect(
      trackedParagraphLabel(paragraphsOf(load(tracked(1)))[0]!, undefined, LEAD.length)
    ).toBeUndefined();
    // Too many records.
    expect(
      label(paragraph(Array.from({ length: 17 }, (_, i) => ins({ id: i }, run('a'))).join('')))
    ).toBeUndefined();
  });
});
