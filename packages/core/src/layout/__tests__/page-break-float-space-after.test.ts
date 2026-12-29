// A paragraph that holds one floating picture (`wp:anchor`, CT_Anchor, ECMA-376 Part 1,
// §20.4.2.3) and then only a page break (`w:br`, CT_Br, §17.3.3.1), near the bottom of a page.
//
// In mode 15 a picture with square or tight wrapping (`wp:wrapSquare`, CT_WrapSquare,
// §20.4.2.17; `wp:wrapTight`, CT_WrapTight, §20.4.2.19) moves up from its paragraph offset
// (`wp:positionV`, CT_PosV, §20.4.2.11) to end at the bottom margin. The line and the space
// after it (`w:spacing`, CT_Spacing, §17.3.1.33) must both fit above the picture. Otherwise the
// paragraph moves to the next page, and its break starts one more page.
//
// Letter page, 1in margins: a 648pt content box. Lines of exact height leave the room a test
// needs. The expected pages come from synthetic controls with Liberation Sans.

import { describe, expect, test } from 'bun:test';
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
import { WML_NAMESPACE_URI } from '../../store/package/ooxml-tree.ts';
import { createLayoutSession, layoutSemanticDocument } from '../semantic-layout.ts';
import { buildStyleCascadeTable } from '../style-cascade.ts';
import { drawings, lineAt, type Layout } from './anchor-page-fit-fixtures.ts';
import { layoutContext, load } from './anchored-drawing-test-fixtures.ts';

await initializeHarfBuzz();

const bytes = new Uint8Array(
  readFileSync(new URL('../../../../fonts/assets/LiberationSans-Regular.ttf', import.meta.url))
);
const request = { family: 'Liberation Sans', weight: 400, style: 'normal' as const };
const fonts = createFontResourceSnapshot({
  epoch: 1,
  maxFontBytes: 2_000_000,
  resources: [{ request, id: request.family, bytes, hash: sha256FontBytes(bytes), faceIndex: 0 }],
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

/** 12pt document defaults. */
const styleCascade = buildStyleCascadeTable(
  load(
    `<w:styles xmlns:w="${WML_NAMESPACE_URI}"><w:docDefaults><w:rPrDefault><w:rPr><w:sz w:val="24"/></w:rPr></w:rPrDefault></w:docDefaults></w:styles>`,
    '/word/styles.xml'
  ).root
);

const PAGE = 648;
const HEIGHT = 57.55;
/** The line: 12pt Liberation Sans (`hhea` 2355 of 2048 units) at 1.15 line spacing. */
const LINE = ((1854 + 434 + 67) / 2048) * 12 * 1.15;

const RECT =
  '<wp:wrapPolygon edited="0"><wp:start x="0" y="0"/><wp:lineTo x="0" y="21600"/>' +
  '<wp:lineTo x="21600" y="21600"/><wp:lineTo x="21600" y="0"/><wp:lineTo x="0" y="0"/></wp:wrapPolygon>';
const WRAPS = {
  square: '<wp:wrapSquare wrapText="bothSides"/>',
  tight: `<wp:wrapTight wrapText="bothSides">${RECT}</wp:wrapTight>`,
  topAndBottom: '<wp:wrapTopAndBottom/>',
  none: '<wp:wrapNone/>',
};
interface Picture {
  readonly wrap?: keyof typeof WRAPS;
  readonly behind?: 0 | 1;
  readonly x?: number;
  readonly y?: number;
  readonly width?: number;
}
const emu = (pt: number) => Math.round(pt * 12_700);
function picture({ wrap = 'tight', behind = 1, x = 5.9, y = 89.75, width = 617 }: Picture = {}) {
  const extent = `cx="${emu(width)}" cy="${emu(HEIGHT)}"`;
  return (
    '<w:r><w:drawing><wp:anchor distT="0" distB="0" distL="114300" distR="114300" simplePos="0" ' +
    `relativeHeight="1" behindDoc="${behind}" locked="0" layoutInCell="1" allowOverlap="1">` +
    '<wp:simplePos x="0" y="0"/>' +
    `<wp:positionH relativeFrom="page"><wp:posOffset>${emu(x)}</wp:posOffset></wp:positionH>` +
    `<wp:positionV relativeFrom="paragraph"><wp:posOffset>${emu(y)}</wp:posOffset></wp:positionV>` +
    `<wp:extent ${extent}/>${WRAPS[wrap]}<wp:docPr id="1" name="Picture"/>` +
    '<a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture">' +
    '<pic:pic><pic:nvPicPr><pic:cNvPr id="1" name=""/><pic:cNvPicPr/></pic:nvPicPr>' +
    '<pic:blipFill><a:blip r:embed="rId1"/><a:stretch><a:fillRect/></a:stretch></pic:blipFill>' +
    `<pic:spPr><a:xfrm><a:ext ${extent}/></a:xfrm><a:prstGeom prst="rect"/></pic:spPr>` +
    '</pic:pic></a:graphicData></a:graphic></wp:anchor></w:drawing></w:r>'
  );
}

const run = (value: string) => `<w:r><w:t>${value}</w:t></w:r>`;
const pageBreak = '<w:r><w:br w:type="page"/></w:r>';
const paragraph = (content: string, after = 200, extra = '') =>
  `<w:p><w:pPr>${extra}<w:widowControl w:val="0"/><w:spacing w:before="0" w:after="${after}" w:line="276" w:lineRule="auto"/><w:rPr><w:sz w:val="22"/></w:rPr></w:pPr>${content}</w:p>`;
const target = paragraph(run('Target'), 0);
/** Two lines of exact height that leave `room` points. */
const fill = (room: number) =>
  [300, PAGE - 300 - room]
    .map(
      (height) =>
        `<w:p><w:pPr><w:spacing w:before="0" w:after="0" w:line="${Math.round(height * 20)}" w:lineRule="exact"/></w:pPr>${run('Fill')}</w:p>`
    )
    .join('');

function lay(
  body: string,
  {
    mode = 15,
    columns = 1,
    session = undefined as ReturnType<typeof createLayoutSession> | undefined,
    revision = 1,
  } = {}
): Layout {
  const part = load(
    `<w:document xmlns:w="${WML_NAMESPACE_URI}"` +
      ' xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing"' +
      ' xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"' +
      ' xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture"' +
      ' xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">' +
      `<w:body>${body}<w:sectPr><w:pgSz w:w="12240" w:h="15840"/>` +
      '<w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440" w:header="0" w:footer="0" w:gutter="0"/>' +
      `<w:cols w:num="${columns}" w:space="720"/></w:sectPr></w:body></w:document>`
  );
  return layoutSemanticDocument(part, revision, {
    compatibilityMode: mode,
    measurer,
    styleCascade,
    inlineDrawingLayout: layoutContext(part),
    session,
  });
}

/** The zero-based pages of the picture and `Target`, and the picture top in the content box. */
function placed(layout: Layout) {
  const [drawing] = drawings(layout);
  return { picture: drawing!.page, y: drawing!.y, target: lineAt(layout, 'Target')!.page };
}
const MOVED = { picture: 1, y: 89.75, target: 2 };
const LIFTED = { picture: 0, y: PAGE - HEIGHT, target: 1 };

describe('a floating picture and then only a page break in mode 15', () => {
  test.each([
    ['tight, behind the text', {}],
    ['tight, in front of the text', { behind: 0 }],
    ['square', { wrap: 'square' }],
    ['narrow', { width: 80, x: 72 }],
  ] as [string, Picture][])('%s: the space after needs room below the line', (_name, options) => {
    const at = (room: number) =>
      placed(lay(fill(room) + paragraph(picture(options) + pageBreak) + target));
    expect([68, 76, 81].map(at)).toEqual([MOVED, MOVED, MOVED]);
    expect(at(86)).toEqual(LIFTED);
  });

  test('the limit is the line height, the space after, and the picture height', () => {
    for (const after of [0, 200, 400]) {
      const needed = LINE + after / 20 + HEIGHT;
      const at = (room: number) =>
        placed(lay(fill(room) + paragraph(picture() + pageBreak, after) + target));
      expect(at(needed - 0.2)).toEqual(MOVED);
      expect(at(needed + 0.2)).toEqual(LIFTED);
    }
  });

  test('a picture that fits at its offset stays there', () => {
    // The line ends at 583.87, and the picture runs from 582 to 639.55.
    const layout = lay(fill(80) + paragraph(picture({ y: 14 }) + pageBreak) + target);
    expect(placed(layout)).toEqual({ picture: 0, y: PAGE - 80 + 14, target: 1 });
  });

  test('on a page of its own the paragraph stays and the break starts one page', () => {
    // The space after cannot fit there either, and another page gives no more room.
    const layout = lay(paragraph(picture({ y: 620 }) + pageBreak, 11_600) + target);
    expect(placed(layout)).toEqual({ picture: 0, y: PAGE - HEIGHT, target: 1 });
  });

  test('space after that contextual spacing drops needs no room', () => {
    // `w:contextualSpacing` (CT_OnOff, §17.3.1.9) between two paragraphs of one style.
    const contextual = paragraph(picture() + pageBreak).replace(
      '<w:rPr>',
      '<w:contextualSpacing/><w:rPr>'
    );
    expect(placed(lay(fill(76) + contextual + target))).toEqual(LIFTED);
  });

  test('a heading kept with the paragraph moves with it', () => {
    // `w:keepNext` (CT_OnOff, §17.3.1.15).
    const heading = paragraph(run('Heading'), 0, '<w:keepNext/>');
    const at = (room: number) => {
      const layout = lay(fill(LINE + room) + heading + paragraph(picture() + pageBreak) + target);
      return { heading: lineAt(layout, 'Heading')!.page, picture: placed(layout).picture };
    };
    expect(at(81)).toEqual({ heading: 1, picture: 1 });
    expect(at(86)).toEqual({ heading: 0, picture: 0 });
  });

  test('the paragraph moves to the next column first', () => {
    const body = fill(76) + paragraph(picture({ width: 80 }) + pageBreak) + target;
    expect(placed(lay(body, { columns: 2 }))).toEqual({ picture: 0, y: 89.75, target: 1 });
  });

  test('a retained session matches a cold layout after the space after changes', () => {
    const session = createLayoutSession();
    for (const [revision, after] of [0, 200, 0].entries()) {
      const body = fill(76) + paragraph(picture() + pageBreak, after) + target;
      const warm = lay(body, { session, revision: revision + 1 });
      expect(placed(warm)).toEqual(after ? MOVED : LIFTED);
      expect(placed(warm)).toEqual(placed(lay(body)));
      expect(warm.pages).toHaveLength(after ? 3 : 2);
    }
  });
});

describe('other paragraphs need room for the line only', () => {
  const pageOf = (body: string, mode = 15) => placed(lay(fill(76) + body + target, { mode }));

  test('a caption before the page break', () => {
    expect(pageOf(paragraph(picture({ x: 400, width: 80 }) + run('Caption') + pageBreak))).toEqual(
      LIFTED
    );
  });

  test('no page break, and a page break before the next paragraph', () => {
    expect(pageOf(paragraph(picture())).picture).toBe(0);
    // `w:pageBreakBefore` (CT_OnOff, §17.3.1.23).
    const next = paragraph(run('Target'), 0, '<w:pageBreakBefore/>');
    expect(placed(lay(fill(76) + paragraph(picture()) + next))).toEqual(LIFTED);
  });

  test('a picture with top and bottom wrapping', () => {
    expect(pageOf(paragraph(picture({ wrap: 'topAndBottom' }) + pageBreak))).toEqual(LIFTED);
  });

  test('a bordered paragraph', () => {
    // `w:pBdr` (CT_PBdr, §17.3.1.24).
    const border = '<w:left w:val="single" w:sz="4" w:space="1" w:color="000000"/>';
    const bordered = paragraph(picture() + pageBreak).replace(
      '<w:spacing',
      `<w:pBdr>${border}</w:pBdr><w:spacing`
    );
    expect(pageOf(bordered)).toEqual(LIFTED);
  });

  test('a picture without wrapping keeps its offset', () => {
    for (const behind of [0, 1] as const)
      expect(pageOf(paragraph(picture({ wrap: 'none', behind }) + pageBreak))).toEqual({
        picture: 0,
        y: PAGE - 76 + 89.75,
        target: 1,
      });
  });

  test('mode 14 keeps the paragraph on its page', () => {
    expect(pageOf(paragraph(picture() + pageBreak), 14)).toMatchObject({ picture: 0, target: 1 });
  });

  test('a page break without a picture', () => {
    const at = (room: number) =>
      lineAt(lay(fill(room) + paragraph(pageBreak) + target), 'Target')!.page;
    expect(at(20)).toBe(1);
  });
});
