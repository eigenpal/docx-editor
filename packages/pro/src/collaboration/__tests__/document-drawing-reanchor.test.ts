/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
import { afterEach, expect, test } from 'bun:test';
import { GlobalRegistrator } from '@happy-dom/global-registrator';
import {
  createDocxEditor,
  nudgedImagePosition,
  selectedDrawingOverlayTargetOf,
} from '@docx-editor.dev/core/editor';
import { collaborationModule } from '../collaboration-module.ts';
import { createPeerHarness, zipDocument } from './document-peer-support.ts';
import { mainPart, packageFingerprint, saveReopenDigest, walk } from './document-support.ts';

if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();
const harness = createPeerHarness('drawing-reanchor-room', { offlineEditing: true });
type Editor = ReturnType<typeof createDocxEditor>;
const editors: Editor[] = [];
afterEach(() => {
  for (const editor of editors.splice(0)) editor.destroy();
  harness.cleanup();
});

const EMU = 12_700;
const LINE = 'The quick brown fox jumps over the lazy dog again and again. ';
const BODY =
  [1, 2, 3, 4]
    .map((n) => `<w:p><w:r><w:t>Paragraph ${n}. ${LINE.repeat(3)}</w:t></w:r></w:p>`)
    .join('') + '<w:sectPr/>';

function mount(
  document_: Uint8Array,
  session: Parameters<typeof collaborationModule>[0]['session']
) {
  const editor = createDocxEditor({
    container: document.createElement('div'),
    document: document_,
    modules: [collaborationModule({ session })],
  });
  editors.push(editor);
  return editor;
}

async function pair(bytes: Uint8Array = zipDocument(BODY)) {
  const peers = await harness.pair(bytes);
  const [alice, bob] = [peers.alice, peers.bob].map((peer) => {
    peer.detach();
    return mount(peer.room.document, peer.room.session);
  }) as [Editor, Editor];
  function sync() {
    peers.alice.room.session.flushPendingJournals();
    peers.bob.room.session.flushPendingJournals();
  }
  function converged() {
    sync();
    alice.surface!.layout();
    bob.surface!.layout();
    const left = alice.surface!.session.currentPackage();
    const right = bob.surface!.session.currentPackage();
    expect(packageFingerprint(right)).toBe(packageFingerprint(left));
    expect(saveReopenDigest(right)).toEqual(saveReopenDigest(left));
  }
  async function join() {
    const peer = await harness.join(peers.alice, 'late-peer');
    peer.detach();
    return mount(peer.room.document, peer.room.session);
  }
  return { alice, bob, sync, converged, join, pause: peers.pause, resume: peers.resume };
}

function firstFloat(editor: Editor) {
  for (const page of editor.surface!.layout().pages) {
    const record = page.anchoredDrawings?.[0];
    if (record) return record;
  }
  return null;
}

function paragraphTop(editor: Editor, paragraphId: string): number {
  const fragment = editor
    .surface!.layout()
    .pages.flatMap((page) => page.fragments)
    .find((f) => f.kind === 'paragraph' && f.paragraphId === paragraphId);
  if (!fragment) throw new Error(`no fragment for ${paragraphId}`);
  return fragment.box.y;
}

/** Alice inserts a square-wrapped chart in the last paragraph; both peers converge. */
async function withFloatingChart() {
  const peers = await pair();
  const { alice, converged } = peers;
  const last = alice.surface!.session.paragraphIds().at(-1)!;
  alice.surface!.setSelection({
    anchor: { paragraphId: last, offset: 0 },
    head: { paragraphId: last, offset: 0 },
  });
  expect(alice.exec({ type: 'insertChart', chartType: 'columnClustered' }).ok).toBe(true);
  expect(alice.exec({ type: 'setImageWrapType', target: 'square' }).ok).toBe(true);
  converged();
  return peers;
}

/** Moves Alice's selected chart so its frame top lands just inside `paragraphId`. */
function moveInto(editor: Editor, paragraphId: string) {
  const record = firstFloat(editor)!;
  const top = paragraphTop(editor, paragraphId) + 2;
  return editor.exec({
    type: 'setImagePosition',
    verticalEmu: Math.round((top - record.verticalFrameOrigin) * EMU),
  });
}

async function withWrappedPicture() {
  const peers = await pair(
    await Bun.file(
      new URL('../../../../../e2e/fixtures/image-layout-modes-demo.docx', import.meta.url)
    ).bytes()
  );
  const { alice, converged } = peers;
  const paragraphId = alice.surface!.session.paragraphIds()[2]!;
  const point = { paragraphId, offset: 0 };
  alice.surface!.setSelection({ anchor: point, head: point });
  expect(alice.exec({ type: 'setImageWrapType', target: 'topAndBottom' }).ok).toBe(true);
  converged();
  return { ...peers, paragraphId };
}

test('a nudge above wrapped text keeps its anchor across concurrent typing, undo, redo, and rejoin', async () => {
  const { alice, bob, paragraphId, pause, resume, sync, converged, join } =
    await withWrappedPicture();
  const before = firstFloat(bob)!;
  expect(before.anchorParagraphId).toBe(paragraphId);
  const point = { paragraphId, offset: 1 };
  bob.surface!.setSelection({ anchor: point, head: point });
  pause();
  expect(bob.exec({ type: 'insertText', text: 'Peer text. ' }).ok).toBe(true);
  expect(alice.exec({ type: 'setImagePosition', verticalEmu: EMU }).ok).toBe(true);
  sync();
  resume();
  converged();
  function checkPosition(editor: Editor, pt: number) {
    const picture = firstFloat(editor)!;
    expect(picture.anchorParagraphId).toBe(paragraphId);
    expect(picture.y - before.y).toBeCloseTo(pt, 3);
    expect(editor.findMatches('Peer text.')).toHaveLength(1);
  }
  checkPosition(bob, 1);
  expect(alice.exec({ type: 'undo' }).ok).toBe(true);
  converged();
  checkPosition(bob, 0);
  expect(alice.exec({ type: 'redo' }).ok).toBe(true);
  converged();
  checkPosition(bob, 1);
  checkPosition(await join(), 1);
});

/** One shape whose two axes are alignments (`wp:align`, ECMA-376 Part 1, 20.4.2.1 and 20.4.2.2). */
const ALIGNED_SHAPE =
  '<w:p><w:r><w:drawing><wp:anchor xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" distT="0" distB="0" distL="0" distR="0" simplePos="0" relativeHeight="1" behindDoc="0" locked="0" layoutInCell="1" allowOverlap="1">' +
  '<wp:simplePos x="0" y="0"/><wp:positionH relativeFrom="margin"><wp:align>center</wp:align></wp:positionH>' +
  '<wp:positionV relativeFrom="margin"><wp:align>center</wp:align></wp:positionV>' +
  '<wp:extent cx="914400" cy="457200"/><wp:wrapNone/><wp:docPr id="1" name="Shape 1"/>' +
  '<a:graphic xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><a:graphicData uri="http://schemas.microsoft.com/office/word/2010/wordprocessingShape">' +
  '<wps:wsp xmlns:wps="http://schemas.microsoft.com/office/word/2010/wordprocessingShape"><wps:cNvSpPr/><wps:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="914400" cy="457200"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom><a:solidFill><a:srgbClr val="4472C4"/></a:solidFill></wps:spPr><wps:bodyPr/></wps:wsp>' +
  '</a:graphicData></a:graphic></wp:anchor></w:drawing></w:r></w:p><w:sectPr/>';

test('two people nudge an aligned shape at once, each on one axis, and both moves stay', async () => {
  const { alice, bob, pause, resume, sync, converged, join } = await pair(
    zipDocument(ALIGNED_SHAPE)
  );
  const start = firstFloat(alice)!;
  const nudge = (editor: Editor, dx: number, dy: number) => {
    const shape = firstFloat(editor)!;
    expect(editor.surface!.selectDrawing(shape.drawingNodeId, shape.anchorParagraphId)).toBe(true);
    const target = selectedDrawingOverlayTargetOf(editor.surface)!;
    const position = nudgedImagePosition(target, dx, dy)!;
    expect(editor.exec({ type: 'setImagePosition', ...position }).ok).toBe(true);
  };
  const shows = (editor: Editor, dx: number, dy: number) => {
    const shape = firstFloat(editor)!;
    expect(shape.x - start.x).toBeCloseTo(dx, 3);
    expect(shape.y - start.y).toBeCloseTo(dy, 3);
  };
  pause();
  nudge(alice, 1, 0);
  nudge(bob, 0, 10);
  sync();
  resume();
  converged();
  for (const editor of [alice, bob, await join()]) shows(editor, 1, 10);
  // Each undo restores the alignment of its own axis only.
  expect(alice.exec({ type: 'undo' }).ok).toBe(true);
  converged();
  for (const editor of [alice, bob]) shows(editor, 0, 10);
  expect(bob.exec({ type: 'undo' }).ok).toBe(true);
  converged();
  for (const editor of [alice, bob]) shows(editor, 0, 0);
  expect(alice.exec({ type: 'redo' }).ok).toBe(true);
  converged();
  for (const editor of [alice, bob]) shows(editor, 1, 0);
});

for (const first of ['alice', 'bob'] as const) {
  test(`a move to the same place keeps a concurrent move when ${first} writes first`, async () => {
    const { alice, bob, paragraphId, pause, resume, sync, converged, join } =
      await withWrappedPicture();
    // An offset and a base on each axis (CT_PosH and CT_PosV, ECMA-376 Part 1, 20.4.2.10 and
    // 20.4.2.11). The picture already has them, so Alice's command has nothing to share.
    const { mode: _, ...same } = alice.snapshot().image!.position!;
    const before = firstFloat(bob)!;
    expect(bob.surface!.selectDrawing(before.drawingNodeId, paragraphId)).toBe(true);
    const keep = () =>
      expect(alice.exec({ type: 'setImagePosition', ...same })).toEqual({
        ok: true,
        changed: false,
      });
    const move = () =>
      expect(bob.exec({ type: 'setImagePosition', verticalEmu: 9 * EMU })).toEqual({
        ok: true,
        changed: true,
      });
    pause();
    for (const step of first === 'alice' ? [keep, move] : [move, keep]) step();
    sync();
    resume();
    converged();
    for (const editor of [alice, bob, await join()])
      expect(firstFloat(editor)!.y - before.y).toBeCloseTo(9, 3);
    expect(bob.exec({ type: 'undo' }).ok).toBe(true);
    converged();
    expect(firstFloat(alice)!.y).toBeCloseTo(before.y, 3);
  });
}

test('a downward picture move and typing between paragraphs keep the same position on all peers', async () => {
  const { alice, bob, paragraphId, pause, resume, sync, converged, join } =
    await withWrappedPicture();
  const ids = alice.surface!.session.paragraphIds();
  const before = firstFloat(alice)!;
  const target = ids[5]!;
  const top = paragraphTop(alice, target) + 2;
  const point = { paragraphId: ids[3]!, offset: 0 };
  bob.surface!.setSelection({ anchor: point, head: point });
  pause();
  expect(bob.exec({ type: 'insertText', text: 'Between paragraphs. '.repeat(5) }).ok).toBe(true);
  expect(
    alice.exec({
      type: 'setImagePosition',
      verticalEmu: Math.round((top - before.verticalFrameOrigin) * EMU),
    }).ok
  ).toBe(true);
  sync();
  resume();
  converged();
  function check(editor: Editor, y: number) {
    const picture = firstFloat(editor)!;
    expect(picture.anchorParagraphId).toBe(paragraphId);
    expect(picture.y).toBeCloseTo(y, 3);
    expect(editor.findMatches('Between paragraphs.')).toHaveLength(5);
  }
  check(alice, top);
  check(bob, top);
  expect(alice.exec({ type: 'undo' }).ok).toBe(true);
  converged();
  check(bob, before.y);
  expect(alice.exec({ type: 'redo' }).ok).toBe(true);
  converged();
  check(bob, top);
  check(await join(), top);
});

/** The wrap polygon points of the first floating picture, as `name x,y`. */
function wrapPoints(editor: Editor): string[] {
  const id = firstFloat(editor)!.drawingNodeId;
  const points: string[] = [];
  walk(mainPart(editor.surface!.session.currentPackage()).root, (drawing) => {
    if (drawing.id !== id) return;
    walk(drawing, (node) => {
      if (node.kind === 'textValue' || node.localName !== 'wrapPolygon') return;
      for (const point of node.children) {
        if (point.kind === 'textValue') continue;
        const value = (name: string) => point.attributes.find((a) => a.localName === name)?.value;
        points.push(`${point.localName} ${value('x')},${value('y')}`);
      }
    });
  });
  return points;
}

for (const wrap of ['tight', 'through'] as const) {
  test(`a change to ${wrap} wrapping and a downward move agree on both peers and after reopen`, async () => {
    const { alice, bob, paragraphId, converged } = await withWrappedPicture();
    expect(alice.exec({ type: 'setImageWrapType', target: wrap }).ok).toBe(true);
    converged();
    const top = paragraphTop(alice, alice.surface!.session.paragraphIds()[5]!) + 3;
    expect(
      alice.exec({
        type: 'setImagePosition',
        verticalEmu: Math.round((top - firstFloat(alice)!.verticalFrameOrigin) * EMU),
      }).ok
    ).toBe(true);
    converged();
    const reopened = createDocxEditor({
      container: document.createElement('div'),
      document: new Uint8Array(await bob.save()),
    });
    editors.push(reopened);
    for (const editor of [alice, bob, reopened]) {
      const picture = firstFloat(editor)!;
      expect(picture.wrap).toBe(wrap);
      expect(picture.y).toBeCloseTo(top, 3);
      expect(wrapPoints(editor)).toEqual([
        'start 0,0',
        'lineTo 21600,0',
        'lineTo 21600,21600',
        'lineTo 0,21600',
        'lineTo 0,0',
      ]);
    }
    for (const editor of [alice, bob]) {
      expect(firstFloat(editor)!.anchorParagraphId).toBe(paragraphId);
    }
  });
}

for (const distance of [1, 352]) {
  test(`a concurrent delete wins over a ${distance} pt move of the wrapped picture`, async () => {
    const { alice, bob, paragraphId, pause, resume, sync, converged } = await withWrappedPicture();
    const id = firstFloat(bob)!.drawingNodeId;
    expect(bob.surface!.selectDrawing(id, paragraphId)).toBe(true);
    pause();
    expect(bob.exec({ type: 'deleteImage' }).ok).toBe(true);
    expect(alice.exec({ type: 'setImagePosition', verticalEmu: distance * EMU }).ok).toBe(true);
    sync();
    resume();
    converged();
    for (const editor of [alice, bob]) {
      const floats = editor.surface!.layout().pages.flatMap((page) => page.anchoredDrawings ?? []);
      expect(floats).toHaveLength(1);
      expect(floats[0]!.anchorParagraphId).not.toBe(paragraphId);
    }
  });
}

test('a re-anchored chart replicates, undoes, and reaches a late peer', async () => {
  const { alice, bob, converged, join } = await withFloatingChart();
  const ids = alice.surface!.session.paragraphIds();
  expect(moveInto(alice, ids[0]!).ok).toBe(true);
  converged();
  expect(firstFloat(bob)?.anchorParagraphId).toBe(ids[0]!);
  const late = await join();
  expect(firstFloat(late)?.anchorParagraphId).toBe(ids[0]!);
  expect(alice.exec({ type: 'undo' }).ok).toBe(true);
  converged();
  expect(firstFloat(bob)?.anchorParagraphId).toBe(ids.at(-1)!);
  expect(alice.exec({ type: 'redo' }).ok).toBe(true);
  converged();
  expect(firstFloat(bob)?.anchorParagraphId).toBe(ids[0]!);
});

test('a re-anchor converges with typing in the target paragraph', async () => {
  const { alice, bob, converged, sync, pause, resume } = await withFloatingChart();
  const ids = alice.surface!.session.paragraphIds();
  pause();
  bob.surface!.setSelection({
    anchor: { paragraphId: ids[1]!, offset: 0 },
    head: { paragraphId: ids[1]!, offset: 0 },
  });
  expect(bob.exec({ type: 'insertText', text: 'Typed first. ' }).ok).toBe(true);
  expect(moveInto(alice, ids[1]!).ok).toBe(true);
  sync();
  resume();
  converged();
  expect(firstFloat(bob)?.anchorParagraphId).toBe(ids[1]!);
  expect(bob.findMatches('Typed first.')).toHaveLength(1);
});

test('a re-anchor converges with a delete of the chart by another peer', async () => {
  const { alice, bob, converged, sync, pause, resume } = await withFloatingChart();
  const ids = alice.surface!.session.paragraphIds();
  const chartId = firstFloat(bob)!.drawingNodeId;
  expect(bob.surface!.selectDrawing(chartId, ids.at(-1)!)).toBe(true);
  pause();
  expect(bob.exec({ type: 'deleteImage' }).ok).toBe(true);
  expect(moveInto(alice, ids[1]!).ok).toBe(true);
  sync();
  resume();
  converged();
  // Both peers agree on one outcome, and no chart remains twice.
  const left = alice.surface!.layout().pages.flatMap((p) => p.anchoredDrawings ?? []);
  expect(left.length).toBeLessThanOrEqual(1);
});
