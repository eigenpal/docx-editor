/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
import { expect, test } from 'bun:test';
import { strFromU8, unzipSync, zipSync } from 'fflate';
import { createDocxEditor, type DocxEditorInstance } from '@docx-editor.dev/core/editor';
import { collaborationModule } from '../collaboration-module.ts';
import { reviewModule } from '../../review/review-module.ts';
import { createPeerHarness, REL, R, zipDocument, type Peer } from './document-peer-support.ts';

// Replacing an embedded object (`w:object`, ECMA-376 Part 1, 17.3.3.19) adds a preview part and
// an Embedded Object part (Part 1, 15.2.10); in suggesting mode it is a `w:del` of the old run
// and a `w:ins` of the new one (Part 1, 17.13.5.14 and 17.13.5.18). Every peer converges.

const NS =
  'xmlns:v="urn:schemas-microsoft-com:vml" xmlns:o="urn:schemas-microsoft-com:office:office"';
const object =
  `<w:object ${NS} w:dxaOrig="400" w:dyaOrig="200">` +
  '<v:shape id="_x0000_i1025" type="#_x0000_t75" style="width:20pt;height:10pt" o:ole="">' +
  '<v:imagedata r:id="rPreview"/></v:shape>' +
  '<o:OLEObject Type="Embed" ProgID="Package" ShapeID="_x0000_i1025" ObjectID="_1000000001" r:id="rOle"/></w:object>';
const png = (width: number) => {
  // A grey PNG of `width` by 1 pixels, built from a stored (uncompressed) zlib stream.
  const crcTable = Array.from({ length: 256 }, (_, n) => {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    return c >>> 0;
  });
  const crc = (bytes: number[]) => {
    let c = 0xffffffff;
    for (const b of bytes) c = crcTable[(c ^ b) & 0xff]! ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  };
  const u32 = (n: number) => [(n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255];
  const chunk = (type: string, data: number[]) => {
    const body = [...type].map((c) => c.charCodeAt(0)).concat(data);
    return [...u32(data.length), ...body, ...u32(crc(body))];
  };
  const raw = [0, ...Array.from({ length: width }, () => 128)];
  let a = 1;
  let b = 0;
  for (const byte of raw) {
    a = (a + byte) % 65521;
    b = (b + a) % 65521;
  }
  const idat = [
    0x78,
    0x01,
    1,
    raw.length & 255,
    raw.length >> 8,
    ~raw.length & 255,
    (~raw.length >> 8) & 255,
    ...raw,
    ...u32((b << 16) | a),
  ];
  return Uint8Array.from([
    0x89,
    0x50,
    0x4e,
    0x47,
    0x0d,
    0x0a,
    0x1a,
    0x0a,
    ...chunk('IHDR', [...u32(width), ...u32(1), 8, 0, 0, 0, 0]),
    ...chunk('IDAT', idat),
    ...chunk('IEND', []),
  ]);
};
const compoundFile = (fill: number) => {
  const bytes = new Uint8Array(1024).fill(fill);
  bytes.set([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]);
  return bytes;
};
const oldPreview = png(2);
const oldData = compoundFile(1);
const newPreview = png(3);
const newData = compoundFile(2);

const documentBytes = (
  body = '<w:p><w:r><w:t>A</w:t></w:r><w:r>' + object + '</w:r><w:r><w:t>Z</w:t></w:r></w:p>'
) =>
  zipSync({
    ...unzipSync(
      zipDocument(body, {
        overrides:
          '<Default Extension="png" ContentType="image/png"/><Default Extension="bin" ContentType="application/vnd.openxmlformats-officedocument.oleObject"/>' +
          // An `Override` for the old data part, so its removal must reach every peer.
          '<Override PartName="/word/embeddings/oleObject1.bin" ContentType="application/vnd.openxmlformats-officedocument.oleObject"/>',
        documentRels: `<Relationships xmlns="${REL}"><Relationship Id="rPreview" Type="${R}/image" Target="media/preview.png"/><Relationship Id="rOle" Type="${R}/oleObject" Target="embeddings/oleObject1.bin"/></Relationships>`,
      })
    ),
    'word/media/preview.png': oldPreview,
    'word/embeddings/oleObject1.bin': oldData,
  });

async function until(check: () => boolean) {
  for (let attempt = 0; attempt < 300; attempt++) {
    if (check()) return;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error('Collaborative editors did not converge');
}

const decodePort = {
  async decode(bytes: Uint8Array) {
    const view = new DataView(bytes.buffer, bytes.byteOffset);
    return { pixelWidth: view.getUint32(16), pixelHeight: view.getUint32(20), dpiX: 96, dpiY: 96 };
  },
};

function harness(name: string) {
  const peers = createPeerHarness(name);
  const views: { editor: DocxEditorInstance; container: HTMLElement }[] = [];
  const mount = (peer?: Peer, saved?: Uint8Array) => {
    peer?.detach();
    const container = document.createElement('div');
    document.body.append(container);
    const editor = createDocxEditor({
      container,
      document: peer?.room.document ?? saved!,
      imageDecodePort: decodePort,
      author: peer ? `Author ${views.length}` : 'Reader',
      modules: [
        reviewModule(),
        ...(peer ? [collaborationModule({ session: peer.room.session })] : []),
      ],
    });
    views.push({ editor, container });
    return editor;
  };
  const cleanup = () => {
    for (const { editor, container } of views) {
      editor.destroy();
      container.remove();
    }
    peers.cleanup();
  };
  return { peers, mount, cleanup };
}

const objects = (editor: DocxEditorInstance) =>
  editor
    .query({ type: 'embeddedObjects' })
    .map((o) => [o.revision, o.preview?.size, o.data?.size, o.widthPoints]);
const replace = (editor: DocxEditorInstance, widthPoints?: number) =>
  editor.executeImageCommand({
    type: 'replaceEmbeddedObject',
    drawingNodeId: editor.query({ type: 'embeddedObjects' })[0]!.drawingNodeId,
    preview: { data: newPreview, mime: 'image/png' },
    data: newData,
    ...(widthPoints ? { widthPoints, heightPoints: widthPoints / 2 } : {}),
  });

test('two editors converge on an embedded object replacement, its undo, and a concurrent edit', async () => {
  const { peers, mount, cleanup } = harness('embedded-object-replace');
  try {
    const pair = await peers.pair(documentBytes());
    const left = mount(pair.alice);
    const right = mount(pair.bob);
    await until(() => !!left.surface && !!right.surface);
    const paragraphId = peers.paragraphIdAt(pair.alice, 0);
    pair.pause();
    expect(await replace(left, 40)).toEqual({ ok: true, changed: true });
    const point = { paragraphId, offset: 3 };
    expect(right.exec({ type: 'setSelection', range: { anchor: point, head: point } }).ok).toBe(
      true
    );
    expect(right.exec({ type: 'insertText', text: 'B' }).ok).toBe(true);
    pair.alice.room.session.flushPendingJournals();
    pair.bob.room.session.flushPendingJournals();
    pair.resume();
    const replaced = [[null, newPreview.byteLength, newData.byteLength, 40]];
    await until(
      () =>
        JSON.stringify(objects(right)) === JSON.stringify(replaced) &&
        left.surface!.session.bodyText().includes('A￼ZB')
    );
    expect(objects(left)).toEqual(replaced);
    const leftSaved = unzipSync(new Uint8Array(await left.save()));
    const rightSaved = unzipSync(new Uint8Array(await right.save()));
    const main = strFromU8(leftSaved['word/document.xml']!);
    expect(main).toBe(strFromU8(rightSaved['word/document.xml']!));
    expect(main).toContain('style="width:40pt;height:20pt"');
    for (const saved of [leftSaved, rightSaved]) {
      expect(saved['word/embeddings/oleObject1.bin']).toBeUndefined();
      expect(saved['word/media/preview.png']).toBeUndefined();
      const parts = Object.keys(saved);
      const data = parts.find((name) => name.startsWith('word/embeddings/'))!;
      expect(saved[data]).toEqual(newData);
      const types = strFromU8(saved['[Content_Types].xml']!);
      expect(types).toContain(`PartName="/${data}"`);
      expect(types).not.toContain('oleObject1.bin');
    }
    // The saved file reopens with the new object.
    const reopened = mount(undefined, zipSync(leftSaved));
    await until(() => !!reopened.surface);
    expect(objects(reopened)).toEqual(replaced);
    // Undo by the author brings the old object back on both peers.
    expect(left.exec({ type: 'undo' }).ok).toBe(true);
    const original = [[null, oldPreview.byteLength, oldData.byteLength, 20]];
    await until(() => JSON.stringify(objects(right)) === JSON.stringify(original));
    expect(right.surface!.session.bodyText()).toContain('A￼ZB');
    expect(left.exec({ type: 'redo' }).ok).toBe(true);
    await until(() => JSON.stringify(objects(right)) === JSON.stringify(replaced));
  } finally {
    cleanup();
  }
}, 20_000);

test('a tracked replacement replicates, and either peer can reject it', async () => {
  const { peers, mount, cleanup } = harness('embedded-object-tracked-replace');
  try {
    const pair = await peers.pair(documentBytes());
    const left = mount(pair.alice);
    const right = mount(pair.bob);
    await until(() => !!left.surface && !!right.surface);
    expect(left.exec({ type: 'setEditingMode', mode: 'suggesting' }).ok).toBe(true);
    expect(await replace(left)).toEqual({ ok: true, changed: true });
    const proposed = [
      ['delete', oldPreview.byteLength, oldData.byteLength, 20],
      ['insert', newPreview.byteLength, newData.byteLength, 20],
    ];
    await until(() => JSON.stringify(objects(right)) === JSON.stringify(proposed));
    expect(right.exec({ type: 'rejectAllRevisions' }).ok).toBe(true);
    const original = [[null, oldPreview.byteLength, oldData.byteLength, 20]];
    await until(() => JSON.stringify(objects(left)) === JSON.stringify(original));
    expect(objects(right)).toEqual(original);
  } finally {
    cleanup();
  }
}, 20_000);

test('a replacement and a concurrent deletion of the object converge', async () => {
  const { peers, mount, cleanup } = harness('embedded-object-replace-delete');
  try {
    const pair = await peers.pair(documentBytes());
    const left = mount(pair.alice);
    const right = mount(pair.bob);
    await until(() => !!left.surface && !!right.surface);
    const paragraphId = peers.paragraphIdAt(pair.alice, 0);
    pair.pause();
    expect((await replace(left)).ok).toBe(true);
    const range = { anchor: { paragraphId, offset: 1 }, head: { paragraphId, offset: 2 } };
    expect(right.exec({ type: 'setSelection', range }).ok).toBe(true);
    expect(right.exec({ type: 'deleteText' }).ok).toBe(true);
    pair.alice.room.session.flushPendingJournals();
    pair.bob.room.session.flushPendingJournals();
    pair.resume();
    await until(
      () =>
        JSON.stringify(objects(left)) === JSON.stringify(objects(right)) &&
        left.surface!.session.bodyText() === right.surface!.session.bodyText()
    );
  } finally {
    cleanup();
  }
}, 20_000);

const picture =
  '<w:drawing xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" ' +
  'xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" ' +
  'xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture">' +
  '<wp:inline><wp:extent cx="254000" cy="127000"/><wp:docPr id="9" name="Picture"/>' +
  '<a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture">' +
  '<pic:pic><pic:nvPicPr><pic:cNvPr id="0" name="p"/><pic:cNvPicPr/></pic:nvPicPr>' +
  '<pic:blipFill><a:blip r:embed="rPreview"/></pic:blipFill><pic:spPr><a:xfrm><a:ext cx="254000" cy="127000"/></a:xfrm>' +
  '<a:prstGeom prst="rect"/></pic:spPr></pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing>';

test('a tracked picture replacement replicates, and the other peer can accept it', async () => {
  const { peers, mount, cleanup } = harness('tracked-picture-replace');
  try {
    const bytes = zipSync({
      ...unzipSync(
        zipDocument(
          '<w:p><w:r><w:t>A</w:t></w:r><w:r>' + picture + '</w:r><w:r><w:t>Z</w:t></w:r></w:p>',
          {
            overrides: '<Default Extension="png" ContentType="image/png"/>',
            documentRels: `<Relationships xmlns="${REL}"><Relationship Id="rPreview" Type="${R}/image" Target="media/preview.png"/></Relationships>`,
          }
        )
      ),
      'word/media/preview.png': oldPreview,
    });
    const pair = await peers.pair(bytes);
    const left = mount(pair.alice);
    const right = mount(pair.bob);
    await until(() => !!left.surface && !!right.surface);
    const paragraphId = peers.paragraphIdAt(pair.alice, 0);
    expect(left.exec({ type: 'setEditingMode', mode: 'suggesting' }).ok).toBe(true);
    const point = { paragraphId, offset: 1 };
    expect(left.exec({ type: 'setSelection', range: { anchor: point, head: point } }).ok).toBe(
      true
    );
    expect(
      await left.executeImageCommand({ type: 'replaceImage', data: newPreview, mime: 'image/png' })
    ).toEqual({ ok: true, changed: true });
    const xml = async (editor: DocxEditorInstance) =>
      strFromU8(unzipSync(new Uint8Array(await editor.save()))['word/document.xml']!);
    let proposed = '';
    for (let attempt = 0; attempt < 300 && !/<w:ins /.test(proposed); attempt++) {
      proposed = await xml(right);
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    expect(proposed).toMatch(/<w:del [^>]*><w:r><w:drawing/);
    expect(proposed).toMatch(/<w:ins [^>]*><w:r><w:drawing/);
    expect(right.exec({ type: 'acceptAllRevisions' }).ok).toBe(true);
    let accepted = '';
    for (let attempt = 0; attempt < 300; attempt++) {
      accepted = await xml(left);
      if (!/<w:(ins|del) /.test(accepted)) break;
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    expect(accepted).not.toContain('rPreview');
    expect(accepted).toBe(await xml(right));
  } finally {
    cleanup();
  }
}, 20_000);

test('concurrent tracked replacements mint distinct shape ids and object ids', async () => {
  const { peers, mount, cleanup } = harness('embedded-object-concurrent-ids');
  try {
    const second = object
      .replaceAll('_x0000_i1025', '_x0000_i1026')
      .replace('_1000000001', '_1000000002')
      .replace('rPreview', 'rPreview2')
      .replace('rOle', 'rOle2');
    const bytes = zipSync({
      ...unzipSync(
        zipDocument(`<w:p><w:r>${object}</w:r><w:r><w:t>M</w:t></w:r><w:r>${second}</w:r></w:p>`, {
          overrides:
            '<Default Extension="png" ContentType="image/png"/><Default Extension="bin" ContentType="application/vnd.openxmlformats-officedocument.oleObject"/>',
          documentRels:
            `<Relationships xmlns="${REL}">` +
            `<Relationship Id="rPreview" Type="${R}/image" Target="media/preview.png"/>` +
            `<Relationship Id="rOle" Type="${R}/oleObject" Target="embeddings/oleObject1.bin"/>` +
            `<Relationship Id="rPreview2" Type="${R}/image" Target="media/preview2.png"/>` +
            `<Relationship Id="rOle2" Type="${R}/oleObject" Target="embeddings/oleObject2.bin"/>` +
            '</Relationships>',
        })
      ),
      'word/media/preview.png': oldPreview,
      'word/media/preview2.png': oldPreview,
      'word/embeddings/oleObject1.bin': oldData,
      'word/embeddings/oleObject2.bin': oldData,
    });
    const pair = await peers.pair(bytes);
    const left = mount(pair.alice);
    const right = mount(pair.bob);
    await until(() => !!left.surface && !!right.surface);
    for (const editor of [left, right])
      expect(editor.exec({ type: 'setEditingMode', mode: 'suggesting' }).ok).toBe(true);
    const ids = listedIds(left);
    pair.pause();
    const proposal = (editor: DocxEditorInstance, drawingNodeId: string) =>
      editor.executeImageCommand({
        type: 'replaceEmbeddedObject',
        drawingNodeId,
        preview: { data: newPreview, mime: 'image/png' },
        data: newData,
      });
    expect(await proposal(left, ids[0]!)).toEqual({ ok: true, changed: true });
    expect(await proposal(right, ids[1]!)).toEqual({ ok: true, changed: true });
    pair.alice.room.session.flushPendingJournals();
    pair.bob.room.session.flushPendingJournals();
    pair.resume();
    const revisions = (editor: DocxEditorInstance) =>
      JSON.stringify(editor.query({ type: 'embeddedObjects' }).map((o) => o.revision));
    const expected = JSON.stringify(['delete', 'insert', 'delete', 'insert']);
    await until(() => revisions(left) === expected && revisions(right) === expected);
    const main = strFromU8(unzipSync(new Uint8Array(await left.save()))['word/document.xml']!);
    expect(main).toBe(
      strFromU8(unzipSync(new Uint8Array(await right.save()))['word/document.xml']!)
    );
    const shapeIds = [...main.matchAll(/<v:shape [^>]*?\bid="([^"]+)"/g)].map((m) => m[1]);
    const objectIds = [...main.matchAll(/ObjectID="([^"]+)"/g)].map((m) => m[1]);
    expect(shapeIds).toHaveLength(4);
    expect(new Set(shapeIds).size).toBe(4);
    expect(new Set(objectIds).size).toBe(4);
    // Each `o:OLEObject/@ShapeID` names the shape in its own `w:object`.
    for (const one of main.match(/<w:object[\s\S]*?<\/w:object>/g)!) {
      const shape = /<v:shape [^>]*?\bid="([^"]+)"/.exec(one)![1];
      expect(one).toContain(`ShapeID="${shape}"`);
    }
  } finally {
    cleanup();
  }
}, 20_000);

function listedIds(editor: DocxEditorInstance): string[] {
  return editor.query({ type: 'embeddedObjects' }).map((o) => o.drawingNodeId);
}

test('a tracked replacement in a hyperlink beside a shape converges and stays in the link', async () => {
  const { peers, mount, cleanup } = harness('embedded-object-replace-container');
  try {
    // A DrawingML shape (`wps:wsp`) with a VML fallback, after the object in one hyperlink.
    const shape =
      '<mc:AlternateContent xmlns:mc="http://schemas.openxmlformats.org/markup-compatibility/2006" ' +
      'xmlns:wps="http://schemas.microsoft.com/office/word/2010/wordprocessingShape" ' +
      'xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" ' +
      'xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:v="urn:schemas-microsoft-com:vml">' +
      '<mc:Choice Requires="wps"><w:drawing><wp:inline><wp:extent cx="635000" cy="254000"/>' +
      '<wp:docPr id="31" name="Shape"/><a:graphic><a:graphicData uri="http://schemas.microsoft.com/office/word/2010/wordprocessingShape">' +
      '<wps:wsp><wps:cNvSpPr/><wps:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="635000" cy="254000"/></a:xfrm>' +
      '<a:prstGeom prst="rect"/></wps:spPr><wps:bodyPr/></wps:wsp></a:graphicData></a:graphic></wp:inline></w:drawing>' +
      '</mc:Choice><mc:Fallback><w:pict><v:rect style="width:50pt;height:20pt"/></w:pict></mc:Fallback>' +
      '</mc:AlternateContent>';
    const body =
      '<w:p><w:r><w:t>A</w:t></w:r><w:hyperlink w:anchor="target"><w:r>' +
      object +
      '</w:r><w:r>' +
      shape +
      '</w:r></w:hyperlink><w:r><w:t>Z</w:t></w:r></w:p>';
    const pair = await peers.pair(documentBytes(body));
    const left = mount(pair.alice);
    const right = mount(pair.bob);
    await until(() => !!left.surface && !!right.surface);
    expect(left.exec({ type: 'setEditingMode', mode: 'suggesting' }).ok).toBe(true);
    expect(await replace(left)).toEqual({ ok: true, changed: true });
    await until(() => objects(right).length === 2);
    expect(right.exec({ type: 'acceptAllRevisions' }).ok).toBe(true);
    const replaced = [[null, newPreview.byteLength, newData.byteLength, 20]];
    await until(() => JSON.stringify(objects(left)) === JSON.stringify(replaced));
    const xml = async (editor: DocxEditorInstance) =>
      strFromU8(unzipSync(new Uint8Array(await editor.save()))['word/document.xml']!);
    const saved = await xml(left);
    expect(saved).toBe(await xml(right));
    const link = saved.slice(saved.indexOf('<w:hyperlink'), saved.indexOf('</w:hyperlink>'));
    expect(link.indexOf('<w:object')).toBeGreaterThan(-1);
    expect(link.indexOf('<w:object')).toBeLessThan(link.indexOf('<mc:AlternateContent'));
    expect(saved).not.toMatch(/<w:(ins|del) /);
  } finally {
    cleanup();
  }
}, 20_000);

test('a peer that reconnects after replacements while it was away converges', async () => {
  const { peers, mount, cleanup } = harness('embedded-object-reconnect');
  try {
    const pair = await peers.pair(documentBytes());
    const left = mount(pair.alice);
    const right = mount(pair.bob);
    await until(() => !!left.surface && !!right.surface);
    // Bob is cut off while Alice replaces in place and then proposes a second replacement.
    pair.pause();
    expect(await replace(left, 40)).toEqual({ ok: true, changed: true });
    expect(left.exec({ type: 'setEditingMode', mode: 'suggesting' }).ok).toBe(true);
    expect(await replace(left)).toEqual({ ok: true, changed: true });
    pair.alice.room.session.flushPendingJournals();
    pair.resume();
    // Bob's editor detaches, and his session reconnects on the same document.
    const back = await peers.remount(pair.bob);
    const rejoined = mount(back);
    await until(() => !!rejoined.surface);
    await until(() => JSON.stringify(objects(rejoined)) === JSON.stringify(objects(left)));
    expect(objects(rejoined).map(([revision]) => revision)).toEqual(['delete', 'insert']);
    // Relationship and content-type entries are compared as sets: a reconnected session
    // rebuilds them in another order, which carries no meaning (also for a picture insert).
    const entries = (xml: string) =>
      (xml.match(/<(Relationship|Default|Override) [^>]*\/>/g) ?? []).sort();
    const savedParts = async (editor: DocxEditorInstance) => {
      const files = unzipSync(new Uint8Array(await editor.save()));
      return {
        main: strFromU8(files['word/document.xml']!),
        relationships: entries(strFromU8(files['word/_rels/document.xml.rels']!)),
        types: entries(strFromU8(files['[Content_Types].xml']!)),
        parts: Object.keys(files).sort(),
      };
    };
    expect(await savedParts(rejoined)).toEqual(await savedParts(left));
    // The reconnected peer rejects the proposal; both keep the in-place replacement.
    expect(rejoined.exec({ type: 'rejectAllRevisions' }).ok).toBe(true);
    const kept = [[null, newPreview.byteLength, newData.byteLength, 40]];
    await until(() => JSON.stringify(objects(left)) === JSON.stringify(kept));
    expect(objects(rejoined)).toEqual(kept);
  } finally {
    cleanup();
  }
}, 20_000);

for (const remove of [false, true]) {
  test(
    'an object resize converges with a concurrent ' + (remove ? 'deletion' : 'text edit'),
    async () => {
      const { peers, mount, cleanup } = harness('embedded-resize-' + remove);
      try {
        const pair = await peers.pair(documentBytes());
        const left = mount(pair.alice),
          right = mount(pair.bob);
        await until(() => !!left.surface && !!right.surface);
        const paragraphId = peers.paragraphIdAt(pair.alice, 0);
        pair.pause();
        const id = left.query({ type: 'embeddedObjects' })[0]!.drawingNodeId;
        expect(left.surface!.selectDrawing(id, paragraphId)).toBe(true);
        expect(
          left.exec({ type: 'setImageProperties', widthEmu: 40 * 12700, heightEmu: 20 * 12700 }).ok
        ).toBe(true);
        const range = {
          anchor: { paragraphId, offset: remove ? 1 : 3 },
          head: { paragraphId, offset: remove ? 2 : 3 },
        };
        expect(right.exec({ type: 'setSelection', range }).ok).toBe(true);
        expect(
          right.exec(remove ? { type: 'deleteText' } : { type: 'insertText', text: 'B' }).ok
        ).toBe(true);
        pair.alice.room.session.flushPendingJournals();
        pair.bob.room.session.flushPendingJournals();
        pair.resume();
        const width = (editor: DocxEditorInstance) =>
          editor.query({ type: 'embeddedObjects' })[0]?.widthPoints;
        await until(
          () =>
            width(left) === width(right) &&
            left.surface!.session.bodyText() === right.surface!.session.bodyText()
        );
        if (remove) expect(width(left)).toBeUndefined();
        else expect(width(left)).toBe(40);
        const reopened = mount(undefined, new Uint8Array(await right.save()));
        await until(() => !!reopened.surface);
        expect(objects(reopened)).toEqual(objects(left));
        if (!remove) {
          expect(left.exec({ type: 'undo' }).ok).toBe(true);
          await until(() => width(right) === 20);
          expect(left.exec({ type: 'redo' }).ok).toBe(true);
          await until(() => width(right) === 40);
          expect(right.surface!.session.bodyText()).toContain('ZB');
        }
      } finally {
        cleanup();
      }
    },
    20000
  );
}
