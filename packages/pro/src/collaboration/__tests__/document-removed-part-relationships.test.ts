/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// A participant adds a relationship (`Relationship`, ECMA-376 Part 2 §6.5.3.4) to a Header
// part (`hdr`, Part 1 §17.10.4) while another participant removes that part, by deleting the
// section's `w:headerReference` (§17.10.5, `CT_HdrFtrRef`) or linking it to the previous
// section. The relationships of a removed part go with it on every replica, on one that joins
// later from the saved room state, and in a saved copy. An undo of the removal puts the part
// back with the relationship the other participant added. A Relationships part that the file
// held without its part stays as the file had it.

import { afterEach, describe, expect, test } from 'bun:test';
import { strFromU8, unzipSync } from 'fflate';
import {
  withRelationship,
  withPart,
  writeOoxmlPackage,
  type OoxmlPackage,
} from '@docx-editor.dev/core/store';
import { createPeerHarness, zipDocument, type Peer } from './document-peer-support.ts';
import { loadPackage, packageFingerprint } from './document-support.ts';
import { PACKAGE_PARTS_KEY } from '../document/schema.ts';
import { recordsOf } from './room-records-support.ts';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const REL = 'http://schemas.openxmlformats.org/package/2006/relationships';
const R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const HEADER_TYPE = 'application/vnd.openxmlformats-officedocument.wordprocessingml.header+xml';
const HEADER2 = '/word/header2.xml';
const header = (text: string) =>
  `<w:hdr xmlns:w="${W}"><w:p><w:r><w:t>${text}</w:t></w:r></w:p></w:hdr>`;
const hyperlinks = (ids: readonly string[]) =>
  `<Relationships xmlns="${REL}">` +
  ids
    .map(
      (id) =>
        `<Relationship Id="${id}" Type="${R}/hyperlink" Target="https://example.com/${id}" ` +
        'TargetMode="External"/>'
    )
    .join('') +
  '</Relationships>';

/** Two sections with a header each; header2.xml has relationships of its own when `owned`. */
function document_(owned: boolean, extra: Record<string, string> = {}): Uint8Array {
  return zipDocument(
    '<w:p><w:pPr><w:sectPr><w:headerReference w:type="default" r:id="rId7"/></w:sectPr></w:pPr>' +
      '<w:r><w:t>one</w:t></w:r></w:p><w:p><w:r><w:t>two</w:t></w:r></w:p>' +
      '<w:sectPr><w:headerReference w:type="default" r:id="rId8"/></w:sectPr>',
    {
      documentRels:
        `<Relationships xmlns="${REL}">` +
        `<Relationship Id="rId7" Type="${R}/header" Target="header1.xml"/>` +
        `<Relationship Id="rId8" Type="${R}/header" Target="header2.xml"/></Relationships>`,
      overrides:
        `<Override PartName="/word/header1.xml" ContentType="${HEADER_TYPE}"/>` +
        `<Override PartName="${HEADER2}" ContentType="${HEADER_TYPE}"/>`,
      extraXml: {
        'word/header1.xml': header('First'),
        'word/header2.xml': header('Second'),
        ...(owned ? { 'word/_rels/header2.xml.rels': hyperlinks(['rId1']) } : {}),
        ...extra,
      },
    }
  );
}

/** `pkg` with an empty Relationships part for `owner`, as the first relationship adds. */
function withRelationshipsPart(pkg: OoxmlPackage, owner = HEADER2): OoxmlPackage {
  const cut = owner.lastIndexOf('/');
  const name = `${owner.slice(0, cut)}/_rels/${owner.slice(cut + 1)}.rels`;
  if (pkg.parts.has(name)) return pkg;
  const shape = pkg.parts.get('/word/_rels/document.xml.rels')!;
  return withPart(pkg, {
    ...shape,
    id: name,
    name,
    root: { ...shape.root, id: `${name}#root`, children: [] } as OoxmlPackage['parts'] extends Map<
      string,
      infer P
    >
      ? P extends { root: infer N }
        ? N
        : never
      : never,
  });
}

/** The saved copy's files, and the relationship IDs it holds for header2.xml. */
function saved(pkg: OoxmlPackage) {
  const files = unzipSync(writeOoxmlPackage(pkg));
  const rels = files['word/_rels/header2.xml.rels'];
  return {
    files,
    part: 'word/header2.xml' in files,
    ownIds: rels ? [...strFromU8(rels).matchAll(/Id="([^"]+)"/g)].map((match) => match[1]) : null,
  };
}

for (const order of [
  { alice: 1, bob: 2 },
  { alice: 2, bob: 1 },
]) {
  for (const [name, op] of [
    ['delete the header', { op: 'deleteHeaderFooter', sectionIndex: 1 }],
    ['link the header to the previous section', { op: 'linkToPrevious', sectionIndex: 1 }],
  ] as const) {
    describe(`client ids alice ${order.alice}, bob ${order.bob}: ${name}`, () => {
      const harness = createPeerHarness(
        `removed-part-rels-${op.op}-${order.alice}`,
        { offlineEditing: true },
        order
      );
      afterEach(() => harness.cleanup());
      const flush = (...peers: Peer[]) => {
        for (const peer of peers) peer.room.session.flushPendingJournals();
      };
      const addRelationship = (peer: Peer) => {
        const result = peer.store.transact({ kind: 'headerFooter', rId: 'rId8' } as never, (ctx) =>
          ctx.applyPackage((pkg) => {
            // A header without relationships gets its Relationships part first.
            const added = withRelationship(
              withRelationshipsPart(pkg),
              HEADER2,
              `${R}/footer`,
              'header1.xml'
            );
            if (!added.ok) throw new Error('refused');
            return added.pkg;
          })
        );
        expect(result.ok).toBe(true);
      };
      /** Every replica holds one package, and a saved copy reopens to the same header state. */
      const expectAll = (
        peers: readonly Peer[],
        part: boolean,
        ownIds: readonly string[] | null
      ) => {
        flush(...peers);
        const first = harness.packageOf(peers[0]!);
        for (const peer of peers) {
          const pkg = harness.packageOf(peer);
          const copy = saved(pkg);
          expect({ part: copy.part, ownIds: copy.ownIds && copy.ownIds.sort() }).toEqual({
            part,
            ownIds: ownIds && [...ownIds].sort(),
          });
          expect(packageFingerprint(pkg)).toBe(packageFingerprint(first));
          const reopened = saved(loadPackage(writeOoxmlPackage(pkg)));
          expect(reopened.part).toBe(part);
          expect(reopened.ownIds && reopened.ownIds.sort()).toEqual(ownIds && [...ownIds].sort());
        }
      };

      for (const owned of [true, false]) {
        test(`a peer adds a relationship to the header while it is removed${owned ? '' : ', header without relationships'}`, async () => {
          const { alice, bob, pause, resume } = await harness.pair(document_(owned));
          pause();
          expect(
            alice.store.applyLifecycleOp({ ...op, kind: 'header', variant: 'default' }).ok
          ).toBe(true);
          addRelationship(bob);
          flush(alice, bob);
          resume();
          expectAll([alice, bob], false, null);
          const carol = await harness.join(bob, 'carol');
          expectAll([alice, bob, carol], false, null);
          // The undo puts the header back with the relationship Bob added.
          const restored = saved(harness.packageOf(bob)).ownIds;
          expect(restored).toBeNull();
          expect(alice.room.session.undo()).toBe(true);
          flush(alice);
          const back = saved(harness.packageOf(alice)).ownIds ?? [];
          expect(back).toHaveLength(owned ? 2 : 1);
          expectAll([alice, bob, carol], true, back);
          const dave = await harness.join(bob, 'dave');
          expectAll([alice, bob, carol, dave], true, back);
          expect(alice.room.session.redo()).toBe(true);
          expectAll([alice, bob, carol, dave], false, null);
        });
      }

      test('a new header that takes the removed part name starts without its relationships', async () => {
        const { alice, bob, pause, resume } = await harness.pair(document_(true));
        pause();
        expect(alice.store.applyLifecycleOp({ ...op, kind: 'header', variant: 'default' }).ok).toBe(
          true
        );
        addRelationship(bob);
        flush(alice, bob);
        resume();
        expectAll([alice, bob], false, null);
        // Bob gives the second section a header of its own again, a copy of the first one.
        const create = bob.store.applyLifecycleOp({
          op: 'unlinkFromPrevious',
          sectionIndex: 1,
          kind: 'header',
          variant: 'default',
        });
        expect(create.ok).toBe(true);
        flush(alice, bob);
        const carol = await harness.join(alice, 'carol');
        for (const peer of [alice, bob, carol]) {
          const pkg = harness.packageOf(peer);
          expect(packageFingerprint(pkg)).toBe(packageFingerprint(harness.packageOf(alice)));
          // A header part of the second section holds none of the removed part's relationships.
          const ids = saved(pkg).ownIds;
          expect(ids ?? []).toEqual([]);
        }
      });

      test('a peer adds a relationship to the header just before it is removed', async () => {
        const { alice, bob } = await harness.pair(document_(true));
        addRelationship(bob);
        flush(bob);
        expect(alice.store.applyLifecycleOp({ ...op, kind: 'header', variant: 'default' }).ok).toBe(
          true
        );
        expectAll([alice, bob], false, null);
      });
    });
  }
}

for (const order of [
  { alice: 1, bob: 2 },
  { alice: 2, bob: 1 },
])
  describe(`client ids alice ${order.alice}, bob ${order.bob}: a part the view shows from its root after its entry went`, () => {
    const harness = createPeerHarness(
      `removed-part-rels-rescued-${order.alice}`,
      { offlineEditing: true },
      order
    );
    afterEach(() => harness.cleanup());
    const FOOTNOTES = '/word/footnotes.xml';
    const note = (peer: Peer, index: number) => {
      const op = {
        op: 'insertNote',
        noteKind: 'footnote',
        paragraphId: harness.paragraphIdAt(peer, index),
        offset: 1,
      } as const;
      expect(peer.room.session.gateOperations([op], { kind: 'body' })).toBeFalsy();
      const result = peer.store.applyLifecycleOp(op, {
        actorId: peer.room.session.identity.actorId,
      });
      expect(result.ok).toBe(true);
      peer.port.flushPendingJournals();
    };
    const ownIds = (pkg: OoxmlPackage) => {
      const rels = unzipSync(writeOoxmlPackage(pkg))['word/_rels/footnotes.xml.rels'];
      return rels ? [...strFromU8(rels).matchAll(/Id="([^"]+)"/g)].map((match) => match[1]) : [];
    };

    // Both peers create the notes part at once; the directory keeps one entry, and in one order
    // that entry goes. The view shows the other peer's part from its root, and a
    // relationship added to it then stays.
    test('keeps the relationships of a rescued notes part', async () => {
      const { alice, bob, pause, resume } = await harness.pair(
        zipDocument(
          `${['one', 'two', 'three'].map((text) => `<w:p><w:r><w:t>${text}</w:t></w:r></w:p>`).join('')}<w:sectPr/>`
        )
      );
      pause();
      note(alice, 0);
      note(bob, 2);
      expect(bob.room.session.undo()).toBe(true);
      resume();
      alice.port.flushPendingJournals();
      bob.port.flushPendingJournals();
      expect(harness.packageOf(alice).parts.has(FOOTNOTES)).toBe(true);
      // With Alice's client ID lower, Bob's entry wins. An earlier version removes it with the
      // undo: the view shows Alice's part from its root, under a name whose entry is removed.
      const parts = recordsOf(alice).getMap(PACKAGE_PARTS_KEY);
      if (order.alice === 1) parts.delete(FOOTNOTES);
      expect(harness.packageOf(bob).parts.has(FOOTNOTES)).toBe(true);
      const result = alice.store.transact({ kind: 'body' } as never, (ctx) =>
        ctx.applyPackage((pkg) => {
          const added = withRelationship(
            withRelationshipsPart(pkg, FOOTNOTES),
            FOOTNOTES,
            `${R}/footer`,
            'document.xml'
          );
          if (!added.ok) throw new Error('refused');
          return added.pkg;
        })
      );
      expect(result.ok).toBe(true);
      alice.port.flushPendingJournals();
      // A later note goes in the same part and keeps the relationship.
      note(bob, 1);
      alice.port.flushPendingJournals();
      const carol = await harness.join(bob, 'carol');
      for (const peer of [alice, bob, carol]) {
        expect(ownIds(harness.packageOf(peer))).toHaveLength(1);
        expect(packageFingerprint(harness.packageOf(peer))).toBe(
          packageFingerprint(harness.packageOf(alice))
        );
      }
    });
  });

describe('a Relationships part without its part', () => {
  const harness = createPeerHarness('removed-part-rels-dangling', { offlineEditing: true });
  afterEach(() => harness.cleanup());

  test('stays as the file had it on every replica', async () => {
    const ghost = 'word/_rels/ghost.xml.rels';
    const { alice, bob } = await harness.pair(document_(true, { [ghost]: hyperlinks(['rId9']) }));
    const carol = await harness.join(bob, 'carol');
    for (const peer of [alice, bob, carol]) {
      const files = saved(harness.packageOf(peer)).files;
      expect(ghost in files).toBe(true);
      expect(strFromU8(files[ghost]!)).toContain('rId9');
    }
  });
});
