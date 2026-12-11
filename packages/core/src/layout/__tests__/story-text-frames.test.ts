import { expect, test } from 'bun:test';
import { readOoxmlPart, WML_NAMESPACE_URI } from '../../store/package/ooxml-tree.ts';
import { createFixedMeasurer } from '../fixed-measurer.ts';
import { layoutHeaderFooterStory, type HeaderFooterPageContext } from '../hf-layout.ts';
import { hitTestFragments } from '../semantic-hit-test.ts';
import { caretStopsForBlocks } from '../semantic-interaction.ts';
import type { ParagraphFragmentRecord, SemanticLayout } from '../semantic-records.ts';

const measurer = createFixedMeasurer(5, 12);
const page: HeaderFooterPageContext = {
  pageNumber: 1,
  pageWidth: 600,
  pageHeight: 800,
  marginLeft: 70,
  marginRight: 70,
  marginTop: 72,
  marginBottom: 72,
  storyDistance: 30,
};
const text = (value: string, props = '') =>
  `<w:p><w:pPr>${props}</w:pPr><w:r><w:t>${value}</w:t></w:r></w:p>`;
const frame = (extra = '') =>
  `<w:framePr w:w="4000" w:h="1000" w:x="6400" w:y="960" w:hAnchor="page" w:vAnchor="text" ${extra}/>`;

function lay(content: string, root = 'hdr') {
  const read = readOoxmlPart(`<w:${root} xmlns:w="${WML_NAMESPACE_URI}">${content}</w:${root}>`, {
    name: `/word/${root === 'hdr' ? 'header1' : 'footer1'}.xml`,
    contentType: 'app/xml',
  });
  if (!read.ok) throw new Error(read.reason);
  const story = layoutHeaderFooterStory(
    read.part,
    460,
    measurer,
    'story-text-frames-test',
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    'proposed',
    undefined,
    undefined,
    undefined,
    page
  );
  return { story, paragraphs: story.fragments as readonly ParagraphFragmentRecord[] };
}

test('a text-anchored story frame sits at its offset from the next block and takes no story room', () => {
  for (const root of ['hdr', 'ftr']) {
    const plain = lay(text('ANCHOR'), root);
    const { story, paragraphs } = lay(text('FRAME', frame()) + text('ANCHOR'), root);
    const [framed, anchor] = paragraphs;
    expect(framed!.outOfFlow).toBe(true);
    // Page x 320 is 250 from the left margin; the frame top is 48 below the anchor's top.
    expect(framed!.box.x).toBe(250);
    expect(framed!.box.y).toBe(anchor!.box.y + 48);
    expect(anchor!.box.y).toBe(0);
    expect(story.flowHeight).toBe(plain.story.flowHeight);
  }
});

test('a press on a fixed story frame reaches the frame, and a press on the story text its text', () => {
  // The frame starts on the anchor's line, right of the anchor's text.
  const { story, paragraphs } = lay(
    text('FRAME', frame().replace('w:y="960"', 'w:y="0"')) + text('ANCHOR')
  );
  const [framed, anchor] = paragraphs;
  expect(framed!.outOfFlow).toBe(true);
  const model = {
    revision: 0,
    pages: [
      {
        index: 0,
        box: { x: 0, y: 0, width: 600, height: 800 },
        contentBox: { x: 70, y: 72, width: 460, height: 656 },
        fragments: [],
        header: {
          kind: 'header',
          variant: 'default',
          partName: story.partName,
          part: story.part,
          box: { x: 70, y: 30, width: 460, height: story.flowHeight },
          fragments: paragraphs,
        },
      },
    ],
  } as unknown as SemanticLayout;
  const at = (x: number) =>
    hitTestFragments(model, 0, paragraphs, { x, y: 3 })?.position.paragraphId;
  // On the frame's text, and on the blank part of the frame, where the anchor paints nothing.
  expect(at(framed!.box.x + 4)).toBe(framed!.paragraphId);
  expect(at(framed!.box.x + framed!.box.width - 4)).toBe(framed!.paragraphId);
  expect(at(4)).toBe(anchor!.paragraphId);
  expect(at(framed!.box.x - 4)).toBe(anchor!.paragraphId);
});

test('a negative offset raises a footer frame above its anchor', () => {
  const { paragraphs } = lay(
    text('ANCHOR') + text('FRAME', frame().replace('w:y="960"', 'w:y="-1800"')) + text('LAST'),
    'ftr'
  );
  const last = paragraphs.find((paragraph) => paragraph.lines[0]?.spans[0]?.text === 'LAST')!;
  const framed = paragraphs.find((paragraph) => paragraph.outOfFlow)!;
  expect(framed.box.y).toBe(last.box.y - 90);
});

test('an exact story frame clips to its authored box', () => {
  const { paragraphs } = lay(text('FRAME', frame('w:hRule="exact"')) + text('ANCHOR'));
  expect(paragraphs[0]!.clipToBox).toBe(true);
  expect(paragraphs[0]!.box).toEqual({ x: 250, y: 48, width: 200, height: 50 });
});

test('story frames that would meet the story text, or lack a fixed geometry, stay in flow', () => {
  for (const content of [
    // The frame band crosses the anchor's own text.
    text('FRAME', frame().replace('w:x="6400"', 'w:x="1400"').replace('w:y="960"', 'w:y="0"')) +
      text('ANCHOR'),
    text('FRAME', frame('w:xAlign="right"')) + text('ANCHOR'),
  ]) {
    const { paragraphs } = lay(content);
    expect(paragraphs.some((paragraph) => paragraph.outOfFlow)).toBe(false);
  }
});

const pageField = (instruction: string, cached: string) =>
  `<w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText xml:space="preserve"> ${instruction} </w:instrText></w:r><w:r><w:fldChar w:fldCharType="separate"/></w:r><w:r><w:t>${cached}</w:t></w:r><w:r><w:fldChar w:fldCharType="end"/></w:r>`;
const framed = (framePr: string, runs: string) => `<w:p><w:pPr>${framePr}</w:pPr>${runs}</w:p>`;
const onPage = (story: ReturnType<typeof lay>['story'], pageNumber: number) =>
  story.withPageContext({ ...page, pageNumber, pageCount: 200, sectionPageCount: 200 })
    .fragments as readonly ParagraphFragmentRecord[];
const textOf = (paragraph: ParagraphFragmentRecord) =>
  paragraph.lines.map((line) => line.spans.map((span) => span.text).join('')).join('');
const inkRight = (paragraph: ParagraphFragmentRecord) =>
  Math.max(...paragraph.lines[0]!.spans.map((span) => span.box.x + span.box.width));

test('a page-anchored page-number frame that wraps nothing sits beside the footer text', () => {
  const framePr =
    '<w:framePr w:w="1940" w:wrap="none" w:vAnchor="text" w:hAnchor="page" w:x="9400" w:y="128"/><w:jc w:val="right"/>';
  const runs =
    `<w:r><w:t xml:space="preserve">Page </w:t></w:r>${pageField('PAGE', '1')}` +
    `<w:r><w:t xml:space="preserve"> of </w:t></w:r>${pageField('NUMPAGES', '1')}`;
  const plain = lay(text('ANCHOR'), 'ftr');
  const { story } = lay(framed(framePr, runs) + text('ANCHOR'), 'ftr');
  expect(story.flowHeight).toBe(plain.story.flowHeight);
  for (const pageNumber of [1, 12]) {
    const [number, anchor] = onPage(story, pageNumber);
    expect(number!.outOfFlow).toBe(true);
    expect(textOf(number!)).toBe(`Page ${pageNumber} of 200`);
    // Page x 470 is 400 from the left margin; the frame top is 6.4 below the anchor's top.
    expect(number!.box.x).toBe(400);
    expect(number!.box.y).toBeCloseTo(anchor!.box.y + 6.4, 6);
    // Right-aligned text ends at the frame's 97 pt width.
    expect(inkRight(number!)).toBeCloseTo(497, 6);
    expect(anchor!.box.y).toBe(0);
  }
});

test('a right-aligned page number without a width keeps its right edge on every page', () => {
  // A frame that wraps text places the same way when it stays clear of that text.
  for (const wrap of ['none', 'around', 'auto']) {
    const framePr = `<w:framePr w:wrap="${wrap}" w:vAnchor="text" w:hAnchor="margin" w:xAlign="right" w:y="1"/>`;
    expectRightNumber(framed(framePr, pageField('PAGE', '1')));
  }
});

function expectRightNumber(number: string): void {
  const gallery =
    '<w:sdtPr><w:docPartObj><w:docPartGallery w:val="Page Numbers (Bottom of Page)"/></w:docPartObj></w:sdtPr>';
  const plain = lay(text('Version 9'), 'ftr');
  for (const content of [
    number + text('Version 9'),
    `<w:sdt>${gallery}<w:sdtContent>${number}${text('Version 9')}</w:sdtContent></w:sdt>`,
  ]) {
    const { story } = lay(content, 'ftr');
    expect(story.flowHeight).toBe(plain.story.flowHeight);
    for (const pageNumber of [1, 12, 123]) {
      const [digits, anchor] = onPage(story, pageNumber);
      expect(digits!.outOfFlow).toBe(true);
      expect(textOf(digits!)).toBe(String(pageNumber));
      // The frame shrinks to its digits and keeps its right edge on the right margin.
      const ink = digits!.lines[0]!.spans.reduce((sum, span) => sum + span.box.width, 0);
      expect(ink).toBeGreaterThan(0);
      expect(digits!.box.width).toBeCloseTo(ink, 6);
      expect(digits!.box.x + digits!.box.width).toBeCloseTo(460, 6);
      expect(inkRight(digits!)).toBeCloseTo(460, 6);
      expect(textOf(anchor!)).toBe('Version 9');
      expect(anchor!.box.y).toBe(0);
    }
  }
}

test('a frame that wraps text sizes itself to any one line of inline content', () => {
  const framePr = (align: string) =>
    `<w:framePr w:wrap="around" w:vAnchor="text" w:hAnchor="margin" w:xAlign="${align}" w:y="1"/>`;
  const words = (value: string) => `<w:r><w:t xml:space="preserve">${value}</w:t></w:r>`;
  // Each line with what it shows on page 12 of 200. The cached results are what a section
  // with roman, letter or dashed numbering stores.
  const lines: [string, string][] = [
    [pageField('PAGE', 'iv'), '12'],
    [pageField('PAGE', '- 4 -'), '12'],
    [pageField('NUMPAGES', '9'), '200'],
    [
      words('Page ') + pageField('PAGE', '4') + words(' of ') + pageField('NUMPAGES', '9'),
      'Page 12 of 200',
    ],
    [pageField('PAGE', '4') + words(' / ') + pageField('SECTIONPAGES', '9'), '12 / 200'],
    [words('Draft'), 'Draft'],
    [pageField('AUTHOR', 'Editor') + words(' ') + pageField('PAGE', '4'), 'Editor 12'],
  ];
  for (const root of ['hdr', 'ftr'])
    for (const [line, shown] of lines) {
      // A lead paragraph keeps the header frame out of the lane for a frame that opens a header.
      const lead = text('LEAD');
      const plain = lay(lead + text(''), root);
      for (const [align, edge] of [
        ['center', 230],
        ['right', 460],
      ] as const) {
        const { story } = lay(lead + framed(framePr(align), line) + text(''), root);
        expect(story.flowHeight).toBe(plain.story.flowHeight);
        const [first, number, anchor] = onPage(story, 12);
        expect(textOf(number!)).toBe(shown);
        expect(number!.outOfFlow).toBe(true);
        // The frame is as wide as its line: every character has the lead's advance.
        const advance = inkRight(first!) / 'LEAD'.length;
        expect(number!.box.width).toBeCloseTo(shown.length * advance, 6);
        const middle = number!.box.x + number!.box.width / 2;
        expect(align === 'center' ? middle : inkRight(number!)).toBeCloseTo(edge, 6);
        // The frame starts 1 twip below the top of the paragraph after it.
        expect(number!.box.y).toBeCloseTo(anchor!.box.y + 0.05, 6);
        expect(anchor!.box.y).toBe(first!.box.y + first!.box.height);
      }
    }
});

test('a number in letters keeps room for a longer number beside right-aligned text', () => {
  const framePr =
    '<w:framePr w:wrap="around" w:vAnchor="text" w:hAnchor="margin" w:xAlign="right" w:y="1"/>';
  const number = framed(framePr, pageField('PAGE', 'i'));
  const beside = (right: number) =>
    lay(number + text('Version 9', `<w:jc w:val="right"/><w:ind w:right="${right}"/>`), 'ftr');
  // One letter is shown, so the frame keeps room for four more: text 10 pt from the margin is
  // inside that room, and text 40 pt from it is clear.
  expect(beside(200).paragraphs.some((paragraph) => paragraph.outOfFlow)).toBe(false);
  expect(beside(800).paragraphs[0]!.outOfFlow).toBe(true);
  // Text alone never grows, so it only has to clear the line it shows.
  const draft = framed(framePr, '<w:r><w:t>Draft</w:t></w:r>');
  const fixed = lay(
    draft + text('Version 9', '<w:jc w:val="right"/><w:ind w:right="600"/>'),
    'ftr'
  );
  expect(fixed.paragraphs[0]!.outOfFlow).toBe(true);
});

test('each page field keeps its own room, and a line near the story width keeps one height', () => {
  const framePr =
    '<w:framePr w:wrap="around" w:vAnchor="text" w:hAnchor="margin" w:xAlign="right" w:y="1"/>';
  const words = (value: string) => `<w:r><w:t xml:space="preserve">${value}</w:t></w:r>`;
  // Two fields of the same kind show "1 - 1" and can each reach five digits: eight more
  // characters, about 36 pt. Text 50 pt from the margin is inside that room; 65 pt is clear.
  const range = framed(framePr, pageField('PAGE', '1') + words(' - ') + pageField('PAGE', '1'));
  const beside = (right: number) =>
    lay(range + text('Version 9', `<w:jc w:val="right"/><w:ind w:right="${right}"/>`), 'ftr');
  expect(beside(1000).paragraphs.some((paragraph) => paragraph.outOfFlow)).toBe(false);
  expect(beside(1300).paragraphs[0]!.outOfFlow).toBe(true);
  // A line that ends just short of the story width has nothing beside it to meet. It is
  // placed, and a longer number never sends it back to the flow: the story keeps one height.
  const wide = framed(framePr, words('x'.repeat(98) + ' ') + pageField('PAGE', '1'));
  const { story, paragraphs } = lay(wide + text(''), 'ftr');
  expect(paragraphs[0]!.outOfFlow).toBe(true);
  for (const pageNumber of [1, 10, 100, 10000]) {
    const projected = story.withPageContext({
      ...page,
      pageNumber,
      pageCount: 20000,
      sectionPageCount: 20000,
    });
    const [number] = projected.fragments as readonly ParagraphFragmentRecord[];
    expect(number!.outOfFlow).toBe(true);
    expect(number!.lines).toHaveLength(1);
    expect(inkRight(number!)).toBeCloseTo(460, 6);
    expect(projected.flowHeight).toBe(story.flowHeight);
  }
});

test('an admitted frame stays one line and out of the flow when a later page makes it very long', () => {
  const framePr =
    '<w:framePr w:wrap="around" w:vAnchor="text" w:hAnchor="margin" w:xAlign="right" w:y="1"/>';
  // 88 characters, a space and `a` fit the story with room for a longer number. A number in
  // letters repeats its letter: page 780 shows thirty of them, more than the story holds.
  const line = `<w:r><w:t xml:space="preserve">${'x'.repeat(88)} </w:t></w:r>${pageField('PAGE', 'a')}`;
  const { story } = lay(framed(framePr, line) + text(''), 'ftr');
  expect((story.fragments[0] as ParagraphFragmentRecord).outOfFlow).toBe(true);
  for (const pageNumber of [1, 26, 27, 260, 780]) {
    const projected = story.withPageContext({
      ...page,
      pageNumber,
      pageCount: 800,
      sectionPageCount: 800,
      format: 'lowerLetter',
    });
    const [number, anchor] = projected.fragments as readonly ParagraphFragmentRecord[];
    expect(number!.outOfFlow).toBe(true);
    expect(number!.lines).toHaveLength(1);
    expect(anchor!.box.y).toBe(0);
    // The story height is the same on every page, and the frame keeps its right edge.
    expect(projected.flowHeight).toBe(story.flowHeight);
    expect(inkRight(number!)).toBeCloseTo(460, 6);
  }
  const last = story.withPageContext({
    ...page,
    pageNumber: 780,
    pageCount: 800,
    sectionPageCount: 800,
    format: 'lowerLetter',
  }).fragments[0] as ParagraphFragmentRecord;
  expect(textOf(last).endsWith(' ' + 'z'.repeat(30))).toBe(true);
});

test('only page fields keep room: another field shows the same result on every page', () => {
  const framePr =
    '<w:framePr w:wrap="around" w:vAnchor="text" w:hAnchor="margin" w:xAlign="right" w:y="1"/>';
  const beside = (line: string, right: number) =>
    lay(
      framed(framePr, line) + text('Version 9', `<w:jc w:val="right"/><w:ind w:right="${right}"/>`),
      'ftr'
    ).paragraphs;
  // "2026" never grows, so text that ends 5 pt before it is clear of the frame.
  const year = pageField('DATE \\@ "yyyy"', '2026');
  expect(beside(year, 500)[0]!.outOfFlow).toBe(true);
  // Beside a page number, the digits of the year do not count as the number's own: the page
  // number keeps room for five digits. Text 10 pt before the frame is inside that room.
  const dated = year + '<w:r><w:t xml:space="preserve"> / </w:t></w:r>' + pageField('PAGE', '1');
  expect(beside(dated, 1000).some((paragraph) => paragraph.outOfFlow)).toBe(false);
  expect(beside(dated, 1700)[0]!.outOfFlow).toBe(true);
});

test('a self-sized frame at an explicit position starts there and is as wide as its line', () => {
  for (const root of ['hdr', 'ftr']) {
    const placed = frame().replace(' w:w="4000"', '').replace('w:y="960"', 'w:y="100"');
    const { paragraphs } = lay(text('LEAD') + text('FRAME', placed) + text('ANCHOR'), root);
    const [, framedText, anchor] = paragraphs;
    expect(framedText!.outOfFlow).toBe(true);
    // Page x 320 is 250 from the left margin; the frame top is 5 below the anchor's top.
    expect(framedText!.box.x).toBe(250);
    expect(framedText!.box.width).toBeCloseTo(inkRight(framedText!) - 250, 6);
    expect(framedText!.box.y).toBe(anchor!.box.y + 5);
  }
});

test('tracked changes in a self-sized frame do not send it back to the flow', () => {
  const framePr =
    '<w:framePr w:wrap="around" w:vAnchor="text" w:hAnchor="margin" w:xAlign="right" w:y="1"/>';
  const change = 'w:id="1" w:author="Reviewer" w:date="2026-01-01T00:00:00Z"';
  const line =
    `<w:ins ${change}><w:r><w:t xml:space="preserve">Page </w:t></w:r></w:ins>` +
    `<w:del ${change}><w:r><w:delText xml:space="preserve">Sheet </w:delText></w:r></w:del>` +
    '<w:bookmarkStart w:id="2" w:name="number"/>' +
    pageField('PAGE', 'iv') +
    '<w:bookmarkEnd w:id="2"/>';
  const { story } = lay(framed(framePr, line) + text('Left title'), 'ftr');
  const [number, anchor] = onPage(story, 12);
  expect(number!.outOfFlow).toBe(true);
  expect(textOf(number!)).toBe('Page 12');
  expect(inkRight(number!)).toBeCloseTo(460, 6);
  expect(anchor!.box.y).toBe(0);
});

test('a self-sized frame with text and two page fields answers clicks and takes a caret', () => {
  const framePr =
    '<w:framePr w:wrap="around" w:vAnchor="text" w:hAnchor="margin" w:xAlign="right" w:y="1"/>';
  const line =
    `<w:r><w:t xml:space="preserve">Page </w:t></w:r>${pageField('PAGE', '4')}` +
    `<w:r><w:t xml:space="preserve"> of </w:t></w:r>${pageField('NUMPAGES', '9')}`;
  const { story } = lay(framed(framePr, line) + text('Left title'), 'ftr');
  const fragments = onPage(story, 12);
  const [number, anchor] = fragments;
  expect(textOf(number!)).toBe('Page 12 of 200');
  const model = {
    revision: 0,
    pages: [
      {
        index: 0,
        box: { x: 0, y: 0, width: 600, height: 800 },
        contentBox: { x: 70, y: 72, width: 460, height: 656 },
        fragments: [],
        footer: {
          kind: 'footer',
          variant: 'default',
          partName: story.partName,
          part: story.part,
          box: { x: 70, y: 740, width: 460, height: story.flowHeight },
          fragments,
        },
      },
    ],
  } as unknown as SemanticLayout;
  const y = number!.lines[0]!.box.y + 2;
  const at = (x: number) => hitTestFragments(model, 0, fragments, { x, y })?.position.paragraphId;
  expect(at(number!.box.x + number!.box.width / 2)).toBe(number!.paragraphId);
  // The frame's box is its line, so a click beside it reaches the footer's own text.
  expect(at(2)).toBe(anchor!.paragraphId);
  expect(at(number!.box.x - 4)).toBe(anchor!.paragraphId);
  // Both paragraphs keep caret stops; the stops of the frame lie inside its box.
  const stops = caretStopsForBlocks(model, 0, fragments);
  const inFrame = stops.filter((stop) => stop.position.paragraphId === number!.paragraphId);
  expect(inFrame.length).toBeGreaterThan(1);
  for (const stop of inFrame) {
    expect(stop.x).toBeGreaterThanOrEqual(number!.box.x - 1e-6);
    expect(stop.x).toBeLessThanOrEqual(number!.box.x + number!.box.width + 1e-6);
  }
  expect(stops.some((stop) => stop.position.paragraphId === anchor!.paragraphId)).toBe(true);
});

test('page-number frames that wrap text out of place, follow page parity, or span paragraphs stay in flow', () => {
  const framePr = (wrap: string, align = 'right', y = '1') =>
    `<w:framePr w:wrap="${wrap}" w:vAnchor="text" w:hAnchor="margin" w:xAlign="${align}" w:y="${y}"/>`;
  const number = (props: string) => framed(props, pageField('PAGE', '1'));
  for (const content of [
    // A frame that wraps text and has a fixed width holds no fields.
    number(frame('w:wrap="around"')),
    // Borders paint outside the frame's one line, so that frame keeps its flow.
    number(framePr('around') + '<w:pBdr><w:bottom w:val="single"/></w:pBdr>'),
    // Inside and outside alignment follow odd and even pages.
    number(framePr('none', 'outside')),
    // A STYLEREF result follows each page's headings and has no bound, so no room holds it.
    framed(framePr('around'), pageField('STYLEREF "Heading 1"', 'Title')),
    // A self-sized frame holds one line: a second line, or a drawing, keeps the flow.
    framed(framePr('around'), '<w:r><w:t>One</w:t><w:br/><w:t>Two</w:t></w:r>'),
    framed(framePr('around'), '<w:r><w:drawing/></w:r>' + pageField('PAGE', '1')),
    // A wrapping frame without a width shrinks to one paragraph only.
    number(framePr('around')) + number(framePr('around')),
  ]) {
    const { paragraphs } = lay(content + text('Version 9'), 'ftr');
    expect(paragraphs.some((paragraph) => paragraph.outOfFlow)).toBe(false);
  }
});

test('a frame without a width stacks one-line paragraphs and takes no story room', () => {
  // Left of the margin, clear of the story's own text.
  const framePr =
    '<w:framePr w:wrap="none" w:vAnchor="text" w:hAnchor="page" w:x="647" w:y="-436"/>';
  const { story, paragraphs } = lay(
    framed(framePr + '<w:jc w:val="right"/>', '<w:r><w:t>Ab</w:t></w:r>') +
      framed(framePr, '<w:r><w:t>Abcd</w:t></w:r>') +
      text('Version 9'),
    'ftr'
  );
  const [short, long, anchor] = paragraphs;
  expect(short!.outOfFlow).toBe(true);
  expect(long!.outOfFlow).toBe(true);
  expect(anchor!.box.y).toBe(0);
  expect(story.flowHeight).toBe(anchor!.box.height);
  // The frame is as wide as its longer line; the right-aligned line ends at that width.
  expect(short!.box.width).toBe(long!.box.width);
  expect(long!.box.y).toBeGreaterThan(short!.box.y);
  expect(inkRight(short!)).toBeCloseTo(inkRight(long!), 3);
});

test('stacked frame lines keep clear of the story text by their own ink', () => {
  const framePr = (y: number) =>
    `<w:framePr w:wrap="none" w:vAnchor="text" w:hAnchor="page" w:x="647" w:y="${y}"/>`;
  const stack = (y: number) =>
    framed(framePr(y), `<w:r><w:t>${'A'.repeat(60)}</w:t></w:r>`) +
    framed(framePr(y), '<w:r><w:t>Ab</w:t></w:r>');
  const centered = text('Version 9', '<w:jc w:val="center"/>');
  // The long line passes above the centered text; the short line beside it misses its ink.
  const clear = lay(stack(-436) + centered, 'ftr').paragraphs;
  expect(clear[0]!.outOfFlow).toBe(true);
  expect(clear[0]!.box.x + clear[0]!.box.width).toBeGreaterThan(
    clear[2]!.lines[0]!.spans[0]!.box.x
  );
  // Moved down one line, the long line's ink meets the text, which keeps ordinary flow.
  const over = lay(stack(-200) + centered, 'ftr').paragraphs;
  expect(over[0]!.outOfFlow).toBeFalsy();
});

test('a page number that wraps text keeps its own right indent and floats', () => {
  const framePr =
    '<w:framePr w:wrap="around" w:vAnchor="text" w:hAnchor="margin" w:xAlign="right" w:y="1"/>';
  const { paragraphs } = lay(
    framed(framePr + '<w:ind w:right="200"/>', pageField('PAGE', '1')) + text('Version 9'),
    'ftr'
  );
  const [number, anchor] = paragraphs;
  expect(number!.outOfFlow).toBe(true);
  expect(anchor!.box.y).toBe(0);
});

test('a page number that wraps text keeps room for a longer number beside right-aligned text', () => {
  const framePr =
    '<w:framePr w:wrap="around" w:vAnchor="text" w:hAnchor="margin" w:xAlign="right" w:y="1"/>';
  const number = framed(framePr, pageField('PAGE', '1'));
  // Text ending 10 pt before the margin clears "1" but not a five-digit number; 40 pt clears both.
  const near = lay(
    number + text('Version 9', '<w:jc w:val="right"/><w:ind w:right="200"/>'),
    'ftr'
  );
  expect(near.paragraphs.some((paragraph) => paragraph.outOfFlow)).toBe(false);
  // Text beside the number does not count toward its digits.
  const decorated = framed(
    framePr,
    '<w:r><w:t xml:space="preserve">Page </w:t></w:r>' + pageField('PAGE', '1')
  );
  const wide = lay(
    decorated + text('Version 9', '<w:jc w:val="right"/><w:ind w:right="800"/>'),
    'ftr'
  );
  expect(wide.paragraphs.some((paragraph) => paragraph.outOfFlow)).toBe(false);
  // Digits in that text are not the number's own: "Rev 2 - 1" still reserves four more.
  const revision = framed(
    framePr,
    '<w:r><w:t xml:space="preserve">Rev 2 - </w:t></w:r>' + pageField('PAGE', '1')
  );
  const revised = lay(
    revision + text('Version 9', '<w:jc w:val="right"/><w:ind w:right="1160"/>'),
    'ftr'
  );
  expect(revised.paragraphs.some((paragraph) => paragraph.outOfFlow)).toBe(false);
  const far = lay(number + text('Version 9', '<w:jc w:val="right"/><w:ind w:right="800"/>'), 'ftr');
  expect(far.paragraphs[0]!.outOfFlow).toBe(true);
  expect(far.paragraphs[1]!.box.y).toBe(0);
});

const rightNumber = framed(
  '<w:framePr w:wrap="none" w:vAnchor="text" w:hAnchor="margin" w:xAlign="right" w:y="1"/>',
  pageField('PAGE', '9')
);

test('a longer page number never moves the footer text the frame was admitted beside', () => {
  // Footer digits whose ink ends between the left edges of a one-digit and a two-digit number.
  const nine = onPage(lay(rightNumber + text('1'), 'ftr').story, 9)[0]!;
  const digit = nine.box.width;
  const digits = '1'.repeat(Math.floor(nine.box.x / digit));
  const { story } = lay(rightNumber + text(digits), 'ftr');
  const plain = lay(text(digits), 'ftr').story;
  const [, anchor] = onPage(story, 9);
  expect(inkRight(anchor!)).toBeGreaterThan(460 - 2 * digit);
  expect(inkRight(anchor!)).toBeLessThanOrEqual(460 - digit + 1e-9);
  for (const pageNumber of [9, 10, 100]) {
    const projected = story.withPageContext({
      ...page,
      pageNumber,
      pageCount: 200,
      sectionPageCount: 200,
    });
    const [number, footerText] = projected.fragments as readonly ParagraphFragmentRecord[];
    expect(number!.outOfFlow).toBe(true);
    expect(footerText!.box.y).toBe(0);
    expect(projected.flowHeight).toBe(plain.flowHeight);
  }
});

test('a simple PAGE field takes the lane', () => {
  const simple = framed(
    '<w:framePr w:wrap="none" w:vAnchor="text" w:hAnchor="margin" w:xAlign="right" w:y="1"/>',
    '<w:fldSimple w:instr=" PAGE "/>'
  );
  const [number, anchor] = onPage(lay(simple + text('Version 9'), 'ftr').story, 12);
  expect(number!.outOfFlow).toBe(true);
  expect(textOf(number!)).toBe('12');
  expect(anchor!.box.y).toBe(0);
});

test('a page-anchored page number in a header takes the lane', () => {
  const framePr =
    '<w:framePr w:w="1940" w:wrap="none" w:vAnchor="text" w:hAnchor="page" w:x="9400" w:y="128"/>';
  const runs = `<w:r><w:t xml:space="preserve">Page </w:t></w:r>${pageField('PAGE', '1')}`;
  const plain = lay(text('Title'), 'hdr').story;
  const { story } = lay(framed(framePr, runs) + text('Title'), 'hdr');
  expect(story.flowHeight).toBe(plain.flowHeight);
  const [number, anchor] = onPage(story, 12);
  expect(number!.outOfFlow).toBe(true);
  expect(textOf(number!)).toBe('Page 12');
  expect(number!.box.x).toBe(400);
  expect(anchor!.box.y).toBe(0);
});

test('a page number in larger runs than its anchor keeps the frame position and the anchor height', () => {
  const sized = pageField('PAGE', '1').replaceAll(
    '<w:r>',
    '<w:r><w:rPr><w:sz w:val="40"/></w:rPr>'
  );
  for (const root of ['hdr', 'ftr'])
    for (const wrap of ['around', 'auto'])
      for (const align of ['center', 'right'])
        for (const y of ['1', '400']) {
          const framePr = `<w:framePr w:wrap="${wrap}" w:vAnchor="text" w:hAnchor="margin" w:xAlign="${align}" w:y="${y}"/>`;
          const plain = lay(text('Version 9'), root).story;
          const { story, paragraphs } = lay(framed(framePr, sized) + text('Version 9'), root);
          const [number, anchor] = paragraphs;
          // The frame's line height comes from its own runs, and its top is `w:y` below the anchor's top.
          expect(number!.lines[0]!.box.height).toBeGreaterThan(anchor!.lines[0]!.box.height);
          expect(number!.box.y).toBeCloseTo(anchor!.box.y + Number(y) / 20, 6);
          const left = number!.lines[0]!.spans[0]!.box.x;
          expect(left).toBeCloseTo(
            align === 'right' ? 460 - number!.box.width : (460 - number!.box.width) / 2,
            6
          );
          // The anchor text stays in place, and the story reserves only its own height.
          expect(anchor!.box.y).toBe(0);
          expect(textOf(anchor!)).toBe('Version 9');
          expect(number!.box.y + number!.box.height).toBeGreaterThan(story.flowHeight);
          expect(story.flowHeight).toBe(plain.flowHeight);
        }
});

test('a page number that wraps text and reaches a table below its anchor stays in flow', () => {
  const sized = pageField('PAGE', '1').replaceAll(
    '<w:r>',
    '<w:r><w:rPr><w:sz w:val="40"/></w:rPr>'
  );
  const table =
    '<w:tbl><w:tblPr><w:tblW w:w="9200" w:type="dxa"/></w:tblPr><w:tblGrid><w:gridCol w:w="9200"/></w:tblGrid>' +
    '<w:tr><w:tc><w:tcPr><w:tcW w:w="9200" w:type="dxa"/></w:tcPr><w:p><w:pPr><w:jc w:val="right"/></w:pPr><w:r><w:t>Cell</w:t></w:r></w:p></w:tc></w:tr></w:tbl>';
  for (const y of ['1', '400']) {
    const framePr = `<w:framePr w:wrap="around" w:vAnchor="text" w:hAnchor="margin" w:xAlign="right" w:y="${y}"/>`;
    const { paragraphs } = lay(framed(framePr, sized) + text('Version 9') + table, 'ftr');
    expect(paragraphs.some((paragraph) => paragraph.outOfFlow)).toBe(false);
  }
});

test('a page number in larger runs keeps the anchor height on every page', () => {
  const sized = pageField('PAGE', '1').replaceAll(
    '<w:r>',
    '<w:r><w:rPr><w:sz w:val="40"/></w:rPr>'
  );
  const framePr =
    '<w:framePr w:wrap="around" w:vAnchor="text" w:hAnchor="margin" w:xAlign="right" w:y="1"/>';
  const plain = lay(text('Version 9'), 'ftr').story;
  const { story } = lay(framed(framePr, sized) + text('Version 9'), 'ftr');
  for (const pageNumber of [1, 12, 12345]) {
    const projected = story.withPageContext({
      ...page,
      pageNumber,
      pageCount: 20000,
      sectionPageCount: 20000,
    });
    const [number, anchor] = projected.fragments as readonly ParagraphFragmentRecord[];
    expect(number!.outOfFlow).toBe(true);
    expect(textOf(number!)).toBe(String(pageNumber));
    expect(inkRight(number!)).toBeCloseTo(460, 6);
    expect(anchor!.box.y).toBe(0);
    expect(projected.flowHeight).toBe(plain.flowHeight);
  }
});

test('a page number that would start past the sheet edge stays in flow', () => {
  // The test page reserves 30 pt below the footer and is 800 pt tall.
  for (const [root, y] of [
    ['ftr', '1000'],
    ['hdr', '16000'],
  ] as const) {
    const framePr = `<w:framePr w:wrap="around" w:vAnchor="text" w:hAnchor="margin" w:xAlign="right" w:y="${y}"/>`;
    const { paragraphs } = lay(framed(framePr, pageField('PAGE', '1')) + text('Version 9'), root);
    expect(paragraphs.some((paragraph) => paragraph.outOfFlow)).toBe(false);
  }
  // A frame that starts on the sheet keeps its place, even when the sheet clips its end.
  const framePr =
    '<w:framePr w:wrap="around" w:vAnchor="text" w:hAnchor="margin" w:xAlign="right" w:y="700"/>';
  const { paragraphs } = lay(framed(framePr, pageField('PAGE', '1')) + text('Version 9'), 'ftr');
  expect(paragraphs[0]!.outOfFlow).toBe(true);
  expect(paragraphs[0]!.box.y).toBeCloseTo(35, 6);
});
