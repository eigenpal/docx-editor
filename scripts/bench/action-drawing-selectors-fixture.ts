// Both adapters use the same document. One plain paragraph precedes a
// chart, a picture, and a shape. Each drawing sits inline in its own paragraph.
import { strToU8, zipSync } from 'fflate';
import {
  CATEGORY_VALUE_AXES,
  chartSpace,
  series,
} from '../../packages/core/src/store/__tests__/chart-fixture.ts';
import { THEME_XML } from '../../packages/core/src/editor/__tests__/shape-selection-fixture.ts';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const WP = 'http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing';
const A = 'http://schemas.openxmlformats.org/drawingml/2006/main';
const PIC = 'http://schemas.openxmlformats.org/drawingml/2006/picture';
const C = 'http://schemas.openxmlformats.org/drawingml/2006/chart';
const WPS = 'http://schemas.microsoft.com/office/word/2010/wordprocessingShape';
const R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const CT = 'http://schemas.openxmlformats.org/package/2006/content-types';
const PR = 'http://schemas.openxmlformats.org/package/2006/relationships';
const MAIN = 'application/vnd.openxmlformats-officedocument';

const PNG = Uint8Array.from(
  atob(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII='
  ),
  (c) => c.charCodeAt(0)
);

export const drawingText = ['Lead', 'Sales', 'Photo', 'Shape'] as const;
export const shapeFill = 'C00000';
export const chartTitle = 'Totals';
/** Widths in points: the picture and the chart are 72 points wide. */
export const shapeWidth = 100;

// ECMA-376 Part 1: w:drawing (CT_Drawing, §17.3.3.9) holds wp:inline
// (CT_Inline, §20.4.2.8) with wp:extent (CT_PositiveSize2D, §20.4.2.7),
// wp:docPr (CT_NonVisualDrawingProps, §20.4.2.5), and a:graphicData
// (CT_GraphicalObjectData, §20.1.2.2.17).
function inline(id: number, uri: string, graphic: string, cx = 914400) {
  return (
    '<w:r><w:drawing><wp:inline distT="0" distB="0" distL="0" distR="0">' +
    `<wp:extent cx="${cx}" cy="457200"/>` +
    `<wp:docPr id="${id}" name="Drawing ${id}"/><wp:cNvGraphicFramePr/>` +
    `<a:graphic><a:graphicData uri="${uri}">${graphic}</a:graphicData></a:graphic>` +
    '</wp:inline></w:drawing></w:r>'
  );
}

const run = (text: string) => `<w:r><w:t>${text}</w:t></w:r>`;

export function drawingFixture(): Uint8Array {
  // c:chart (CT_RelId, §21.2.2.26) names the chart part.
  const chart = inline(1, C, `<c:chart xmlns:c="${C}" r:id="rIdChart"/>`);
  // pic:pic (CT_Picture, §20.2.2.5) with a:blip (CT_Blip, §20.1.8.13).
  const picture = inline(
    2,
    PIC,
    `<pic:pic><pic:nvPicPr><pic:cNvPr id="2" name="Photo"/><pic:cNvPicPr/></pic:nvPicPr>` +
      '<pic:blipFill><a:blip r:embed="rIdImage"/><a:stretch><a:fillRect/></a:stretch></pic:blipFill>' +
      '<pic:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="914400" cy="457200"/></a:xfrm>' +
      '<a:prstGeom prst="rect"><a:avLst/></a:prstGeom></pic:spPr></pic:pic>'
  );
  // wps:wsp (CT_WordprocessingShape, §20.4.2.42) with a:prstGeom
  // (CT_PresetGeometry2D, §20.1.9.18), a:solidFill (CT_SolidColorFillProperties,
  // §20.1.8.54), and a:ln (CT_LineProperties, §20.1.2.2.24).
  const shape = inline(
    3,
    WPS,
    '<wps:wsp><wps:cNvSpPr/><wps:spPr><a:xfrm><a:off x="0" y="0"/>' +
      `<a:ext cx="${shapeWidth * 12700}" cy="457200"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom>` +
      `<a:solidFill><a:srgbClr val="${shapeFill}"/></a:solidFill>` +
      '<a:ln w="12700"><a:solidFill><a:srgbClr val="000000"/></a:solidFill></a:ln>' +
      '</wps:spPr><wps:bodyPr/></wps:wsp>',
    shapeWidth * 12700
  );
  const body =
    `<w:p>${run(drawingText[0])}</w:p>` +
    `<w:p>${chart}${run(drawingText[1])}</w:p>` +
    `<w:p>${picture}${run(drawingText[2])}</w:p>` +
    `<w:p>${shape}${run(drawingText[3])}</w:p>`;
  // c:chartSpace (CT_ChartSpace, §21.2.2.29) with c:barChart (CT_BarChart, §21.2.2.16).
  const chartXml = chartSpace(
    '<c:barChart><c:barDir val="col"/><c:grouping val="clustered"/>' +
      series(0, 'Revenue', ['Q1', 'Q2'], [3, 5]) +
      '<c:axId val="1"/><c:axId val="2"/></c:barChart>' +
      CATEGORY_VALUE_AXES,
    { title: chartTitle }
  );
  return zipSync({
    '[Content_Types].xml': strToU8(
      `<Types xmlns="${CT}"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>` +
        '<Default Extension="xml" ContentType="application/xml"/>' +
        '<Default Extension="png" ContentType="image/png"/>' +
        `<Override PartName="/word/document.xml" ContentType="${MAIN}.wordprocessingml.document.main+xml"/>` +
        `<Override PartName="/word/charts/chart1.xml" ContentType="${MAIN}.drawingml.chart+xml"/>` +
        `<Override PartName="/word/theme/theme1.xml" ContentType="${MAIN}.theme+xml"/></Types>`
    ),
    '_rels/.rels': strToU8(
      `<Relationships xmlns="${PR}"><Relationship Id="rId1" Type="${R}/officeDocument" Target="word/document.xml"/></Relationships>`
    ),
    'word/_rels/document.xml.rels': strToU8(
      `<Relationships xmlns="${PR}"><Relationship Id="rIdTheme" Type="${R}/theme" Target="theme/theme1.xml"/>` +
        `<Relationship Id="rIdChart" Type="${R}/chart" Target="charts/chart1.xml"/>` +
        `<Relationship Id="rIdImage" Type="${R}/image" Target="media/image1.png"/></Relationships>`
    ),
    'word/document.xml': strToU8(
      `<w:document xmlns:w="${W}" xmlns:wp="${WP}" xmlns:a="${A}" xmlns:pic="${PIC}" ` +
        `xmlns:wps="${WPS}" xmlns:r="${R}"><w:body>${body}</w:body></w:document>`
    ),
    'word/charts/chart1.xml': strToU8(chartXml),
    'word/theme/theme1.xml': strToU8(THEME_XML),
    'word/media/image1.png': PNG,
  });
}
