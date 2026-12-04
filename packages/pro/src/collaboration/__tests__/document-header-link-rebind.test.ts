/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// A peer's Unlink, or its undo, changes the part that a section's header uses
// (`w:headerReference`, CT_HdrFtrRef, ECMA-376 Part 1 §17.10.5). Another editor with that
// section's header open follows the section to its new part, so its typing lands in the
// header that the section shows, and the two editors converge.
import { afterEach, describe, expect, test } from 'bun:test';
import { GlobalRegistrator } from '@happy-dom/global-registrator';
import { createDocxEditor } from '@docx-editor.dev/core/editor';
import { collaborationModule } from '../collaboration-module.ts';
import { createPeerHarness, zipDocument } from './document-peer-support.ts';
import { packageFingerprint, saveReopenDigest } from './document-support.ts';

if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();
const harness = createPeerHarness('header-link-rebind-room', { offlineEditing: true });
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
  return { alice, bob, converged };
}

const openSecondHeader = (editor: Editor) =>
  expect(editor.exec({ type: 'editHeaderFooter', position: 'header', sectionIndex: 1 }).ok).toBe(
    true
  );

const headerRIds = (editor: Editor, text: string) =>
  editor
    .findMatches(text)
    .filter((match) => match.scope?.kind === 'headerFooter')
    .map((match) => (match.scope?.kind === 'headerFooter' ? match.scope.rId : ''));

describe('header link and unlink from a peer', () => {
  test("a peer's Unlink moves the open header to the section's new part", async () => {
    const { alice, bob, converged } = await pair();
    openSecondHeader(alice);
    openSecondHeader(bob);
    expect(alice.getHeaderFooterState()?.rId).toBe('rHeader');

    expect(bob.exec({ type: 'unlinkHeaderFooterFromPrevious' }).ok).toBe(true);
    converged();
    const copy = bob.getHeaderFooterState()?.rId;
    expect(copy).not.toBe('rHeader');
    expect(alice.getHeaderFooterState()?.rId).toBe(copy);
    expect(alice.getHeaderFooterState()?.sectionIndex).toBe(1);

    // Bob undoes the Unlink before anyone types in the copy: both editors follow section 2 back
    // to the shared part, and Alice's typing lands there.
    expect(bob.exec({ type: 'undo' }).ok).toBe(true);
    converged();
    expect(bob.getHeaderFooterState()?.rId).toBe('rHeader');
    expect(alice.getHeaderFooterState()?.rId).toBe('rHeader');
    expect(alice.exec({ type: 'insertText', text: 'Z' }).ok).toBe(true);
    converged();
    expect(bob.findMatches('ZShared')).toHaveLength(1);

    // Bob redoes the Unlink: both editors follow section 2 to the copy again.
    expect(bob.exec({ type: 'redo' }).ok).toBe(true);
    converged();
    const again = bob.getHeaderFooterState()?.rId;
    expect(again).not.toBe('rHeader');
    expect(alice.getHeaderFooterState()?.rId).toBe(again);

    // Alice types into the copy that section 2 shows; section 1 keeps its header.
    expect(alice.exec({ type: 'insertText', text: 'Typed' }).ok).toBe(true);
    converged();
    expect(headerRIds(bob, 'Typed')).toEqual([again!]);
    expect(headerRIds(bob, 'ZShared')).toEqual(['rHeader']);

    // Now an undo of the Unlink would drop Alice's typing, so it is refused (#2506): both
    // editors stay on the copy.
    expect(bob.exec({ type: 'undo' }).ok).toBe(true);
    converged();
    expect(bob.snapshot().lastRejection).toBe(
      'another participant edited this content, so it cannot be undone'
    );
    expect(bob.getHeaderFooterState()?.rId).toBe(again);
    expect(alice.getHeaderFooterState()?.rId).toBe(again);
  });
});
