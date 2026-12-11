// `w:keepNext` chains next to floating content (CT_OnOff, ECMA-376 Part 1 §17.3.1.15).
//
// Two cases keep the earlier rule for a chain that seems taller than a page: it does not move.
//
// - A member anchors a floating picture that wraps text (`wp:anchor`, CT_Anchor, §20.4.2.3;
//   `wp:wrapSquare`, CT_WrapSquare, §20.4.2.17). The lookahead adds the height of the picture
//   to the line that holds it, so the chain can seem taller than a page when it fits one.
// - Before compatibility mode 15 (`w:compatSetting`, §17.15.3.4), the head directly follows a
//   floating table (`w:tblpPr`, CT_TblPPr, §17.4.57). Members are measured beside the table of
//   the previous pass, so an incremental pass could differ from a full layout.
//
// The page is 350pt by 210pt with 20pt margins: the body holds twelve exact 14pt lines.

import { describe, expect, test } from 'bun:test';
import { readOoxmlPart, TreeDocumentStore, type OoxmlPart } from '@docx-editor.dev/core/store';
import {
  DEFAULT_DRAWING_PROJECTION_LIMITS,
  indexInlineDrawingProjectionsInPart,
  projectDrawing,
} from '../../store/package/drawing-projection.ts';
import type { InlineDrawingLayoutContext } from '../drawing-layout.ts';
import { createFixedMeasurer, layoutSemanticDocument } from '../semantic-layout.ts';
import { createLayoutSession, type LayoutSession } from '../layout-session.ts';
import type { PageGeometry, PageRecord } from '../semantic-records.ts';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const WP = 'http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing';
const A = 'http://schemas.openxmlformats.org/drawingml/2006/main';
const PIC = 'http://schemas.openxmlformats.org/drawingml/2006/picture';
const R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const OWNER = '/word/document.xml';
const EMU = 12_700;
const READY = Object.freeze({
  kind: 'ready',
  partName: '/word/media/image1.png',
  contentId: 'image1',
  resourceKey: 'image1',
  mime: 'image/png',
  pixelWidth: 100,
  pixelHeight: 100,
  dpiX: 96,
  dpiY: 96,
}) as unknown as ReturnType<NonNullable<InlineDrawingLayoutContext['resourceOf']>>;

function load(body: string): OoxmlPart {
  const xmlns = `xmlns:w="${W}" xmlns:wp="${WP}" xmlns:a="${A}" xmlns:pic="${PIC}" xmlns:r="${R}"`;
  const result = readOoxmlPart(`<w:document ${xmlns}><w:body>${body}</w:body></w:document>`, {
    name: OWNER,
    contentType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml',
  });
  if (!result.ok) throw new Error(result.reason);
  return result.part;
}

function drawings(part: OoxmlPart): InlineDrawingLayoutContext {
  const projections = indexInlineDrawingProjectionsInPart(part);
  return {
    ownerPartName: OWNER,
    projectionForAtom: (id) => projections.get(id) ?? null,
    project: (node) =>
      projections.get(node.id) ??
      projectDrawing(node, { ownerPartName: OWNER, limits: DEFAULT_DRAWING_PROJECTION_LIMITS }),
    resourceOf: () => READY,
  } as InlineDrawingLayoutContext;
}

const measurer = createFixedMeasurer(6, 14);
const GEOMETRY: PageGeometry = {
  width: 350,
  height: 210,
  margin: { top: 20, right: 20, bottom: 20, left: 20 },
};
const SPACING = '<w:spacing w:before="0" w:after="0" w:line="280" w:lineRule="exact"/>';
const KEEP = '<w:keepNext/>';

/** A 100pt wide picture of `height` points that wraps square, at the top of its paragraph. */
const picture = (height: number) => {
  const cx = 100 * EMU;
  const cy = height * EMU;
  return (
    '<w:r><w:drawing><wp:anchor distT="0" distB="0" distL="0" distR="0" simplePos="0" ' +
    'behindDoc="0" locked="0" allowOverlap="1" layoutInCell="1" relativeHeight="1">' +
    '<wp:simplePos x="0" y="0"/>' +
    '<wp:positionH relativeFrom="column"><wp:posOffset>0</wp:posOffset></wp:positionH>' +
    '<wp:positionV relativeFrom="paragraph"><wp:posOffset>0</wp:posOffset></wp:positionV>' +
    `<wp:extent cx="${cx}" cy="${cy}"/><wp:wrapSquare wrapText="bothSides"/>` +
    '<wp:docPr id="1" name="picture"/>' +
    `<a:graphic><a:graphicData uri="${PIC}"><pic:pic>` +
    '<pic:nvPicPr><pic:cNvPr id="1" name=""/><pic:cNvPicPr/></pic:nvPicPr>' +
    '<pic:blipFill><a:blip r:embed="rId1"/><a:stretch><a:fillRect/></a:stretch></pic:blipFill>' +
    `<pic:spPr><a:xfrm><a:ext cx="${cx}" cy="${cy}"/></a:xfrm><a:prstGeom prst="rect"/></pic:spPr>` +
    '</pic:pic></a:graphicData></a:graphic></wp:anchor></w:drawing></w:r>'
  );
};

/** A one-row floating table, 28pt tall, positioned beside the text that follows it. */
const FLOATING_TABLE =
  '<w:tbl><w:tblPr><w:tblpPr w:leftFromText="0" w:rightFromText="0" w:vertAnchor="text" ' +
  'w:horzAnchor="margin" w:tblpX="400" w:tblpY="1"/><w:tblW w:type="dxa" w:w="2000"/>' +
  '<w:tblLayout w:type="fixed"/></w:tblPr><w:tblGrid><w:gridCol w:w="2000"/></w:tblGrid>' +
  '<w:tr><w:trPr><w:trHeight w:val="560" w:hRule="exact"/></w:trPr><w:tc>' +
  `<w:p><w:pPr>${SPACING}</w:pPr><w:r><w:t>T1</w:t></w:r></w:p></w:tc></w:tr></w:tbl>`;

/** One paragraph of `count` lines named `${name}1` to `${name}N`, via hard breaks. */
const para = (name: string, count: number, pPr = '', before = '') => {
  const runs = Array.from({ length: count }, (_, i) => `<w:t>${name}${i + 1}</w:t>`);
  return `<w:p><w:pPr>${pPr}${SPACING}</w:pPr>${before}<w:r>${runs.join('<w:br/>')}</w:r></w:p>`;
};

/** A kept paragraph of `chars` characters of words, which wraps to the column width. */
const words = (chars: number) =>
  `<w:p><w:pPr>${KEEP}${SPACING}</w:pPr><w:r><w:t xml:space="preserve">` +
  `${'six '.repeat(Math.ceil(chars / 4)).slice(0, chars)}</w:t></w:r></w:p>`;

const pageLines = (pages: readonly PageRecord[]) =>
  pages.map((page) =>
    page.fragments.flatMap((fragment) =>
      fragment.kind === 'paragraph'
        ? fragment.lines.flatMap((line) => {
            const text = line.spans
              .map((span) => ('text' in span ? (span.text ?? '') : ''))
              .join('')
              .trim();
            return text === '' ? [] : [text.slice(0, 4)];
          })
        : []
    )
  );

function layout(part: OoxmlPart, mode: number, revision = 1, session?: LayoutSession) {
  return layoutSemanticDocument(part, revision, {
    measurer,
    geometry: GEOMETRY,
    compatibilityMode: mode,
    inlineDrawingLayout: drawings(part),
    ...(session ? { session } : {}),
  }).pages;
}

/** Lay out `body`, change the words paragraph from `from` to `to` characters, lay out again. */
function editWords(body: (chars: number) => string, mode: number, from: number, to: number) {
  const store = new TreeDocumentStore(load(body(from)));
  const session = createLayoutSession();
  layout(store.part, mode, 1, session);
  const root = store.part.root.children.find((child) => child.kind === 'body')!;
  const target =
    root.kind === 'body' ? root.children.find((c) => /"six/.test(JSON.stringify(c))) : null;
  if (!target) throw new Error('no words paragraph');
  store.transact((tx) => {
    if (from > to) tx.apply({ op: 'deleteText', paragraphId: target.id, start: 0, end: from - to });
    else
      tx.apply({
        op: 'insertText',
        paragraphId: target.id,
        offset: 0,
        text: 'six '.repeat((to - from) / 4),
      });
  });
  return {
    incremental: pageLines(layout(store.part, mode, 2, session)),
    full: pageLines(layout(structuredClone(store.part), mode, 2)),
  };
}

describe('a chain whose head anchors a floating picture', () => {
  // Two lines, then a kept head that holds a 60pt picture, a kept line, kept words, a kept
  // three-line paragraph, and a closing line.
  const chain = (fill: number, head: number, chars: number) =>
    para('P', fill) +
    para('A', head, KEEP, picture(60)) +
    para('B', 1, KEEP) +
    words(chars) +
    para('C', 3, KEEP) +
    para('T', 1);

  test('mode 15: a chain that fits the page stays on it', () => {
    const pages = layout(load(chain(2, 1, 120)), 15);
    expect(pages).toHaveLength(1);
    const plain = layout(load(chain(2, 1, 120).replaceAll(KEEP, '')), 15);
    expect(pageLines(pages)).toEqual(pageLines(plain));
  });

  for (const [mode, head] of [
    [12, 6],
    [14, 6],
    [15, 1],
  ] as const)
    test(`mode ${mode}: after an edit, an incremental pass equals a full layout`, () => {
      const { incremental, full } = editWords((chars) => chain(0, head, chars), mode, 600, 152);
      expect(incremental).toEqual(full);
    });
});

describe('a chain whose head directly follows a floating table', () => {
  for (const mode of [12, 14])
    for (const [place, before, head, from, to] of [
      ['after the table', para('P', 2) + FLOATING_TABLE, 6, 600, 152],
      ['after a line and the table', para('P', 0) + para('G', 1) + FLOATING_TABLE, 6, 600, 152],
      ['after the table, as the chain grows', para('P', 0) + FLOATING_TABLE, 4, 100, 300],
    ] as const)
      test(`mode ${mode}, ${place}: an incremental pass equals a full layout`, () => {
        const body = (chars: number) =>
          before +
          para('A', head, KEEP) +
          para('B', 1, KEEP) +
          words(chars) +
          para('C', 3, KEEP) +
          para('T', 1);
        const { incremental, full } = editWords(body, mode, from, to);
        expect(incremental).toEqual(full);
      });
});
