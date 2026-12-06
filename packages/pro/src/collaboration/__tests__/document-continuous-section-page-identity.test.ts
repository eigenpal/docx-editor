/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// Page record identity with a continuous section (`w:type`, `CT_SectType`, ECMA-376 §17.6.22,
// `ST_SectionMark` value `continuous`, §17.18.77), across two collaborating editors.
//
// Page identity is local to each editor's layout. A remote edit that moves nothing must keep
// every untouched page record on the receiving peer, as a local edit does, so its page caches
// hit. After each step both peers show the layout of the saved document opened again, and
// the documents converge.

import { afterAll, beforeAll, expect, setDefaultTimeout, test } from 'bun:test';
import { GlobalRegistrator } from '@happy-dom/global-registrator';
import * as Y from 'yjs';
import { Awareness } from 'y-protocols/awareness';
import { createDocxEditor } from '@docx-editor.dev/core/editor';
import { canonicalOoxmlFingerprint, readOoxmlPackage } from '@docx-editor.dev/core/store';
import { collaborationModule } from '../collaboration-module.ts';
import { createDocumentCollaboration } from '../document-session.ts';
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

/** Section 0: 25 lines. Section 1, continuous: 60 lines. Section 2, next page: 30 lines. */
const MARKS = new Map([
  [24, sectPr()],
  [84, sectPr('continuous')],
]);
const PARAGRAPHS = 115;
const fixture = zipDocument(
  Array.from(
    { length: PARAGRAPHS },
    (_, index) =>
      `<w:p>${MARKS.has(index) ? `<w:pPr>${MARKS.get(index)}</w:pPr>` : ''}` +
      `<w:r><w:t>p${index}</w:t></w:r></w:p>`
  ).join('') + sectPr('nextPage')
);

async function peer(name: string, host?: { ydoc: Y.Doc }) {
  const ydoc = new Y.Doc();
  const awareness = new Awareness(ydoc);
  if (host) Y.applyUpdate(ydoc, Y.encodeStateAsUpdate(host.ydoc));
  const room = await createDocumentCollaboration({
    ydoc,
    awareness,
    documentId: 'continuous-section-page-identity',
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
    container,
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
/** What a reader sees of each page: its box, and each line's box and text. */
const shape = (pages: Pages) =>
  pages.map((page) => ({
    box: [page.box.x, page.box.y, page.box.width, page.box.height].map(round),
    pageNumber: page.pageFieldSource?.pageNumber,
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

/** Pages of `after` that are the same record as the page at the same index of `before`. */
const kept = (before: Pages, after: Pages) =>
  after.filter((page, index) => page === before[index]).length;

function typeAt(peer: Peer, index: number, text: string) {
  const paragraphId = peer.surface.session.paragraphIds()[index]!;
  const at = { paragraphId, offset: `p${index}`.length };
  peer.surface.setSelection({ anchor: at, head: at });
  expect(peer.editor.exec({ type: 'insertText', text }).ok).toBe(true);
}

function deleteFirstCharacter(peer: Peer, index: number) {
  const paragraphId = peer.surface.session.paragraphIds()[index]!;
  peer.surface.setSelection({
    anchor: { paragraphId, offset: 0 },
    head: { paragraphId, offset: 1 },
  });
  expect(peer.editor.exec({ type: 'deleteText' }).ok).toBe(true);
}

// The same bound as a local edit: the edited page, plus the page the incremental pass resumed
// from or the last page of the edited section.
const NEW_PAGES_PER_EDIT = 2;

test('remote edits keep untouched page records with a continuous section', async () => {
  const a = await peer('Alice');
  const b = await peer('Bob', a);
  try {
    expect(await fingerprint(b)).toBe(await fingerprint(a));
    const total = b.surface.layout().pages.length;
    expect(total).toBeGreaterThan(8);

    // One remote edit at a time: on the host sheet, on an overflow page of the continuous
    // section, and in the section after it.
    for (const index of [26, 60, 100]) {
      const before = b.surface.layout().pages;
      typeAt(a, index, 'x');
      sync(a, b);
      const after = b.surface.layout().pages;
      expect(after.length).toBe(total);
      expect(kept(before, after)).toBeGreaterThanOrEqual(total - NEW_PAGES_PER_EDIT);
      expectFresh(a);
      expectFresh(b);
      expect(await fingerprint(b)).toBe(await fingerprint(a));
    }

    // Concurrent edits on two pages, then undo and redo on one peer.
    let before = b.surface.layout().pages;
    typeAt(a, 3, 'y');
    typeAt(b, 70, 'z');
    sync(a, b);
    expect(kept(before, b.surface.layout().pages)).toBeGreaterThanOrEqual(
      total - 2 * NEW_PAGES_PER_EDIT
    );
    for (const each of [a, b]) expectFresh(each);
    expect(await fingerprint(b)).toBe(await fingerprint(a));

    for (const command of ['undo', 'redo'] as const) {
      before = b.surface.layout().pages;
      expect(a.editor.exec({ type: command }).ok).toBe(true);
      sync(a, b);
      expect(kept(before, b.surface.layout().pages)).toBeGreaterThanOrEqual(
        total - NEW_PAGES_PER_EDIT
      );
      for (const each of [a, b]) expectFresh(each);
      expect(await fingerprint(b)).toBe(await fingerprint(a));
    }

    // A deletion while the other peer types into the same paragraph.
    deleteFirstCharacter(b, 60);
    typeAt(a, 60, 'w');
    sync(a, b);
    for (const each of [a, b]) expectFresh(each);
    expect(await fingerprint(b)).toBe(await fingerprint(a));
  } finally {
    b.close();
    a.close();
  }
});
