/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// The note editing banner names the open note by the mark the pages show. A participant who
// cites a note earlier renumbers the open note on every peer, and the banner follows. A
// participant who deletes the open note closes it on every peer.

import { GlobalRegistrator } from '@happy-dom/global-registrator';
if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

import { afterEach, expect, test } from 'bun:test';
import { act, cleanup, render } from '@testing-library/react';
import {
  DocxEditorContent,
  DocxEditorNotesChrome,
  DocxEditorRoot,
  DocxEditorViewport,
} from '@docx-editor.dev/react';
import type { DocxEditorInstance } from '@docx-editor.dev/core/editor';
import { collaborationModule, reviewModule } from '../../index.ts';
import { settle, waitFor } from '../../__tests__/review-rail-render-work-react-harness.tsx';
import { createPeerHarness, zipDocument, W, R, REL } from './document-peer-support.ts';
import { packageFingerprint, saveReopenDigest } from './document-support.ts';
import { mountRemoteEditor, unmountRemoteEditors } from './review-rail-remote-support.ts';

const harness = createPeerHarness('note-banner-remote-renumber', { offlineEditing: true });
afterEach(() => {
  cleanup();
  unmountRemoteEditors();
  harness.cleanup();
});

/** Two paragraphs, each citing one footnote: "One." then "Two.". */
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

/** Alice with the packaged note chrome, and Bob as a plain remote editor. */
async function mountPair() {
  const pair = await harness.pair(fixture());
  pair.alice.detach();
  pair.bob.detach();
  let alice: DocxEditorInstance | null = null;
  const view = render(
    <DocxEditorRoot
      document={pair.alice.room.document}
      modules={[reviewModule(), collaborationModule({ session: pair.alice.room.session })]}
      onReady={(instance) => {
        alice = instance as DocxEditorInstance;
      }}
    >
      <DocxEditorViewport>
        <DocxEditorContent />
        <DocxEditorNotesChrome />
      </DocxEditorViewport>
    </DocxEditorRoot>
  );
  await waitFor(() => view.container.querySelector('[data-docx-note-ref]') !== null);
  const bob = mountRemoteEditor(pair.bob);
  await settle(60);
  const title = () =>
    view.container.querySelector('[data-testid="docx-notes-banner"] .docx-context-bar__title')
      ?.textContent;
  return { pair, view, bob, alice: () => alice!, title };
}

test('the banner of an open note follows a renumbering by another participant', async () => {
  const { pair, bob, alice: aliceOf, title } = await mountPair();
  const alice = aliceOf();

  await act(async () => {
    alice.setActiveScope({ kind: 'note', id: 'footnote:2' });
  });
  await settle();
  expect(title()).toBe('Footnote 2');

  // Bob cites a new note after "Alpha", so Alice's open note becomes the third.
  await act(async () => {
    const paragraphId = bob.surface!.session.paragraphIds()[0]!;
    bob.surface!.setSelection({
      anchor: { paragraphId, offset: 6 },
      head: { paragraphId, offset: 6 },
    });
    expect(bob.exec({ type: 'insertNote', noteKind: 'footnote' }).ok).toBe(true);
    pair.bob.room.session.flushPendingJournals();
    pair.alice.room.session.flushPendingJournals();
  });
  await waitFor(() => title() === 'Footnote 3');
  expect(alice.getActiveScope()).toEqual({ kind: 'note', id: 'footnote:2' });
  expect(title()).toBe('Footnote 3');

  await act(async () => {
    expect(bob.exec({ type: 'undo' }).ok).toBe(true);
    pair.bob.room.session.flushPendingJournals();
    pair.alice.room.session.flushPendingJournals();
  });
  await waitFor(() => title() === 'Footnote 2');
  expect(title()).toBe('Footnote 2');
});

// A participant deletes the note that another participant has open. The open note has no
// reference left, so its scope closes and the caret returns to the body where the reference
// was. Undoing the deletion brings the note back and leaves the caret in the body. Both peers
// converge, in both directions.
test('the open note closes when another participant deletes it', async () => {
  const { pair, bob, alice: aliceOf, title } = await mountPair();
  const alice = aliceOf();
  const errors: unknown[] = [];
  const originalError = console.error;
  console.error = (...args: unknown[]) => errors.push(args);
  const sync = () => {
    pair.bob.room.session.flushPendingJournals();
    pair.alice.room.session.flushPendingJournals();
  };
  const converged = () => {
    const a = alice.surface!.session.currentPackage();
    const b = bob.surface!.session.currentPackage();
    expect(packageFingerprint(a)).toBe(packageFingerprint(b));
    expect(saveReopenDigest(a)).toEqual(saveReopenDigest(b));
  };
  // "Beta" cites footnote 2 at offset 4 of the second paragraph.
  const atReference = (editor: DocxEditorInstance) => {
    const paragraphId = editor.surface!.session.paragraphIds()[1]!;
    return { anchor: { paragraphId, offset: 4 }, head: { paragraphId, offset: 4 } };
  };
  try {
    // Alice has the note open, and Bob deletes it.
    await act(async () => {
      alice.setActiveScope({ kind: 'note', id: 'footnote:2' });
    });
    await settle();
    expect(title()).toBe('Footnote 2');
    await act(async () => {
      expect(bob.exec({ type: 'deleteNote', noteKind: 'footnote', noteId: 2 }).ok).toBe(true);
      sync();
    });
    await waitFor(() => alice.getActiveScope().kind === 'body');
    expect(title()).toBeUndefined();
    expect(alice.surface!.state().selection).toEqual(atReference(alice));
    converged();

    // Bob undoes the deletion: the note comes back, and Alice stays in the body.
    await act(async () => {
      expect(bob.exec({ type: 'undo' }).ok).toBe(true);
      sync();
    });
    await waitFor(() => (alice.surface!.session.bodyText().match(/\uFFFC/g)?.length ?? 0) === 2);
    await settle();
    expect(alice.surface!.session.bodyText().match(/\uFFFC/g)?.length).toBe(2);
    expect(alice.getActiveScope()).toEqual({ kind: 'body' });
    expect(title()).toBeUndefined();
    converged();

    // Bob has the note open, and Alice deletes it.
    await act(async () => {
      bob.setActiveScope({ kind: 'note', id: 'footnote:2' });
    });
    await settle();
    expect(bob.getActiveScope()).toEqual({ kind: 'note', id: 'footnote:2' });
    await act(async () => {
      expect(alice.exec({ type: 'deleteNote', noteKind: 'footnote', noteId: 2 }).ok).toBe(true);
      sync();
    });
    await waitFor(() => bob.getActiveScope().kind === 'body');
    expect(bob.surface!.state().selection).toEqual(atReference(bob));
    converged();

    await act(async () => {
      expect(alice.exec({ type: 'undo' }).ok).toBe(true);
      sync();
    });
    await waitFor(() => (bob.surface!.session.bodyText().match(/\uFFFC/g)?.length ?? 0) === 2);
    await settle();
    expect(bob.surface!.session.bodyText().match(/\uFFFC/g)?.length).toBe(2);
    expect(bob.getActiveScope()).toEqual({ kind: 'body' });
    converged();
    expect(errors).toEqual([]);
  } finally {
    console.error = originalError;
  }
});
