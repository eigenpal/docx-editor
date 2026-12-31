// Synthetic documents with one turned object, for the turned-drawing layout tests. The page is
// 600 pt by 800 pt with 50 pt margins, so the content box is 500 pt wide from x = 50. Lines of
// "word" fill the body, so a test can read where text wraps around the object.

import { strToU8, zipSync } from 'fflate';
import { openDocumentForExport } from '../../export/export-session.ts';
import { createFixedMeasurer } from '../fixed-measurer.ts';
import type { AnchoredDrawingRecord } from '../drawing-layout.ts';
import type { LineRecord, PageRecord, SemanticLayout } from '../semantic-records.ts';
import { linesOf } from '../semantic-records.ts';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const WP = 'http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing';
const A = 'http://schemas.openxmlformats.org/drawingml/2006/main';
const WPS = 'http://schemas.microsoft.com/office/word/2010/wordprocessingShape';
const WPG = 'http://schemas.microsoft.com/office/word/2010/wordprocessingGroup';
const PIC = 'http://schemas.openxmlformats.org/drawingml/2006/picture';
const R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const CT = 'http://schemas.openxmlformats.org/package/2006/content-types';
const REL = 'http://schemas.openxmlformats.org/package/2006/relationships';
const TYPE = 'application/vnd.openxmlformats-officedocument.wordprocessingml';
const NS = `xmlns:w="${W}" xmlns:wp="${WP}" xmlns:a="${A}" xmlns:wps="${WPS}" xmlns:wpg="${WPG}" xmlns:pic="${PIC}" xmlns:r="${R}"`;

export const PAGE = { width: 600, height: 800, margin: 50 } as const;
export const EMU = 12_700;
/** 108 pt by 360 pt: a tall extent whose turned box is 360 pt wide and 108 pt tall. */
export const EXTENT = { width: 108, height: 360 } as const;

/** A 1 by 1 pixel PNG. */
const PNG = Uint8Array.from(
  atob(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGNgYPgPAAEDAQAIicLsAAAAAElFTkSuQmCC'
  ),
  (char) => char.charCodeAt(0)
);

export type FloatKind = 'textbox' | 'shape' | 'picture' | 'group' | 'picture-group';

export interface FloatOptions {
  readonly kind?: FloatKind;
  /** `a:xfrm/@rot` in 60 000ths of a degree. */
  readonly rot?: number;
  readonly flipH?: boolean;
  readonly flipV?: boolean;
  readonly horizontal?: string;
  readonly vertical?: string;
  readonly wrap?: string;
  /** `distT`, `distB`, `distL`, `distR` in points. */
  readonly dist?: Readonly<{ t: number; b: number; l: number; r: number }>;
  /** `wp:effectExtent` in points. */
  readonly effect?: Readonly<{ l: number; t: number; r: number; b: number }>;
  readonly behind?: boolean;
  readonly layoutInCell?: boolean;
  readonly size?: Readonly<{ width: number; height: number }>;
  /** Put the object in line with the text (`wp:inline`), without a position or wrapping. */
  readonly inline?: boolean;
}

export const align = (axis: 'H' | 'V', relativeFrom: string, value: string) =>
  `<wp:position${axis} relativeFrom="${relativeFrom}"><wp:align>${value}</wp:align></wp:position${axis}>`;
export const offset = (axis: 'H' | 'V', relativeFrom: string, points: number) =>
  `<wp:position${axis} relativeFrom="${relativeFrom}"><wp:posOffset>${Math.round(points * EMU)}</wp:posOffset></wp:position${axis}>`;
/** A wrap polygon in the 21 600-unit square of the extent. */
export const polygon = (points: readonly (readonly [number, number])[]) =>
  `<wp:wrapPolygon edited="1"><wp:start x="${points[0]![0]}" y="${points[0]![1]}"/>${points
    .slice(1)
    .map(([x, y]) => `<wp:lineTo x="${x}" y="${y}"/>`)
    .join('')}</wp:wrapPolygon>`;

function graphic(options: FloatOptions, cx: number, cy: number): string {
  const flips = `${options.flipH ? ' flipH="1"' : ''}${options.flipV ? ' flipV="1"' : ''}`;
  const xfrm = (rot: number, extra = '') =>
    `<a:xfrm rot="${rot}"${flips}><a:off x="0" y="0"/><a:ext cx="${cx}" cy="${cy}"/>${extra}</a:xfrm>`;
  const rect = '<a:prstGeom prst="rect"><a:avLst/></a:prstGeom>';
  const fill = '<a:solidFill><a:srgbClr val="DDEEFF"/></a:solidFill>';
  const rot = options.rot ?? 5_400_000;
  const shape = (turn: number, text: boolean) =>
    `<wps:wsp><wps:cNvSpPr${text ? ' txBox="1"' : ''}/><wps:spPr>${xfrm(turn)}${rect}${fill}</wps:spPr>` +
    (text
      ? '<wps:txbx><w:txbxContent><w:p><w:r><w:t>Box</w:t></w:r></w:p></w:txbxContent></wps:txbx>'
      : '') +
    '<wps:bodyPr upright="1"/></wps:wsp>';
  const picture = (turn: number) =>
    '<pic:pic><pic:nvPicPr><pic:cNvPr id="2" name="Picture"/><pic:cNvPicPr/></pic:nvPicPr>' +
    '<pic:blipFill><a:blip r:embed="img"/><a:stretch><a:fillRect/></a:stretch></pic:blipFill>' +
    `<pic:spPr>${xfrm(turn)}${rect}</pic:spPr></pic:pic>`;
  const group = (member: string) =>
    `<wpg:wgp><wpg:cNvGrpSpPr/><wpg:grpSpPr>${xfrm(rot, `<a:chOff x="0" y="0"/><a:chExt cx="${cx}" cy="${cy}"/>`)}</wpg:grpSpPr>${member}</wpg:wgp>`;
  switch (options.kind ?? 'textbox') {
    case 'textbox':
      return `<a:graphicData uri="${WPS}">${shape(rot, true)}</a:graphicData>`;
    case 'shape':
      return `<a:graphicData uri="${WPS}">${shape(rot, false)}</a:graphicData>`;
    case 'picture':
      return `<a:graphicData uri="${PIC}">${picture(rot)}</a:graphicData>`;
    case 'group':
      return `<a:graphicData uri="${WPG}">${group(shape(0, false))}</a:graphicData>`;
    case 'picture-group':
      return `<a:graphicData uri="${WPG}">${group(picture(0))}</a:graphicData>`;
  }
}

/** A `w:r` holding one floating object, or one in line with the text. */
export function floatRun(options: FloatOptions = {}): string {
  const size = options.size ?? EXTENT;
  const cx = Math.round(size.width * EMU);
  const cy = Math.round(size.height * EMU);
  const dist = options.dist ?? { t: 0, b: 0, l: 0, r: 0 };
  const effect = options.effect ?? { l: 0, t: 0, r: 0, b: 0 };
  const e = (points: number) => Math.round(points * EMU);
  const extent = `<wp:extent cx="${cx}" cy="${cy}"/><wp:effectExtent l="${e(effect.l)}" t="${e(effect.t)}" r="${e(effect.r)}" b="${e(effect.b)}"/>`;
  const content = `<wp:docPr id="1" name="Float"/><a:graphic>${graphic(options, cx, cy)}</a:graphic>`;
  if (options.inline)
    return `<w:r><w:drawing><wp:inline distT="0" distB="0" distL="0" distR="0">${extent}${content}</wp:inline></w:drawing></w:r>`;
  return (
    `<w:r><w:drawing><wp:anchor distT="${e(dist.t)}" distB="${e(dist.b)}" distL="${e(dist.l)}" distR="${e(dist.r)}" simplePos="0" relativeHeight="1" behindDoc="${options.behind ? 1 : 0}" locked="0" layoutInCell="${options.layoutInCell === false ? 0 : 1}" allowOverlap="1">` +
    `<wp:simplePos x="0" y="0"/>${options.horizontal ?? align('H', 'margin', 'right')}${options.vertical ?? align('V', 'margin', 'top')}` +
    `${extent}${options.wrap ?? '<wp:wrapSquare wrapText="bothSides"/>'}${content}</wp:anchor></w:drawing></w:r>`
  );
}

export const WORDS = 'word '.repeat(500).trim();
export const text = (value: string) => `<w:r><w:t xml:space="preserve">${value}</w:t></w:r>`;

export interface DocumentOptions {
  readonly float: FloatOptions;
  /** `w:compatSetting` compatibilityMode; omitted for none. */
  readonly mode?: number;
  /** Where the object is anchored: the first body paragraph, the header, or a table cell. */
  readonly story?: 'body' | 'header' | 'cell';
  /** The body's blocks, in place of the paragraph with the object and the words. */
  readonly blocks?: string;
  /** With `story: 'header'`: the header's blocks, in place of one paragraph with the object. */
  readonly headerBlocks?: string;
  /** Section and settings variations; the defaults give the plain 600 by 800 pt page. */
  readonly section?: SectionOptions;
}

export interface SectionOptions {
  /** `w:bidi` on the section: a right-to-left section. */
  readonly bidi?: boolean;
  /** `w:pgMar/@w:gutter` in points. */
  readonly gutter?: number;
  /** `w:pgSz/@w:w` in points; 600 pt by default. */
  readonly pageWidth?: number;
  /** `w:pgMar/@w:left` in points; 50 pt by default. */
  readonly leftMargin?: number;
  /** `w:pgMar/@w:right` in points; 50 pt by default. */
  readonly rightMargin?: number;
  /** `w:mirrorMargins` in the settings: even pages swap the left and right margins. */
  readonly mirrorMargins?: boolean;
  /** `w:cols/@w:num`, with 20 pt between the columns. */
  readonly columns?: number;
  /** A page break before the object's paragraph, so the object is on page 2. */
  readonly secondPage?: boolean;
}

function sectionXml(header: boolean, section: SectionOptions): string {
  const twips = (points: number) => Math.round(points * 20);
  return (
    `<w:sectPr>${header ? '<w:headerReference w:type="default" r:id="h1"/>' : ''}` +
    `<w:pgSz w:w="${twips(section.pageWidth ?? PAGE.width)}" w:h="16000"/><w:pgMar w:top="1000" w:right="${twips(section.rightMargin ?? 50)}" w:bottom="1000" w:left="${twips(section.leftMargin ?? PAGE.margin)}" w:header="400" w:footer="400" w:gutter="${twips(section.gutter ?? 0)}"/>` +
    (section.columns ? `<w:cols w:num="${section.columns}" w:space="400"/>` : '') +
    `${section.bidi ? '<w:bidi/>' : ''}</w:sectPr>`
  );
}

/** The package bytes of a document with one floating object. */
export function turnedFloatDocx(options: DocumentOptions): Uint8Array {
  const story = options.story ?? 'body';
  const run = floatRun(options.float);
  const section = options.section ?? {};
  const paragraphs = [`<w:p>${story === 'body' ? run : ''}${text(WORDS)}</w:p>`];
  if (section.secondPage) paragraphs.unshift('<w:p><w:r><w:br w:type="page"/></w:r></w:p>');
  if (story === 'cell') {
    paragraphs.unshift(
      '<w:tbl><w:tblPr><w:tblW w:w="9000" w:type="dxa"/><w:tblLayout w:type="fixed"/></w:tblPr>' +
        '<w:tblGrid><w:gridCol w:w="9000"/></w:tblGrid><w:tr><w:tc><w:tcPr><w:tcW w:w="9000" w:type="dxa"/></w:tcPr>' +
        `<w:p>${run}${text(WORDS.slice(0, 600))}</w:p></w:tc></w:tr></w:tbl>`
    );
  }
  const header =
    story === 'header'
      ? `<w:hdr ${NS}>${options.headerBlocks ?? `<w:p>${run}${text('Header')}</w:p>`}</w:hdr>`
      : '';
  const body = options.blocks ?? paragraphs.join('');
  const sectPr = sectionXml(header !== '', section);
  const compat =
    options.mode === undefined
      ? ''
      : `<w:compat><w:compatSetting w:name="compatibilityMode" w:uri="http://schemas.microsoft.com/office/word" w:val="${options.mode}"/></w:compat>`;
  const settings = `<w:settings xmlns:w="${W}">${section.mirrorMargins ? '<w:mirrorMargins/>' : ''}${compat}</w:settings>`;
  const imageRel = `<Relationship Id="img" Type="${R}/image" Target="media/image1.png"/>`;
  return zipSync({
    '[Content_Types].xml': strToU8(
      `<Types xmlns="${CT}"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="png" ContentType="image/png"/>` +
        `<Override PartName="/word/document.xml" ContentType="${TYPE}.document.main+xml"/>` +
        `<Override PartName="/word/settings.xml" ContentType="${TYPE}.settings+xml"/>` +
        (header
          ? `<Override PartName="/word/header1.xml" ContentType="${TYPE}.header+xml"/>`
          : '') +
        '</Types>'
    ),
    '_rels/.rels': strToU8(
      `<Relationships xmlns="${REL}"><Relationship Id="rId1" Type="${R}/officeDocument" Target="word/document.xml"/></Relationships>`
    ),
    'word/_rels/document.xml.rels': strToU8(
      `<Relationships xmlns="${REL}"><Relationship Id="st" Type="${R}/settings" Target="settings.xml"/>${imageRel}` +
        (header ? `<Relationship Id="h1" Type="${R}/header" Target="header1.xml"/>` : '') +
        '</Relationships>'
    ),
    'word/document.xml': strToU8(
      `<w:document ${NS}><w:body>${body}${sectPr}</w:body></w:document>`
    ),
    'word/settings.xml': strToU8(settings),
    'word/media/image1.png': PNG,
    ...(header
      ? {
          'word/header1.xml': strToU8(header),
          'word/_rels/header1.xml.rels': strToU8(
            `<Relationships xmlns="${REL}">${imageRel}</Relationships>`
          ),
        }
      : {}),
  });
}

export interface TurnedFloatLayout {
  readonly layout: SemanticLayout;
  readonly page: PageRecord;
  /** The floating object, from the body page or the header. */
  readonly drawing: AnchoredDrawingRecord;
  /** Body lines that hold "word", in page coordinates. */
  readonly lines: readonly LineRecord[];
}

/** Lay a fixture document out headlessly, as an export does. */
export async function layOutFixture(options: DocumentOptions): Promise<SemanticLayout> {
  const opened = openDocumentForExport(turnedFloatDocx(options), {
    measurer: createFixedMeasurer(6, 12),
  });
  if (!opened.ok) throw new Error(opened.reason);
  try {
    return await opened.session.layout();
  } finally {
    opened.session.dispose();
  }
}

/** Lay a document with one floating object out. */
export async function layOutTurnedFloat(options: DocumentOptions): Promise<TurnedFloatLayout> {
  const layout = await layOutFixture(options);
  const page = layout.pages[options.section?.secondPage ? 1 : 0]!;
  const drawing =
    options.story === 'header'
      ? page.header!.anchoredDrawings![0]!
      : (page.anchoredDrawings?.[0] ?? fragmentDrawing(page));
  const lines = linesOf(layout).filter((line) =>
    line.spans.some((span) => span.text.includes('word'))
  );
  return { layout, page, drawing, lines };
}

function fragmentDrawing(page: PageRecord): AnchoredDrawingRecord {
  for (const fragment of page.fragments) {
    if (fragment.kind === 'paragraph' && fragment.anchoredDrawings?.length)
      return fragment.anchoredDrawings[0]!;
    if (fragment.kind !== 'table') continue;
    for (const row of fragment.rows)
      for (const cell of row.cells)
        for (const block of cell.blocks)
          if (block.kind === 'paragraph' && block.anchoredDrawings?.length)
            return block.anchoredDrawings[0]!;
  }
  throw new Error('no floating object on the page');
}

/** The right end of a line's text. */
export const lineRight = (line: LineRecord) =>
  Math.max(...line.spans.map((span) => span.box.x + span.box.width));
export const lineLeft = (line: LineRecord) => Math.min(...line.spans.map((span) => span.box.x));

/** The lines whose band crosses `top` to `bottom`. */
export const linesAcross = (lines: readonly LineRecord[], top: number, bottom: number) =>
  lines.filter((line) => line.box.y < bottom && line.box.y + line.box.height > top);
