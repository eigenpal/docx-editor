// A page break (`w:br`, CT_Br, ECMA-376 Part 1, §17.3.3.1, with `page` of ST_BrType, §17.18.4)
// that stands alone in its paragraph. The paragraph mark (`w:rPr`, CT_ParaRPr, §17.3.1.29) sizes
// its line, so the `w:sz` (CT_HpsMeasure, §17.3.2.38) of the mark decides whether the line fits.
//
// The room values are twips left on a 648pt page after lines of exact height (`w:spacing`,
// CT_Spacing, §17.3.1.33). The expected pages come from synthetic controls with Liberation Sans.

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
import { readOoxmlPart } from '../../store/package/ooxml-tree.ts';
import {
  DEFAULT_DRAWING_PROJECTION_LIMITS,
  indexInlineDrawingProjectionsInPart,
  projectDrawing,
} from '../../store/package/drawing-projection.ts';
import { createLayoutSession, layoutSemanticDocument } from '../semantic-layout.ts';
import type { ParagraphFragmentRecord, SemanticLayout } from '../semantic-records.ts';
import { buildStyleCascadeTable } from '../style-cascade.ts';

await initializeHarfBuzz();

const OWNER = '/word/document.xml';
const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const WP = 'http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing';
const A = 'http://schemas.openxmlformats.org/drawingml/2006/main';
const WPS = 'http://schemas.microsoft.com/office/word/2010/wordprocessingShape';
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

function part(xml: string, name = OWNER) {
  const parsed = readOoxmlPart(xml, { name, contentType: 'app/xml' });
  if (!parsed.ok) throw new Error(parsed.reason);
  return parsed.part;
}

/** 12pt document defaults. */
const cascade = (mode: number, compat = '') =>
  buildStyleCascadeTable(
    part(
      `<w:styles xmlns:w="${W}"><w:docDefaults><w:rPrDefault><w:rPr><w:sz w:val="24"/></w:rPr></w:rPrDefault></w:docDefaults></w:styles>`,
      '/word/styles.xml'
    ).root,
    undefined,
    part(
      `<w:settings xmlns:w="${W}"><w:compat>${compat}<w:compatSetting w:name="compatibilityMode" w:uri="http://schemas.microsoft.com/office/word" w:val="${mode}"/></w:compat></w:settings>`,
      '/word/settings.xml'
    ).root
  );

const size = (value?: number) =>
  value === undefined ? '' : `<w:rPr><w:sz w:val="${value}"/></w:rPr>`;
const run = (content: string, value?: number) => `<w:r>${size(value)}${content}</w:r>`;
const text = (value: string) => `<w:t>${value}</w:t>`;
const pageBreak = '<w:br w:type="page"/>';
const spaced = (content: string, mark?: number, before = 0) =>
  `<w:p><w:pPr><w:spacing w:before="${before}" w:after="0" w:line="240" w:lineRule="auto"/>${size(mark)}</w:pPr>${content}</w:p>`;
const target = spaced(run(text('Target')));

const PAGE = 12960;
const FILLERS = 12;
/** Lines of exact height that leave `room` twips, with `after` below the last one. */
function fill(room: number, after = 0): string {
  const heights = Array.from({ length: FILLERS - 1 }, () => 1000);
  heights.push(PAGE - 1000 * (FILLERS - 1) - room);
  return heights
    .map(
      (height, index) =>
        `<w:p><w:pPr><w:spacing w:before="0" w:after="${index === FILLERS - 1 ? after : 0}" w:line="${height}" w:lineRule="exact"/></w:pPr>${run(text('Fill'))}</w:p>`
    )
    .join('');
}
const documentOf = (body: string, columns = '') =>
  part(
    `<w:document xmlns:w="${W}" xmlns:wp="${WP}" xmlns:a="${A}" xmlns:wps="${WPS}"><w:body>${body}` +
      `<w:sectPr><w:pgSz w:w="12240" w:h="15840"/><w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440" w:header="0" w:footer="0" w:gutter="0"/>${columns}</w:sectPr>` +
      '</w:body></w:document>'
  );

function lay(body: string, mode = 15, compat = '', columns = ''): SemanticLayout {
  const document = documentOf(body, columns);
  const projections = indexInlineDrawingProjectionsInPart(document);
  return layoutSemanticDocument(document, 1, {
    measurer,
    compatibilityMode: mode,
    styleCascade: cascade(mode, compat),
    inlineDrawingLayout: {
      ownerPartName: OWNER,
      projectionForAtom: (atomId) => projections.get(atomId) ?? null,
      project: (node) =>
        projections.get(node.id) ??
        projectDrawing(node, {
          ownerPartName: OWNER,
          supportedMcRequires: new Set<string>(),
          limits: DEFAULT_DRAWING_PROJECTION_LIMITS,
        }),
      resourceOf: () => ({ kind: 'missing', relationshipId: '' }),
    },
  });
}

/** The one-based page that holds the text `Target`. */
const targetPage = (layout: SemanticLayout): number =>
  1 +
  layout.pages.findIndex((page) =>
    page.fragments.some(
      (fragment) =>
        fragment.kind === 'paragraph' &&
        fragment.lines.some((line) =>
          line.spans
            .map((span) => span.text)
            .join('')
            .includes('Target')
        )
    )
  );

/** The first fragment of the paragraph after the fillers. */
function breakFragment(layout: SemanticLayout): ParagraphFragmentRecord {
  for (const page of layout.pages)
    for (const fragment of page.fragments)
      if (fragment.kind === 'paragraph' && fragment.paragraphId.endsWith(`#0.0.${FILLERS}`))
        return fragment;
  throw new Error('Missing break paragraph');
}

/** Single-spaced line height of the test font, from its `hhea` table (2048 units per em). */
const lineHeight = (sizePt: number) => ((1854 + 434 + 67) / 2048) * sizePt;

for (const mode of [14, 15]) {
  describe(`an isolated page break in compatibility mode ${mode}`, () => {
    test('a larger mark needs its own line height, without the space before', () => {
      const page = (room: number) =>
        targetPage(lay(fill(room) + spaced(run(pageBreak), 28, 80) + target, mode));
      expect([276, 300, 321].map(page)).toEqual([3, 3, 3]);
      expect(page(322)).toBe(2);
    });

    test.each([
      // Mark size, run size, and the pages of `Target` by the room in twips.
      [28, 20, { 241: 3, 290: 3, 320: 3, 324: 2 }],
      [28, undefined, { 241: 3, 290: 3, 320: 3, 324: 2 }],
      [20, 28, { 241: 2, 290: 2, 320: 2, 324: 2 }],
      [undefined, 20, { 241: 3, 290: 2 }],
      [undefined, 28, { 241: 3, 290: 2 }],
      [undefined, undefined, { 275: 3, 277: 2 }],
    ] as const)('mark %p with break run %p follows the mark', (mark, breakRun, pages) => {
      for (const [room, page] of Object.entries(pages))
        expect([
          room,
          targetPage(
            lay(fill(Number(room)) + spaced(run(pageBreak, breakRun), mark) + target, mode)
          ),
        ]).toEqual([room, page]);
    });

    test('the space after the paragraph above moves the limit', () => {
      const page = (room: number) =>
        targetPage(lay(fill(room, 80) + spaced(run(pageBreak), 28) + target, mode));
      expect(page(321 + 80)).toBe(3);
      expect(page(322 + 80)).toBe(2);
    });
  });
}

test('the break keeps its run style on a line of the mark height', () => {
  const line = breakFragment(lay(fill(400) + spaced(run(pageBreak, 20), 28) + target)).lines[0]!;
  expect(line.box.height).toBeCloseTo(lineHeight(14), 1);
  expect(line.spans.map((span) => span.style.fontSizePt)).toEqual([10]);
});

test('a retained session matches a cold layout after the mark size changes', () => {
  const session = createLayoutSession();
  for (const [revision, mark] of [24, 28, 24].entries()) {
    const document = documentOf(fill(300) + spaced(run(pageBreak), mark) + target);
    const options = { measurer, compatibilityMode: 15, styleCascade: cascade(15) };
    const warm = layoutSemanticDocument(document, revision, { ...options, session });
    expect(warm.pages).toEqual(layoutSemanticDocument(document, revision, options).pages);
    expect(targetPage(warm)).toBe(mark === 28 ? 3 : 2);
  }
});

describe('content that keeps the size of the break run', () => {
  const height = (layout: SemanticLayout) => breakFragment(layout).lines[0]!.box.height;

  test('text before the break sizes its line', () => {
    const mixed = spaced(run(text('Lead')) + run(pageBreak), 28);
    const layout = lay(fill(300) + mixed + target);
    expect(height(layout)).toBeCloseTo(lineHeight(12), 1);
    expect(targetPage(layout)).toBe(2);
  });

  test('two breaks', () => {
    const twice = spaced(run(pageBreak) + run(pageBreak), 28);
    const layout = lay(fill(300) + twice + target);
    expect(height(layout)).toBeCloseTo(lineHeight(12), 1);
    expect(targetPage(layout)).toBe(3);
  });

  test('a column break', () => {
    const column = spaced(run('<w:br w:type="column"/>'), 28);
    const columns = '<w:cols w:num="2" w:space="200"/>';
    expect(height(lay(fill(400) + column + target, 15, '', columns))).toBeCloseTo(
      lineHeight(12),
      1
    );
  });

  // `w:splitPgBreakAndParaMark` (CT_OnOff, ECMA-376 Part 4, §14.8.3.38).
  test('a legacy mark that starts the next page', () => {
    const body = fill(300) + spaced(run(pageBreak), 28) + target;
    const layout = lay(body, 14, '<w:splitPgBreakAndParaMark/>');
    expect(height(layout)).toBeCloseTo(lineHeight(12), 1);
    expect(targetPage(layout)).toBe(2);
  });

  test('a smaller break run beside an anchored drawing', () => {
    const shape =
      '<w:drawing><wp:anchor distT="0" distB="0" distL="0" distR="0" simplePos="0" relativeHeight="1" behindDoc="0" locked="1" layoutInCell="1" allowOverlap="1">' +
      '<wp:simplePos x="0" y="0"/><wp:positionH relativeFrom="page"><wp:posOffset>2540000</wp:posOffset></wp:positionH>' +
      '<wp:positionV relativeFrom="paragraph"><wp:posOffset>0</wp:posOffset></wp:positionV>' +
      '<wp:extent cx="12700" cy="12700"/><wp:wrapNone/><wp:docPr id="7" name="shape"/>' +
      `<a:graphic><a:graphicData uri="${WPS}"><wps:wsp><wps:cNvSpPr/><wps:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="12700" cy="12700"/></a:xfrm>` +
      '<a:prstGeom prst="rect"><a:avLst/></a:prstGeom></wps:spPr><wps:bodyPr/></wps:wsp></a:graphicData></a:graphic></wp:anchor></w:drawing>';
    const layout = lay(fill(300) + spaced(run(shape) + run(pageBreak), 28) + target);
    expect(height(layout)).toBeCloseTo(lineHeight(12), 1);
    expect(targetPage(layout)).toBe(2);
  });
});

test('a table cell and a text frame still ignore the break', () => {
  const lone = spaced(run(pageBreak), 28);
  const cell = `<w:tbl><w:tblPr/><w:tblGrid><w:gridCol w:w="3000"/></w:tblGrid><w:tr><w:tc>${lone}</w:tc></w:tr></w:tbl>`;
  // `w:framePr` (CT_FramePr, §17.3.1.11). Page breaks are ignored in frames (§17.18.4).
  const frame = lone.replace(
    '<w:pPr>',
    '<w:pPr><w:framePr w:w="1000" w:x="6000" w:y="0" w:vAnchor="text"/>'
  );
  for (const content of [cell, frame]) {
    const layout = lay(content + target);
    expect(layout.pages).toHaveLength(1);
    expect(targetPage(layout)).toBe(1);
  }
});
