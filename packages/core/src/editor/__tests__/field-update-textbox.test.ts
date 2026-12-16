// An explicit field update writes the REF (ECMA-376 Part 1, §17.16.5.51) and PAGEREF
// (§17.16.5.45) results of a text-box story (`w:txbxContent`, `CT_TxbxContent`, §20.4.2.38) in
// the body part, through a `w:fldChar` field (`CT_FldChar`, §17.16.18) or a `w:fldSimple` field
// (`CT_SimpleField`, §17.16.19). Text boxes paint their cached result, so only the update
// changes what they show. The update is one undo step, survives save and reopen, and follows
// the editing mode.

import { GlobalRegistrator } from '@happy-dom/global-registrator';
if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();

import { afterEach, describe, expect, test } from 'bun:test';
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate';
import { createDocxEditor, type DocxEditorInstance } from '../docx-editor.ts';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const CT = 'http://schemas.openxmlformats.org/package/2006/content-types';
const REL = 'http://schemas.openxmlformats.org/package/2006/relationships';
const WP = 'http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing';
const A = 'http://schemas.openxmlformats.org/drawingml/2006/main';
const WPS = 'http://schemas.microsoft.com/office/word/2010/wordprocessingShape';
const MC = 'http://schemas.openxmlformats.org/markup-compatibility/2006';
const V = 'urn:schemas-microsoft-com:vml';
const W10 = 'urn:schemas-microsoft-com:office:word';

const run = (text: string) => `<w:r><w:t xml:space="preserve">${text}</w:t></w:r>`;
const p = (inner: string) => `<w:p>${inner}</w:p>`;
const complexField = (instr: string, cached: string) =>
  '<w:r><w:fldChar w:fldCharType="begin"/></w:r>' +
  `<w:r><w:instrText xml:space="preserve"> ${instr} </w:instrText></w:r>` +
  '<w:r><w:fldChar w:fldCharType="separate"/></w:r>' +
  `<w:r><w:rPr><w:b/></w:rPr><w:t xml:space="preserve">${cached}</w:t></w:r>` +
  '<w:r><w:fldChar w:fldCharType="end"/></w:r>';
const simpleField = (instr: string, cached: string) =>
  `<w:fldSimple w:instr=" ${instr} ">${run(cached)}</w:fldSimple>`;

/** The text box content: "Text box field: " (16 characters), then the field atom. */
const BOX_LINE = (field: string) =>
  `<w:txbxContent>${p(run('Text box field: ') + field)}</w:txbxContent>`;
const FIELD_OFFSET = 16;

/** An inline DrawingML text box, as the reported document writes it. */
const inlineWps = (content: string) =>
  `<w:r><w:drawing xmlns:wp="${WP}" xmlns:a="${A}" xmlns:wps="${WPS}">` +
  '<wp:inline distT="0" distB="0" distL="0" distR="0"><wp:extent cx="4114800" cy="457200"/>' +
  '<wp:effectExtent l="0" t="0" r="0" b="0"/><wp:docPr id="504" name="Text Box 504"/>' +
  `<a:graphic><a:graphicData uri="${WPS}"><wps:wsp><wps:cNvSpPr txBox="1"/>` +
  '<wps:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="4114800" cy="457200"/></a:xfrm>' +
  '<a:prstGeom prst="rect"><a:avLst/></a:prstGeom></wps:spPr>' +
  `<wps:txbx>${content}</wps:txbx><wps:bodyPr/></wps:wsp></a:graphicData></a:graphic>` +
  '</wp:inline></w:drawing></w:r>';

/** The same box in `mc:AlternateContent`, with a VML fallback that holds a second copy. */
const alternateContent = (content: string) =>
  `<w:r><mc:AlternateContent xmlns:mc="${MC}" xmlns:wps="${WPS}"><mc:Choice Requires="wps">` +
  inlineWps(content).slice('<w:r>'.length, -'</w:r>'.length) +
  '</mc:Choice><mc:Fallback><w:pict><v:rect style="width:324pt;height:36pt">' +
  `<v:textbox>${content}</v:textbox></v:rect></w:pict></mc:Fallback></mc:AlternateContent></w:r>`;

/** A legacy VML text box (`v:textbox`), inline in its line. */
const vmlBox = (content: string) =>
  '<w:r><w:pict><v:shape type="#_x0000_t202" style="width:324pt;height:36pt;' +
  'mso-position-horizontal-relative:char;mso-position-vertical-relative:line">' +
  `<v:textbox>${content}</v:textbox><w10:anchorlock/></v:shape></w:pict></w:r>`;

const BOOKMARK =
  `<w:bookmarkStart w:id="900" w:name="QaPolicyName"/>${run('Harbor Light Policy')}` +
  '<w:bookmarkEnd w:id="900"/>';

function docx(box: string, header = ''): Uint8Array {
  const body = p(run('Bookmarked line: ') + BOOKMARK) + p(box) + p(run('After the box.'));
  const files: Record<string, Uint8Array> = {
    '[Content_Types].xml': strToU8(
      `<Types xmlns="${CT}"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>` +
        '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>' +
        (header
          ? '<Override PartName="/word/header1.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.header+xml"/>'
          : '') +
        '</Types>'
    ),
    '_rels/.rels': strToU8(
      `<Relationships xmlns="${REL}"><Relationship Id="rId1" Type="${R}/officeDocument" Target="word/document.xml"/></Relationships>`
    ),
    'word/document.xml': strToU8(
      `<w:document xmlns:w="${W}" xmlns:r="${R}" xmlns:v="${V}" xmlns:w10="${W10}">` +
        `<w:body>${body}<w:sectPr>` +
        (header ? '<w:headerReference w:type="default" r:id="rH"/>' : '') +
        '</w:sectPr></w:body></w:document>'
    ),
  };
  if (header) {
    files['word/_rels/document.xml.rels'] = strToU8(
      `<Relationships xmlns="${REL}"><Relationship Id="rH" Type="${R}/header" Target="header1.xml"/></Relationships>`
    );
    files['word/header1.xml'] = strToU8(
      `<w:hdr xmlns:w="${W}" xmlns:r="${R}">${p(header)}</w:hdr>`
    );
  }
  return zipSync(files);
}

const mounted: { editor: DocxEditorInstance; container: HTMLElement }[] = [];
function mount(bytes: Uint8Array): DocxEditorInstance {
  const container = document.createElement('div');
  document.body.appendChild(container);
  const editor = createDocxEditor({ container, document: bytes });
  mounted.push({ editor, container });
  return editor;
}
afterEach(() => {
  for (const { editor, container } of mounted.splice(0)) {
    editor.destroy();
    container.remove();
  }
});

async function documentXml(editor: DocxEditorInstance): Promise<string> {
  return strFromU8(unzipSync(new Uint8Array(await editor.save()))['word/document.xml']!);
}

/** Every `w:txbxContent` of the saved body, in document order. */
async function boxXml(editor: DocxEditorInstance): Promise<string[]> {
  return (await documentXml(editor)).match(/<w:txbxContent>.*?<\/w:txbxContent>/g) ?? [];
}

/** Enter the text box through Find and put the caret in the field result. */
function caretInBoxField(editor: DocxEditorInstance): void {
  const match = editor.findMatches('Text box field')[0]!;
  expect(match.scope?.kind).toBe('frame');
  const surface = editor.surface!;
  expect(surface.setActiveScope(match.scope!)).toBe(true);
  const paragraphId = surface.state().selection.head.paragraphId;
  const at = { paragraphId, offset: FIELD_OFFSET };
  surface.setSelection({ anchor: at, head: at });
}

function paintedBox(): string {
  return [...document.querySelectorAll('[data-textbox-paragraph-id]')]
    .map((node) => node.textContent ?? '')
    .join('|');
}

describe('a field update in a text box', () => {
  test('the context command writes the REF result, as one undo and redo step', async () => {
    const editor = mount(docx(inlineWps(BOX_LINE(complexField('REF QaPolicyName', 'OLD BOX')))));
    caretInBoxField(editor);
    expect(editor.surface!.fieldUpdateState().atSelection).toBe(true);
    expect(editor.surface!.fieldUpdateRefusal('selection')).toBeNull();
    expect(editor.exec({ type: 'updateFields' }).ok).toBe(true);
    editor.surface!.layout();
    expect(paintedBox()).toContain('Harbor Light Policy');
    expect(paintedBox()).not.toContain('OLD BOX');
    const [updated] = await boxXml(editor);
    expect(updated).toContain('Harbor Light Policy');
    expect(updated).not.toContain('OLD BOX');
    // The instruction and the result formatting stay.
    expect(updated).toContain(' REF QaPolicyName ');
    expect(updated).toContain('<w:b/>');

    expect(editor.exec({ type: 'undo' }).ok).toBe(true);
    expect((await boxXml(editor))[0]).toContain('OLD BOX');
    expect(editor.exec({ type: 'redo' }).ok).toBe(true);
    expect((await boxXml(editor))[0]).toContain('Harbor Light Policy');

    const reopened = mount(new Uint8Array(await editor.save()));
    expect((await boxXml(reopened))[0]).toContain('Harbor Light Policy');
    reopened.surface!.layout();
    expect(editor.findMatches('Harbor Light Policy').some((m) => m.scope?.kind === 'frame')).toBe(
      true
    );
  });

  test('F9 updates the field at the caret in the box', async () => {
    const editor = mount(docx(inlineWps(BOX_LINE(complexField('REF QaPolicyName', 'OLD BOX')))));
    caretInBoxField(editor);
    const pages = document.querySelector<HTMLElement>('.docx-pages')!;
    pages.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'F9', bubbles: true, cancelable: true })
    );
    expect((await boxXml(editor))[0]).toContain('Harbor Light Policy');
  });

  test('a range over the box paragraphs updates their fields', async () => {
    const box = `<w:txbxContent>${p(run('First ') + complexField('REF QaPolicyName', 'OLD ONE'))}${p(
      run('Second ') + simpleField('REF QaPolicyName', 'OLD TWO')
    )}</w:txbxContent>`;
    const editor = mount(docx(inlineWps(box)));
    const match = editor.findMatches('First')[0]!;
    const surface = editor.surface!;
    expect(surface.setActiveScope(match.scope!)).toBe(true);
    const first = surface.state().selection.head.paragraphId;
    const second = editor.findMatches('Second')[0]!.blockId;
    expect(second).not.toBe(first);
    surface.setSelection({
      anchor: { paragraphId: first, offset: 0 },
      head: { paragraphId: second, offset: 9 },
    });
    expect(editor.exec({ type: 'updateFields' }).ok).toBe(true);
    const [saved] = await boxXml(editor);
    expect(saved).not.toContain('OLD ONE');
    expect(saved).not.toContain('OLD TWO');
    expect(saved.match(/Harbor Light Policy/g)).toHaveLength(2);
    expect(editor.exec({ type: 'undo' }).ok).toBe(true);
    expect((await boxXml(editor))[0]).toContain('OLD ONE');
    expect((await boxXml(editor))[0]).toContain('OLD TWO');
  });

  test('a VML text box and an alternate-content box update', async () => {
    for (const shape of [vmlBox, alternateContent]) {
      const editor = mount(docx(shape(BOX_LINE(complexField('REF QaPolicyName', 'OLD BOX')))));
      caretInBoxField(editor);
      expect(editor.exec({ type: 'updateFields' }).ok).toBe(true);
      // Save keeps a fallback copy in step with the DrawingML copy.
      for (const box of await boxXml(editor)) {
        expect(box).toContain('Harbor Light Policy');
        expect(box).not.toContain('OLD BOX');
      }
    }
  });

  test('only the field at the caret changes: the body field keeps its cache', async () => {
    const bytes = docx(inlineWps(BOX_LINE(complexField('REF QaPolicyName', 'OLD BOX'))))
      // A second stale REF in the body, after the box.
      .slice();
    const xml = strFromU8(unzipSync(bytes)['word/document.xml']!).replace(
      run('After the box.'),
      run('Body ') + complexField('REF QaPolicyName', 'OLD BODY')
    );
    const files = unzipSync(bytes);
    files['word/document.xml'] = strToU8(xml);
    const editor = mount(zipSync(files));
    caretInBoxField(editor);
    expect(editor.exec({ type: 'updateFields' }).ok).toBe(true);
    const saved = await documentXml(editor);
    expect(saved).toContain('OLD BODY');
    expect(saved).not.toContain('OLD BOX');
    // A document update covers the box and the body together, as one undo step.
    expect(editor.exec({ type: 'undo' }).ok).toBe(true);
    expect(editor.exec({ type: 'updateFields', scope: 'document' }).ok).toBe(true);
    const all = await documentXml(editor);
    expect(all).not.toContain('OLD BODY');
    expect(all).not.toContain('OLD BOX');
    expect(editor.exec({ type: 'undo' }).ok).toBe(true);
    const undone = await documentXml(editor);
    expect(undone).toContain('OLD BODY');
    expect(undone).toContain('OLD BOX');
  });

  test('a text box whose only field is stale counts for a document update', async () => {
    const editor = mount(docx(inlineWps(BOX_LINE(complexField('REF QaPolicyName', 'OLD BOX')))));
    expect(editor.surface!.fieldUpdateRefusal('document')).toBeNull();
    expect(editor.exec({ type: 'updateFields', scope: 'document' }).ok).toBe(true);
    expect((await boxXml(editor))[0]).toContain('Harbor Light Policy');
  });

  test('view mode and suggesting refuse the update and write nothing', async () => {
    const editor = mount(docx(inlineWps(BOX_LINE(complexField('REF QaPolicyName', 'OLD BOX')))));
    caretInBoxField(editor);
    editor.surface!.setEditingMode('suggest');
    expect(editor.exec({ type: 'updateFields' }).ok).toBe(false);
    expect(editor.exec({ type: 'setEditingMode', mode: 'viewing' }).ok).toBe(true);
    expect(editor.exec({ type: 'updateFields' }).ok).toBe(false);
    expect((await boxXml(editor))[0]).toContain('OLD BOX');
  });

  test('a field locked with w:fldLock keeps its result', async () => {
    const locked = complexField('REF QaPolicyName', 'OLD BOX').replace(
      'w:fldCharType="begin"',
      'w:fldCharType="begin" w:fldLock="true"'
    );
    const editor = mount(docx(inlineWps(BOX_LINE(locked))));
    caretInBoxField(editor);
    expect(editor.surface!.fieldUpdateRefusal('selection')?.code).toBe('locked');
    expect(editor.exec({ type: 'updateFields' }).ok).toBe(false);
    expect((await boxXml(editor))[0]).toContain('OLD BOX');
  });
});

// A PAGEREF (§17.16.5.45) in txbxContent (CT_TxbxContent §20.4.2.38)
// can be the only reference to its bookmark. The body then has no page marker for it.
test('a page reference found only in a text box uses the destination section number', async () => {
  const box = BOX_LINE(complexField('PAGEREF QaPolicyName \\* ROMAN', 'OLD BOX'));
  const files = unzipSync(docx(inlineWps(box)));
  files['word/document.xml'] = strToU8(
    strFromU8(files['word/document.xml']!).replace(
      '<w:sectPr>',
      '<w:sectPr><w:pgNumType w:start="7"/>'
    )
  );
  const editor = mount(zipSync(files));
  caretInBoxField(editor);
  expect(editor.can({ type: 'updateFields' })).toMatchObject({ ok: true });
  expect(editor.exec({ type: 'updateFields' })).toMatchObject({ ok: true });
  editor.surface!.layout();
  expect(paintedBox()).toContain('VII');
  expect((await boxXml(editor))[0]).toContain('>VII<');
  expect(editor.exec({ type: 'undo' }).ok).toBe(true);
  expect((await boxXml(editor))[0]).toContain('OLD BOX');
  expect(editor.exec({ type: 'updateFields', scope: 'document' }).ok).toBe(true);
  const reopened = mount(new Uint8Array(await editor.save()));
  expect((await boxXml(reopened))[0]).toContain('>VII<');
});
