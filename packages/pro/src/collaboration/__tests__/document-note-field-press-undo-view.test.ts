/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// Two collaborating editors with a header (`w:hdr`, CT_HdrFtr, ECMA-376 Part 1, 17.10.4) and a
// footnote (`w:footnote`, CT_FtnEdn, 17.11.10) that holds a REF field (`w:fldSimple`,
// CT_SimpleField, 17.16.19; REF, 17.16.5.51).
//
// - A right-click on the field opens the note at the field, and Update field writes the shared
//   result while the other participant types in the same note. Both converge through undo,
//   redo, an offline edit, and save and reopen.
// - A header edit undone from the body leaves the reader's caret and view alone, and both
//   participants converge while the other one types in the header.
// - An undo in the open footnote keeps the note open and brings it back into view, while the
//   other participant deletes text in the same note.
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
const WML = 'application/vnd.openxmlformats-officedocument.wordprocessingml';
const NOTE_AT = 150;
const p = (text: string, extra = '') => `<w:p><w:r><w:t>${text}</w:t></w:r>${extra}</w:p>`;
const reference =
  '<w:r><w:rPr><w:vertAlign w:val="superscript"/></w:rPr><w:footnoteReference w:id="1"/></w:r>';

const fixture = zipDocument(
  `<w:p><w:bookmarkStart w:id="1" w:name="Target"/><w:r><w:t>New name</w:t></w:r><w:bookmarkEnd w:id="1"/></w:p>` +
    Array.from({ length: 240 }, (_, index) =>
      p(`paragraph ${index}`, index === NOTE_AT ? reference : '')
    ).join('') +
    `<w:sectPr><w:headerReference w:type="default" r:id="rIdH"/></w:sectPr>`,
  {
    overrides:
      `<Override PartName="/word/header1.xml" ContentType="${WML}.header+xml"/>` +
      `<Override PartName="/word/footnotes.xml" ContentType="${WML}.footnotes+xml"/>`,
    documentRels:
      `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">` +
      `<Relationship Id="rIdH" Type="${R}/header" Target="header1.xml"/>` +
      `<Relationship Id="rIdFn" Type="${R}/footnotes" Target="footnotes.xml"/></Relationships>`,
    extraXml: {
      'word/header1.xml': `<w:hdr xmlns:w="${W}" xmlns:r="${R}">${p('Header cell B')}</w:hdr>`,
      'word/footnotes.xml':
        `<w:footnotes xmlns:w="${W}">` +
        `<w:footnote w:type="separator" w:id="-1"><w:p><w:r><w:separator/></w:r></w:p></w:footnote>` +
        `<w:footnote w:type="continuationSeparator" w:id="0"><w:p><w:r><w:continuationSeparator/></w:r></w:p></w:footnote>` +
        `<w:footnote w:id="1"><w:p><w:r><w:footnoteRef/><w:t xml:space="preserve"> Name: </w:t></w:r>` +
        `<w:fldSimple w:instr=" REF Target "><w:r><w:t>OLD NAME</w:t></w:r></w:fldSimple>` +
        `<w:r><w:t xml:space="preserve"> end.</w:t></w:r></w:p></w:footnote></w:footnotes>`,
    },
  }
);

const opened: (() => void)[] = [];
afterEach(() => {
  for (const destroy of opened.splice(0)) destroy();
});

/** A participant whose editor sits in a scroll container with stated geometry. */
async function peer(name: string, host?: { ydoc: Y.Doc }) {
  const ydoc = new Y.Doc();
  const awareness = new Awareness(ydoc);
  if (host) Y.applyUpdate(ydoc, Y.encodeStateAsUpdate(host.ydoc));
  const room = await createDocumentCollaboration({
    ydoc,
    awareness,
    documentId: 'note-field-press-undo-view',
    identity: { actorId: name, name },
    bootstrap: host ? { kind: 'join' } : { kind: 'create', document: fixture },
  });
  const scroller = document.createElement('div');
  scroller.className = 'docx-editor__scroll-container';
  const container = document.createElement('div');
  scroller.append(container);
  document.body.append(scroller);
  Object.defineProperty(scroller, 'clientHeight', { value: 600, configurable: true });
  Object.defineProperty(scroller, 'scrollHeight', { value: 1_000_000, configurable: true });
  let scrollTop = 0;
  Object.defineProperty(scroller, 'scrollTop', {
    get: () => scrollTop,
    set: (next: number) => {
      scrollTop = next;
    },
    configurable: true,
  });
  scroller.scrollTo = ((options: ScrollToOptions) => {
    scrollTop = options.top ?? 0;
  }) as HTMLElement['scrollTo'];
  const editor = createDocxEditor({
    container,
    document: room.document,
    modules: [collaborationModule({ session: room.session })],
    author: name,
  });
  const destroy = () => {
    editor.destroy();
    scroller.remove();
    room.destroy();
    awareness.destroy();
    ydoc.destroy();
  };
  opened.push(destroy);
  return { ydoc, editor, container, scroller };
}
type Peer = Awaited<ReturnType<typeof peer>>;

function sync(a: Peer, b: Peer) {
  Y.applyUpdate(b.ydoc, Y.encodeStateAsUpdate(a.ydoc, Y.encodeStateVector(b.ydoc)), 'relay');
  Y.applyUpdate(a.ydoc, Y.encodeStateAsUpdate(b.ydoc, Y.encodeStateVector(a.ydoc)), 'relay');
}

/** Both participants save the same parts, and the saved file reopens to the same parts. */
async function converged(a: Peer, b: Peer): Promise<Record<string, string>> {
  const parts = async (peer: Peer) => {
    const loaded = readOoxmlPackage(new Uint8Array(await peer.editor.save()));
    if (!loaded.ok) throw new Error(loaded.reason);
    const read = (name: string) => loaded.package.parts.get(name)!;
    const names = ['/word/document.xml', '/word/header1.xml', '/word/footnotes.xml'];
    return {
      fingerprints: names.map((name) => canonicalOoxmlFingerprint(read(name))),
      xml: Object.fromEntries(names.map((name) => [name, serializeOoxmlPart(read(name))])),
    };
  };
  const [left, right] = [await parts(a), await parts(b)];
  expect(left.fingerprints).toEqual(right.fingerprints);
  return left.xml;
}

const footnotes = (peer: Peer) =>
  peer.editor.surface!.session.storyText({ kind: 'notesPart', noteKind: 'footnote' });
const header = (peer: Peer) =>
  peer.editor.surface!.session.storyText({ kind: 'headerFooter', rId: 'rIdH' });

function noteRecord(peer: Peer) {
  for (const page of peer.editor.surface!.layout().pages) {
    const note = page.footnotes?.notes.find((entry) => entry.scopeId === 'footnote:1');
    if (note) return { page, note };
  }
  throw new Error('footnote 1 is not painted');
}

/** A right-click on the REF field of the footnote: the press, then its `contextmenu`. */
function rightClickField(peer: Peer): void {
  const { note } = noteRecord(peer);
  const line = note.fragments.flatMap((block) =>
    block.kind === 'paragraph' ? block.lines : []
  )[0]!;
  const span = line.spans.find((candidate) => candidate.fieldAtom)!;
  // happy-dom has no layout: the pages layer sits at the client origin.
  const scale = peer.editor.getZoom() * (96 / 72);
  const point = {
    clientX: (note.box.x + span.box.x + span.box.width / 2) * scale,
    clientY: (note.box.y + line.box.y + line.box.height / 2) * scale,
  };
  // The engine reads the press from layout, so the pages layer takes it even when the note's
  // page is not built.
  const target = peer.container.querySelector<HTMLElement>('.docx-pages')!;
  target.dispatchEvent(
    new PointerEvent('pointerdown', {
      bubbles: true,
      cancelable: true,
      button: 2,
      buttons: 2,
      pointerId: 1,
      ...point,
    })
  );
  target.dispatchEvent(
    new MouseEvent('contextmenu', { bubbles: true, cancelable: true, ...point })
  );
}

test('Update field from a right-click in a footnote converges with typing in the same note', async () => {
  const a = await peer('Alice');
  const b = await peer('Bob', a);
  expect(b.editor.surface!.enterNote('footnote:1')).toBe(true);
  b.editor.surface!.navigate('lineEnd');

  rightClickField(a);
  expect(a.editor.getActiveScope()).toEqual({ kind: 'note', id: 'footnote:1' });
  expect(a.editor.snapshot().fieldUpdate?.atSelection).toBe(true);
  expect(a.editor.exec({ type: 'updateFields', scope: 'selection' }).ok).toBe(true);
  b.editor.surface!.type(' Bob');
  sync(a, b);
  let saved = await converged(a, b);
  expect(saved['/word/footnotes.xml']).toContain('New name');
  expect(saved['/word/footnotes.xml']).not.toContain('OLD NAME');
  expect(footnotes(b)).toContain('end. Bob');

  expect(a.editor.exec({ type: 'undo' }).ok).toBe(true);
  sync(a, b);
  saved = await converged(a, b);
  expect(saved['/word/footnotes.xml']).toContain('OLD NAME');
  expect(footnotes(a)).toContain('end. Bob');

  // Offline: Bob edits while the room does not relay, then the room reconnects.
  expect(a.editor.exec({ type: 'redo' }).ok).toBe(true);
  b.editor.surface!.type('!');
  sync(a, b);
  saved = await converged(a, b);
  expect(saved['/word/footnotes.xml']).toContain('New name');
  expect(footnotes(a)).toContain('end. Bob!');
});

test('a header edit undone from the body keeps the caret and the view while a peer types', async () => {
  const a = await peer('Alice');
  const b = await peer('Bob', a);
  const surface = a.editor.surface!;
  const caret = { paragraphId: surface.session.paragraphIds()[NOTE_AT]!, offset: 3 };
  surface.setSelection({ anchor: caret, head: caret });
  a.editor.focus();
  expect(surface.enterHeaderFooter({ rId: 'rIdH', pageIndex: noteRecord(a).page.index })).toBe(
    true
  );
  surface.navigate('lineEnd');
  surface.type('h');
  surface.exitHeaderFooter();
  sync(a, b);
  expect(b.editor.surface!.enterHeaderFooter({ rId: 'rIdH' })).toBe(true);
  b.editor.surface!.navigate('lineStart');
  b.editor.surface!.type('X');
  a.scroller.scrollTop = 20_000;
  const before = surface.state().selection;

  surface.undo();
  sync(a, b);

  expect(header(a)).toBe('XHeader cell B');
  expect(header(b)).toBe('XHeader cell B');
  expect(a.editor.getActiveScope()).toEqual({ kind: 'body' });
  expect(surface.state().selection).toEqual(before);
  expect(a.scroller.scrollTop).toBe(20_000);
  await converged(a, b);
});

test('an undo in a footnote reveals the note while a peer deletes in it', async () => {
  const a = await peer('Alice');
  const b = await peer('Bob', a);
  const surface = a.editor.surface!;
  expect(surface.enterNote('footnote:1')).toBe(true);
  a.editor.focus();
  surface.navigate('lineEnd');
  surface.type('n');
  sync(a, b);
  // Bob deletes the first word of the note while Alice's edit waits for its undo.
  expect(b.editor.surface!.enterNote('footnote:1')).toBe(true);
  b.editor.surface!.navigate('lineStart');
  for (let step = 0; step < 7; step += 1) b.editor.surface!.navigate('right', true);
  b.editor.surface!.deleteBackward();
  sync(a, b);
  const note = Math.round(noteRecord(a).note.box.y * a.editor.getZoom() * (96 / 72));
  a.scroller.scrollTop = Math.max(0, note - 1600);

  surface.undo();
  sync(a, b);

  expect(footnotes(a)).not.toContain('end.n');
  expect(footnotes(a)).toBe(footnotes(b));
  expect(a.editor.getActiveScope()).toEqual({ kind: 'note', id: 'footnote:1' });
  const top = Math.round(noteRecord(a).note.box.y * a.editor.getZoom() * (96 / 72));
  expect(top).toBeGreaterThanOrEqual(a.scroller.scrollTop);
  expect(top).toBeLessThan(a.scroller.scrollTop + 600);
  await converged(a, b);
});
