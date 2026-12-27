// Delete and cut of ONE shape selected inside a group (`wpg:wgp`): the shape goes, the group and
// its other shapes stay where they are, and undo gives the shape back. In suggesting mode the
// edit is a tracked pair that a reviewer accepts or rejects.

import { GlobalRegistrator } from '@happy-dom/global-registrator';
if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();

import { afterEach, describe, expect, test } from 'bun:test';
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate';
import { docBytes, NS } from '../../store/__tests__/clipboard-round-trip-fixture.ts';
import { forgetOwnCopies } from '../../store/store/clipboard-own-fragment.ts';
import { createDocxEditor, type DocxEditorInstance } from '../docx-editor.ts';
import { BOX_TEXT, TEXT_BOX } from './drawing-paste-fixture.ts';
import { groupMemberBoxes } from '../group-member-selection.ts';
import { stubReviewModule } from './review-test-module.ts';
import {
  EMU,
  GROUP,
  GROUP_URI,
  R,
  SOLID,
  anchor,
  documentBytes,
  p,
  text,
  wsp,
} from './shape-selection-fixture.ts';

const IMAGE = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/image';
const LEFT = '9DC3E6';
const RIGHT = 'A9D18E';
const BODY = p(GROUP + text('Body')) + p(text('End'));

const editors: DocxEditorInstance[] = [];
afterEach(() => {
  for (const editor of editors.splice(0)) editor.destroy();
  forgetOwnCopies();
  document.body.replaceChildren();
});

async function open(bytes: Uint8Array, mode: 'edit' | 'suggest' | 'view' = 'edit') {
  const container = document.createElement('div');
  document.body.append(container);
  const editor = createDocxEditor({
    container,
    document: bytes,
    author: 'Reviewer',
    modules: [stubReviewModule()],
  });
  editors.push(editor);
  for (let i = 0; i < 5; i += 1) await new Promise((resolve) => setTimeout(resolve, 0));
  if (mode !== 'edit') editor.surface!.setEditingMode(mode);
  return { editor, container };
}

const files = async (editor: DocxEditorInstance) => unzipSync(new Uint8Array(await editor.save()));
const xmlOf = async (editor: DocxEditorInstance, part = 'word/document.xml') =>
  strFromU8((await files(editor))[part]!);
const count = (xml: string, piece: string) => xml.split(piece).length - 1;

function groupOf(editor: DocxEditorInstance) {
  const drawing = editor.surface!.layout().pages[0]!.anchoredDrawings![0]!;
  expect(editor.surface!.selectDrawing(drawing.drawingNodeId, drawing.paragraphId)).toBe(true);
  return drawing;
}

function selectMember(editor: DocxEditorInstance, index: number): string {
  const { drawingNodeId } = groupOf(editor);
  const box = groupMemberBoxes(editor.surface!.session.part(), drawingNodeId)![index]!;
  expect(editor.surface!.selectDrawingMember(box.id)).toBe(true);
  return drawingNodeId;
}

function press(container: HTMLElement, key: string, repeat = false): void {
  container
    .querySelector('.docx-pages')!
    .dispatchEvent(new KeyboardEvent('keydown', { key, repeat, bubbles: true, cancelable: true }));
}

/** A group drawing with `members` in a child space of its own size. */
const group = (members: string) =>
  anchor({
    id: 3,
    name: 'Group',
    x: 0,
    y: 300 * EMU,
    cx: 200 * EMU,
    cy: 40 * EMU,
    graphic: `<wpg:wgp><wpg:cNvGrpSpPr/>${frame('wpg:grpSpPr')}${members}</wpg:wgp>`,
    uri: GROUP_URI,
  });
const frame = (name: string) =>
  `<${name}><a:xfrm><a:off x="0" y="0"/><a:ext cx="${200 * EMU}" cy="${40 * EMU}"/>` +
  `<a:chOff x="0" y="0"/><a:chExt cx="${200 * EMU}" cy="${40 * EMU}"/></a:xfrm></${name}>`;
const box = (fill: string) => wsp(100 * EMU, 40 * EMU, 'rect', fill);
const nested = (members: string) =>
  `<wpg:grpSp><wpg:cNvPr id="40" name="Nested"/><wpg:cNvGrpSpPr/>${frame('wpg:grpSpPr')}${members}</wpg:grpSp>`;

describe('editing mode', () => {
  for (const key of ['Delete', 'Backspace'])
    test(`${key} removes the selected shape and keeps the group selected`, async () => {
      const { editor, container } = await open(documentBytes(BODY));
      const id = selectMember(editor, 0);
      const before = editor.surface!.layout().pages[0]!.anchoredDrawings![0]!;
      press(container, key);
      const xml = await xmlOf(editor);
      expect(xml).not.toContain(LEFT);
      expect(xml).toContain(RIGHT);
      // The frame and the other shape keep their place.
      expect(xml).toContain(`<a:off x="${100 * EMU}" y="0"/>`);
      const after = editor.surface!.layout().pages[0]!.anchoredDrawings![0]!;
      expect([after.x, after.y, after.width, after.height]).toEqual([
        before.x,
        before.y,
        before.width,
        before.height,
      ]);
      expect(editor.snapshot().image).toMatchObject({ id });
      expect(editor.snapshot().image?.memberId).toBeUndefined();
      expect(editor.exec({ type: 'undo' })).toMatchObject({ ok: true, changed: true });
      expect(await xmlOf(editor)).toContain(LEFT);
      expect(editor.exec({ type: 'redo' })).toMatchObject({ ok: true, changed: true });
      expect(await xmlOf(editor)).not.toContain(LEFT);
    });

  test('a held key stops after the shape, and a new press removes the group', async () => {
    const { editor, container } = await open(documentBytes(BODY));
    selectMember(editor, 0);
    press(container, 'Delete');
    press(container, 'Delete', true);
    press(container, 'Delete', true);
    expect(await xmlOf(editor)).toContain('<wpg:wgp>');
    press(container, 'Delete');
    expect(await xmlOf(editor)).not.toContain('<w:drawing>');
  });

  test('a cut takes the shape, and a paste puts it back as a drawing of its own', async () => {
    const { editor } = await open(documentBytes(BODY));
    selectMember(editor, 1);
    const flavours = editor.surface!.copyFlavours();
    expect(editor.can({ type: 'cut' }).ok).toBe(true);
    expect(editor.exec({ type: 'cut' })).toMatchObject({ ok: true, changed: true });
    expect(await xmlOf(editor)).not.toContain(RIGHT);
    const at = { paragraphId: editor.surface!.session.paragraphIds().at(-1)!, offset: 0 };
    editor.surface!.setSelection({ anchor: at, head: at });
    expect(editor.surface!.pasteRich(flavours.text, flavours.html)).toBe(true);
    const xml = await xmlOf(editor);
    expect(count(xml, RIGHT)).toBe(1);
    expect(count(xml, '<w:drawing>')).toBe(2);
    expect(count(xml, '<wpg:wgp>')).toBe(1);
  });

  test('the last shape takes the drawing with it', async () => {
    const { editor } = await open(documentBytes(p(group(box(SOLID(LEFT))) + text('Body'))));
    selectMember(editor, 0);
    expect(editor.exec({ type: 'deleteImage' })).toMatchObject({ ok: true });
    const xml = await xmlOf(editor);
    expect(xml).not.toContain('<w:drawing>');
    expect(xml).toContain('Body');
  });

  test('a nested group goes only when the deletion leaves it empty', async () => {
    const members = nested(box(SOLID(LEFT)) + box(SOLID('FFD966'))) + box(SOLID(RIGHT));
    const { editor } = await open(documentBytes(p(group(members) + text('Body'))));
    selectMember(editor, 0);
    expect(editor.exec({ type: 'deleteImage' })).toMatchObject({ ok: true });
    expect(await xmlOf(editor)).toContain('name="Nested"');
    selectMember(editor, 0);
    expect(editor.exec({ type: 'deleteImage' })).toMatchObject({ ok: true });
    const xml = await xmlOf(editor);
    expect(xml).not.toContain('Nested');
    expect(xml).toContain(RIGHT);
  });

  test('the older copy of the group loses the same shape', async () => {
    const drawing = /<w:drawing>.*<\/w:drawing>/s.exec(GROUP)![0];
    const twin = (color: string) =>
      `<v:rect style="width:50pt;height:20pt" fillcolor="#${color}"/>`;
    const alternate = (fallback: string) =>
      '<w:r><mc:AlternateContent xmlns:v="urn:schemas-microsoft-com:vml">' +
      `<mc:Choice Requires="wpg">${drawing}</mc:Choice><mc:Fallback><w:pict>` +
      `<v:group style="width:200pt;height:40pt">${fallback}</v:group></w:pict></mc:Fallback>` +
      '</mc:AlternateContent></w:r>';
    const matching = await open(
      documentBytes(p(alternate(twin('111111') + twin('222222')) + text('Body')))
    );
    selectMember(matching.editor, 0);
    expect(matching.editor.exec({ type: 'deleteImage' })).toMatchObject({ ok: true });
    let xml = await xmlOf(matching.editor);
    expect(xml).not.toContain('111111');
    expect(xml).toContain('fillcolor="#a9d18e"');
    // A copy that draws something else would keep the deleted shape, so it goes.
    const other = await open(documentBytes(p(alternate(twin('111111')) + text('Body'))));
    selectMember(other.editor, 0);
    expect(other.editor.exec({ type: 'deleteImage' })).toMatchObject({ ok: true });
    xml = await xmlOf(other.editor);
    expect(xml).not.toContain('111111');
    expect(xml).toContain(RIGHT);
  });

  test('a picture that only the shape shows leaves the file, and undo brings it back', async () => {
    const fill = `<a:blipFill><a:blip xmlns:r="${R}" r:embed="rIdPic"/><a:stretch><a:fillRect/></a:stretch></a:blipFill>`;
    const pictured = (members: string) => {
      const entries = unzipSync(documentBytes(p(group(members) + text('Body'))));
      const edit = (name: string, from: string, to: string) => {
        entries[name] = strToU8(strFromU8(entries[name]!).replace(from, to));
      };
      edit(
        'word/_rels/document.xml.rels',
        '</Relationships>',
        `<Relationship Id="rIdPic" Type="${IMAGE}" Target="media/image1.png"/></Relationships>`
      );
      edit(
        '[Content_Types].xml',
        '<Default Extension="xml"',
        '<Default Extension="png" ContentType="image/png"/><Default Extension="xml"'
      );
      entries['word/media/image1.png'] = new Uint8Array([137, 80, 78, 71]);
      return zipSync(entries);
    };
    const { editor } = await open(pictured(box(fill) + box(SOLID(RIGHT))));
    selectMember(editor, 0);
    expect(editor.exec({ type: 'deleteImage' })).toMatchObject({ ok: true });
    let saved = await files(editor);
    expect(saved['word/media/image1.png']).toBeUndefined();
    expect(strFromU8(saved['word/_rels/document.xml.rels']!)).not.toContain('rIdPic');
    expect(editor.exec({ type: 'undo' })).toMatchObject({ ok: true, changed: true });
    saved = await files(editor);
    expect(saved['word/media/image1.png']).toBeDefined();
    // A picture that another shape still shows stays.
    const shared = await open(pictured(box(fill) + box(fill)));
    selectMember(shared.editor, 0);
    expect(shared.editor.exec({ type: 'deleteImage' })).toMatchObject({ ok: true });
    expect((await files(shared.editor))['word/media/image1.png']).toBeDefined();
  });

  test('viewing mode refuses and changes nothing', async () => {
    const { editor, container } = await open(documentBytes(BODY), 'view');
    const drawing = editor.surface!.layout().pages[0]!.anchoredDrawings![0]!;
    editor.surface!.selectDrawing(drawing.drawingNodeId, drawing.paragraphId);
    const member = groupMemberBoxes(editor.surface!.session.part(), drawing.drawingNodeId)![0]!;
    editor.surface!.selectDrawingMember(member.id);
    press(container, 'Delete');
    expect(editor.exec({ type: 'cut' }).ok).toBe(false);
    expect(await xmlOf(editor)).toContain(LEFT);
  });
});

describe('suggesting mode', () => {
  for (const protectedBox of [
    BOX_TEXT.replace('<wps:txbx>', '<wps:txbx id="61">'),
    BOX_TEXT.replace(
      '<w:r>',
      '<w:bookmarkStart w:id="3" w:name="Inside"/><w:bookmarkEnd w:id="3"/><w:r>'
    ),
    BOX_TEXT.replace('<w:r>', '<w:r><w:commentReference w:id="2"/></w:r><w:r>'),
  ])
    test(`protect references inside a group during a suggestion: ${protectedBox.slice(0, 54)}`, async () => {
      const member = box(SOLID(RIGHT)).replace('<wps:bodyPr/>', protectedBox + '<wps:bodyPr/>');
      const linked = protectedBox.includes('id="61"')
        ? p(TEXT_BOX.replace(BOX_TEXT, '<wps:linkedTxbx id="61" seq="1"/>'))
        : '';
      const source = docBytes({
        body: p(group(box(SOLID(LEFT)) + member) + text('Body')) + linked,
      });
      const { editor, container } = await open(source, 'suggest');
      selectMember(editor, 0);
      const before = await xmlOf(editor);
      expect(editor.can({ type: 'copy' }).ok).toBe(true);
      expect(editor.can({ type: 'cut' }).ok).toBe(false);
      expect(editor.exec({ type: 'deleteImage' }).ok).toBe(false);
      press(container, 'Delete');
      expect(await xmlOf(editor)).toBe(before);
      editor.surface!.setEditingMode('edit');
      selectMember(editor, 0);
      expect(editor.exec({ type: 'deleteImage' }).ok).toBe(true);
      const after = await xmlOf(editor);
      expect(after).not.toContain(LEFT);
      expect(after).toContain('Box one.');
      if (linked) {
        expect(after).toContain('<wps:txbx id="61"');
        expect(after).toContain('<wps:linkedTxbx id="61"');
      }
    });

  const insertion = /<w:ins [^>]*>(?:(?!<\/w:ins>).)*<w:drawing>.*?<\/w:ins>/s;
  const deletion = /<w:del [^>]*>(?:(?!<\/w:del>).)*<w:drawing>.*?<\/w:del>/s;

  test('the deletion proposes the group without the shape, as one undo step', async () => {
    const { editor, container } = await open(documentBytes(BODY), 'suggest');
    const before = await xmlOf(editor);
    selectMember(editor, 0);
    press(container, 'Delete');
    const xml = await xmlOf(editor);
    const struck = deletion.exec(xml)![0];
    const proposed = insertion.exec(xml)![0];
    expect(struck).toContain(LEFT);
    expect(struck).toContain(RIGHT);
    expect(proposed).not.toContain(LEFT);
    expect(proposed).toContain(RIGHT);
    // The proposed group is the selected one.
    const selected = editor.snapshot().image!;
    expect(selected.memberId).toBeUndefined();
    expect(editor.exec({ type: 'undo' })).toMatchObject({ ok: true, changed: true });
    expect(await xmlOf(editor)).toBe(before);
  });

  for (const decision of ['accept', 'reject'] as const)
    test(`${decision} leaves one group`, async () => {
      const { editor } = await open(documentBytes(BODY), 'suggest');
      selectMember(editor, 0);
      expect(editor.exec({ type: 'deleteImage' })).toMatchObject({ ok: true });
      editor.surface!.setEditingMode('edit');
      expect(
        editor.exec({
          type: decision === 'accept' ? 'acceptAllRevisions' : 'rejectAllRevisions',
        })
      ).toMatchObject({ ok: true });
      const xml = await xmlOf(editor);
      expect(count(xml, '<w:drawing>')).toBe(1);
      expect(count(xml, LEFT)).toBe(decision === 'accept' ? 0 : 1);
      expect(count(xml, RIGHT)).toBe(1);
      expect(xml).not.toMatch(/<w:(ins|del) /);
    });

  test('a second deletion changes the proposal and strikes the original once', async () => {
    const three = group(box(SOLID(LEFT)) + box(SOLID('FFD966')) + box(SOLID(RIGHT)));
    const { editor } = await open(documentBytes(p(three + text('Body'))), 'suggest');
    selectMember(editor, 0);
    expect(editor.exec({ type: 'deleteImage' })).toMatchObject({ ok: true });
    const id = editor.snapshot().image!.id;
    const member = groupMemberBoxes(editor.surface!.session.part(), id)![0]!;
    expect(editor.surface!.selectDrawingMember(member.id)).toBe(true);
    expect(editor.exec({ type: 'deleteImage' })).toMatchObject({ ok: true });
    const xml = await xmlOf(editor);
    expect(count(xml, '<w:drawing>')).toBe(2);
    expect(count(xml, '<w:del ')).toBe(1);
    expect(insertion.exec(xml)![0]).toContain(RIGHT);
    expect(insertion.exec(xml)![0]).not.toContain('FFD966');
  });

  for (const decision of ['acceptAllRevisions', 'rejectAllRevisions'] as const)
    test(`${decision} preserves marks beside a group exactly once`, async () => {
      const source = docBytes({
        body: p(
          '<w:r><w:ptab w:alignment="right" w:relativeTo="margin" w:leader="dot"/></w:r>' +
            '<w:commentRangeStart w:id="0"/><w:bookmarkStart w:id="1" w:name="MyGroup"/>' +
            GROUP +
            '<w:bookmarkEnd w:id="1"/><w:commentRangeEnd w:id="0"/>' +
            '<w:r><w:commentReference w:id="0"/></w:r>' +
            text('Body')
        ),
        rels: [['rC', 'comments', 'comments.xml']],
        files: {
          'word/comments.xml': `<w:comments ${NS}><w:comment w:id="0" w:author="A">${p(text('Note'))}</w:comment></w:comments>`,
        },
        types: {
          '/word/comments.xml':
            'application/vnd.openxmlformats-officedocument.wordprocessingml.comments+xml',
        },
      });
      const { editor } = await open(source, 'suggest');
      selectMember(editor, 0);
      expect(editor.exec({ type: 'deleteImage' })).toMatchObject({ ok: true, changed: true });
      const pending = await xmlOf(editor);
      editor.surface!.setEditingMode('edit');
      expect(editor.exec({ type: decision })).toMatchObject({ ok: true, changed: true });
      for (const xml of [pending, await xmlOf(editor)]) {
        for (const marker of [
          'commentRangeStart',
          'commentRangeEnd',
          'commentReference',
          'bookmarkStart',
          'bookmarkEnd',
          'ptab',
        ])
          expect(count(xml, '<w:' + marker + ' ')).toBe(1);
        expect(xml).toContain('w:name="MyGroup"');
      }
    });
});

test('a shape of a group in a header goes, and the body stays', async () => {
  const header = p(
    GROUP.replace(
      '<w:r><w:drawing>',
      '<w:r><w:drawing xmlns:wpg="http://schemas.microsoft.com/office/word/2010/wordprocessingGroup">'
    )
  );
  const { editor } = await open(documentBytes(p(text('Body')), header));
  const scope = editor.surface!.session;
  const part = [...scope.currentPackage().parts.values()].find((x) => x.name.includes('header'))!;
  const { shapeFormatTargets } = await import('../../store/package/shape-format.ts');
  const drawing = findDrawing(part.root)!;
  const targets = shapeFormatTargets(part, drawing);
  if (typeof targets === 'string') throw new Error(targets);
  const result = scope.deleteImage(
    { kind: 'headerFooter', rId: 'rIdH' },
    drawing,
    targets.shapes[0]!.id
  );
  expect(result).toMatchObject({ ok: true });
  const xml = await xmlOf(editor, 'word/header1.xml');
  expect(xml).not.toContain(LEFT);
  expect(xml).toContain(RIGHT);
  expect(await xmlOf(editor)).toContain('Body');
});

function findDrawing(node: import('../../store/package/ooxml-tree.ts').OoxmlNode): string | null {
  if (node.kind === 'textValue') return null;
  if (node.localName === 'drawing') return node.id;
  for (const child of node.children as readonly (typeof node)[]) {
    const found = findDrawing(child);
    if (found) return found;
  }
  return null;
}

test('the selection lock protects the group and each member', async () => {
  const locked = GROUP.replace(
    '<wp:cNvGraphicFramePr/>',
    '<wp:cNvGraphicFramePr><a:graphicFrameLocks noSelect="1"/></wp:cNvGraphicFramePr>'
  );
  const { editor } = await open(documentBytes(p(locked + text('Body'))));
  const session = editor.surface!.session;
  const drawing = findDrawing(session.part().root)!;
  const { shapeFormatTargets } = await import('../../store/package/shape-format.ts');
  const targets = shapeFormatTargets(session.part(), drawing);
  if (typeof targets === 'string') throw new Error(targets);
  const before = session.currentPackage();
  for (const member of [undefined, targets.shapes[0]!.id]) {
    expect(session.deleteImage({ kind: 'body' }, drawing, member)).toMatchObject({
      ok: false,
      reason: 'drawing-locked',
    });
    expect(session.currentPackage()).toBe(before);
  }
});
