/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// Removing a header or footer from a section deletes its `w:headerReference` (ECMA-376 Part 1
// §17.10.5) or `w:footerReference` (§17.10.2), both `CT_HdrFtrRef`, from the `w:sectPr`
// (§17.6.18). When no other reference names the Header part (`hdr`, §17.10.4), the part goes,
// with the main document's relationship to it and its content-type override. Every
// collaborator, one that joins later, and an undo see the same package.

import { afterEach, describe, expect, test } from 'bun:test';
import { strFromU8, unzipSync } from 'fflate';
import { writeOoxmlPackage, type OoxmlPackage } from '@docx-editor.dev/core/store';
import { createPeerHarness, zipDocument, type Peer } from './document-peer-support.ts';
import { packageFingerprint } from './document-support.ts';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const REL = 'http://schemas.openxmlformats.org/package/2006/relationships';
const R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const HEADER_TYPE = 'application/vnd.openxmlformats-officedocument.wordprocessingml.header+xml';
const header = (text: string) =>
  `<w:hdr xmlns:w="${W}"><w:p><w:r><w:t>${text}</w:t></w:r></w:p></w:hdr>`;

/** Two sections: the first names header1.xml, the second names `secondRef`. */
function document_(secondRef: string): Uint8Array {
  return zipDocument(
    '<w:p><w:pPr><w:sectPr><w:headerReference w:type="default" r:id="rId7"/></w:sectPr></w:pPr>' +
      '<w:r><w:t>one</w:t></w:r></w:p>' +
      `<w:p><w:r><w:t>two</w:t></w:r></w:p><w:sectPr>${secondRef}</w:sectPr>`,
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
        // The header's own relationships go with it.
        'word/_rels/header2.xml.rels':
          `<Relationships xmlns="${REL}"><Relationship Id="rId1" Type="${R}/hyperlink" ` +
          'Target="https://example.com/" TargetMode="External"/></Relationships>',
      },
    }
  );
}

/** What a saved copy holds of header2.xml: the part, the relationship, and the override. */
function secondHeader(pkg: OoxmlPackage) {
  const files = unzipSync(writeOoxmlPackage(pkg));
  const text = (name: string) => (files[name] ? strFromU8(files[name]!) : '');
  return {
    part: 'word/header2.xml' in files,
    ownRelationships: 'word/_rels/header2.xml.rels' in files,
    relationship: text('word/_rels/document.xml.rels').includes('header2.xml'),
    override: text('[Content_Types].xml').includes('/word/header2.xml'),
  };
}

const GONE = { part: false, ownRelationships: false, relationship: false, override: false };
const KEPT = { part: true, ownRelationships: true, relationship: true, override: true };
const SECOND = '<w:headerReference w:type="default" r:id="rId8"/>';

for (const [name, op] of [
  ['delete the header', { op: 'deleteHeaderFooter', sectionIndex: 1 }],
  ['link the header to the previous section', { op: 'linkToPrevious', sectionIndex: 1 }],
] as const) {
  describe(name, () => {
    const harness = createPeerHarness(`hf-part-removal-${op.op}`, { offlineEditing: true });
    afterEach(() => harness.cleanup());
    const remove = (peer: Peer) =>
      peer.store.applyLifecycleOp({ ...op, kind: 'header', variant: 'default' });
    const flush = (...peers: Peer[]) => {
      for (const peer of peers) peer.room.session.flushPendingJournals();
    };
    const expectBoth = (alice: Peer, bob: Peer, expected: typeof GONE) => {
      flush(alice, bob);
      expect(secondHeader(harness.packageOf(alice))).toEqual(expected);
      expect(secondHeader(harness.packageOf(bob))).toEqual(expected);
      expect(packageFingerprint(harness.packageOf(alice))).toBe(
        packageFingerprint(harness.packageOf(bob))
      );
    };

    test('the part, its relationship, and its override go for every collaborator', async () => {
      const { alice, bob } = await harness.pair(document_(SECOND));
      expect(remove(alice).ok).toBe(true);
      expectBoth(alice, bob, GONE);
      const carol = await harness.join(bob, 'carol');
      expect(secondHeader(harness.packageOf(carol))).toEqual(GONE);
      // The first section's header stays.
      expect(harness.packageOf(bob).parts.has('/word/header1.xml')).toBe(true);
      expect(alice.room.session.undo()).toBe(true);
      expectBoth(alice, bob, KEPT);
      // A replica that joins after the undo, from the persisted state, holds the part again.
      const dave = await harness.join(bob, 'dave');
      expect(secondHeader(harness.packageOf(dave))).toEqual(KEPT);
      expect(alice.room.session.redo()).toBe(true);
      expectBoth(alice, bob, GONE);
      expect(secondHeader(harness.packageOf(dave))).toEqual(GONE);
      const erin = await harness.join(alice, 'erin');
      expect(secondHeader(harness.packageOf(erin))).toEqual(GONE);
    });

    test('a collaborator types in the header while it is removed', async () => {
      const { alice, bob, pause, resume } = await harness.pair(document_(SECOND));
      pause();
      expect(remove(alice).ok).toBe(true);
      const story = { kind: 'headerFooter', rId: 'rId8' } as const;
      harness.apply(
        bob,
        [
          {
            op: 'insertText',
            paragraphId: harness.paragraphIdAt(bob, 0, story),
            offset: 0,
            text: 'X',
          },
        ],
        story
      );
      flush(alice, bob);
      resume();
      flush(alice, bob);
      expect(packageFingerprint(harness.packageOf(alice))).toBe(
        packageFingerprint(harness.packageOf(bob))
      );
      expect(secondHeader(harness.packageOf(alice)).relationship).toBe(
        secondHeader(harness.packageOf(alice)).part
      );
    });

    test('a part another section still names stays', async () => {
      const { alice, bob } = await harness.pair(
        document_('<w:headerReference w:type="default" r:id="rId7"/>')
      );
      const shared = { ...op, sectionIndex: 1, kind: 'header', variant: 'default' } as const;
      expect(alice.store.applyLifecycleOp(shared).ok).toBe(true);
      flush(alice, bob);
      expect(harness.packageOf(bob).parts.has('/word/header1.xml')).toBe(true);
      expect(packageFingerprint(harness.packageOf(alice))).toBe(
        packageFingerprint(harness.packageOf(bob))
      );
    });
  });
}
