// Embedded objects through the editor API: list, read, select, and replace them, in editing and
// suggesting mode (issue 2249). `w:object` is `CT_Object` (ECMA-376 Part 1, 17.3.3.19), with an
// `o:OLEObject` (`CT_OLEObject`, Part 4, 19.2.2.20) or a `w:objectEmbed` (Part 1, 17.3.3.20).
import { GlobalRegistrator } from '@happy-dom/global-registrator';
if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();

import { describe, expect, test } from 'bun:test';
import { strFromU8, strToU8, zipSync } from 'fflate';
import {
  NEW_DATA,
  OLD_DATA,
  PNG_A,
  PNG_B,
  R,
  docx,
  drawingObject,
  firstId,
  open,
  picture,
  replacement,
  saved,
  vmlObject,
} from './embedded-object-fixtures.ts';

describe('reading embedded objects', () => {
  test('lists a VML object with its markup, sizes, and parts', () => {
    const editor = open(docx([vmlObject()]));
    try {
      const [object] = editor.query({ type: 'embeddedObjects' });
      expect(object).toMatchObject({
        story: 'body',
        form: 'vml',
        progId: 'Package',
        type: 'embed',
        drawAspect: 'icon',
        title: 'Report',
        description: 'Figures',
        widthPoints: 120,
        heightPoints: 60,
        originalWidthPoints: 120,
        originalHeightPoints: 60,
        preview: { mime: 'image/png', size: PNG_A.byteLength },
        data: { mime: 'application/vnd.openxmlformats-officedocument.oleobject', size: 1024 },
        revision: null,
        replaceable: true,
      });
      const content = editor.query({
        type: 'embeddedObject',
        drawingNodeId: object!.drawingNodeId,
      });
      expect(content?.preview?.bytes).toEqual(PNG_A);
      expect(content?.data?.bytes).toEqual(OLD_DATA);
      // A copy: writing into it leaves the document alone.
      content!.data!.bytes.fill(9);
      expect(
        editor.query({ type: 'embeddedObject', drawingNodeId: object!.drawingNodeId })?.data?.bytes
      ).toEqual(OLD_DATA);
    } finally {
      editor.destroy();
    }
  });

  test('lists the DrawingML form and a linked object, and no picture', () => {
    const editor = open(docx([drawingObject, picture]));
    const linked = open(docx([vmlObject('rPrev', 'rOle', 'Link')], { link: true }));
    try {
      expect(editor.query({ type: 'embeddedObjects' })).toEqual([
        expect.objectContaining({ form: 'drawingml', description: 'Drawn', widthPoints: 120 }),
      ]);
      expect(linked.query({ type: 'embeddedObjects' })).toEqual([
        expect.objectContaining({ type: 'link', data: null, replaceable: false, reason: 'linked' }),
      ]);
    } finally {
      editor.destroy();
      linked.destroy();
    }
  });

  test('reports the selected object in the snapshot and the query', () => {
    const editor = open(docx([vmlObject()]));
    try {
      expect(editor.snapshot().embeddedObject).toBeNull();
      expect(editor.query({ type: 'embeddedObject' })).toBeNull();
      const paragraphId = editor.surface!.session.paragraphIds()[0]!;
      editor.surface!.setSelection({
        anchor: { paragraphId, offset: 7 },
        head: { paragraphId, offset: 7 },
      });
      const selected = editor.snapshot().embeddedObject;
      expect(selected?.drawingNodeId).toBe(firstId(editor));
      // Reference-stable while nothing about it moves.
      expect(editor.snapshot().embeddedObject).toBe(selected);
      expect(editor.query({ type: 'embeddedObject' })?.drawingNodeId).toBe(firstId(editor));
    } finally {
      editor.destroy();
    }
  });
});

describe('replacing an embedded object', () => {
  test('writes new parts, drops the old ones, and undoes as one step', async () => {
    const editor = open(docx([vmlObject()]));
    try {
      const id = firstId(editor);
      const result = await editor.executeImageCommand(
        replacement({
          drawingNodeId: id,
          progId: 'Package.Example',
          widthPoints: 80,
          heightPoints: 40,
        })
      );
      expect(result).toEqual({ ok: true, changed: true });
      expect(editor.query({ type: 'embeddedObjects' })).toEqual([
        expect.objectContaining({
          drawingNodeId: id,
          progId: 'Package.Example',
          widthPoints: 80,
          originalWidthPoints: 120,
          preview: { mime: 'image/png', size: PNG_B.byteLength },
        }),
      ]);
      const files = await saved(editor);
      const main = strFromU8(files['word/document.xml']!);
      expect(main).toContain('style="width:80pt;height:40pt"');
      expect(main).toContain('w:dxaOrig="2400" w:dyaOrig="1200"');
      expect(files['word/media/image1.png']).toBeUndefined();
      expect(files['word/embeddings/oleObject1.bin']).toBeUndefined();
      expect(files['word/embeddings/oleObject2.bin']).toEqual(NEW_DATA);
      const rels = strFromU8(files['word/_rels/document.xml.rels']!);
      expect(rels).not.toContain('rPrev');
      expect(rels).toContain('embeddings/oleObject2.bin');
      expect(editor.exec({ type: 'undo' }).ok).toBe(true);
      expect(editor.query({ type: 'embeddedObject', drawingNodeId: id })?.data?.bytes).toEqual(
        OLD_DATA
      );
    } finally {
      editor.destroy();
    }
  });

  test('writes a new original size only when given', async () => {
    const editor = open(docx([vmlObject()]));
    try {
      const command = replacement({
        drawingNodeId: firstId(editor),
        originalWidthPoints: 80,
        originalHeightPoints: 40,
      });
      expect(await editor.executeImageCommand(command)).toEqual({ ok: true, changed: true });
      expect(editor.query({ type: 'embeddedObjects' })[0]).toMatchObject({
        widthPoints: 120,
        originalWidthPoints: 80,
        originalHeightPoints: 40,
      });
      const half = replacement({ drawingNodeId: firstId(editor), originalWidthPoints: 80 });
      expect(await editor.executeImageCommand(half)).toMatchObject({
        ok: false,
        code: 'invalidArgs',
      });
    } finally {
      editor.destroy();
    }
  });

  test('drops the SVG preview that the replacement leaves out, when nothing else uses it', async () => {
    const svgBlip =
      '<a:blip r:embed="rPrev"><a:extLst><a:ext uri="{96DAC541-7B7A-43D3-8B79-37D633B846F1}">' +
      '<asvg:svgBlip xmlns:asvg="http://schemas.microsoft.com/office/drawing/2016/SVG/main" r:embed="rSvg"/>' +
      '</a:ext></a:extLst></a:blip>';
    const object = drawingObject.replace('<a:blip r:embed="rPrev"/>', svgBlip);
    const editor = open(
      docx([object], {
        extraRels: `<Relationship Id="rSvg" Type="${R}/image" Target="media/preview.svg"/>`,
        types: '<Default Extension="svg" ContentType="image/svg+xml"/>',
        parts: {
          'word/media/preview.svg': strToU8('<svg xmlns="http://www.w3.org/2000/svg"/>'),
        },
      })
    );
    try {
      expect(Object.keys(await saved(editor))).toContain('word/media/preview.svg');
      const command = replacement({ drawingNodeId: firstId(editor) });
      expect(await editor.executeImageCommand(command)).toEqual({ ok: true, changed: true });
      const files = await saved(editor);
      expect(Object.keys(files)).not.toContain('word/media/preview.svg');
      expect(strFromU8(files['word/_rels/document.xml.rels']!)).not.toContain('rSvg');
      expect(strFromU8(files['word/document.xml']!)).not.toContain('svgBlip');
    } finally {
      editor.destroy();
    }
  });

  test('refuses a side under one twip, which the markup would write as 0', async () => {
    const editor = open(docx([vmlObject()]));
    try {
      const id = firstId(editor);
      for (const size of [
        { widthPoints: 0.001, heightPoints: 10 },
        { widthPoints: 10, heightPoints: 0.049 },
        { originalWidthPoints: 0.02, originalHeightPoints: 10 },
      ]) {
        const command = replacement({ drawingNodeId: id, ...size });
        const refusal = { ok: false, code: 'invalidArgs' };
        expect(editor.canExecuteImageCommand(command)).toMatchObject(refusal);
        expect(await editor.executeImageCommand(command)).toMatchObject(refusal);
      }
      const smallest = replacement({
        drawingNodeId: id,
        widthPoints: 0.05,
        heightPoints: 0.05,
        originalWidthPoints: 0.05,
        originalHeightPoints: 0.05,
      });
      expect(await editor.executeImageCommand(smallest)).toEqual({ ok: true, changed: true });
      const xml = strFromU8((await saved(editor))['word/document.xml']!);
      expect(xml).toContain('w:dxaOrig="1"');
      expect(xml).toContain('width:0.05pt');
    } finally {
      editor.destroy();
    }
  });

  test('the store lane refuses data behind an external relationship', () => {
    // `Type="Embed"`, but the data relationship is external: still a linked object.
    const editor = open(docx([vmlObject()], { link: true }));
    try {
      const surface = editor.surface!;
      const result = surface.session.embeddedObjects().replace(surface.storyScope(), {
        drawingNodeId: firstId(editor),
        preview: { bytes: PNG_B, mime: 'image/png' },
        data: NEW_DATA,
      });
      expect(result).toMatchObject({ ok: false, detail: 'embedded-object-linked' });
    } finally {
      editor.destroy();
    }
  });

  test('keeps parts that two objects reference through one relationship', async () => {
    const editor = open(docx([vmlObject(), vmlObject()]));
    try {
      expect(
        (await editor.executeImageCommand(replacement({ drawingNodeId: firstId(editor) }))).ok
      ).toBe(true);
      const files = await saved(editor);
      expect(files['word/media/image1.png']).toEqual(PNG_A);
      expect(files['word/embeddings/oleObject1.bin']).toEqual(OLD_DATA);
      const rels = strFromU8(files['word/_rels/document.xml.rels']!);
      expect(rels).toContain('Id="rPrev"');
      expect(rels).toContain('Id="rOle"');
      expect(editor.query({ type: 'embeddedObjects' })[1]?.data?.size).toBe(OLD_DATA.byteLength);
    } finally {
      editor.destroy();
    }
  });

  test('keeps parts that another object still uses', async () => {
    const shared = `<Relationship Id="rPrev2" Type="${R}/image" Target="media/image1.png"/><Relationship Id="rOle2" Type="${R}/oleObject" Target="embeddings/oleObject1.bin"/>`;
    const editor = open(docx([vmlObject(), vmlObject('rPrev2', 'rOle2')], { extraRels: shared }));
    try {
      expect(
        (await editor.executeImageCommand(replacement({ drawingNodeId: firstId(editor) }))).ok
      ).toBe(true);
      const files = await saved(editor);
      expect(files['word/media/image1.png']).toEqual(PNG_A);
      expect(files['word/embeddings/oleObject1.bin']).toEqual(OLD_DATA);
      expect(strFromU8(files['word/_rels/document.xml.rels']!)).not.toContain('Id="rPrev"');
    } finally {
      editor.destroy();
    }
  });

  test('joins a history group with another edit as one undo step', async () => {
    const editor = open(docx([vmlObject()]));
    try {
      const group = editor.beginHistoryGroup();
      const paragraphId = editor.surface!.session.paragraphIds()[0]!;
      const range = { anchor: { paragraphId, offset: 0 }, head: { paragraphId, offset: 6 } };
      expect(editor.exec({ type: 'setSelection', range }).ok).toBe(true);
      expect(editor.exec({ type: 'toggleMark', mark: 'bold' }, { historyGroup: group }).ok).toBe(
        true
      );
      const result = await editor.executeImageCommand(
        replacement({ drawingNodeId: firstId(editor) }),
        {
          historyGroup: group,
        }
      );
      expect(result).toMatchObject({ ok: true, history: { kind: 'extended' } });
      group.end();
      expect(editor.exec({ type: 'undo' }).ok).toBe(true);
      expect(strFromU8((await saved(editor))['word/document.xml']!)).not.toContain('<w:b/>');
      expect(editor.query({ type: 'embeddedObjects' })[0]?.preview?.size).toBe(PNG_A.byteLength);
    } finally {
      editor.destroy();
    }
  });

  test('refuses what it cannot write, and writes nothing', async () => {
    const editor = open(docx([vmlObject()]));
    const linked = open(docx([vmlObject('rPrev', 'rOle', 'Link')], { link: true }));
    try {
      const id = firstId(editor);
      const refusals = [
        [linked, replacement({ drawingNodeId: firstId(linked) }), 'unsupported'],
        [editor, replacement({ drawingNodeId: id, data: new Uint8Array(1024) }), 'invalidArgs'],
        [
          editor,
          replacement({ drawingNodeId: id, preview: { data: OLD_DATA, mime: 'image/png' } }),
          'invalidArgs',
        ],
        [editor, replacement({ drawingNodeId: id, widthPoints: 10 }), 'invalidArgs'],
        [editor, replacement({ drawingNodeId: id, progId: '' }), 'invalidArgs'],
        // A lone surrogate, which the saved XML cannot hold.
        [editor, replacement({ drawingNodeId: id, progId: 'Package\uD800' }), 'invalidArgs'],
        [editor, replacement({ drawingNodeId: id, progId: '\uDC00Package' }), 'invalidArgs'],
        [editor, replacement(), 'notFound'],
      ] as const;
      for (const [target, command, code] of refusals) {
        expect(await target.executeImageCommand(command as never)).toMatchObject({
          ok: false,
          code,
        });
      }
      expect(editor.can(replacement({ drawingNodeId: id }) as never)).toMatchObject({
        ok: false,
        reason: 'replaceEmbeddedObject is asynchronous; use executeImageCommand',
      });
      expect(editor.canExecuteImageCommand(replacement({ drawingNodeId: id }) as never)).toEqual({
        ok: true,
      });
      const group = editor.beginHistoryGroup();
      expect(
        await editor.executeImageCommand(
          { type: 'replaceImage', data: PNG_B, mime: 'image/png' },
          { historyGroup: group }
        )
      ).toMatchObject({ ok: false, code: 'unsupported' });
      expect(editor.query({ type: 'embeddedObjects' })[0]?.preview?.size).toBe(PNG_A.byteLength);
    } finally {
      editor.destroy();
      linked.destroy();
    }
  });
});

describe('replacing in suggesting mode', () => {
  for (const decision of ['acceptAllRevisions', 'rejectAllRevisions'] as const)
    test(`proposes an object replacement as a deletion and an insertion (${decision})`, async () => {
      const editor = open(docx([vmlObject()]));
      try {
        expect(editor.exec({ type: 'setEditingMode', mode: 'suggesting' }).ok).toBe(true);
        expect(
          await editor.executeImageCommand(replacement({ drawingNodeId: firstId(editor) }))
        ).toEqual({
          ok: true,
          changed: true,
        });
        const sizes = () =>
          editor.query({ type: 'embeddedObjects' }).map((o) => [o.revision, o.preview?.size]);
        expect(sizes()).toEqual([
          ['delete', PNG_A.byteLength],
          ['insert', PNG_B.byteLength],
        ]);
        const main = strFromU8((await saved(editor))['word/document.xml']!);
        expect(main).toMatch(/<w:del [^>]*w:author="Reviewer"[^>]*><w:r><w:object/);
        expect(main).toMatch(/<w:ins [^>]*w:author="Reviewer"[^>]*><w:r><w:object/);
        expect(editor.exec({ type: decision }).ok).toBe(true);
        expect(sizes()).toEqual([
          [null, decision === 'acceptAllRevisions' ? PNG_B.byteLength : PNG_A.byteLength],
        ]);
      } finally {
        editor.destroy();
      }
    });

  test('proposes new picture bytes as a deletion and an insertion', async () => {
    const editor = open(docx([picture]));
    try {
      expect(editor.exec({ type: 'setEditingMode', mode: 'suggesting' }).ok).toBe(true);
      const paragraphId = editor.surface!.session.paragraphIds()[0]!;
      editor.surface!.setSelection({
        anchor: { paragraphId, offset: 7 },
        head: { paragraphId, offset: 7 },
      });
      const command = { type: 'replaceImage', data: PNG_B, mime: 'image/png' } as const;
      expect(editor.canExecuteImageCommand(command)).toEqual({ ok: true });
      expect(await editor.executeImageCommand(command)).toEqual({ ok: true, changed: true });
      const main = strFromU8((await saved(editor))['word/document.xml']!);
      expect(main).toMatch(/<w:del [^>]*><w:r><w:drawing>.*r:embed="rPrev"/);
      expect(main).toMatch(/<w:ins [^>]*><w:r><w:drawing[^>]*>.*r:embed="rId\d+"/);
      expect(editor.exec({ type: 'rejectAllRevisions' }).ok).toBe(true);
      const after = strFromU8((await saved(editor))['word/document.xml']!);
      expect(after).toContain('r:embed="rPrev"');
      expect(after).not.toContain('<w:ins');
    } finally {
      editor.destroy();
    }
  });

  test('keeps the run formatting on the proposed object, and the deleted one is not replaceable', async () => {
    const editor = open(docx(['<w:rPr><w:position w:val="-10"/></w:rPr>' + vmlObject()]));
    try {
      expect(editor.exec({ type: 'setEditingMode', mode: 'suggesting' }).ok).toBe(true);
      expect(
        (await editor.executeImageCommand(replacement({ drawingNodeId: firstId(editor) }))).ok
      ).toBe(true);
      const main = strFromU8((await saved(editor))['word/document.xml']!);
      expect(main).toMatch(/<w:ins [^>]*><w:r><w:rPr><w:position w:val="-10"\/><\/w:rPr><w:object/);
      const [deleted] = editor.query({ type: 'embeddedObjects' });
      expect(deleted).toMatchObject({
        revision: 'delete',
        replaceable: false,
        reason: 'unsupported',
      });
    } finally {
      editor.destroy();
    }
  });

  test('the dry run refuses a picture that a tracked swap cannot replace', async () => {
    const twoFills = picture.replace(
      '<a:prstGeom prst="rect"/></pic:spPr>',
      '<a:prstGeom prst="rect"/><a:blipFill><a:blip r:embed="rPrev"/></a:blipFill></pic:spPr>'
    );
    const editor = open(docx([twoFills]));
    try {
      expect(editor.exec({ type: 'setEditingMode', mode: 'suggesting' }).ok).toBe(true);
      const paragraphId = editor.surface!.session.paragraphIds()[0]!;
      editor.surface!.setSelection({
        anchor: { paragraphId, offset: 7 },
        head: { paragraphId, offset: 7 },
      });
      const command = { type: 'replaceImage', data: PNG_B, mime: 'image/png' } as const;
      const refusal = {
        ok: false,
        code: 'unsupported',
        reason: 'this picture cannot be replaced as a tracked change',
      };
      expect(editor.canExecuteImageCommand(command)).toEqual(refusal);
      expect(await editor.executeImageCommand(command)).toEqual(refusal);
    } finally {
      editor.destroy();
    }
  });

  test('selects the proposed copy, so a second replacement replaces the copy', async () => {
    const objectEditor = open(docx([vmlObject()]));
    const pictureEditor = open(docx([picture]));
    try {
      for (const editor of [objectEditor, pictureEditor]) {
        expect(editor.exec({ type: 'setEditingMode', mode: 'suggesting' }).ok).toBe(true);
        const paragraphId = editor.surface!.session.paragraphIds()[0]!;
        editor.surface!.setSelection({
          anchor: { paragraphId, offset: 7 },
          head: { paragraphId, offset: 7 },
        });
      }
      for (let round = 0; round < 2; round++) {
        expect(await objectEditor.executeImageCommand(replacement())).toEqual({
          ok: true,
          changed: true,
        });
        expect(objectEditor.snapshot().embeddedObject?.revision).toBe('insert');
        expect(
          await pictureEditor.executeImageCommand({
            type: 'replaceImage',
            data: PNG_B,
            mime: 'image/png',
          })
        ).toEqual({ ok: true, changed: true });
      }
      // The second proposal replaced the author's own first proposal: one deletion, one insertion.
      expect(objectEditor.query({ type: 'embeddedObjects' }).map((o) => o.revision)).toEqual([
        'delete',
        'insert',
      ]);
      const main = strFromU8((await saved(pictureEditor))['word/document.xml']!);
      expect(main.match(/<w:ins /g)).toHaveLength(1);
      expect(main.match(/<w:del /g)).toHaveLength(1);
    } finally {
      objectEditor.destroy();
      pictureEditor.destroy();
    }
  });

  test('refuses the DrawingML form, which takes no position in the text', async () => {
    const editor = open(docx([drawingObject]));
    try {
      expect(editor.exec({ type: 'setEditingMode', mode: 'suggesting' }).ok).toBe(true);
      expect(
        await editor.executeImageCommand(replacement({ drawingNodeId: firstId(editor) }))
      ).toMatchObject({
        ok: false,
        code: 'unsupported',
      });
    } finally {
      editor.destroy();
    }
  });
});

describe('object forms and storages', () => {
  const zipPackage = (body: string) => zipSync({ 'content.txt': strToU8(body) });
  const OLD_PACKAGE = zipPackage('old');
  const NEW_PACKAGE = zipPackage('new');
  const SHEET = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';

  test('replaces an Embedded Package part with a package of the same content type', async () => {
    const editor = open(
      docx([vmlObject()], {
        ole: `<Relationship Id="rOle" Type="${R}/package" Target="embeddings/Sheet.xlsx"/>`,
        types: `<Override PartName="/word/embeddings/Sheet.xlsx" ContentType="${SHEET}"/>`,
        parts: {
          'word/embeddings/oleObject1.bin': undefined,
          'word/embeddings/Sheet.xlsx': OLD_PACKAGE,
        },
      })
    );
    try {
      const [object] = editor.query({ type: 'embeddedObjects' });
      expect(object).toMatchObject({ dataStorage: 'package', data: { mime: SHEET } });
      const id = object!.drawingNodeId;
      expect(await editor.executeImageCommand(replacement({ drawingNodeId: id }))).toMatchObject({
        ok: false,
        code: 'invalidArgs',
      });
      expect(
        await editor.executeImageCommand(replacement({ drawingNodeId: id, data: NEW_PACKAGE }))
      ).toEqual({ ok: true, changed: true });
      const files = await saved(editor);
      const name = Object.keys(files).find((n) => n.startsWith('word/embeddings/'))!;
      expect(name).toMatch(/^word\/embeddings\/embeddedPackage\d+\.xlsx$/);
      expect(files[name]).toEqual(NEW_PACKAGE);
      const types = strFromU8(files['[Content_Types].xml']!);
      expect(types).toContain(`<Override ContentType="${SHEET}" PartName="/${name}"/>`);
      expect(types).not.toContain('Sheet.xlsx');
      expect(strFromU8(files['word/_rels/document.xml.rels']!)).toContain(`${R}/package`);
    } finally {
      editor.destroy();
    }
  });

  test('a package part named like markup gets a new part named .bin', async () => {
    const editor = open(
      docx([vmlObject()], {
        ole: `<Relationship Id="rOle" Type="${R}/package" Target="embeddings/sheet.xml"/>`,
        types: `<Override PartName="/word/embeddings/sheet.xml" ContentType="${SHEET}"/>`,
        parts: {
          'word/embeddings/oleObject1.bin': undefined,
          'word/embeddings/sheet.xml': OLD_PACKAGE,
        },
      })
    );
    try {
      const id = editor.query({ type: 'embeddedObjects' })[0]!.drawingNodeId;
      expect(
        await editor.executeImageCommand(replacement({ drawingNodeId: id, data: NEW_PACKAGE }))
      ).toEqual({ ok: true, changed: true });
      const files = await saved(editor);
      const name = Object.keys(files).find((n) => n.startsWith('word/embeddings/'))!;
      expect(name).toMatch(/^word\/embeddings\/embeddedPackage\d+\.bin$/);
    } finally {
      editor.destroy();
    }
  });

  test('drops the content-type override of an old data part', async () => {
    const editor = open(
      docx([vmlObject()], {
        types: `<Override PartName="/word/embeddings/oleObject1.bin" ContentType="application/vnd.openxmlformats-officedocument.oleObject"/>`,
      })
    );
    try {
      expect(
        (await editor.executeImageCommand(replacement({ drawingNodeId: firstId(editor) }))).ok
      ).toBe(true);
      expect(strFromU8((await saved(editor))['[Content_Types].xml']!)).not.toContain(
        'oleObject1.bin'
      );
    } finally {
      editor.destroy();
    }
  });

  test('replaces an object in a header by id', async () => {
    const editor = open(docx([], { header: [vmlObject()] }));
    try {
      const [object] = editor.query({ type: 'embeddedObjects' });
      expect(object).toMatchObject({ story: 'header', replaceable: true });
      expect(
        await editor.executeImageCommand(replacement({ drawingNodeId: object!.drawingNodeId }))
      ).toEqual({ ok: true, changed: true });
      const files = await saved(editor);
      expect(files['word/embeddings/oleObject2.bin']).toEqual(NEW_DATA);
      expect(strFromU8(files['word/_rels/header1.xml.rels']!)).toContain(
        'embeddings/oleObject2.bin'
      );
      expect(editor.exec({ type: 'undo' }).ok).toBe(true);
      expect(editor.query({ type: 'embeddedObjects' })[0]?.data?.size).toBe(OLD_DATA.byteLength);
    } finally {
      editor.destroy();
    }
  });

  test('rewrites both branches of mc:AlternateContent and an o:relid preview', async () => {
    const relid = vmlObject().replace('r:id="rPrev"', 'o:relid="rPrev"');
    const alternate =
      '<mc:AlternateContent xmlns:mc="http://schemas.openxmlformats.org/markup-compatibility/2006">' +
      `<mc:Choice Requires="v">${relid}</mc:Choice><mc:Fallback>${vmlObject()}</mc:Fallback></mc:AlternateContent>`;
    const editor = open(docx([alternate]));
    try {
      expect(
        await editor.executeImageCommand(
          replacement({ drawingNodeId: firstId(editor), progId: 'Package.Example' })
        )
      ).toEqual({ ok: true, changed: true });
      const main = strFromU8((await saved(editor))['word/document.xml']!);
      expect(main).not.toContain('"rPrev"');
      expect(main).not.toContain('"rOle"');
      expect(main.match(/ProgID="Package\.Example"/g)).toHaveLength(2);
      expect(main).toMatch(/o:relid="rId\d+"/);
    } finally {
      editor.destroy();
    }
  });

  test('points branches with their own relationships at the new parts, and drops the old', async () => {
    const choice = drawingObject
      .replace('r:embed="rPrev"', 'r:embed="rPrev2"')
      .replace('r:id="rOle"', 'r:id="rOle2"');
    const alternate =
      '<mc:AlternateContent xmlns:mc="http://schemas.openxmlformats.org/markup-compatibility/2006">' +
      `<mc:Choice Requires="v">${choice}</mc:Choice><mc:Fallback>${vmlObject()}</mc:Fallback></mc:AlternateContent>`;
    const editor = open(
      docx([alternate], {
        extraRels: `<Relationship Id="rPrev2" Type="${R}/image" Target="media/image2.png"/><Relationship Id="rOle2" Type="${R}/oleObject" Target="embeddings/oleObject3.bin"/>`,
        parts: { 'word/media/image2.png': PNG_A, 'word/embeddings/oleObject3.bin': OLD_DATA },
      })
    );
    try {
      expect(
        await editor.executeImageCommand(replacement({ drawingNodeId: firstId(editor) }))
      ).toEqual({ ok: true, changed: true });
      const files = await saved(editor);
      const main = strFromU8(files['word/document.xml']!);
      for (const old of ['"rPrev"', '"rPrev2"', '"rOle"', '"rOle2"'])
        expect(main).not.toContain(old);
      for (const part of [
        'media/image1.png',
        'media/image2.png',
        'embeddings/oleObject1.bin',
        'embeddings/oleObject3.bin',
      ])
        expect(files[`word/${part}`]).toBeUndefined();
    } finally {
      editor.destroy();
    }
  });

  test('suggesting mode swaps an mc:AlternateContent object whose first branch is DrawingML', async () => {
    const alternate =
      '<mc:AlternateContent xmlns:mc="http://schemas.openxmlformats.org/markup-compatibility/2006">' +
      `<mc:Choice Requires="v">${drawingObject}</mc:Choice><mc:Fallback>${vmlObject()}</mc:Fallback></mc:AlternateContent>`;
    const editor = open(docx([alternate]));
    try {
      expect(editor.query({ type: 'embeddedObjects' })[0]?.form).toBe('drawingml');
      expect(editor.exec({ type: 'setEditingMode', mode: 'suggesting' }).ok).toBe(true);
      const command = replacement({ drawingNodeId: firstId(editor) });
      expect(editor.canExecuteImageCommand(command)).toEqual({ ok: true });
      expect(await editor.executeImageCommand(command)).toEqual({ ok: true, changed: true });
      expect(editor.query({ type: 'embeddedObjects' }).map((o) => o.revision)).toEqual([
        'delete',
        'insert',
      ]);
    } finally {
      editor.destroy();
    }
  });

  test('lists the holder of mc:AlternateContent and refuses the id of an inner branch', async () => {
    const alternate =
      '<mc:AlternateContent xmlns:mc="http://schemas.openxmlformats.org/markup-compatibility/2006">' +
      `<mc:Choice Requires="v">${vmlObject()}</mc:Choice><mc:Fallback>${vmlObject()}</mc:Fallback></mc:AlternateContent>`;
    const editor = open(docx([alternate]));
    try {
      const [object] = editor.query({ type: 'embeddedObjects' });
      expect(Object.keys(object!)).not.toContain('previewRelationshipIds');
      const inner = `${object!.drawingNodeId}.0.0`;
      expect(editor.query({ type: 'embeddedObject', drawingNodeId: inner })).toBeNull();
      expect(await editor.executeImageCommand(replacement({ drawingNodeId: inner }))).toMatchObject(
        { ok: false, code: 'notFound' }
      );
    } finally {
      editor.destroy();
    }
  });

  test('drops an SVG version of the old preview from the rewritten object', async () => {
    const svg =
      '<a:blip r:embed="rPrev"><a:extLst>' +
      '<a:ext uri="{28A0092B-C50C-407E-A947-70E740481C1C}"><a14:useLocalDpi xmlns:a14="http://schemas.microsoft.com/office/drawing/2010/main" val="0"/></a:ext>' +
      '<a:ext uri="{96DAC541-7B7A-43D3-8B79-37D633B846F1}"><asvg:svgBlip xmlns:asvg="http://schemas.microsoft.com/office/drawing/2016/SVG/main" r:embed="rPrev"/></a:ext>' +
      '</a:extLst></a:blip>';
    const editor = open(docx([drawingObject.replace('<a:blip r:embed="rPrev"/>', svg)]));
    try {
      expect(
        await editor.executeImageCommand(replacement({ drawingNodeId: firstId(editor) }))
      ).toEqual({ ok: true, changed: true });
      const main = strFromU8((await saved(editor))['word/document.xml']!);
      expect(main).not.toContain('svgBlip');
      expect(main).toContain('useLocalDpi');
    } finally {
      editor.destroy();
    }
  });

  test('a history group is checked the same way by the dry run and the command', async () => {
    const editor = open(docx([vmlObject()]));
    try {
      const group = editor.beginHistoryGroup();
      const command = replacement({ drawingNodeId: firstId(editor) });
      expect(editor.canExecuteImageCommand(command, { historyGroup: group })).toEqual({ ok: true });
      expect(
        editor.canExecuteImageCommand(
          { type: 'replaceImage', data: PNG_B, mime: 'image/png' },
          { historyGroup: group }
        )
      ).toMatchObject({ ok: false, code: 'unsupported' });
      group.end();
      expect(editor.canExecuteImageCommand(command, { historyGroup: group })).toMatchObject({
        ok: false,
        code: 'unsupported',
      });
    } finally {
      editor.destroy();
    }
  });
});

describe('replacing your own pending insertion', () => {
  const ownInsertion = (inner: string) =>
    `</w:r><w:ins w:id="5" w:author="Reviewer" w:date="2026-01-01T00:00:00Z"><w:r>${inner}</w:r></w:ins><w:r>`;

  test('swaps an inserted object for the new one, with fresh shape and object ids', async () => {
    const editor = open(docx([ownInsertion(vmlObject())]));
    try {
      expect(editor.exec({ type: 'setEditingMode', mode: 'suggesting' }).ok).toBe(true);
      expect(
        await editor.executeImageCommand(replacement({ drawingNodeId: firstId(editor) }))
      ).toEqual({ ok: true, changed: true });
      expect(
        editor.query({ type: 'embeddedObjects' }).map((o) => [o.revision, o.preview?.size])
      ).toEqual([['insert', PNG_B.byteLength]]);
      const main = strFromU8((await saved(editor))['word/document.xml']!);
      expect(main).not.toContain('<w:del ');
      // The replaced pending insertion takes its parts with it.
      const files = await saved(editor);
      expect(files['word/media/image1.png']).toBeUndefined();
      expect(files['word/embeddings/oleObject1.bin']).toBeUndefined();
      expect(strFromU8(files['word/_rels/document.xml.rels']!)).not.toContain('Id="rPrev"');
      expect(main).toContain('id="_x0000_i1026"');
      expect(main).toContain('ShapeID="_x0000_i1026"');
      expect(main).toContain('ObjectID="_1000000002"');
    } finally {
      editor.destroy();
    }
  });

  test('swaps an inserted picture and reports success, without the old SVG', async () => {
    const svg =
      '<a:blip r:embed="rPrev"><a:extLst><a:ext uri="{96DAC541-7B7A-43D3-8B79-37D633B846F1}">' +
      '<asvg:svgBlip xmlns:asvg="http://schemas.microsoft.com/office/drawing/2016/SVG/main" r:embed="rPrev"/>' +
      '</a:ext></a:extLst></a:blip>';
    const editor = open(docx([ownInsertion(picture.replace('<a:blip r:embed="rPrev"/>', svg))]));
    try {
      expect(editor.exec({ type: 'setEditingMode', mode: 'suggesting' }).ok).toBe(true);
      const paragraphId = editor.surface!.session.paragraphIds()[0]!;
      editor.surface!.setSelection({
        anchor: { paragraphId, offset: 7 },
        head: { paragraphId, offset: 7 },
      });
      expect(
        await editor.executeImageCommand({ type: 'replaceImage', data: PNG_B, mime: 'image/png' })
      ).toEqual({ ok: true, changed: true });
      const main = strFromU8((await saved(editor))['word/document.xml']!);
      expect(main).not.toContain('<w:del ');
      expect(main).not.toContain('svgBlip');
      expect(main).toMatch(/<w:ins [^>]*><w:r><w:drawing[^>]*>.*r:embed="rId\d+"/);
    } finally {
      editor.destroy();
    }
  });
});

test('a long title and alternative text are cut to 256 UTF-16 units', () => {
  const long = 'a'.repeat(300);
  const editor = open(
    docx([
      vmlObject()
        .replace('alt="Figures"', `alt="${long}"`)
        .replace('o:title="Report"', `o:title="${long}"`),
    ])
  );
  try {
    const [listed] = editor.query({ type: 'embeddedObjects' });
    expect(listed!.description).toBe('a'.repeat(256));
    expect(listed!.title).toBe('a'.repeat(256));
  } finally {
    editor.destroy();
  }
});
