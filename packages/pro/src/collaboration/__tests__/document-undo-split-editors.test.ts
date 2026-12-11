/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// Enter twice near the top of a long document, then undo twice, across two editors.
//
// Each Enter splits a paragraph (`w:p`, `CT_P`, ECMA-376 §17.3.1.22). The document has a
// continuous section break near the top (`w:type`, `CT_SectType`, §17.6.22, `ST_SectionMark`
// value `continuous`, §17.18.77). Each undo must stay an incremental materializer pass on
// both replicas, as each split does, so it costs the edit and not the document. After each
// step both editors show the layout of their saved document opened again, the documents
// converge, and the other participant's caret stays on its text.

import { afterAll, beforeAll, expect, setDefaultTimeout, test } from 'bun:test';
import { GlobalRegistrator } from '@happy-dom/global-registrator';
import * as Y from 'yjs';
import { Awareness } from 'y-protocols/awareness';
import { createDocxEditor } from '@docx-editor.dev/core/editor';
import { canonicalOoxmlFingerprint, readOoxmlPackage } from '@docx-editor.dev/core/store';
import { collaborationModule } from '../collaboration-module.ts';
import { createDocumentCollaboration } from '../document-session.ts';
import { materializedPassCounts } from '../document/materialize.ts';
import { zipDocument } from './document-peer-support.ts';

setDefaultTimeout(60_000);

let registeredDom = false;
beforeAll(() => {
  if (typeof document !== 'undefined') return;
  GlobalRegistrator.register();
  registeredDom = true;
});
afterAll(() => {
  if (registeredDom) GlobalRegistrator.unregister();
});

const sectPr = (type?: string) =>
  `<w:sectPr>${type ? `<w:type w:val="${type}"/>` : ''}` +
  '<w:pgSz w:w="4000" w:h="4000"/><w:pgMar w:top="400" w:right="400" w:bottom="400" ' +
  'w:left="400" w:header="200" w:footer="200" w:gutter="0"/></w:sectPr>';

/** Paragraph 5 ends a section; paragraph 15 ends a continuous one. */
const MARKS = new Map([
  [5, sectPr()],
  [15, sectPr('continuous')],
]);
const PARAGRAPHS = 120;
const plain = zipDocument(
  Array.from(
    { length: PARAGRAPHS },
    (_, index) =>
      `<w:p>${MARKS.has(index) ? `<w:pPr>${MARKS.get(index)}</w:pPr>` : ''}` +
      `<w:r><w:t>p${index}</w:t></w:r></w:p>`
  ).join('') + sectPr()
);
/**
 * The same document where each other paragraph has its own properties (`w:pPr`, `CT_PPr`,
 * §17.3.1.26) and run properties (`w:rPr`, `CT_RPr`, §17.3.2.28). A split copies the
 * paragraph properties into the new paragraph, so the undo also takes them out of it.
 */
const formatted = zipDocument(
  Array.from(
    { length: PARAGRAPHS },
    (_, index) =>
      `<w:p><w:pPr>${MARKS.get(index) ?? '<w:spacing w:after="120"/><w:jc w:val="both"/>'}</w:pPr>` +
      `<w:r><w:rPr><w:sz w:val="22"/></w:rPr><w:t>p${index}</w:t></w:r></w:p>`
  ).join('') + sectPr()
);

async function peer(name: string, fixture: Uint8Array, host?: { ydoc: Y.Doc }) {
  const ydoc = new Y.Doc();
  const awareness = new Awareness(ydoc);
  if (host) Y.applyUpdate(ydoc, Y.encodeStateAsUpdate(host.ydoc));
  const room = await createDocumentCollaboration({
    ydoc,
    awareness,
    documentId: 'undo-split-editors',
    identity: { actorId: name, name },
    bootstrap: host ? { kind: 'join' } : { kind: 'create', document: fixture },
    offlineEditing: true,
  });
  const container = document.createElement('div');
  document.body.append(container);
  const editor = createDocxEditor({
    container,
    document: room.document,
    author: name,
    modules: [collaborationModule({ session: room.session })],
  });
  editor.surface!.layout();
  return {
    ydoc,
    room,
    editor,
    surface: editor.surface!,
    close() {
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
  a.room.session.flushPendingJournals();
  b.room.session.flushPendingJournals();
  Y.applyUpdate(b.ydoc, Y.encodeStateAsUpdate(a.ydoc, Y.encodeStateVector(b.ydoc)), 'relay');
  Y.applyUpdate(a.ydoc, Y.encodeStateAsUpdate(b.ydoc, Y.encodeStateVector(a.ydoc)), 'relay');
  a.surface.layout();
  b.surface.layout();
}

async function fingerprint(peer: Peer): Promise<string> {
  const result = readOoxmlPackage(new Uint8Array(await peer.editor.save()));
  if (!result.ok) throw new Error(result.reason);
  return canonicalOoxmlFingerprint(result.package.parts.get(result.package.mainDocumentPart)!);
}

type Pages = ReturnType<Peer['surface']['layout']>['pages'];
const round = (value: number) => Math.round(value * 100) / 100;
/** What a reader sees of each page: its box, and each line's position and text. */
const shape = (pages: Pages) =>
  pages.map((page) => ({
    box: [page.box.x, page.box.y, page.box.width, page.box.height].map(round),
    lines: page.fragments.flatMap((fragment) =>
      fragment.kind === 'paragraph'
        ? fragment.lines.map((line) => [
            round(line.box.x),
            round(line.box.y),
            line.spans.map((span) => span.text).join(''),
          ])
        : []
    ),
  }));

/** The live layout of `peer` equals its saved document opened again outside any session. */
function expectFresh(peer: Peer): void {
  const container = document.createElement('div');
  document.body.append(container);
  const fresh = createDocxEditor({ container, document: peer.surface.save(), author: 'Reader' });
  try {
    expect(shape(peer.surface.layout().pages)).toEqual(shape(fresh.surface!.layout().pages));
  } finally {
    fresh.destroy();
    container.remove();
  }
}

const paragraphCount = (peer: Peer) => peer.surface.session.paragraphIds().length;

/** Bob's caret: the paragraph it is in, the text there, and its offset. */
function caretOf(peer: Peer) {
  const head = peer.surface.state().selection.head;
  const index = peer.surface.session.paragraphIds().indexOf(head.paragraphId);
  return { index, offset: head.offset };
}

test.each([
  ['plain paragraphs', plain],
  ['paragraphs with their own properties', formatted],
])('undo of two splits near the top stays incremental on both editors: %s', async (_, fixture) => {
  const a = await peer('Alice', fixture);
  const b = await peer('Bob', fixture, a);
  try {
    // Bob works further down the document.
    const bobs = b.surface.session.paragraphIds()[80]!;
    b.surface.setSelection({
      anchor: { paragraphId: bobs, offset: 2 },
      head: { paragraphId: bobs, offset: 2 },
    });

    const top = a.surface.session.paragraphIds()[2]!;
    a.surface.setSelection({
      anchor: { paragraphId: top, offset: 1 },
      head: { paragraphId: top, offset: 1 },
    });
    for (let press = 0; press < 2; press += 1) {
      expect(a.editor.exec({ type: 'splitParagraph' }).ok).toBe(true);
      (a.room.session as unknown as { undoManager: Y.UndoManager }).undoManager.stopCapturing();
      sync(a, b);
    }
    expect(paragraphCount(b)).toBe(PARAGRAPHS + 2);
    expect(caretOf(b)).toEqual({ index: 82, offset: 2 });
    expect(await fingerprint(b)).toBe(await fingerprint(a));

    for (const step of [1, 2]) {
      const full = materializedPassCounts().full;
      expect(a.editor.exec({ type: 'undo' }).ok).toBe(true);
      sync(a, b);
      // Neither the undoing editor nor the receiving one rebuilds the whole document.
      expect(materializedPassCounts().full - full).toBe(0);
      expect(paragraphCount(a)).toBe(PARAGRAPHS + 2 - step);
      expect(paragraphCount(b)).toBe(PARAGRAPHS + 2 - step);
      expect(caretOf(b)).toEqual({ index: 82 - step, offset: 2 });
      for (const each of [a, b]) expectFresh(each);
      expect(await fingerprint(b)).toBe(await fingerprint(a));
    }
    // The undo puts Alice's caret back where she pressed Enter.
    expect(a.surface.state().selection.head).toEqual({ paragraphId: top, offset: 1 });

    // Bob types at his caret, then Alice redoes one split.
    expect(b.editor.exec({ type: 'insertText', text: 'b' }).ok).toBe(true);
    expect(a.editor.exec({ type: 'redo' }).ok).toBe(true);
    sync(a, b);
    expect(paragraphCount(b)).toBe(PARAGRAPHS + 1);
    expect(caretOf(b)).toEqual({ index: 81, offset: 3 });
    for (const each of [a, b]) expectFresh(each);
    expect(await fingerprint(b)).toBe(await fingerprint(a));
  } finally {
    b.close();
    a.close();
  }
});
