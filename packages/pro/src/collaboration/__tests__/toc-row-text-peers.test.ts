/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// Rows a refresh writes from their headings (TOC field; ECMA-376 Part 1, 17.16.5.68) reach the
// other participant whole, and survive a concurrent heading edit, undo, redo, and a save.
import { afterEach, expect, test } from 'bun:test';
import { createDocxEditor, type DocxEditorInstance } from '@docx-editor.dev/core/editor';
import { detectBodyTocs } from '@docx-editor.dev/core/store';
import { collaborationModule } from '../collaboration-module.ts';
import {
  createPeerHarness,
  nodeText,
  W,
  walk,
  zipDocument,
  type Peer,
} from './document-peer-support.ts';

const STYLES = {
  overrides:
    '<Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/>',
  documentRels:
    '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
    '<Relationship Id="rId9" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>' +
    '</Relationships>',
  extraXml: {
    'word/styles.xml':
      `<w:styles xmlns:w="${W}"><w:style w:type="paragraph" w:styleId="Heading1">` +
      '<w:name w:val="heading 1"/></w:style></w:styles>',
  },
};
const run = (text: string) => `<w:r><w:t xml:space="preserve">${text}</w:t></w:r>`;
const body = (heading: string) =>
  '<w:p><w:r><w:fldChar w:fldCharType="begin"/><w:instrText> TOC \\o "1-1" \\h </w:instrText>' +
  `<w:fldChar w:fldCharType="separate"/></w:r>${run('Cached entry')}</w:p>` +
  '<w:p><w:r><w:fldChar w:fldCharType="end"/></w:r></w:p>' +
  `<w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr>${heading}</w:p>` +
  `<w:p>${run('Text')}</w:p>`;

const harness = createPeerHarness('toc-row-text');
const opened: { editor: DocxEditorInstance; container: HTMLElement }[] = [];
afterEach(() => {
  for (const view of opened.splice(0)) {
    view.editor.destroy();
    view.container.remove();
  }
  harness.cleanup();
});

function open(peer?: Peer, saved?: Uint8Array): DocxEditorInstance {
  peer?.detach();
  const container = document.createElement('div');
  document.body.append(container);
  const editor = createDocxEditor({
    container,
    document: peer?.room.document ?? saved!,
    ...(peer ? { modules: [collaborationModule({ session: peer.room.session })] } : {}),
  });
  opened.push({ editor, container });
  return editor;
}

async function until(check: () => boolean) {
  for (let attempt = 0; attempt < 300; attempt++) {
    if (check()) return;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error('The two participants did not converge');
}

/** The text of the table of contents' first row. */
function rowText(editor: DocxEditorInstance): string {
  const part = editor.surface!.session.part();
  const rowId = detectBodyTocs(part)[0]?.resultParagraphIds[0];
  let text = '';
  walk(part.root, (node) => {
    if (node.id === rowId) text = nodeText(node);
  });
  return text;
}

test('a long heading fills its row for both participants', async () => {
  const long = Array.from({ length: 150 }, (_, at) => `word${at}`).join(' ');
  const pair = await harness.pair(zipDocument(body(run(long)), STYLES));
  const alice = open(pair.alice);
  const bob = open(pair.bob);
  await until(() => !!alice.surface && !!bob.surface);
  const flush = () => {
    pair.alice.room.session.flushPendingJournals();
    pair.bob.room.session.flushPendingJournals();
  };
  const both = (check: (text: string) => boolean) => () =>
    [alice, bob].every((e) => check(rowText(e)));

  // Bob edits the end of the heading while Alice's refresh is on its way.
  pair.pause();
  expect(alice.exec({ type: 'refreshToc' })).toEqual({ ok: true, changed: true });
  const point = { paragraphId: harness.paragraphIdAt(pair.bob, 2), offset: long.length };
  bob.surface!.setSelection({ anchor: point, head: point });
  expect(bob.exec({ type: 'insertText', text: ' tail' }).ok).toBe(true);
  flush();
  pair.resume();
  await until(both((text) => text.includes(long)));
  await until(() =>
    [alice, bob].every((e) => e.surface!.session.bodyText().includes(`${long} tail`))
  );
  expect(rowText(bob)).toBe(rowText(alice));

  expect(alice.exec({ type: 'undo' }).ok).toBe(true);
  flush();
  await until(both((text) => text.includes('Cached entry')));
  expect(alice.exec({ type: 'redo' }).ok).toBe(true);
  flush();
  await until(both((text) => text.includes(long)));

  // The next refresh reads the edit, from either side.
  expect(bob.exec({ type: 'refreshToc' })).toEqual({ ok: true, changed: true });
  flush();
  await until(both((text) => text.includes(`${long} tail`)));

  const reopened = open(undefined, new Uint8Array(await alice.save()));
  await until(() => !!reopened.surface);
  expect(rowText(reopened)).toBe(rowText(bob));
});

test('a row keeps the direct formatting of its heading for both participants', async () => {
  const italic = '<w:r><w:rPr><w:i/></w:rPr><w:t>word</w:t></w:r>';
  const pair = await harness.pair(zipDocument(body(run('One ') + italic + run(' more')), STYLES));
  const alice = open(pair.alice);
  const bob = open(pair.bob);
  await until(() => !!alice.surface && !!bob.surface);
  const flush = () => {
    pair.alice.room.session.flushPendingJournals();
    pair.bob.room.session.flushPendingJournals();
  };
  /** The row's painted text, with italic stretches in asterisks. */
  const row = (editor: DocxEditorInstance) => {
    const rowId = detectBodyTocs(editor.surface!.session.part())[0]?.resultParagraphIds[0];
    return editor
      .surface!.layout()
      .pages.flatMap((page) => page.fragments)
      .flatMap((fragment) =>
        fragment.kind === 'paragraph' && fragment.paragraphId === rowId ? fragment.lines : []
      )
      .flatMap((line) => line.spans)
      .map((span) => (span.style.italic ? `*${span.text}*` : span.text))
      .join('');
  };
  const both = (check: (text: string) => boolean) => () => [alice, bob].every((e) => check(row(e)));

  // Bob adds to the italic word while Alice's refresh is on its way.
  pair.pause();
  expect(alice.exec({ type: 'refreshToc' })).toEqual({ ok: true, changed: true });
  const point = { paragraphId: harness.paragraphIdAt(pair.bob, 2), offset: 6 };
  bob.surface!.setSelection({ anchor: point, head: point });
  expect(bob.exec({ type: 'insertText', text: 'XX' }).ok).toBe(true);
  flush();
  pair.resume();
  await until(both((text) => text.startsWith('One *word* more')));
  await until(() =>
    [alice, bob].every((e) => e.surface!.session.bodyText().includes('One woXXrd more'))
  );

  expect(alice.exec({ type: 'undo' }).ok).toBe(true);
  flush();
  await until(both((text) => text.includes('Cached entry')));
  expect(alice.exec({ type: 'redo' }).ok).toBe(true);
  flush();
  await until(both((text) => text.startsWith('One *word* more')));

  expect(bob.exec({ type: 'refreshToc' })).toEqual({ ok: true, changed: true });
  flush();
  await until(both((text) => text.startsWith('One *woXXrd* more')));

  const reopened = open(undefined, new Uint8Array(await alice.save()));
  await until(() => !!reopened.surface);
  expect(row(reopened)).toBe(row(bob));
});
