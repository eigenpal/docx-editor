// A drawing group (`wpg:wgp`, CT_WordprocessingGroup, ECMA-376 Part 1, 20.4.2.39) projects its
// members twice: once as painted components and once as text box members. A member whose box
// fits its text (`a:spAutoFit`, CT_TextShapeAutofit, 21.1.2.1.4) is found in the painted
// components by its position among the group's members, so both walks must count alike.

import { describe, expect, test } from 'bun:test';
import { readOoxmlPart } from '@docx-editor.dev/core/store';
import { indexInlineDrawingProjectionsInPart } from '../package/drawing-projection.ts';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const WP = 'http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing';
const A = 'http://schemas.openxmlformats.org/drawingml/2006/main';
const WPS = 'http://schemas.microsoft.com/office/word/2010/wordprocessingShape';
const WPG = 'http://schemas.microsoft.com/office/word/2010/wordprocessingGroup';
const NS = `xmlns:w="${W}" xmlns:wp="${WP}" xmlns:a="${A}" xmlns:wps="${WPS}" xmlns:wpg="${WPG}"`;
const PT = 12_700;

const xfrm = (y: number, cy: number) =>
  `<a:xfrm><a:off x="0" y="${y * PT}"/><a:ext cx="${100 * PT}" cy="${cy * PT}"/></a:xfrm>`;

/** A filled rectangle member; `hidden` hides it, `text` gives it a story that fits its text. */
function member(fill: string, y: number, options: { hidden?: boolean; text?: boolean } = {}) {
  return (
    `<wps:wsp><wps:cNvPr id="2" name="M${fill}"${options.hidden ? ' hidden="1"' : ''}/>` +
    `<wps:cNvSpPr/><wps:spPr>${xfrm(y, 40)}<a:prstGeom prst="rect"><a:avLst/></a:prstGeom>` +
    `<a:solidFill><a:srgbClr val="${fill}"/></a:solidFill></wps:spPr>` +
    (options.text
      ? '<wps:txbx><w:txbxContent><w:p><w:r><w:t>Text</w:t></w:r></w:p></w:txbxContent></wps:txbx>' +
        '<wps:bodyPr wrap="square"><a:spAutoFit/></wps:bodyPr>'
      : '<wps:bodyPr/>') +
    '</wps:wsp>'
  );
}

const frame = (cy: number) =>
  `<a:xfrm><a:off x="0" y="0"/><a:ext cx="${100 * PT}" cy="${cy * PT}"/>` +
  `<a:chOff x="0" y="0"/><a:chExt cx="${100 * PT}" cy="${cy * PT}"/></a:xfrm>`;

describe('the member index of a fitted group member', () => {
  test('names the same member in its painted components, past hidden and nested members', () => {
    const nested =
      `<wpg:grpSp><wpg:cNvGrpSpPr/><wpg:grpSpPr>${frame(200)}</wpg:grpSpPr>` +
      `${member('00AA00', 0)}${member('0000AA', 50, { text: true })}</wpg:grpSp>`;
    const members =
      member('AA0000', 0, { hidden: true }) +
      member('777777', 0) +
      nested +
      member('AAAA00', 100, { text: true });
    const drawing =
      '<w:r><w:drawing><wp:inline><wp:extent cx="1270000" cy="2540000"/><wp:docPr id="1" name="G"/>' +
      `<a:graphic><a:graphicData uri="${WPG}"><wpg:wgp><wpg:cNvGrpSpPr/>` +
      `<wpg:grpSpPr>${frame(200)}</wpg:grpSpPr>${members}</wpg:wgp></a:graphicData></a:graphic>` +
      '</wp:inline></w:drawing></w:r>';
    const doc = readOoxmlPart(
      `<w:document ${NS}><w:body><w:p>${drawing}</w:p></w:body></w:document>`,
      {
        name: '/word/document.xml',
        contentType: 'app/xml',
      }
    );
    if (!doc.ok) throw new Error(doc.reason);
    const [projection] = indexInlineDrawingProjectionsInPart(doc.part).values();
    const fitting = projection!.groupTextboxes!.filter((box) => box.fitsText);
    expect(fitting).toHaveLength(2);
    const fills = fitting.map((box) =>
      projection!
        .vectorShape!.components.filter(
          (component) => component.groupMemberIndex === box.memberIndex
        )
        .map((component) => component.fillHex)
    );
    expect(fills).toEqual([['0000AA'], ['AAAA00']]);
  });
});
