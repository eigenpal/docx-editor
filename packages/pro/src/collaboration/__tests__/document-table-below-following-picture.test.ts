/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// A picture (`wp:anchor`, CT_Anchor, ECMA-376 Part 1, 20.4.2.3) raised by a negative `wp:posOffset`
// (ST_PositionOffset, 20.4.3.3) moves the table before its paragraph to one place for everyone.
import { unzipSync, zipSync } from 'fflate';
import { afterEach, expect, test } from 'bun:test';
import { GlobalRegistrator } from '@happy-dom/global-registrator';
import { applyAwarenessUpdate, encodeAwarenessUpdate } from 'y-protocols/awareness';
import { createDocxEditor } from '@docx-editor.dev/core/editor';
import { caretAt } from '@docx-editor.dev/core/layout';
import { COMPAT_SETTING_URI } from '../../../../core/src/layout/compatibility/compatibility-profile.ts';
import { collaborationModule } from '../collaboration-module.ts';
import { createPeerHarness, W, zipDocument } from './document-peer-support.ts';
import { packageFingerprint, saveReopenDigest } from './document-support.ts';

if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();
const harness = createPeerHarness('table-below-picture-room', { offlineEditing: true });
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

const paragraph = (text: string, runs = '') =>
  '<w:p><w:pPr><w:spacing w:before="0" w:after="0" w:line="240" w:lineRule="exact"/></w:pPr>' +
  `${runs}<w:r><w:t>${text}</w:t></w:r></w:p>`;

/** Nine 30pt rows, and a 42pt picture 300pt above the paragraph after them. */
function pictureDocument(): Uint8Array {
  const size = `cx="${100 * EMU}" cy="${42 * EMU}"`;
  const picture =
    `<w:r><w:drawing><wp:anchor xmlns:wp="${DML}/wordprocessingDrawing" distT="0" distB="0" distL="0" distR="0" simplePos="0" relativeHeight="1" behindDoc="0" locked="0" layoutInCell="1" allowOverlap="1">` +
    '<wp:simplePos x="0" y="0"/><wp:positionH relativeFrom="column"><wp:posOffset>0</wp:posOffset></wp:positionH>' +
    `<wp:positionV relativeFrom="paragraph"><wp:posOffset>${-300 * EMU}</wp:posOffset></wp:positionV>` +
    `<wp:extent ${size}/><wp:wrapSquare wrapText="bothSides"/><wp:docPr id="1" name="Picture"/>` +
    `<a:graphic xmlns:a="${DML}/main"><a:graphicData uri="${DML}/picture"><pic:pic xmlns:pic="${DML}/picture">` +
    '<pic:nvPicPr><pic:cNvPr id="1" name=""/><pic:cNvPicPr/></pic:nvPicPr>' +
    `<pic:blipFill><a:blip xmlns:r="${REL}" r:embed="rImage"/><a:stretch><a:fillRect/></a:stretch></pic:blipFill>` +
    `<pic:spPr><a:xfrm><a:off x="0" y="0"/><a:ext ${size}/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></pic:spPr>` +
    '</pic:pic></a:graphicData></a:graphic></wp:anchor></w:drawing></w:r>';
  const rows = Array.from(
    { length: 9 },
    (_, index) =>
      '<w:tr><w:trPr><w:trHeight w:val="600" w:hRule="exact"/></w:trPr>' +
      `<w:tc><w:tcPr><w:tcW w:w="9240" w:type="dxa"/></w:tcPr>${paragraph(`Row${index}`)}</w:tc></w:tr>`
  ).join('');
  const entries = unzipSync(
    zipDocument(
      '<w:tbl><w:tblPr><w:tblW w:w="9240" w:type="dxa"/><w:tblLayout w:type="fixed"/></w:tblPr>' +
        `<w:tblGrid><w:gridCol w:w="9240"/></w:tblGrid>${rows}</w:tbl>` +
        paragraph('Anchor', picture) +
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
  /** Both peers, and the saved file, hold the table and its pictures at these page tops. */
  function converged(expected: { table: number; pictures: readonly number[] }) {
    flush();
    const left = alice.surface!.session.currentPackage();
    const right = bob.surface!.session.currentPackage();
    expect(packageFingerprint(right)).toBe(packageFingerprint(left));
    expect(saveReopenDigest(right)).toEqual(saveReopenDigest(left));
    for (const editor of [alice, bob, open(alice.surface!.session.save(), [])]) {
      const page = firstPage(editor);
      const table = page.fragments.find((block) => block.kind === 'table')!;
      expect(table.box.y).toBeCloseTo(expected.table, 3);
      const pictures = page.anchoredDrawings ?? [];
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

const raised = { table: 42, pictures: [0] };

test('a move of the picture and concurrent typing in the table keep one place', async () => {
  const { alice, bob, converged, pause, resume } = await pair();
  converged(raised);
  pause();
  selectPicture(alice);
  expect(alice.exec({ type: 'setImagePosition', verticalEmu: 0 }).ok).toBe(true);
  caretIn(bob, 'Row4');
  expect(bob.exec({ type: 'insertText', text: 'Peer ' }).ok).toBe(true);
  resume();
  converged({ table: 0, pictures: [270] });
  expect(alice.findMatches('Peer ')).toHaveLength(1);
  expect(alice.exec({ type: 'undo' }).ok).toBe(true);
  converged(raised);
  expect(alice.exec({ type: 'redo' }).ok).toBe(true);
  converged({ table: 0, pictures: [270] });
  expect(bob.findMatches('Peer ')).toHaveLength(1);
});

test('a concurrent delete of the picture returns the table to its place', async () => {
  const { alice, bob, converged, pause, resume } = await pair();
  selectPicture(bob);
  pause();
  expect(bob.exec({ type: 'deleteImage' }).ok).toBe(true);
  caretIn(alice, 'Row0');
  expect(alice.exec({ type: 'insertText', text: 'Peer ' }).ok).toBe(true);
  resume();
  converged({ table: 0, pictures: [] });
  expect(bob.exec({ type: 'undo' }).ok).toBe(true);
  converged(raised);
});

test('a remote caret in the moved table stands where the local caret does', async () => {
  const { alice, bob, peers, converged } = await pair();
  converged(raised);
  const point = caretIn(alice, 'Row4', 2);
  applyAwarenessUpdate(
    peers.bob.awareness,
    encodeAwarenessUpdate(peers.alice.awareness, [peers.alice.ydoc.clientID]),
    'test'
  );
  const { head } = peers.bob.room.session.remoteSelections()[0]!;
  const local = caretAt(alice.surface!.layout(), point);
  expect(local).toBeTruthy();
  expect(caretAt(bob.surface!.layout(), { paragraphId: head.nodeId, offset: head.offset })).toEqual(
    local
  );
});
