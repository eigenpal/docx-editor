/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// A header table below a picture that a later header paragraph raises over it (`wp:positionV`,
// CT_PosV, ECMA-376 Part 1, 20.4.2.11; `wp:wrapSquare`, CT_WrapSquare, 20.4.2.17) sits at the
// same place for every participant.
import { unzipSync, zipSync } from 'fflate';
import { afterEach, expect, test } from 'bun:test';
import { GlobalRegistrator } from '@happy-dom/global-registrator';
import { applyAwarenessUpdate, encodeAwarenessUpdate } from 'y-protocols/awareness';
import { COMPAT_SETTING_URI } from '../../../../core/src/layout/compatibility/compatibility-profile.ts';
import { createDocxEditor } from '@docx-editor.dev/core/editor';
import { caretAt } from '@docx-editor.dev/core/layout';
import { collaborationModule } from '../collaboration-module.ts';
import { createPeerHarness, zipDocument, W, R, REL } from './document-peer-support.ts';
import { packageFingerprint, saveReopenDigest } from './document-support.ts';

if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();
const harness = createPeerHarness('header-raised-picture-room', { offlineEditing: true });
type Editor = ReturnType<typeof createDocxEditor>;
const editors: Editor[] = [];
afterEach(() => {
  for (const editor of editors.splice(0)) editor.destroy();
  harness.cleanup();
});

const EMU = 12_700;
const DML = 'http://schemas.openxmlformats.org/drawingml/2006';
const PNG =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/l9sAAAAASUVORK5CYII=';
const OFFICE = 'application/vnd.openxmlformats-officedocument.wordprocessingml';

const paragraph = (text: string, objects = '') =>
  '<w:p><w:pPr><w:spacing w:before="0" w:after="0" w:line="240" w:lineRule="exact"/></w:pPr>' +
  `${objects}<w:r><w:t>${text}</w:t></w:r></w:p>`;
/** An 80pt by 40pt picture whose top is 50pt above its paragraph: 20pt above the table. */
const PICTURE =
  `<w:r><w:drawing><wp:anchor xmlns:wp="${DML}/wordprocessingDrawing" distT="0" distB="0" distL="0" distR="0" simplePos="0" relativeHeight="1" behindDoc="0" locked="0" layoutInCell="1" allowOverlap="1">` +
  `<wp:simplePos x="0" y="0"/><wp:positionH relativeFrom="column"><wp:posOffset>${380 * EMU}</wp:posOffset></wp:positionH>` +
  `<wp:positionV relativeFrom="paragraph"><wp:posOffset>${-50 * EMU}</wp:posOffset></wp:positionV>` +
  `<wp:extent cx="${80 * EMU}" cy="${40 * EMU}"/><wp:wrapSquare wrapText="bothSides"/><wp:docPr id="1" name="Picture"/>` +
  `<a:graphic xmlns:a="${DML}/main"><a:graphicData uri="${DML}/picture"><pic:pic xmlns:pic="${DML}/picture">` +
  '<pic:nvPicPr><pic:cNvPr id="1" name=""/><pic:cNvPicPr/></pic:nvPicPr>' +
  `<pic:blipFill><a:blip xmlns:r="${R}" r:embed="rImage"/><a:stretch><a:fillRect/></a:stretch></pic:blipFill>` +
  `<pic:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="${80 * EMU}" cy="${40 * EMU}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></pic:spPr>` +
  '</pic:pic></a:graphicData></a:graphic></wp:anchor></w:drawing></w:r>';
/** A 450pt table with one 30pt row, then the paragraph with the picture. */
const HEADER =
  `<w:hdr xmlns:w="${W}"><w:tbl><w:tblPr><w:tblW w:w="9000" w:type="dxa"/><w:tblLayout w:type="fixed"/></w:tblPr>` +
  '<w:tblGrid><w:gridCol w:w="9000"/></w:tblGrid><w:tr><w:trPr><w:trHeight w:val="600"/></w:trPr>' +
  `<w:tc><w:tcPr><w:tcW w:w="9000" w:type="dxa"/></w:tcPr>${paragraph('Cell')}</w:tc></w:tr></w:tbl>` +
  `${paragraph('Label', PICTURE)}</w:hdr>`;

function fixture(): Uint8Array {
  const entries = unzipSync(
    zipDocument(
      paragraph('Body') +
        '<w:sectPr><w:headerReference w:type="default" r:id="rIdHeader"/>' +
        '<w:pgSz w:w="12240" w:h="15840"/><w:pgMar w:top="1440" w:right="1440" w:bottom="1440" ' +
        'w:left="1440" w:header="1440" w:footer="720" w:gutter="0"/></w:sectPr>',
      {
        overrides:
          '<Default Extension="png" ContentType="image/png"/>' +
          `<Override PartName="/word/header1.xml" ContentType="${OFFICE}.header+xml"/>` +
          `<Override PartName="/word/settings.xml" ContentType="${OFFICE}.settings+xml"/>`,
        documentRels: `<Relationships xmlns="${REL}"><Relationship Id="rIdHeader" Type="${R}/header" Target="header1.xml"/><Relationship Id="rIdSettings" Type="${R}/settings" Target="settings.xml"/></Relationships>`,
        extraXml: {
          'word/header1.xml': HEADER,
          'word/_rels/header1.xml.rels': `<Relationships xmlns="${REL}"><Relationship Id="rImage" Type="${R}/image" Target="media/image1.png"/></Relationships>`,
          'word/settings.xml': `<w:settings xmlns:w="${W}"><w:compat><w:compatSetting w:name="compatibilityMode" w:uri="${COMPAT_SETTING_URI}" w:val="15"/></w:compat></w:settings>`,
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

test('two editors keep a header table below the picture raised over it', async () => {
  const peers = await harness.pair(fixture());
  const [alice, bob] = [peers.alice, peers.bob].map((peer) => {
    peer.detach();
    return open(peer.room.document, [collaborationModule({ session: peer.room.session })]);
  }) as [Editor, Editor];
  const firstPage = (editor: Editor) => editor.surface!.layout().pages[0]!;
  const cellParagraph = (editor: Editor) => {
    const table = firstPage(editor).header!.fragments[0]!;
    const block = table.kind === 'table' ? table.rows[0]!.cells[0]!.blocks[0]! : undefined;
    if (block?.kind !== 'paragraph') throw new Error('Missing the header table');
    return block;
  };
  const cellText = (editor: Editor) =>
    cellParagraph(editor)
      .lines.flatMap((line) => line.spans.map((span) => span.text))
      .join('');
  const flush = () => {
    peers.alice.room.session.flushPendingJournals();
    peers.bob.room.session.flushPendingJournals();
  };
  /** Both peers and the saved file agree. The header moves by 20pt while it has the picture. */
  const converged = (text: string, hasPicture = true) => {
    flush();
    const left = alice.surface!.session.currentPackage();
    const right = bob.surface!.session.currentPackage();
    expect(packageFingerprint(right)).toBe(packageFingerprint(left));
    expect(saveReopenDigest(right)).toEqual(saveReopenDigest(left));
    const move = hasPicture ? 20 : 0;
    for (const editor of [alice, bob, open(alice.surface!.session.save(), [])]) {
      const page = firstPage(editor);
      expect(cellText(editor)).toBe(text);
      expect(page.header!.fragments[0]!.box.y).toBeCloseTo(move, 5);
      expect((page.header!.anchoredDrawings ?? []).map((drawing) => drawing.y)).toEqual(
        hasPicture ? [-20] : []
      );
      expect(page.contentBox.y).toBeCloseTo(72 + 30 + 12 + move, 5);
    }
  };
  const enterHeader = (editor: Editor) =>
    editor.surface!.setActiveScope({ kind: 'headerFooter', rId: 'rIdHeader' });
  const caretInCell = (editor: Editor, offset: number) => {
    const point = { paragraphId: cellParagraph(editor).paragraphId, offset };
    editor.surface!.setSelection({ anchor: point, head: point });
  };

  converged('Cell');
  enterHeader(alice);
  enterHeader(bob);

  // Text typed in the moved table reaches the other editor, with its caret.
  caretInCell(alice, 4);
  alice.surface!.type('!');
  converged('Cell!');
  applyAwarenessUpdate(
    peers.bob.awareness,
    encodeAwarenessUpdate(peers.alice.awareness, [peers.alice.ydoc.clientID]),
    'test'
  );
  const remote = peers.bob.room.session.remoteSelections()[0]!;
  const caret = caretAt(bob.surface!.layout(), {
    paragraphId: remote.head.nodeId,
    offset: remote.head.offset,
  });
  expect(caret).not.toBeNull();
  expect(caret).toEqual(caretAt(alice.surface!.layout(), alice.surface!.state().selection.head));

  // Offline, one editor deletes the picture while the other types in the table.
  peers.pause();
  const record = firstPage(alice).header!.anchoredDrawings![0]!;
  expect(alice.surface!.selectDrawing(record.drawingNodeId, record.anchorParagraphId)).toBe(true);
  expect(alice.exec({ type: 'deleteImage' }).ok).toBe(true);
  caretInCell(bob, 0);
  bob.surface!.type('Z');
  flush();
  peers.resume();
  converged('ZCell!', false);

  expect(alice.exec({ type: 'undo' }).ok).toBe(true);
  converged('ZCell!');
  expect(alice.exec({ type: 'redo' }).ok).toBe(true);
  converged('ZCell!', false);
  expect(alice.exec({ type: 'undo' }).ok).toBe(true);
  converged('ZCell!');
});
