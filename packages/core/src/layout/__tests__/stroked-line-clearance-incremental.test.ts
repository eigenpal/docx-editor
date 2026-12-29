// Text below a stroked horizontal `v:line` (CT_Line, ECMA-376 Part 4, 19.1.2.12) with `w10:wrap`
// `type="topAndBottom"` (CT_Wrap, 19.3.2.6), edited in a live session.
//
// The clearance follows the weight of the stroke (`v:stroke`, CT_Stroke, 19.1.2.21) and the
// compatibility mode (`w:compatSetting`, CT_CompatSetting, Part 1, 17.15.3.4). An edit above the
// line must leave the incremental layout equal to the layout of the same bytes opened again,
// and a save must keep the line as authored.

import { GlobalRegistrator } from '@happy-dom/global-registrator';
if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();

import { afterEach, describe, expect, test } from 'bun:test';
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate';
import { createDocxEditor, type DocxEditorInstance } from '../../editor/docx-editor.ts';
import { linesOf } from '../semantic-records.ts';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const CT = 'http://schemas.openxmlformats.org/package/2006/content-types';
const REL = 'http://schemas.openxmlformats.org/package/2006/relationships';
const OD = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const WML_TYPE = 'application/vnd.openxmlformats-officedocument.wordprocessingml';

const text = (value: string) => `<w:p><w:r><w:t>${value}</w:t></w:r></w:p>`;

function docx(weight: number, mode: number): Uint8Array {
  return zipSync({
    '[Content_Types].xml': strToU8(
      `<Types xmlns="${CT}">` +
        '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
        `<Override PartName="/word/document.xml" ContentType="${WML_TYPE}.document.main+xml"/>` +
        `<Override PartName="/word/settings.xml" ContentType="${WML_TYPE}.settings+xml"/>` +
        '</Types>'
    ),
    '_rels/.rels': strToU8(
      `<Relationships xmlns="${REL}"><Relationship Id="rId1" Type="${OD}/officeDocument" Target="word/document.xml"/></Relationships>`
    ),
    'word/_rels/document.xml.rels': strToU8(
      `<Relationships xmlns="${REL}"><Relationship Id="rId1" Type="${OD}/settings" Target="settings.xml"/></Relationships>`
    ),
    'word/document.xml': strToU8(
      `<w:document xmlns:w="${W}" xmlns:v="urn:schemas-microsoft-com:vml" ` +
        `xmlns:w10="urn:schemas-microsoft-com:office:word"><w:body>${text('Lead')}` +
        '<w:p><w:r><w:pict><v:line style="position:absolute;' +
        'mso-position-horizontal-relative:page;mso-position-vertical-relative:paragraph;z-index:1" ' +
        `from="72pt,40pt" to="400pt,40pt" strokeweight="${weight}pt">` +
        `<w10:wrap type="topAndBottom"/></v:line></w:pict></w:r></w:p>${text('Next').repeat(6)}` +
        '<w:sectPr><w:pgSz w:w="12240" w:h="15840"/>' +
        '<w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440"/></w:sectPr>' +
        '</w:body></w:document>'
    ),
    'word/settings.xml': strToU8(
      `<w:settings xmlns:w="${W}"><w:compat><w:compatSetting w:name="compatibilityMode" ` +
        `w:uri="http://schemas.microsoft.com/office/word" w:val="${mode}"/></w:compat></w:settings>`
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

const lineTops = (editor: DocxEditorInstance) =>
  linesOf(editor.surface!.layout()).map((line) => Math.round(line.box.y * 1000));

/** How far below the painted line the first text line after it starts, in points. */
function clearance(editor: DocxEditorInstance): number {
  const layout = editor.surface!.layout();
  const drawing = layout.pages.flatMap((page) => page.anchoredDrawings ?? [])[0]!;
  const below = linesOf(layout).filter((line) => line.box.y >= drawing.y - 0.001);
  return Math.min(...below.map((line) => line.box.y)) - drawing.y;
}

describe('text below a stroked horizontal line in a live session', () => {
  for (const [mode, expected] of [
    [12, 2],
    [15, 3],
  ] as const) {
    test(`mode ${mode}: an edit above equals the same bytes opened again`, async () => {
      const editor = mount(docx(5, mode));
      expect(clearance(editor)).toBeCloseTo(expected);
      const original = lineTops(editor);
      const surface = editor.surface!;
      const position = { paragraphId: surface.session.paragraphIds()[0]!, offset: 4 };
      surface.setSelection({ anchor: position, head: position });
      surface.splitParagraph();
      const incremental = lineTops(editor);
      expect(incremental).not.toEqual(original);
      expect(clearance(editor)).toBeCloseTo(expected);

      const saved = new Uint8Array(await editor.save());
      expect(incremental).toEqual(lineTops(mount(saved)));
      const xml = strFromU8(unzipSync(saved)['word/document.xml']!);
      for (const authored of ['from="72pt,40pt"', 'to="400pt,40pt"', 'strokeweight="5pt"'])
        expect(xml).toContain(authored);
      expect(xml).not.toContain('mso-wrap-distance');

      surface.undo();
      expect(lineTops(editor)).toEqual(original);
    });
  }
});
