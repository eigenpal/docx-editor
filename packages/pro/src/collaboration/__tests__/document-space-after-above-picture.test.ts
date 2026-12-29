/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// Before compatibility mode 15, the space after a paragraph (`w:spacing`, CT_Spacing, ECMA-376
// Part 1, 17.3.1.33) can reach into an earlier full-width picture (`wp:wrapSquare`, CT_WrapSquare,
// 20.4.2.17). The last line of that paragraph then moves below the picture for everyone.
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
const harness = createPeerHarness('space-after-picture-room', { offlineEditing: true });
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

/** A paragraph of 8pt text with an exact 11.5pt line and 5.65pt after it. */
const paragraph = (runs: string) =>
  '<w:p><w:pPr><w:spacing w:before="0" w:after="113" w:line="230" w:lineRule="exact"/>' +
  `<w:rPr><w:sz w:val="16"/></w:rPr></w:pPr>${runs}</w:p>`;
const text = (value: string) => `<w:r><w:rPr><w:sz w:val="16"/></w:rPr><w:t>${value}</w:t></w:r>`;

function picture(top: number, height: number): string {
  const size = `cx="${468 * EMU}" cy="${height * EMU}"`;
  return (
    `<w:r><w:drawing><wp:anchor xmlns:wp="${DML}/wordprocessingDrawing" distT="0" distB="0" distL="0" distR="0" simplePos="0" relativeHeight="1" behindDoc="0" locked="0" layoutInCell="1" allowOverlap="1">` +
    '<wp:simplePos x="0" y="0"/><wp:positionH relativeFrom="column"><wp:posOffset>0</wp:posOffset></wp:positionH>' +
    `<wp:positionV relativeFrom="paragraph"><wp:posOffset>${top * EMU}</wp:posOffset></wp:positionV>` +
    `<wp:extent ${size}/><wp:wrapSquare wrapText="bothSides"/><wp:docPr id="1" name="Picture"/>` +
    `<a:graphic xmlns:a="${DML}/main"><a:graphicData uri="${DML}/picture"><pic:pic xmlns:pic="${DML}/picture">` +
    `<pic:nvPicPr><pic:cNvPr id="1" name=""/><pic:cNvPicPr/></pic:nvPicPr>` +
    `<pic:blipFill><a:blip xmlns:r="${REL}" r:embed="rImage"/><a:stretch><a:fillRect/></a:stretch></pic:blipFill>` +
    `<pic:spPr><a:xfrm><a:off x="0" y="0"/><a:ext ${size}/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></pic:spPr>` +
    '</pic:pic></a:graphicData></a:graphic></wp:anchor></w:drawing></w:r>'
  );
}

/** A picture 32pt to 120pt down the page, the tested paragraph at 17.15pt, and a next one. */
function pictureDocument(content: string): Uint8Array {
  const entries = unzipSync(
    zipDocument(
      paragraph(picture(32, 88)) +
        paragraph(content) +
        paragraph(text('Next')) +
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
            `w:uri="${COMPAT_SETTING_URI}" w:val="14"/></w:compat></w:settings>`,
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

async function pair(content = text('Label')) {
  const peers = await harness.pair(pictureDocument(content));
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
  /** Both peers, and the saved file, hold the tested line and the next line here. */
  function converged(expected: { line: number; next: number }) {
    flush();
    const left = alice.surface!.session.currentPackage();
    const right = bob.surface!.session.currentPackage();
    expect(packageFingerprint(right)).toBe(packageFingerprint(left));
    expect(saveReopenDigest(right)).toEqual(saveReopenDigest(left));
    for (const editor of [alice, bob, open(alice.surface!.session.save(), [])]) {
      const [, line, next] = lineTops(editor);
      expect(line).toBeCloseTo(expected.line, 3);
      expect(next).toBeCloseTo(expected.next, 3);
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

const below = { line: 120, next: 137.15 };
const inPlace = { line: 17.15, next: 34.3 };

for (const [name, content] of [
  ['text line', text('Label')],
  ['blank line', ''],
] as const)
  test(`a move of the picture and concurrent typing keep one place for a ${name}`, async () => {
    const { alice, bob, converged, pause, resume } = await pair(content);
    converged(below);
    pause();
    selectPicture(alice);
    expect(alice.exec({ type: 'setImagePosition', verticalEmu: 200 * EMU }).ok).toBe(true);
    caretIn(bob, 'Next');
    expect(bob.exec({ type: 'insertText', text: 'Peer ' }).ok).toBe(true);
    resume();
    converged(inPlace);
    expect(alice.findMatches('Peer Next')).toHaveLength(1);
    expect(alice.exec({ type: 'undo' }).ok).toBe(true);
    converged(below);
    expect(alice.exec({ type: 'redo' }).ok).toBe(true);
    converged(inPlace);
    expect(bob.findMatches('Peer Next')).toHaveLength(1);
  });

test('a concurrent delete of the picture returns the edited line to its place', async () => {
  const { alice, bob, converged, pause, resume } = await pair();
  selectPicture(bob);
  pause();
  expect(bob.exec({ type: 'deleteImage' }).ok).toBe(true);
  caretIn(alice, 'Label');
  expect(alice.exec({ type: 'insertText', text: 'Peer ' }).ok).toBe(true);
  resume();
  converged(inPlace);
  expect(bob.exec({ type: 'undo' }).ok).toBe(true);
  converged(below);
  expect(bob.findMatches('Peer Label')).toHaveLength(1);
});

test('a remote caret in the moved line stands where the local caret does', async () => {
  const { alice, bob, peers, converged } = await pair();
  converged(below);
  const point = caretIn(alice, 'Label', 2);
  applyAwarenessUpdate(
    peers.bob.awareness,
    encodeAwarenessUpdate(peers.alice.awareness, [peers.alice.ydoc.clientID]),
    'test'
  );
  const { head } = peers.bob.room.session.remoteSelections()[0]!;
  const local = caretAt(alice.surface!.layout(), point);
  expect(local!.y).toBeGreaterThanOrEqual(below.line - 0.001);
  expect(caretAt(bob.surface!.layout(), { paragraphId: head.nodeId, offset: head.offset })).toEqual(
    local
  );
});
