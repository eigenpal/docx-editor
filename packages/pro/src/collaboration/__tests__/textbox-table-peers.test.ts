/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// A text box whose story (`w:txbxContent`, ECMA-376 Part 1, 20.4.2.38) holds a 2x2 table
// (17.4.37 `tbl`), edited by two collaborating editors. Typing in different cells, a row added
// by Tab in the last cell against typing, its undo, and a row deleted while the other peer types
// in it all converge, and the table stays inside the box through a save and a reopen.
import { expect, test } from 'bun:test';
import * as Y from 'yjs';
import { Awareness } from 'y-protocols/awareness';
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate';
import { createDocxEditor } from '@docx-editor.dev/core/editor';
import { readOoxmlPackage, canonicalOoxmlFingerprint } from '@docx-editor.dev/core/store';
import { createDocumentCollaboration } from '../document-session.ts';
import { collaborationModule } from '../collaboration-module.ts';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const NS =
  'xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" ' +
  'xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" ' +
  'xmlns:wps="http://schemas.microsoft.com/office/word/2010/wordprocessingShape"';
const EMU = 12_700;

const p = (text: string) => `<w:p><w:r><w:t xml:space="preserve">${text}</w:t></w:r></w:p>`;
const tc = (text: string) =>
  `<w:tc><w:tcPr><w:tcW w:w="2000" w:type="dxa"/></w:tcPr>${p(text)}</w:tc>`;
const STORY =
  p('XBefore') +
  '<w:tbl><w:tblPr><w:tblW w:w="0" w:type="auto"/></w:tblPr>' +
  '<w:tblGrid><w:gridCol w:w="2000"/><w:gridCol w:w="2000"/></w:tblGrid>' +
  `<w:tr>${tc('XA1')}${tc('XB1')}</w:tr><w:tr>${tc('XA2')}${tc('XB2')}</w:tr></w:tbl>` +
  p('XAfter');
const BOX =
  `<w:drawing ${NS}><wp:anchor distT="0" distB="0" distL="0" distR="0" simplePos="0" relativeHeight="1" behindDoc="0" locked="0" layoutInCell="1" allowOverlap="1">` +
  '<wp:simplePos x="0" y="0"/><wp:positionH relativeFrom="margin"><wp:posOffset>600</wp:posOffset></wp:positionH>' +
  `<wp:positionV relativeFrom="margin"><wp:posOffset>${100 * EMU}</wp:posOffset></wp:positionV>` +
  `<wp:extent cx="${300 * EMU + 600}" cy="${200 * EMU}"/><wp:effectExtent l="0" t="0" r="0" b="0"/><wp:wrapNone/>` +
  '<wp:docPr id="7" name="Box"/><a:graphic><a:graphicData uri="http://schemas.microsoft.com/office/word/2010/wordprocessingShape">' +
  `<wps:wsp><wps:cNvSpPr txBox="1"/><wps:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="${300 * EMU + 600}" cy="${200 * EMU}"/></a:xfrm>` +
  '<a:prstGeom prst="rect"><a:avLst/></a:prstGeom></wps:spPr>' +
  `<wps:txbx><w:txbxContent>${STORY}</w:txbxContent></wps:txbx><wps:bodyPr/></wps:wsp>` +
  '</a:graphicData></a:graphic></wp:anchor></w:drawing>';

function fixture(): Uint8Array {
  const document =
    `<w:document xmlns:w="${W}" xmlns:r="${R}"><w:body>` +
    `<w:p><w:r><w:t>body</w:t></w:r><w:r>${BOX}</w:r></w:p>${p('Body two')}` +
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
    documentId: 'textbox-table',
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
    container,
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

/** Enter the box and put the caret at `offset` in the paragraph that holds `text`. */
function caretIn(client: Peer, text: string, offset: number): void {
  const match = client.editor.findMatches(text)[0];
  if (!match?.scope) throw new Error(`no ${text} in the box`);
  const surface = client.editor.surface!;
  expect(surface.setActiveScope(match.scope)).toBe(true);
  surface.setSelection({
    anchor: { paragraphId: match.blockId, offset },
    head: { paragraphId: match.blockId, offset },
  });
}

async function fingerprint(client: Peer): Promise<string> {
  const loaded = readOoxmlPackage(new Uint8Array(await client.editor.save()));
  if (!loaded.ok) throw new Error(loaded.reason);
  const part = loaded.package.parts.get(loaded.package.mainDocumentPart)!;
  return canonicalOoxmlFingerprint(part);
}

/** The saved main document part. */
async function documentXml(client: Peer): Promise<string> {
  return strFromU8(unzipSync(new Uint8Array(await client.editor.save()))['word/document.xml']!);
}

async function converged(a: Peer, b: Peer): Promise<void> {
  expect(await fingerprint(a)).toBe(await fingerprint(b));
  for (const client of [a, b]) {
    const box = client.editor.surface!.layout().pages[0]!.anchoredDrawings![0]!;
    expect(box.x - box.horizontalFrameOrigin).toBeCloseTo(0, 7);
    expect(box.width).toBe(300);
  }
}

/** Tab through the editor's keymap, as a key press in the painted pages. */
function pressTab(client: Peer): void {
  const pages = client.container.querySelector('.docx-pages')!;
  pages.dispatchEvent(
    new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true })
  );
}

/** The cell texts of the box table, row by row, as the peer's editor reads them. */
function cells(client: Peer): string {
  return ['XA1', 'XB1', 'XA2', 'XB2', 'XA3']
    .map((text) => `${text}:${client.editor.findMatches(text).length}`)
    .join(' ');
}

test('two editors type in different cells of a box table and converge', async () => {
  const a = await peer('Alice'),
    b = await peer('Bob', a);
  try {
    caretIn(a, 'XA1', 3);
    caretIn(b, 'XB2', 3);
    expect(a.editor.exec({ type: 'insertText', text: '-alice' })).toMatchObject({ ok: true });
    expect(b.editor.exec({ type: 'insertText', text: '-bob' })).toMatchObject({ ok: true });
    sync(a, b);
    await converged(a, b);
    for (const client of [a, b]) {
      expect(client.editor.findMatches('XA1-alice')[0]?.scope?.kind).toBe('frame');
      expect(client.editor.findMatches('XB2-bob')[0]?.scope?.kind).toBe('frame');
    }
    // Undo is per peer: Alice's undo takes back her text and keeps Bob's.
    expect(a.editor.exec({ type: 'undo' })).toMatchObject({ ok: true });
    sync(a, b);
    await converged(a, b);
    expect(b.editor.findMatches('XA1-alice')).toHaveLength(0);
    expect(b.editor.findMatches('XB2-bob')).toHaveLength(1);
    expect(a.editor.exec({ type: 'redo' })).toMatchObject({ ok: true });
    sync(a, b);
    await converged(a, b);
    expect(b.editor.findMatches('XA1-alice')).toHaveLength(1);
    expect(await documentXml(b)).toContain('>600</wp:posOffset>');
  } finally {
    a.destroy();
    b.destroy();
  }
});

test('a row added by one peer and typing by the other converge, through undo and reopen', async () => {
  const a = await peer('Alice'),
    b = await peer('Bob', a);
  let reopened: ReturnType<typeof createDocxEditor> | undefined;
  try {
    // Alice presses Tab in the last cell, which adds a row, and types in it while Bob types in
    // the first cell.
    caretIn(a, 'XB2', 3);
    pressTab(a);
    expect(a.editor.exec({ type: 'insertText', text: 'XA3' })).toMatchObject({ ok: true });
    caretIn(b, 'XA1', 0);
    expect(b.editor.exec({ type: 'insertText', text: 'b-' })).toMatchObject({ ok: true });
    sync(a, b);
    await converged(a, b);
    expect(cells(b)).toBe('XA1:1 XB1:1 XA2:1 XB2:1 XA3:1');
    expect(b.editor.findMatches('b-XA1')).toHaveLength(1);
    const xml = await documentXml(b);
    expect(xml.match(/<w:tr[ >]/g)).toHaveLength(3);
    // The new row is inside the table, inside the box story.
    expect(xml).toMatch(/<w:txbxContent>.*<w:tbl>.*XA3.*<\/w:tbl>.*XAfter.*<\/w:txbxContent>/s);
    // Bob types in the new row on his side, then Alice undoes her row and text.
    caretIn(b, 'XA3', 3);
    expect(b.editor.exec({ type: 'insertText', text: '!' })).toMatchObject({ ok: true });
    expect(a.editor.exec({ type: 'undo' })).toMatchObject({ ok: true });
    expect(a.editor.exec({ type: 'undo' })).toMatchObject({ ok: true });
    sync(a, b);
    await converged(a, b);
    // A save and a reopen keep the table in the box.
    reopened = createDocxEditor({
      container: document.createElement('div'),
      document: new Uint8Array(await b.editor.save()),
    });
    expect(reopened.findMatches('b-XA1')[0]?.scope?.kind).toBe('frame');
    expect(reopened.findMatches('XAfter')[0]?.scope?.kind).toBe('frame');
  } finally {
    reopened?.destroy();
    a.destroy();
    b.destroy();
  }
});

test('a row deleted by one peer while the other types in it converges', async () => {
  const a = await peer('Alice'),
    b = await peer('Bob', a);
  try {
    caretIn(a, 'XA2', 1);
    caretIn(b, 'XB2', 3);
    expect(a.editor.exec({ type: 'deleteRow' })).toMatchObject({ ok: true });
    expect(b.editor.exec({ type: 'insertText', text: '-late' })).toMatchObject({ ok: true });
    sync(a, b);
    await converged(a, b);
    expect(a.editor.findMatches('XA1')[0]?.scope?.kind).toBe('frame');
    // Undo of the delete converges as well.
    expect(a.editor.exec({ type: 'undo' })).toMatchObject({ ok: true });
    sync(a, b);
    await converged(a, b);
    expect(b.editor.findMatches('XA2')).toHaveLength(1);
  } finally {
    a.destroy();
    b.destroy();
  }
});
