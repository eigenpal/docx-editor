/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// `w:widowControl` and `w:keepLines` (CT_OnOff, ECMA-376 Part 1 §17.3.1.44 and §17.3.1.14) can
// move a whole paragraph to a later column (`w:cols`, CT_Columns, §17.6.4) of a continuous
// section (`w:type`, CT_SectType, §17.6.22). The space above it (`w:spacing`, CT_Spacing,
// §17.3.1.33) comes from two paragraphs. The rule changes local layout only, so two editors that
// each change one paragraph must agree on the lines, the space, and the carets.
import { afterEach, expect, test } from 'bun:test';
import { GlobalRegistrator } from '@happy-dom/global-registrator';
import { createDocxEditor } from '@docx-editor.dev/core/editor';
import { caretAt } from '@docx-editor.dev/core/layout';
import { applyAwarenessUpdate, encodeAwarenessUpdate } from 'y-protocols/awareness';
import { collaborationModule } from '../collaboration-module.ts';
import { createPeerHarness, zipDocument } from './document-peer-support.ts';
import { packageFingerprint, saveReopenDigest } from './document-support.ts';

if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();
const harness = createPeerHarness('column-retreat', { offlineEditing: true });
type Editor = ReturnType<typeof createDocxEditor>;
const editors: Editor[] = [];
afterEach(() => {
  for (const editor of editors.splice(0)) editor.destroy();
  harness.cleanup();
});

const section = (columns: number) =>
  '<w:sectPr><w:type w:val="continuous"/><w:pgSz w:w="6000" w:h="4000"/>' +
  '<w:pgMar w:top="200" w:bottom="200" w:left="200" w:right="200" w:header="0" w:footer="0"/>' +
  `<w:cols w:num="${columns}" w:space="200"/></w:sectPr>`;
const paragraph = (text: string, height: number, before: number, keeps: string, sectPr = '') =>
  `<w:p><w:pPr>${keeps}<w:spacing w:before="${before * 20}" w:after="0" ` +
  `w:line="${height * 20}" w:lineRule="exact"/>${sectPr}</w:pPr>` +
  `<w:r><w:t>${text.split('|').join('</w:t><w:br/><w:t>')}</w:t></w:r></w:p>`;
const OFF = '<w:widowControl w:val="0"/>';

test.each([
  { rule: 'widow control', keeps: '<w:widowControl/>' },
  { rule: 'kept lines', keeps: `<w:keepLines/>${OFF}` },
])('two editors agree on a paragraph that $rule moves to a later column', async ({ keeps }) => {
  // The columns hold 130pt. One line of `TWO` fits below `ONE`, so the rule moves both lines.
  const peers = await harness.pair(
    zipDocument(
      paragraph('HEAD', 50, 0, OFF, section(1)) +
        paragraph('ONE', 90, 0, OFF) +
        paragraph('TWO|MORE', 20, 6, keeps) +
        section(2)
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
  const placed = (editor: Editor) => {
    const { pages } = editor.surface!.layout();
    expect(pages).toHaveLength(1);
    return pages[0]!.fragments.flatMap((fragment) =>
      fragment.kind === 'paragraph'
        ? fragment.lines.map((line) => ({
            text: line.spans
              .map((span) => span.text)
              .join('')
              .trim(),
            fragment: fragment.box,
            before: fragment.spacing.before,
            box: line.box,
          }))
        : []
    );
  };
  /** Both lines are in the second column, `gap` below the top of the columns. */
  const expectOpening = (editor: Editor, gap: number) => {
    const lines = placed(editor);
    expect(lines).toHaveLength(4);
    const [, one, two, more] = lines as [(typeof lines)[0], ...typeof lines];
    expect(two!.box.x).toBeGreaterThan(one!.box.x);
    expect(more!.box.x).toBe(two!.box.x);
    expect(two!.fragment.y).toBeCloseTo(50, 5);
    expect(two!.before).toBeCloseTo(gap, 5);
    expect(two!.box.y).toBeCloseTo(50 + gap, 5);
    expect(more!.box.y).toBeCloseTo(70 + gap, 5);
  };
  /** Both editors and a reopened copy agree. */
  const converge = async (gap: number) => {
    sync();
    const left = alice.surface!.session.currentPackage();
    const right = bob.surface!.session.currentPackage();
    expect(packageFingerprint(right)).toBe(packageFingerprint(left));
    expect(saveReopenDigest(right)).toEqual(saveReopenDigest(left));
    expect(placed(bob)).toEqual(placed(alice));
    const cold = createDocxEditor({
      container: document.createElement('div'),
      document: await alice.save(),
    });
    editors.push(cold);
    expect(placed(cold)).toEqual(placed(alice));
    expectOpening(alice, gap);
  };
  const select = (editor: Editor, index: number, offset: number, head = offset) => {
    const paragraphId = editor.surface!.session.paragraphIds()[index]!;
    editor.surface!.setSelection({
      anchor: { paragraphId, offset },
      head: { paragraphId, offset: head },
    });
  };
  /** Bob places the remote caret of Alice on the moved line, where Alice sees it. */
  const checkRemoteCaret = (gap: number) => {
    applyAwarenessUpdate(
      peers.bob.awareness,
      encodeAwarenessUpdate(peers.alice.awareness, [peers.alice.ydoc.clientID]),
      'test'
    );
    const { nodeId, offset } = peers.bob.room.session.remoteSelections()[0]!.head;
    const local = caretAt(alice.surface!.layout(), alice.surface!.state().selection.head)!;
    expect(caretAt(bob.surface!.layout(), { paragraphId: nodeId, offset })).toEqual(local);
    expect(local.y).toBeGreaterThanOrEqual(50 + gap);
    expect(local.y).toBeLessThan(70 + gap);
  };

  await converge(6);
  select(alice, 2, 2);
  checkRemoteCaret(6);

  // Alice changes the moved paragraph while Bob changes the paragraph above it.
  peers.pause();
  expect(alice.exec({ type: 'setParagraphFormat', spaceBeforePt: 9 }).ok).toBe(true);
  expectOpening(alice, 9);
  select(bob, 1, 3);
  expect(bob.exec({ type: 'setParagraphFormat', spaceAfterPt: 4 }).ok).toBe(true);
  expect(bob.exec({ type: 'insertText', text: ' end' }).ok).toBe(true);
  expectOpening(bob, 2);
  sync();
  peers.resume();
  await converge(5);
  checkRemoteCaret(5);

  expect(alice.exec({ type: 'undo' }).ok).toBe(true);
  await converge(2);
  expect(alice.findMatches('ONE end')).toHaveLength(1);
  checkRemoteCaret(2);
  expect(alice.exec({ type: 'redo' }).ok).toBe(true);
  await converge(5);

  // Bob deletes text in the moved paragraph while Alice types in it.
  peers.pause();
  expect(alice.exec({ type: 'insertText', text: '!' }).ok).toBe(true);
  select(bob, 2, 4, 6);
  expect(bob.exec({ type: 'deleteText' }).ok).toBe(true);
  sync();
  peers.resume();
  await converge(5);
  expect(placed(alice).map((line) => line.text)).toEqual(['HEAD', 'ONE end', 'TW!O', 'RE']);
  checkRemoteCaret(5);
});
