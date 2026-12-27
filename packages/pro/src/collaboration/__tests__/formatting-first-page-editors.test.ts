/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// The toolbar can start its paragraph read at the page that opens the caret's paragraph. Each new
// layout must answer as a read from the first page does, while another participant moves pages,
// changes a table column, joins paragraphs, and undoes those edits.
import { afterEach, expect, test } from 'bun:test';
import { GlobalRegistrator } from '@happy-dom/global-registrator';
import { createDocxEditor } from '@docx-editor.dev/core/editor';
import type { SemanticLayout } from '@docx-editor.dev/core/layout';
import { reviewModule } from '../../index.ts';
import { collaborationModule } from '../collaboration-module.ts';
import { formattingAt } from '../../../../core/src/editor/surface-formatting.ts';
import { paragraphFormattingEntry } from '../../../../core/src/editor/surface-formatting-index.ts';
import { pageNamedParagraphs } from '../../../../core/src/layout/story-fragments.ts';
import { createPeerHarness, zipDocument, R, REL, W } from './document-peer-support.ts';
import { packageFingerprint, saveReopenDigest } from './document-support.ts';

if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();
const harness = createPeerHarness('formatting-first-page-room', { offlineEditing: true });
type Editor = ReturnType<typeof createDocxEditor>;
const editors: Editor[] = [];
afterEach(() => {
  for (const editor of editors.splice(0)) editor.destroy();
  harness.cleanup();
});

// w:jc (CT_Jc, ECMA-376 Part 1 §17.3.1.13) tells the paragraphs apart in the toolbar.
const p = (text: string, jc: string, properties = '') =>
  `<w:p><w:pPr>${properties}<w:jc w:val="${jc}"/></w:pPr>` +
  `${text ? `<w:r><w:t xml:space="preserve">${text}</w:t></w:r>` : ''}</w:p>`;
const row = (left: string, right: string, header = '') =>
  `<w:tr>${header}<w:tc>${p(left, 'center')}</w:tc><w:tc>${p(right, 'right')}</w:tc></w:tr>`;
const note =
  '<w:p><w:pPr><w:jc w:val="both"/></w:pPr><w:r><w:t>Body with a note</w:t></w:r>' +
  '<w:r><w:footnoteReference w:id="1"/></w:r></w:p>';
const BODY =
  Array.from({ length: 6 }, (_, page) =>
    [
      p(`Opening ${page}`, 'left', page ? '<w:pageBreakBefore/>' : ''),
      p(`Middle ${page}`, 'center'),
      p('', 'right'),
    ].join('')
  ).join('') +
  // An automatic width table (w:tblLayout is absent, ECMA-376 Part 1 §17.4.52) with a header row.
  '<w:tbl><w:tblPr/><w:tblGrid><w:gridCol w:w="2000"/><w:gridCol w:w="2000"/></w:tblGrid>' +
  row('Head', 'Head', '<w:trPr><w:tblHeader/></w:trPr>') +
  Array.from({ length: 60 }, (_, at) => row(`Cell ${at}`, 'word '.repeat(9))).join('') +
  '</w:tbl>' +
  note +
  p('Above the join', 'center') +
  p('Below the join', 'right') +
  p('', 'center') +
  `<w:sectPr><w:headerReference w:type="default" r:id="rId1"/></w:sectPr>`;
const part = (name: string, content: string) => `<w:${name} xmlns:w="${W}">${content}</w:${name}>`;
const type = 'application/vnd.openxmlformats-officedocument.wordprocessingml.';
const DOCUMENT = zipDocument(BODY, {
  overrides:
    `<Override PartName="/word/header1.xml" ContentType="${type}header+xml"/>` +
    `<Override PartName="/word/footnotes.xml" ContentType="${type}footnotes+xml"/>`,
  documentRels:
    `<Relationships xmlns="${REL}"><Relationship Id="rId1" Type="${R}/header" Target="header1.xml"/>` +
    `<Relationship Id="rId2" Type="${R}/footnotes" Target="footnotes.xml"/></Relationships>`,
  extraXml: {
    'word/header1.xml': part('hdr', p('Page header', 'right')),
    'word/footnotes.xml': part(
      'footnotes',
      `<w:footnote w:id="1">${p('Note text', 'center')}</w:footnote>`
    ),
  },
});

const toolbar = (layout: SemanticLayout, paragraphId: string) => {
  const caret = { paragraphId, offset: 0 };
  return formattingAt(layout, { anchor: caret, head: caret }, undefined, undefined, null, [
    paragraphId,
  ]);
};

/** Compare the caret in every paragraph of every story with a read from the first page. */
function check(editor: Editor): void {
  const layout = editor.surface!.layout();
  const ids = [...new Set(layout.pages.flatMap((page) => [...pageNamedParagraphs(page)]))];
  expect(ids.length).toBeGreaterThan(100);
  // Few reads keep the one-paragraph path. Start with the later pages, then go back.
  const some = ids.filter((_, at) => at % 9 === 0 || at > ids.length - 8).reverse();
  for (const order of [some, ids]) {
    const live = { ...layout };
    for (const id of order) {
      const scanned = { ...layout };
      paragraphFormattingEntry(scanned, id);
      const expected = toolbar(scanned, id);
      expect(expected.alignment).not.toBeNull();
      expect(toolbar(live, id)).toEqual(expected);
      expect(paragraphFormattingEntry(live, id)!.fragment).toBe(
        paragraphFormattingEntry(scanned, id)!.fragment
      );
    }
  }
}

test('toolbar formatting follows remote page, table, and join changes', async () => {
  const peers = await harness.pair(DOCUMENT);
  const [alice, bob] = [peers.alice, peers.bob].map((peer, at) => {
    peer.detach();
    const editor = createDocxEditor({
      container: document.createElement('div'),
      document: peer.room.document,
      author: at ? 'Bob' : 'Alice',
      fonts: [],
      modules: [reviewModule(), collaborationModule({ session: peer.room.session })],
    });
    editors.push(editor);
    return editor;
  }) as [Editor, Editor];
  const seen: (string | null | undefined)[] = [];
  bob.on('selectionChange', () => seen.push(bob.snapshot().formatting?.alignment));
  const converged = () => {
    peers.alice.room.session.flushPendingJournals();
    peers.bob.room.session.flushPendingJournals();
    const [a, b] = [alice, bob].map((editor) => editor.surface!.session.currentPackage());
    expect(packageFingerprint(a!)).toBe(packageFingerprint(b!));
    expect(saveReopenDigest(a!)).toEqual(saveReopenDigest(b!));
    check(alice);
    check(bob);
  };
  const ids = alice.surface!.session.paragraphIds();
  const [middle, empty, cell, above, below, end] = [1, 17, 20, -4, -3, -2].map((at) =>
    ids.at(at < 0 ? at + 1 : at)
  ) as string[];
  const place = (editor: Editor, paragraphId: string, offset = 0) => {
    const position = { paragraphId, offset };
    editor.surface!.setSelection({ anchor: position, head: position });
  };
  const moves = () => {
    seen.length = 0;
    for (const id of [end!, middle!, below!, cell!, empty!, above!]) place(bob, id);
    return seen;
  };
  check(bob);
  const start = [...moves()];
  expect(start).toEqual(['center', 'center', 'right', 'center', 'right', 'center']);

  // Alice adds a page and widens a column while Bob types on the last page without a connection.
  peers.pause();
  place(alice, middle!, 2);
  alice.surface!.insertPageBreak();
  place(alice, cell!, 1);
  alice.surface!.type('Wider-word-without-a-break');
  place(bob, below!, 3);
  bob.surface!.type('Typed ');
  peers.resume();
  converged();
  expect(moves()).toEqual(start);
  expect(alice.exec({ type: 'undo' }).ok).toBe(true);
  converged();
  expect(alice.exec({ type: 'redo' }).ok).toBe(true);
  converged();

  // Alice joins two paragraphs with a tracked deletion of the mark between them.
  alice.surface!.setEditingMode('suggest');
  place(alice, below!);
  alice.surface!.deleteBackward();
  converged();
  for (const mode of ['proposed', 'original', 'all-markup'] as const) {
    bob.surface!.setRevisionDisplayMode(mode);
    check(bob);
    expect(moves()).toHaveLength(6);
  }
  expect(alice.exec({ type: 'undo' }).ok).toBe(true);
  converged();
  expect(moves()).toEqual(start);
}, 60_000);
