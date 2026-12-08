/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// A peer drags text in suggesting mode while the other participant has the review pane open
// with change balloons. That pane lists no tracked change (`w:del`, CT_RunTrackChange,
// ECMA-376 Part 1 §17.13.5.14; `w:ins`, §17.13.5.18), so its empty text must say where the
// changes are. Undo, redo, a reject from the other side, and a save and reopen keep the text
// true on both participants.

import { GlobalRegistrator } from '@happy-dom/global-registrator';
if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

import { afterEach, expect, test } from 'bun:test';
import { act, cleanup, render } from '@testing-library/react';
import { createDocxEditor, type DocxEditorInstance } from '@docx-editor.dev/core/editor';
import { DocxEditorContent, DocxEditorRoot, DocxEditorViewport } from '@docx-editor.dev/react';
import { DocxEditorReview } from '../../react/index.ts';
import { collaborationModule, reviewModule } from '../../index.ts';
import { moveSelectedText } from '../../../../core/src/editor/surface-text-move.ts';
import { createPeerHarness, zipDocument } from './document-peer-support';
import { packageFingerprint } from './document-support';

const harness = createPeerHarness('balloon-empty-pane-remote', { offlineEditing: true });
const editors: DocxEditorInstance[] = [];
afterEach(() => {
  cleanup();
  for (const editor of editors.splice(0)) editor.destroy();
  harness.cleanup();
});

const LINE = 'Suggest line: Track me to the end.';
const SOURCE = zipDocument(
  `<w:p><w:r><w:t>${LINE}</w:t></w:r></w:p><w:p><w:r><w:t>Second paragraph</w:t></w:r></w:p>`
);
const NONE = 'No changes or comments';
const IN_BALLOONS = 'No items appear in this pane. Visible tracked changes open in balloons.';

async function settle(): Promise<void> {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
    await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
  });
}

function engine(document: Uint8Array, author: string, session?: unknown): DocxEditorInstance {
  const container = globalThis.document.createElement('div');
  globalThis.document.body.append(container);
  const modules = [reviewModule()];
  if (session) modules.push(collaborationModule({ session } as never));
  const editor = createDocxEditor({ container, document, author, modules });
  editors.push(editor);
  return editor;
}

/** Alice: the packaged rail with change balloons and an open pane. Bob: a bare engine. */
async function open() {
  const pair = await harness.pair(SOURCE);
  pair.alice.detach();
  pair.bob.detach();
  let alice: DocxEditorInstance | undefined;
  const view = render(
    <DocxEditorRoot
      document={pair.alice.room.document}
      author="Alice"
      modules={[
        reviewModule({ pane: { revisionsIn: 'balloons', opening: 'manual' } }),
        collaborationModule({ session: pair.alice.room.session }),
      ]}
      onReady={(editor) => {
        alice = editor as DocxEditorInstance;
      }}
    >
      <DocxEditorViewport>
        <DocxEditorContent />
        <DocxEditorReview />
      </DocxEditorViewport>
    </DocxEditorRoot>
  );
  const bob = engine(pair.bob.room.document, 'Bob', pair.bob.room.session);
  await settle();
  await act(async () => void alice!.exec({ type: 'toggleReviewPane' }));
  await settle();
  const sync = async (): Promise<void> => {
    await act(async () => {
      pair.alice.room.session.flushPendingJournals();
      pair.bob.room.session.flushPendingJournals();
    });
    await settle();
  };
  const empty = () =>
    view.container.querySelector('[data-testid="review-empty"]')?.textContent ?? null;
  return { alice: alice!, bob, sync, empty };
}

/** Bob drags `Track me` to the end of the first line, through the pointer's drop entry point. */
function trackedDrag(bob: DocxEditorInstance): void {
  bob.setEditingMode('suggesting');
  const surface = bob.surface!;
  const paragraphId = surface.session.paragraphIds()[0]!;
  surface.setSelection({ anchor: { paragraphId, offset: 14 }, head: { paragraphId, offset: 22 } });
  const host = {
    surface,
    paragraphOrder: () => surface.session.paragraphIdsIn(surface.storyScope()),
    copy: () => surface.copyFlavours(),
  };
  expect(moveSelectedText(host, { paragraphId, offset: LINE.length - 1 }, false).ok).toBe(true);
}

const revisionKinds = (editor: DocxEditorInstance) =>
  editor
    .getReviewItems({ placement: false })
    .flatMap((item) => (item.kind === 'revision' ? [item.revisionKind] : []))
    .sort();

const converged = (alice: DocxEditorInstance, bob: DocxEditorInstance) =>
  expect(packageFingerprint(alice.surface!.session.currentPackage())).toBe(
    packageFingerprint(bob.surface!.session.currentPackage())
  );

test('a remote tracked drag changes the empty pane text, through undo, redo, and reopen', async () => {
  const { alice, bob, sync, empty } = await open();
  expect(alice.isReviewPaneOpen()).toBe(true);
  expect(empty()).toBe(NONE);

  trackedDrag(bob);
  // Alice types in another paragraph while the drag is in flight.
  const second = alice.surface!.session.paragraphIds()[1]!;
  await act(async () => {
    alice.surface!.setSelection({
      anchor: { paragraphId: second, offset: 0 },
      head: { paragraphId: second, offset: 0 },
    });
    expect(alice.exec({ type: 'insertText', text: 'New ' }).ok).toBe(true);
  });
  await sync();
  converged(alice, bob);
  expect(revisionKinds(alice)).toEqual(['delete', 'insert']);
  expect(revisionKinds(bob)).toEqual(['delete', 'insert']);
  expect(empty()).toBe(IN_BALLOONS);

  // Save and reopen keeps both changes.
  const reopened = engine(new Uint8Array(await bob.save()), 'Carol');
  expect(revisionKinds(reopened)).toEqual(['delete', 'insert']);

  // Undo takes the drag back on both, and the pane says again that nothing is pending.
  await act(async () => void bob.exec({ type: 'undo' }));
  await sync();
  converged(alice, bob);
  expect(revisionKinds(alice)).toEqual([]);
  expect(empty()).toBe(NONE);

  await act(async () => void bob.exec({ type: 'redo' }));
  await sync();
  converged(alice, bob);
  expect(revisionKinds(alice)).toEqual(['delete', 'insert']);
  expect(empty()).toBe(IN_BALLOONS);

  // Alice rejects the changes while Bob holds them; both return to the original line.
  await act(async () => void alice.exec({ type: 'rejectAllRevisions' }));
  await sync();
  converged(alice, bob);
  expect(bob.surface!.session.bodyText()).toBe(`${LINE}\nNew Second paragraph`);
  expect(revisionKinds(bob)).toEqual([]);
  expect(empty()).toBe(NONE);
});
