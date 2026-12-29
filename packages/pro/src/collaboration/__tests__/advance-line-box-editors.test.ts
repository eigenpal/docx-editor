/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// ADVANCE fields (ECMA-376 Part 1, 17.16.5.2; `w:fldChar`, CT_FldChar, 17.16.18) that open a line
// size its box under a compressed `w:spacing` multiple (CT_Spacing, 17.3.1.33). The box is local
// layout: both editors must derive it from the shared document.
import { afterEach, expect, test } from 'bun:test';
import { GlobalRegistrator } from '@happy-dom/global-registrator';
import { createDocxEditor } from '@docx-editor.dev/core/editor';
import { caretAt } from '@docx-editor.dev/core/layout';
import { writeOoxmlPackage } from '@docx-editor.dev/core/store';
import { collaborationModule } from '../collaboration-module.ts';
import { createPeerHarness, zipDocument, R, REL } from './document-peer-support.ts';
import { packageFingerprint, saveReopenDigest } from './document-support.ts';

if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();
const harness = createPeerHarness('advance-line-box-room', { offlineEditing: true });
type Editor = ReturnType<typeof createDocxEditor>;
const editors: Editor[] = [];
afterEach(() => {
  for (const editor of editors.splice(0)) editor.destroy();
  harness.cleanup();
});

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const SPACING =
  '<w:pPr><w:spacing w:before="0" w:after="0" w:line="192" w:lineRule="auto"/></w:pPr>';
const run = (content: string) => `<w:r><w:rPr><w:sz w:val="32"/></w:rPr>${content}</w:r>`;
const field = (code: string) =>
  run('<w:fldChar w:fldCharType="begin"/>') +
  run(`<w:instrText xml:space="preserve">ADVANCE ${code}</w:instrText>`) +
  run('<w:fldChar w:fldCharType="end"/>');

const documentBytes = () =>
  zipDocument(
    `<w:p>${SPACING}${field('\\d4')}${field('\\d2')}${field('\\d2')}${run('<w:t>Text</w:t>')}</w:p>` +
      `<w:p>${SPACING}${run('<w:t>Plain</w:t>')}</w:p>`,
    {
      documentRels:
        `<Relationships xmlns="${REL}">` +
        `<Relationship Id="settings" Type="${R}/settings" Target="settings.xml"/></Relationships>`,
      extraXml: {
        'word/settings.xml':
          `<w:settings xmlns:w="${W}"><w:compat><w:compatSetting w:name="compatibilityMode"` +
          ' w:uri="http://schemas.microsoft.com/office/word" w:val="15"/></w:compat></w:settings>',
      },
    }
  );

/** The line that the fields open, against the plain line below it. */
function lineOf(editor: Editor) {
  const [block, next] = editor.surface!.layout().pages[0]!.fragments;
  if (block?.kind !== 'paragraph' || next?.kind !== 'paragraph') throw Error('Missing paragraph');
  const line = block.lines[0]!;
  return {
    paragraphId: block.paragraphId,
    text: line.spans.map((span) => span.text).join(''),
    drops: [...new Set(line.spans.map((span) => 0 - span.style.baselineShiftPt))],
    baseline: line.baseline,
    growth: line.box.height - next.lines[0]!.box.height,
    nextTop: next.box.y - block.box.y,
  };
}

test('a line that ADVANCE fields open converges through typing, history, and deletion', async () => {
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
  const converge = (text: string, drop: number) => {
    flush();
    const left = alice.surface!.session.currentPackage();
    const right = bob.surface!.session.currentPackage();
    expect(packageFingerprint(right)).toBe(packageFingerprint(left));
    expect(saveReopenDigest(right)).toEqual(saveReopenDigest(left));

    const line = lineOf(alice);
    expect(lineOf(bob)).toEqual(line);
    expect(line.text).toBe(text);
    expect(line.drops).toEqual([drop]);
    // The multiple leaves the moves whole: the line is taller by the full drop.
    expect(line.growth).toBeCloseTo(drop, 5);
    for (const offset of [0, 3, 4])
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
  converge('Text', 8);

  select(bob, 7);
  bob.surface!.type('B');
  converge('TextB', 8);
  expect(bob.exec({ type: 'undo' }).ok).toBe(true);
  converge('Text', 8);
  expect(bob.exec({ type: 'redo' }).ok).toBe(true);
  converge('TextB', 8);

  // One participant deletes the first field while the other types after the fields.
  peers.pause();
  select(alice, 0, 1);
  alice.surface!.deleteBackward();
  select(bob, 8);
  bob.surface!.type('Z');
  flush();
  peers.resume();
  converge('TextBZ', 4);
  expect(alice.exec({ type: 'undo' }).ok).toBe(true);
  converge('TextBZ', 8);
  expect(alice.exec({ type: 'redo' }).ok).toBe(true);
  converge('TextBZ', 4);
});
