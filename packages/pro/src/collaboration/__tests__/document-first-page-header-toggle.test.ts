/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// Different first page turned on while both editors edit the header of page 1 (`w:titlePg`,
// CT_OnOff, ECMA-376 Part 1 §17.10.6). The editor that turns it on creates the empty
// first-page header and moves into it; the other editor's page 1 now shows that header, so
// it follows. Undo and redo move both editors back and forth, and their typing converges.
import { afterEach, describe, expect, test } from 'bun:test';
import { GlobalRegistrator } from '@happy-dom/global-registrator';
import * as Y from 'yjs';
import { createDocxEditor } from '@docx-editor.dev/core/editor';
import { collaborationModule } from '../collaboration-module.ts';
import { createPeerHarness, zipDocument } from './document-peer-support.ts';
import { packageFingerprint, saveReopenDigest } from './document-support.ts';

if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();
const harness = createPeerHarness('first-page-header-toggle-room', { offlineEditing: true });
type Editor = ReturnType<typeof createDocxEditor>;
const editors: Editor[] = [];
afterEach(() => {
  for (const editor of editors.splice(0)) editor.destroy();
  document.body.replaceChildren();
  harness.cleanup();
});

const R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const REL = 'http://schemas.openxmlformats.org/package/2006/relationships';
const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';

async function pair() {
  const peers = await harness.pair(
    zipDocument(
      '<w:p><w:r><w:t>one</w:t></w:r></w:p>' +
        '<w:sectPr><w:headerReference w:type="default" r:id="rHeader"/></w:sectPr>',
      {
        overrides:
          '<Override PartName="/word/header1.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.header+xml"/>',
        documentRels: `<Relationships xmlns="${REL}"><Relationship Id="rHeader" Type="${R}/header" Target="header1.xml"/></Relationships>`,
        extraXml: {
          'word/header1.xml': `<w:hdr xmlns:w="${W}"><w:p><w:r><w:t>Shared</w:t></w:r></w:p></w:hdr>`,
        },
      }
    )
  );
  const [alice, bob] = [peers.alice, peers.bob].map((peer) => {
    peer.detach();
    const container = document.createElement('div');
    document.body.append(container);
    const editor = createDocxEditor({
      container,
      document: peer.room.document,
      modules: [collaborationModule({ session: peer.room.session })],
    });
    editors.push(editor);
    return editor;
  }) as [Editor, Editor];
  function converged() {
    peers.alice.room.session.flushPendingJournals();
    peers.bob.room.session.flushPendingJournals();
    alice.surface!.layout();
    bob.surface!.layout();
    const left = alice.surface!.session.currentPackage();
    const right = bob.surface!.session.currentPackage();
    expect(packageFingerprint(right)).toBe(packageFingerprint(left));
    expect(saveReopenDigest(right)).toEqual(saveReopenDigest(left));
  }
  return { alice, bob, converged, peers };
}

const openHeader = (editor: Editor) =>
  expect(editor.exec({ type: 'editHeaderFooter', position: 'header' }).ok).toBe(true);

describe('Different first page from a peer', () => {
  test('both editors move into the new first-page header and converge', async () => {
    const { alice, bob, converged } = await pair();
    openHeader(alice);
    openHeader(bob);

    expect(bob.exec({ type: 'setHeaderFooterOptions', titlePage: true }).ok).toBe(true);
    converged();
    const first = bob.getHeaderFooterState()?.rId;
    expect(bob.getHeaderFooterState()?.variant).toBe('first');
    expect(first).not.toBe('rHeader');
    expect(alice.getHeaderFooterState()?.rId).toBe(first);
    expect(alice.getHeaderFooterState()?.variant).toBe('first');

    // Undo and redo before anyone types: both editors follow page 1 each time.
    expect(bob.exec({ type: 'undo' }).ok).toBe(true);
    converged();
    expect(bob.getHeaderFooterState()?.rId).toBe('rHeader');
    expect(alice.getHeaderFooterState()?.rId).toBe('rHeader');
    expect(bob.exec({ type: 'redo' }).ok).toBe(true);
    converged();
    const again = bob.getHeaderFooterState()?.rId;
    expect(again).not.toBe('rHeader');
    expect(alice.getHeaderFooterState()?.rId).toBe(again);

    // Both type into the first-page header at once; the default header keeps its text.
    expect(alice.exec({ type: 'insertText', text: 'Qq' }).ok).toBe(true);
    expect(bob.exec({ type: 'insertText', text: 'Zz' }).ok).toBe(true);
    converged();
    const typed = alice
      .findMatches('Qq')
      .concat(alice.findMatches('Zz'))
      .map((match) => (match.scope?.kind === 'headerFooter' ? match.scope.rId : ''));
    expect(new Set(typed)).toEqual(new Set([again!]));
    expect(alice.findMatches('Shared')).toHaveLength(1);

    // Bob turns the option off: both editors return to the default header of page 1.
    expect(bob.exec({ type: 'setHeaderFooterOptions', titlePage: false }).ok).toBe(true);
    converged();
    expect(bob.getHeaderFooterState()?.rId).toBe('rHeader');
    expect(alice.getHeaderFooterState()?.rId).toBe('rHeader');
  });

  test('the other editor follows when the option and the new part arrive in separate updates', async () => {
    const { alice, bob, peers } = await pair();
    openHeader(alice);
    openHeader(bob);
    // Bob's commit sends the option and the new part as two updates. Alice lays out after each.
    const held: Uint8Array[] = [];
    const hold = (update: Uint8Array, origin: unknown) => {
      if (origin !== 'relay') held.push(update);
    };
    peers.bob.ydoc.on('update', hold);
    peers.pause();
    expect(bob.exec({ type: 'setHeaderFooterOptions', titlePage: true }).ok).toBe(true);
    peers.bob.room.session.flushPendingJournals();
    peers.bob.ydoc.off('update', hold);
    expect(held.length).toBeGreaterThan(1);
    for (const update of held) {
      Y.applyUpdate(peers.alice.ydoc, update, 'relay');
      peers.alice.room.session.flushPendingJournals();
      alice.surface!.layout();
    }
    expect(alice.getHeaderFooterState()?.variant).toBe('first');
    expect(alice.getHeaderFooterState()?.rId).toBe(bob.getHeaderFooterState()?.rId);
    // Alice's caret is in the new first-page header that her page 1 shows.
    const caret = alice.getSelectionRange();
    expect(caret?.scope).toEqual({ kind: 'headerFooter', rId: bob.getHeaderFooterState()!.rId! });
    // The relay holds the same updates; Yjs ignores the copies that it already has.
    peers.resume();
  });

  test('a header created later does not take the caret after the reader types', async () => {
    const { alice, bob, peers } = await pair();
    const sync = () => {
      peers.alice.room.session.flushPendingJournals();
      peers.bob.room.session.flushPendingJournals();
      alice.surface!.layout();
      bob.surface!.layout();
    };
    openHeader(alice);
    // Bob turns the option on without a header open, so no first-page header exists yet.
    expect(bob.exec({ type: 'setHeaderFooterOptions', sectionIndex: 0, titlePage: true }).ok).toBe(
      true
    );
    sync();
    expect(alice.getHeaderFooterState()?.rId).toBe('rHeader');
    expect(alice.exec({ type: 'insertText', text: 'Aa' }).ok).toBe(true);
    sync();
    // Later, in a separate action, Bob creates the first-page header.
    expect(bob.exec({ type: 'editHeaderFooter', position: 'header', variant: 'first' }).ok).toBe(
      true
    );
    expect(bob.exec({ type: 'exitHeaderFooter' }).ok).toBe(true);
    sync();
    expect(alice.getHeaderFooterState()?.rId).toBe('rHeader');
    expect(alice.getSelectionRange()?.head.offset).toBe(2);
  });
});
