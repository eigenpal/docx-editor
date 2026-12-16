import { createDocxEditor } from '../docx-editor.ts';
import { expect, test } from 'bun:test';
import {
  decodePort,
  inField,
  wrapped,
  docx,
  open,
  firstId,
  vmlObject,
  saved,
  OLD_DATA,
  PNG_A,
} from './embedded-object-fixtures.ts';
import { selectedDrawingOverlayTargetOf } from '../drawing-overlay-target.ts';
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate';

test('resize an inline object without replacing either part', async () => {
  const editor = open(docx([vmlObject()]));
  try {
    const s = editor.surface!,
      id = firstId(editor);
    expect(s.selectDrawing(id, s.session.paragraphIds()[0]!)).toBe(true);
    expect(selectedDrawingOverlayTargetOf(s)).toMatchObject({
      canResize: true,
      canMove: false,
      aspectLocked: false,
    });
    expect(
      editor.exec({ type: 'setImageProperties', widthEmu: 180 * 12700, heightEmu: 90 * 12700 })
    ).toMatchObject({ ok: true });
    const files = await saved(editor);
    expect(strFromU8(files['word/document.xml']!)).toContain('width:180pt;height:90pt');
    expect(files['word/embeddings/oleObject1.bin']).toEqual(OLD_DATA);
    expect(files['word/media/image1.png']).toEqual(PNG_A);
    expect(editor.exec({ type: 'undo' }).ok).toBe(true);
    expect(editor.query({ type: 'embeddedObjects' })[0]?.widthPoints).toBe(120);
    expect(editor.exec({ type: 'redo' }).ok).toBe(true);
    expect(editor.query({ type: 'embeddedObjects' })[0]?.widthPoints).toBe(180);
  } finally {
    editor.destroy();
  }
});

test('a pointer press on the preview selects the object frame', () => {
  const container = document.createElement('div');
  const editor = createDocxEditor({
    container,
    document: docx([vmlObject()], { bare: true }),
    imageDecodePort: decodePort,
  });
  try {
    const painted = container.querySelector('[data-drawing-node-id]')!;
    painted.dispatchEvent(new Event('pointerdown', { bubbles: true }));
    expect(selectedDrawingOverlayTargetOf(editor.surface)).toMatchObject({
      id: firstId(editor),
      canResize: true,
    });
    expect(editor.snapshot().embeddedObject?.drawingNodeId).toBe(firstId(editor));
    expect(editor.can({ type: 'transformImage', action: 'rotateCW' }).ok).toBe(false);
    expect(editor.can({ type: 'deleteImage' }).ok).toBe(false);
  } finally {
    editor.destroy();
  }
});

test('both VML containers respect aspect and selection locks', () => {
  for (const markup of [
    vmlObject(),
    vmlObject()
      .replace(/w:object[^>]*>/, 'w:pict>')
      .replace('</w:object>', '</w:pict>'),
  ]) {
    for (const key of ['selection', 'aspectratio']) {
      const editor = open(
        docx([markup.replace('</v:shape>', '<o:lock ' + key + '="t"/></v:shape>')], { table: true })
      );
      try {
        const s = editor.surface!,
          id = firstId(editor);
        expect(s.selectDrawing(id, s.session.paragraphIds()[0]!)).toBe(true);
        const target = selectedDrawingOverlayTargetOf(s);
        const resize = (height: number) =>
          s.applyDrawingOps([
            {
              op: 'resizeDrawing',
              drawingNodeId: id,
              extentEmu: { cx: 180 * 12700, cy: height * 12700 },
            },
          ]);
        expect(resize(100).rejected).toBe(true);
        if (key === 'selection') {
          expect(target).toBeNull();
          expect(resize(90).rejected).toBe(true);
        } else {
          expect(target).toMatchObject({ canResize: true, aspectLocked: true });
          expect(resize(90).committed).toBe(true);
        }
      } finally {
        editor.destroy();
      }
    }
  }
});

test('no untracked resize in suggesting mode or write to a linked object', () => {
  for (const link of [false, true]) {
    const editor = open(docx([vmlObject()], { link }));
    try {
      if (!link) expect(editor.exec({ type: 'setEditingMode', mode: 'suggesting' }).ok).toBe(true);
      const s = editor.surface!,
        id = firstId(editor);
      s.selectDrawing(id, s.session.paragraphIds()[0]!);
      expect(selectedDrawingOverlayTargetOf(s)?.canResize).toBe(false);
      expect(
        s.applyDrawingOps([
          {
            op: 'resizeDrawing',
            drawingNodeId: id,
            extentEmu: { cx: 180 * 12700, cy: 90 * 12700 },
          },
        ]).rejected
      ).toBe(true);
      expect(editor.query({ type: 'embeddedObjects' })[0]?.widthPoints).toBe(120);
    } finally {
      editor.destroy();
    }
  }
});

test('protected object sizes stay unchanged through commands and direct ops', () => {
  for (const markup of [
    wrapped('<w:del w:id="6" w:author="Other">', '</w:del>', vmlObject()),
    inField('DATE', vmlObject()),
    ...['<w:lock w:val="contentLocked"/>', '<w:dataBinding w:storeItemID="{1}" w:xpath="/a"/>'].map(
      (pr) =>
        wrapped(
          '<w:sdt><w:sdtPr>' + pr + '</w:sdtPr><w:sdtContent>',
          '</w:sdtContent></w:sdt>',
          vmlObject()
        )
    ),
    vmlObject().replace('r:id="rOle"/>', 'r:id="rOle"><o:LockedField/></o:OLEObject>'),
    vmlObject(),
  ]) {
    const editor = open(docx([markup]));
    try {
      const s = editor.surface!,
        id = firstId(editor);
      if (markup === vmlObject())
        expect(editor.exec({ type: 'toggleDocumentProtection' }).ok).toBe(true);
      s.selectDrawing(id, s.session.paragraphIds()[0]!);
      expect(selectedDrawingOverlayTargetOf(s)?.canResize).not.toBe(true);
      expect(editor.can({ type: 'setImageProperties', widthEmu: 180 * 12700 }).ok).toBe(false);
      expect(
        s.applyDrawingOps([
          {
            op: 'resizeDrawing',
            drawingNodeId: id,
            extentEmu: { cx: 180 * 12700, cy: 90 * 12700 },
          },
        ]).rejected
      ).toBe(true);
    } finally {
      editor.destroy();
    }
  }
});

test('a later object inherits a shared aspect lock unless its shape overrides it', () => {
  const template =
    '<v:shapetype id="_x0000_t75" coordsize="21600,21600" o:spt="75" o:preferrelative="t" path="m@4@5l@4@11@9@11@9@5xe" filled="f" stroked="f"><v:stroke joinstyle="miter"/><v:path o:extrusionok="f" gradientshapeok="t" o:connecttype="rect"/><o:lock v:ext="edit" aspectratio="t"/></v:shapetype>';
  const editor = open(
    docx([
      vmlObject().replace('<v:shape ', template + '<v:shape '),
      vmlObject(),
      vmlObject().replace('</v:shape>', '<o:lock aspectratio="f"/></v:shape>'),
    ])
  );
  try {
    const s = editor.surface!;
    const objects = editor.query({ type: 'embeddedObjects' });
    for (const [index, object] of objects.entries()) {
      s.selectDrawing(object.drawingNodeId, s.session.paragraphIds()[0]!);
      expect(selectedDrawingOverlayTargetOf(s)?.aspectLocked).toBe(index !== 2);
    }
  } finally {
    editor.destroy();
  }
});

test('pasting text or inserting a picture keeps the selected object', async () => {
  for (const picture of [false, true]) {
    const editor = open(docx([vmlObject()]));
    try {
      const s = editor.surface!,
        id = firstId(editor);
      s.selectDrawing(id, s.session.paragraphIds()[0]!);
      if (picture) {
        const inserted = await editor.executeImageCommand({
          type: 'insertImage',
          data: PNG_A,
          mime: 'image/png',
          widthPoints: 10,
          heightPoints: 10,
        });
        expect(inserted.ok).toBe(true);
      } else expect(editor.exec({ type: 'paste', text: 'ABC' }).ok).toBe(true);
      expect(editor.query({ type: 'embeddedObjects' })).toHaveLength(1);
      expect(firstId(editor)).toBe(id);
    } finally {
      editor.destroy();
    }
  }
});

test('resizing needs no raster decoder and keeps the original EMF preview', async () => {
  const emf = new Uint8Array(108);
  const view = new DataView(emf.buffer);
  for (const [offset, value] of [
    [0, 1],
    [4, 88],
    [40, 0x464d4520],
    [44, 65536],
    [48, 108],
    [52, 2],
    [88, 14],
    [92, 20],
    [104, 20],
  ] as const)
    view.setUint32(offset, value, true);
  const files = unzipSync(
    docx([vmlObject()], { types: '<Default Extension="emf" ContentType="image/x-emf"/>' })
  );
  const rels = 'word/_rels/document.xml.rels';
  files[rels] = strToU8(strFromU8(files[rels]!).replace('image1.png', 'image1.emf'));
  delete files['word/media/image1.png'];
  files['word/media/image1.emf'] = emf;
  const editor = open(zipSync(files));
  const before = await saved(editor);
  try {
    const s = editor.surface!;
    s.selectDrawing(firstId(editor), s.session.paragraphIds()[0]!);
    expect(selectedDrawingOverlayTargetOf(s)?.canResize).toBe(true);
    expect(
      editor.exec({ type: 'setImageProperties', widthEmu: 90 * 12700, heightEmu: 45 * 12700 }).ok
    ).toBe(true);
    const result = await saved(editor);
    expect(result['word/media/image1.emf']).toEqual(emf);
    expect(result[rels]).toEqual(before[rels]);
    expect(editor.query({ type: 'embeddedObjects' })[0]).toMatchObject({
      widthPoints: 90,
      heightPoints: 45,
      originalWidthPoints: 120,
      originalHeightPoints: 60,
    });
  } finally {
    editor.destroy();
  }
});
