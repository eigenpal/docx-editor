// A footer that is one centered text frame with no vertical position (`w:framePr`, CT_FramePr,
// ECMA-376 Part 1 §17.3.1.11, `w:wrap="notBeside"`, ST_Wrap, §17.18.104) in compatibility mode 15.
// The frame starts at the top page margin, and the body of each page that shows the footer
// starts below it. Other frames, footers, and modes keep the footer band and the body start.

import { describe, expect, test } from 'bun:test';
import { serializeOoxmlPart } from '../../store/package/ooxml-tree.ts';
import { createFixedMeasurer } from '../fixed-measurer.ts';
import { layoutHeaderFooterStory } from '../hf-layout.ts';
import { createLayoutSession, layoutSemanticDocument } from '../semantic-layout.ts';
import type { PageFurniture, PageRecord, ParagraphFragmentRecord } from '../semantic-records.ts';
import { load } from './anchored-drawing-test-fixtures.ts';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
/** A line is 1.15 times its font size, and a 12pt character is 7.68pt wide. */
const measurer = createFixedMeasurer((7.68 * 11) / 12, 1.15 * 11);
const MARGIN = 72;
const FRAME = 'w:wrap="notBeside" w:hAnchor="text" w:xAlign="center"';
const size = (points: number) => `<w:rPr><w:sz w:val="${points * 2}"/></w:rPr>`;
const run = (text: string, points = 12) =>
  text ? `<w:r>${size(points)}<w:t>${text}</w:t></w:r>` : '';
const p = (text = '', points = 12, properties = '') =>
  `<w:p><w:pPr>${properties}${size(points)}</w:pPr>${run(text, points)}</w:p>`;
const framed = (text = '', points = 12, frame = FRAME, properties = '') =>
  p(text, points, `<w:framePr ${frame}/>${properties}`);
const PAGE = '<w:fldSimple w:instr=" PAGE "><w:r><w:t>1</w:t></w:r></w:fldSimple>';

interface Options {
  readonly mode?: number;
  readonly footerDistance?: number;
  /** The header's markup, or null for no header. */
  readonly header?: string | null;
  readonly marginTop?: number;
}

function story(root: 'hdr' | 'ftr', content: string, options: Options, variant = 'default') {
  const name = `/word/${root}-${variant}.xml`;
  const part = load(`<w:${root} xmlns:w="${W}">${content}</w:${root}>`, name);
  const before = serializeOoxmlPart(part);
  const laid = layoutHeaderFooterStory(
    part,
    612 - 2 * MARGIN,
    measurer,
    `footer-margin-frame:${variant}`,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    {
      pageNumber: 1,
      pageWidth: 612,
      pageHeight: 792,
      marginLeft: MARGIN,
      marginRight: MARGIN,
      marginTop: options.marginTop ?? MARGIN,
      marginBottom: MARGIN,
      storyDistance: root === 'hdr' ? MARGIN : (options.footerDistance ?? MARGIN),
    },
    undefined,
    { compatibilityMode: options.mode ?? 15 }
  );
  expect(serializeOoxmlPart(part)).toBe(before);
  return laid;
}

function furniture(
  footers: Readonly<Record<string, string>>,
  options: Options = {},
  flags: Partial<Pick<PageFurniture, 'titlePage' | 'evenAndOddHeaders'>> = {}
): PageFurniture {
  const header = options.header === undefined ? p('', 10) : options.header;
  const variants = Object.keys(footers);
  return {
    titlePage: false,
    evenAndOddHeaders: false,
    ...flags,
    headers: new Map(
      header === null
        ? []
        : variants.map((variant) => [variant, story('hdr', header, options, variant)])
    ) as PageFurniture['headers'],
    footers: new Map(
      variants.map((variant) => [variant, story('ftr', footers[variant]!, options, variant)])
    ) as PageFurniture['footers'],
  };
}

const document = (content: string) =>
  load(`<w:document xmlns:w="${W}"><w:body>${content}</w:body></w:document>`);

function lay(footer: string, options: Options = {}, content = p('Body') + p('Next')) {
  const marginTop = options.marginTop ?? MARGIN;
  return layoutSemanticDocument(document(content), 1, {
    measurer,
    geometry: {
      width: 612,
      height: 792,
      margin: { top: marginTop, right: MARGIN, bottom: MARGIN, left: MARGIN },
      headerDistance: MARGIN,
      footerDistance: options.footerDistance ?? MARGIN,
    },
    furniture: furniture({ default: footer }, options),
    compatibilityMode: options.mode ?? 15,
  }).pages[0]!;
}

const textOf = (fragment: ParagraphFragmentRecord) =>
  fragment.lines.flatMap((line) => line.spans.map((span) => span.text)).join('');
const paragraphs = (fragments: readonly { readonly kind: string }[] = []) =>
  fragments.filter((fragment) => fragment.kind === 'paragraph') as ParagraphFragmentRecord[];
/** The sheet y of the first body line. */
const bodyTop = (page: PageRecord) => {
  const first = paragraphs(page.fragments)[0]!;
  return page.contentBox.y - page.box.y + first.box.y + first.lines[0]!.box.y - first.box.y;
};
/** The first footer paragraph and the sheet position of its first line. */
function footerLine(page: PageRecord) {
  const fragment = paragraphs(page.footer!.fragments)[0]!;
  const line = fragment.lines[0]!;
  return {
    text: textOf(fragment),
    floats: fragment.outOfFlow === true,
    x: page.footer!.box.x - page.box.x + (line.spans[0]?.box.x ?? line.box.x),
    y: page.footer!.box.y - page.box.y + line.box.y,
  };
}

/** The body start that the header alone sets: 72 + 11.5. */
const BELOW_HEADER = 83.5;

describe('a centered footer frame with no vertical position', () => {
  for (const [name, frame] of [
    ['an omitted anchor', FRAME],
    ['a margin anchor', `${FRAME} w:vAnchor="margin"`],
  ] as const)
    for (const footerDistance of [72, 36])
      test(`an empty frame with ${name} starts the body below it at distance ${footerDistance}`, () => {
        const options = { footerDistance };
        expect(bodyTop(lay(framed('', 12, frame), options))).toBeCloseTo(85.8, 5);
        expect(bodyTop(lay(framed('', 12, frame), { ...options, header: null }))).toBeCloseTo(
          85.8,
          5
        );
        expect(bodyTop(lay(framed('', 16, frame), options))).toBeCloseTo(90.4, 5);
        // The header ends lower than an 8pt frame.
        expect(bodyTop(lay(framed('', 8, frame), options))).toBeCloseTo(BELOW_HEADER, 5);
      });

  for (const footerDistance of [72, 36])
    test(`text prints centered at the top margin at distance ${footerDistance}`, () => {
      const page = lay(framed('H0'), { footerDistance });
      const line = footerLine(page);
      expect(line.text).toBe('H0');
      expect(line.floats).toBe(true);
      expect(line.x).toBeCloseTo(298.32, 5);
      expect(line.y).toBeCloseTo(MARGIN, 5);
      expect(bodyTop(page)).toBeCloseTo(85.8, 5);
      // The frame takes no room at the bottom of the page.
      expect(page.contentBox.y - page.box.y + page.contentBox.height).toBeCloseTo(720, 5);
    });

  test('the frame takes no room in the footer story', () => {
    expect(story('ftr', framed('H0'), {}).flowHeight).toBe(0);
    expect(story('ftr', framed('H0'), { mode: 14 }).flowHeight).toBeCloseTo(13.8, 5);
  });
});

describe('footers that keep the footer band', () => {
  const H0 = framed('H0');
  const cases: readonly (readonly [string, string, Options?])[] = [
    ['compatibility mode 14', H0, { mode: 14 }],
    ['a page anchor', framed('H0', 12, `${FRAME} w:vAnchor="page"`)],
    ['a text anchor', framed('H0', 12, `${FRAME} w:vAnchor="text"`)],
    ['a frame that wraps text', framed('H0', 12, FRAME.replace('notBeside', 'around'))],
    ['a right-aligned frame', framed('H0', 12, FRAME.replace('center', 'right'))],
    ['a page-anchored column', framed('H0', 12, FRAME.replace('"text"', '"page"'))],
    ['a frame with an offset', framed('H0', 12, `${FRAME} w:y="20"`)],
    ['a frame with a vertical alignment', framed('H0', 12, `${FRAME} w:yAlign="top"`)],
    ['a frame with a width', framed('H0', 12, `${FRAME} w:w="2000"`)],
    ['a frame with a height', framed('H0', 12, `${FRAME} w:h="600" w:hRule="exact"`)],
    ['a frame with a distance', framed('H0', 12, `${FRAME} w:vSpace="100"`)],
    ['a frame with spacing', framed('H0', 12, FRAME, '<w:spacing w:before="120"/>')],
    ['a frame with an indent', framed('H0', 12, FRAME, '<w:ind w:left="720"/>')],
    ['no frame', p('H0')],
    ['a frame and a paragraph', H0 + p('Text')],
    ['two frames', H0 + framed('H1')],
    ['a page number', framed('').replace('</w:p>', `${PAGE}</w:p>`)],
    ['text wider than the column', framed('word '.repeat(30).trim())],
  ];
  for (const [name, footer, options] of cases)
    test(name, () => {
      const page = lay(footer, options);
      expect(bodyTop(page)).toBeCloseTo(BELOW_HEADER, 5);
      // The text still prints, near the bottom of the sheet.
      const text = paragraphs(page.footer!.fragments).map(textOf).join('');
      expect(text.length).toBeGreaterThan(0);
      expect(footerLine(page).y).toBeGreaterThan(400);
    });

  test('a header with the same frame', () => {
    const page = lay(p('Foot'), { header: framed('H0') });
    expect(footerLine(page).y).toBeGreaterThan(600);
    expect(bodyTop(page)).toBeCloseTo(
      bodyTop(lay(p('Foot'), { header: framed('H0'), mode: 14 })),
      5
    );
  });
});

describe('pages and sections', () => {
  const sect = (type = '') =>
    `<w:sectPr>${type ? `<w:type w:val="${type}"/>` : ''}<w:pgSz w:w="12240" w:h="15840"/>` +
    '<w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440" w:header="1440" w:footer="1440"/></w:sectPr>';
  const layout = (
    content: string | ReturnType<typeof document>,
    sectionFurniture: readonly PageFurniture[],
    session?: ReturnType<typeof createLayoutSession>
  ) =>
    layoutSemanticDocument(typeof content === 'string' ? document(content) : content, 1, {
      measurer,
      sectionFurniture,
      compatibilityMode: 15,
      ...(session ? { session } : {}),
    });
  const breaks = (count: number) =>
    Array.from({ length: count }, (_unused, index) =>
      p(`Page${index}`, 12, index ? '<w:pageBreakBefore/>' : '')
    ).join('');

  test('only the pages that show the footer start lower', () => {
    const first = furniture({ default: framed('H0'), first: p('First') }, {}, { titlePage: true });
    expect(layout(breaks(3) + sect(), [first]).pages.map(bodyTop)).toEqual([
      expect.closeTo(BELOW_HEADER, 5),
      expect.closeTo(85.8, 5),
      expect.closeTo(85.8, 5),
    ]);
    const even = furniture(
      { default: framed('H0'), even: p('Even') },
      {},
      { evenAndOddHeaders: true }
    );
    expect(layout(breaks(3) + sect(), [even]).pages.map(bodyTop)).toEqual([
      expect.closeTo(85.8, 5),
      expect.closeTo(BELOW_HEADER, 5),
      expect.closeTo(85.8, 5),
    ]);
  });

  test('a continuous section keeps the start of the page it continues', () => {
    const stories = furniture({ default: framed('H0') });
    const content =
      `<w:p><w:pPr>${sect()}${size(12)}</w:pPr>${run('One')}</w:p>` +
      p('Two') +
      p('Three', 12, '<w:pageBreakBefore/>') +
      sect('continuous');
    const { pages } = layout(content, [stories, stories]);
    expect(pages.map(bodyTop)).toEqual([expect.closeTo(85.8, 5), expect.closeTo(85.8, 5)]);
    expect(pages.map((page) => footerLine(page).y)).toEqual([
      expect.closeTo(MARGIN, 5),
      expect.closeTo(MARGIN, 5),
    ]);
    const texts = pages.map((page) => paragraphs(page.fragments).map(textOf));
    expect(texts).toEqual([['One', 'Two'], ['Three']]);
  });

  test('an incremental pass follows a change of the frame height', () => {
    for (const content of [
      breaks(2) + sect(),
      `<w:p><w:pPr>${sect()}${size(12)}</w:pPr>${run('One')}</w:p>` + p('Two') + sect(),
    ]) {
      const session = createLayoutSession();
      // One part for every pass, so that only the footer changes between them.
      const part = document(content);
      const sections = content.split('<w:sectPr>').length - 1;
      const pass = (points: number) => {
        const stories = furniture({ default: framed('', points) });
        return layout(part, Array(sections).fill(stories), session).pages.map(bodyTop);
      };
      for (const [points, top] of [
        [12, 85.8],
        [16, 90.4],
        [8, BELOW_HEADER],
        [12, 85.8],
      ] as const)
        expect(pass(points)).toEqual([expect.closeTo(top, 5), expect.closeTo(top, 5)]);
    }
  });
});
