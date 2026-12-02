// The gates of embedded object replacement (issue 2249): the listing's `replaceable` agrees with
// `canExecuteImageCommand`, the dry run applies the swap's own ops, an object in a `w:pict`
// (ECMA-376 Part 4, 14.3.2.2) has no original size, data parts report why they were not written,
// and an inserted `w:object` (`CT_Object`, Part 1, 17.3.3.19) must name parts that exist.
import { GlobalRegistrator } from '@happy-dom/global-registrator';
if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();

import { describe, expect, test } from 'bun:test';
import { strFromU8, strToU8 } from 'fflate';
import { readOoxmlPackage } from '../../store/package/ooxml-package.ts';
import { findNode } from '../../store/package/ooxml-edit.ts';
import { readEmbeddedObjectMarkup } from '../../store/package/embedded-object.ts';
import {
  embeddedObjectParts,
  withEmbeddedObjectData,
} from '../../store/package/embedded-object-package.ts';
import { withFieldResultsMode } from '../../store/package/field-result-mode.ts';
import type { OoxmlNode, OoxmlPart } from '../../store/package/ooxml-tree.ts';
import { validateDrawingOp } from '../../store/store/tree-op-drawings.ts';
import { TreePackageStore } from '../../store/store/tree-package-store.ts';
import { paragraphContainingNode } from '../../store/store/tree-op-nodes.ts';
import { isEmbeddedObjectMarkupShape } from '../../store/store/tree-op-drawing-kinds.ts';
import {
  embeddedObjectReplaceRefusal,
  replaceEmbeddedObject,
  trackedSwapRefusal,
  unitOf,
} from '../../store/store/tree-package-embedded-objects.ts';
import {
  NEW_DATA,
  NS,
  PNG_B,
  R,
  REL,
  docx,
  drawingObject,
  drawingsOf,
  firstId,
  inField,
  open,
  picture,
  replacement,
  saved,
  shape,
  vmlObject,
  wrapped,
} from './embedded-object-fixtures.ts';
import {
  MOVE_DESTINATION_REASON,
  PICTURE_CONTROL_REASON,
  UNRESOLVED_COPY_REASON,
} from '../embedded-objects.ts';
import { diagnosticCodeOfRefusal } from '../diagnostic-codes.ts';

const MC = 'xmlns:mc="http://schemas.openxmlformats.org/markup-compatibility/2006"';
const pictObject = vmlObject()
  .replace('<w:object w:dxaOrig="2400" w:dyaOrig="1200">', '<w:pict>')
  .replace('</w:object>', '</w:pict>');
const control = (properties: string, inner: string) =>
  wrapped(
    `<w:sdt><w:sdtPr>${properties}</w:sdtPr><w:sdtContent>`,
    '</w:sdtContent></w:sdt>',
    inner
  );

describe('the listing and the command agree', () => {
  const documents: { name: string; bytes: Uint8Array }[] = [
    { name: 'VML object', bytes: docx([vmlObject()]) },
    { name: 'object in a w:pict', bytes: docx([pictObject]) },
    { name: 'DrawingML-only object', bytes: docx([drawingObject]) },
    {
      name: 'alternate content',
      bytes: docx([
        `<mc:AlternateContent ${MC}><mc:Choice Requires="v">${drawingObject}</mc:Choice>` +
          `<mc:Fallback>${vmlObject()}</mc:Fallback></mc:AlternateContent>`,
      ]),
    },
    { name: 'linked object', bytes: docx([vmlObject('rPrev', 'rOle', 'Link')], { link: true }) },
    {
      name: 'locked control',
      bytes: docx([control('<w:lock w:val="contentLocked"/>', vmlObject())]),
    },
    {
      name: 'data-bound control',
      bytes: docx([control('<w:dataBinding w:storeItemID="{1}" w:xpath="/a"/>', vmlObject())]),
    },
    { name: 'picture control', bytes: docx([control('<w:picture/>', vmlObject())]) },
    { name: 'field result', bytes: docx([inField('INCLUDEPICTURE "a.png"', vmlObject())]) },
    { name: 'beside a shape', bytes: docx([vmlObject(), shape]) },
  ];
  for (const { name, bytes } of documents)
    test(name, () => {
      const editor = open(bytes);
      try {
        for (const mode of ['editing', 'suggesting', 'viewing'] as const) {
          expect(editor.exec({ type: 'setEditingMode', mode }).ok).toBe(true);
          const listed = editor.query({ type: 'embeddedObjects' });
          expect(listed.length).toBeGreaterThan(0);
          for (const object of listed) {
            const can = editor.canExecuteImageCommand(
              replacement({ drawingNodeId: object.drawingNodeId, data: NEW_DATA })
            );
            expect({ mode, replaceable: object.replaceable }).toEqual({
              mode,
              replaceable: can.ok,
            });
            if (!can.ok)
              expect(object.reason).toBe(
                can.code === 'locked' || can.code === 'bound'
                  ? 'locked'
                  : object.type === 'link'
                    ? 'linked'
                    : 'unsupported'
              );
          }
        }
      } finally {
        editor.destroy();
      }
    });
});

describe('the dry run applies the swap ops', () => {
  test('an editable field result: the swap refuses before any op, in both field modes', () => {
    const editor = open(
      docx([inField('HYPERLINK "https://example.com"', `<w:t>Link </w:t></w:r><w:r>${picture}`)]),
      { fieldResults: 'editable' }
    );
    try {
      const part = editor.surface!.session.currentPackage().parts.get('/word/document.xml')!;
      const id = drawingsOf(editor)[0]!.id;
      for (const mode of ['editable', 'atomic'] as const)
        withFieldResultsMode(mode, () => {
          // The field owns its result (`w:fldChar`, Part 1, 17.16.18): no unit to propose.
          expect(unitOf(part, id, 'Reviewer')).toBeNull();
          expect(trackedSwapRefusal(part, id, 'Reviewer')).toBe('field-result-unsupported');
        });
    } finally {
      editor.destroy();
    }
  });

  test('beside a DrawingML shape, the dry run and the write both succeed', async () => {
    const editor = open(docx([shape, picture]));
    try {
      expect(editor.exec({ type: 'setEditingMode', mode: 'suggesting' }).ok).toBe(true);
      const target = drawingsOf(editor).find((d) => d.picture)!;
      const part = editor.surface!.session.currentPackage().parts.get('/word/document.xml')!;
      expect(trackedSwapRefusal(part, target.id, 'Reviewer')).toBeNull();
      expect(editor.surface!.selectDrawing(target.id, target.paragraphId)).toBe(true);
      const command = { type: 'replaceImage', data: PNG_B, mime: 'image/png' } as const;
      expect(editor.canExecuteImageCommand(command)).toEqual({ ok: true });
      expect(await editor.executeImageCommand(command)).toEqual({ ok: true, changed: true });
    } finally {
      editor.destroy();
    }
  });
});

describe('original size and data part refusals', () => {
  test('an object in a w:pict refuses an original size, and the store lane agrees', async () => {
    const editor = open(docx([pictObject]));
    try {
      const command = replacement({
        drawingNodeId: firstId(editor),
        originalWidthPoints: 80,
        originalHeightPoints: 40,
      });
      const refusal = {
        ok: false,
        code: 'invalidArgs',
        reason:
          'this object has no w:object element to hold an original size; leave the original size out',
      };
      expect(editor.canExecuteImageCommand(command)).toEqual(refusal);
      expect(await editor.executeImageCommand(command)).toEqual(refusal);
      const { originalWidthPoints: _w, originalHeightPoints: _h, ...plain } = command;
      expect(await editor.executeImageCommand(plain)).toEqual({ ok: true, changed: true });
    } finally {
      editor.destroy();
    }
  });

  test('withEmbeddedObjectData names why it wrote nothing', () => {
    const loaded = readOoxmlPackage(docx([vmlObject()]));
    if (!loaded.ok) throw new Error(loaded.reason);
    const pkg = loaded.package;
    const main = pkg.parts.get('/word/document.xml')!;
    const markup = findMarkup(main)!;
    const like = embeddedObjectParts(pkg, main.name, markup);
    expect(withEmbeddedObjectData(pkg, main.name, PNG_B, like)).toEqual({
      ok: false,
      detail: 'embedded-object-invalid-data',
    });
    expect(withEmbeddedObjectData(pkg, '/custom/part.xml', NEW_DATA, like)).toEqual({
      ok: false,
      detail: 'embedded-object-owner-unsupported',
    });
    expect(withEmbeddedObjectData(pkg, main.name, NEW_DATA, like)).toMatchObject({ ok: true });
  });

  test('the listing and the command refuse markup the write cannot rewrite', async () => {
    // 40 nested `v:textbox` levels inside the shape: deeper than the rewrite walks.
    const deep = vmlObject().replace(
      '</v:shape>',
      '<v:textbox>'.repeat(40) + '</v:textbox>'.repeat(40) + '</v:shape>'
    );
    // 5000 sibling elements inside the shape: more than the rewrite visits.
    const wide = vmlObject().replace('</v:shape>', '<v:fill/>'.repeat(5000) + '</v:shape>');
    for (const object of [deep, wide]) {
      const editor = open(docx([object]));
      try {
        const [listed] = editor.query({ type: 'embeddedObjects' });
        expect(listed).toMatchObject({ replaceable: false, reasonDetail: 'too-large' });
        const command = replacement({ drawingNodeId: listed!.drawingNodeId });
        const refusal = {
          ok: false,
          code: 'unsupported',
          reason: 'the markup of this embedded object is too large or too deeply nested to rewrite',
        };
        expect(editor.canExecuteImageCommand(command)).toEqual(refusal);
        expect(await editor.executeImageCommand(command)).toEqual(refusal);
      } finally {
        editor.destroy();
      }
    }
  });

  test('suggesting mode refuses up front an object whose copy names an external part', async () => {
    // A linked picture (`r:href`) on the preview: an in-place replacement keeps it, but a
    // tracked copy may name only internal parts.
    const object = vmlObject().replace(
      '<v:imagedata r:id="rPrev"',
      '<v:imagedata r:id="rPrev" r:href="rLinkPic"'
    );
    const extraRels = `<Relationship Id="rLinkPic" Type="${R}/image" Target="file:///c:/x.png" TargetMode="External"/>`;
    const editor = open(docx([object], { extraRels }));
    try {
      expect(editor.exec({ type: 'setEditingMode', mode: 'suggesting' }).ok).toBe(true);
      const [listed] = editor.query({ type: 'embeddedObjects' });
      expect(listed).toMatchObject({ replaceable: false, reasonDetail: 'unresolved-part' });
      const command = replacement({ drawingNodeId: listed!.drawingNodeId });
      const refusal = { ok: false, code: 'unsupported', reason: UNRESOLVED_COPY_REASON };
      expect(editor.canExecuteImageCommand(command)).toEqual(refusal);
      const revision = editor.surface!.session.packageRevision();
      expect(await editor.executeImageCommand(command)).toEqual(refusal);
      expect(editor.surface!.session.packageRevision()).toBe(revision);
      expect(diagnosticCodeOfRefusal(UNRESOLVED_COPY_REASON)).toBe(
        'edit.tracked-image-replace-unsupported'
      );
      // Editing mode replaces it in place and keeps the link.
      expect(editor.exec({ type: 'setEditingMode', mode: 'editing' }).ok).toBe(true);
      expect(await editor.executeImageCommand(command)).toEqual({ ok: true, changed: true });
    } finally {
      editor.destroy();
    }
  });

  test('an object that states no size needs a size from the command, up front', async () => {
    const editor = open(docx([vmlObject().replace(' style="width:120pt;height:60pt"', '')]));
    try {
      const id = firstId(editor);
      const unsized = replacement({ drawingNodeId: id });
      const refusal = {
        ok: false,
        code: 'invalidArgs',
        reason: 'the object states no size; give widthPoints and heightPoints',
      };
      expect(editor.canExecuteImageCommand(unsized)).toEqual(refusal);
      expect(await editor.executeImageCommand(unsized)).toEqual(refusal);
      const sized = replacement({ drawingNodeId: id, widthPoints: 40, heightPoints: 20 });
      expect(editor.canExecuteImageCommand(sized)).toEqual({ ok: true });
      expect(await editor.executeImageCommand(sized)).toEqual({ ok: true, changed: true });
    } finally {
      editor.destroy();
    }
  });

  test('an object outside a story part, such as a comment, is not found', async () => {
    const comments = `<w:comments ${NS}><w:comment w:id="0" w:author="A"><w:p><w:r>${vmlObject()}</w:r></w:p></w:comment></w:comments>`;
    const commentRels =
      `<Relationships xmlns="${REL}"><Relationship Id="rPrev" Type="${R}/image" Target="media/image1.png"/>` +
      `<Relationship Id="rOle" Type="${R}/oleObject" Target="embeddings/oleObject1.bin"/></Relationships>`;
    const editor = open(
      docx(['<w:t>x</w:t>'], {
        extraRels: `<Relationship Id="rCm" Type="${R}/comments" Target="comments.xml"/>`,
        types:
          '<Override PartName="/word/comments.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.comments+xml"/>',
        parts: {
          'word/comments.xml': strToU8(comments),
          'word/_rels/comments.xml.rels': strToU8(commentRels),
        },
      })
    );
    try {
      const part = editor.surface!.session.currentPackage().parts.get('/word/comments.xml')!;
      const id = findMarkup(part)!.node.id;
      expect(editor.query({ type: 'embeddedObjects' })).toEqual([]);
      expect(editor.query({ type: 'embeddedObject', drawingNodeId: id })).toBeNull();
      const command = replacement({ drawingNodeId: id });
      const refusal = { ok: false, code: 'notFound', reason: 'no embedded object has this id' };
      expect(editor.canExecuteImageCommand(command)).toEqual(refusal);
      expect(await editor.executeImageCommand(command)).toEqual(refusal);
    } finally {
      editor.destroy();
    }
  });

  test('a tracked move reports its side, and its source is not replaced', async () => {
    const date = 'w:date="2024-01-01T00:00:00Z"';
    const moved = (side: 'moveFrom' | 'moveTo') =>
      `</w:r><w:${side} w:id="3" w:author="Other" ${date}><w:r>${vmlObject()}</w:r></w:${side}><w:r>`;
    for (const mode of ['editing', 'suggesting'] as const) {
      const source = open(docx([moved('moveFrom')]));
      try {
        expect(source.exec({ type: 'setEditingMode', mode }).ok).toBe(true);
        const [listed] = source.query({ type: 'embeddedObjects' });
        expect(listed).toMatchObject({
          revision: 'moveFrom',
          replaceable: false,
          reason: 'unsupported',
          reasonDetail: 'move-source',
        });
        const command = replacement({ drawingNodeId: listed!.drawingNodeId });
        const refusal = {
          ok: false,
          code: 'unsupported',
          reason: 'this embedded object is the source of a tracked move',
        };
        expect(source.canExecuteImageCommand(command)).toEqual(refusal);
        expect(await source.executeImageCommand(command)).toEqual(refusal);
      } finally {
        source.destroy();
      }
    }
    const destination = open(docx([moved('moveTo')]));
    try {
      const [listed] = destination.query({ type: 'embeddedObjects' });
      expect(listed).toMatchObject({ revision: 'moveTo', replaceable: true });
      expect(destination.exec({ type: 'setEditingMode', mode: 'suggesting' }).ok).toBe(true);
      const [proposed] = destination.query({ type: 'embeddedObjects' });
      expect(proposed).toMatchObject({
        replaceable: false,
        reason: 'unsupported',
        reasonDetail: 'move-destination',
      });
      const command = replacement({ drawingNodeId: proposed!.drawingNodeId });
      const before = await saved(destination);
      expect(await destination.executeImageCommand(command)).toMatchObject({
        ok: false,
        code: 'unsupported',
      });
      expect(await saved(destination)).toEqual(before);
    } finally {
      destination.destroy();
    }
    const movedPicture = open(
      docx([
        `</w:r><w:moveTo w:id="3" w:author="Other" ${date}><w:r>${picture}</w:r></w:moveTo><w:r>`,
      ])
    );
    try {
      expect(movedPicture.exec({ type: 'setEditingMode', mode: 'suggesting' }).ok).toBe(true);
      const target = drawingsOf(movedPicture).find((d) => d.picture)!;
      expect(movedPicture.surface!.selectDrawing(target.id, target.paragraphId)).toBe(true);
      expect(
        movedPicture.canExecuteImageCommand({
          type: 'replaceImage',
          data: PNG_B,
          mime: 'image/png',
        })
      ).toEqual({ ok: false, code: 'unsupported', reason: MOVE_DESTINATION_REASON });
    } finally {
      movedPicture.destroy();
    }
  });

  test('an object in a text box in a deleted run: the listing and the read agree', () => {
    const date = 'w:date="2024-01-01T00:00:00Z"';
    const textBox =
      '<w:pict><v:shape id="tb" style="width:200pt;height:100pt"><v:textbox><w:txbxContent>' +
      `<w:p><w:r>${vmlObject()}</w:r></w:p></w:txbxContent></v:textbox></v:shape></w:pict>`;
    const editor = open(
      docx([`</w:r><w:del w:id="6" w:author="Other" ${date}><w:r>${textBox}</w:r></w:del><w:r>`])
    );
    try {
      const listed = editor.query({ type: 'embeddedObjects' });
      expect(listed.length).toBeGreaterThan(0);
      for (const object of listed) {
        expect(object).toMatchObject({ revision: 'delete', replaceable: false });
        const read = editor.query({ type: 'embeddedObject', drawingNodeId: object.drawingNodeId });
        expect(read).toMatchObject({ revision: 'delete', replaceable: false });
        const can = editor.canExecuteImageCommand(
          replacement({ drawingNodeId: object.drawingNodeId })
        );
        expect(can.ok).toBe(false);
      }
    } finally {
      editor.destroy();
    }
  });

  test('an insertion nested in a move destination is reported as the move', () => {
    const date = 'w:date="2024-01-01T00:00:00Z"';
    const nested =
      `</w:r><w:moveTo w:id="8" w:author="Other" ${date}><w:ins w:id="9" w:author="Other" ${date}>` +
      `<w:r>${vmlObject()}</w:r></w:ins></w:moveTo><w:r>`;
    const editor = open(docx([nested]));
    try {
      expect(editor.exec({ type: 'setEditingMode', mode: 'suggesting' }).ok).toBe(true);
      const [listed] = editor.query({ type: 'embeddedObjects' });
      expect(listed).toMatchObject({ revision: 'moveTo', reasonDetail: 'move-destination' });
    } finally {
      editor.destroy();
    }
  });

  test('an insertion nested in a deletion is reported and refused as a deletion', async () => {
    const date = 'w:date="2024-01-01T00:00:00Z"';
    const nested =
      `</w:r><w:del w:id="4" w:author="Other" ${date}><w:ins w:id="5" w:author="Other" ${date}>` +
      `<w:r>${vmlObject()}</w:r></w:ins></w:del><w:r>`;
    for (const mode of ['editing', 'suggesting'] as const) {
      const editor = open(docx([nested]));
      try {
        expect(editor.exec({ type: 'setEditingMode', mode }).ok).toBe(true);
        const [listed] = editor.query({ type: 'embeddedObjects' });
        expect(listed).toMatchObject({
          revision: 'delete',
          replaceable: false,
          reasonDetail: 'tracked-deletion',
        });
        const command = replacement({ drawingNodeId: listed!.drawingNodeId });
        expect(await editor.executeImageCommand(command)).toEqual({
          ok: false,
          code: 'unsupported',
          reason: 'this embedded object is a tracked deletion',
        });
      } finally {
        editor.destroy();
      }
    }
  });

  test('an object in a footnote is listed and replaced in both modes', async () => {
    const footnotes =
      `<w:footnotes ${NS}><w:footnote w:type="separator" w:id="-1"><w:p><w:r><w:separator/></w:r></w:p></w:footnote>` +
      '<w:footnote w:type="continuationSeparator" w:id="0"><w:p><w:r><w:continuationSeparator/></w:r></w:p></w:footnote>' +
      `<w:footnote w:id="1"><w:p><w:r><w:t>Note </w:t></w:r><w:r>${vmlObject()}</w:r><w:r><w:t> end</w:t></w:r></w:p></w:footnote></w:footnotes>`;
    const noteRels =
      `<Relationships xmlns="${REL}"><Relationship Id="rPrev" Type="${R}/image" Target="media/image1.png"/>` +
      `<Relationship Id="rOle" Type="${R}/oleObject" Target="embeddings/oleObject1.bin"/></Relationships>`;
    const bytes = docx(['<w:footnoteReference w:id="1"/>'], {
      extraRels: `<Relationship Id="rFn" Type="${R}/footnotes" Target="footnotes.xml"/>`,
      types:
        '<Override PartName="/word/footnotes.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.footnotes+xml"/>',
      parts: {
        'word/footnotes.xml': strToU8(footnotes),
        'word/_rels/footnotes.xml.rels': strToU8(noteRels),
      },
    });
    for (const mode of ['editing', 'suggesting'] as const) {
      const editor = open(bytes);
      try {
        expect(editor.exec({ type: 'setEditingMode', mode }).ok).toBe(true);
        const [listed] = editor.query({ type: 'embeddedObjects' });
        expect(listed).toMatchObject({ story: 'footnote', replaceable: true });
        const command = replacement({ drawingNodeId: listed!.drawingNodeId });
        expect(editor.canExecuteImageCommand(command)).toEqual({ ok: true });
        expect(await editor.executeImageCommand(command)).toMatchObject({ ok: true });
        const notes = strFromU8((await saved(editor))['word/footnotes.xml']!);
        expect(notes.includes('<w:ins ')).toBe(mode === 'suggesting');
        expect(editor.exec({ type: 'undo' }).ok).toBe(true);
        expect(editor.query({ type: 'embeddedObjects' })).toHaveLength(1);
      } finally {
        editor.destroy();
      }
    }
  });

  test('an object in a header part that no section references is not listed', async () => {
    const headerRels =
      `<Relationships xmlns="${REL}"><Relationship Id="rPrev" Type="${R}/image" Target="media/image1.png"/>` +
      `<Relationship Id="rOle" Type="${R}/oleObject" Target="embeddings/oleObject1.bin"/></Relationships>`;
    const bytes = docx(['<w:t>x</w:t>'], {
      extraRels: `<Relationship Id="rHdr2" Type="${R}/header" Target="header2.xml"/>`,
      types:
        '<Override PartName="/word/header2.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.header+xml"/>',
      parts: {
        'word/header2.xml': strToU8(`<w:hdr ${NS}><w:p><w:r>${vmlObject()}</w:r></w:p></w:hdr>`),
        'word/_rels/header2.xml.rels': strToU8(headerRels),
      },
    });
    for (const mode of ['editing', 'suggesting'] as const) {
      const editor = open(bytes);
      try {
        expect(editor.exec({ type: 'setEditingMode', mode }).ok).toBe(true);
        expect(editor.query({ type: 'embeddedObjects' })).toEqual([]);
        const part = editor.surface!.session.currentPackage().parts.get('/word/header2.xml')!;
        const command = replacement({ drawingNodeId: findMarkup(part)!.node.id });
        const refusal = { ok: false, code: 'notFound', reason: 'no embedded object has this id' };
        expect(editor.canExecuteImageCommand(command)).toEqual(refusal);
        expect(await editor.executeImageCommand(command)).toEqual(refusal);
      } finally {
        editor.destroy();
      }
    }
  });

  test('a caller that reuses its data buffer during the decode does not change the result', async () => {
    const editor = open(docx([vmlObject()]));
    try {
      const data = new Uint8Array(NEW_DATA);
      const pending = editor.executeImageCommand(
        replacement({ drawingNodeId: firstId(editor), data })
      );
      data.fill(0);
      expect(await pending).toEqual({ ok: true, changed: true });
      const content = editor.query({ type: 'embeddedObject', drawingNodeId: firstId(editor) });
      expect(content?.data?.bytes).toEqual(NEW_DATA);
    } finally {
      editor.destroy();
    }
  });

  test('the check refuses an owner part that cannot take a new data part', () => {
    const loaded = readOoxmlPackage(docx([vmlObject()]));
    if (!loaded.ok) throw new Error(loaded.reason);
    const markup = findMarkup(loaded.package.parts.get('/word/document.xml')!)!;
    expect(embeddedObjectReplaceRefusal(markup, '/custom/part.xml')).toBe(
      'embedded-object-owner-unsupported'
    );
    expect(embeddedObjectReplaceRefusal(markup, '/word/header1.xml')).toBeNull();
  });

  test('the store lane refuses a size the markup cannot hold', () => {
    const loaded = readOoxmlPackage(docx([vmlObject()]));
    if (!loaded.ok) throw new Error(loaded.reason);
    const main = loaded.package.parts.get('/word/document.xml')!;
    const store = new TreePackageStore(loaded.package, main);
    const drawingNodeId = findMarkup(main)!.node.id;
    const base = {
      drawingNodeId,
      preview: { bytes: PNG_B, mime: 'image/png' as const },
      data: NEW_DATA,
    };
    for (const size of [
      { widthPoints: Number.NaN },
      { heightPoints: 0 },
      { originalWidthPoints: 1585 },
      { originalHeightPoints: Number.POSITIVE_INFINITY },
    ])
      expect(replaceEmbeddedObject(store, { kind: 'body' }, { ...base, ...size })).toMatchObject({
        ok: false,
        detail: 'invalid-dimensions',
      });
    expect(
      replaceEmbeddedObject(store, { kind: 'body' }, { ...base, widthPoints: 0.05 })
    ).toMatchObject({
      ok: true,
    });
  });

  test('a picture and an object in a picture control give the same reason in suggesting mode', () => {
    const editor = open(
      docx([control('<w:picture/>', picture), control('<w:picture/>', vmlObject())])
    );
    try {
      expect(editor.exec({ type: 'setEditingMode', mode: 'suggesting' }).ok).toBe(true);
      const refusal = { ok: false, code: 'unsupported', reason: PICTURE_CONTROL_REASON };
      const target = drawingsOf(editor).find((d) => d.picture)!;
      expect(editor.surface!.selectDrawing(target.id, target.paragraphId)).toBe(true);
      expect(
        editor.canExecuteImageCommand({ type: 'replaceImage', data: PNG_B, mime: 'image/png' })
      ).toEqual(refusal);
      const [object] = editor.query({ type: 'embeddedObjects' });
      expect(object).toMatchObject({ reasonDetail: 'picture-control' });
      expect(
        editor.canExecuteImageCommand(replacement({ drawingNodeId: object!.drawingNodeId }))
      ).toEqual(refusal);
    } finally {
      editor.destroy();
    }
  });

  test('an object or picture in a data-bound control is refused in both modes', async () => {
    const binding = '<w:dataBinding w:storeItemID="{1}" w:xpath="/a"/>';
    const refusal = {
      ok: false,
      code: 'bound',
      reason: 'this content is bound to data and cannot change',
    };
    for (const mode of ['editing', 'suggesting'] as const) {
      const editor = open(docx([control(binding, vmlObject())]));
      try {
        expect(editor.exec({ type: 'setEditingMode', mode }).ok).toBe(true);
        const [listed] = editor.query({ type: 'embeddedObjects' });
        expect(listed).toMatchObject({
          replaceable: false,
          reason: 'locked',
          reasonDetail: 'bound',
        });
        const command = replacement({ drawingNodeId: listed!.drawingNodeId });
        expect(editor.canExecuteImageCommand(command)).toEqual(refusal);
        expect(await editor.executeImageCommand(command)).toEqual(refusal);
      } finally {
        editor.destroy();
      }
      const pictures = open(docx([control(binding, picture)]));
      try {
        expect(pictures.exec({ type: 'setEditingMode', mode }).ok).toBe(true);
        const target = drawingsOf(pictures).find((d) => d.picture)!;
        expect(pictures.surface!.selectDrawing(target.id, target.paragraphId)).toBe(true);
        const command = { type: 'replaceImage', data: PNG_B, mime: 'image/png' } as const;
        expect(pictures.canExecuteImageCommand(command)).toEqual(refusal);
        expect(await pictures.executeImageCommand(command)).toEqual(refusal);
      } finally {
        pictures.destroy();
      }
    }
  });

  test('a tracked insert of an object with unresolved relationships or foreign children is refused', () => {
    const loaded = readOoxmlPackage(docx([vmlObject()]));
    if (!loaded.ok) throw new Error(loaded.reason);
    const main = loaded.package.parts.get('/word/document.xml')!;
    const store = new TreePackageStore(loaded.package, main);
    const markup = findMarkup(main)!;
    const paragraphId = unitOf(main, markup.node.id, 'Reviewer')!.paragraphId;
    const insert = (drawing: OoxmlNode) =>
      store.transact({ kind: 'body' }, (ctx) => {
        ctx.apply({
          op: 'insertEmbeddedObject',
          paragraphId,
          offset: 0,
          object: drawing as never,
          revision: { author: 'Reviewer', date: '2000-01-01T00:00:00Z' },
        });
      });
    const dangling = readEmbeddedObjectMarkup(renamed(markup.node, 'rOle', 'rMissing'))!.node;
    expect(insert(dangling)).toMatchObject({ ok: false, reason: 'invalid-drawing-value' });
    // A `w:object` holding content outside its schema children (`CT_Object`) is refused.
    const run = firstOfKind(main.root, 'run');
    const smuggled = {
      ...markup.node,
      children: [...(markup.node as { children: OoxmlNode[] }).children, run!],
    } as OoxmlNode;
    expect(insert(smuggled)).toMatchObject({ ok: false, reason: 'not-a-drawing' });
    expect(insert(markup.node)).toMatchObject({ ok: true });
  });
});

describe('the shape of an inserted object follows the Transitional schema', () => {
  const W10 = 'xmlns:w10="urn:schemas-microsoft-com:office:word"';
  const markupOf = (run: string) => {
    const loaded = readOoxmlPackage(docx([run]));
    if (!loaded.ok) throw new Error(loaded.reason);
    return findMarkup(loaded.package.parts.get('/word/document.xml')!)!.node;
  };
  const objectEmbed = drawingObject.match(/<w:objectEmbed [^>]*\/>/)![0];
  const drawing = drawingObject.match(/<w:drawing>.*<\/w:drawing>/)![0];
  const cases: [string, string, boolean][] = [
    ['VML object', vmlObject(), true],
    [
      'w:pict with w:movie, then w:control',
      pictObject.replace(
        '</w:pict>',
        '<w:movie r:id="rPrev"/><w:control r:id="rPrev" w:name="c"/></w:pict>'
      ),
      true,
    ],
    [
      'w:pict with w:control before w:movie',
      pictObject.replace(
        '</w:pict>',
        '<w:control r:id="rPrev" w:name="c"/><w:movie r:id="rPrev"/></w:pict>'
      ),
      false,
    ],
    [
      'a top-level w10: element in w:object',
      vmlObject().replace('</w:object>', `<w10:wrap ${W10} type="square"/></w:object>`),
      false,
    ],
    [
      'w:objectEmbed before w:drawing',
      drawingObject.replace(drawing + objectEmbed, objectEmbed + drawing),
      false,
    ],
    [
      'mc:Fallback before mc:Choice',
      `<mc:AlternateContent ${MC}><mc:Fallback>${vmlObject()}</mc:Fallback><mc:Choice Requires="v">${drawingObject}</mc:Choice></mc:AlternateContent>`,
      false,
    ],
  ];
  for (const [name, run, valid] of cases)
    test(`${name}: ${valid ? 'accepted' : 'refused'}`, () => {
      expect(isEmbeddedObjectMarkupShape(markupOf(run))).toBe(valid);
    });

  test('a w:control relationship must resolve too', () => {
    const run = pictObject.replace('</w:pict>', '<w:control r:id="rNope" w:name="c"/></w:pict>');
    const loaded = readOoxmlPackage(docx([run]));
    if (!loaded.ok) throw new Error(loaded.reason);
    const main = loaded.package.parts.get('/word/document.xml')!;
    const store = new TreePackageStore(loaded.package, main);
    const markup = findMarkup(main)!;
    const result = store.transact({ kind: 'body' }, (ctx) => {
      ctx.apply({
        op: 'insertEmbeddedObject',
        paragraphId: paragraphContainingNode(main, markup.node.id)!.id,
        offset: 0,
        object: markup.node as never,
        revision: { author: 'Reviewer', date: '2000-01-01T00:00:00Z' },
      });
    });
    expect(result).toMatchObject({ ok: false, reason: 'invalid-drawing-value' });
  });
});

function findMarkup(part: OoxmlPart) {
  const stack: OoxmlNode[] = [part.root];
  while (stack.length > 0) {
    const node = stack.pop()!;
    if (node.kind === 'textValue') continue;
    const markup = readEmbeddedObjectMarkup(node);
    if (markup) return markup;
    stack.push(...node.children);
  }
  return null;
}

function firstOfKind(root: OoxmlNode, kind: string): OoxmlNode | null {
  const stack: OoxmlNode[] = [root];
  while (stack.length > 0) {
    const node = stack.shift()!;
    if (node.kind === kind) return node;
    if (node.kind !== 'textValue') stack.push(...node.children);
  }
  return null;
}

function renamed(node: OoxmlNode, from: string, to: string): OoxmlNode {
  if (node.kind === 'textValue') return node;
  return {
    ...node,
    attributes: node.attributes.map((a) => (a.value === from ? { ...a, value: to } : a)),
    children: node.children.map((child) => renamed(child, from, to)),
  } as OoxmlNode;
}

describe('the selected object in the snapshot', () => {
  test('replaceable follows the editing mode with the same package', () => {
    // A picture content control (`w:picture`, Part 1, 17.5.2.24) refuses only a tracked swap.
    const editor = open(docx([control('<w:picture/>', vmlObject())]));
    try {
      const paragraphId = editor.surface!.session.paragraphIds()[0]!;
      editor.surface!.setSelection({
        anchor: { paragraphId, offset: 7 },
        head: { paragraphId, offset: 7 },
      });
      const pkg = editor.surface!.session.currentPackage();
      expect(editor.snapshot().embeddedObject).toMatchObject({ replaceable: true });
      expect(editor.exec({ type: 'setEditingMode', mode: 'suggesting' }).ok).toBe(true);
      expect(editor.surface!.session.currentPackage()).toBe(pkg);
      expect(editor.snapshot().embeddedObject).toMatchObject({
        replaceable: false,
        reason: 'unsupported',
      });
      expect(editor.exec({ type: 'setEditingMode', mode: 'editing' }).ok).toBe(true);
      expect(editor.snapshot().embeddedObject).toMatchObject({ replaceable: true });
    } finally {
      editor.destroy();
    }
  });
});
