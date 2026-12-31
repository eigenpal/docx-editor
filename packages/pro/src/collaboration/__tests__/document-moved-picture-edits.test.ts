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
//
// A join leaves the shared text of the paragraph that went. A picture that another participant
// moves into that paragraph at the same time shows from there in the paragraph that stays.

import { afterEach, describe, expect, test } from 'bun:test';
import {
  readOoxmlPackage,
  writeOoxmlPackage,
  type OoxmlElement,
  type OoxmlPackage,
  type StoryScope,
  type TreeDocOp,
} from '@docx-editor.dev/core/store';
import type * as Y from 'yjs';
import {
  BODY,
  createPeerHarness,
  nodeText,
  W,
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
const PARAGRAPHS = `${p('One', PICTURE)}${p('Two')}${p('Three')}`;
const relationships = (...entries: string[]) =>
  '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
  `${entries.join('')}</Relationships>`;
const IMAGE = `<Relationship Id="rId1" Type="${OFFICE}/image" Target="media/image1.png"/>`;
const PNG = '<Default Extension="png" ContentType="image/png"/>';

/** The story that holds the picture, and a document with it. */
const STORIES = {
  body: {
    scope: BODY,
    part: '/word/document.xml',
    bytes: zipDocument(`${PARAGRAPHS}<w:sectPr/>`, {
      overrides: PNG,
      documentRels: relationships(IMAGE),
      extraXml: { 'word/media/image1.png': 'image' },
    }),
  },
  header: {
    scope: { kind: 'headerFooter', rId: 'rId7' },
    part: '/word/header1.xml',
    bytes: zipDocument(
      `${p('Body')}<w:sectPr><w:headerReference w:type="default" r:id="rId7"/></w:sectPr>`,
      {
        overrides:
          `${PNG}<Override PartName="/word/header1.xml" ` +
          'ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.header+xml"/>',
        documentRels: relationships(
          `<Relationship Id="rId7" Type="${OFFICE}/header" Target="header1.xml"/>`
        ),
        extraXml: {
          'word/header1.xml': `<w:hdr xmlns:w="${W}" xmlns:r="${OFFICE}">${PARAGRAPHS}</w:hdr>`,
          'word/_rels/header1.xml.rels': relationships(IMAGE),
          'word/media/image1.png': 'image',
        },
      }
    ),
  },
} as const satisfies Record<string, { scope: StoryScope; part: string; bytes: Uint8Array }>;
type Story = keyof typeof STORIES;

function elements(root: OoxmlElement, localName: string): OoxmlElement[] {
  const found: OoxmlElement[] = [];
  walk(root, (node) => {
    if (node.kind !== 'textValue' && node.localName === localName) found.push(node);
  });
  return found;
}
const textOf = (paragraph: OoxmlElement): string => elements(paragraph, 't').map(nodeText).join('');

/** Each paragraph as its text and the placement of each picture in it, such as `Two inline`. */
const paragraphsOf = (pkg: OoxmlPackage, story: Story): string[] =>
  elements(pkg.parts.get(STORIES[story].part)!.root, 'p').map((paragraph) =>
    [
      textOf(paragraph),
      ...elements(paragraph, 'drawing').flatMap((drawing) =>
        (drawing.children as readonly OoxmlElement[]).map((placement) => placement.localName)
      ),
    ].join(' ')
  );

async function openRoom(ids: Readonly<Record<string, number>>, story: Story = 'body') {
  const harness = createPeerHarness('moved-picture-edits', { offlineEditing: true }, ids);
  cleanups.push(harness.cleanup);
  const pair = await harness.pair(STORIES[story].bytes);
  const { alice, bob } = pair;
  const rootOf = (peer: Peer) => harness.packageOf(peer).parts.get(STORIES[story].part)!.root;
  const apply = (peer: Peer, op: TreeDocOp) => harness.apply(peer, [op], STORIES[story].scope);
  /** Every replica, and the file each of them saves, has these paragraphs. */
  const expectShown = (paragraphs: readonly string[], ...others: Peer[]): void => {
    for (const peer of [alice, bob, ...others]) {
      expect(peer.room.session.status()).toBe('ready');
      harness.expectConverged(alice, peer);
      const pkg = harness.packageOf(peer);
      expect(paragraphsOf(pkg, story)).toEqual([...paragraphs]);
      const reopened = readOoxmlPackage(writeOoxmlPackage(pkg));
      if (!reopened.ok) throw new Error(reopened.reason);
      expect(paragraphsOf(reopened.package, story)).toEqual([...paragraphs]);
    }
  };
  const drawing = (peer: Peer) => elements(rootOf(peer), 'drawing')[0]!.id;
  /** Each edit is one undo step, also when it comes right after another. */
  const edit = (peer: Peer, op: (drawingNodeId: string) => TreeDocOp) => {
    (peer.room.session as unknown as { undoManager: Y.UndoManager }).undoManager.stopCapturing();
    apply(peer, op(drawing(peer)));
  };
  const paragraph = (peer: Peer, text: string) =>
    elements(rootOf(peer), 'p').find((node) => textOf(node) === text)!.id;
  const move = (peer: Peer, text: string, offset = 0) => {
    const paragraphId = paragraph(peer, text);
    edit(peer, (drawingNodeId) => ({
      op: 'moveInlineDrawing',
      drawingNodeId,
      paragraphId,
      offset,
    }));
  };
  return { ...pair, harness, expectShown, apply, paragraph, edit, move };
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
      const stories = ['body', 'header'] as const;
      test.each(stories)(`${name} by the participant who moved it, in the %s`, async (story) => {
        const room = await openRoom(ids, story);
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

    for (const [name, { op, after }] of Object.entries(EDITS)) {
      for (const by of ['alice', 'bob'] as const) {
        test(`${name} by ${by} after a join of the paragraph the picture came to`, async () => {
          const room = await openRoom(ids);
          const { alice, bob, expectShown, apply, paragraph, edit, move } = room;
          room.pause();
          apply(alice, {
            op: 'joinParagraphs',
            firstId: paragraph(alice, 'Two'),
            secondId: paragraph(alice, 'Three'),
          });
          move(bob, 'Three', 1);
          room.resume();
          expectShown(['One', 'TwoThree inline']);

          edit(room[by], op);
          expectShown(['One', `TwoThree${after}`]);
          const carol = await room.harness.join(bob, 'carol');
          for (const peer of [alice, bob]) {
            const paragraphId = paragraph(peer, 'TwoThree');
            apply(peer, { op: 'insertText', paragraphId, offset: 0, text: 'x' });
            apply(peer, { op: 'deleteText', paragraphId, start: 0, end: 1 });
          }
          expectShown(['One', `TwoThree${after}`], carol);
        });
      }
    }

    test('text wrap while another participant types in both paragraphs', async () => {
      const room = await openRoom(ids);
      const { alice, bob, expectShown, apply, paragraph, edit, move } = room;
      room.pause();
      for (const text of ['One', 'Two']) {
        const paragraphId = paragraph(bob, text);
        apply(bob, { op: 'insertText', paragraphId, offset: 3, text: '!' });
      }
      move(alice, 'Two');
      edit(alice, square);
      room.resume();
      expectShown(['One!', 'Two! anchor', 'Three'], await room.harness.join(bob, 'carol'));
    });
  });
}
