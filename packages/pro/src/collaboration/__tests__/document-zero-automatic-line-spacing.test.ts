/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// `w:line="0"` with `w:lineRule="auto"` (CT_Spacing, ECMA-376 Part 1 §17.3.1.33;
// ST_LineSpacingRule, §17.18.48) gives a line one 240th of its natural height. Edits, history,
// and carets must give the same geometry in both editors, and saving must keep the zero.
import { afterEach, expect, test } from 'bun:test';
import { GlobalRegistrator } from '@happy-dom/global-registrator';
import { createDocxEditor } from '@docx-editor.dev/core/editor';
import { caretAt } from '@docx-editor.dev/core/layout';
import { writeOoxmlPackage } from '@docx-editor.dev/core/store';
import { applyAwarenessUpdate, encodeAwarenessUpdate } from 'y-protocols/awareness';
import { strFromU8, unzipSync } from 'fflate';
import { collaborationModule } from '../collaboration-module.ts';
import { createPeerHarness, zipDocument } from './document-peer-support.ts';
import { packageFingerprint, saveReopenDigest } from './document-support.ts';

if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();
const harness = createPeerHarness('zero-automatic-line-room', { offlineEditing: true });
type Editor = ReturnType<typeof createDocxEditor>;
const editors: Editor[] = [];
afterEach(() => {
  for (const editor of editors.splice(0)) editor.destroy();
  harness.cleanup();
});

const paragraph = (text: string, line: number) =>
  `<w:p><w:pPr><w:spacing w:before="0" w:after="0" w:line="${line}" w:lineRule="auto"/></w:pPr>` +
  `<w:r><w:t>${text}</w:t></w:r></w:p>`;

test('zero automatic lines stay equal through concurrent edits, undo, and reopen', async () => {
  const peers = await harness.pair(
    zipDocument(
      paragraph('Lead', 240) +
        paragraph('\u00a0', 0) +
        paragraph('\u00a0', 0) +
        paragraph('Tail', 240)
    )
  );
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
  const sync = () => {
    peers.alice.room.session.flushPendingJournals();
    peers.bob.room.session.flushPendingJournals();
  };
  const lines = (editor: Editor) =>
    editor.surface!.layout().pages.flatMap((page) =>
      page.fragments.flatMap((fragment) => {
        if (fragment.kind !== 'paragraph') throw new Error('Expected a paragraph');
        return fragment.lines.map((line) => ({
          box: line.box,
          baseline: line.baseline,
          text: line.spans.map((span) => span.text).join(''),
        }));
      })
    );
  const place = (editor: Editor, index: number, offset: number) => {
    const point = { paragraphId: editor.surface!.session.paragraphIds()[index]!, offset };
    editor.surface!.setSelection({ anchor: point, head: point });
    return point;
  };
  const converge = (zeros: readonly boolean[]) => {
    sync();
    const left = alice.surface!.session.currentPackage();
    const right = bob.surface!.session.currentPackage();
    expect(packageFingerprint(right)).toBe(packageFingerprint(left));
    expect(saveReopenDigest(right)).toEqual(saveReopenDigest(left));
    const placed = lines(alice);
    expect(lines(bob)).toEqual(placed);
    expect(placed).toHaveLength(zeros.length);
    const natural = placed[0]!.box.height;
    for (const [index, zero] of zeros.entries())
      expect(placed[index]!.box.height).toBeCloseTo(zero ? natural / 240 : natural, 6);
    return placed;
  };
  converge([false, true, true, false]);

  // One participant restores single spacing while the other types in the same paragraph.
  peers.pause();
  place(alice, 1, 0);
  place(bob, 1, 1);
  expect(alice.exec({ type: 'setLineSpacing', rule: 'multiple', value: 1 }).ok).toBe(true);
  bob.surface!.type('Bob');
  sync();
  peers.resume();
  expect(converge([false, false, true, false])[1]!.text).toBe('\u00a0Bob');
  expect(alice.exec({ type: 'undo' }).ok).toBe(true);
  expect(converge([false, true, true, false])[1]!.text).toBe('\u00a0Bob');
  expect(alice.exec({ type: 'redo' }).ok).toBe(true);
  converge([false, false, true, false]);
  expect(alice.exec({ type: 'undo' }).ok).toBe(true);
  converge([false, true, true, false]);

  // One participant deletes the text of a zero line while the other types in it.
  peers.pause();
  place(alice, 2, 1);
  alice.surface!.deleteBackward();
  place(bob, 2, 1);
  bob.surface!.type('X');
  sync();
  peers.resume();
  expect(converge([false, true, true, false])[2]!.text).toBe('X');

  // The remote caret resolves at the same place in both editors.
  place(alice, 2, 1);
  sync();
  applyAwarenessUpdate(
    peers.bob.awareness,
    encodeAwarenessUpdate(peers.alice.awareness, [peers.alice.ydoc.clientID]),
    'zero-automatic-line-test'
  );
  const remote = peers.bob.room.session.remoteSelections()[0]!;
  const caretIn = (editor: Editor) =>
    caretAt(editor.surface!.layout(), {
      paragraphId: editor.surface!.session.paragraphIds()[2]!,
      offset: remote.head.offset,
    });
  expect(caretIn(alice)).not.toBeNull();
  expect(caretIn(bob)).toEqual(caretIn(alice));

  const saved = writeOoxmlPackage(alice.surface!.session.currentPackage());
  const xml = strFromU8(unzipSync(saved)['word/document.xml']!);
  expect(xml.match(/w:line="0" w:lineRule="auto"/g)).toHaveLength(2);
  const reopened = createDocxEditor({
    container: document.createElement('div'),
    document: saved,
  });
  editors.push(reopened);
  expect(lines(reopened)).toEqual(lines(alice));
});
