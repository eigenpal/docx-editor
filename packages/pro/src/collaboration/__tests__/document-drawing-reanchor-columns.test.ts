/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// A floating shape that moves between text columns (w:cols, CT_Columns, ECMA-376 Part 1, 17.6.4)
// takes its anchor from the column where it lands, on every participant.
import { afterEach, expect, test } from 'bun:test';
import { GlobalRegistrator } from '@happy-dom/global-registrator';
import { createDocxEditor } from '@docx-editor.dev/core/editor';
import { collaborationModule } from '../collaboration-module.ts';
import { createPeerHarness, zipDocument, type Peer } from './document-peer-support.ts';
import { packageFingerprint, saveReopenDigest } from './document-support.ts';

if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();
const harness = createPeerHarness('drawing-reanchor-columns-room', { offlineEditing: true });
type Editor = ReturnType<typeof createDocxEditor>;
const editors: Editor[] = [];
afterEach(() => {
  for (const editor of editors.splice(0)) editor.destroy();
  harness.cleanup();
});

const EMU = 12_700;
const WPS = 'http://schemas.microsoft.com/office/word/2010/wordprocessingShape';
const SHAPE =
  '<w:r><w:drawing><wp:anchor xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" ' +
  'distT="0" distB="0" distL="0" distR="0" simplePos="0" relativeHeight="1" behindDoc="0" ' +
  'locked="0" layoutInCell="1" allowOverlap="1"><wp:simplePos x="0" y="0"/>' +
  `<wp:positionH relativeFrom="column"><wp:posOffset>${20 * EMU}</wp:posOffset></wp:positionH>` +
  `<wp:positionV relativeFrom="paragraph"><wp:posOffset>${5 * EMU}</wp:posOffset></wp:positionV>` +
  `<wp:extent cx="${30 * EMU}" cy="${30 * EMU}"/><wp:wrapNone/><wp:docPr id="1" name="Shape"/>` +
  '<a:graphic xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main">' +
  `<a:graphicData uri="${WPS}"><wps:wsp xmlns:wps="${WPS}"><wps:cNvSpPr/><wps:spPr><a:xfrm>` +
  `<a:off x="0" y="0"/><a:ext cx="${30 * EMU}" cy="${30 * EMU}"/></a:xfrm><a:prstGeom prst="rect">` +
  '<a:avLst/></a:prstGeom></wps:spPr><wps:bodyPr/></wps:wsp></a:graphicData></a:graphic>' +
  '</wp:anchor></w:drawing></w:r>';
const paragraph = (text: string, run = '') =>
  '<w:p><w:pPr><w:spacing w:before="0" w:after="0" w:line="400" w:lineRule="exact"/></w:pPr>' +
  `${run}<w:r><w:t>${text}</w:t></w:r></w:p>`;
const NUMBERS = [1, 2, 3, 4, 5, 6];
/** `L1` to `L6` in the first column, `R1` to `R6` in the second, and the shape in `R4`. */
const BODY =
  NUMBERS.map((n) => paragraph(`L${n}`)).join('') +
  NUMBERS.map((n) =>
    paragraph(`R${n}`, n === 1 ? '<w:r><w:br w:type="column"/></w:r>' : n === 4 ? SHAPE : '')
  ).join('') +
  '<w:sectPr><w:pgSz w:w="8000" w:h="8000"/><w:pgMar w:top="800" w:left="800" w:right="800" w:bottom="800"/>' +
  '<w:cols w:num="2" w:space="400"/></w:sectPr>';
const idOf = (editor: Editor, name: string) =>
  editor.surface!.session.paragraphIds()[(name[0] === 'L' ? 0 : 6) + Number(name[1]) - 1]!;

function mount({ room }: Peer): Editor {
  const editor = createDocxEditor({
    container: document.createElement('div'),
    document: room.document,
    modules: [collaborationModule({ session: room.session })],
  });
  editors.push(editor);
  return editor;
}

async function open() {
  const peers = await harness.pair(zipDocument(BODY));
  const [alice, bob] = [peers.alice, peers.bob].map((peer) => {
    peer.detach();
    return mount(peer);
  }) as [Editor, Editor];
  function sync() {
    peers.alice.room.session.flushPendingJournals();
    peers.bob.room.session.flushPendingJournals();
  }
  return {
    alice,
    bob,
    pause: peers.pause,
    reconnect() {
      sync();
      peers.resume();
      sync();
    },
    /** Both participants, a late one, and the saved file show the shape in one place, or no shape. */
    async agree(anchor: string | null, x = 0, y = 0) {
      sync();
      const [left, right] = [alice, bob].map((e) => e.surface!.session.currentPackage());
      expect(packageFingerprint(right!)).toBe(packageFingerprint(left!));
      expect(saveReopenDigest(right!)).toEqual(saveReopenDigest(left!));
      const late = await harness.join(peers.alice, `late-${editors.length}`);
      late.detach();
      const reopened = createDocxEditor({
        container: document.createElement('div'),
        document: new Uint8Array(await bob.save()),
      });
      editors.push(reopened);
      for (const editor of [alice, bob, mount(late), reopened]) {
        const found = shapes(editor);
        expect(found).toHaveLength(anchor ? 1 : 0);
        if (!anchor) continue;
        expect(found[0]!.anchorParagraphId).toBe(idOf(editor, anchor));
        expect(found[0]!.x).toBeCloseTo(x, 3);
        expect(found[0]!.y).toBeCloseTo(y, 3);
      }
    },
  };
}

const shapes = (editor: Editor) =>
  editor.surface!.layout().pages.flatMap((page) => page.anchoredDrawings ?? []);

/** Moves the shape by `dx` and `dy` points and returns where it is shown then. */
function moveBy(editor: Editor, dx: number, dy: number) {
  const shape = shapes(editor)[0]!;
  expect(editor.surface!.selectDrawing(shape.drawingNodeId, shape.anchorParagraphId)).toBe(true);
  const result = editor.exec({
    type: 'setImagePosition',
    horizontalEmu: Math.round((shape.x + dx - shape.horizontalFrameOrigin) * EMU),
    verticalEmu: Math.round((shape.y + dy - shape.verticalFrameOrigin) * EMU),
  });
  expect(result.ok).toBe(true);
  return { x: shape.x + dx, y: shape.y + dy };
}

test('a step in the second column, undo, and redo keep one place for all participants', async () => {
  const { alice, agree } = await open();
  const start = shapes(alice)[0]!;
  const { x, y } = moveBy(alice, 1, -10);
  await agree('R3', x, y);
  expect(alice.exec({ type: 'undo' }).ok).toBe(true);
  await agree('R4', start.x, start.y);
  expect(alice.exec({ type: 'redo' }).ok).toBe(true);
  await agree('R3', x, y);
});

test('a drag to the other column agrees with typing there while disconnected', async () => {
  const { alice, bob, pause, reconnect, agree } = await open();
  pause();
  const point = { paragraphId: idOf(bob, 'L5'), offset: 0 };
  bob.surface!.setSelection({ anchor: point, head: point });
  expect(bob.exec({ type: 'insertText', text: 'Typed ' }).ok).toBe(true);
  const { x, y } = moveBy(alice, -170, 20);
  reconnect();
  await agree('L5', x, y);
  for (const editor of [alice, bob]) expect(editor.findMatches('Typed L5')).toHaveLength(1);
});

test('a drag to the other column agrees with a deletion of the shape', async () => {
  const { alice, bob, pause, reconnect, agree } = await open();
  pause();
  const shape = shapes(bob)[0]!;
  expect(bob.surface!.selectDrawing(shape.drawingNodeId, shape.anchorParagraphId)).toBe(true);
  expect(bob.exec({ type: 'deleteImage' }).ok).toBe(true);
  moveBy(alice, -170, 20);
  reconnect();
  const left = shapes(alice);
  expect(left.length).toBeLessThanOrEqual(1);
  await agree(left.length ? 'L5' : null, left[0]?.x, left[0]?.y);
});
