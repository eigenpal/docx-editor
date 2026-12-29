// A picture alone in a page-positioned text frame (`w:framePr`, CT_FramePr, ECMA-376 Part 1
// §17.3.1.11) at the top of a header (`w:hdr`, CT_HdrFtr, §17.10.4). The frame takes no header
// room, and header and body lines wrap around the authored frame box in compatibility mode 15.

import { describe, expect, test } from 'bun:test';
import { serializeOoxmlPart } from '../../store/package/ooxml-tree.ts';
import { paintSemanticLayout } from '../../output/semantic-paint.ts';
import { createFixedMeasurer } from '../fixed-measurer.ts';
import { layoutHeaderFooterStory } from '../hf-layout.ts';
import { layoutSemanticDocument } from '../semantic-layout.ts';
import type {
  PageFurniture,
  PageGeometry,
  PageRecord,
  ParagraphFragmentRecord,
} from '../semantic-records.ts';
import { layoutContext, load } from './anchored-drawing-test-fixtures.ts';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const NAMESPACES =
  `xmlns:w="${W}" xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" ` +
  'xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" ' +
  'xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture" ' +
  'xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"';
const PIC = 'http://schemas.openxmlformats.org/drawingml/2006/picture';
const HEADER = '/word/header1.xml';
const CHAR = 5;
const LINE = 12;
const MARGIN = 72;
/** The header's top on the sheet. */
const DISTANCE = 25;
const measurer = createFixedMeasurer(CHAR, LINE);

const inline = (size: number, extra = '') => {
  const emu = Math.round(size * 12700);
  return (
    '<w:drawing><wp:inline distT="0" distB="0" distL="0" distR="0">' +
    `<wp:extent cx="${emu}" cy="${emu}"/><wp:docPr id="1" name="seal"/>` +
    `<a:graphic><a:graphicData uri="${PIC}"><pic:pic><pic:nvPicPr><pic:cNvPr id="1" name="seal"/>` +
    '<pic:cNvPicPr/></pic:nvPicPr><pic:blipFill><a:blip r:embed="rId1"/></pic:blipFill><pic:spPr>' +
    `<a:xfrm><a:off x="0" y="0"/><a:ext cx="${emu}" cy="${emu}"/></a:xfrm>` +
    `<a:prstGeom prst="rect"/></pic:spPr></pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing>${extra}`
  );
};
/** The size at which one character measures `CHAR` by `LINE` points. */
const SIZE = '<w:rPr><w:sz w:val="22"/></w:rPr>';
const run = (text: string) => (text ? `<w:r>${SIZE}<w:t>${text}</w:t></w:r>` : '');
const centered = (text: string, tabs = '') =>
  `<w:p><w:pPr>${tabs}<w:spacing w:before="0" w:after="0"/><w:jc w:val="center"/>${SIZE}</w:pPr>` +
  `${run(text)}</w:p>`;
const body = (text: string) =>
  `<w:p><w:pPr><w:spacing w:before="0" w:after="0"/></w:pPr>${run(text)}</w:p>`;
const LINES = ['Prior', 'Registration', 'Details', 'End'];

interface Options {
  readonly frame?: Readonly<Record<string, string | undefined>>;
  readonly picture?: number;
  /** Markup after the drawing, inside its run. */
  readonly after?: string;
  /** The whole frame paragraph's own properties after `w:framePr`. */
  readonly properties?: string;
  /** Replaces the four centered header lines. */
  readonly ordinary?: string;
  readonly mode?: number;
  readonly top?: number;
  readonly root?: 'hdr' | 'ftr';
}

function lay(options: Options = {}) {
  const attributes = {
    w: '2160',
    h: '1584',
    hRule: 'exact',
    wrap: 'auto',
    vAnchor: 'page',
    hAnchor: 'page',
    x: '720',
    y: '720',
    ...options.frame,
  };
  const frame = Object.entries(attributes)
    .filter(([, value]) => value !== undefined)
    .map(([name, value]) => `w:${name}="${value}"`)
    .join(' ');
  const root = options.root ?? 'hdr';
  const part = load(
    `<w:${root} ${NAMESPACES}><w:p><w:pPr><w:framePr ${frame}/>${options.properties ?? ''}</w:pPr>` +
      `<w:r>${inline(options.picture ?? 72, options.after)}</w:r></w:p>` +
      `${options.ordinary ?? LINES.map((text) => centered(text)).join('')}</w:${root}>`,
    HEADER
  );
  const before = serializeOoxmlPart(part);
  const top = options.top ?? 36;
  const compatibilityMode = options.mode ?? 15;
  const story = layoutHeaderFooterStory(
    part,
    612 - 2 * MARGIN,
    measurer,
    'header-picture-frame-test',
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    layoutContext(part, HEADER),
    undefined,
    undefined,
    {
      pageNumber: 1,
      pageWidth: 612,
      pageHeight: 792,
      marginLeft: MARGIN,
      marginRight: MARGIN,
      marginTop: top,
      marginBottom: MARGIN,
      storyDistance: DISTANCE,
    },
    undefined,
    { compatibilityMode }
  );
  const geometry: PageGeometry = {
    width: 612,
    height: 792,
    margin: { top, right: MARGIN, bottom: MARGIN, left: MARGIN },
    headerDistance: DISTANCE,
    footerDistance: DISTANCE,
  };
  const stories = new Map([['default', story]]) as PageFurniture['headers'];
  const furniture: PageFurniture = {
    titlePage: false,
    evenAndOddHeaders: false,
    headers: root === 'hdr' ? stories : new Map(),
    footers: root === 'ftr' ? stories : new Map(),
  };
  const document = load(
    `<w:document xmlns:w="${W}"><w:body>${['Target', 'Entry0', 'Entry1', 'Entry2', 'Entry3']
      .map(body)
      .join('')}</w:body></w:document>`
  );
  const layout = layoutSemanticDocument(document, 1, {
    measurer,
    geometry,
    furniture,
    compatibilityMode,
  });
  expect(serializeOoxmlPart(part)).toBe(before);
  return { story, layout, page: layout.pages[0]! };
}

const paragraphs = (story: { readonly fragments: readonly unknown[] } | undefined) =>
  (story?.fragments ?? []) as readonly ParagraphFragmentRecord[];

/** Every text line, with the left edge of its ink and its top on the sheet. */
function lines(page: PageRecord): Record<string, { readonly x: number; readonly y: number }> {
  const found: Record<string, { x: number; y: number }> = {};
  const read = (fragments: readonly ParagraphFragmentRecord[], x: number, y: number) => {
    for (const fragment of fragments)
      for (const line of fragment.lines ?? []) {
        const text = line.spans.map((span) => span.text).join('');
        if (text) found[text] = { x: x + line.spans[0]!.box.x, y: y + line.box.y };
      }
  };
  const { header } = page;
  if (header) read(paragraphs(header), header.box.x - page.box.x, header.box.y - page.box.y);
  read(paragraphs(page), page.contentBox.x - page.box.x, page.contentBox.y - page.box.y);
  return found;
}

/** The picture's box on the sheet. */
function picture(page: PageRecord) {
  const drawing = paragraphs(page.header).flatMap((fragment) =>
    fragment.lines.flatMap((line) => line.drawings ?? [])
  );
  expect(drawing).toHaveLength(1);
  const { paintBounds: box } = drawing[0]!;
  return { ...box, x: box.x + page.header!.box.x, y: box.y + page.header!.box.y };
}

const width = (text: string) => text.length * CHAR;
/** The left edge of centered text between two sheet positions. */
const between = (left: number, right: number, text: string) => (left + right - width(text)) / 2;

/** The right edge of the frame, one twip before its authored place. */
const FRAME_RIGHT = 143.95;

describe('a picture frame at the top of a header', () => {
  for (const wrap of ['auto', 'around', undefined])
    test(`text wraps around the frame box with wrap ${wrap ?? 'omitted'}`, () => {
      const { story, page } = lay({ frame: { wrap } });
      const box = picture(page);
      expect(box.x).toBeCloseTo(36, 6);
      expect(box.y).toBeCloseTo(36, 6);
      expect(box.width).toBeCloseTo(72, 6);
      expect(box.height).toBeCloseTo(72, 6);
      // The frame reserves no header line.
      expect(story.flowHeight).toBeCloseTo(4 * LINE, 6);
      const at = lines(page);
      // The first header line ends at 37, and the frame starts at 36.
      for (const [index, text] of LINES.entries()) {
        expect(at[text]!.x).toBeCloseTo(between(FRAME_RIGHT, 540, text), 4);
        expect(at[text]!.y).toBeCloseTo(DISTANCE + index * LINE, 6);
      }
      // The body starts under the header text. The frame ends at 115.2, below the picture.
      expect(at.Target!.y).toBeCloseTo(DISTANCE + 4 * LINE, 6);
      for (const text of ['Target', 'Entry0', 'Entry1', 'Entry2'])
        expect(at[text]!.x).toBeCloseTo(FRAME_RIGHT, 4);
      expect(at.Entry2!.y).toBeCloseTo(109, 6);
      expect(at.Entry3!.x).toBeCloseTo(MARGIN, 6);
      expect(at.Entry3!.y).toBeCloseTo(121, 6);
    });

  test('a frame that wraps no text leaves every line in place', () => {
    const { page } = lay({ frame: { wrap: 'none' } });
    expect(picture(page).x).toBeCloseTo(36, 6);
    const at = lines(page);
    expect(at.Prior!.x).toBeCloseTo(between(72, 540, 'Prior'), 6);
    expect(at.Target!.x).toBeCloseTo(MARGIN, 6);
    expect(at.Target!.y).toBeCloseTo(DISTANCE + 4 * LINE, 6);
  });

  test('the frame place moves the passage', () => {
    // At the sheet edge the frame keeps its authored right edge.
    const edge = lines(lay({ frame: { x: '0' } }).page);
    expect(edge.Prior!.x).toBeCloseTo(between(108, 540, 'Prior'), 6);
    expect(edge.Target!.x).toBeCloseTo(108, 6);
    // With room on its left, the first passage takes the text.
    const middle = lines(lay({ frame: { x: '3500' } }).page);
    expect(middle.Prior!.x).toBeCloseTo(between(72, 174.95, 'Prior'), 4);
    expect(middle.Target!.x).toBeCloseTo(MARGIN, 6);
    // Below the header text, only body lines wrap.
    const low = lines(lay({ frame: { y: '1500' } }).page);
    expect(low.End!.x).toBeCloseTo(between(72, 540, 'End'), 6);
    expect(low.Entry0!.x).toBeCloseTo(FRAME_RIGHT, 4);
  });

  test('the authored height and not the picture sets the wrap', () => {
    const shorter = lines(lay({ frame: { h: '1200' }, picture: 50 }).page);
    // The frame ends at 96: Entry1 starts at 97.
    expect(shorter.Entry0!.x).toBeCloseTo(FRAME_RIGHT, 4);
    expect(shorter.Entry1!.x).toBeCloseTo(MARGIN, 6);
    const small = lay({ picture: 12 });
    expect(picture(small.page).height).toBeCloseTo(12, 6);
    expect(lines(small.page)).toEqual(lines(lay().page));
  });

  test('a body below the frame keeps its margin', () => {
    const at = lines(lay({ top: 144 }).page);
    expect(at.Prior!.x).toBeCloseTo(between(FRAME_RIGHT, 540, 'Prior'), 4);
    expect(at.Target!.x).toBeCloseTo(MARGIN, 6);
    expect(at.Target!.y).toBeCloseTo(144, 6);
  });

  test('a tall picture, unused tab stops and a blank last line keep the same wrap', () => {
    const tabs =
      '<w:tabs><w:tab w:val="center" w:pos="4320"/><w:tab w:val="right" w:pos="8640"/></w:tabs>';
    const { story, page } = lay({
      picture: 78.75,
      ordinary: LINES.map((text) => centered(text, tabs)).join('') + centered(''),
    });
    expect(picture(page).height).toBeCloseTo(78.75, 2);
    expect(story.flowHeight).toBeCloseTo(5 * LINE, 6);
    const at = lines(page);
    expect(at.Prior!.x).toBeCloseTo(between(FRAME_RIGHT, 540, 'Prior'), 4);
    expect(at.Target!.y).toBeCloseTo(DISTANCE + 5 * LINE, 6);
    expect(at.Target!.x).toBeCloseTo(FRAME_RIGHT, 4);
  });

  test('the picture paints once, unclipped, at the frame place', () => {
    const { layout } = lay();
    const container = document.createElement('div');
    paintSemanticLayout(container, layout, { scale: 1 });
    const pictures = container.querySelectorAll<HTMLElement>(
      '[data-docx-hf] [data-drawing-node-id]'
    );
    expect(pictures).toHaveLength(1);
    // Sum the offsets of the positioned boxes between the picture and its page.
    let left = 0;
    let top = 0;
    let element: HTMLElement | null = pictures[0]!;
    expect(element.style.width).toBe('72px');
    expect(element.style.height).toBe('72px');
    const frame = element.closest<HTMLElement>('.docx-paragraph-fragment')!;
    expect(frame.style.overflow).toBe('hidden');
    expect(Number.parseFloat(frame.style.width)).toBeCloseTo(108, 4);
    expect(Number.parseFloat(frame.style.height)).toBeCloseTo(79.2, 4);
    for (; element && !element.hasAttribute('data-page-index'); element = element.parentElement) {
      left += Number.parseFloat(element.style.left) || 0;
      top += Number.parseFloat(element.style.top) || 0;
    }
    expect(element).not.toBeNull();
    expect(left).toBeCloseTo(36, 4);
    expect(top).toBeCloseTo(36, 4);
    expect(container.textContent).toContain('Registration');
  });

  test('a page context keeps the same header', () => {
    const { story } = lay();
    const even = story.withPageContext({
      pageNumber: 2,
      totalPages: 3,
      marginLeft: 90,
      marginRight: 54,
      storyTop: DISTANCE,
      contentInsetTop: 73,
      contentInsetBottom: MARGIN,
    } as Parameters<typeof story.withPageContext>[0]);
    expect(even.flowHeight).toBeCloseTo(story.flowHeight, 6);
    // The frame keeps its place on the sheet when the side margins change.
    expect(paragraphs(even)[0]!.box.x).toBeCloseTo(36 - 90, 6);
    expect(paragraphs(story)[0]!.box.x).toBeCloseTo(36 - MARGIN, 6);
  });
});

describe('headers outside the picture frame lane keep the ordinary flow', () => {
  const inFlow = (options: Options) => {
    const { story, page } = lay(options);
    const [first] = paragraphs(story);
    expect(first!.outOfFlow).toBeUndefined();
    expect(first!.lines.flatMap((line) => line.drawings ?? [])).toHaveLength(1);
    const at = lines(page);
    expect(at.Target!.x).toBeCloseTo(MARGIN, 6);
    return { story, at };
  };

  test('before compatibility mode 15', () => {
    const { story } = inFlow({ mode: 14 });
    expect(story.flowHeight).toBeGreaterThan(72 + 4 * LINE - 1);
  });

  test('a frame with text beside its picture', () => {
    const { at } = inFlow({ after: '<w:t>Note</w:t>' });
    expect(at.Note).toBeDefined();
  });

  const frames: Record<string, Options> = {
    'a picture taller than its frame': { picture: 90 },
    'a frame past the sheet edge': { frame: { x: '11000' } },
    'a frame above the sheet': { frame: { y: '-200' } },
    'a frame that grows with its content': { frame: { hRule: 'atLeast' } },
    'a frame without a width': { frame: { w: undefined } },
    'a frame aligned on the page': { frame: { x: undefined, xAlign: 'left' } },
    'a frame anchored to the margin': { frame: { hAnchor: 'margin' } },
    'a frame across the column': { frame: { x: '0', w: '12240' } },
    'a tracked paragraph mark': {
      properties: '<w:rPr><w:ins w:id="1" w:author="Reviewer"/></w:rPr>',
    },
    'a frame with a border': {
      properties: '<w:pBdr><w:top w:val="single" w:sz="4" w:space="1" w:color="auto"/></w:pBdr>',
    },
  };
  for (const [name, options] of Object.entries(frames)) test(name, () => void inFlow(options));

  test('a header that holds a table or no ordinary paragraph', () => {
    const cell = `<w:tc><w:tcPr><w:tcW w:w="4000" w:type="dxa"/></w:tcPr>${centered('Cell')}</w:tc>`;
    inFlow({
      ordinary: `<w:tbl><w:tblPr/><w:tblGrid><w:gridCol w:w="4000"/></w:tblGrid><w:tr>${cell}</w:tr></w:tbl>${centered('End')}`,
    });
    inFlow({ ordinary: '' });
  });

  test('a header with another frame or a wrapping object', () => {
    const frame = '<w:framePr w:w="2160" w:hAnchor="page" w:vAnchor="page" w:x="8000" w:y="720"/>';
    inFlow({ ordinary: `<w:p><w:pPr>${frame}</w:pPr>${run('Side')}</w:p>${centered('End')}` });
    const emu = 40 * 12700;
    const float =
      '<w:p><w:r><w:drawing><wp:anchor distT="0" distB="0" distL="0" distR="0" simplePos="0" behindDoc="0" ' +
      'locked="0" allowOverlap="1" layoutInCell="1" relativeHeight="1"><wp:simplePos x="0" y="0"/>' +
      `<wp:positionH relativeFrom="page"><wp:posOffset>${400 * 12700}</wp:posOffset></wp:positionH>` +
      '<wp:positionV relativeFrom="paragraph"><wp:posOffset>0</wp:posOffset></wp:positionV>' +
      `<wp:extent cx="${emu}" cy="${emu}"/><wp:wrapSquare wrapText="bothSides"/><wp:docPr id="2" name="float"/>` +
      `<a:graphic><a:graphicData uri="${PIC}"><pic:pic><pic:nvPicPr><pic:cNvPr id="2" name="float"/><pic:cNvPicPr/></pic:nvPicPr>` +
      '<pic:blipFill><a:blip r:embed="rId1"/></pic:blipFill><pic:spPr><a:xfrm><a:off x="0" y="0"/>' +
      `<a:ext cx="${emu}" cy="${emu}"/></a:xfrm><a:prstGeom prst="rect"/></pic:spPr></pic:pic></a:graphicData></a:graphic></wp:anchor></w:drawing></w:r></w:p>`;
    const { story } = inFlow({ ordinary: float + centered('End') });
    expect(story.anchoredDrawings).toHaveLength(1);
  });

  test('a footer', () => {
    const { story } = lay({ root: 'ftr' });
    expect(paragraphs(story)[0]!.outOfFlow).toBeUndefined();
  });
});
