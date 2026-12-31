/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/

// A move of a picture in the line takes its `w:drawing` (CT_Drawing, ECMA-376 Part 1
// §17.3.3.9) to the text of another paragraph (`w:p`, CT_P, §17.3.1.22) and keeps its
// identity. A text wrap change right after it replaces `wp:inline` (CT_Inline, §20.4.2.8) with
// `wp:anchor` (CT_Anchor, §20.4.2.3) and rewrites that paragraph. The rewrite still looked for
// the picture in the paragraph it left, so it took the picture from every other participant.

import { afterEach, describe, expect, test } from 'bun:test';
import {
  readOoxmlPackage,
  writeOoxmlPackage,
  type OoxmlElement,
  type OoxmlPackage,
  type TreeDocOp,
} from '@docx-editor.dev/core/store';
import type * as Y from 'yjs';
import {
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
const PICTURE =
  `<w:drawing xmlns:wp="${DRAWINGML}/wordprocessingDrawing" xmlns:a="${DRAWINGML}/main" ` +
  `xmlns:pic="${DRAWINGML}/picture"><wp:inline><wp:extent cx="381000" cy="1143000"/>` +
  '<wp:docPr id="1" name="Picture"/><wp:cNvGraphicFramePr/>' +
  `<a:graphic><a:graphicData uri="${DRAWINGML}/picture"><pic:pic>` +
  '<pic:nvPicPr><pic:cNvPr id="1" name="Picture"/><pic:cNvPicPr/></pic:nvPicPr>' +
  '<pic:blipFill><a:blip r:embed="rId1"/><a:stretch><a:fillRect/></a:stretch></pic:blipFill>' +
  '<pic:spPr><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></pic:spPr>' +
  '</pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing>';
const p = (text: string, picture = '') =>
  `<w:p><w:r><w:t>${text}</w:t></w:r>${picture && `<w:r>${picture}</w:r>`}</w:p>`;
const DOCUMENT = zipDocument(`${p('One', PICTURE)}${p('Two')}${p('Three')}<w:sectPr/>`, {
  overrides: '<Default Extension="png" ContentType="image/png"/>',
  documentRels:
    '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
    `<Relationship Id="rId1" Type="${OFFICE}/image" Target="media/image1.png"/></Relationships>`,
  extraXml: { 'word/media/image1.png': 'image' },
});

function elements(root: OoxmlElement, localName: string): OoxmlElement[] {
  const found: OoxmlElement[] = [];
  walk(root, (node) => {
    if (node.kind !== 'textValue' && node.localName === localName) found.push(node);
  });
  return found;
}
const textOf = (paragraph: OoxmlElement): string => elements(paragraph, 't').map(nodeText).join('');
const mainRoot = (pkg: OoxmlPackage) => pkg.parts.get(pkg.mainDocumentPart)!.root;

/** Each paragraph as its text and the placement of each picture in it, such as `Two inline`. */
const paragraphsOf = (pkg: OoxmlPackage): string[] =>
  elements(mainRoot(pkg), 'p').map((paragraph) =>
    [
      textOf(paragraph),
      ...elements(paragraph, 'drawing').flatMap((drawing) =>
        (drawing.children as readonly OoxmlElement[]).map((placement) => placement.localName)
      ),
    ].join(' ')
  );

async function openRoom(ids: Readonly<Record<string, number>>) {
  const harness = createPeerHarness('moved-picture-edits', { offlineEditing: true }, ids);
  cleanups.push(harness.cleanup);
  const pair = await harness.pair(DOCUMENT);
  const { alice, bob } = pair;
  /** Every replica, and the file each of them saves, has these paragraphs. */
  const expectShown = (paragraphs: readonly string[], ...others: Peer[]): void => {
    for (const peer of [alice, bob, ...others]) {
      expect(peer.room.session.status()).toBe('ready');
      harness.expectConverged(alice, peer);
      const pkg = harness.packageOf(peer);
      expect(paragraphsOf(pkg)).toEqual([...paragraphs]);
      const reopened = readOoxmlPackage(writeOoxmlPackage(pkg));
      if (!reopened.ok) throw new Error(reopened.reason);
      expect(paragraphsOf(reopened.package)).toEqual([...paragraphs]);
    }
  };
  const drawing = (peer: Peer) => elements(mainRoot(harness.packageOf(peer)), 'drawing')[0]!.id;
  /** Each edit is one undo step, also when it comes right after another. */
  const edit = (peer: Peer, op: (drawingNodeId: string) => TreeDocOp) => {
    (peer.room.session as unknown as { undoManager: Y.UndoManager }).undoManager.stopCapturing();
    harness.apply(peer, [op(drawing(peer))]);
  };
  const paragraph = (peer: Peer, text: string) =>
    elements(mainRoot(harness.packageOf(peer)), 'p').find((node) => textOf(node) === text)!.id;
  const move = (peer: Peer, text: string) => {
    const paragraphId = paragraph(peer, text);
    edit(peer, (drawingNodeId) => ({
      op: 'moveInlineDrawing',
      drawingNodeId,
      paragraphId,
      offset: 0,
    }));
  };
  return { ...pair, harness, expectShown, paragraph, edit, move };
}

const square = (drawingNodeId: string): TreeDocOp => ({
  op: 'setDrawingWrap',
  drawingNodeId,
  wrap: 'square',
});
const EDITS: Record<string, { readonly op: (id: string) => TreeDocOp; readonly after: string }> = {
  'text wrap': { op: square, after: ' anchor' },
  crop: {
    op: (drawingNodeId) => ({
      op: 'cropDrawing',
      drawingNodeId,
      crop: { left: 10000, top: 0, right: 0, bottom: 0 },
    }),
    after: ' inline',
  },
  turn: {
    op: (drawingNodeId) => ({ op: 'transformDrawing', drawingNodeId, action: 'rotateCW' }),
    after: ' inline',
  },
  size: {
    op: (drawingNodeId) => ({
      op: 'resizeDrawing',
      drawingNodeId,
      extentEmu: { cx: 762000, cy: 762000 },
    }),
    after: ' inline',
  },
  delete: { op: (drawingNodeId) => ({ op: 'deleteDrawing', drawingNodeId }), after: '' },
};

for (const { label, ids } of ORDERS) {
  describe(`an edit of a picture right after its move: ${label}`, () => {
    for (const [name, { op, after }] of Object.entries(EDITS)) {
      test(`${name} by the participant who moved it`, async () => {
        const room = await openRoom(ids);
        const { alice, expectShown, edit, move } = room;
        move(alice, 'Two');
        expectShown(['One', 'Two inline', 'Three']);
        edit(alice, op);
        expectShown(['One', `Two${after}`, 'Three']);

        alice.room.session.undo();
        expectShown(['One', 'Two inline', 'Three']);
        alice.room.session.undo();
        expectShown(['One inline', 'Two', 'Three']);
        alice.room.session.redo();
        alice.room.session.redo();
        expectShown(['One', `Two${after}`, 'Three'], await room.harness.join(room.bob, 'carol'));
      });
    }

    test('text wrap after two moves', async () => {
      const { alice, expectShown, edit, move } = await openRoom(ids);
      move(alice, 'Two');
      move(alice, 'Three');
      edit(alice, square);
      expectShown(['One', 'Two', 'Three anchor']);
    });

    test('text wrap while another participant types in both paragraphs', async () => {
      const room = await openRoom(ids);
      const { alice, bob, expectShown, paragraph, edit, move } = room;
      room.pause();
      for (const text of ['One', 'Two']) {
        const paragraphId = paragraph(bob, text);
        room.harness.apply(bob, [{ op: 'insertText', paragraphId, offset: 3, text: '!' }]);
      }
      move(alice, 'Two');
      edit(alice, square);
      room.resume();
      expectShown(['One!', 'Two! anchor', 'Three'], await room.harness.join(bob, 'carol'));
    });
  });
}
