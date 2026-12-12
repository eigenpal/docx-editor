/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// A text write through `Section.getHeader` creates a missing header in the same batch. The new
// `w:headerReference` (`CT_HdrFtrRef`, ECMA-376 Part 1 §17.10.5) carries `r:id`, so a main part
// root without `xmlns:r` gets the binding, and every collaborator receives it with the reference.

import { afterAll, expect, test } from 'bun:test';
import { strFromU8, unzipSync } from 'fflate';
import { GlobalRegistrator } from '@happy-dom/global-registrator';
import { createDocxEditor } from '@docx-editor.dev/core/editor';
import { DocxEditor } from '@docx-editor.dev/editor-api/browser';
import { collaborationModule } from '../collaboration-module.ts';
import { createPeerHarness, W, zipDocument } from './document-peer-support.ts';

const registered = !GlobalRegistrator.isRegistered;
if (registered) GlobalRegistrator.register();
afterAll(() => {
  if (registered) GlobalRegistrator.unregister();
});

const R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';

test('a header that a text write creates reaches every collaborator', async () => {
  const harness = createPeerHarness('hf-automation-namespace-room', { offlineEditing: true });
  const { alice, bob } = await harness.pair(
    zipDocument('', {
      extraXml: {
        'word/document.xml':
          `<w:document xmlns:w="${W}"><w:body><w:p><w:r><w:t>Body text.</w:t></w:r></w:p>` +
          '<w:sectPr><w:pgSz w:w="12240" w:h="15840"/></w:sectPr></w:body></w:document>',
      },
    })
  );
  const peers = [alice, bob].map((peer) => {
    peer.detach();
    const container = document.createElement('div');
    document.body.appendChild(container);
    const editor = createDocxEditor({
      container,
      document: peer.room.document,
      modules: [collaborationModule({ session: peer.room.session })],
    });
    return { peer, editor, container, runtime: DocxEditor.createBrowser(editor) };
  });
  try {
    await peers[0]!.runtime.run(async (context) => {
      context.document.sections.getFirst().getHeader('Primary').insertText('Automated', 'End');
      await context.sync();
    });
    for (const { peer } of peers) peer.room.session.flushPendingJournals();
    for (const { peer } of peers) expect(peer.room.session.status()).toBe('ready');
    for (const { editor } of peers) {
      const files = unzipSync(new Uint8Array(await editor.save()));
      const main = strFromU8(files['word/document.xml']!);
      expect(main).toContain(`xmlns:r="${R}"`);
      expect(main).toMatch(/<w:headerReference r:id="rId\d+" w:type="default"\/>/);
      const header = Object.keys(files).find((name) => /^word\/header\d*\.xml$/.test(name));
      expect(header && strFromU8(files[header]!)).toContain('Automated');
    }
  } finally {
    for (const { runtime, editor, container } of peers) {
      runtime.dispose();
      editor.destroy();
      container.remove();
    }
    harness.cleanup();
  }
});
