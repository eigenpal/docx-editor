// A picture whose `wp:positionV/@relativeFrom` (CT_PosV, ECMA-376 Part 1 §20.4.2.11) changes from
// `margin` to `paragraph` (ST_RelFromV, §20.4.3.5) changes which lines its band reaches. A
// page-framed band also moves the lines before its anchor. A paragraph-relative band moves only
// the lines after it. An edit seeds the exclusion reflow with the zones of the previous pages.
// The seed compared equal to the zones the edit collected, because both bands sat at the same
// place. The warm layout then kept lines that only the old page-framed band had moved.

import { describe, expect, test } from 'bun:test';
import { readOoxmlPart, TreeDocumentStore, type OoxmlPart } from '../../store/index.ts';
import type { ExclusionZone } from '../drawing-exclusion.ts';
import { exclusionLayoutToken, exclusionMapsEqual } from '../drawing-exclusion.ts';
import { createSessionBreakCache } from '../layout-cache.ts';
import { createLayoutSession, type LayoutSession } from '../layout-session.ts';
import { createFixedMeasurer, layoutSemanticDocument } from '../semantic-layout.ts';
import { paragraphFragmentsOf, type PageRecord } from '../semantic-records.ts';
import { buildStyleCascadeTable } from '../style-cascade.ts';
import { layoutContext, load } from './anchored-drawing-test-fixtures.ts';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const WP = 'http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing';
const A = 'http://schemas.openxmlformats.org/drawingml/2006/main';
const PIC = 'http://schemas.openxmlformats.org/drawingml/2006/picture';
const R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const EMU_PER_PT = 12700;
const measurer = createFixedMeasurer(6, 14);

function stylesPart(): OoxmlPart {
  const result = readOoxmlPart(
    `<w:styles xmlns:w="${W}"><w:docDefaults><w:pPrDefault><w:pPr>` +
      '<w:spacing w:before="120" w:after="160" w:line="240" w:lineRule="auto"/>' +
      '</w:pPr></w:pPrDefault></w:docDefaults>' +
      '<w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/></w:style>' +
      '<w:style w:type="table" w:default="1" w:styleId="TableNormal"><w:name w:val="Normal Table"/></w:style>' +
      '</w:styles>',
    {
      name: '/word/styles.xml',
      contentType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml',
    }
  );
  if (!result.ok) throw new Error(result.reason);
  return result.part;
}
const styleCascade = buildStyleCascadeTable(stylesPart().root);

function anchor(o: {
  id: number;
  relativeFromV: 'page' | 'margin';
  yPt: number;
  wrap: string;
}): string {
  const emu = (pt: number) => Math.round(pt * EMU_PER_PT);
  return (
    '<w:r><w:drawing>' +
    `<wp:anchor distT="0" distB="0" distL="57150" distR="57150" simplePos="0" behindDoc="0" locked="0" layoutInCell="1" allowOverlap="1" relativeHeight="${o.id}">` +
    '<wp:simplePos x="0" y="0"/>' +
    `<wp:positionH relativeFrom="page"><wp:posOffset>${emu(18)}</wp:posOffset></wp:positionH>` +
    `<wp:positionV relativeFrom="${o.relativeFromV}"><wp:posOffset>${emu(o.yPt)}</wp:posOffset></wp:positionV>` +
    `<wp:extent cx="${emu(200)}" cy="${emu(20)}"/>${o.wrap}<wp:docPr id="${o.id}" name="pic${o.id}"/>` +
    `<a:graphic><a:graphicData uri="${PIC}"><pic:pic><pic:nvPicPr><pic:cNvPr id="${o.id}" name=""/><pic:cNvPicPr/></pic:nvPicPr>` +
    '<pic:blipFill><a:blip r:embed="rId1"/><a:stretch><a:fillRect/></a:stretch></pic:blipFill>' +
    `<pic:spPr><a:xfrm><a:ext cx="${emu(200)}" cy="${emu(20)}"/></a:xfrm><a:prstGeom prst="rect"/></pic:spPr>` +
    '</pic:pic></a:graphicData></a:graphic></wp:anchor></w:drawing></w:r>'
  );
}

const paragraph = (text: string, runs = '') =>
  `<w:p><w:r><w:t xml:space="preserve">${text}</w:t></w:r>${runs}</w:p>`;
const cell = (text: string) =>
  `<w:tc><w:tcPr><w:tcW w:w="800" w:type="dxa"/></w:tcPr>${paragraph(text)}</w:tc>`;
const words = (count: number) => 'word '.repeat(count).trim() + '.';

/**
 * Two columns on a small sheet. The last paragraph holds a square-wrapped picture at 54.4 pt
 * from the top margin. That band crosses the second line of the paragraph before it (P7), in the
 * same column, and moves that line below the band.
 */
function documentXml(): string {
  const table =
    '<w:tbl><w:tblPr><w:tblW w:w="1600" w:type="dxa"/><w:tblLayout w:type="fixed"/></w:tblPr>' +
    '<w:tblGrid><w:gridCol w:w="800"/><w:gridCol w:w="800"/></w:tblGrid>' +
    `<w:tr>${cell('T0.0a ')}${cell('T0.0b cell cell cell cell cell ')}</w:tr>` +
    `<w:tr>${cell('T0.4a ')}${cell('T0.4b ell ')}</w:tr></w:tbl>`;
  const body =
    table +
    paragraph(`P4 ${words(7)}`) +
    paragraph(`P5 ${words(10)}`) +
    paragraph(
      `P6 ${words(19)}`,
      anchor({ id: 2, relativeFromV: 'page', yPt: 94.95, wrap: '<wp:wrapTopAndBottom/>' })
    ) +
    paragraph(`P7 ${words(10)}`) +
    paragraph(
      `P8 ${words(10)}`,
      anchor({
        id: 3,
        relativeFromV: 'margin',
        yPt: 54.4,
        wrap: '<wp:wrapSquare wrapText="largest"/>',
      })
    );
  return (
    `<w:document xmlns:w="${W}" xmlns:wp="${WP}" xmlns:a="${A}" xmlns:pic="${PIC}" xmlns:r="${R}"><w:body>${body}` +
    '<w:sectPr><w:pgSz w:w="6000" w:h="5200"/>' +
    '<w:pgMar w:top="360" w:right="360" w:bottom="360" w:left="360" w:header="200" w:footer="200"/>' +
    '<w:cols w:num="2" w:space="360"/></w:sectPr></w:body></w:document>'
  );
}

type TreeNode = { kind: string; id: string; children?: TreeNode[] };
function drawingIds(node: TreeNode, out: string[] = []): string[] {
  if (node.kind === 'drawing') out.push(node.id);
  for (const child of node.children ?? []) drawingIds(child, out);
  return out;
}

function layout(part: OoxmlPart, revision: number, session?: LayoutSession, cache?: unknown) {
  return layoutSemanticDocument(part, revision, {
    measurer,
    styleCascade,
    compatibilityMode: 15,
    inlineDrawingLayout: layoutContext(part),
    ...(session ? { session, producer: 'fixed' } : {}),
    ...(cache ? { cache: cache as never } : {}),
  }).pages;
}

/** The top of line `index` of the first fragment of `paragraphId` on the second page. */
function lineTop(pages: readonly PageRecord[], paragraphId: string, index: number): number {
  const fragment = paragraphFragmentsOf(pages[1]!).find(
    (f) => f.paragraphId === paragraphId && f.fragmentIndex === 0
  );
  return fragment!.lines[index]!.box.y;
}

describe('seeded exclusion zones keep their reach', () => {
  test('a picture that changes from margin to paragraph positioning lays out like a fresh layout', () => {
    const store = new TreeDocumentStore(load(documentXml()));
    const session = createLayoutSession();
    const cache = createSessionBreakCache<never>('local');
    const before = layout(store.part, 1, session, cache);
    // The margin-relative band moves the second line of P7 below it.
    const anchor = paragraphFragmentsOf(before[1]!).find((f) =>
      f.lines.some((line) => line.spans.some((span) => span.text.startsWith('P7')))
    );
    if (!anchor) throw new Error('Expected the paragraph labeled P7 on the second page');
    const p7Id = anchor.paragraphId;
    expect(lineTop(before, p7Id, 1)).toBeGreaterThan(74);

    const pictureId = drawingIds(store.part.root as unknown as TreeNode)[1]!;
    const moved = store.transact((tx) =>
      tx.apply({
        op: 'positionDrawing',
        drawingNodeId: pictureId,
        position: { verticalEmu: Math.round(54.4 * EMU_PER_PT), relativeToV: 'paragraph' },
      } as never)
    );
    expect(moved.ok).toBe(true);

    const warm = layout(store.part, 2, session, cache);
    const fresh = layout(structuredClone(store.part), 2);
    expect(warm).toEqual(fresh);
    // The paragraph-relative band no longer reaches P7, which keeps its second line in place.
    expect(lineTop(fresh, p7Id, 1)).toBeLessThan(54.4);
  });

  test('zones that differ only in their reach have different tokens', () => {
    const zone = {
      drawingNodeId: 'd',
      anchorParagraphId: 'p',
      anchorModelStart: 0,
      sourceOrder: 0,
      columnIndex: 0,
      y: 10,
      verticalBand: { x: 0, y: 10, width: 100, height: 20 },
      input: {
        mode: 'square',
        contentBounds: { x: 0, y: 10, width: 100, height: 20 },
        polygon: null,
        clipPolygon: null,
        wrapDistances: { top: 0, right: 0, bottom: 0, left: 0 },
        effectInsets: { top: 0, right: 0, bottom: 0, left: 0 },
        textSide: 'bothSides',
        contentLeft: 0,
        contentRight: 200,
      },
    } as unknown as ExclusionZone;
    const pageFramed = { ...zone, pageFramedBand: true } as ExclusionZone;
    const reachesEarlier = { ...zone, reachesEarlierLines: true } as ExclusionZone;
    const tokens = new Set(
      [zone, pageFramed, reachesEarlier].map((z) => exclusionLayoutToken([z]))
    );
    expect(tokens.size).toBe(3);
    expect(exclusionMapsEqual(new Map([[0, [zone]]]), new Map([[0, [pageFramed]]]))).toBe(false);
  });
});
