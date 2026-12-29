/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// U+0020 spaces (`w:t`, CT_Text, ECMA-376 Part 1 §17.3.3.31) that end a paragraph directly after
// an inline drawing (`wp:inline`, CT_Inline, §20.4.2.8) wider than the line stay on its line.
// In compatibility mode 14 they wrap, and the drawing's line takes the drawing's height.
// The line break is local layout: both editors must derive it from the shared document.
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
const harness = createPeerHarness('wide-picture-trailing-spaces-room', { offlineEditing: true });
type Editor = ReturnType<typeof createDocxEditor>;
const editors: Editor[] = [];
afterEach(() => {
  for (const editor of editors.splice(0)) editor.destroy();
  harness.cleanup();
});

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const DML = 'http://schemas.openxmlformats.org/drawingml/2006';
const SIZE = `cx="${700 * 12_700}" cy="${0.75 * 12_700}"`;
const PICTURE =
  `<w:r><w:drawing><wp:inline xmlns:wp="${DML}/wordprocessingDrawing" distT="0" distB="0" distL="0" distR="0">` +
  `<wp:extent ${SIZE}/><wp:docPr id="1" name="Picture"/>` +
  `<a:graphic xmlns:a="${DML}/main"><a:graphicData uri="${DML}/picture">` +
  `<pic:pic xmlns:pic="${DML}/picture"><pic:nvPicPr><pic:cNvPr id="1" name="Picture"/><pic:cNvPicPr/></pic:nvPicPr>` +
  '<pic:blipFill><a:blip r:embed="image"/><a:stretch><a:fillRect/></a:stretch></pic:blipFill>' +
  `<pic:spPr><a:xfrm><a:ext ${SIZE}/></a:xfrm><a:prstGeom prst="rect"/></pic:spPr>` +
  '</pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing></w:r>';

function documentBytes(mode: number): Uint8Array {
  const entries = unzipSync(
    zipDocument(
      `<w:p><w:pPr><w:spacing w:before="0" w:after="0" w:line="240" w:lineRule="auto"/></w:pPr>${PICTURE}</w:p>` +
        '<w:p><w:r><w:t>Tail</w:t></w:r></w:p>',
      {
        overrides: '<Default Extension="png" ContentType="image/png"/>',
        documentRels:
          `<Relationships xmlns="${REL}"><Relationship Id="image" Type="${R}/image" Target="media/image1.png"/>` +
          `<Relationship Id="settings" Type="${R}/settings" Target="settings.xml"/></Relationships>`,
        extraXml: {
          'word/settings.xml':
            `<w:settings xmlns:w="${W}"><w:compat><w:compatSetting w:name="compatibilityMode"` +
            ` w:uri="http://schemas.microsoft.com/office/word" w:val="${mode}"/></w:compat></w:settings>`,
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

/** The lines of the first paragraph, and where the next paragraph starts. */
function linesOf(editor: Editor) {
  const [block, next] = editor.surface!.layout().pages[0]!.fragments;
  if (block?.kind !== 'paragraph' || next?.kind !== 'paragraph') throw Error('Missing paragraph');
  return {
    paragraphId: block.paragraphId,
    lines: block.lines.map((line) => ({
      pictures: (line.drawings ?? []).length,
      text: line.spans.map((span) => span.text).join(''),
      range: [line.range.start, line.range.end],
      height: line.box.height,
    })),
    nextTop: next.box.y - block.box.y,
  };
}

/** Two editors on one document, and a check that they, and a reopened copy, lay it out alike. */
async function openPair(mode: number) {
  const peers = await harness.pair(documentBytes(mode));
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
  const { paragraphId } = linesOf(alice);
  const select = (editor: Editor, offset: number, head = offset) =>
    editor.surface!.setSelection({
      anchor: { paragraphId, offset },
      head: { paragraphId, offset: head },
    });
  /** `lines` names each line: `#` for the picture, then its text. */
  const converge = (...lines: string[]) => {
    flush();
    const left = alice.surface!.session.currentPackage();
    const right = bob.surface!.session.currentPackage();
    expect(packageFingerprint(right)).toBe(packageFingerprint(left));
    expect(saveReopenDigest(right)).toEqual(saveReopenDigest(left));

    const placed = linesOf(alice);
    expect(linesOf(bob)).toEqual(placed);
    expect(placed.lines.map((line) => '#'.repeat(line.pictures) + line.text)).toEqual(lines);
    const height = placed.lines.reduce((sum, line) => sum + line.height, 0);
    expect(placed.nextTop).toBeCloseTo(height, 5);
    for (let offset = 0; offset <= lines.join('').length; offset += 1) {
      const caret = caretAt(alice.surface!.layout(), { paragraphId, offset });
      expect(caret).not.toBeNull();
      expect(caretAt(bob.surface!.layout(), { paragraphId, offset })).toEqual(caret);
    }

    const reopened = createDocxEditor({
      container: document.createElement('div'),
      document: writeOoxmlPackage(left),
    });
    try {
      expect({ ...linesOf(reopened), paragraphId }).toEqual(placed);
    } finally {
      reopened.destroy();
    }
    return placed.lines.map((line) => line.height);
  };
  return { peers, alice, bob, flush, select, converge };
}

test('spaces after a wide picture converge on its line through typing, history, and deletion', async () => {
  const { peers, alice, bob, flush, select, converge } = await openPair(15);
  converge('#');

  select(alice, 1);
  alice.surface!.type(' ');
  converge('# ');
  select(bob, 2);
  bob.surface!.type(' ');
  converge('#  ');
  // Text after the spaces still starts a new line.
  select(bob, 3);
  bob.surface!.type('B');
  converge('#', '  B');
  expect(bob.exec({ type: 'undo' }).ok).toBe(true);
  converge('#  ');
  expect(bob.exec({ type: 'redo' }).ok).toBe(true);
  converge('#', '  B');
  expect(bob.exec({ type: 'undo' }).ok).toBe(true);
  converge('#  ');

  // Both participants type a space at the paragraph end while they are apart.
  peers.pause();
  select(alice, 3);
  alice.surface!.type(' ');
  select(bob, 3);
  bob.surface!.type(' ');
  flush();
  peers.resume();
  converge('#    ');

  // One participant deletes the picture while the other types a space after it.
  peers.pause();
  select(alice, 0, 1);
  alice.surface!.deleteBackward();
  select(bob, 5);
  bob.surface!.type(' ');
  flush();
  peers.resume();
  converge('     ');
  expect(alice.exec({ type: 'undo' }).ok).toBe(true);
  converge('#     ');
});

test('spaces after a wide picture converge on their own line in mode 14', async () => {
  const { peers, alice, bob, flush, select, converge } = await openPair(14);
  const [textLine] = converge('#');
  expect(textLine).toBeGreaterThan(5);
  const convergeWrapped = (text: string) => {
    const [pictureLine, wrapped] = converge('#', text);
    expect(pictureLine).toBeCloseTo(0.75, 5);
    expect(wrapped).toBeCloseTo(textLine!, 5);
  };

  select(alice, 1);
  alice.surface!.type(' ');
  convergeWrapped(' ');
  select(bob, 2);
  bob.surface!.type('B');
  convergeWrapped(' B');
  expect(bob.exec({ type: 'undo' }).ok).toBe(true);
  convergeWrapped(' ');
  expect(bob.exec({ type: 'redo' }).ok).toBe(true);
  convergeWrapped(' B');

  // One participant deletes the picture while the other types after it.
  peers.pause();
  select(alice, 0, 1);
  alice.surface!.deleteBackward();
  select(bob, 3);
  bob.surface!.type('Z');
  flush();
  peers.resume();
  converge(' BZ');
  expect(alice.exec({ type: 'undo' }).ok).toBe(true);
  convergeWrapped(' BZ');
});
