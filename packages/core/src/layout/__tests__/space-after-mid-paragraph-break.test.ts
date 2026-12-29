// The space after a paragraph that holds a manual break (`w:br`, CT_Br, ECMA-376 Part 1,
// 17.3.3.1). A line after the break is adjacent to the next paragraph, so the two share the
// larger gap (`w:spacing`, CT_Spacing, ECMA-376 Part 1, 17.3.1.33). The empty mark after a closing
// column break takes such a line. After a closing page break it normally takes none, so nothing
// is shared.

import { expect, test } from 'bun:test';
import { readOoxmlPart } from '../../store/package/ooxml-tree';
import {
  createFixedMeasurer,
  createLayoutSession,
  layoutSemanticDocument,
} from '../semantic-layout';
import { buildStyleCascadeTable } from '../style-cascade';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const measurer = createFixedMeasurer(6, 14);
type Options = NonNullable<Parameters<typeof layoutSemanticDocument>[2]>;
type Layout = ReturnType<typeof layoutSemanticDocument>;

const PAGE = '<w:br w:type="page"/>';
const COLUMN = '<w:br w:type="column"/>';

function section(columns = 1, type = 'nextPage'): string {
  return `<w:sectPr><w:type w:val="${type}"/><w:pgSz w:w="6000" w:h="4000"/><w:pgMar w:top="200" w:bottom="200" w:left="200" w:right="200" w:header="0" w:footer="0"/><w:cols w:num="${columns}" w:space="200"/></w:sectPr>`;
}

/** One paragraph of exact 20pt lines; `before` and `after` are points. */
function paragraph(content: string, before = 0, after = 0, extra = ''): string {
  return `<w:p><w:pPr><w:spacing w:before="${before * 20}" w:after="${after * 20}" w:line="400" w:lineRule="exact"/>${extra}</w:pPr><w:r>${content}</w:r></w:p>`;
}

const text = (value: string) => `<w:t>${value}</w:t>`;

function read(xml: string, name: string) {
  const result = readOoxmlPart(xml, { name, contentType: 'application/xml' });
  if (!result.ok) throw Error(result.reason);
  return result.part;
}

function lay(body: string, options: Partial<Options> = {}, revision = 1): Layout {
  const xml = `<w:document xmlns:w="${W}"><w:body>${body}</w:body></w:document>`;
  return layoutSemanticDocument(read(xml, '/word/document.xml'), revision, {
    measurer,
    ...options,
  });
}

function cascade(compat: string) {
  const xml = `<w:settings xmlns:w="${W}"><w:compat>${compat}</w:compat></w:settings>`;
  return buildStyleCascadeTable(null, undefined, read(xml, '/word/settings.xml').root);
}

/** The only fragment that holds exactly `value`. */
function at(layout: Layout, value: string) {
  const rows = layout.pages.flatMap((page, pageIndex) =>
    page.fragments.flatMap((fragment) => {
      if (fragment.kind !== 'paragraph') return [];
      const held = fragment.lines.flatMap((line) => line.spans.map((span) => span.text)).join('');
      return held === value ? [{ pageIndex, fragment, box: fragment.lines[0]!.box }] : [];
    })
  );
  expect(rows).toHaveLength(1);
  return rows[0]!;
}

/** The distance from the bottom of the `upper` line to the top of the `lower` line. */
function gapBetween(layout: Layout, upper: string, lower: string): number {
  const above = at(layout, upper);
  const below = at(layout, lower);
  expect(below.pageIndex).toBe(above.pageIndex);
  expect(below.box.x).toBeCloseTo(above.box.x, 8);
  return below.box.y - (above.box.y + above.box.height);
}

const GAPS = [
  { after: 1, before: 1, applied: 0 },
  { after: 5, before: 13, applied: 8 },
  { after: 13, before: 5, applied: 0 },
];

test.each(GAPS)(
  'text after a page break shares one gap with the next paragraph: after $after, before $before',
  ({ after, before, applied }) => {
    const body =
      paragraph(text('HEAD') + PAGE + text('MORE'), 0, after) + paragraph(text('NEXT'), before);
    for (const compatibilityMode of [11, 14, 15]) {
      const current = lay(body + section(), { compatibilityMode });
      expect(at(current, 'MORE').pageIndex).toBe(1);
      expect(at(current, 'MORE').box.y).toBe(0);
      expect(at(current, 'MORE').fragment.spacing.after).toBe(after);
      expect(at(current, 'NEXT').fragment.spacing.before).toBe(applied);
      expect(gapBetween(current, 'MORE', 'NEXT')).toBeCloseTo(Math.max(after, before), 8);
    }
  }
);

test.each(GAPS)(
  'text after a column break shares one gap with the next paragraph: after $after, before $before',
  ({ after, before, applied }) => {
    const body =
      paragraph(text('HEAD') + COLUMN + text('MORE'), 0, after) + paragraph(text('NEXT'), before);
    for (const compatibilityMode of [11, 14, 15]) {
      const current = lay(body + section(2, 'continuous'), { compatibilityMode, flowStartY: 50 });
      expect(at(current, 'MORE').pageIndex).toBe(0);
      expect(at(current, 'MORE').box.x).toBeGreaterThan(0);
      expect(at(current, 'NEXT').fragment.spacing.before).toBe(applied);
      expect(gapBetween(current, 'MORE', 'NEXT')).toBeCloseTo(Math.max(after, before), 8);
    }
  }
);

test('text after a break that continues on another page still shares its gap', () => {
  // A page holds nine lines, so the eleven lines after the break end on the third page.
  const lines = Array.from({ length: 11 }, (_, index) => text(`L${index}`)).join('<w:br/>');
  const body = paragraph(text('HEAD') + PAGE + lines, 0, 5) + paragraph(text('NEXT'), 13);
  const next = at(lay(body + section()), 'NEXT');
  expect(next.pageIndex).toBe(2);
  expect(next.fragment.spacing.before).toBe(8);
  expect(next.box.y).toBeCloseTo(53, 8);
});

test.each([
  ['one page break', PAGE],
  ['two page breaks', PAGE + PAGE],
])('a paragraph that ends with %s shares no gap', (_name, breaks) => {
  for (const compatibilityMode of [11, 14, 15]) {
    const next = (after: number) => {
      const body = paragraph(text('HEAD') + breaks, 0, after) + paragraph(text('NEXT'), 13);
      return at(lay(body + section(), { compatibilityMode }), 'NEXT');
    };
    // The space after stays with the text before the break: it changes nothing on this page.
    expect(next(5).pageIndex).toBe(next(0).pageIndex);
    expect(next(5).fragment.spacing.before).toBe(next(0).fragment.spacing.before);
    expect(next(5).box.y).toBe(next(0).box.y);
  }
});

test('the empty mark after a closing column break takes a line and shares its gap', () => {
  const body = paragraph(text('HEAD') + COLUMN, 0, 5) + paragraph(text('NEXT'), 13);
  const current = lay(body + section(2, 'continuous'), { flowStartY: 50 });
  const head = current.pages[0]!.fragments[0]!;
  if (head.kind !== 'paragraph') throw Error('expected a paragraph fragment');
  expect(head.lines[0]!.spans[0]!.text).toBe('HEAD');
  expect(head.spacing.after).toBe(0);

  // The mark is the second fragment of the same paragraph: one 20pt line without text.
  const mark = at(current, '');
  expect(mark.pageIndex).toBe(0);
  expect(mark.fragment.paragraphId).toBe(head.paragraphId);
  expect(mark.fragment.fragmentIndex).toBe(1);
  expect(mark.fragment.range).toEqual({ paragraphId: head.paragraphId, start: 5, end: 5 });
  expect(mark.fragment.lines).toHaveLength(1);
  expect(mark.fragment.lines[0]!.spans).toHaveLength(0);
  expect(mark.box.x).toBeCloseTo(145, 8);
  expect(mark.box.y).toBeCloseTo(50, 8);
  expect(mark.box.height).toBeCloseTo(20, 8);
  expect(mark.fragment.spacing.after).toBe(5);

  // The mark contributes 5pt and the next paragraph adds 8pt, so the shared gap is 13pt.
  const next = at(current, 'NEXT');
  expect(next.fragment.spacing.before).toBe(8);
  expect(next.box.y).toBeCloseTo(83, 8);
  expect(gapBetween(current, '', 'NEXT')).toBeCloseTo(13, 8);
});

test.each([
  ['adjacent page breaks after text', text('HEAD') + PAGE + PAGE],
  ['a leading page break', PAGE],
  ['adjacent leading page breaks', PAGE + PAGE],
])('text after %s shares one gap with the next paragraph', (_name, opening) => {
  for (const compatibilityMode of [11, 14, 15]) {
    const body = paragraph(opening + text('MORE'), 0, 5) + paragraph(text('NEXT'), 13);
    const current = lay(body + section(), { compatibilityMode });
    expect(at(current, 'NEXT').fragment.spacing.before).toBe(8);
    expect(gapBetween(current, 'MORE', 'NEXT')).toBeCloseTo(13, 8);
  }
});

test('a text frame between the two paragraphs keeps their shared gap', () => {
  // `w:framePr` (CT_FramePr, ECMA-376 Part 1, 17.3.1.11) takes the frame out of the flow.
  const frame = '<w:framePr w:x="0" w:y="0" w:w="1000" w:hAnchor="text" w:vAnchor="text"/>';
  const body =
    paragraph(text('HEAD') + PAGE + text('MORE'), 0, 5) +
    paragraph(text('FRAME'), 0, 0, frame) +
    paragraph(text('NEXT'), 13);
  const current = lay(body + section());
  expect(at(current, 'FRAME').fragment.outOfFlow).toBe(true);
  expect(at(current, 'NEXT').fragment.spacing.before).toBe(8);
});

test('additive paragraph spacing still adds both gaps after a break', () => {
  const styleCascade = cascade('<w:doNotUseHTMLParagraphAutoSpacing/>');
  const body = paragraph(text('HEAD') + PAGE + text('MORE'), 0, 5) + paragraph(text('NEXT'), 13);
  const current = lay(body + section(), { styleCascade });
  expect(at(current, 'NEXT').fragment.spacing.before).toBe(13);
  expect(gapBetween(current, 'MORE', 'NEXT')).toBeCloseTo(18, 8);
});

test('a paragraph mark that moves to the next page shares its gap there', () => {
  // With this setting the mark takes a line after the break, so the paragraph ends on that page.
  // The expected gap follows from the spacing rule. It is not a measurement.
  const styleCascade = cascade('<w:splitPgBreakAndParaMark/>');
  const body = paragraph(text('HEAD') + PAGE, 0, 5) + paragraph(text('NEXT'), 13);
  const next = at(lay(body + section(), { styleCascade }), 'NEXT');
  expect(next.pageIndex).toBe(1);
  expect(next.fragment.spacing.before).toBe(8);
});

test('edits around the break agree between warm and cold layout', () => {
  const session = createLayoutSession();
  const edits: { content: string; after: number; before: number; applied?: number }[] = [
    { content: text('HEAD') + PAGE + text('MORE'), after: 5, before: 13, applied: 8 },
    { content: text('HEAD') + PAGE + text('MORE'), after: 9, before: 13, applied: 4 },
    { content: text('HEAD') + PAGE + text('MORE'), after: 9, before: 3, applied: 0 },
    { content: text('HEAD') + PAGE + text('MORE TEXT'), after: 9, before: 13, applied: 4 },
    // The text after the break goes away, then the break does.
    { content: text('HEAD') + PAGE, after: 9, before: 13 },
    { content: text('HEAD'), after: 9, before: 13, applied: 4 },
    { content: text('HEAD') + PAGE + text('MORE'), after: 5, before: 13, applied: 8 },
  ];
  for (const [index, { content, after, before, applied }] of edits.entries()) {
    const body = paragraph(content, 0, after) + paragraph(text('NEXT'), before) + section();
    const warm = lay(body, { session }, index + 1);
    expect(warm.pages).toEqual(lay(body, {}, index + 1).pages);
    if (applied !== undefined) expect(at(warm, 'NEXT').fragment.spacing.before).toBe(applied);
  }
});
