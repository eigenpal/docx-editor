/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// The Vue twin of `note-banner-remote-renumber.test.tsx`.

import '../../../../vue/test/dom-setup.ts';
import { afterEach, expect, test } from 'bun:test';
import { createApp, h } from 'vue';
import type { DocxEditorInstance } from '@docx-editor.dev/core/editor';
import { DocxEditor } from '../../../../vue/src/components/DocxEditor';
import { collaborationModule, reviewModule } from '../../index.ts';
import { createPeerHarness, zipDocument, W, R, REL } from './document-peer-support.ts';
import { mountRemoteEditor, unmountRemoteEditors } from './review-rail-remote-support.ts';

const harness = createPeerHarness('note-banner-remote-renumber-vue', { offlineEditing: true });
const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const cleanup of cleanups.splice(0)) cleanup();
  unmountRemoteEditors();
  harness.cleanup();
});

function fixture(): Uint8Array {
  const cite = (id: number, text: string) =>
    `<w:p><w:r><w:t>${text}</w:t></w:r><w:r><w:rPr><w:vertAlign w:val="superscript"/></w:rPr>` +
    `<w:footnoteReference w:id="${id}"/></w:r></w:p>`;
  const note = (id: number, text: string) =>
    `<w:footnote w:id="${id}"><w:p><w:r><w:footnoteRef/></w:r>` +
    `<w:r><w:t xml:space="preserve"> ${text}</w:t></w:r></w:p></w:footnote>`;
  return zipDocument(cite(1, 'Alpha') + cite(2, 'Beta') + '<w:sectPr/>', {
    overrides:
      '<Override PartName="/word/footnotes.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.footnotes+xml"/>',
    documentRels: `<Relationships xmlns="${REL}"><Relationship Id="rId1" Type="${R}/footnotes" Target="footnotes.xml"/></Relationships>`,
    extraXml: {
      'word/footnotes.xml':
        `<w:footnotes xmlns:w="${W}"><w:footnote w:type="separator" w:id="-1"><w:p><w:r>` +
        `<w:separator/></w:r></w:p></w:footnote>${note(1, 'One.')}${note(2, 'Two.')}</w:footnotes>`,
    },
  });
}

const wait = (ms = 30) => new Promise((resolve) => setTimeout(resolve, ms));
async function waitFor(predicate: () => boolean): Promise<void> {
  for (let i = 0; i < 80 && !predicate(); i++) await wait(25);
}

test('the banner of an open note follows a renumbering by another participant', async () => {
  const pair = await harness.pair(fixture());
  pair.alice.detach();
  pair.bob.detach();
  const container = document.createElement('div');
  document.body.append(container);
  let alice: DocxEditorInstance | null = null;
  const app = createApp({
    render: () =>
      h(DocxEditor, {
        document: pair.alice.room.document,
        modules: [reviewModule(), collaborationModule({ session: pair.alice.room.session })],
        onReady: (editor: unknown) => {
          alice = editor as DocxEditorInstance;
        },
      }),
  });
  app.mount(container);
  cleanups.push(() => {
    app.unmount();
    container.remove();
  });
  await waitFor(() => container.querySelector('[data-docx-note-ref]') !== null);
  const bob = mountRemoteEditor(pair.bob);
  await wait(60);
  const title = () =>
    container.querySelector('[data-testid="docx-notes-banner"] .docx-context-bar__title')
      ?.textContent;

  alice!.setActiveScope({ kind: 'note', id: 'footnote:2' });
  await waitFor(() => title() === 'Footnote 2');
  expect(title()).toBe('Footnote 2');

  const paragraphId = bob.surface!.session.paragraphIds()[0]!;
  bob.surface!.setSelection({
    anchor: { paragraphId, offset: 6 },
    head: { paragraphId, offset: 6 },
  });
  expect(bob.exec({ type: 'insertNote', noteKind: 'footnote' }).ok).toBe(true);
  pair.bob.room.session.flushPendingJournals();
  pair.alice.room.session.flushPendingJournals();
  await waitFor(() => title() === 'Footnote 3');
  expect(alice!.getActiveScope()).toEqual({ kind: 'note', id: 'footnote:2' });
  expect(title()).toBe('Footnote 3');
});
