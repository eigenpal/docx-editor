/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// A `wp:anchor` (CT_Anchor, ECMA-376 Part 1, 20.4.2.3) can list its wrap (EG_WrapType) after
// `wp:docPr`. An edit of such a drawing keeps the picture on every participant.
import { afterEach, describe, expect, test } from 'bun:test';
import { GlobalRegistrator } from '@happy-dom/global-registrator';
import { createDocxEditor } from '@docx-editor.dev/core/editor';
import type { OoxmlElement, OoxmlNode, TreeDocOp } from '@docx-editor.dev/core/store';
import { collaborationModule } from '../collaboration-module.ts';
import { createPeerHarness, zipDocument, type Peer } from './document-peer-support.ts';
import { packageFingerprint, saveReopenDigest } from './document-support.ts';

if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();
const harness = createPeerHarness('drawing-child-order', { offlineEditing: true });
type Editor = ReturnType<typeof createDocxEditor>;
const editors: Editor[] = [];
afterEach(() => {
  for (const editor of editors.splice(0)) editor.destroy();
  harness.cleanup();
});

const A = 'http://schemas.openxmlformats.org/drawingml/2006/main';
const PIC = 'http://schemas.openxmlformats.org/drawingml/2006/picture';
const WRAP_NONE = '<wp:wrapNone/>';
const DOC_PR = '<wp:docPr id="1" name="Picture"/>';
const FRAME_PR = '<wp:cNvGraphicFramePr/>';
const GRAPHIC =
  `<a:graphic xmlns:a="${A}"><a:graphicData uri="${PIC}"><pic:pic xmlns:pic="${PIC}">` +
  '<pic:nvPicPr><pic:cNvPr id="1" name="Picture"/><pic:cNvPicPr/></pic:nvPicPr><pic:blipFill>' +
  '<a:blip xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" r:embed="rId90"/><a:stretch><a:fillRect/></a:stretch></pic:blipFill><pic:spPr><a:xfrm>' +
  '<a:off x="0" y="0"/><a:ext cx="381000" cy="254000"/></a:xfrm><a:prstGeom prst="rect">' +
  '<a:avLst/></a:prstGeom></pic:spPr></pic:pic></a:graphicData></a:graphic>';
/** The children after the position, in the orders that files can hold. */
const ORDERS = {
  'schema order': [WRAP_NONE, DOC_PR, FRAME_PR, GRAPHIC],
  'wrap after docPr': [DOC_PR, WRAP_NONE, GRAPHIC, FRAME_PR],
  'wrap last': [DOC_PR, FRAME_PR, GRAPHIC, WRAP_NONE],
};
const body = (children: readonly string[]) =>
  '<w:p><w:r><w:drawing><wp:anchor ' +
  'xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" ' +
  'distT="0" distB="0" distL="0" distR="0" simplePos="0" relativeHeight="1" behindDoc="0" ' +
  'locked="0" layoutInCell="1" allowOverlap="1"><wp:simplePos x="0" y="0"/>' +
  '<wp:positionH relativeFrom="column"><wp:posOffset>0</wp:posOffset></wp:positionH>' +
  '<wp:positionV relativeFrom="paragraph"><wp:posOffset>0</wp:posOffset></wp:positionV>' +
  `<wp:extent cx="381000" cy="254000"/>${children.join('')}</wp:anchor></w:drawing></w:r>` +
  '<w:r><w:t>One</w:t></w:r></w:p>';

function mount({ room }: Peer): Editor {
  const editor = createDocxEditor({
    container: document.createElement('div'),
    document: room.document,
    modules: [collaborationModule({ session: room.session })],
  });
  editors.push(editor);
  return editor;
}

async function open(children: readonly string[]) {
  const peers = await harness.pair(zipDocument(body(children)));
  const mounted = [peers.alice, peers.bob].map((peer) => {
    peer.detach();
    return mount(peer);
  });
  const flush = () => {
    peers.alice.room.session.flushPendingJournals();
    peers.bob.room.session.flushPendingJournals();
  };
  return { ...peers, a: mounted[0]!, b: mounted[1]!, flush };
}

function named(editor: Editor, localName: string): OoxmlElement {
  const pending: OoxmlNode[] = [editor.surface!.session.part().root];
  for (let node = pending.pop(); node; node = pending.pop()) {
    if (node.kind === 'textValue') continue;
    if (node.localName === localName) return node;
    pending.push(...node.children);
  }
  throw new Error(`No ${localName}`);
}
const attribute = (node: OoxmlElement, name: string) =>
  node.attributes.find((entry) => entry.localName === name)?.value;
const childNames = (editor: Editor) =>
  named(editor, 'anchor').children.flatMap((child) =>
    child.kind === 'textValue' ? [] : [child.localName]
  );
type DrawingOp = Parameters<NonNullable<Editor['surface']>['applyDrawingOps']>[0][number];
const edit = (editor: Editor, op: Record<string, unknown>) =>
  editor.surface!.applyDrawingOps([
    { ...op, drawingNodeId: named(editor, 'drawing').id } as unknown as DrawingOp & TreeDocOp,
  ]);

type Room = Awaited<ReturnType<typeof open>>;
function expectAgreed({ alice, bob, a, b }: Room) {
  expect(alice.room.session.status()).toBe('ready');
  expect(bob.room.session.status()).toBe('ready');
  const [left, right] = [a, b].map((editor) => editor.surface!.session.currentPackage());
  expect(packageFingerprint(right!)).toBe(packageFingerprint(left!));
  expect(saveReopenDigest(right!)).toEqual(saveReopenDigest(left!));
}
const WRAPS = ['wrapNone', 'wrapSquare', 'wrapTopAndBottom', 'wrapTight', 'wrapThrough'];
const parts = (editor: Editor) => {
  const names = childNames(editor);
  return {
    wraps: names.filter((name) => WRAPS.includes(name)),
    rest: names.filter((name) => !WRAPS.includes(name)).sort(),
  };
};
const REST = [
  'cNvGraphicFramePr',
  'docPr',
  'extent',
  'graphic',
  'positionH',
  'positionV',
  'simplePos',
];

describe.each(Object.entries(ORDERS))('a picture with its children in %s', (_name, children) => {
  test('keeps its content when one person changes the wrap', async () => {
    const room = await open(children);
    expect(edit(room.a, { op: 'setDrawingWrap', wrap: 'square' })).toMatchObject({
      committed: true,
    });
    room.flush();
    for (const editor of [room.a, room.b]) {
      expect(parts(editor)).toEqual({ wraps: ['wrapSquare'], rest: REST });
    }
    expectAgreed(room);
    expect(room.a.exec({ type: 'undo' }).ok).toBe(true);
    room.flush();
    for (const editor of [room.a, room.b]) {
      expect(parts(editor)).toEqual({ wraps: ['wrapNone'], rest: REST });
    }
    expect(room.a.exec({ type: 'redo' }).ok).toBe(true);
    room.flush();
    for (const editor of [room.a, room.b]) {
      expect(parts(editor)).toEqual({ wraps: ['wrapSquare'], rest: REST });
    }
    expectAgreed(room);
  });

  test('keeps its content when a second person turns it at the same time', async () => {
    const room = await open(children);
    room.pause();
    expect(edit(room.a, { op: 'setDrawingWrap', wrap: 'square' })).toMatchObject({
      committed: true,
    });
    expect(edit(room.b, { op: 'transformDrawing', action: 'rotateCW' })).toMatchObject({
      committed: true,
    });
    room.flush();
    room.resume();
    room.flush();
    for (const editor of [room.a, room.b]) {
      // The turn also writes the room of the turned picture.
      expect(parts(editor)).toEqual({
        wraps: ['wrapSquare'],
        rest: [...REST, 'effectExtent'].sort(),
      });
      expect(attribute(named(editor, 'xfrm'), 'rot')).toBe('5400000');
    }
    expectAgreed(room);
  });

  test('keeps one wrap when two people change it at the same time', async () => {
    const room = await open(children);
    room.pause();
    edit(room.a, { op: 'setDrawingWrap', wrap: 'square' });
    edit(room.b, { op: 'setDrawingWrap', wrap: 'topAndBottom' });
    room.flush();
    room.resume();
    room.flush();
    expect(parts(room.a).wraps).toHaveLength(1);
    expect(parts(room.a).rest).toEqual(REST);
    expectAgreed(room);
    expect(edit(room.b, { op: 'setDrawingWrap', wrap: 'square' })).toMatchObject({
      committed: true,
    });
    room.flush();
    expect(parts(room.a)).toEqual({ wraps: ['wrapSquare'], rest: REST });
    expectAgreed(room);
  });

  test('takes a lock, a position, and alternative text', async () => {
    const room = await open(children);
    for (const op of [
      { op: 'setDrawingLocks', locks: { changeAspect: true } },
      {
        op: 'positionDrawing',
        position: {
          horizontalEmu: 127000,
          verticalEmu: 0,
          relativeToH: 'column',
          relativeToV: 'paragraph',
        },
      },
      { op: 'setDrawingMetadata', title: '', description: 'A picture' },
    ]) {
      expect(edit(room.a, op)).toMatchObject({ committed: true });
      room.flush();
      expect(parts(room.b)).toEqual({ wraps: ['wrapNone'], rest: REST });
      expectAgreed(room);
    }
    expect(attribute(named(room.b, 'graphicFrameLocks'), 'noChangeAspect')).toBe('1');
    expect(attribute(named(room.b, 'docPr'), 'descr')).toBe('A picture');
  });
});
