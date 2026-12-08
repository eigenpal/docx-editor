/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// Two collaborating editors with a footer (`w:ftr`, CT_HdrFtr, ECMA-376 Part 1, 17.10.3), a
// body text box (`w:txbxContent`, CT_TxbxContent, 20.4.2.38), and a footnote (`w:footnote`,
// CT_FtnEdn, 17.11.10). The box and the note each hold a REF field (`w:fldSimple`,
// CT_SimpleField, 17.16.19; REF, 17.16.5.51).
//
// - One participant updates the footer page field, leaves the footer, right-clicks the box
//   field directly, and updates it. With the box still open, a right-click on the note field
//   opens the note, and Update field writes it. The other participant types meanwhile. Two
//   undos take back the two updates in order, and both converge through reconnect and reopen.
// - A right-click that entered the box converges with a concurrent deletion of the box.
import { GlobalRegistrator } from '@happy-dom/global-registrator';
if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();
import { afterEach, expect, test } from 'bun:test';
import * as Y from 'yjs';
import { Awareness } from 'y-protocols/awareness';
import { createDocxEditor } from '@docx-editor.dev/core/editor';
import {
  canonicalOoxmlFingerprint,
  readOoxmlPackage,
  serializeOoxmlPart,
} from '@docx-editor.dev/core/store';
import { createDocumentCollaboration } from '../document-session.ts';
import { collaborationModule } from '../collaboration-module.ts';
import { zipDocument } from './document-peer-support.ts';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const WP = 'http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing';
const A = 'http://schemas.openxmlformats.org/drawingml/2006/main';
const WPS = 'http://schemas.microsoft.com/office/word/2010/wordprocessingShape';
const WML = 'application/vnd.openxmlformats-officedocument.wordprocessingml';

const run = (text: string) => `<w:r><w:t xml:space="preserve">${text}</w:t></w:r>`;
const para = (inner: string) => `<w:p>${inner}</w:p>`;
const ref = (cached: string) => `<w:fldSimple w:instr=" REF Target ">${run(cached)}</w:fldSimple>`;
const page =
  '<w:r><w:fldChar w:fldCharType="begin"/></w:r>' +
  '<w:r><w:instrText xml:space="preserve"> PAGE </w:instrText></w:r>' +
  '<w:r><w:fldChar w:fldCharType="separate"/></w:r>' +
  run('9') +
  '<w:r><w:fldChar w:fldCharType="end"/></w:r>';
const textBox =
  `<w:r><w:drawing xmlns:wp="${WP}" xmlns:a="${A}" xmlns:wps="${WPS}">` +
  '<wp:inline distT="0" distB="0" distL="0" distR="0"><wp:extent cx="4114800" cy="457200"/>' +
  '<wp:docPr id="504" name="Text Box 504"/>' +
  `<a:graphic><a:graphicData uri="${WPS}"><wps:wsp><wps:cNvSpPr txBox="1"/>` +
  '<wps:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="4114800" cy="457200"/></a:xfrm>' +
  '<a:prstGeom prst="rect"><a:avLst/></a:prstGeom></wps:spPr>' +
  `<wps:txbx><w:txbxContent>${para(run('Box: ') + ref('OLD BOX'))}</w:txbxContent></wps:txbx>` +
  '<wps:bodyPr/></wps:wsp></a:graphicData></a:graphic></wp:inline></w:drawing></w:r>';

const fixture = zipDocument(
  para(`<w:bookmarkStart w:id="1" w:name="Target"/>${run('New name')}<w:bookmarkEnd w:id="1"/>`) +
    para(textBox) +
    para(
      run('Body words') +
        '<w:r><w:rPr><w:vertAlign w:val="superscript"/></w:rPr><w:footnoteReference w:id="1"/></w:r>'
    ) +
    '<w:sectPr><w:footerReference w:type="default" r:id="rIdF"/></w:sectPr>',
  {
    overrides:
      `<Override PartName="/word/footer1.xml" ContentType="${WML}.footer+xml"/>` +
      `<Override PartName="/word/footnotes.xml" ContentType="${WML}.footnotes+xml"/>`,
    documentRels:
      `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">` +
      `<Relationship Id="rIdF" Type="${R}/footer" Target="footer1.xml"/>` +
      `<Relationship Id="rIdFn" Type="${R}/footnotes" Target="footnotes.xml"/></Relationships>`,
    extraXml: {
      'word/footer1.xml': `<w:ftr xmlns:w="${W}">${para(run('Page ') + page)}</w:ftr>`,
      'word/footnotes.xml':
        `<w:footnotes xmlns:w="${W}">` +
        `<w:footnote w:type="separator" w:id="-1"><w:p><w:r><w:separator/></w:r></w:p></w:footnote>` +
        `<w:footnote w:type="continuationSeparator" w:id="0"><w:p><w:r><w:continuationSeparator/></w:r></w:p></w:footnote>` +
        `<w:footnote w:id="1"><w:p><w:r><w:footnoteRef/><w:t xml:space="preserve"> Note: </w:t></w:r>` +
        `${ref('OLD NOTE')}</w:p></w:footnote></w:footnotes>`,
    },
  }
);

const opened: (() => void)[] = [];
afterEach(() => {
  for (const destroy of opened.splice(0)) destroy();
});

async function peer(name: string, host?: { ydoc: Y.Doc }, bytes: Uint8Array = fixture) {
  const ydoc = new Y.Doc();
  const awareness = new Awareness(ydoc);
  if (host) Y.applyUpdate(ydoc, Y.encodeStateAsUpdate(host.ydoc));
  const room = await createDocumentCollaboration({
    ydoc,
    awareness,
    documentId: 'textbox-field-press',
    identity: { actorId: name, name },
    bootstrap: host ? { kind: 'join' } : { kind: 'create', document: bytes },
  });
  const container = document.createElement('div');
  document.body.append(container);
  const editor = createDocxEditor({
    container,
    document: room.document,
    modules: [collaborationModule({ session: room.session })],
    author: name,
  });
  const destroy = () => {
    editor.destroy();
    container.remove();
    room.destroy();
    awareness.destroy();
    ydoc.destroy();
  };
  opened.push(destroy);
  return { ydoc, editor, container, destroy };
}
type Peer = Awaited<ReturnType<typeof peer>>;

function sync(a: Peer, b: Peer) {
  Y.applyUpdate(b.ydoc, Y.encodeStateAsUpdate(a.ydoc, Y.encodeStateVector(b.ydoc)), 'relay');
  Y.applyUpdate(a.ydoc, Y.encodeStateAsUpdate(b.ydoc, Y.encodeStateVector(a.ydoc)), 'relay');
}

async function converged(a: Peer, b: Peer): Promise<Record<string, string>> {
  const parts = async (peer: Peer) => {
    const loaded = readOoxmlPackage(new Uint8Array(await peer.editor.save()));
    if (!loaded.ok) throw new Error(loaded.reason);
    const names = ['/word/document.xml', '/word/footer1.xml', '/word/footnotes.xml'];
    const read = (name: string) => loaded.package.parts.get(name)!;
    return {
      fingerprints: names.map((name) => canonicalOoxmlFingerprint(read(name))),
      xml: Object.fromEntries(names.map((name) => [name, serializeOoxmlPart(read(name))])),
    };
  };
  const [left, right] = [await parts(a), await parts(b)];
  expect(left.fingerprints).toEqual(right.fingerprints);
  return left.xml;
}

const boxOf = (xml: Record<string, string>) =>
  /<w:txbxContent>.*<\/w:txbxContent>/.exec(xml['/word/document.xml']!)?.[0] ?? '';

/** A right-click at a sheet point on `target`: the press, then its `contextmenu`. */
function rightClick(peer: Peer, target: Element, sheet: { x: number; y: number }): void {
  // happy-dom has no layout: the pages layer sits at the client origin.
  const scale = peer.editor.getZoom() * (96 / 72);
  const point = { clientX: sheet.x * scale, clientY: sheet.y * scale };
  target.dispatchEvent(
    new PointerEvent('pointerdown', {
      bubbles: true,
      cancelable: true,
      button: 2,
      buttons: 2,
      pointerId: 1,
      pointerType: 'mouse',
      ...point,
    })
  );
  target.dispatchEvent(
    new MouseEvent('contextmenu', { bubbles: true, cancelable: true, button: 2, ...point })
  );
}

/** Right-click the REF field of the box, on the painted box. */
function rightClickBoxField(peer: Peer): void {
  const box = peer.container.querySelector<HTMLElement>('.docx-drawing-textbox')!;
  const surface = peer.editor.surface!;
  const pageRecord = surface.layout().pages[0]!;
  const drawing = [...(pageRecord.fragments ?? [])]
    .flatMap((block) => (block.kind === 'paragraph' ? block.lines : []))
    .flatMap((line) => line.drawings ?? [])
    .find((candidate) => candidate.drawingNodeId === box.dataset.drawingNodeId)!;
  const story = drawing.textboxStory!;
  const line = story.fragments.flatMap((block) =>
    block.kind === 'paragraph' ? block.lines : []
  )[0]!;
  const span = line.spans.find((candidate) => candidate.fieldAtom)!;
  rightClick(peer, box, {
    x:
      pageRecord.contentBox.x + drawing.x + story.contentOffset.x + span.box.x + span.box.width / 2,
    y:
      pageRecord.contentBox.y +
      drawing.y +
      story.contentOffset.y +
      line.box.y +
      line.box.height / 2,
  });
}

/** Right-click the REF field of the footnote, on the painted note. */
function rightClickNoteField(peer: Peer): void {
  for (const pageRecord of peer.editor.surface!.layout().pages) {
    const note = pageRecord.footnotes?.notes.find((entry) => entry.scopeId === 'footnote:1');
    if (!note) continue;
    const line = note.fragments.flatMap((block) =>
      block.kind === 'paragraph' ? block.lines : []
    )[0]!;
    const span = line.spans.find((candidate) => candidate.fieldAtom)!;
    const target = peer.container.querySelector(
      '[data-docx-note-scope="footnote:1"]:not([data-docx-note-ref])'
    )!;
    rightClick(peer, target, {
      x: note.box.x + span.box.x + span.box.width / 2,
      y: note.box.y + line.box.y + line.box.height / 2,
    });
    return;
  }
  throw new Error('footnote 1 is not painted');
}

const updateAtSelection = (peer: Peer) =>
  peer.editor.exec({ type: 'updateFields', scope: 'selection' }).ok;

test('footer, then box, then note by right-click: two updates converge and undo in order', async () => {
  const a = await peer('Alice');
  const b = await peer('Bob', a);
  const surface = a.editor.surface!;

  // The footer page field updates and writes nothing; Escape leaves the footer.
  expect(surface.enterHeaderFooter({ rId: 'rIdF', pageIndex: 0 })).toBe(true);
  const footer = surface.state().selection.head.paragraphId;
  surface.setSelection({
    anchor: { paragraphId: footer, offset: 5 },
    head: { paragraphId: footer, offset: 5 },
  });
  expect(updateAtSelection(a)).toBe(true);
  surface.exitHeaderFooter();
  expect(a.editor.getActiveScope()).toEqual({ kind: 'body' });

  // A right-click directly on the field of the closed box enters it at the field.
  rightClickBoxField(a);
  expect(a.editor.getActiveScope()).toMatchObject({ kind: 'frame' });
  expect(a.editor.snapshot().fieldUpdate?.atSelection).toBe(true);
  expect(updateAtSelection(a)).toBe(true);
  const ids = b.editor.surface!.session.paragraphIds();
  const end = { paragraphId: ids[2]!, offset: 'Body words'.length };
  b.editor.surface!.setSelection({ anchor: end, head: end });
  b.editor.surface!.type(' Bob');
  sync(a, b);

  // With the box still open, a right-click on the note field opens the note at the field.
  rightClickNoteField(a);
  expect(a.editor.getActiveScope()).toEqual({ kind: 'note', id: 'footnote:1' });
  expect(a.editor.snapshot().fieldUpdate?.atSelection).toBe(true);
  expect(updateAtSelection(a)).toBe(true);
  sync(a, b);
  const updated = await converged(a, b);
  expect(boxOf(updated)).toContain('New name');
  expect(updated['/word/footnotes.xml']).toContain('New name');
  expect(updated['/word/footnotes.xml']).not.toContain('OLD NOTE');
  expect(updated['/word/footer1.xml']).toContain('>9<');
  expect(updated['/word/document.xml']).toContain('Body words Bob');

  // The first undo takes back the note update, the second the box update. Bob's words stay.
  expect(a.editor.exec({ type: 'undo' }).ok).toBe(true);
  sync(a, b);
  const noteUndone = await converged(a, b);
  expect(noteUndone['/word/footnotes.xml']).toContain('OLD NOTE');
  expect(boxOf(noteUndone)).toContain('New name');
  expect(a.editor.exec({ type: 'undo' }).ok).toBe(true);
  sync(a, b);
  const boxUndone = await converged(a, b);
  expect(boxOf(boxUndone)).toContain('OLD BOX');
  expect(boxUndone['/word/document.xml']).toContain('Body words Bob');

  // Redo, reconnect from stored state, and reopen from a save.
  expect(a.editor.exec({ type: 'redo' }).ok).toBe(true);
  sync(a, b);
  const redone = await converged(a, b);
  expect(boxOf(redone)).toContain('New name');
  const stored = new Y.Doc();
  Y.applyUpdate(stored, Y.encodeStateAsUpdate(b.ydoc));
  b.destroy();
  opened.splice(opened.indexOf(b.destroy), 1);
  const back = await peer('Bob', { ydoc: stored });
  stored.destroy();
  expect(await converged(a, back)).toEqual(redone);
  const reopened = await peer('Carol', undefined, new Uint8Array(await a.editor.save()));
  expect(await converged(a, reopened)).toEqual(redone);
});

test('a right-click that entered the box converges with a concurrent deletion of the box', async () => {
  const a = await peer('Alice');
  const b = await peer('Bob', a);
  rightClickBoxField(a);
  expect(a.editor.getActiveScope()).toMatchObject({ kind: 'frame' });
  const ids = b.editor.surface!.session.paragraphIds();
  b.editor.surface!.setSelection({
    anchor: { paragraphId: ids[1]!, offset: 0 },
    head: { paragraphId: ids[2]!, offset: 0 },
  });
  expect(b.editor.exec({ type: 'deleteText' }).ok).toBe(true);
  sync(a, b);
  // The box is gone, so its editing ends at the next paint and nothing is left to update.
  await new Promise((resolve) => setTimeout(resolve, 50));
  expect(a.editor.getActiveScope()).toEqual({ kind: 'body' });
  expect(updateAtSelection(a)).toBe(false);
  const after = await converged(a, b);
  expect(after['/word/document.xml']).not.toContain('OLD BOX');
  expect(after['/word/document.xml']).toContain('Body words');
});
