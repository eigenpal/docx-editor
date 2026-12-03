// Text frames (`w:framePr`, CT_FramePr, ECMA-376 Part 1 §17.3.1.11) in header and footer
// stories: empty frames, frames anchored to the page, frames that keep text off their sides,
// frames merged from a style, frames after the last paragraph, and the indents of a frame that
// sizes itself.

import { expect, test } from 'bun:test';
import { readOoxmlPart, WML_NAMESPACE_URI } from '../../store/package/ooxml-tree.ts';
import { createFixedMeasurer } from '../fixed-measurer.ts';
import { layoutHeaderFooterStory, type HeaderFooterPageContext } from '../hf-layout.ts';
import { createParagraphLayoutCache } from '../layout-cache.ts';
import { hitTestFragments } from '../semantic-hit-test.ts';
import { caretStopsForBlocks } from '../semantic-interaction.ts';
import type { ParagraphFragmentRecord, SemanticLayout } from '../semantic-records.ts';
import { buildStyleCascadeTable, type StyleCascadeTable } from '../style-cascade.ts';

const measurer = createFixedMeasurer(5, 12);
const WIDTH = 460;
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
const para = (text: string, props = '') =>
  `<w:p><w:pPr>${props}</w:pPr>${text ? `<w:r><w:t>${text}</w:t></w:r>` : ''}</w:p>`;
const pageField =
  '<w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText> PAGE </w:instrText></w:r>' +
  '<w:r><w:fldChar w:fldCharType="separate"/></w:r><w:r><w:t>7</w:t></w:r><w:r><w:fldChar w:fldCharType="end"/></w:r>';
const number = (props: string) => `<w:p><w:pPr>${props}</w:pPr>${pageField}</w:p>`;
const aligned = (align: string, wrap = 'around') =>
  `<w:framePr w:wrap="${wrap}" w:vAnchor="text" w:hAnchor="margin" w:xAlign="${align}" w:y="1"/>`;
/** A frame 4000 twips wide at page x 2000, 30 pt below the sheet's top edge. */
const sheetFrame = (wrap = 'notBeside') =>
  `<w:framePr w:w="4000" w:wrap="${wrap}" w:vAnchor="page" w:hAnchor="page" w:x="2000" w:y="600"/>`;

function lay(
  content: string,
  root = 'hdr',
  options: {
    styles?: StyleCascadeTable;
    cache?: ReturnType<typeof createParagraphLayoutCache>;
  } = {}
) {
  const read = readOoxmlPart(`<w:${root} xmlns:w="${WML_NAMESPACE_URI}">${content}</w:${root}>`, {
    name: `/word/${root === 'hdr' ? 'header1' : 'footer1'}.xml`,
    contentType: 'app/xml',
  });
  if (!read.ok) throw new Error(read.reason);
  const story = layoutHeaderFooterStory(
    read.part,
    WIDTH,
    measurer,
    'story-frame-sheet-test',
    options.cache as never,
    options.styles,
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
const textOf = (paragraph: ParagraphFragmentRecord) =>
  paragraph.lines.map((line) => line.spans.map((span) => span.text).join('')).join('');
const byText = (paragraphs: readonly ParagraphFragmentRecord[], text: string) =>
  paragraphs.find((paragraph) => textOf(paragraph) === text)!;

test('empty frames beside a page number take no story room', () => {
  const { story, paragraphs } = lay(
    number(aligned('right', 'auto')) +
      para('', aligned('center', 'auto') + '<w:ind w:right="360"/>') +
      para('Running head')
  );
  const plain = lay(para('Running head'));
  const [pageNumber, empty, anchor] = paragraphs;
  expect(pageNumber!.outOfFlow).toBe(true);
  expect(empty!.outOfFlow).toBe(true);
  expect(empty!.box.width).toBe(0);
  expect(anchor!.box.y).toBe(0);
  expect(story.flowHeight).toBe(plain.story.flowHeight);
  // The number keeps its right edge at the margin.
  const ink = pageNumber!.lines[0]!.spans.at(-1)!;
  expect(ink.box.x + ink.box.width).toBeCloseTo(WIDTH, 6);
});

test('a page frame that keeps text off its sides moves the header lines it crosses below it', () => {
  const frames = para('Alpha', sheetFrame()) + para('Beta', sheetFrame());
  const { story, paragraphs } = lay(frames + para('Running head'));
  const alpha = byText(paragraphs, 'Alpha');
  const beta = byText(paragraphs, 'Beta');
  const anchor = byText(paragraphs, 'Running head');
  // Page y 30 is the story's top: the frame starts there, 30 pt below the sheet's top edge.
  expect(alpha.outOfFlow).toBe(true);
  expect(alpha.box.y).toBeCloseTo(0, 6);
  expect(alpha.box.x).toBe(30);
  expect(beta.box.y).toBeCloseTo(alpha.box.y + alpha.box.height, 6);
  // `notBeside` (ST_Wrap, §17.18.104): the running head moves below the frame.
  const line = anchor.lines[0]!.box;
  expect(line.y).toBeCloseTo(beta.box.y + beta.box.height, 6);
  expect(story.flowHeight).toBeCloseTo(line.y + line.height, 6);
  // A frame that does not wrap text leaves the story where it is.
  const free = lay(para('Alpha', sheetFrame('none')) + para('')).paragraphs;
  expect(free[0]!.outOfFlow).toBe(true);
  expect(free[1]!.lines[0]!.box.y).toBe(0);
  expect(lay(para('Alpha', sheetFrame()) + para('')).paragraphs[1]!.lines[0]!.box.y).toBeCloseTo(
    alpha.box.height,
    6
  );
});

test('a footer frame anchored to the page keeps its place on the sheet', () => {
  const frame =
    '<w:framePr w:w="9360" w:h="280" w:hRule="exact" w:wrap="notBeside" w:vAnchor="page" w:hAnchor="text" w:y="14600"/>';
  const { story, paragraphs } = lay(
    `<w:p><w:pPr>${frame}<w:jc w:val="center"/></w:pPr><w:r><w:t xml:space="preserve">Page </w:t></w:r>${pageField}</w:p>` +
      para(''),
    'ftr'
  );
  const [framed, anchor] = paragraphs;
  expect(framed!.outOfFlow).toBe(true);
  expect(framed!.clipToBox).toBe(true);
  expect(anchor!.box.y).toBe(0);
  // Page y 730 lies below the body, which ends 72 pt above the sheet's bottom edge. The story's
  // top on the sheet is the sheet height less the footer distance and height.
  const storyTop = page.pageHeight - page.storyDistance! - story.flowHeight;
  expect(framed!.box.y + storyTop).toBeCloseTo(730, 6);
  expect(framed!.box.height).toBe(14);
});

test('frame attributes from a style merge with the direct ones into one frame', () => {
  const styles = readOoxmlPart(
    `<w:styles xmlns:w="${WML_NAMESPACE_URI}"><w:style w:type="paragraph" w:styleId="FrameStyle">` +
      '<w:pPr><w:framePr w:w="4000" w:hSpace="180" w:wrap="notBeside" w:vAnchor="text" w:hAnchor="page" w:x="3000" w:y="1"/></w:pPr></w:style></w:styles>',
    { name: '/word/styles.xml', contentType: 'app/xml' }
  );
  if (!styles.ok) throw new Error(styles.reason);
  // The direct frame states every attribute; the styled paragraphs state all but two.
  const full =
    '<w:framePr w:w="4000" w:hSpace="180" w:wrap="notBeside" w:vAnchor="page" w:hAnchor="page" w:x="2000" w:y="600"/>';
  const partial =
    '<w:framePr w:w="4000" w:wrap="notBeside" w:vAnchor="page" w:x="2000" w:y="600"/>';
  const { paragraphs } = lay(
    para('Alpha', full) +
      para('Beta', '<w:pStyle w:val="FrameStyle"/>' + partial) +
      para('Gamma', '<w:pStyle w:val="FrameStyle"/>' + partial) +
      para(''),
    'hdr',
    { styles: buildStyleCascadeTable(styles.part.root) }
  );
  const [alpha, beta, gamma] = ['Alpha', 'Beta', 'Gamma'].map((text) => byText(paragraphs, text));
  for (const framed of [alpha, beta, gamma]) {
    expect(framed!.outOfFlow).toBe(true);
    expect(framed!.box.x).toBe(30);
  }
  expect(beta!.box.y).toBeCloseTo(alpha!.box.y + alpha!.box.height, 6);
  expect(gamma!.box.y).toBeCloseTo(beta!.box.y + beta!.box.height, 6);
});

test('a frame after the last paragraph keeps its offset from the end of the story', () => {
  const { story, paragraphs } = lay(number(aligned('right')), 'ftr');
  expect(paragraphs).toHaveLength(1);
  expect(paragraphs[0]!.outOfFlow).toBe(true);
  expect(paragraphs[0]!.box.y).toBeCloseTo(0.05, 6);
  expect(story.flowHeight).toBe(0);
});

test('a frame that sizes itself holds its indents inside its width', () => {
  const ink = (props: string) => {
    const { paragraphs } = lay(number(props) + para('Foot'), 'ftr');
    expect(paragraphs[0]!.outOfFlow).toBe(true);
    expect(paragraphs[1]!.box.y).toBe(0);
    const span = paragraphs[0]!.lines[0]!.spans.find((item) => item.text.trim())!;
    return { left: span.box.x, right: span.box.x + span.box.width, width: span.box.width };
  };
  // A first-line indent of 72 pt widens a centered frame: the number sits 36 pt right of center.
  const centered = ink(aligned('center') + '<w:ind w:firstLine="1440"/>');
  expect(centered.left).toBeCloseTo((WIDTH - centered.width) / 2 + 36, 6);
  // A left indent moves the number of a right-aligned frame back to the margin; a right indent
  // keeps it that far from the margin.
  expect(ink(aligned('right') + '<w:ind w:left="360"/>').right).toBeCloseTo(WIDTH, 6);
  expect(ink(aligned('right') + '<w:ind w:right="720"/>').right).toBeCloseTo(WIDTH - 36, 6);
});

test('a right-to-left frame that sizes itself keeps its place unless it holds indents', () => {
  // `w:bidi` (§17.3.1.6) from the paragraph style, as a right-to-left document's Normal style
  // gives it; the frame names no `w:x` or `w:xAlign`, so it sits at the margin (§17.3.1.11).
  const styles = readOoxmlPart(
    `<w:styles xmlns:w="${WML_NAMESPACE_URI}"><w:style w:type="paragraph" w:styleId="Rtl">` +
      '<w:pPr><w:bidi/></w:pPr></w:style></w:styles>',
    { name: '/word/styles.xml', contentType: 'app/xml' }
  );
  if (!styles.ok) throw new Error(styles.reason);
  const frame = '<w:framePr w:wrap="around" w:vAnchor="text" w:hAnchor="margin" w:y="1"/>';
  const rtl = '<w:pStyle w:val="Rtl"/>';
  const laid = (extra: string) =>
    // The anchor paragraph is right-to-left too, so its text stays clear of the number.
    lay(number(rtl + frame + extra) + para('Foot', rtl), 'ftr', {
      styles: buildStyleCascadeTable(styles.part.root),
    }).paragraphs;
  const [plain, foot] = laid('');
  expect(plain!.outOfFlow).toBe(true);
  expect(plain!.box.x).toBe(0);
  expect(foot!.box.y).toBe(0);
  // Indents mirror in a right-to-left paragraph, so that frame keeps the ordinary flow.
  expect(laid('<w:ind w:right="360"/>').some((paragraph) => paragraph.outOfFlow)).toBe(false);
});

test('a frame of spaces alone keeps the ordinary flow', () => {
  const { paragraphs } = lay(
    `<w:p><w:pPr>${aligned('right')}</w:pPr><w:r><w:t xml:space="preserve">   </w:t></w:r></w:p>` +
      para('Foot'),
    'ftr'
  );
  expect(paragraphs.some((paragraph) => paragraph.outOfFlow)).toBe(false);
});

test('a page frame stays reachable by caret and press, and a cached relayout equals a fresh one', () => {
  const content = (head: string) =>
    para('Alpha', sheetFrame().replace('w:x="2000"', 'w:x="7000"')) + para(head);
  const cache = createParagraphLayoutCache();
  lay(content('Running head'), 'hdr', { cache });
  const retained = lay(content('Running title'), 'hdr', { cache });
  const fresh = lay(content('Running title'));
  expect(retained.paragraphs).toEqual(fresh.paragraphs);
  expect(retained.story.flowHeight).toBe(fresh.story.flowHeight);
  const { story, paragraphs } = fresh;
  const framed = byText(paragraphs, 'Alpha');
  const anchor = byText(paragraphs, 'Running title');
  const model = {
    revision: 0,
    pages: [
      {
        index: 0,
        box: { x: 0, y: 0, width: 600, height: 800 },
        contentBox: { x: 70, y: 72, width: WIDTH, height: 656 },
        fragments: [],
        header: {
          kind: 'header',
          variant: 'default',
          partName: story.partName,
          part: story.part,
          box: { x: 70, y: 30, width: WIDTH, height: story.flowHeight },
          fragments: paragraphs,
        },
      },
    ],
  } as unknown as SemanticLayout;
  const at = (x: number, y: number) =>
    hitTestFragments(model, 0, paragraphs, { x, y })?.position.paragraphId;
  const line = framed.lines[0]!.box;
  expect(at(line.x + 2, line.y + 2)).toBe(framed.paragraphId);
  const anchorLine = anchor.lines[0]!.box;
  expect(at(anchorLine.x + 2, anchorLine.y + 2)).toBe(anchor.paragraphId);
  const stops = caretStopsForBlocks(model, 0, paragraphs);
  const inFrame = stops.filter((stop) => stop.position.paragraphId === framed.paragraphId);
  expect(inFrame.length).toBeGreaterThan(1);
  for (const stop of inFrame) {
    expect(stop.x).toBeGreaterThanOrEqual(framed.box.x - 1e-6);
    expect(stop.x).toBeLessThanOrEqual(framed.box.x + framed.box.width + 1e-6);
  }
  expect(stops.some((stop) => stop.position.paragraphId === anchor.paragraphId)).toBe(true);
});

test('a frame from a style alone moves with the side margins of an even page', () => {
  const styles = readOoxmlPart(
    `<w:styles xmlns:w="${WML_NAMESPACE_URI}"><w:style w:type="paragraph" w:styleId="FrameStyle">` +
      `<w:pPr>${sheetFrame('none')}</w:pPr></w:style></w:styles>`,
    { name: '/word/styles.xml', contentType: 'app/xml' }
  );
  if (!styles.ok) throw new Error(styles.reason);
  const { story, paragraphs } = lay(
    para('Alpha', '<w:pStyle w:val="FrameStyle"/>') + para(''),
    'hdr',
    { styles: buildStyleCascadeTable(styles.part.root) }
  );
  expect(paragraphs[0]!.outOfFlow).toBe(true);
  expect(paragraphs[0]!.box.x).toBe(30);
  // Page x 100 lies 20 pt right of a 80 pt left margin on the even page.
  const even = story.withPageContext({
    ...page,
    pageNumber: 2,
    pageCount: 2,
    sectionPageCount: 2,
    marginLeft: 80,
    marginRight: 60,
  }).fragments as readonly ParagraphFragmentRecord[];
  expect(even[0]!.outOfFlow).toBe(true);
  expect(even[0]!.box.x).toBe(20);
});

test('a page-anchored footer frame lays out the same on every page and keeps caret stops', () => {
  const frame =
    '<w:framePr w:w="4000" w:h="280" w:hRule="exact" w:wrap="notBeside" w:vAnchor="page" w:hAnchor="page" w:x="2000" w:y="14800"/>';
  const content =
    `<w:p><w:pPr>${frame}</w:pPr><w:r><w:t xml:space="preserve">Page </w:t></w:r>${pageField}</w:p>` +
    para('Foot');
  const { story } = lay(content, 'ftr');
  const onPage = story.withPageContext({ ...page, pageNumber: 3, pageCount: 9 });
  const fresh = lay(content, 'ftr').story.withPageContext({ ...page, pageNumber: 3, pageCount: 9 });
  expect(onPage.fragments).toEqual(fresh.fragments);
  const paragraphs = onPage.fragments as readonly ParagraphFragmentRecord[];
  const framed = paragraphs.find((paragraph) => paragraph.outOfFlow)!;
  // Page y 740 sits above the footer's top, so the frame's story y is negative.
  expect(framed.box.y).toBeLessThan(0);
  const model = {
    revision: 0,
    pages: [
      {
        index: 0,
        box: { x: 0, y: 0, width: 600, height: 800 },
        contentBox: { x: 70, y: 72, width: WIDTH, height: 656 },
        fragments: [],
        footer: {
          kind: 'footer',
          variant: 'default',
          partName: onPage.partName,
          part: onPage.part,
          box: { x: 70, y: 800 - 30 - onPage.flowHeight, width: WIDTH, height: onPage.flowHeight },
          fragments: paragraphs,
        },
      },
    ],
  } as unknown as SemanticLayout;
  const stops = caretStopsForBlocks(model, 0, paragraphs);
  const inFrame = stops.filter((stop) => stop.position.paragraphId === framed.paragraphId);
  expect(inFrame.length).toBeGreaterThan(1);
  for (const stop of inFrame) {
    expect(stop.x).toBeGreaterThanOrEqual(framed.box.x - 1e-6);
    expect(stop.x).toBeLessThanOrEqual(framed.box.x + framed.box.width + 1e-6);
  }
});

test('an empty frame keeps a caret stop for the keyboard', () => {
  const { story, paragraphs } = lay(
    number(aligned('right')) + para('', aligned('center')) + para('Foot'),
    'ftr'
  );
  const empty = paragraphs[1]!;
  expect(empty.outOfFlow).toBe(true);
  const model = {
    revision: 0,
    pages: [
      {
        index: 0,
        box: { x: 0, y: 0, width: 600, height: 800 },
        contentBox: { x: 70, y: 72, width: WIDTH, height: 656 },
        fragments: [],
        footer: {
          kind: 'footer',
          variant: 'default',
          partName: story.partName,
          part: story.part,
          box: { x: 70, y: 800 - 30 - story.flowHeight, width: WIDTH, height: story.flowHeight },
          fragments: paragraphs,
        },
      },
    ],
  } as unknown as SemanticLayout;
  const stops = caretStopsForBlocks(model, 0, paragraphs);
  expect(stops.some((stop) => stop.position.paragraphId === empty.paragraphId)).toBe(true);
});
