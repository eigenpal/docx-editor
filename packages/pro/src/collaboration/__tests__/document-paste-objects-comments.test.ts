/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// A pasted comment (`w:comment`, CT_Comment, ECMA-376 Part 1 §17.13.4.2) with its reply, and a
// pasted diagram (`dgm:relIds`, CT_RelIds, §21.4.2.22) with its five parts, in two editors: both
// reach the peer, undo and redo follow, and two pastes at once share no comment id and no part.
import { afterEach, expect, test } from 'bun:test';
import * as Y from 'yjs';
import { Awareness } from 'y-protocols/awareness';
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate';
import { createDocxEditor } from '@docx-editor.dev/core/editor';
import {
  docx,
  selectCellRectangle,
} from '../../../../core/src/editor/__tests__/paginated-surface-fixtures.ts';
import { diagramDocx } from '../../../../core/src/store/__tests__/diagram-fixture.ts';
import { createDocumentCollaboration } from '../document-session.ts';
import { collaborationModule } from '../collaboration-module.ts';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const W14 = 'http://schemas.microsoft.com/office/word/2010/wordml';
const W15 = 'http://schemas.microsoft.com/office/word/2012/wordml';
const WML = 'application/vnd.openxmlformats-officedocument.wordprocessingml';

/** `Before`, the word `Remark` with a comment and its reply, a diagram, and `After`. */
function fixture(): Uint8Array {
  const files = unzipSync(diagramDocx());
  const edit = (name: string, from: string, to: string) => {
    files[name] = strToU8(strFromU8(files[name]!).replace(from, () => to));
  };
  const line = (inner: string) => `<w:p>${inner}</w:p>`;
  const text = (value: string) => `<w:r><w:t>${value}</w:t></w:r>`;
  const range = (mark: string) => [1, 2].map((id) => `<w:commentRange${mark} w:id="${id}"/>`);
  const references = [1, 2].map((id) => `<w:r><w:commentReference w:id="${id}"/></w:r>`);
  edit(
    'word/document.xml',
    '<w:p><w:r><w:drawing>',
    line(text('Before')) +
      line([...range('Start'), text('Remark'), ...range('End'), ...references].join('')) +
      '<w:p><w:r><w:drawing>'
  );
  edit('word/document.xml', '<w:sectPr>', `${line(text('After'))}<w:sectPr>`);
  const part = (name: string) =>
    `<Override PartName="/word/${name}.xml" ContentType="${WML}.${name}+xml"/>`;
  edit('[Content_Types].xml', '</Types>', `${part('comments')}${part('commentsExtended')}</Types>`);
  edit(
    'word/_rels/document.xml.rels',
    '</Relationships>',
    '<Relationship Id="rId30" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/comments" Target="comments.xml"/>' +
      '<Relationship Id="rId31" Type="http://schemas.microsoft.com/office/2011/relationships/commentsExtended" Target="commentsExtended.xml"/></Relationships>'
  );
  const comment = (id: number, value: string) =>
    `<w:comment w:id="${id}" w:author="Ada"><w:p w14:paraId="0000000${id}">${text(value)}</w:p></w:comment>`;
  files['word/comments.xml'] = strToU8(
    `<w:comments xmlns:w="${W}" xmlns:w14="${W14}">${comment(1, 'Question')}${comment(2, 'Answer')}</w:comments>`
  );
  files['word/commentsExtended.xml'] = strToU8(
    `<w15:commentsEx xmlns:w15="${W15}"><w15:commentEx w15:paraId="00000001" w15:done="0"/>` +
      '<w15:commentEx w15:paraId="00000002" w15:paraIdParent="00000001" w15:done="0"/></w15:commentsEx>'
  );
  return zipSync(files);
}

const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const cleanup of cleanups.splice(0).reverse()) cleanup();
});

async function peer(name: string, host?: { ydoc: Y.Doc }, initial?: Uint8Array) {
  const ydoc = new Y.Doc();
  const awareness = new Awareness(ydoc);
  if (host) Y.applyUpdate(ydoc, Y.encodeStateAsUpdate(host.ydoc));
  const room = await createDocumentCollaboration({
    ydoc,
    awareness,
    documentId: 'paste-objects-comments',
    identity: { actorId: name, name },
    bootstrap: host ? { kind: 'join' } : { kind: 'create', document: initial ?? fixture() },
  });
  const container = document.createElement('div');
  document.body.append(container);
  const editor = createDocxEditor({
    container,
    document: room.document,
    modules: [collaborationModule({ session: room.session })],
  });
  cleanups.push(() => {
    editor.destroy();
    container.remove();
    room.destroy();
    awareness.destroy();
    ydoc.destroy();
  });
  return { ydoc, editor, surface: editor.surface! };
}
type Peer = Awaited<ReturnType<typeof peer>>;

/** What a saved copy holds: each reference with its comment, and the parts of each diagram. */
async function saved(client: Peer) {
  const files = unzipSync(new Uint8Array(await client.editor.save()));
  const xml = (name: string) => (files[name] ? strFromU8(files[name]) : '');
  const attribute = (tag: string, name: string) =>
    new RegExp(`${name}="([^"]*)"`).exec(tag)?.[1] ?? '';
  const body = xml('word/document.xml');
  const text = [...body.matchAll(/<w:t(?: [^>]*)?>([^<]*)/g)].map(([, value]) => value).join('|');

  const threads = new Map(
    [...xml('word/commentsExtended.xml').matchAll(/<w15:commentEx [^>]*>/g)].map(([tag]) => [
      attribute(tag, 'w15:paraId'),
      attribute(tag, 'w15:paraIdParent'),
    ])
  );
  const stored = new Map(
    [...xml('word/comments.xml').matchAll(/<w:comment .*?<\/w:comment>/gs)].map(([tag]) => [
      attribute(tag, 'w:id'),
      { paraId: attribute(tag, 'w14:paraId'), value: /<w:t[^>]*>([^<]*)/.exec(tag)?.[1] },
    ])
  );
  const comments = [...body.matchAll(/<w:commentReference [^>]*>/g)].map(([tag]) => {
    const id = attribute(tag, 'w:id');
    const { paraId, value } = stored.get(id)!;
    const parent = threads.get(paraId);
    const answers = [...stored].find(([, other]) => parent && other.paraId === parent)?.[0];
    return { id, value, answers };
  });

  const targets = new Map(
    [...xml('word/_rels/document.xml.rels').matchAll(/<Relationship [^>]*>/g)].map(([tag]) => [
      attribute(tag, 'Id'),
      attribute(tag, 'Target'),
    ])
  );
  const diagrams = [...body.matchAll(/<dgm:relIds [^>]*>/g)].map(([tag]) => {
    const parts = ['dm', 'lo', 'qs', 'cs'].map((name) => targets.get(attribute(tag, `r:${name}`))!);
    const data = xml(`word/${parts[0]}`);
    parts.push(targets.get(attribute(/<dsp:dataModelExt [^>]*>/.exec(data)![0], 'relId'))!);
    for (const part of parts) expect(files[`word/${part}`]).toBeDefined();
    return parts;
  });
  return { text, comments, diagrams };
}

async function converged(a: Peer, b: Peer) {
  Y.applyUpdate(b.ydoc, Y.encodeStateAsUpdate(a.ydoc, Y.encodeStateVector(b.ydoc)), 'relay');
  Y.applyUpdate(a.ydoc, Y.encodeStateAsUpdate(b.ydoc, Y.encodeStateVector(a.ydoc)), 'relay');
  const [left, right] = [await saved(a), await saved(b)];
  expect(right).toEqual(left);
  return left;
}

function pasteAllAtEnd(client: Peer): void {
  expect(client.editor.exec({ type: 'selectAll' }).ok).toBe(true);
  const { text, html, reason } = client.surface.copyFlavours();
  expect(reason).toBeUndefined();
  const at = { paragraphId: client.surface.session.paragraphIds().at(-1)!, offset: 5 };
  client.surface.setSelection({ anchor: at, head: at });
  expect(client.surface.pasteRich(text, html!)).toBe(true);
}

/** The threads are whole: a question, and an answer to that same question. */
function expectThreads(comments: Awaited<ReturnType<typeof saved>>['comments'], count: number) {
  const questions = comments.filter(({ value }) => value === 'Question');
  const answers = comments.filter(({ value }) => value === 'Answer');
  expect(questions).toHaveLength(count);
  expect(answers.map(({ answers: id }) => id).sort()).toEqual(questions.map(({ id }) => id).sort());
  expect(new Set(comments.map(({ id }) => id)).size).toBe(count * 2);
}

test('a pasted comment thread and diagram reach the peer, and undo and redo follow', async () => {
  const a = await peer('Alice');
  const b = await peer('Bob', a);
  pasteAllAtEnd(a);
  const at = { paragraphId: b.surface.session.paragraphIds()[0]!, offset: 6 };
  b.surface.setSelection({ anchor: at, head: at });
  expect(b.editor.exec({ type: 'insertText', text: ' Bob' }).ok).toBe(true);
  const pasted = await converged(a, b);
  expect(pasted.text).toContain('Before Bob');
  expectThreads(pasted.comments, 2);
  expect(new Set(pasted.diagrams.flat()).size).toBe(10);

  expect(a.editor.exec({ type: 'undo' }).ok).toBe(true);
  const undone = await converged(a, b);
  expectThreads(undone.comments, 1);
  expect(undone.diagrams).toHaveLength(1);
  expect(undone.text).toContain('Before Bob');

  expect(a.editor.exec({ type: 'redo' }).ok).toBe(true);
  const redone = await converged(a, b);
  expectThreads(redone.comments, 2);
  expect(redone.diagrams).toEqual(pasted.diagrams);
});

test('two pastes at once share no comment id and no diagram part', async () => {
  const a = await peer('Alice');
  const b = await peer('Bob', a);
  pasteAllAtEnd(a);
  pasteAllAtEnd(b);
  const both = await converged(a, b);
  expectThreads(both.comments, 3);
  expect(new Set(both.diagrams.flat()).size).toBe(15);
});

test('a paste stays whole while the peer deletes the content it was copied from', async () => {
  const a = await peer('Alice');
  const b = await peer('Bob', a);
  pasteAllAtEnd(a);
  expect(b.editor.exec({ type: 'selectAll' }).ok).toBe(true);
  b.surface.deleteBackward();
  const { comments, diagrams } = await converged(a, b);
  expectThreads(comments, 1);
  expect(diagrams).toHaveLength(1);
});

test('a repeated paragraph keeps its comment thread once across peers and undo', async () => {
  const source = await peer('Source');
  const paragraphId = source.surface.session.paragraphIds()[1]!;
  source.surface.setSelection({
    anchor: { paragraphId, offset: 0 },
    head: { paragraphId, offset: 6 },
  });
  const { text, html } = source.surface.copyFlavours();
  const cell = '<w:tc><w:p><w:r><w:t>Target</w:t></w:r></w:p></w:tc>';
  const table =
    '<w:tbl><w:tblGrid><w:gridCol w:w="2000"/><w:gridCol w:w="2000"/></w:tblGrid><w:tr>' +
    cell +
    cell +
    '</w:tr></w:tbl><w:p/>';
  const a = await peer('Alice', undefined, docx(table));
  const b = await peer('Bob', a);
  selectCellRectangle(a.surface, { row: 0, column: 0 }, { row: 0, column: 1 });
  expect(a.surface.pasteRich(text, html)).toBe(true);
  const pasted = await converged(a, b);
  expect(pasted.text.match(/Remark/g)).toHaveLength(2);
  expectThreads(pasted.comments, 1);
  a.surface.undo();
  expectThreads((await converged(a, b)).comments, 0);
  a.surface.redo();
  expectThreads((await converged(a, b)).comments, 1);
});
