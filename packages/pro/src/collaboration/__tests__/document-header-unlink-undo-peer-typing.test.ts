/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// A peer's undo of Unlink from previous (`w:headerReference`, CT_HdrFtrRef, ECMA-376 Part 1
// §17.10.5) keeps what another participant typed in the copy that the Unlink made.
import { afterEach, describe, expect, setSystemTime, test } from 'bun:test';
import { GlobalRegistrator } from '@happy-dom/global-registrator';
import { createDocxEditor } from '@docx-editor.dev/core/editor';
import { collaborationModule } from '../collaboration-module.ts';
import { createPeerHarness, zipDocument } from './document-peer-support.ts';
import { packageFingerprint, saveReopenDigest } from './document-support.ts';

if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();
const harness = createPeerHarness('header-unlink-undo-peer-typing', { offlineEditing: true });
type Editor = ReturnType<typeof createDocxEditor>;
const editors: Editor[] = [];
afterEach(() => {
  for (const editor of editors.splice(0)) editor.destroy();
  document.body.replaceChildren();
  harness.cleanup();
});

let now = 1_800_000_000_000;
function later(): void {
  now += 2_000;
  setSystemTime(new Date(now));
}

const R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const REL = 'http://schemas.openxmlformats.org/package/2006/relationships';
const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';

async function pair() {
  const peers = await harness.pair(
    zipDocument(
      '<w:p><w:pPr><w:sectPr><w:headerReference w:type="default" r:id="rHeader"/>' +
        '<w:type w:val="nextPage"/></w:sectPr></w:pPr><w:r><w:t>one</w:t></w:r></w:p>' +
        '<w:p><w:r><w:t>two</w:t></w:r></w:p><w:sectPr><w:type w:val="nextPage"/></w:sectPr>',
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
  function synced() {
    peers.alice.room.session.flushPendingJournals();
    peers.bob.room.session.flushPendingJournals();
    alice.surface!.layout();
    bob.surface!.layout();
  }
  function converged() {
    synced();
    const left = alice.surface!.session.currentPackage();
    const right = bob.surface!.session.currentPackage();
    expect(packageFingerprint(right)).toBe(packageFingerprint(left));
    expect(saveReopenDigest(right)).toEqual(saveReopenDigest(left));
  }
  return { alice, bob, converged, synced, pause: peers.pause, resume: peers.resume };
}

const headerTexts = (editor: Editor, text: string) =>
  editor.findMatches(text).filter((match) => match.scope?.kind === 'headerFooter');

const openSecondHeader = (editor: Editor) =>
  expect(editor.exec({ type: 'editHeaderFooter', position: 'header', sectionIndex: 1 }).ok).toBe(
    true
  );

describe("a peer's undo of Unlink", () => {
  test('keeps what another participant typed in the copied header, and says why', async () => {
    const { alice, bob, converged } = await pair();
    openSecondHeader(alice);
    openSecondHeader(bob);
    later();
    expect(bob.exec({ type: 'insertText', text: 'B' }).ok).toBe(true);
    later();
    expect(bob.exec({ type: 'unlinkHeaderFooterFromPrevious' }).ok).toBe(true);
    converged();
    // Alice opens the header that section 2 now shows: Bob's copy.
    alice.exec({ type: 'exitHeaderFooter' });
    openSecondHeader(alice);
    const copy = bob.getHeaderFooterState()?.rId;
    expect(copy).not.toBe('rHeader');
    expect(alice.getHeaderFooterState()?.rId).toBe(copy);
    later();
    expect(alice.exec({ type: 'insertText', text: 'Typed' }).ok).toBe(true);
    converged();
    expect(headerTexts(bob, 'TypedBShared')).toHaveLength(1);

    later();
    expect(bob.exec({ type: 'undo' }).ok).toBe(true);
    converged();
    // The Unlink stays, so Alice's typing still shows, on both editors.
    expect(headerTexts(alice, 'TypedBShared')).toHaveLength(1);
    expect(headerTexts(bob, 'TypedBShared')).toHaveLength(1);
    expect(bob.snapshot().lastRejection).toBe(
      'another participant edited this content, so it cannot be undone'
    );

    // The refused step left Bob's history: the next undo takes back his own earlier typing,
    // in the shared header of section 1.
    later();
    expect(bob.exec({ type: 'undo' }).ok).toBe(true);
    converged();
    expect(headerTexts(alice, 'BShared').map((match) => match.scope)).toEqual([
      { kind: 'headerFooter', rId: copy! },
    ]);
  });

  test("a peer's undo of a new footer keeps what another participant typed in it", async () => {
    const { alice, bob, synced } = await pair();
    later();
    // Section 1 has no footer: opening it creates one, as one undo step.
    expect(bob.exec({ type: 'editHeaderFooter', position: 'footer' }).ok).toBe(true);
    synced();
    const footer = bob.getHeaderFooterState()?.rId;
    expect(alice.exec({ type: 'editHeaderFooter', position: 'footer' }).ok).toBe(true);
    expect(alice.getHeaderFooterState()?.rId).toBe(footer);
    later();
    expect(alice.exec({ type: 'insertText', text: 'Foot' }).ok).toBe(true);
    synced();
    later();
    expect(bob.exec({ type: 'undo' }).ok).toBe(true);
    synced();
    expect(headerTexts(alice, 'Foot')).toHaveLength(1);
    expect(headerTexts(bob, 'Foot')).toHaveLength(1);
    expect(bob.snapshot().lastRejection).toBe(
      'another participant edited this content, so it cannot be undone'
    );
  });

  test('undoes an Unlink whose copy only its own author edited', async () => {
    const { alice, bob, converged } = await pair();
    openSecondHeader(alice);
    openSecondHeader(bob);
    later();
    expect(bob.exec({ type: 'unlinkHeaderFooterFromPrevious' }).ok).toBe(true);
    converged();
    expect(bob.getHeaderFooterState()?.inherited).toBe(false);
    later();
    expect(bob.exec({ type: 'undo' }).ok).toBe(true);
    converged();
    expect(bob.snapshot().lastRejection ?? null).toBeNull();
    expect(headerTexts(alice, 'Shared').map((match) => match.scope)).toEqual([
      { kind: 'headerFooter', rId: 'rHeader' },
    ]);
  });

  test("an undo of Alice's own typing in the copy keeps Bob's Unlink undoable", async () => {
    const { alice, bob, converged } = await pair();
    openSecondHeader(alice);
    openSecondHeader(bob);
    later();
    expect(bob.exec({ type: 'unlinkHeaderFooterFromPrevious' }).ok).toBe(true);
    converged();
    alice.exec({ type: 'exitHeaderFooter' });
    openSecondHeader(alice);
    later();
    expect(alice.exec({ type: 'insertText', text: 'Typed' }).ok).toBe(true);
    converged();
    later();
    expect(alice.exec({ type: 'undo' }).ok).toBe(true);
    converged();
    // Nothing Alice wrote is live in the copy any more, so Bob's undo goes through.
    later();
    expect(bob.exec({ type: 'undo' }).ok).toBe(true);
    converged();
    expect(bob.snapshot().lastRejection ?? null).toBeNull();
    expect(headerTexts(bob, 'Shared').map((match) => match.scope)).toEqual([
      { kind: 'headerFooter', rId: 'rHeader' },
    ]);
  });

  test('an undo made offline, before the peer typing arrives, converges on reconnect', async () => {
    const { alice, bob, converged, pause, resume } = await pair();
    openSecondHeader(bob);
    later();
    expect(bob.exec({ type: 'unlinkHeaderFooterFromPrevious' }).ok).toBe(true);
    converged();
    alice.exec({ type: 'exitHeaderFooter' });
    openSecondHeader(alice);
    pause();
    later();
    expect(alice.exec({ type: 'insertText', text: 'Typed' }).ok).toBe(true);
    // Bob has not seen Alice's typing, so his undo removes the copy, as a deletion of a
    // paragraph that a peer types in removes that typing too.
    later();
    expect(bob.exec({ type: 'undo' }).ok).toBe(true);
    resume();
    converged();
    // Section 2 shows the shared header again on both editors.
    expect(headerTexts(alice, 'Typed')).toHaveLength(0);
    expect(headerTexts(bob, 'Shared').length).toBeGreaterThan(0);
  });
});
