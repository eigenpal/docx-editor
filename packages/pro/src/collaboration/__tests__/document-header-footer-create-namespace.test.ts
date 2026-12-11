/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// Creating the first header or footer adds a `w:headerReference` (ECMA-376 Part 1 §17.10.5) or
// a `w:footerReference` (§17.10.2), both `CT_HdrFtrRef`, to the `w:sectPr`. Its `r:id` names
// the relationship (Part 2, Open Packaging Conventions) in the relationships namespace. When the
// main part's root does not declare `xmlns:r`, the create adds the binding on the root, and every
// collaborator must receive that binding with the reference, or its replica refuses the main part.
// An undo keeps the binding, because a later reference from another collaborator can depend on it.

import { afterEach, describe, expect, test } from 'bun:test';
import { strFromU8, unzipSync } from 'fflate';
import { writeOoxmlPackage, type OoxmlPackage } from '@docx-editor.dev/core/store';
import { createPeerHarness, zipDocument, W, type Peer } from './document-peer-support.ts';
import { packageFingerprint } from './document-support.ts';

const R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';

/** A main part whose root declares only `xmlns:w`, like the collaboration example's document. */
function withoutRelationshipNamespace(): Uint8Array {
  return zipDocument('', {
    extraXml: {
      'word/document.xml':
        `<w:document xmlns:w="${W}"><w:body>` +
        '<w:p><w:r><w:t>Body text.</w:t></w:r></w:p>' +
        '<w:sectPr><w:pgSz w:w="12240" w:h="15840"/></w:sectPr>' +
        '</w:body></w:document>',
    },
  });
}

function savedMainPart(pkg: OoxmlPackage): string {
  return strFromU8(unzipSync(writeOoxmlPackage(pkg))['word/document.xml']!);
}

describe('creating a header or footer in a main part without xmlns:r', () => {
  const harness = createPeerHarness('hf-create-namespace-room', { offlineEditing: true });
  afterEach(() => harness.cleanup());
  const flush = (...peers: Peer[]) => {
    for (const peer of peers) peer.room.session.flushPendingJournals();
  };
  const expectConverged = (...peers: Peer[]) => {
    flush(...peers);
    for (const peer of peers) expect(peer.room.session.status()).toBe('ready');
    const [first, ...rest] = peers.map((peer) => packageFingerprint(harness.packageOf(peer)));
    for (const fingerprint of rest) expect(fingerprint).toBe(first!);
  };

  for (const kind of ['header', 'footer'] as const) {
    const reference = kind === 'header' ? 'w:headerReference' : 'w:footerReference';

    test(`the ${kind} and its reference reach every collaborator`, async () => {
      const { alice, bob } = await harness.pair(withoutRelationshipNamespace());
      const created = alice.store.applyLifecycleOp({
        op: 'createHeaderFooter',
        sectionIndex: 0,
        kind,
        variant: 'default',
      });
      expect(created.ok).toBe(true);
      expectConverged(alice, bob);
      for (const peer of [alice, bob]) {
        const xml = savedMainPart(harness.packageOf(peer));
        expect(xml).toContain(`xmlns:r="${R}"`);
        expect(xml).toMatch(new RegExp(`<${reference} r:id="rId\\d+" w:type="default"/>`));
      }
      // A collaborator that joins from the shared state holds the same package.
      const carol = await harness.join(bob, 'carol');
      expectConverged(alice, bob, carol);
      expect(savedMainPart(harness.packageOf(carol))).toContain(`xmlns:r="${R}"`);

      // Undo takes the reference out everywhere; redo puts it back with its binding.
      expect(alice.room.session.undo()).toBe(true);
      expectConverged(alice, bob, carol);
      expect(savedMainPart(harness.packageOf(bob))).not.toContain(reference);
      expect(alice.room.session.redo()).toBe(true);
      expectConverged(alice, bob, carol);
      expect(savedMainPart(harness.packageOf(bob))).toContain(`<${reference} `);
    });
  }

  test('a text watermark creates the first header for every collaborator', async () => {
    const { alice, bob } = await harness.pair(withoutRelationshipNamespace());
    const applied = alice.store.applyLifecycleOp({
      op: 'setWatermark',
      watermark: {
        kind: 'text',
        text: 'DRAFT',
        fontFamily: 'Calibri',
        fontSizePt: null,
        bold: false,
        italic: false,
        colorHex: 'C0C0C0',
        opacity: 0.5,
        diagonal: true,
        widthPt: 400,
        heightPt: 200,
      },
    });
    expect(applied.ok).toBe(true);
    expectConverged(alice, bob);
    const xml = savedMainPart(harness.packageOf(bob));
    expect(xml).toContain(`xmlns:r="${R}"`);
    expect(xml).toContain('<w:headerReference ');
  });

  const create = (peer: Peer, kind: 'header' | 'footer') =>
    expect(
      peer.store.applyLifecycleOp({
        op: 'createHeaderFooter',
        sectionIndex: 0,
        kind,
        variant: 'default',
      }).ok
    ).toBe(true);
  const references = (peer: Peer) =>
    ['w:headerReference', 'w:footerReference'].filter((name) =>
      savedMainPart(harness.packageOf(peer)).includes(`<${name} `)
    );

  test('both collaborators create the first header and footer at the same time', async () => {
    const { alice, bob, pause, resume } = await harness.pair(withoutRelationshipNamespace());
    pause();
    create(alice, 'header');
    create(bob, 'footer');
    flush(alice, bob);
    resume();
    expectConverged(alice, bob);
    expect(savedMainPart(harness.packageOf(alice))).toContain(`xmlns:r="${R}"`);
    expect(references(alice)).toEqual(['w:headerReference', 'w:footerReference']);
    // Each undo takes out only its own reference: the binding the other one needs stays.
    expect(alice.room.session.undo()).toBe(true);
    expectConverged(alice, bob);
    expect(references(bob)).toEqual(['w:footerReference']);
    expect(bob.room.session.undo()).toBe(true);
    expectConverged(alice, bob);
    expect(references(alice)).toEqual([]);
  });

  test('undo of the create that added the binding keeps a later reference valid', async () => {
    const { alice, bob } = await harness.pair(withoutRelationshipNamespace());
    create(alice, 'header');
    expectConverged(alice, bob);
    // Bob's create finds `xmlns:r` already declared and adds no binding of its own.
    create(bob, 'footer');
    expectConverged(alice, bob);
    expect(alice.room.session.undo()).toBe(true);
    expectConverged(alice, bob);
    expect(references(bob)).toEqual(['w:footerReference']);
    expect(savedMainPart(harness.packageOf(bob))).toContain(`xmlns:r="${R}"`);
    expect(alice.room.session.redo()).toBe(true);
    expectConverged(alice, bob);
    expect(references(alice)).toEqual(['w:headerReference', 'w:footerReference']);
  });
});
