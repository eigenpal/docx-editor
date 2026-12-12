/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// `document.tablesOfContents` on two collaborating editors. A page-number update and a delete
// replicate as ordinary table of contents edits (TOC field, ECMA-376 Part 1, §17.16.5.68),
// converge with concurrent edits, and undo on the peer that made them.

import { afterAll, expect, test } from 'bun:test';
import { strFromU8, unzipSync } from 'fflate';
import { GlobalRegistrator } from '@happy-dom/global-registrator';
import { createDocxEditor } from '@docx-editor.dev/core/editor';
import { DocxEditor } from '@docx-editor.dev/editor-api/browser';
import { collaborationModule, reviewModule } from '../../index';
import { createPeerHarness, zipDocument } from './document-peer-support';

const registered = !GlobalRegistrator.isRegistered;
if (registered) GlobalRegistrator.register();
afterAll(() => {
  if (registered) GlobalRegistrator.unregister();
});

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const REL = 'http://schemas.openxmlformats.org/package/2006/relationships';
const STYLE_REL = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles';
const STYLES =
  `<w:styles xmlns:w="${W}">` +
  '<w:style w:type="paragraph" w:styleId="Normal" w:default="1"><w:name w:val="Normal"/></w:style>' +
  '<w:style w:type="paragraph" w:styleId="Heading1"><w:name w:val="heading 1"/></w:style>' +
  '</w:styles>';

const row = (title: string, page: string) =>
  `<w:p><w:r><w:t>${title}</w:t></w:r><w:r><w:tab/></w:r><w:r><w:t>${page}</w:t></w:r></w:p>`;
const heading = (text: string, pageBreak = false) =>
  `<w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr>${pageBreak ? '<w:r><w:br w:type="page"/></w:r>' : ''}<w:r><w:t>${text}</w:t></w:r></w:p>`;

const BODY =
  '<w:sdt><w:sdtPr><w:docPartObj><w:docPartGallery w:val="Table of Contents"/><w:docPartUnique/>' +
  '</w:docPartObj></w:sdtPr><w:sdtContent>' +
  '<w:p><w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText xml:space="preserve"> TOC \\o "1-3" \\h </w:instrText></w:r>' +
  '<w:r><w:fldChar w:fldCharType="separate"/></w:r><w:r><w:t>Intro</w:t></w:r><w:r><w:tab/></w:r><w:r><w:t>9</w:t></w:r></w:p>' +
  row('Second', '9') +
  '<w:p><w:r><w:fldChar w:fldCharType="end"/></w:r></w:p>' +
  '</w:sdtContent></w:sdt>' +
  heading('Intro') +
  heading('Second', true) +
  '<w:sectPr/>';

function bytes(): Uint8Array {
  return zipDocument(BODY, {
    overrides:
      '<Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/>',
    documentRels: `<Relationships xmlns="${REL}"><Relationship Id="rId9" Type="${STYLE_REL}" Target="styles.xml"/></Relationships>`,
    extraXml: { 'word/styles.xml': STYLES },
  });
}

async function room() {
  const harness = createPeerHarness('tables-of-contents-automation', { offlineEditing: true });
  const pair = await harness.pair(bytes());
  const peers = [pair.alice, pair.bob].map((peer) => {
    peer.detach();
    const container = document.createElement('div');
    document.body.appendChild(container);
    const editor = createDocxEditor({
      container,
      document: peer.room.document,
      modules: [reviewModule(), collaborationModule({ session: peer.room.session })],
    });
    return {
      ...peer,
      editor,
      runtime: DocxEditor.createBrowser(editor, { author: 'Writer' }),
      container,
    };
  });
  return {
    pair,
    peers,
    sync() {
      for (const peer of peers) peer.room.session.flushPendingJournals();
    },
    async saved() {
      return Promise.all(
        peers.map(async (peer) =>
          strFromU8(unzipSync(new Uint8Array(await peer.editor.save()))['word/document.xml']!)
        )
      );
    },
    close() {
      for (const peer of peers) {
        peer.runtime.dispose();
        peer.editor.destroy();
        peer.container.remove();
      }
      harness.cleanup();
    },
  };
}

type Runtime = Pick<ReturnType<typeof DocxEditor.createBrowser>, 'run'>;

async function updatePageNumbers(runtime: Runtime): Promise<void> {
  await runtime.run(async (context) => {
    const tables = context.document.tablesOfContents;
    tables.load('items');
    await context.sync();
    tables.items[0]!.updatePageNumbers();
    await context.sync();
  });
}

async function deleteTable(runtime: Runtime): Promise<void> {
  await runtime.run(async (context) => {
    const tables = context.document.tablesOfContents;
    tables.load('items');
    await context.sync();
    tables.items[0]!.delete();
    await context.sync();
  });
}

async function tableCount(runtime: Runtime): Promise<number> {
  return runtime.run(async (context) => {
    const tables = context.document.tablesOfContents;
    tables.load('items');
    await context.sync();
    return tables.items.length;
  });
}

const pageOf = (xml: string, title: string) =>
  new RegExp(`${title}</w:t>[\\s\\S]*?<w:tab/>[\\s\\S]*?<w:t[^>]*>(\\d+)</w:t>`).exec(xml)?.[1];

test('a page-number update replicates, saves the same on both peers, and undoes', async () => {
  const r = await room();
  try {
    const [alice, bob] = r.peers;
    await updatePageNumbers(alice!.runtime);
    r.sync();
    const [left, right] = await r.saved();
    expect(left).toBe(right!);
    expect(pageOf(left!, 'Intro')).toBe('1');
    expect(pageOf(left!, 'Second')).toBe('2');

    alice!.editor.exec({ type: 'undo' });
    r.sync();
    const [undone, peer] = await r.saved();
    expect(undone).toBe(peer!);
    expect(pageOf(undone!, 'Intro')).toBe('9');
    expect(await tableCount(bob!.runtime)).toBe(1);
  } finally {
    r.close();
  }
});

test('a delete while the other peer updates page numbers converges', async () => {
  const r = await room();
  try {
    const [alice, bob] = r.peers;
    r.pair.pause();
    await deleteTable(alice!.runtime);
    await updatePageNumbers(bob!.runtime);
    r.pair.resume();
    r.sync();
    const [left, right] = await r.saved();
    expect(left).toBe(right!);
    // The headings stay whatever the merge keeps of the table.
    expect(left).toContain('Intro');
    expect(left).toContain('Second');
    // The delete removes the table; the concurrent page numbers do not bring it back.
    expect(await tableCount(alice!.runtime)).toBe(0);
    expect(await tableCount(bob!.runtime)).toBe(0);
    expect(left).not.toContain('TOC \\o');
  } finally {
    r.close();
  }
});

test('a heading edit while the other peer updates page numbers keeps both', async () => {
  const r = await room();
  try {
    const [alice, bob] = r.peers;
    r.pair.pause();
    await updatePageNumbers(alice!.runtime);
    await bob!.runtime.run(async (context) => {
      const found = context.document.body.search('Second');
      found.load('items');
      await context.sync();
      found.items.at(-1)!.insertText(' part', 'End');
      await context.sync();
    });
    r.pair.resume();
    r.sync();
    const [left, right] = await r.saved();
    expect(left).toBe(right!);
    expect(left).toContain('Second part');
    expect(pageOf(left!, 'Intro')).toBe('1');
  } finally {
    r.close();
  }
});

test('a delete undoes on the peer that made it', async () => {
  const r = await room();
  try {
    const [alice, bob] = r.peers;
    await deleteTable(alice!.runtime);
    r.sync();
    expect(await tableCount(bob!.runtime)).toBe(0);
    alice!.editor.exec({ type: 'undo' });
    r.sync();
    expect(await tableCount(bob!.runtime)).toBe(1);
    const [left, right] = await r.saved();
    expect(left).toBe(right!);
  } finally {
    r.close();
  }
});
