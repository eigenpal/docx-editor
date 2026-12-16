/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// The automation API writes document hyphenation settings (`settings.xml`, ECMA-376 Part 1,
// §17.15.1.10, §17.15.1.22, §17.15.1.37, §17.15.1.53) and the language of text (`w:lang`,
// §17.3.2.20) through two real editor sessions. The writes converge, survive concurrent edits,
// undo, redo, a rejoin, and a save, and a missing settings part is refused on both peers.
import { strFromU8, unzipSync } from 'fflate';
import { afterAll, expect, test } from 'bun:test';
import { GlobalRegistrator } from '@happy-dom/global-registrator';
import { createDocxEditor } from '@docx-editor.dev/core/editor';
import { DocxEditor } from '@docx-editor.dev/editor-api/browser';
import { collaborationModule } from '../../index';
import { createPeerHarness, zipDocument, type Peer } from './document-peer-support';

const registered = !GlobalRegistrator.isRegistered;
if (registered) GlobalRegistrator.register();
afterAll(() => {
  if (registered) GlobalRegistrator.unregister();
});

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const REL = 'http://schemas.openxmlformats.org/package/2006/relationships';
const SETTINGS = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/settings';
const BODY =
  '<w:p><w:r><w:rPr><w:lang w:val="en-US"/></w:rPr><w:t>First clause</w:t></w:r></w:p>' +
  '<w:p><w:r><w:rPr><w:lang w:val="en-US"/></w:rPr><w:t>Second clause</w:t></w:r></w:p>';

function withSettings(): Uint8Array {
  return zipDocument(BODY, {
    overrides:
      '<Override PartName="/word/settings.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.settings+xml"/>',
    documentRels: `<Relationships xmlns="${REL}"><Relationship Id="rId9" Type="${SETTINGS}" Target="settings.xml"/></Relationships>`,
    extraXml: {
      'word/settings.xml': `<w:settings xmlns:w="${W}"><w:defaultTabStop w:val="720"/></w:settings>`,
    },
  });
}

function mount(peer: Peer) {
  peer.detach();
  const container = document.createElement('div');
  document.body.appendChild(container);
  const editor = createDocxEditor({
    container,
    document: peer.room.document,
    modules: [collaborationModule({ session: peer.room.session })],
  });
  return { editor, container, runtime: DocxEditor.createBrowser(editor) };
}

type Mounted = ReturnType<typeof mount>;

async function stateOf(peer: Mounted) {
  return peer.runtime.run(async (c) => {
    const doc = c.document;
    doc.load('autoHyphenation,hyphenateCaps,hyphenationZone,consecutiveHyphensLimit');
    const paragraphs = doc.body.paragraphs;
    paragraphs.load('items/text');
    await c.sync();
    const ranges = paragraphs.items.map((paragraph) => paragraph.getRange());
    for (const range of ranges) range.load('languageId');
    await c.sync();
    return {
      settings: [
        doc.autoHyphenation,
        doc.hyphenateCaps,
        doc.hyphenationZone,
        doc.consecutiveHyphensLimit,
      ],
      paragraphs: paragraphs.items.map((paragraph, index) => [
        paragraph.text,
        ranges[index]!.languageId as string | null,
      ]),
    };
  });
}

test('hyphenation settings and languageId converge between real editor sessions', async () => {
  const harness = createPeerHarness('hyphenation-language-api', { offlineEditing: true });
  const pair = await harness.pair(withSettings());
  const peers = [mount(pair.alice), mount(pair.bob)];
  const flush = () => {
    pair.alice.room.session.flushPendingJournals();
    pair.bob.room.session.flushPendingJournals();
  };
  try {
    await peers[0]!.runtime.run(async (c) => {
      c.document.autoHyphenation = true;
      c.document.body.paragraphs.getFirst().getRange().languageId = 'German';
      await c.sync();
    });
    flush();
    expect(await stateOf(peers[1]!)).toEqual({
      settings: [true, true, 18, 0],
      paragraphs: [
        ['First clause', 'German'],
        ['Second clause', 'EnglishUS'],
      ],
    });

    // Concurrent writes: different settings on each peer, a language write while the other
    // peer types into the same paragraph, and a language write on a paragraph the other deletes.
    pair.pause();
    await peers[0]!.runtime.run(async (c) => {
      c.document.hyphenationZone = 9.02;
      c.document.body.paragraphs.getFirst().getRange().languageId = 'Danish';
      c.document.body.paragraphs.getLast().getRange().languageId = 'Swedish';
      await c.sync();
      expect(c.document.hyphenationZone).toBe(9);
    });
    await peers[1]!.runtime.run(async (c) => {
      c.document.consecutiveHyphensLimit = 2;
      c.document.body.paragraphs.getFirst().getRange().insertText(' text', 'End');
      c.document.body.paragraphs.getLast().delete();
      await c.sync();
    });
    pair.resume();
    flush();
    const converged = await stateOf(peers[0]!);
    expect(await stateOf(peers[1]!)).toEqual(converged);
    expect(converged.settings).toEqual([true, true, 9, 2]);
    expect(converged.paragraphs[0]![0]).toBe('First clause text');
    expect(converged.paragraphs.map(([text]) => text)).not.toContain('Second clause');

    // Undo and redo on the peer that wrote. Undo can group quick successive writes into one
    // step, so the check is convergence, the undone write, and an exact redo.
    await peers[0]!.runtime.run(async (c) => {
      c.document.hyphenateCaps = false;
      await c.sync();
    });
    flush();
    const beforeUndo = await stateOf(peers[1]!);
    expect(beforeUndo.settings).toEqual([true, false, 9, 2]);
    expect(peers[0]!.editor.exec({ type: 'undo' }).ok).toBe(true);
    flush();
    const undone = await stateOf(peers[1]!);
    expect(await stateOf(peers[0]!)).toEqual(undone);
    expect(undone.settings[1]).toBe(true);
    expect(peers[0]!.editor.exec({ type: 'redo' }).ok).toBe(true);
    flush();
    const final = await stateOf(peers[1]!);
    expect(final).toEqual(beforeUndo);
    expect(await stateOf(peers[0]!)).toEqual(final);

    // A peer that joins again reads the same state, and the saved settings parts agree.
    const joined = mount(await harness.join(pair.alice, 'rejoined'));
    try {
      expect(await stateOf(joined)).toEqual(final);
    } finally {
      joined.runtime.dispose();
      joined.editor.destroy();
      joined.container.remove();
    }
    const saved = [];
    for (const peer of peers)
      saved.push(
        strFromU8(unzipSync(new Uint8Array(await peer.editor.save()))['word/settings.xml']!)
      );
    expect(saved[0]).toBe(saved[1]);
    const reopened = await DocxEditor.createServer(new Uint8Array(await peers[1]!.editor.save()));
    await reopened.run(async (c) => {
      c.document.load('autoHyphenation,hyphenateCaps,hyphenationZone,consecutiveHyphensLimit');
      const first = c.document.body.paragraphs.getFirst().getRange();
      first.load('languageId');
      await c.sync();
      expect(c.document.autoHyphenation).toBe(true);
      expect(c.document.hyphenateCaps).toBe(false);
      expect(c.document.hyphenationZone).toBe(9);
      expect(first.languageId as string | null).toBe(final.paragraphs[0]![1]!);
    });
    reopened.dispose();
  } finally {
    for (const peer of peers) {
      peer.runtime.dispose();
      peer.editor.destroy();
      peer.container.remove();
    }
    harness.cleanup();
  }
});

test('collaboration refuses to create a settings part on both editors', async () => {
  const harness = createPeerHarness('hyphenation-settings-absent', { offlineEditing: true });
  const pair = await harness.pair(zipDocument(BODY));
  const peers = [mount(pair.alice), mount(pair.bob)];
  try {
    for (const peer of peers) {
      await expect(
        peer.runtime.run(async (c) => {
          c.document.autoHyphenation = true;
          await c.sync();
        })
      ).rejects.toMatchObject({ code: 'NotSupported' });
      expect(
        unzipSync(new Uint8Array(await peer.editor.save()))['word/settings.xml']
      ).toBeUndefined();
    }
  } finally {
    for (const peer of peers) {
      peer.runtime.dispose();
      peer.editor.destroy();
      peer.container.remove();
    }
    harness.cleanup();
  }
});
