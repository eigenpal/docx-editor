/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// A square-wrapped shape that `wp:align` places in a narrow table cell (`wp:wrapSquare`,
// CT_WrapSquare, ECMA-376 Part 1, §20.4.2.17; `wp:positionV`, CT_PosV, §20.4.2.11) moves the
// empty paragraph mark below it. The row height (`w:trHeight`, CT_Height, §17.4.80) is the same
// for every participant.
import { afterEach, expect, test } from 'bun:test';
import { createDocxEditor } from '@docx-editor.dev/core/editor';
import { caretAt } from '@docx-editor.dev/core/layout';
import { collaborationModule } from '../collaboration-module.ts';
import { createPeerHarness, zipDocument } from './document-peer-support.ts';
import { packageFingerprint, saveReopenDigest } from './document-support.ts';

const harness = createPeerHarness('cell-shape-row-height-room', { offlineEditing: true });
type Editor = ReturnType<typeof createDocxEditor>;
const editors: Editor[] = [];
afterEach(() => {
  for (const editor of editors.splice(0)) editor.destroy();
  harness.cleanup();
});

const DML = 'http://schemas.openxmlformats.org/drawingml/2006';
const WPS = 'http://schemas.microsoft.com/office/word/2010/wordprocessingShape';
const EXTENT = `cx="${29 * 12_700}" cy="${34 * 12_700}"`;
const SHAPE =
  `<w:r><w:drawing><wp:anchor xmlns:wp="${DML}/wordprocessingDrawing" distT="0" distB="0" distL="0" distR="0" simplePos="0" relativeHeight="1" behindDoc="0" locked="0" layoutInCell="1" allowOverlap="1">` +
  '<wp:simplePos x="0" y="0"/><wp:positionH relativeFrom="margin"><wp:align>center</wp:align></wp:positionH>' +
  '<wp:positionV relativeFrom="margin"><wp:align>bottom</wp:align></wp:positionV>' +
  `<wp:extent ${EXTENT}/><wp:wrapSquare wrapText="bothSides"/><wp:docPr id="1" name="Shape"/><wp:cNvGraphicFramePr/>` +
  `<a:graphic xmlns:a="${DML}/main"><a:graphicData uri="${WPS}"><wps:wsp xmlns:wps="${WPS}"><wps:cNvSpPr/>` +
  `<wps:spPr><a:xfrm><a:off x="0" y="0"/><a:ext ${EXTENT}/></a:xfrm><a:prstGeom prst="ellipse"><a:avLst/></a:prstGeom></wps:spPr>` +
  '<wps:bodyPr/></wps:wsp></a:graphicData></a:graphic></wp:anchor></w:drawing></w:r>';
const cell = (width: number, inner: string) =>
  `<w:tc><w:tcPr><w:tcW w:w="${width}" w:type="dxa"/></w:tcPr><w:p>${inner}</w:p></w:tc>`;
const DOCUMENT = zipDocument(
  '<w:tbl><w:tblPr><w:tblW w:w="9000" w:type="dxa"/><w:tblLayout w:type="fixed"/></w:tblPr>' +
    '<w:tblGrid><w:gridCol w:w="1008"/><w:gridCol w:w="7992"/></w:tblGrid><w:tr>' +
    '<w:trPr><w:trHeight w:val="288" w:hRule="atLeast"/></w:trPr>' +
    cell(1008, SHAPE) +
    cell(7992, '<w:r><w:t>Label</w:t></w:r>') +
    '</w:tr></w:tbl><w:p><w:r><w:t>After</w:t></w:r></w:p>'
);

function open(source: Uint8Array, modules: Parameters<typeof createDocxEditor>[0]['modules']) {
  const editor = createDocxEditor({
    container: document.createElement('div'),
    document: source,
    modules,
  });
  editors.push(editor);
  return editor;
}

/** The row height, and the first line and shape tops in the row, in points. */
function placed(editor: Editor) {
  const page = editor.surface!.layout().pages[0]!;
  const table = page.fragments.find((fragment) => fragment.kind === 'table');
  if (table?.kind !== 'table') throw new Error('Missing table');
  const row = table.rows[0]!;
  const block = row.cells[0]!.blocks[0]!;
  if (block.kind !== 'paragraph') throw new Error('Missing cell paragraph');
  const shape = page.anchoredDrawings?.[0];
  return {
    row: row.box.height,
    line: block.lines[0]!.box.y - row.box.y,
    shape: shape ? shape.y - row.box.y : null,
  };
}

test('a shape in an empty cell gives every participant the same row height', async () => {
  const peers = await harness.pair(DOCUMENT);
  const mount = (peer: typeof peers.alice) => {
    peer.detach();
    return open(peer.room.document, [collaborationModule({ session: peer.room.session })]);
  };
  const alice = mount(peers.alice);
  const bob = mount(peers.bob);
  const flush = () => {
    peers.alice.room.session.flushPendingJournals();
    peers.bob.room.session.flushPendingJournals();
  };
  /** Both peers and the saved file have one document and one row. */
  const converged = () => {
    flush();
    const left = alice.surface!.session.currentPackage();
    const right = bob.surface!.session.currentPackage();
    expect(packageFingerprint(right)).toBe(packageFingerprint(left));
    expect(saveReopenDigest(right)).toEqual(saveReopenDigest(left));
    const at = placed(alice);
    expect(placed(bob)).toEqual(at);
    expect(placed(open(alice.surface!.session.save(), []))).toEqual(at);
    return at;
  };
  const anchorId = alice.surface!.session.paragraphIds()[0]!;
  const caret = (editor: Editor, offset: number) => {
    const point = { paragraphId: anchorId, offset };
    editor.surface!.setSelection({ anchor: point, head: point });
  };

  const empty = converged();
  expect(empty.shape).toBe(0);
  expect(empty.line).toBeCloseTo(34, 2);
  expect(empty.row).toBeGreaterThan(34);
  for (const editor of [alice, bob]) {
    const mark = caretAt(editor.surface!.layout(), { paragraphId: anchorId, offset: 1 })!;
    expect(mark.y).toBeGreaterThanOrEqual(empty.line);
  }

  // One peer types beside the shape while the other peer edits the label offline.
  peers.pause();
  caret(alice, 1);
  expect(alice.exec({ type: 'insertText', text: 'A' }).ok).toBe(true);
  const label = { paragraphId: bob.surface!.session.paragraphIds()[1]!, offset: 5 };
  bob.surface!.setSelection({ anchor: label, head: label });
  expect(bob.exec({ type: 'insertText', text: ' two' }).ok).toBe(true);
  flush();
  peers.resume();
  const typed = converged();
  expect(typed.line).toBeCloseTo(34, 2);
  expect(alice.findMatches('Label two')).toHaveLength(1);
  expect(bob.findMatches('A')).not.toHaveLength(0);

  expect(alice.exec({ type: 'undo' }).ok).toBe(true);
  expect(converged()).toEqual(empty);
  expect(alice.exec({ type: 'redo' }).ok).toBe(true);
  expect(converged()).toEqual(typed);
  expect(alice.exec({ type: 'undo' }).ok).toBe(true);
  expect(converged()).toEqual(empty);

  // A concurrent delete of the shape wins over typing in its paragraph.
  const { drawingNodeId, anchorParagraphId } =
    alice.surface!.layout().pages[0]!.anchoredDrawings![0]!;
  peers.pause();
  expect(alice.surface!.selectDrawing(drawingNodeId, anchorParagraphId)).toBe(true);
  expect(alice.exec({ type: 'deleteImage' }).ok).toBe(true);
  caret(bob, 1);
  expect(bob.exec({ type: 'insertText', text: 'B' }).ok).toBe(true);
  flush();
  peers.resume();
  const deleted = converged();
  expect(deleted.shape).toBeNull();
  expect(deleted.line).toBe(0);
  expect(deleted.row).toBeLessThan(empty.row);
});
