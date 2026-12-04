/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// A collaborator removes a section break while another participant edits that section's
// header. The paragraph's `w:sectPr` (ECMA-376 Part 1 §17.6.18, `CT_SectPr`) goes with its
// `w:headerReference` (§17.10.5, `CT_HdrFtrRef`), and the header part that nothing references
// any more goes too. The editing participant leaves the removed story for the header that its
// section now uses, so the next keystroke lands in the document instead of being dropped.
import { afterEach, describe, expect, test } from 'bun:test';
import { GlobalRegistrator } from '@happy-dom/global-registrator';
import { createDocxEditor } from '@docx-editor.dev/core/editor';
import { collaborationModule } from '../collaboration-module.ts';
import { createPeerHarness, zipDocument } from './document-peer-support.ts';
import { packageFingerprint } from './document-support.ts';

if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();
const harness = createPeerHarness('section-break-header-removed-while-open', {
  offlineEditing: true,
});
type Editor = ReturnType<typeof createDocxEditor>;
const editors: Editor[] = [];
afterEach(() => {
  for (const editor of editors.splice(0)) editor.destroy();
  document.body.replaceChildren();
  harness.cleanup();
});

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const REL = 'http://schemas.openxmlformats.org/package/2006/relationships';
const R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const HEADER_TYPE = 'application/vnd.openxmlformats-officedocument.wordprocessingml.header+xml';
const header = (text: string) =>
  `<w:hdr xmlns:w="${W}"><w:p><w:r><w:t>${text}</w:t></w:r></w:p></w:hdr>`;
const PAGE =
  '<w:pgSz w:w="12240" w:h="15840"/><w:pgMar w:top="1440" w:right="1440" w:bottom="1440" ' +
  'w:left="1440" w:header="720" w:footer="720" w:gutter="0"/>';

/** Two sections: the first names header1.xml, the second its own header2.xml. */
async function pair() {
  const peers = await harness.pair(
    zipDocument(
      `<w:p><w:pPr><w:sectPr><w:headerReference w:type="default" r:id="rId7"/>${PAGE}` +
        '</w:sectPr></w:pPr><w:r><w:t>one</w:t></w:r></w:p>' +
        '<w:p><w:r><w:t>two</w:t></w:r></w:p>' +
        `<w:sectPr><w:headerReference w:type="default" r:id="rId8"/>${PAGE}</w:sectPr>`,
      {
        documentRels:
          `<Relationships xmlns="${REL}">` +
          `<Relationship Id="rId7" Type="${R}/header" Target="header1.xml"/>` +
          `<Relationship Id="rId8" Type="${R}/header" Target="header2.xml"/></Relationships>`,
        overrides:
          `<Override PartName="/word/header1.xml" ContentType="${HEADER_TYPE}"/>` +
          `<Override PartName="/word/header2.xml" ContentType="${HEADER_TYPE}"/>`,
        extraXml: {
          'word/header1.xml': header('First'),
          'word/header2.xml': header('Second'),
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
  const sync = () => {
    peers.alice.room.session.flushPendingJournals();
    peers.bob.room.session.flushPendingJournals();
    alice.surface!.layout();
    bob.surface!.layout();
  };
  return { alice, bob, sync };
}

/** Open the first section's header and put the caret at the end of "First". */
function openFirstHeader(editor: Editor): void {
  expect(editor.surface!.setActiveScope({ kind: 'headerFooter', rId: 'rId7' })).toBe(true);
  const match = editor.findMatches('First')[0]!;
  const end = { paragraphId: match.blockId, offset: match.start + match.length };
  editor.surface!.setSelection({ anchor: end, head: end });
}

/** Alice removes the break at the end of "one" from the body. */
function removeBreak(editor: Editor): void {
  expect(editor.surface!.setActiveScope({ kind: 'body' })).toBe(true);
  const paragraphId = editor.surface!.session.paragraphIds()[0]!;
  const end = { paragraphId, offset: 'one'.length };
  editor.surface!.setSelection({ anchor: end, head: end });
  expect(editor.exec({ type: 'removeSectionBreak' }).ok).toBe(true);
}

const partNames = (editor: Editor) =>
  [...editor.surface!.session.currentPackage().parts.keys()].filter((name) =>
    name.startsWith('/word/header')
  );

describe('a collaborator removes the section break of the open header', () => {
  // The first section's text now belongs to the second section, so the open band rebinds to
  // the header that section uses (#2472), and the caret stays in an open header.
  test('the editing participant follows the section header and the next keystroke lands', async () => {
    const { alice, bob, sync } = await pair();
    openFirstHeader(bob);
    removeBreak(alice);
    sync();
    expect(partNames(bob)).toEqual(['/word/header2.xml']);
    expect(bob.surface!.activeScope()).toEqual({ kind: 'headerFooter', rId: 'rId8' });
    expect(bob.exec({ type: 'insertText', text: 'Z' })).toMatchObject({ ok: true, changed: true });
    sync();
    expect(packageFingerprint(bob.surface!.session.currentPackage())).toBe(
      packageFingerprint(alice.surface!.session.currentPackage())
    );
    expect(alice.findMatches('Z')).toHaveLength(1);
  });

  test('undo brings the header back and the participant can edit it again', async () => {
    const { alice, bob, sync } = await pair();
    openFirstHeader(bob);
    removeBreak(alice);
    sync();
    expect(bob.surface!.activeScope()).toEqual({ kind: 'headerFooter', rId: 'rId8' });
    expect(alice.exec({ type: 'undo' }).ok).toBe(true);
    sync();
    openFirstHeader(bob);
    expect(bob.exec({ type: 'insertText', text: '!' })).toMatchObject({ ok: true, changed: true });
    sync();
    expect(alice.findMatches('First!')).toHaveLength(1);
  });

  test('a participant editing the header that stays keeps editing it', async () => {
    const { alice, bob, sync } = await pair();
    expect(bob.surface!.setActiveScope({ kind: 'headerFooter', rId: 'rId8' })).toBe(true);
    removeBreak(alice);
    sync();
    expect(bob.surface!.activeScope()).toEqual({ kind: 'headerFooter', rId: 'rId8' });
  });
});
