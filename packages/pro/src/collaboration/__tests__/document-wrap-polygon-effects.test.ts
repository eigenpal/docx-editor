/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// The polygon of a tight wrap (`wp:wrapPolygon`, CT_WrapPath, ECMA-376 Part 1, 20.4.2.16) is its
// whole contour, so `wp:effectExtent` (CT_EffectExtent, 20.4.2.6) does not grow it. The text
// beside the picture starts at the same place for each participant and in the saved file.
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
const harness = createPeerHarness('wrap-polygon-effects-room', { offlineEditing: true });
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

const LABELS = ['S0', 'S1', 'S2', 'S3', 'S4', 'S5'];
/** The contour starts just outside the extent and ends 21481 units right and 21917 units down. */
const CONTOUR =
  '<wp:wrapTight wrapText="bothSides"><wp:wrapPolygon edited="0"><wp:start x="-716" y="-731"/>' +
  '<wp:lineTo x="-716" y="21917"/><wp:lineTo x="21481" y="21917"/><wp:lineTo x="21481" y="10800"/>' +
  '<wp:lineTo x="21481" y="-731"/><wp:lineTo x="-716" y="-731"/></wp:wrapPolygon></wp:wrapTight>';
/** Where text beside the contour starts, with the 9pt wrap distance. */
const BESIDE = 10 + (45.25 * 21_481) / 21_600 + 9;

/** A 45.25pt by 36pt picture, 10pt into the column and 10.6pt below its paragraph. */
const PICTURE =
  `<w:r><w:drawing><wp:anchor xmlns:wp="${DML}/wordprocessingDrawing" distT="0" distB="0" distL="${9 * EMU}" distR="${9 * EMU}" simplePos="0" relativeHeight="1" behindDoc="0" locked="0" layoutInCell="1" allowOverlap="1">` +
  `<wp:simplePos x="0" y="0"/><wp:positionH relativeFrom="column"><wp:posOffset>${10 * EMU}</wp:posOffset></wp:positionH>` +
  `<wp:positionV relativeFrom="paragraph"><wp:posOffset>${10.6 * EMU}</wp:posOffset></wp:positionV>` +
  `<wp:extent cx="${45.25 * EMU}" cy="${36 * EMU}"/><wp:effectExtent l="19050" t="19050" r="15875" b="27305"/>` +
  `${CONTOUR}<wp:docPr id="1" name="Picture 1"/>` +
  `<a:graphic xmlns:a="${DML}/main"><a:graphicData uri="${DML}/picture"><pic:pic xmlns:pic="${DML}/picture">` +
  '<pic:nvPicPr><pic:cNvPr id="1" name=""/><pic:cNvPicPr/></pic:nvPicPr>' +
  `<pic:blipFill><a:blip xmlns:r="${REL}" r:embed="rImage"/><a:stretch><a:fillRect/></a:stretch></pic:blipFill>` +
  `<pic:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="${45.25 * EMU}" cy="${36 * EMU}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></pic:spPr>` +
  '</pic:pic></a:graphicData></a:graphic></wp:anchor></w:drawing></w:r>';

/** Labels on exact 12pt lines, with the picture in the first paragraph. */
function pictureDocument(): Uint8Array {
  const labels = LABELS.map(
    (label, index) =>
      '<w:p><w:pPr><w:spacing w:before="0" w:after="0" w:line="240" w:lineRule="exact"/></w:pPr>' +
      `${index === 0 ? PICTURE : ''}<w:r><w:rPr><w:sz w:val="16"/></w:rPr><w:t>${label}</w:t></w:r></w:p>`
  ).join('');
  const entries = unzipSync(
    zipDocument(
      labels +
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
/** The left edge of each label. */
const lefts = (editor: Editor) =>
  paragraphFragmentsOf(firstPage(editor)).map((fragment) => fragment.lines[0]!.spans[0]!.box.x);

async function pair() {
  const peers = await harness.pair(pictureDocument());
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
  /** Both peers, and the saved file, start these labels beside the picture and the rest at 0. */
  function converged(beside: readonly number[]) {
    flush();
    const left = alice.surface!.session.currentPackage();
    const right = bob.surface!.session.currentPackage();
    expect(packageFingerprint(right)).toBe(packageFingerprint(left));
    expect(saveReopenDigest(right)).toEqual(saveReopenDigest(left));
    for (const editor of [alice, bob, open(alice.surface!.session.save(), [])]) {
      const starts = lefts(editor);
      expect(starts).toHaveLength(LABELS.length);
      for (const [index, start] of starts.entries())
        expect(start).toBeCloseTo(beside.includes(index) ? BESIDE : 0, 3);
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

const COVERED = [0, 1, 2, 3];

test('a picture move and concurrent typing keep one text start', async () => {
  const { alice, bob, converged, pause, resume } = await pair();
  converged(COVERED);
  pause();
  selectPicture(alice);
  expect(alice.exec({ type: 'setImagePosition', verticalEmu: 24 * EMU }).ok).toBe(true);
  caretIn(bob, 'S2');
  expect(bob.exec({ type: 'insertText', text: 'Peer ' }).ok).toBe(true);
  resume();
  // The contour now covers 22.78pt to 60.53pt.
  converged([1, 2, 3, 4, 5]);
  expect(alice.findMatches('Peer ')).toHaveLength(1);
  expect(alice.exec({ type: 'undo' }).ok).toBe(true);
  converged(COVERED);
  expect(alice.exec({ type: 'redo' }).ok).toBe(true);
  converged([1, 2, 3, 4, 5]);
  expect(bob.findMatches('Peer ')).toHaveLength(1);
});

test('a concurrent delete of the picture returns the text to the margin', async () => {
  const { alice, bob, converged, pause, resume } = await pair();
  selectPicture(bob);
  pause();
  expect(bob.exec({ type: 'deleteImage' }).ok).toBe(true);
  caretIn(alice, 'S1');
  expect(alice.exec({ type: 'insertText', text: 'Peer ' }).ok).toBe(true);
  resume();
  converged([]);
  expect(alice.findMatches('Peer ')).toHaveLength(1);
  expect(bob.exec({ type: 'undo' }).ok).toBe(true);
  converged(COVERED);
});

test('a remote caret beside the polygon stands where the local caret does', async () => {
  const { alice, bob, peers, converged } = await pair();
  converged(COVERED);
  const point = caretIn(alice, 'S2');
  applyAwarenessUpdate(
    peers.bob.awareness,
    encodeAwarenessUpdate(peers.alice.awareness, [peers.alice.ydoc.clientID]),
    'test'
  );
  const { head } = peers.bob.room.session.remoteSelections()[0]!;
  const local = caretAt(alice.surface!.layout(), point);
  expect(local).toBeTruthy();
  expect(local!.x).toBeCloseTo(BESIDE, 3);
  expect(caretAt(bob.surface!.layout(), { paragraphId: head.nodeId, offset: head.offset })).toEqual(
    local
  );
});
