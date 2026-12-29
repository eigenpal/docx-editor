/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// A picture with square wrapping (`wp:wrapSquare`, CT_WrapSquare, ECMA-376 Part 1, 20.4.2.17) can
// cover the line of the next paragraph. When that paragraph holds only a picture with no wrapping
// (`wp:wrapNone`, CT_WrapNone, 20.4.2.15), its mark moves below the first picture for everyone.
// A line with text before that picture moves in the same way.
import { unzipSync, zipSync } from 'fflate';
import { afterEach, expect, test } from 'bun:test';
import { GlobalRegistrator } from '@happy-dom/global-registrator';
import { applyAwarenessUpdate, encodeAwarenessUpdate } from 'y-protocols/awareness';
import { createDocxEditor } from '@docx-editor.dev/core/editor';
import { caretAt, paragraphFragmentsOf } from '@docx-editor.dev/core/layout';
import { COMPAT_SETTING_URI } from '../../../../core/src/layout/compatibility/compatibility-profile.ts';
import { collaborationModule } from '../collaboration-module.ts';
import { createPeerHarness, W, zipDocument } from './document-peer-support.ts';
import { packageFingerprint, saveReopenDigest } from './document-support.ts';

if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();
const harness = createPeerHarness('mark-below-picture-room', { offlineEditing: true });
type Editor = ReturnType<typeof createDocxEditor>;
const editors: Editor[] = [];
afterEach(() => {
  for (const editor of editors.splice(0)) editor.destroy();
  harness.cleanup();
});

const EMU = 12_700;
const DML = 'http://schemas.openxmlformats.org/drawingml/2006';
const REL = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const PNG =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/l9sAAAAASUVORK5CYII=';

/** A paragraph of 8pt text with an exact line height in points. */
const paragraph = (line: number, runs: string) =>
  `<w:p><w:pPr><w:spacing w:before="0" w:after="0" w:line="${line * 20}" w:lineRule="exact"/>` +
  `<w:rPr><w:sz w:val="16"/></w:rPr></w:pPr>${runs}</w:p>`;
const text = (value: string) => `<w:r><w:rPr><w:sz w:val="16"/></w:rPr><w:t>${value}</w:t></w:r>`;

function picture(id: number, top: number, width: number, height: number, wrap: string): string {
  const size = `cx="${width * EMU}" cy="${height * EMU}"`;
  return (
    `<w:r><w:drawing><wp:anchor xmlns:wp="${DML}/wordprocessingDrawing" distT="0" distB="0" distL="0" distR="0" simplePos="0" relativeHeight="${id}" behindDoc="0" locked="0" layoutInCell="1" allowOverlap="1">` +
    '<wp:simplePos x="0" y="0"/><wp:positionH relativeFrom="column"><wp:posOffset>0</wp:posOffset></wp:positionH>' +
    `<wp:positionV relativeFrom="paragraph"><wp:posOffset>${top * EMU}</wp:posOffset></wp:positionV>` +
    `<wp:extent ${size}/>${wrap}<wp:docPr id="${id}" name="Picture ${id}"/>` +
    `<a:graphic xmlns:a="${DML}/main"><a:graphicData uri="${DML}/picture"><pic:pic xmlns:pic="${DML}/picture">` +
    `<pic:nvPicPr><pic:cNvPr id="${id}" name=""/><pic:cNvPicPr/></pic:nvPicPr>` +
    `<pic:blipFill><a:blip xmlns:r="${REL}" r:embed="rImage"/><a:stretch><a:fillRect/></a:stretch></pic:blipFill>` +
    `<pic:spPr><a:xfrm><a:off x="0" y="0"/><a:ext ${size}/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></pic:spPr>` +
    '</pic:pic></a:graphicData></a:graphic></wp:anchor></w:drawing></w:r>'
  );
}

/**
 * A 14pt line, a 14pt paragraph whose picture covers 31pt to 68pt of the full 468pt column, a
 * 10pt paragraph at 28pt that holds `before` and then a small picture, and a 13pt line.
 */
function pictureDocument(before = ''): Uint8Array {
  const entries = unzipSync(
    zipDocument(
      paragraph(14, text('Lead')) +
        paragraph(14, picture(1, 17, 468, 37, '<wp:wrapSquare wrapText="bothSides"/>')) +
        paragraph(10, before + picture(2, 44, 210, 8, '<wp:wrapNone/>')) +
        paragraph(13, text('Next')) +
        '<w:sectPr><w:pgSz w:w="12240" w:h="15840"/><w:pgMar w:top="1440" w:right="1440" ' +
        'w:bottom="1440" w:left="1440" w:header="720" w:footer="720" w:gutter="0"/></w:sectPr>',
      {
        overrides:
          '<Default Extension="png" ContentType="image/png"/>' +
          '<Override PartName="/word/settings.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.settings+xml"/>',
        documentRels:
          '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
          `<Relationship Id="rSettings" Type="${REL}/settings" Target="settings.xml"/>` +
          `<Relationship Id="rImage" Type="${REL}/image" Target="media/image1.png"/></Relationships>`,
        extraXml: {
          'word/settings.xml':
            `<w:settings xmlns:w="${W}"><w:compat><w:compatSetting w:name="compatibilityMode" ` +
            `w:uri="${COMPAT_SETTING_URI}" w:val="15"/></w:compat></w:settings>`,
        },
      }
    )
  );
  entries['word/media/image1.png'] = Uint8Array.from(atob(PNG), (c) => c.charCodeAt(0));
  return zipSync(entries);
}

function open(document_: Uint8Array, modules: Parameters<typeof createDocxEditor>[0]['modules']) {
  const editor = createDocxEditor({
    container: document.createElement('div'),
    document: document_,
    modules,
  });
  editors.push(editor);
  return editor;
}

const firstPage = (editor: Editor) => editor.surface!.layout().pages[0]!;
const lineTops = (editor: Editor) =>
  paragraphFragmentsOf(firstPage(editor)).map((fragment) => fragment.lines[0]!.box.y);

async function pair(before = '') {
  const peers = await harness.pair(pictureDocument(before));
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
  /** Both peers, and the saved file, hold the mark, the next line and the pictures here. */
  function converged(expected: { mark: number; next: number; pictures: readonly number[] }) {
    flush();
    const left = alice.surface!.session.currentPackage();
    const right = bob.surface!.session.currentPackage();
    expect(packageFingerprint(right)).toBe(packageFingerprint(left));
    expect(saveReopenDigest(right)).toEqual(saveReopenDigest(left));
    for (const editor of [alice, bob, open(alice.surface!.session.save(), [])]) {
      const [, , mark, next] = lineTops(editor);
      expect(mark).toBeCloseTo(expected.mark, 3);
      expect(next).toBeCloseTo(expected.next, 3);
      const pictures = firstPage(editor).anchoredDrawings ?? [];
      expect(pictures).toHaveLength(expected.pictures.length);
      for (const [index, top] of expected.pictures.entries())
        expect(pictures[index]!.y).toBeCloseTo(top, 3);
    }
  }
  const resume = () => {
    flush();
    peers.resume();
  };
  return { alice, bob, peers, converged, pause: peers.pause, resume };
}

function selectPicture(editor: Editor) {
  const record = firstPage(editor).anchoredDrawings![0]!;
  expect(editor.surface!.selectDrawing(record.drawingNodeId, record.anchorParagraphId)).toBe(true);
}

/** Puts the caret `offset` characters into the paragraph that starts with `text`. */
function caretIn(editor: Editor, text: string, offset = 0) {
  const match = editor.findMatches(text)[0]!;
  const point = { paragraphId: match.blockId, offset: match.start + offset };
  editor.surface!.setSelection({ anchor: point, head: point });
  return point;
}

const below = { mark: 68, next: 78, pictures: [31, 72] };
const inPlace = { mark: 28, next: 38 };

test('a move of the first picture and concurrent typing keep one place', async () => {
  const { alice, bob, converged, pause, resume } = await pair();
  converged(below);
  pause();
  selectPicture(alice);
  expect(alice.exec({ type: 'setImagePosition', verticalEmu: 100 * EMU }).ok).toBe(true);
  caretIn(bob, 'Next');
  expect(bob.exec({ type: 'insertText', text: 'Peer ' }).ok).toBe(true);
  resume();
  converged({ ...inPlace, pictures: [114, 72] });
  expect(alice.findMatches('Peer ')).toHaveLength(1);
  expect(alice.exec({ type: 'undo' }).ok).toBe(true);
  converged(below);
  expect(alice.exec({ type: 'redo' }).ok).toBe(true);
  converged({ ...inPlace, pictures: [114, 72] });
  expect(bob.findMatches('Peer ')).toHaveLength(1);
});

test('a concurrent delete of the first picture returns the mark to its place', async () => {
  const { alice, bob, converged, pause, resume } = await pair();
  selectPicture(bob);
  pause();
  expect(bob.exec({ type: 'deleteImage' }).ok).toBe(true);
  caretIn(alice, 'Lead');
  expect(alice.exec({ type: 'insertText', text: 'Peer ' }).ok).toBe(true);
  resume();
  converged({ ...inPlace, pictures: [72] });
  expect(bob.exec({ type: 'undo' }).ok).toBe(true);
  converged(below);
});

test('a remote caret at the moved mark stands where the local caret does', async () => {
  const { alice, bob, peers, converged } = await pair();
  converged(below);
  const paragraphId = paragraphFragmentsOf(firstPage(alice))[2]!.paragraphId;
  const point = { paragraphId, offset: 1 };
  alice.surface!.setSelection({ anchor: point, head: point });
  applyAwarenessUpdate(
    peers.bob.awareness,
    encodeAwarenessUpdate(peers.alice.awareness, [peers.alice.ydoc.clientID]),
    'test'
  );
  const { head } = peers.bob.room.session.remoteSelections()[0]!;
  const local = caretAt(alice.surface!.layout(), point);
  expect(local).toBeTruthy();
  expect(local!.y).toBeGreaterThanOrEqual(below.mark - 0.001);
  expect(caretAt(bob.surface!.layout(), { paragraphId: head.nodeId, offset: head.offset })).toEqual(
    local
  );
});

test('text typed before the second picture stays below the first one for both editors', async () => {
  const { alice, bob, converged, pause, resume } = await pair(text('X1'));
  converged(below);
  pause();
  selectPicture(alice);
  expect(alice.exec({ type: 'setImagePosition', verticalEmu: 100 * EMU }).ok).toBe(true);
  caretIn(bob, 'X1', 2);
  expect(bob.exec({ type: 'insertText', text: ' Peer' }).ok).toBe(true);
  resume();
  converged({ ...inPlace, pictures: [114, 72] });
  expect(alice.findMatches('X1 Peer')).toHaveLength(1);
  expect(alice.exec({ type: 'undo' }).ok).toBe(true);
  converged(below);
  expect(bob.findMatches('X1 Peer')).toHaveLength(1);
  expect(alice.exec({ type: 'redo' }).ok).toBe(true);
  converged({ ...inPlace, pictures: [114, 72] });
});

test('a concurrent delete of the first picture returns the text line to its place', async () => {
  const { alice, bob, converged, pause, resume } = await pair(text('X1'));
  selectPicture(bob);
  pause();
  expect(bob.exec({ type: 'deleteImage' }).ok).toBe(true);
  caretIn(alice, 'X1');
  expect(alice.exec({ type: 'insertText', text: 'Peer ' }).ok).toBe(true);
  resume();
  converged({ ...inPlace, pictures: [72] });
  expect(bob.exec({ type: 'undo' }).ok).toBe(true);
  converged(below);
  expect(bob.findMatches('Peer X1')).toHaveLength(1);
});
