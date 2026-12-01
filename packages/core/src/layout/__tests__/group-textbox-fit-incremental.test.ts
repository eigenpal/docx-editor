// A drawing group whose text box member fits its text (`a:spAutoFit`, CT_TextShapeAutofit,
// ECMA-376 Part 1, 21.1.2.1.4), edited in a live session. Typing next to the group must leave
// the incremental layout equal to the layout of the same bytes opened again, the caret must sit
// on the text below the fitted group, and undo must give the first layout back.

import { GlobalRegistrator } from '@happy-dom/global-registrator';
if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();

import { afterEach, describe, expect, test } from 'bun:test';
import { strToU8, zipSync } from 'fflate';
import { createDocxEditor, type DocxEditorInstance } from '../../editor/docx-editor.ts';
import { caretAt } from '../semantic-interaction.ts';
import { linesOf } from '../semantic-records.ts';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const WP = 'http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing';
const A = 'http://schemas.openxmlformats.org/drawingml/2006/main';
const WPS = 'http://schemas.microsoft.com/office/word/2010/wordprocessingShape';
const WPG = 'http://schemas.microsoft.com/office/word/2010/wordprocessingGroup';
const CT = 'http://schemas.openxmlformats.org/package/2006/content-types';
const REL = 'http://schemas.openxmlformats.org/package/2006/relationships';
const OD = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument';
const PT = 12_700;

const member = (body: string, y: number, cy: number) =>
  '<wps:wsp><wps:cNvSpPr/><wps:spPr>' +
  `<a:xfrm><a:off x="${100 * PT}" y="${y * PT}"/><a:ext cx="${200 * PT}" cy="${cy * PT}"/></a:xfrm>` +
  '<a:prstGeom prst="rect"><a:avLst/></a:prstGeom>' +
  '<a:solidFill><a:srgbClr val="FFFFFF"/></a:solidFill></wps:spPr>' +
  body +
  '</wps:wsp>';

/** A filled block 20pt tall and a 100pt text box that fits its one line of text. */
const GROUP =
  '<w:r><w:drawing><wp:anchor distT="0" distB="0" distL="0" distR="0" simplePos="0"' +
  ' relativeHeight="1" behindDoc="0" locked="0" layoutInCell="1" allowOverlap="1">' +
  '<wp:simplePos x="0" y="0"/><wp:positionH relativeFrom="column"><wp:posOffset>0</wp:posOffset>' +
  '</wp:positionH><wp:positionV relativeFrom="paragraph"><wp:posOffset>0</wp:posOffset>' +
  `</wp:positionV><wp:extent cx="${300 * PT}" cy="${100 * PT}"/>` +
  '<wp:effectExtent l="0" t="0" r="0" b="0"/><wp:wrapTopAndBottom/><wp:docPr id="1" name="G"/>' +
  `<wp:cNvGraphicFramePr/><a:graphic><a:graphicData uri="${WPG}"><wpg:wgp><wpg:cNvGrpSpPr/>` +
  `<wpg:grpSpPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="${300 * PT}" cy="${100 * PT}"/>` +
  `<a:chOff x="0" y="0"/><a:chExt cx="${300 * PT}" cy="${100 * PT}"/></a:xfrm></wpg:grpSpPr>` +
  member('<wps:bodyPr/>', 0, 20).replace(`x="${100 * PT}"`, 'x="0"') +
  member(
    '<wps:txbx><w:txbxContent><w:p><w:r><w:t>Boxed</w:t></w:r></w:p></w:txbxContent></wps:txbx>' +
      '<wps:bodyPr wrap="square"><a:spAutoFit/></wps:bodyPr>',
    0,
    100
  ) +
  '</wpg:wgp></a:graphicData></a:graphic></wp:anchor></w:drawing></w:r>';

const BODY =
  `<w:p>${GROUP}<w:r><w:t xml:space="preserve">Ab cd</w:t></w:r></w:p>` +
  '<w:p><w:r><w:t>Next line</w:t></w:r></w:p>' +
  '<w:sectPr><w:pgSz w:w="12240" w:h="15840"/>' +
  '<w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440"/></w:sectPr>';

function docx(body: string): Uint8Array {
  return zipSync({
    '[Content_Types].xml': strToU8(
      `<Types xmlns="${CT}">` +
        '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
        '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>' +
        '</Types>'
    ),
    '_rels/.rels': strToU8(
      `<Relationships xmlns="${REL}"><Relationship Id="rId1" Type="${OD}" Target="word/document.xml"/></Relationships>`
    ),
    'word/document.xml': strToU8(
      `<w:document xmlns:w="${W}" xmlns:wp="${WP}" xmlns:a="${A}" xmlns:wps="${WPS}" ` +
        `xmlns:wpg="${WPG}"><w:body>${body}</w:body></w:document>`
    ),
  });
}

const open: DocxEditorInstance[] = [];

afterEach(() => {
  for (const editor of open.splice(0)) editor.destroy();
});

function mount(bytes: Uint8Array): DocxEditorInstance {
  const container = document.createElement('div');
  const editor = createDocxEditor({ container, document: bytes });
  open.push(editor);
  if (!editor.surface) throw new Error('surface failed to mount');
  return editor;
}

/** Every body line as `[text, top]`, rounded to a thousandth of a point. */
const placed = (editor: DocxEditorInstance) =>
  linesOf(editor.surface!.layout()).map(
    (line) => [line.spans.map((span) => span.text).join(''), Math.round(line.box.y * 1000)] as const
  );

/** The bottom of the group as laid out, in the coordinates of the body lines. */
function groupBottom(editor: DocxEditorInstance): number {
  const drawing = editor.surface!.layout().pages[0]!.anchoredDrawings![0]!;
  return drawing.y + drawing.height;
}

describe('a group whose text box fits its text, in a live session', () => {
  test('typing next to the group equals the same bytes opened again, and undo restores it', async () => {
    const editor = mount(docx(BODY));
    const original = placed(editor);
    // The group fits its one line of text, well under its 100pt extent.
    expect(groupBottom(editor)).toBeLessThan(40);
    const anchorLine = linesOf(editor.surface!.layout()).find((line) =>
      line.spans.some((span) => span.text.startsWith('Ab'))
    )!;
    expect(anchorLine.box.y).toBeCloseTo(groupBottom(editor), 2);

    const surface = editor.surface!;
    const paragraphId = surface.session.paragraphIds()[0]!;
    const textStart = anchorLine.spans.find((span) => span.text.startsWith('Ab'))!.range.start;
    const position = { paragraphId, offset: textStart + 2 };
    surface.setSelection({ anchor: position, head: position });
    surface.type('xy');
    const incremental = placed(editor);
    expect(incremental).not.toEqual(original);
    const reopened = mount(new Uint8Array(await editor.save()));
    expect(incremental).toEqual(placed(reopened));

    // The caret after the typed text sits on the line under the fitted group.
    const caret = caretAt(surface.layout(), { paragraphId, offset: textStart + 4 })!;
    const line = linesOf(surface.layout()).find((candidate) => candidate.id === caret.lineId)!;
    expect(line.box.y).toBeCloseTo(groupBottom(editor), 2);

    surface.undo();
    expect(placed(editor)).toEqual(original);
  });
});
