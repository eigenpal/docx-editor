/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// A paragraph that holds only an inline drawing (`wp:inline`, CT_Inline, ECMA-376 Part 1
// §20.4.2.8) takes its minimum line height (`w:spacing`, CT_Spacing, §17.3.1.33) without the
// run font. The height is local layout: both editors must derive it from the shared document.
import { afterEach, expect, test } from 'bun:test';
import { unzipSync, zipSync } from 'fflate';
import { GlobalRegistrator } from '@happy-dom/global-registrator';
import { createDocxEditor } from '@docx-editor.dev/core/editor';
import { caretAt } from '@docx-editor.dev/core/layout';
import { writeOoxmlPackage } from '@docx-editor.dev/core/store';
import { collaborationModule } from '../collaboration-module.ts';
import { createPeerHarness, zipDocument, R, REL } from './document-peer-support.ts';
import { packageFingerprint, saveReopenDigest } from './document-support.ts';

if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();
const harness = createPeerHarness('drawing-only-minimum-line-room', { offlineEditing: true });
type Editor = ReturnType<typeof createDocxEditor>;
const editors: Editor[] = [];
afterEach(() => {
  for (const editor of editors.splice(0)) editor.destroy();
  harness.cleanup();
});

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const DML = 'http://schemas.openxmlformats.org/drawingml/2006';
const MINIMUM_PT = 4.5;
const SIZE = `cx="${60 * 12_700}" cy="${2.4 * 12_700}"`;
const PICTURE =
  `<w:r><w:drawing><wp:inline xmlns:wp="${DML}/wordprocessingDrawing" distT="0" distB="0" distL="0" distR="0">` +
  `<wp:extent ${SIZE}/><wp:docPr id="1" name="Picture"/>` +
  `<a:graphic xmlns:a="${DML}/main"><a:graphicData uri="${DML}/picture">` +
  `<pic:pic xmlns:pic="${DML}/picture"><pic:nvPicPr><pic:cNvPr id="1" name="Picture"/><pic:cNvPicPr/></pic:nvPicPr>` +
  '<pic:blipFill><a:blip r:embed="image"/><a:stretch><a:fillRect/></a:stretch></pic:blipFill>' +
  `<pic:spPr><a:xfrm><a:ext ${SIZE}/></a:xfrm><a:prstGeom prst="rect"/></pic:spPr>` +
  '</pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing></w:r>';

function documentBytes(): Uint8Array {
  const entries = unzipSync(
    zipDocument(
      `<w:p><w:pPr><w:spacing w:before="0" w:after="0" w:line="90" w:lineRule="atLeast"/></w:pPr>${PICTURE}</w:p>` +
        '<w:p><w:r><w:t>Tail</w:t></w:r></w:p>',
      {
        overrides: '<Default Extension="png" ContentType="image/png"/>',
        documentRels:
          `<Relationships xmlns="${REL}"><Relationship Id="image" Type="${R}/image" Target="media/image1.png"/>` +
          `<Relationship Id="settings" Type="${R}/settings" Target="settings.xml"/></Relationships>`,
        extraXml: {
          'word/settings.xml':
            `<w:settings xmlns:w="${W}"><w:compat><w:compatSetting w:name="compatibilityMode"` +
            ' w:uri="http://schemas.microsoft.com/office/word" w:val="15"/></w:compat></w:settings>',
        },
      }
    )
  );
  entries['word/media/image1.png'] = Uint8Array.from(
    atob(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/l9sAAAAASUVORK5CYII='
    ),
    (c) => c.charCodeAt(0)
  );
  return zipSync(entries);
}

/** The first line of the drawing's paragraph, and where the next paragraph starts. */
function lineOf(editor: Editor) {
  const [block, next] = editor.surface!.layout().pages[0]!.fragments;
  if (block?.kind !== 'paragraph' || next?.kind !== 'paragraph') throw Error('Missing paragraph');
  const line = block.lines[0]!;
  return {
    paragraphId: block.paragraphId,
    text: line.spans.map((span) => span.text).join(''),
    height: line.box.height,
    pictures: (line.drawings ?? []).length,
    nextTop: next.box.y - block.box.y,
  };
}

test('a drawing-only minimum line converges through typing, history, and deletion', async () => {
  const peers = await harness.pair(documentBytes());
  const [alice, bob] = [peers.alice, peers.bob].map((peer) => {
    peer.detach();
    const editor = createDocxEditor({
      container: document.createElement('div'),
      document: peer.room.document,
      modules: [collaborationModule({ session: peer.room.session })],
    });
    editors.push(editor);
    return editor;
  }) as [Editor, Editor];
  const flush = () => {
    peers.alice.room.session.flushPendingJournals();
    peers.bob.room.session.flushPendingJournals();
  };
  const { paragraphId } = lineOf(alice);
  const select = (editor: Editor, offset: number, head = offset) =>
    editor.surface!.setSelection({
      anchor: { paragraphId, offset },
      head: { paragraphId, offset: head },
    });
  const converge = (text: string, pictures: number, minimum: boolean) => {
    flush();
    const left = alice.surface!.session.currentPackage();
    const right = bob.surface!.session.currentPackage();
    expect(packageFingerprint(right)).toBe(packageFingerprint(left));
    expect(saveReopenDigest(right)).toEqual(saveReopenDigest(left));

    const line = lineOf(alice);
    expect(lineOf(bob)).toEqual(line);
    expect(line.text).toBe(text);
    expect(line.pictures).toBe(pictures);
    if (minimum) {
      expect(line.height).toBeCloseTo(MINIMUM_PT, 5);
      expect(line.nextTop).toBeCloseTo(MINIMUM_PT, 5);
    } else expect(line.height).toBeGreaterThan(10);
    for (const offset of [0, 1])
      expect(caretAt(bob.surface!.layout(), { paragraphId, offset })).toEqual(
        caretAt(alice.surface!.layout(), { paragraphId, offset })
      );

    const reopened = createDocxEditor({
      container: document.createElement('div'),
      document: writeOoxmlPackage(left),
    });
    try {
      expect({ ...lineOf(reopened), paragraphId }).toEqual(line);
    } finally {
      reopened.destroy();
    }
  };
  converge('', 1, true);

  select(alice, 1);
  alice.surface!.type(' ');
  converge(' ', 1, true);
  select(bob, 2);
  bob.surface!.type('B');
  converge(' B', 1, false);
  expect(bob.exec({ type: 'undo' }).ok).toBe(true);
  converge(' ', 1, true);
  expect(bob.exec({ type: 'redo' }).ok).toBe(true);
  converge(' B', 1, false);
  expect(bob.exec({ type: 'undo' }).ok).toBe(true);
  converge(' ', 1, true);

  // One participant deletes the drawing while the other types after it.
  peers.pause();
  select(alice, 0, 1);
  alice.surface!.deleteBackward();
  select(bob, 2);
  bob.surface!.type('Z');
  flush();
  peers.resume();
  converge(' Z', 0, false);
  expect(alice.exec({ type: 'undo' }).ok).toBe(true);
  converge(' Z', 1, false);
});
