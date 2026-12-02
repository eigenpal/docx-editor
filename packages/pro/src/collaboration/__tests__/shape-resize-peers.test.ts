/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// Resize of a shape, a group and a line in two collaborating editors. A resize writes the size to
// `wp:extent`, to the shape's own `a:xfrm/a:ext`, and to a VML fallback copy. Concurrent resizes,
// a resize against a move, undo and redo, deletion against a resize, an offline resize that
// reconnects, a late join, and save and reopen all keep one document with one size per shape.
import { expect, test } from 'bun:test';
import * as Y from 'yjs';
import { Awareness } from 'y-protocols/awareness';
import { strToU8, zipSync } from 'fflate';
import { createDocxEditor } from '@docx-editor.dev/core/editor';
import {
  readOoxmlPackage,
  canonicalOoxmlFingerprint,
  serializeOoxmlPart,
} from '@docx-editor.dev/core/store';
import { createDocumentCollaboration } from '../document-session.ts';
import { collaborationModule } from '../collaboration-module.ts';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const NS =
  'xmlns:mc="http://schemas.openxmlformats.org/markup-compatibility/2006" ' +
  'xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" ' +
  'xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" ' +
  'xmlns:wps="http://schemas.microsoft.com/office/word/2010/wordprocessingShape" ' +
  'xmlns:wpg="http://schemas.microsoft.com/office/word/2010/wordprocessingGroup" ' +
  'xmlns:v="urn:schemas-microsoft-com:vml"';

const SHAPE_URI = 'http://schemas.microsoft.com/office/word/2010/wordprocessingShape';
const GROUP_URI = 'http://schemas.microsoft.com/office/word/2010/wordprocessingGroup';

const anchor = (id: number, name: string, cx: number, cy: number, uri: string, graphic: string) =>
  '<w:drawing><wp:anchor distT="0" distB="0" distL="114300" distR="114300" simplePos="0" ' +
  `relativeHeight="${id}" behindDoc="0" locked="0" layoutInCell="1" allowOverlap="1">` +
  '<wp:simplePos x="0" y="0"/><wp:positionH relativeFrom="column"><wp:posOffset>0</wp:posOffset>' +
  `</wp:positionH><wp:positionV relativeFrom="paragraph"><wp:posOffset>${id * 900000}` +
  `</wp:posOffset></wp:positionV><wp:extent cx="${cx}" cy="${cy}"/>` +
  '<wp:effectExtent l="0" t="0" r="0" b="0"/><wp:wrapSquare wrapText="bothSides"/>' +
  `<wp:docPr id="${id}" name="${name}"/><wp:cNvGraphicFramePr/><a:graphic>` +
  `<a:graphicData uri="${uri}">${graphic}</a:graphicData></a:graphic></wp:anchor></w:drawing>`;

const wsp = (cx: number, cy: number, geometry: string, x = 0) =>
  `<wps:wsp><wps:cNvSpPr/><wps:spPr><a:xfrm><a:off x="${x}" y="0"/>` +
  `<a:ext cx="${cx}" cy="${cy}"/></a:xfrm><a:prstGeom prst="${geometry}"><a:avLst/></a:prstGeom>` +
  '<a:solidFill><a:srgbClr val="4472C4"/></a:solidFill><a:ln w="12700"><a:solidFill>' +
  '<a:srgbClr val="1F3763"/></a:solidFill></a:ln></wps:spPr><wps:bodyPr/></wps:wsp>';

/** A rectangle as a DOCX producer writes it: DrawingML in `mc:Choice`, VML in `mc:Fallback`. */
const BOX =
  `<mc:AlternateContent ${NS}><mc:Choice Requires="wps">` +
  anchor(1, 'Box', 1270000, 762000, SHAPE_URI, wsp(1270000, 762000, 'rect')) +
  '</mc:Choice><mc:Fallback><w:pict><v:rect id="_x0000_s1026" ' +
  'style="position:absolute;width:100pt;height:60pt;z-index:1" fillcolor="#4472c4"/>' +
  '</w:pict></mc:Fallback></mc:AlternateContent>';

const PAIR = anchor(
  2,
  'Pair',
  2540000,
  508000,
  GROUP_URI,
  '<wpg:wgp><wpg:cNvGrpSpPr/><wpg:grpSpPr><a:xfrm><a:off x="0" y="0"/>' +
    '<a:ext cx="2540000" cy="508000"/><a:chOff x="0" y="0"/><a:chExt cx="2540000" cy="508000"/>' +
    '</a:xfrm></wpg:grpSpPr>' +
    wsp(1270000, 508000, 'ellipse') +
    wsp(1270000, 508000, 'triangle', 1270000) +
    '</wpg:wgp>'
);

const RULE = anchor(3, 'Rule', 1828800, 0, SHAPE_URI, wsp(1828800, 0, 'line'));

function fixture(): Uint8Array {
  const document =
    `<w:document xmlns:w="${W}" xmlns:r="${R}" ${NS}><w:body>` +
    '<w:p><w:r><w:t>Alpha paragraph</w:t></w:r></w:p>' +
    `<w:p><w:r>${BOX}</w:r><w:r><w:t>box</w:t></w:r></w:p>` +
    `<w:p><w:r>${PAIR}</w:r><w:r><w:t>pair</w:t></w:r></w:p>` +
    `<w:p><w:r>${RULE}</w:r><w:r><w:t>rule</w:t></w:r></w:p>` +
    '<w:sectPr><w:pgSz w:w="12240" w:h="15840"/><w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440"/></w:sectPr>' +
    '</w:body></w:document>';
  return zipSync({
    '[Content_Types].xml': strToU8(
      '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
        '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
        '<Default Extension="xml" ContentType="application/xml"/>' +
        '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>' +
        '</Types>'
    ),
    '_rels/.rels': strToU8(
      `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="${R}/officeDocument" Target="word/document.xml"/></Relationships>`
    ),
    'word/document.xml': strToU8(document),
  });
}
const FIXTURE = fixture();

async function peer(name: string, host?: { ydoc: Y.Doc }) {
  const ydoc = new Y.Doc(),
    awareness = new Awareness(ydoc);
  if (host) Y.applyUpdate(ydoc, Y.encodeStateAsUpdate(host.ydoc));
  const room = await createDocumentCollaboration({
    ydoc,
    awareness,
    documentId: 'shape-resize',
    identity: { actorId: name, name },
    bootstrap: host ? { kind: 'join' } : { kind: 'create', document: FIXTURE },
  });
  const container = document.createElement('div');
  document.body.append(container);
  const editor = createDocxEditor({
    container,
    document: room.document,
    modules: [collaborationModule({ session: room.session })],
  });
  return {
    ydoc,
    editor,
    destroy() {
      editor.destroy();
      container.remove();
      room.destroy();
      awareness.destroy();
      ydoc.destroy();
    },
  };
}
type Peer = Awaited<ReturnType<typeof peer>>;

function sync(a: Peer, b: Peer) {
  Y.applyUpdate(b.ydoc, Y.encodeStateAsUpdate(a.ydoc, Y.encodeStateVector(b.ydoc)), 'relay');
  Y.applyUpdate(a.ydoc, Y.encodeStateAsUpdate(b.ydoc, Y.encodeStateVector(a.ydoc)), 'relay');
}

async function documentXml(client: Peer): Promise<{ fingerprint: string; xml: string }> {
  const loaded = readOoxmlPackage(new Uint8Array(await client.editor.save()));
  if (!loaded.ok) throw new Error(loaded.reason);
  const part = loaded.package.parts.get(loaded.package.mainDocumentPart)!;
  return { fingerprint: canonicalOoxmlFingerprint(part), xml: serializeOoxmlPart(part) };
}

/**
 * Both peers save the same document, and every shape stores one size: its `wp:extent` equals
 * its own `a:xfrm/a:ext`, and a VML fallback copy that gives a size gives the same size.
 */
async function converged(a: Peer, b: Peer): Promise<string> {
  const [left, right] = await Promise.all([documentXml(a), documentXml(b)]);
  expect(left.fingerprint).toBe(right.fingerprint);
  for (const name of ['Box', 'Pair', 'Rule']) {
    const size = sizesOf(left.xml, name);
    if (!size) continue;
    expect(size.geometry).toBe(size.extent);
    if (size.fallback !== null) expect(size.fallback).toBe(size.extent);
  }
  return left.xml;
}

/** The sizes the drawing named `name` stores, in EMU as `cx,cy`, or null when it is gone. */
function sizesOf(
  xml: string,
  name: string
): { extent: string; geometry: string; fallback: string | null } | null {
  const at = xml.indexOf(`name="${name}"`);
  if (at < 0) return null;
  const start = xml.lastIndexOf('<w:r>', at);
  const end = xml.indexOf('</w:r>', at);
  const run = xml.slice(start, end);
  const pair = (match: RegExpMatchArray | null) => (match ? `${match[1]},${match[2]}` : '');
  const extent = pair(run.match(/<wp:extent cx="(\d+)" cy="(\d+)"\/>/));
  const geometry = pair(run.match(/<a:xfrm[^>]*><a:off [^>]*\/><a:ext cx="(\d+)" cy="(\d+)"\/>/));
  const style = run.match(/style="[^"]*width:([\d.]+)pt;height:([\d.]+)pt/);
  const fallback = style
    ? `${Math.round(Number(style[1]) * 12700)},${Math.round(Number(style[2]) * 12700)}`
    : null;
  return { extent, geometry, fallback };
}

/** Select the drawing named `name` in `client`, as a press on it would. */
function select(client: Peer, name: string): void {
  const surface = client.editor.surface!;
  const layout = surface.layout();
  const records = layout.pages.flatMap((page) => [
    ...(page.anchoredDrawings ?? []),
    ...page.fragments.flatMap((block) =>
      block.kind === 'paragraph' ? block.lines.flatMap((line) => line.drawings ?? []) : []
    ),
  ]);
  for (const record of records) {
    if (!surface.selectDrawing(record.drawingNodeId, record.paragraphId)) continue;
    if (client.editor.getSelectedImage!()?.name === name) return;
  }
  throw new Error(`no drawing named ${name}`);
}

const resize = (client: Peer, widthEmu: number, heightEmu?: number) =>
  client.editor.exec({
    type: 'setImageProperties',
    widthEmu,
    ...(heightEmu === undefined ? {} : { heightEmu }),
  });

test('two editors converge on resizes of a shape, a group and a line', async () => {
  const a = await peer('Alice'),
    b = await peer('Bob', a);
  let late: Peer | undefined;
  try {
    // One peer's resize reaches the other, in every place the shape stores its size.
    select(a, 'Box');
    expect(resize(a, 2540000, 1270000)).toMatchObject({ ok: true, changed: true });
    sync(a, b);
    select(b, 'Box');
    expect(b.editor.getSelectedImage!()).toMatchObject({ widthEmu: 2540000, heightEmu: 1270000 });
    expect(sizesOf(await converged(a, b), 'Box')).toEqual({
      extent: '2540000,1270000',
      geometry: '2540000,1270000',
      fallback: '2540000,1270000',
    });
    // Concurrent resizes of one shape: one size survives, and every copy of it agrees.
    for (const name of ['Box', 'Pair']) {
      select(a, name);
      select(b, name);
      expect(resize(a, 1905000, 635000)).toMatchObject({ ok: true });
      expect(resize(b, 3175000, 952500)).toMatchObject({ ok: true });
      sync(a, b);
      await converged(a, b);
      select(a, name);
      select(b, name);
      expect(a.editor.getSelectedImage!()?.widthEmu).toBe(b.editor.getSelectedImage!()?.widthEmu);
    }
    // A resize against a move: both edits survive.
    select(a, 'Box');
    select(b, 'Box');
    expect(resize(a, 1524000, 762000)).toMatchObject({ ok: true });
    expect(b.editor.exec({ type: 'setImagePosition', verticalEmu: 457200 })).toMatchObject({
      ok: true,
    });
    sync(a, b);
    const moved = await converged(a, b);
    expect(sizesOf(moved, 'Box')!.extent).toBe('1524000,762000');
    expect(moved.split('name="Box"')[0]!.slice(-700)).toContain('<wp:posOffset>457200<');
    // Undo and redo travel, with the geometry and the fallback.
    select(a, 'Pair');
    expect(resize(a, 1270000, 254000)).toMatchObject({ ok: true });
    sync(a, b);
    expect(sizesOf(await converged(a, b), 'Pair')!.geometry).toBe('1270000,254000');
    expect(a.editor.exec({ type: 'undo' })).toMatchObject({ ok: true });
    sync(a, b);
    expect(sizesOf(await converged(a, b), 'Pair')!.geometry).not.toBe('1270000,254000');
    expect(a.editor.exec({ type: 'redo' })).toMatchObject({ ok: true });
    sync(a, b);
    expect(sizesOf(await converged(a, b), 'Pair')!.geometry).toBe('1270000,254000');
    // Alice deletes the group while Bob resizes it; then she undoes the delete.
    select(a, 'Pair');
    select(b, 'Pair');
    expect(a.editor.exec({ type: 'deleteImage' })).toMatchObject({ ok: true });
    expect(resize(b, 2540000, 508000)).toMatchObject({ ok: true });
    sync(a, b);
    await converged(a, b);
    expect(a.editor.exec({ type: 'undo' })).toMatchObject({ ok: true });
    sync(a, b);
    await converged(a, b);
    // Bob lengthens the line offline while Alice resizes the box, then they reconnect.
    select(b, 'Rule');
    expect(resize(b, 2743200, 0)).toMatchObject({ ok: true });
    select(a, 'Box');
    expect(resize(a, 1270000, 1270000)).toMatchObject({ ok: true });
    sync(a, b);
    const xml = await converged(a, b);
    expect(sizesOf(xml, 'Rule')).toMatchObject({ extent: '2743200,0', geometry: '2743200,0' });
    expect(sizesOf(xml, 'Box')!.extent).toBe('1270000,1270000');
    // A late joiner reads the same sizes, and the saved file reopens with them.
    late = await peer('Late', a);
    await converged(a, late);
    select(late, 'Box');
    expect(late.editor.getSelectedImage!()).toMatchObject({
      widthEmu: 1270000,
      heightEmu: 1270000,
      canResize: true,
    });
    const reopened = readOoxmlPackage(new Uint8Array(await late.editor.save()));
    expect(reopened.ok).toBe(true);
  } finally {
    late?.destroy();
    a.destroy();
    b.destroy();
  }
});
