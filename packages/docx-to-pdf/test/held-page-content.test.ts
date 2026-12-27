/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/docx-to-pdf/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// A page whose drawings paint later holds its commands as joined text. The join must not change
// the PDF. A span without ink, such as a tab (w:tab, CT_Empty, ECMA-376 Part 1 §17.3.3.32), is an
// empty command: page layers and text boxes keep it as an empty line, and a drawing group
// (wpg:wgp, CT_WordprocessingGroup) or a chart leaves it out.
import { afterEach, describe, expect, test } from 'bun:test';
import { Commands, MAX_OUTPUT_BYTES, PdfWorkLimitError, Work } from '../src/context.ts';
import { exportPdf } from '../src/index.ts';
import { formatDefaultsDocx } from './fixture.ts';

const EMU = 12_700;
const DML = 'http://schemas.openxmlformats.org/drawingml/2006';
const WPS = 'http://schemas.microsoft.com/office/word/2010/wordprocessingShape';
const WPG = 'http://schemas.microsoft.com/office/word/2010/wordprocessingGroup';
const RELS = 'http://schemas.openxmlformats.org/package/2006/relationships';
const OFFICE = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const NS = `xmlns:wp="${DML}/wordprocessingDrawing" xmlns:a="${DML}/main" xmlns:wps="${WPS}" xmlns:wpg="${WPG}"`;

const run = (content: string, properties = ''): string =>
  `<w:r>${properties ? `<w:rPr>${properties}</w:rPr>` : ''}${content}</w:r>`;
const words = (text: string, properties = ''): string =>
  run(`<w:t xml:space="preserve">${text}</w:t>`, properties);
const paragraph = (content: string): string => `<w:p>${content}</w:p>`;
const TAB = run('<w:tab/>');
const BREAK = run('<w:br/>');
/** Drawn text with spans without ink at the start, in the middle, together, and at the end. */
const MIXED = paragraph(
  TAB + words('Alpha ') + TAB + TAB + words('beta', '<w:b/>') + BREAK + words('gamma') + TAB
);
/** Text that the document hides, between drawn words. */
const HIDDEN = paragraph(words('Seen ') + words('unseen ', '<w:vanish/>') + TAB + words('again'));
/** No packaged font covers the middle word, so paint reports it and draws nothing. */
const UNDRAWN = paragraph(words('Sum ') + words('नमस्ते', '<w:b/>') + words(' end') + TAB);
/** Only spans without ink. The clip around them still paints. */
const INKLESS = paragraph(TAB + TAB);
const TURNED =
  '<w:tbl><w:tblPr><w:tblW w:w="0" w:type="auto"/></w:tblPr><w:tblGrid><w:gridCol w:w="1200"/></w:tblGrid>' +
  '<w:tr><w:trPr><w:trHeight w:val="1200" w:hRule="exact"/></w:trPr><w:tc><w:tcPr>' +
  `<w:tcW w:w="1200" w:type="dxa"/><w:textDirection w:val="btLr"/></w:tcPr>${MIXED}</w:tc></w:tr></w:tbl>`;

const frame = (y: number): string =>
  `<a:xfrm><a:off x="0" y="${y * EMU}"/><a:ext cx="${200 * EMU}" cy="${90 * EMU}"/></a:xfrm>`;
const shape = (content: string, y = 0, fill = '<a:noFill/>'): string =>
  `<wps:wsp><wps:cNvSpPr txBox="1"/><wps:spPr>${frame(y)}<a:prstGeom prst="rect"><a:avLst/></a:prstGeom>${fill}</wps:spPr>` +
  `<wps:txbx><w:txbxContent>${content}</w:txbxContent></wps:txbx><wps:bodyPr/></wps:wsp>`;
const drawing = (uri: string, graphic: string, inline = false): string => {
  const extent = `<wp:extent cx="${200 * EMU}" cy="${270 * EMU}"/>`;
  const data = `<wp:docPr id="1" name="Drawing"/><a:graphic><a:graphicData uri="${uri}">${graphic}</a:graphicData></a:graphic>`;
  return run(
    inline
      ? `<w:drawing ${NS}><wp:inline>${extent}${data}</wp:inline></w:drawing>`
      : `<w:drawing ${NS}><wp:anchor distT="0" distB="0" distL="0" distR="0" simplePos="0" relativeHeight="1" ` +
          'behindDoc="0" locked="0" layoutInCell="1" allowOverlap="1"><wp:simplePos x="0" y="0"/>' +
          '<wp:positionH relativeFrom="page"><wp:posOffset>1828800</wp:posOffset></wp:positionH>' +
          '<wp:positionV relativeFrom="page"><wp:posOffset>2540000</wp:posOffset></wp:positionV>' +
          `${extent}<wp:wrapNone/>${data}</wp:anchor></w:drawing>`
  );
};
const textbox = (content: string, fill?: string): string => drawing(WPS, shape(content, 0, fill));
const group = (...members: string[]): string =>
  drawing(
    WPG,
    `<wpg:wgp><wpg:cNvGrpSpPr/><wpg:grpSpPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="${200 * EMU}" cy="${270 * EMU}"/>` +
      `<a:chOff x="0" y="0"/><a:chExt cx="${200 * EMU}" cy="${270 * EMU}"/></a:xfrm></wpg:grpSpPr>` +
      `${members.map((member, index) => shape(member, index * 90)).join('')}</wpg:wgp>`
  );

const CHART = `${DML}/chart`;
const chart = (title: string): Uint8Array =>
  formatDefaultsDocx(
    paragraph(
      drawing(CHART, `<c:chart xmlns:c="${CHART}" xmlns:r="${OFFICE}" r:id="rChart"/>`, true)
    ),
    {
      'word/_rels/document.xml.rels': `<Relationships xmlns="${RELS}"><Relationship Id="rChart" Type="${OFFICE}/chart" Target="chart.xml"/></Relationships>`,
      'word/chart.xml':
        `<c:chartSpace xmlns:c="${CHART}" xmlns:a="${DML}/main"><c:chart><c:title><c:tx><c:rich><a:bodyPr/><a:p><a:r>` +
        `<a:rPr lang="en-US" sz="1400"/><a:t>${title}</a:t></a:r></a:p></c:rich></c:tx><c:overlay val="0"/></c:title>` +
        '<c:plotArea><c:layout/><c:barChart><c:barDir val="col"/><c:grouping val="clustered"/><c:ser><c:idx val="0"/><c:order val="0"/>' +
        '<c:val><c:numLit><c:ptCount val="1"/><c:pt idx="0"><c:v>3</c:v></c:pt></c:numLit></c:val></c:ser><c:axId val="1"/><c:axId val="2"/></c:barChart>' +
        '<c:catAx><c:axId val="1"/><c:scaling/><c:delete val="0"/><c:axPos val="b"/><c:crossAx val="2"/></c:catAx>' +
        '<c:valAx><c:axId val="2"/><c:scaling/><c:delete val="0"/><c:axPos val="l"/><c:crossAx val="1"/></c:valAx></c:plotArea></c:chart></c:chartSpace>',
    }
  );

const { compact } = Commands.prototype;
const { reserveContent } = Work.prototype;
afterEach(() => {
  Commands.prototype.compact = compact;
  Work.prototype.reserveContent = reserveContent;
});
/** Export a document, and count the content that the export charges to its limit. */
async function charged(source: Uint8Array) {
  let content = 0;
  Work.prototype.reserveContent = function (this: Work, bytes: number): void {
    content += bytes;
    reserveContent.call(this, bytes);
  };
  const { bytes, diagnostics } = await exportPdf(source, { useSystemFonts: false });
  return { bytes, diagnostics, content };
}

describe('joined commands of a held page', () => {
  const body = (...content: string[]): Uint8Array => formatDefaultsDocx(content.join(''));
  const cases: [string, Uint8Array][] = [
    ['page text', body(MIXED, HIDDEN, INKLESS, UNDRAWN, paragraph(textbox(paragraph(''))))],
    ['a text box', body(paragraph(textbox(MIXED + HIDDEN + INKLESS + UNDRAWN)))],
    ['a text box of only tabs', body(paragraph(textbox(INKLESS)))],
    ['a turned cell in a text box', body(paragraph(textbox(TURNED + MIXED)))],
    ['a group', body(paragraph(group(MIXED + UNDRAWN, HIDDEN, MIXED)))],
    ['a group member of only tabs', body(paragraph(group(INKLESS, MIXED)))],
    ['a group with hidden text', body(paragraph(group(HIDDEN)))],
    ['a group of only tabs', body(paragraph(group(INKLESS)))],
    ['a turned cell in a group', body(paragraph(group(TURNED, MIXED)))],
    ['a turned cell beside a drawing', body(TURNED, paragraph(textbox(MIXED)))],
    ['a chart title', chart('Sum नमस्ते')],
  ];

  test.each(cases)('%s: the PDF and its content charge do not change', async (_name, source) => {
    let empty = 0;
    Commands.prototype.compact = function (this: Commands): void {
      if (this.length > 1) for (const command of this) if (command === '') empty += 1;
      compact.call(this);
    };
    const joined = await charged(source);
    Commands.prototype.compact = () => {};
    const separate = await charged(source);
    expect(empty).toBeGreaterThan(0);
    expect(Buffer.compare(joined.bytes, separate.bytes)).toBe(0);
    expect(joined.diagnostics).toEqual(separate.diagnostics);
    expect(joined.content).toBe(separate.content);
  });

  test.each([
    [
      ['a', 'b', '', 'c', 'd'],
      ['a\nb', '', 'c\nd'],
    ],
    [
      ['', '', 'a', ''],
      ['', '', 'a', ''],
    ],
    [
      ['', ''],
      ['', ''],
    ],
    [['a', 'b\nc'], ['a\nb\nc']],
    [['a'], ['a']],
    [[], []],
  ])('compact joins %j between empty commands', (commands, expected) => {
    const buffer = new Commands(new Work(new AbortController().signal));
    buffer.push(...commands);
    buffer.compact();
    expect([...buffer]).toEqual(expected);
  });

  test('compact keeps the content budget, also when the commands move to another buffer', () => {
    const work = new Work(new AbortController().signal);
    const buffer = new Commands(work);
    buffer.push('q', '', 'S', 'Q');
    buffer.compact();
    new Commands(work).push(...buffer);
    // Each push reserves three characters and four separators.
    work.reserveContent(MAX_OUTPUT_BYTES - 14);
    expect(() => work.reserveContent(1)).toThrow(PdfWorkLimitError);
  });
});
