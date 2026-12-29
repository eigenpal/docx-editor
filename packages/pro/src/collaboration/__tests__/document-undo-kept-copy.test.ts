/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// An undo keeps a paragraph (w:p, CT_P, ECMA-376 Part 1 §17.3.1.22) its step listed only when
// the text the step moved there would otherwise show nowhere. Text whose first paragraph is
// still listed shows there again, and a peer's concurrent join can write text into the
// paragraph, so in those cases the undo keeps no extra paragraph and loses no text.
import { afterEach, describe, expect, setSystemTime, test } from 'bun:test';
import { GlobalRegistrator } from '@happy-dom/global-registrator';
import { createDocxEditor } from '@docx-editor.dev/core/editor';
import { reviewModule } from '../../review/review-module.ts';
import { collaborationModule } from '../collaboration-module.ts';
import {
  createPeerHarness,
  nodeText,
  walk,
  zipDocument,
  type Peer,
} from './document-peer-support.ts';

const document_ = (...texts: string[]) =>
  zipDocument(
    texts.map((text) => `<w:p><w:r><w:t xml:space="preserve">${text}</w:t></w:r></w:p>`).join('') +
      '<w:sectPr/>'
  );

if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();
type Editor = ReturnType<typeof createDocxEditor>;
const editors: Editor[] = [];

let now = 1_800_000_000_000;
/** Move past the shared undo manager's capture window, so the next edit is its own step. */
function later(): void {
  now += 2_000;
  setSystemTime(new Date(now));
}

/** The characters of all paragraphs, sorted: what no undo or redo may add or lose. */
const lettersOf = (lines: readonly string[]) => [...lines.join('')].sort().join('');

function texts(peer: Peer): string[] {
  const found: string[] = [];
  walk(peer.store.bodyStore().part.root, (node) => {
    if (node.kind === 'paragraph') found.push(nodeText(node));
  });
  return found;
}

function editorTexts(editor: Editor): string[] {
  const found: string[] = [];
  walk(editor.surface!.session.currentPackage().parts.get('/word/document.xml')!.root, (node) => {
    if (node.kind === 'paragraph') found.push(nodeText(node));
  });
  return found;
}

for (const order of [
  { alice: 1, bob: 2 },
  { alice: 2, bob: 1 },
]) {
  describe(`client ids alice ${order.alice}, bob ${order.bob}`, () => {
    const harness = createPeerHarness(
      `undo-kept-copy-${order.alice}`,
      { offlineEditing: true },
      order
    );
    afterEach(() => {
      for (const editor of editors.splice(0)) editor.destroy();
      harness.cleanup();
      setSystemTime();
    });

    const step = (peer: Peer, type: 'undo' | 'redo') =>
      expect(type === 'undo' ? peer.room.session.undo() : peer.room.session.redo()).toBe(true);

    // The first step splits a paragraph and splits the new one at its start; the second
    // splits the paragraph that holds the text. A peer deletes that paragraph and the first
    // paragraph, so the text has nowhere else to show: no undo or redo loses it.
    test('text with nowhere else to show stays through undo and redo', async () => {
      const { alice, bob } = await harness.pair(document_('..', 'aabbbb.a', 'Z.'));
      later();
      harness.apply(alice, [
        { op: 'splitParagraph', paragraphId: harness.paragraphIdAt(alice, 1), offset: 5 },
      ]);
      harness.apply(alice, [
        { op: 'splitParagraph', paragraphId: harness.paragraphIdAt(alice, 2), offset: 0 },
      ]);
      later();
      harness.apply(alice, [
        { op: 'splitParagraph', paragraphId: harness.paragraphIdAt(alice, 3), offset: 0 },
      ]);
      expect(texts(alice)).toEqual(['..', 'aabbb', '', '', 'b.a', 'Z.']);
      harness.apply(bob, [{ op: 'deleteBlock', blockId: harness.paragraphIdAt(bob, 3) }]);
      harness.apply(bob, [{ op: 'deleteBlock', blockId: harness.paragraphIdAt(bob, 1) }]);
      expect(texts(alice)).toEqual(['..', '', 'b.a', 'Z.']);
      const kept = lettersOf(['..', 'b.a', 'Z.']);
      for (const type of ['undo', 'undo', 'redo', 'redo', 'undo'] as const) {
        step(alice, type);
        harness.expectConverged(alice, bob);
        expect(lettersOf(texts(alice))).toBe(kept);
      }
      const carol = await harness.join(bob, 'carol');
      expect(lettersOf(texts(carol))).toBe(kept);
    });

    // Between the two undos a peer splits the paragraph that shows the moved text. Every
    // character shows once after each undo and redo.
    test('a peer splits the moved text between the undos', async () => {
      const { alice, bob } = await harness.pair(document_('..', 'aabbbb.a', 'Z.'));
      later();
      harness.apply(alice, [
        { op: 'splitParagraph', paragraphId: harness.paragraphIdAt(alice, 1), offset: 5 },
      ]);
      later();
      harness.apply(alice, [
        { op: 'splitParagraph', paragraphId: harness.paragraphIdAt(alice, 2), offset: 0 },
      ]);
      harness.apply(bob, [{ op: 'deleteBlock', blockId: harness.paragraphIdAt(bob, 2) }]);
      step(alice, 'undo');
      expect(texts(alice)).toEqual(['..', 'aabbb', 'b.a', 'Z.']);
      harness.apply(bob, [
        { op: 'splitParagraph', paragraphId: harness.paragraphIdAt(bob, 2), offset: 1 },
      ]);
      const all = lettersOf(['..', 'aabbbb.a', 'Z.']);
      for (const type of ['undo', 'redo', 'undo'] as const) {
        step(alice, type);
        harness.expectConverged(alice, bob);
        expect(lettersOf(texts(alice))).toBe(all);
      }
      expect(texts(alice)).not.toContain('');
      const carol = await harness.join(bob, 'carol');
      expect(texts(carol)).toEqual(texts(alice));
    });

    // An Enter at the start of a paragraph moves its text to a new paragraph; a later step
    // splits that one at its start, and a peer deletes the paragraph the split emptied. The
    // text is first typed in a live paragraph, which shows it again after the undo, so the
    // undo keeps no paragraph for it.
    test('the first paragraph of the text shows it again: the undo keeps nothing', async () => {
      const { alice, bob } = await harness.pair(document_('abc', 'Z.'));
      later();
      harness.apply(alice, [
        { op: 'splitParagraph', paragraphId: harness.paragraphIdAt(alice, 0), offset: 0 },
      ]);
      later();
      harness.apply(alice, [
        { op: 'splitParagraph', paragraphId: harness.paragraphIdAt(alice, 1), offset: 0 },
      ]);
      expect(texts(alice)).toEqual(['', '', 'abc', 'Z.']);
      harness.apply(bob, [{ op: 'deleteBlock', blockId: harness.paragraphIdAt(bob, 1) }]);
      step(alice, 'undo');
      harness.expectConverged(alice, bob);
      expect(texts(alice)).toEqual(['', 'abc', 'Z.']);
    });

    // A peer deletes a paragraph while an Enter splits it, then joins the emptied paragraph
    // with the next one while the Enter is undone. The join writes the next paragraph's text
    // into the paragraph the Enter listed, so the undo keeps that paragraph.
    test('a peer joins into the paragraph an undo takes out, at the same time', async () => {
      const pair = await harness.pair(document_('abcdef', 'gh', 'Z.'));
      const { alice, bob } = pair;
      later();
      pair.pause();
      harness.apply(bob, [{ op: 'deleteBlock', blockId: harness.paragraphIdAt(bob, 0) }]);
      harness.apply(alice, [
        { op: 'splitParagraph', paragraphId: harness.paragraphIdAt(alice, 0), offset: 1 },
      ]);
      pair.resume();
      expect(texts(alice)).toEqual(['', 'gh', 'Z.']);
      pair.pause();
      harness.apply(bob, [
        {
          op: 'joinParagraphs',
          firstId: harness.paragraphIdAt(bob, 0),
          secondId: harness.paragraphIdAt(bob, 1),
        },
      ]);
      step(alice, 'undo');
      pair.resume();
      harness.expectConverged(alice, bob);
      expect(texts(alice)).toEqual(['gh', 'Z.']);
    });

    // A peer types over the end of a paragraph and the start of the next, which joins the
    // next one in, then undoes and redoes that, which writes the typed text again. A step of
    // three Enters splits the joined paragraph, and the peer types over a range across the split. The
    // undo puts every character back after the text the peer's deletion joined, and keeps no
    // paragraph: the earlier copy of the typed text is deleted and shows nowhere.
    test('a peer types over a paragraph break, undoes and redoes it, then deletes across', async () => {
      const pair = await harness.pair(document_('abcdef', 'ghijklm', 'nopqr', 'stuvwxy', 'Z.'));
      const mount = (peer: Peer, author: string): Editor => {
        peer.detach();
        const editor = createDocxEditor({
          container: document.createElement('div'),
          document: peer.room.document,
          author,
          modules: [reviewModule(), collaborationModule({ session: peer.room.session })],
        });
        editors.push(editor);
        return editor;
      };
      const alice = mount(pair.alice, 'Alice');
      const bob = mount(pair.bob, 'Bob');
      const flush = () => {
        pair.alice.room.session.flushPendingJournals();
        pair.bob.room.session.flushPendingJournals();
      };
      const select = (editor: Editor, from: [number, number], to: [number, number] = from) => {
        const ids = editor.surface!.session.paragraphIds();
        const point = ([index, offset]: [number, number]) => ({ paragraphId: ids[index]!, offset });
        editor.surface!.setSelection({ anchor: point(from), head: point(to) });
      };
      later();
      select(bob, [3, 7], [4, 1]);
      expect(bob.exec({ type: 'insertText', text: '!' }).ok).toBe(true);
      flush();
      later();
      const group = alice.beginHistoryGroup();
      for (const at of [
        [3, 3],
        [4, 4],
        [2, 4],
      ] as [number, number][]) {
        select(alice, at);
        expect(alice.exec({ type: 'splitParagraph' }, { historyGroup: group }).ok).toBe(true);
      }
      group.end();
      flush();
      for (const type of ['undo', 'redo'] as const) {
        later();
        bob.exec({ type });
        flush();
      }
      expect(editorTexts(alice)).toEqual(['abcdef', 'ghijklm', 'nopq', 'r', 'stu', 'vwxy', '!.']);
      later();
      // Typing over the range joins its edge paragraphs; a deletion from inside a paragraph
      // keeps them apart (#2400).
      select(bob, [2, 3], [4, 0]);
      expect(bob.exec({ type: 'insertText', text: 'Z' }).ok).toBe(true);
      flush();
      later();
      alice.exec({ type: 'undo' });
      flush();
      const expected = ['abcdef', 'ghijklm', 'nopZstuvwxy!.'];
      expect(editorTexts(alice)).toEqual(expected);
      expect(editorTexts(bob)).toEqual(expected);
    });

    // A paste over a selection deletes a paragraph while a peer joins the next one into it.
    // The undo lists the deleted paragraph again, and the joined text shows there again, so
    // the undo keeps no copy of it. The peer's join stands, so its replica deletes the joined
    // paragraph again when it gets the undo. Its text then shows only in the join, also when
    // the undo arrives late.
    for (const late of [false, true])
      test(`a paste over a selection while a peer joins the last paragraph it covers${late ? ', with a late undo' : ''}`, async () => {
        const pair = await harness.pair(document_('abc', 'def', 'Z.'));
        pair.alice.detach();
        const alice = createDocxEditor({
          container: document.createElement('div'),
          document: pair.alice.room.document,
          author: 'Alice',
          modules: [reviewModule(), collaborationModule({ session: pair.alice.room.session })],
        });
        editors.push(alice);
        const flush = () => pair.alice.room.session.flushPendingJournals();
        const ids = alice.surface!.session.paragraphIds();
        alice.surface!.setSelection({
          anchor: { paragraphId: ids[0]!, offset: 1 },
          head: { paragraphId: ids[2]!, offset: 1 },
        });
        later();
        pair.pause();
        expect(alice.exec({ type: 'paste', html: '', text: '\nX' }).ok).toBe(true);
        flush();
        harness.apply(pair.bob, [
          {
            op: 'joinParagraphs',
            firstId: harness.paragraphIdAt(pair.bob, 1),
            secondId: harness.paragraphIdAt(pair.bob, 2),
          },
        ]);
        pair.resume();
        flush();
        const shown = () => texts(pair.bob);
        for (const type of ['undo', 'redo', 'undo'] as const) {
          if (late) pair.pause();
          alice.exec({ type });
          flush();
          pair.resume();
          expect(editorTexts(alice)).toEqual(shown());
          if (type === 'undo') expect(shown()).toEqual(['abc', 'defZ.']);
        }
        const carol = await harness.join(pair.bob, 'carol');
        expect(texts(carol)).toEqual(['abc', 'defZ.']);
      });

    // A peer splits a paragraph at its start. The paste removes the empty paragraph, so it
    // deleted no text there, and the peer's join writes the other paragraph's deleted flag
    // last. The undo still lists the text again in
    // one paragraph, in order.
    test('a paste over an empty paragraph while a peer joins it to the next one', async () => {
      const pair = await harness.pair(document_('ab', 'cdefg', 'Z.'));
      harness.apply(pair.bob, [
        { op: 'splitParagraph', paragraphId: harness.paragraphIdAt(pair.bob, 1), offset: 0 },
      ]);
      pair.alice.detach();
      const alice = createDocxEditor({
        container: document.createElement('div'),
        document: pair.alice.room.document,
        author: 'Alice',
        modules: [reviewModule(), collaborationModule({ session: pair.alice.room.session })],
      });
      editors.push(alice);
      const flush = () => pair.alice.room.session.flushPendingJournals();
      const ids = alice.surface!.session.paragraphIds();
      alice.surface!.setSelection({
        anchor: { paragraphId: ids[0]!, offset: 0 },
        head: { paragraphId: ids[2]!, offset: 3 },
      });
      later();
      pair.pause();
      expect(alice.exec({ type: 'paste', html: '', text: 'P\n' }).ok).toBe(true);
      flush();
      harness.apply(pair.bob, [
        {
          op: 'joinParagraphs',
          firstId: harness.paragraphIdAt(pair.bob, 1),
          secondId: harness.paragraphIdAt(pair.bob, 2),
        },
      ]);
      pair.resume();
      flush();
      const shown = () => texts(pair.bob);
      for (const type of ['undo', 'redo', 'undo'] as const) {
        alice.exec({ type });
        flush();
        if (type === 'undo') expect(shown()).toEqual(['ab', 'cdefg', 'Z.']);
      }
      const carol = await harness.join(pair.bob, 'carol');
      expect(texts(carol)).toEqual(['ab', 'cdefg', 'Z.']);
    });
  });
}
