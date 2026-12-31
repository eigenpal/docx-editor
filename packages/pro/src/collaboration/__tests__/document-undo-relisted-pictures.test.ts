/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/

// One participant adds a picture or changes its text wrap, and the other lists the created
// `w:drawing` (CT_Drawing, ECMA-376 Part 1 §17.3.3.9) or its placement again. When the first
// participant then undoes the change, the created node goes on every replica. A drawing with no
// placement, or a `wp:anchor` (CT_Anchor, §20.4.2.3) with no position next to the `wp:inline`
// (CT_Inline, §20.4.2.8), made the part invalid, and the session stopped for everyone.

import { afterEach, describe, expect, test } from 'bun:test';
import {
  readOoxmlPackage,
  writeOoxmlPackage,
  type OoxmlElement,
  type OoxmlPackage,
  type TreeDocOp,
} from '@docx-editor.dev/core/store';
import {
  BODY,
  createPeerHarness,
  nodeText,
  walk,
  zipDocument,
  type Peer,
} from './document-peer-support.ts';

const ORDERS = [
  { label: 'alice has the lower client ID', ids: { alice: 10, bob: 20, carol: 30 } },
  { label: 'alice has the higher client ID', ids: { alice: 20, bob: 10, carol: 30 } },
] as const;

const cleanups: (() => void)[] = [];
afterEach(() => cleanups.splice(0).forEach((cleanup) => cleanup()));

const DRAWINGML = 'http://schemas.openxmlformats.org/drawingml/2006';
const OFFICE = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const PNG = Uint8Array.from(
  atob(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII='
  ),
  (character) => character.charCodeAt(0)
);
const EXTENT = '<wp:extent cx="381000" cy="1143000"/>';
const CONTENT =
  '<wp:docPr id="1" name="Picture"/><wp:cNvGraphicFramePr/>' +
  `<a:graphic><a:graphicData uri="${DRAWINGML}/picture"><pic:pic>` +
  '<pic:nvPicPr><pic:cNvPr id="1" name="Picture"/><pic:cNvPicPr/></pic:nvPicPr>' +
  '<pic:blipFill><a:blip r:embed="rId1"/><a:stretch><a:fillRect/></a:stretch></pic:blipFill>' +
  '<pic:spPr><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></pic:spPr>' +
  '</pic:pic></a:graphicData></a:graphic>';
const PLACEMENTS = {
  inline: `<wp:inline>${EXTENT}${CONTENT}</wp:inline>`,
  floating:
    '<wp:anchor simplePos="0" relativeHeight="1" behindDoc="0" locked="0" layoutInCell="1" allowOverlap="1">' +
    '<wp:simplePos x="0" y="0"/>' +
    '<wp:positionH relativeFrom="column"><wp:posOffset>0</wp:posOffset></wp:positionH>' +
    '<wp:positionV relativeFrom="paragraph"><wp:posOffset>0</wp:posOffset></wp:positionV>' +
    `${EXTENT}<wp:wrapNone/>${CONTENT}</wp:anchor>`,
};
type Placement = keyof typeof PLACEMENTS;

const p = (text: string) => `<w:p><w:r><w:t>${text}</w:t></w:r></w:p>`;
const docWith = (placement: Placement | null) =>
  zipDocument(
    (placement
      ? `<w:p><w:r><w:drawing xmlns:wp="${DRAWINGML}/wordprocessingDrawing" ` +
        `xmlns:a="${DRAWINGML}/main" xmlns:pic="${DRAWINGML}/picture">` +
        `${PLACEMENTS[placement]}</w:drawing></w:r></w:p>`
      : p('Before')) + `${p('After')}<w:sectPr/>`,
    {
      overrides: '<Default Extension="png" ContentType="image/png"/>',
      documentRels:
        '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
        `<Relationship Id="rId1" Type="${OFFICE}/image" Target="media/image1.png"/></Relationships>`,
      extraXml: { 'word/media/image1.png': 'image' },
    }
  );

function elements(pkg: OoxmlPackage, localName: string): OoxmlElement[] {
  const found: OoxmlElement[] = [];
  walk(pkg.parts.get(pkg.mainDocumentPart)!.root, (node) => {
    if (node.kind !== 'textValue' && node.localName === localName) found.push(node);
  });
  return found;
}

const names = (node: OoxmlElement): string[] =>
  node.children.flatMap((child) => (child.kind === 'textValue' ? [] : [child.localName]));

/** Each drawing as its placement and wrap, such as `anchor wrapSquare`. */
const drawingsOf = (pkg: OoxmlPackage): string[] =>
  elements(pkg, 'drawing').map((drawing) => {
    const placements = drawing.children as readonly OoxmlElement[];
    return placements
      .map((placement) => {
        const children = names(placement);
        const wrap = children.filter((name) => name.startsWith('wrap'));
        const complete = placement.localName === 'inline' || children.includes('positionH');
        const shown = [placement.localName, ...wrap];
        if (!complete) shown.push('without position');
        if (!children.includes('graphic')) shown.push('without graphic');
        return shown.join(' ');
      })
      .join(' + ');
  });

async function openRoom(ids: Readonly<Record<string, number>>, placement: Placement | null) {
  const harness = createPeerHarness('undo-relisted-pictures', { offlineEditing: true }, ids);
  cleanups.push(harness.cleanup);
  const pair = await harness.pair(docWith(placement));
  const { alice, bob } = pair;
  /** Every replica, and the file each of them saves, has `drawings`. */
  const expectShown = (drawings: readonly string[], ...others: Peer[]): void => {
    for (const peer of [alice, bob, ...others]) {
      expect(peer.room.session.status()).toBe('ready');
      harness.expectConverged(alice, peer);
      const pkg = harness.packageOf(peer);
      expect(drawingsOf(pkg)).toEqual([...drawings]);
      const reopened = readOoxmlPackage(writeOoxmlPackage(pkg));
      if (!reopened.ok) throw new Error(reopened.reason);
      expect(drawingsOf(reopened.package)).toEqual([...drawings]);
    }
  };
  const drawingId = (peer: Peer) => elements(harness.packageOf(peer), 'drawing')[0]!.id;
  const wrap = (peer: Peer, value: Extract<TreeDocOp, { op: 'setDrawingWrap' }>['wrap']) =>
    harness.apply(peer, [{ op: 'setDrawingWrap', drawingNodeId: drawingId(peer), wrap: value }]);
  const paragraph = (peer: Peer, text: string) =>
    elements(harness.packageOf(peer), 'p').find((node) => nodeText(node) === text)!.id;
  return { ...pair, harness, expectShown, drawingId, wrap, paragraph };
}

type Room = Awaited<ReturnType<typeof openRoom>>;

for (const { label, ids } of ORDERS) {
  describe(`the undo of a picture change that another participant built on: ${label}`, () => {
    for (const placement of ['inline', 'floating'] as const) {
      const start = placement === 'inline' ? ['inline'] : ['anchor wrapNone'];

      for (const concurrent of [false, true]) {
        test(`${placement} picture, ${concurrent ? 'concurrent' : 'successive'} wrap changes`, async () => {
          const room = await openRoom(ids, placement);
          const { alice, bob, expectShown, wrap } = room;
          if (concurrent) room.pause();
          wrap(bob, placement === 'inline' ? 'square' : 'inline');
          wrap(alice, placement === 'inline' ? 'inline' : 'square');
          if (concurrent) room.resume();

          alice.room.session.undo();
          bob.room.session.undo();
          expectShown(start);

          bob.room.session.redo();
          alice.room.session.redo();
          expect(drawingsOf(room.harness.packageOf(alice))).toHaveLength(1);
          alice.room.session.undo();
          bob.room.session.undo();
          expectShown(start, await room.harness.join(bob, 'carol'));
        });
      }
    }

    const insert = async (room: Room, peer: Peer) => {
      const inserted = await peer.store.insertImage(BODY, {
        paragraphId: room.paragraph(peer, 'Before'),
        offset: 0,
        bytes: PNG,
        mime: 'image/png',
        widthPoints: 12,
        heightPoints: 12,
        decodePort: {
          decode: async () => ({ pixelWidth: 1, pixelHeight: 1, dpiX: 96, dpiY: 96 }),
        },
        expectedPackageRevision: peer.store.packageRevision,
      });
      expect(inserted.ok).toBe(true);
      peer.port.flushPendingJournals();
    };

    async function withInsertedPicture() {
      const room = await openRoom(ids, null);
      await insert(room, room.alice);
      room.expectShown(['inline']);
      return room;
    }

    test('an inserted picture that another participant moved', async () => {
      const room = await withInsertedPicture();
      const { alice, bob, expectShown, drawingId, paragraph } = room;
      const drawingNodeId = drawingId(bob);
      room.harness.apply(bob, [
        {
          op: 'moveInlineDrawing',
          drawingNodeId,
          paragraphId: paragraph(bob, 'After'),
          offset: 0,
        },
      ]);

      alice.room.session.undo();
      expectShown([]);
      alice.room.session.redo();
      expectShown(['inline']);
      alice.room.session.undo();
      expectShown([], await room.harness.join(bob, 'carol'));
    });

    test('an inserted picture that another participant deleted and restored', async () => {
      const room = await withInsertedPicture();
      const { alice, bob, expectShown, drawingId } = room;
      room.harness.apply(bob, [{ op: 'deleteDrawing', drawingNodeId: drawingId(bob) }]);
      expectShown([]);
      bob.room.session.undo();
      expectShown(['inline']);

      alice.room.session.undo();
      expectShown([]);
      alice.room.session.redo();
      expectShown(['inline'], await room.harness.join(bob, 'carol'));
    });

    for (const concurrent of [false, true]) {
      test(`an inserted picture whose deletion is undone ${concurrent ? 'during' : 'after'} the undo`, async () => {
        const room = await withInsertedPicture();
        const { alice, bob, expectShown, drawingId } = room;
        const remove = () =>
          room.harness.apply(bob, [{ op: 'deleteDrawing', drawingNodeId: drawingId(bob) }]);
        if (concurrent) room.pause();
        remove();
        alice.room.session.undo();
        bob.room.session.undo();
        if (concurrent) room.resume();
        expectShown([]);

        alice.room.session.redo();
        expectShown(['inline']);
        alice.room.session.undo();
        expectShown([], await room.harness.join(bob, 'carol'));
      });
    }

    for (const first of ['alice', 'bob'] as const) {
      test(`two pictures inserted at once, one deleted, and ${first} undoes first`, async () => {
        const room = await openRoom(ids, null);
        const { alice, bob, expectShown, drawingId } = room;
        room.pause();
        await insert(room, alice);
        await insert(room, bob);
        room.resume();
        expectShown(['inline', 'inline']);
        room.harness.apply(alice, [{ op: 'deleteDrawing', drawingNodeId: drawingId(alice) }]);
        expectShown(['inline']);

        for (const peer of first === 'alice' ? [alice, bob] : [bob, alice]) {
          peer.room.session.undo();
          for (const each of [alice, bob]) expect(each.room.session.status()).toBe('ready');
          room.harness.expectConverged(alice, bob);
        }
        expect(drawingsOf(room.harness.packageOf(alice)).every((shown) => shown === 'inline')).toBe(
          true
        );
        await room.harness.join(bob, 'carol');
      });
    }
  });
}
