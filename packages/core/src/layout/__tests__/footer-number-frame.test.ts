// A footer page number in a text frame at a page offset (`w:framePr`, CT_FramePr, ECMA-376
// Part 1 §17.3.1.11) beside left-aligned text, with the text's top border (`w:pBdr/w:top`,
// CT_Border, §17.3.1.42) and the wrap modes that let text use the rest of the line (ST_Wrap,
// §17.18.104). The border ends at the number only in compatibility mode 15 (`w:compatSetting`,
// CT_CompatSetting, §17.15.3.4).

import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import {
  FontResolutionError,
  HARFBUZZ_SHAPING_LIBRARY,
  createFixedMeasurer,
  createFontResourceSnapshot,
  createHarfBuzzTextShaper,
  createShapedMeasurer,
  harfBuzzFontValidator,
  initializeHarfBuzz,
  sha256FontBytes,
} from '../index.ts';
import {
  canonicalOoxmlFingerprint,
  readOoxmlPart,
  serializeOoxmlPart,
  WML_NAMESPACE_URI as W,
} from '../../store/package/ooxml-tree.ts';
import { layoutHeaderFooterStory, type HeaderFooterPageContext } from '../hf-layout.ts';
import { hitTestFragments } from '../semantic-hit-test.ts';
import { caretStopsForBlocks } from '../semantic-interaction.ts';
import { layoutSemanticDocument } from '../semantic-layout.ts';
import type { ParagraphFragmentRecord, SemanticLayout } from '../semantic-records.ts';
import { buildStyleCascadeTable } from '../style-cascade.ts';

await initializeHarfBuzz();

const bytes = new Uint8Array(
  readFileSync(new URL('../../../../fonts/assets/LiberationSans-Regular.ttf', import.meta.url))
);
const request = { family: 'Body Sans', weight: 400, style: 'normal' as const };
const fonts = createFontResourceSnapshot({
  epoch: 1,
  maxFontBytes: 2_000_000,
  resources: [{ request, id: 'body', bytes, hash: sha256FontBytes(bytes), faceIndex: 0 }],
  validateFont: harfBuzzFontValidator,
});
const measurer = createShapedMeasurer({
  shaper: createHarfBuzzTextShaper(),
  resolveFont: () => {
    const font = fonts.resolve(request);
    if (font instanceof FontResolutionError) throw font;
    return font;
  },
  fallback: createFixedMeasurer(6, 14),
  shapingLibrary: HARFBUZZ_SHAPING_LIBRARY,
  unicodeDataVersion: '15.1',
});

const PAGE: HeaderFooterPageContext = {
  pageNumber: 1,
  pageWidth: 612,
  pageHeight: 792,
  marginLeft: 72,
  marginRight: 72,
  marginTop: 72,
  marginBottom: 36,
  storyDistance: 35,
};
const run = (inner: string, size = 20) =>
  `<w:r><w:rPr><w:sz w:val="${size}"/></w:rPr>${inner}</w:r>`;
const words = (value: string, size?: number) =>
  run(`<w:t xml:space="preserve">${value}</w:t>`, size);
const field = (name = 'PAGE', size?: number) =>
  run('<w:fldChar w:fldCharType="begin"/>', size) +
  run(`<w:instrText xml:space="preserve"> ${name} </w:instrText>`, size) +
  run('<w:fldChar w:fldCharType="separate"/>', size) +
  words('1', size) +
  run('<w:fldChar w:fldCharType="end"/>', size);
const frameProps = (offsets: string, wrap = 'around') =>
  `<w:framePr w:wrap="${wrap}" w:vAnchor="text" w:hAnchor="page" ${offsets}/>`;
const number = (offsets = 'w:x="6001" w:y="-15"', content = field(), props = '', size = 20) =>
  `<w:p><w:pPr>${frameProps(offsets)}${props}<w:rPr><w:sz w:val="${size}"/></w:rPr></w:pPr>${content}</w:p>`;
const text = (value: string, props = '') => `<w:p><w:pPr>${props}</w:pPr>${words(value)}</w:p>`;
const top = (size = 4, extra = '') =>
  `<w:pBdr><w:top w:val="single" w:sz="${size}" w:space="1" w:color="auto"/>${extra}</w:pBdr>`;
const NOTE = text('Note', top());
const LINES =
  text('Reference line', '<w:ind w:right="360"/>') + text('Second line', '<w:ind w:right="360"/>');
const PREFIXED = words('Pa') + words('ge ') + field();

function part(xml: string, root: string, name: string) {
  const read = readOoxmlPart(`<w:${root} xmlns:w="${W}">${xml}</w:${root}>`, {
    name,
    contentType: 'app/xml',
  });
  if (!read.ok) throw new Error(read.reason);
  return read.part;
}

function lay(
  content: string,
  page = PAGE,
  root = 'ftr',
  styles?: string,
  inputs: { readonly compatibilityMode?: number } = { compatibilityMode: 15 }
) {
  const source = part(content, root, root === 'ftr' ? '/word/footer1.xml' : '/word/header1.xml');
  const story = layoutHeaderFooterStory(
    source,
    page.pageWidth - page.marginLeft - page.marginRight,
    measurer,
    'footer-number-frame-test',
    undefined,
    styles ? buildStyleCascadeTable(part(styles, 'styles', '/word/styles.xml').root) : undefined,
    undefined,
    undefined,
    undefined,
    'proposed',
    undefined,
    undefined,
    undefined,
    page,
    undefined,
    inputs
  );
  return { source, story, paragraphs: story.fragments as readonly ParagraphFragmentRecord[] };
}
type Story = ReturnType<typeof lay>['story'];
/** The footer in one compatibility mode; without a mode, as a document that declares none. */
const layIn = (compatibilityMode: number | undefined, content: string) =>
  lay(content, PAGE, 'ftr', undefined, { compatibilityMode });

const contentOf = (paragraph: ParagraphFragmentRecord) =>
  paragraph.lines.map((line) => line.spans.map((span) => span.text).join(''));
/** The sheet position of a paragraph's first line: its text origin and its baseline. */
function origin(story: Story, index: number, page = PAGE) {
  const line = (story.fragments[index] as ParagraphFragmentRecord).lines[0]!;
  return {
    x: page.marginLeft + line.spans[0]!.box.x,
    y: page.pageHeight - page.storyDistance! - story.flowHeight + line.box.y + line.baseline,
  };
}
const onPage = (story: Story, pageNumber: number, pageCount = 20_000) =>
  story.withPageContext({ ...PAGE, pageNumber, pageCount, sectionPageCount: pageCount });

/** Body lines on each page of a document with 84 exact 12 pt lines. */
function bodyPages(footer: string, count = 84, compatibilityMode = 15) {
  const { story } = layIn(compatibilityMode, footer);
  const body = Array.from({ length: count }, (_, index) =>
    text(
      `Entry${index}`,
      '<w:widowControl w:val="0"/><w:spacing w:before="0" w:after="0" w:line="240" w:lineRule="exact"/>'
    )
  ).join('');
  const layout = layoutSemanticDocument(
    part(`<w:body>${body}</w:body>`, 'document', '/word/document.xml'),
    1,
    {
      measurer,
      compatibilityMode,
      geometry: {
        width: 612,
        height: 792,
        margin: { top: 72, bottom: 36, left: 72, right: 72 },
        footerDistance: 35,
      },
      furniture: {
        titlePage: false,
        evenAndOddHeaders: false,
        headers: new Map(),
        footers: new Map([['default', story]]),
      },
    }
  );
  return layout;
}
const lineCounts = (footer: string, ...rest: [count?: number, mode?: number]) =>
  bodyPages(footer, ...rest).pages.map((page) => page.fragments.length);

test('a number over the top border of left-aligned text sits at its page offset', () => {
  const plain = lay(NOTE).story;
  const { story, paragraphs } = lay(number() + NOTE);
  expect(story.flowHeight).toBe(plain.flowHeight);
  expect(paragraphs.map((paragraph) => !!paragraph.outOfFlow)).toEqual([true, false]);
  expect(origin(story, 0).x).toBeCloseTo(300.05, 5);
  const note = origin(story, 1);
  expect(note).toEqual(origin(plain, 0));
  // `w:y` counts from the border area: a 0.5 pt rule and a 1 pt gap above the text.
  expect(origin(story, 0).y).toBeCloseTo(note.y - 1.5 - 0.75, 5);
  for (const wrap of ['around', 'auto']) {
    const other = lay(number().replace('w:wrap="around"', `w:wrap="${wrap}"`) + NOTE);
    expect(origin(other.story, 0)).toEqual(origin(story, 0));
  }
});

/** The sheet x range of a paragraph's one top rule. */
function rule(story: Story, index: number) {
  const { borders } = story.fragments[index] as ParagraphFragmentRecord;
  expect(borders!.map((border) => border.side)).toEqual(['top']);
  const { x, width } = borders![0]!.box;
  return [PAGE.marginLeft + x, PAGE.marginLeft + x + width];
}
const expectRule = (story: Story, index: number, left: number, right: number) => {
  const [from, to] = rule(story, index);
  expect(from).toBeCloseTo(left, 5);
  expect(to).toBeCloseTo(right, 5);
};
const CENTERED = text('Note', `${top()}<w:jc w:val="center"/>`);

test('the top border takes only the passage before the number', () => {
  const plain = lay(NOTE).story;
  expectRule(plain, 0, 72, 540);
  for (const [offsets, right] of [
    ['w:x="6001" w:y="-15"', 300.05],
    ['w:x="6001" w:y="-15" w:w="800"', 300.05],
    ['w:x="6001" w:y="-15" w:hSpace="100"', 295.05],
    ['w:x="9795" w:y="-15"', 489.75],
    // Outside the column, or below the text, the number takes no room from the line.
    ['w:x="410" w:y="-15"', 540],
    ['w:x="11400" w:y="-15"', 540],
    ['w:x="6001" w:y="320"', 540],
  ] as const)
    for (const wrap of ['around', 'auto']) {
      const { story } = lay(number(offsets).replace('"around"', `"${wrap}"`) + NOTE);
      expect(origin(story, 1)).toEqual(origin(plain, 0));
      expect(story.flowHeight).toBe(plain.flowHeight);
      expectRule(story, 1, 72, right);
    }
  // Only the length of the rule changes.
  const [full] = (plain.fragments[0] as ParagraphFragmentRecord).borders!;
  const [cut] = lay(number() + NOTE).paragraphs[1]!.borders!;
  expect(cut!.edge).toEqual(full!.edge);
  expect([cut!.box.y, cut!.box.height]).toEqual([full!.box.y, full!.box.height]);
});

test('in older modes the border keeps its full width and everything else keeps its place', () => {
  const footers = [
    number() + NOTE,
    number('w:x="6001" w:y="-15" w:w="800"') + NOTE,
    number('w:x="6001" w:y="-15" w:hSpace="100"') + NOTE,
    number('w:x="9795" w:y="-15"') + NOTE,
    number('w:x="1810" w:y="-15"') + NOTE,
    number(undefined, words('Tag')) + NOTE,
    number() + CENTERED,
  ];
  for (const mode of [11, 12, 14]) {
    for (const footer of footers) {
      const modern = lay(footer).story;
      const older = layIn(mode, footer).story;
      for (const pageNumber of [1, 10, 12_345]) {
        const [from, to] = [onPage(modern, pageNumber), onPage(older, pageNumber)];
        const [placed, note] = to.fragments as readonly ParagraphFragmentRecord[];
        expect(placed!.outOfFlow).toBe(true);
        for (const index of [0, 1]) expect(origin(to, index)).toEqual(origin(from, index));
        expect(to.flowHeight).toBe(from.flowHeight);
        expect(note!.lines).toEqual((from.fragments[1] as ParagraphFragmentRecord).lines);
        expectRule(to, 1, 72, 540);
        const [left, right] = rule(from, 1);
        expect(right! - left!).toBeLessThan(468);
      }
    }
    // The number still adds no footer line, so page one holds the same body lines.
    expect(lineCounts(number() + NOTE, 84, mode)).toEqual(lineCounts(NOTE, 84, mode));
  }
  // A document without a declared mode lays out as an older one.
  expectRule(layIn(undefined, number() + NOTE).story, 1, 72, 540);
});

test('later compatibility modes shorten the border as mode 15 does', () => {
  for (const mode of [15, 16]) expectRule(layIn(mode, number() + NOTE).story, 1, 72, 300.05);
});

test('a number that wraps no text leaves the whole border', () => {
  const wrapped = lay(number() + NOTE).story;
  const { story, paragraphs } = lay(number().replace('"around"', '"none"') + NOTE);
  expect(paragraphs[0]!.outOfFlow).toBe(true);
  expect(origin(story, 0)).toEqual(origin(wrapped, 0));
  expect(origin(story, 1)).toEqual(origin(wrapped, 1));
  expect(story.flowHeight).toBe(wrapped.flowHeight);
  expectRule(story, 1, 72, 540);
  expect(lineCounts(number().replace('"around"', '"none"') + NOTE)).toEqual(lineCounts(NOTE));
});

test('centered text centers in the passage before the number', () => {
  const plain = lay(CENTERED).story;
  const { story, paragraphs } = lay(number() + CENTERED);
  const [placed, note] = paragraphs;
  expect(placed!.outOfFlow).toBe(true);
  const { x, width } = note!.lines[0]!.spans[0]!.box;
  expect(72 + x + width / 2).toBeCloseTo((72 + 300.05) / 2, 1);
  expect(origin(story, 1).x).toBeCloseTo(175.44, 1);
  expect(origin(story, 1).y).toBe(origin(plain, 0).y);
  expect(origin(story, 0).x).toBeCloseTo(300.05, 5);
  expectRule(story, 1, 72, 300.05);
  expect(lineCounts(number() + CENTERED)).toEqual(lineCounts(NOTE));
});

test('a word too wide for the passage before the number stands after it', () => {
  const plain = lay(NOTE).story;
  const { story, paragraphs } = lay(number('w:x="1810" w:y="-15"') + NOTE);
  expect(paragraphs[0]!.outOfFlow).toBe(true);
  expect(origin(story, 0).x).toBeCloseTo(90.5, 5);
  expect(origin(story, 1).x).toBeCloseTo(96.06, 1);
  expect(origin(story, 1).y).toBe(origin(plain, 0).y);
  expect(story.flowHeight).toBe(plain.flowHeight);
  expectRule(story, 1, origin(story, 1).x, 540);
  // On each page the word starts where that page's number ends.
  for (const pageNumber of [9, 10, 12_345]) {
    const later = onPage(story, pageNumber);
    const [placed] = later.fragments as readonly ParagraphFragmentRecord[];
    const end = 72 + placed!.box.x + placed!.box.width;
    expect(origin(later, 1).x).toBeCloseTo(end, 5);
    expectRule(later, 1, end, 540);
    expect(later.flowHeight).toBe(story.flowHeight);
  }
});

test('plain text in a self-sized frame sits where a number does', () => {
  const numbered = lay(number() + NOTE).story;
  const { story, paragraphs } = lay(number(undefined, words('Tag')) + NOTE);
  expect(contentOf(paragraphs[0]!)).toEqual(['Tag']);
  expect(paragraphs[0]!.outOfFlow).toBe(true);
  expect(origin(story, 0)).toEqual(origin(numbered, 0));
  expect(origin(story, 1)).toEqual(origin(numbered, 1));
  expect(story.flowHeight).toBe(numbered.flowHeight);
  expectRule(story, 1, 72, 300.05);
  expect(lineCounts(number(undefined, words('Tag')) + NOTE)).toEqual(lineCounts(NOTE));
});

test('offsets, borders, sizes, and margins move the number and never the text', () => {
  const plain = lay(NOTE).story;
  const at = (offsets: string, note = NOTE) => lay(number(offsets) + note).story;
  const base = origin(plain, 0).y - 1.5;
  for (const y of [-60, -15, 0, 20, 41]) {
    const story = at(`w:x="6001" w:y="${y}"`);
    expect(origin(story, 0).y).toBeCloseTo(base + y / 20, 5);
    expect(origin(story, 1)).toEqual(origin(plain, 0));
    expect(story.flowHeight).toBe(plain.flowHeight);
  }
  // A 1.5 pt rule raises the number by one more point. Without a rule nothing raises it.
  const thick = at('w:x="6001" w:y="-15"', text('Note', top(12)));
  expect(origin(thick, 1).y).toBeCloseTo(origin(plain, 0).y, 5);
  expect(origin(thick, 0).y).toBeCloseTo(base - 1 - 0.75, 5);
  const open = at('w:x="6001" w:y="-15"', text('Note'));
  expect(origin(open, 0).y).toBeCloseTo(origin(open, 1).y - 0.75, 5);
  // The offset counts from the sheet edge, also in the left margin and past the right one.
  for (const x of [200, 6001, 11_400]) {
    expect(origin(at(`w:x="${x}" w:y="-15"`), 0).x).toBeCloseTo(x / 20, 5);
  }
  const wide = { ...PAGE, marginLeft: 36 };
  expect(origin(lay(number() + NOTE, wide).story, 0, wide).x).toBeCloseTo(300.05, 5);
  // A larger number sits lower on its own line height, and reserves nothing.
  const large = lay(number(undefined, field('PAGE', 32), '', 32) + NOTE).story;
  expect(large.flowHeight).toBe(plain.flowHeight);
  expect(origin(large, 0).y).toBeGreaterThan(origin(large, 1).y);
  expect(origin(large, 1)).toEqual(origin(plain, 0));
});

test('the body keeps the lines it has without the number, on every page', () => {
  const plain = lineCounts(NOTE);
  expect(plain).toHaveLength(2);
  for (const offsets of ['w:x="6001" w:y="-15"', 'w:x="200" w:y="-60"', 'w:x="11400" w:y="41"'])
    expect(lineCounts(number(offsets) + NOTE)).toEqual(plain);
  expect(lineCounts(number(undefined, field('PAGE', 32), '', 32) + NOTE)).toEqual(plain);
  for (const width of ['', ' w:w="997"'])
    expect(lineCounts(number(`w:x="10825" w:y="41"${width}`, PREFIXED) + LINES)).toEqual(
      lineCounts(LINES)
    );
  // The same paragraph outside a frame takes its own line and moves body lines to page two.
  const inFlow = lineCounts(text('1') + NOTE);
  expect(inFlow[0]!).toBeLessThan(plain[0]!);
  // Each page shows its own number.
  const layout = bodyPages(number() + NOTE);
  for (const [index, page] of layout.pages.entries()) {
    const [placed, note] = page.footer!.fragments as readonly ParagraphFragmentRecord[];
    expect(contentOf(placed!)).toEqual([String(index + 1)]);
    expect(contentOf(note!)).toEqual(['Note']);
    expect(placed!.outOfFlow).toBe(true);
  }
});

test('a prefix and its number share one origin, with or without a fixed width', () => {
  const plain = lay(LINES).story;
  for (const width of ['', ' w:w="997"']) {
    const { story, paragraphs } = lay(number(`w:x="10825" w:y="41"${width}`, PREFIXED) + LINES);
    expect(contentOf(paragraphs[0]!)).toEqual(['Page 1']);
    expect(origin(story, 0).x).toBeCloseTo(541.25, 5);
    expect(origin(story, 0).y).toBeCloseTo(origin(plain, 0).y + 2.05, 5);
    expect(origin(story, 1)).toEqual(origin(plain, 0));
    expect(origin(story, 2)).toEqual(origin(plain, 1));
    expect(story.flowHeight).toBe(plain.flowHeight);
    if (width) expect(paragraphs[0]!.box.width).toBeCloseTo(49.85, 5);
  }
});

test('a fixed width aligns the number inside the frame', () => {
  const placed = (align: string) => {
    const { paragraphs } = lay(
      number('w:w="997" w:x="10825" w:y="41"', PREFIXED, `<w:jc w:val="${align}"/>`) + LINES
    );
    const spans = paragraphs[0]!.lines[0]!.spans;
    const last = spans.at(-1)!;
    return { left: spans[0]!.box.x, right: last.box.x + last.box.width };
  };
  const left = 541.25 - 72;
  expect(placed('left').left).toBeCloseTo(left, 5);
  expect(placed('right').right).toBeCloseTo(left + 49.85, 1);
  const center = placed('center');
  expect((center.left + center.right) / 2).toBeCloseTo(left + 49.85 / 2, 1);
});

test('a longer number keeps the footer height and the text on every page', () => {
  for (const footer of [
    number() + NOTE,
    number('w:w="997" w:x="10825" w:y="41"', PREFIXED) + LINES,
    number() + CENTERED,
  ]) {
    const { story } = lay(footer);
    const text = (page: number) =>
      onPage(story, page).fragments.slice(1) as readonly ParagraphFragmentRecord[];
    const first = text(1);
    for (const page of [9, 10, 100, 12_345]) {
      const later = onPage(story, page);
      const [placed] = later.fragments as readonly ParagraphFragmentRecord[];
      expect(contentOf(placed!).join('')).toEndWith(String(page));
      expect(placed!.outOfFlow).toBe(true);
      expect(later.flowHeight).toBe(story.flowHeight);
      expect(text(page).map((block) => [block.box, block.lines, block.borders])).toEqual(
        first.map((block) => [block.box, block.lines, block.borders])
      );
    }
    // Opening on a later page decides the lane the same way.
    const cold = onPage(lay(footer).story, 12_345);
    expect(cold.fragments).toEqual(onPage(story, 12_345).fragments);
  }
});

test('frame and border properties from a style place the number too', () => {
  const styles =
    `<w:style w:type="paragraph" w:styleId="Number"><w:pPr>${frameProps('w:x="6001" w:y="-15"')}</w:pPr></w:style>` +
    `<w:style w:type="paragraph" w:styleId="Ruled"><w:pPr>${top()}</w:pPr></w:style>`;
  const { story, paragraphs } = lay(
    `<w:p><w:pPr><w:pStyle w:val="Number"/></w:pPr>${field()}</w:p>` +
      text('Note', '<w:pStyle w:val="Ruled"/>'),
    PAGE,
    'ftr',
    styles
  );
  expect(paragraphs[0]!.outOfFlow).toBe(true);
  const direct = lay(number().replace(/<w:rPr>.*?<\/w:rPr>/, '') + NOTE, PAGE, 'ftr', styles).story;
  expect(origin(story, 0)).toEqual(origin(direct, 0));
  expect(origin(story, 1)).toEqual(origin(direct, 1));
});

test('uncertain neighbors, borders, and frames keep the ordinary flow', () => {
  const fixed = (attributes = '', content = PREFIXED) =>
    number(`w:w="997" w:x="10825" w:y="41"${attributes}`, content);
  const long = 'word '.repeat(60).trim();
  const cell = `<w:tbl><w:tblGrid><w:gridCol w:w="2000"/></w:tblGrid><w:tr><w:tc>${text('Cell')}</w:tc></w:tr></w:tbl>`;
  const cases: Record<string, string> = {
    'centered text in a fixed frame':
      number('w:w="800" w:x="6001" w:y="-15"') + text('Note', `${top()}<w:jc w:val="center"/>`),
    'centered text without a rule':
      number('w:x="6001" w:y="-15"') + text('Note', '<w:jc w:val="center"/>'),
    'centered text wider than the passage':
      number('w:x="3000" w:y="-15"') +
      text('A centered line that is too wide', `${top()}<w:jc w:val="center"/>`),
    'centered text with a tab':
      number() +
      `<w:p><w:pPr>${top()}<w:jc w:val="center"/></w:pPr>${words('No')}${run('<w:tab/>')}${words('te')}</w:p>`,
    'an indented line under the rule': number() + text('Note', `${top()}<w:ind w:left="360"/>`),
    'two lines under the rule':
      number() + `<w:p><w:pPr>${top()}</w:pPr>${words('No')}${run('<w:br/>')}${words('te')}</w:p>`,
    'text in a passage under one inch': number('w:x="2400" w:y="-15"') + NOTE,
    'two words that a narrow passage would split':
      number('w:x="1810" w:y="-15"') + text('A note', top()),
    'a hyphenated word beside a narrow passage':
      number('w:x="1810" w:y="-15"') + text('Foot-note', top()),
    'a word after a fixed frame': number('w:w="800" w:x="1810" w:y="-15"') + NOTE,
    'a number across the text margin': number('w:x="1400" w:y="-15"') + NOTE,
    'a rule crossed above its text': number('w:x="6001" w:y="-220"') + NOTE,
    'a fixed frame with plain text': number('w:w="800" w:x="6001" w:y="-15"', words('Tag')) + NOTE,
    'plain text with a tab': number(undefined, words('Ta') + run('<w:tab/>') + words('g')) + NOTE,
    'an unwrapped number over the text':
      number('w:x="1500" w:y="-15"').replace('"around"', '"none"') + NOTE,
    'right-aligned text': number() + text('Note', `${top()}<w:jc w:val="right"/>`),
    'justified text': number() + text('Note', `${top()}<w:jc w:val="both"/>`),
    'right-to-left text': number() + text('Note', `${top()}<w:bidi/>`),
    'text under the number': number() + text(long, top()),
    'a field beside the number':
      number() + `<w:p><w:pPr>${top()}</w:pPr>${field('NUMPAGES')}</w:p>`,
    'the page number beside the number': number() + `<w:p><w:pPr>${top()}</w:pPr>${field()}</w:p>`,
    'space before the text': number() + text('Note', `${top()}<w:spacing w:before="120"/>`),
    'a double rule': number() + NOTE.replace('"single"', '"double"'),
    'a second rule':
      number() + text('Note', top(4, '<w:bottom w:val="single" w:sz="4" w:space="1"/>')),
    'another field': number(undefined, field('NUMPAGES') + field()) + NOTE,
    'a page count': number(undefined, field('NUMPAGES')) + NOTE,
    'fixed: a page count': fixed('', words('of ') + field('SECTIONPAGES')) + LINES,
    'vertical wrap distance': number('w:x="6001" w:y="-15" w:vSpace="40"') + NOTE,
    'a vertical alignment': number('w:x="6001" w:yAlign="center"') + NOTE,
    'two numbers': number() + number('w:x="8001" w:y="-15"') + NOTE,
    'fixed: centered text': fixed() + text('Line', '<w:jc w:val="center"/>'),
    'fixed: text under the frame':
      number('w:w="997" w:x="6001" w:y="41"', PREFIXED) + text(long) + text('Second line'),
    'fixed: a table beside the frame': fixed() + text('Line') + cell.replaceAll('2000', '9000'),
    'fixed: another field': fixed('', words('Page ') + field('DATE')) + LINES,
    'fixed: a narrow frame': number('w:w="300" w:x="10825" w:y="41"', PREFIXED) + LINES,
    'fixed: past the sheet edge': number('w:w="997" w:x="11800" w:y="41"', PREFIXED) + LINES,
    'fixed: a minimum height': fixed(' w:h="300"') + LINES,
    'fixed: two paragraphs': fixed() + fixed() + LINES,
    'fixed: text before the number': fixed('', words('Page')) + fixed() + LINES,
  };
  for (const [name, content] of Object.entries(cases)) {
    const { paragraphs } = lay(content);
    expect([name, paragraphs.some((paragraph) => paragraph.outOfFlow)]).toEqual([name, false]);
  }
  // Header stories keep the same limits as before.
  for (const content of [
    number() + NOTE,
    fixed() + LINES,
    number() + text('Note', `${top()}<w:jc w:val="center"/>`),
    number('w:x="1810" w:y="-15"') + NOTE,
    number(undefined, words('Tag')) + NOTE,
    number().replace('"around"', '"none"') + NOTE,
  ])
    expect(lay(content, PAGE, 'hdr').paragraphs.some((block) => block.outOfFlow)).toBe(false);
});

test('a press and the caret reach both paragraphs, and saving keeps the source', () => {
  for (const [footer, sample] of [
    [number() + NOTE, 0.5],
    [number() + CENTERED, 0.5],
    [number('w:w="997" w:x="10825" w:y="41"', PREFIXED) + LINES, 4],
  ] as const) {
    const { source, story, paragraphs } = lay(footer);
    const [placed, anchor] = paragraphs;
    const model = {
      revision: 0,
      pages: [
        {
          index: 0,
          box: { x: 0, y: 0, width: 612, height: 792 },
          contentBox: { x: 72, y: 72, width: 468, height: 640 },
          fragments: [],
          footer: {
            kind: 'footer',
            variant: 'default',
            partName: story.partName,
            part: source,
            box: { x: 72, y: 700, width: 468, height: story.flowHeight },
            fragments: paragraphs,
          },
        },
      ],
    } as unknown as SemanticLayout;
    const at = (x: number) =>
      hitTestFragments(model, 0, paragraphs, { x, y: 5 })?.position.paragraphId;
    expect(at(placed!.box.x + sample)).toBe(placed!.paragraphId);
    expect(at(4)).toBe(anchor!.paragraphId);
    expect(at(placed!.box.x - 20)).toBe(anchor!.paragraphId);
    const stops = caretStopsForBlocks(model, 0, paragraphs);
    const inFrame = stops.filter((stop) => stop.position.paragraphId === placed!.paragraphId);
    expect(inFrame.length).toBeGreaterThan(1);
    for (const stop of inFrame) {
      expect(stop.x).toBeGreaterThanOrEqual(placed!.box.x - 1e-6);
      expect(stop.x).toBeLessThanOrEqual(placed!.box.x + placed!.box.width + 1e-6);
    }
    const reopened = readOoxmlPart(serializeOoxmlPart(source), {
      name: source.name,
      contentType: 'app/xml',
    });
    if (!reopened.ok) throw new Error(reopened.reason);
    expect(canonicalOoxmlFingerprint(reopened.part)).toBe(canonicalOoxmlFingerprint(source));
  }
});
