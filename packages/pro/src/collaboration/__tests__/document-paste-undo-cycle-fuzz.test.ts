/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// Seeded edits that split paragraphs (w:p, CT_P, ECMA-376 Part 1 §17.3.1.22), each its own undo
// step: a paste of several lines over a selection or at the caret, or Enter. A peer sometimes
// deletes a paragraph, after an edit or at the same time. Then every step is undone, redone,
// undone, redone, and undone. Both replicas converge after each phase, each undo phase shows
// what the first one showed, and each redo phase shows what the edits showed: a cycle loses
// nothing. With no peer edits, each phase also shows what a local editor shows. Set
// PASTE_UNDO_CYCLE_FUZZ_CASES to run more.

import { afterEach, expect, setSystemTime, test } from 'bun:test';
import { GlobalRegistrator } from '@happy-dom/global-registrator';
import { createDocxEditor } from '@docx-editor.dev/core/editor';
import type { OoxmlNode, OoxmlPackage } from '@docx-editor.dev/core/store';
import { reviewModule } from '../../review/review-module.ts';
import { collaborationModule } from '../collaboration-module.ts';
import { createPeerHarness, walk, zipDocument } from './document-peer-support.ts';

if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();
type Editor = ReturnType<typeof createDocxEditor>;
const editors: Editor[] = [];
const CASES = Number(process.env.PASTE_UNDO_CYCLE_FUZZ_CASES ?? 30);
const ALPHABETS = ['ab.', 'xyzw', 'Hel o.'];

let now = 1_800_000_000_000;
/** Move past the shared undo manager's capture window, so the next edit is its own step. */
function later(): void {
  now += 2_000;
  setSystemTime(new Date(now));
}

function random(seed: number): (limit: number) => number {
  let state = seed >>> 0 || 1;
  return (limit) => {
    state ^= state << 13;
    state ^= state >>> 17;
    state ^= state << 5;
    return (state >>> 0) % limit;
  };
}

const paragraph = (text: string) => `<w:p><w:r><w:t xml:space="preserve">${text}</w:t></w:r></w:p>`;

function texts(pkg: OoxmlPackage): string[] {
  const found: string[] = [];
  const textOf = (node: OoxmlNode): string => {
    if (node.kind === 'textValue') return '';
    if (node.localName === 't' || node.localName === 'delText') {
      return node.children.map((child) => (child.kind === 'textValue' ? child.value : '')).join('');
    }
    return node.children.map(textOf).join('');
  };
  walk(pkg.parts.get(pkg.mainDocumentPart)!.root, (node) => {
    if (node.kind === 'paragraph') found.push(textOf(node));
  });
  return found;
}

interface Edit {
  readonly from: readonly [number, number];
  readonly to: readonly [number, number];
  /** Lines to paste, or null for Enter. */
  readonly lines: readonly string[] | null;
  /** A peer's deletion of a paragraph, by index, at the same time or after the edit. */
  readonly peer: { readonly index: number; readonly concurrent: boolean } | null;
}

/** Apply `edit` on `editor`, with its selection clamped to the paragraphs it shows. */
function apply(editor: Editor, edit: Edit): boolean {
  const ids = editor.surface!.session.paragraphIds();
  const lines = texts(editor.surface!.session.currentPackage());
  const point = ([index, offset]: readonly [number, number]) => {
    const at = Math.min(index, ids.length - 1);
    return { paragraphId: ids[at]!, offset: Math.min(offset, lines[at]?.length ?? 0) };
  };
  editor.surface!.setSelection({ anchor: point(edit.from), head: point(edit.to) });
  if (edit.lines === null) {
    editor.surface!.splitParagraph();
    return true;
  }
  return editor.exec({ type: 'paste', html: '', text: edit.lines.join('\n') }).ok;
}

const PHASES = ['undo', 'redo', 'undo', 'redo', 'undo'] as const;

afterEach(() => {
  for (const editor of editors.splice(0)) editor.destroy();
  setSystemTime();
});

for (const order of [
  { alice: 1, bob: 2 },
  { alice: 2, bob: 1 },
]) {
  const harness = createPeerHarness(
    `paste-undo-cycle-${order.alice}`,
    { offlineEditing: true },
    order
  );
  afterEach(() => harness.cleanup());

  // The cases that lost text: two edits that split the paragraph the first one created, and a
  // paste over a selection that joined paragraphs, then a peer's deletion of a paragraph.
  for (const [name, own, edits, peer, undone] of [
    [
      'two pastes over selections',
      ['Hello world.'],
      [
        { from: [0, 6], to: [0, 11], lines: ['one', 'two'], peer: null },
        { from: [1, 1], to: [1, 2], lines: ['x', 'y'], peer: null },
      ],
      null,
      ['Hello world.', 'Z.'],
    ],
    [
      'two Enters, the second in the new paragraph',
      ['Hello world.'],
      [
        { from: [0, 6], to: [0, 6], lines: null, peer: null },
        { from: [1, 1], to: [1, 1], lines: null, peer: null },
      ],
      null,
      ['Hello world.', 'Z.'],
    ],
    [
      'a paste over two paragraphs, a paste over the new one, and a peer deletion',
      ['Alpha beta', 'Gamma delta'],
      [
        { from: [0, 6], to: [1, 6], lines: ['one', 'two '], peer: null },
        { from: [1, 0], to: [1, 9], lines: ['X'], peer: null },
      ],
      0,
      ['Gamma delta', 'Z.'],
    ],
  ] as const) {
    test(`${name}, client ids alice ${order.alice}, bob ${order.bob}`, async () => {
      const bytes = zipDocument(`${own.map(paragraph).join('')}${paragraph('Z.')}<w:sectPr/>`);
      const pair = await harness.pair(bytes);
      pair.alice.detach();
      const alice = createDocxEditor({
        container: document.createElement('div'),
        document: pair.alice.room.document,
        author: 'Alice',
        modules: [reviewModule(), collaborationModule({ session: pair.alice.room.session })],
      });
      editors.push(alice);
      const flush = () => pair.alice.room.session.flushPendingJournals();
      for (const edit of edits) {
        later();
        expect(apply(alice, edit)).toBe(true);
        flush();
      }
      if (peer !== null) {
        harness.apply(pair.bob, [
          { op: 'deleteBlock', blockId: harness.paragraphIdAt(pair.bob, peer) },
        ]);
      }
      const edited = texts(alice.surface!.session.currentPackage());
      for (const type of PHASES) {
        for (let step = 0; step < edits.length; step += 1) {
          alice.exec({ type });
          flush();
        }
        const shown = texts(alice.surface!.session.currentPackage());
        expect(shown).toEqual(type === 'undo' ? [...undone] : edited);
        expect(texts(harness.packageOf(pair.bob))).toEqual(shown);
      }
    });
  }

  // Known limit: a peer splits the paragraph a paste over a selection created, then the paste
  // is undone. Every character comes back, but the peer's new paragraph shows before the
  // paragraphs the undo lists again, not after them in document order (expected here:
  // ['ab', 'cd', 'ef', 'Z.'] and ['abcd', 'efghij', 'klm', 'nop', 'Z.']). The order comes from
  // where the undo lists the joined paragraphs again. These cases pin the current order.
  for (const [own, from, to, lines, split, undone] of [
    [
      ['ab', 'cdef'],
      [0, 1],
      [1, 1],
      ['X', 'Y'],
      [1, 2],
      ['ab', 'ef', 'cd', 'Z.'],
    ],
    [
      ['abcd', 'efghij', 'klmnop'],
      [0, 0],
      [2, 1],
      ['A', 'B', 'CD'],
      [2, 4],
      ['abcd', 'nop', 'efghij', 'klm', 'Z.'],
    ],
  ] as const) {
    test(`a peer splits the pasted paragraph, then the paste is undone: ${own.length} paragraphs, client ids alice ${order.alice}, bob ${order.bob}`, async () => {
      const bytes = zipDocument(`${own.map(paragraph).join('')}${paragraph('Z.')}<w:sectPr/>`);
      const pair = await harness.pair(bytes);
      pair.alice.detach();
      const alice = createDocxEditor({
        container: document.createElement('div'),
        document: pair.alice.room.document,
        author: 'Alice',
        modules: [reviewModule(), collaborationModule({ session: pair.alice.room.session })],
      });
      editors.push(alice);
      later();
      expect(apply(alice, { from, to, lines, peer: null })).toBe(true);
      pair.alice.room.session.flushPendingJournals();
      harness.apply(pair.bob, [
        {
          op: 'splitParagraph',
          paragraphId: harness.paragraphIdAt(pair.bob, split[0]),
          offset: split[1],
        },
      ]);
      const edited = texts(alice.surface!.session.currentPackage());
      for (const type of PHASES) {
        alice.exec({ type });
        pair.alice.room.session.flushPendingJournals();
        const shown = texts(alice.surface!.session.currentPackage());
        expect(shown).toEqual(type === 'undo' ? [...undone] : edited);
        expect(texts(harness.packageOf(pair.bob))).toEqual(shown);
      }
    });
  }

  for (let seed = 1; seed <= CASES; seed += 1) {
    test(`seed ${seed}, client ids alice ${order.alice}, bob ${order.bob}`, async () => {
      const next = random(seed * 2654435761);
      const alphabet = ALPHABETS[next(ALPHABETS.length)]!;
      const word = (length: number) =>
        Array.from({ length }, () => alphabet[next(alphabet.length)]).join('');
      const own = Array.from({ length: 2 + next(2) }, () => word(2 + next(7)));
      const edits: Edit[] = Array.from({ length: 1 + next(3) }, () => {
        const first = next(own.length + 1);
        const last = first + next(2);
        const kind = next(3);
        const start = next(8);
        return {
          from: [first, start],
          to: kind === 0 ? [last, next(8)] : [first, start],
          lines: kind === 2 ? null : Array.from({ length: 2 + next(2) }, () => word(next(4))),
          peer: next(3) === 0 ? { index: next(4), concurrent: next(2) === 0 } : null,
        };
      });
      const bytes = zipDocument(`${own.map(paragraph).join('')}${paragraph('Z.')}<w:sectPr/>`);
      const withPeer = edits.some((edit) => edit.peer !== null);
      const case_ = JSON.stringify({ own, edits });

      // The same edits and phases in a local editor, without collaboration.
      const local = createDocxEditor({
        container: document.createElement('div'),
        document: bytes,
        author: 'Alice',
        modules: [reviewModule()],
      });
      editors.push(local);
      let steps = 0;
      for (const edit of edits) {
        later();
        if (apply(local, edit)) steps += 1;
      }
      const localTexts = () => texts(local.surface!.session.currentPackage());
      const localPhases = PHASES.map((type) => {
        for (let step = 0; step < steps; step += 1) local.exec({ type });
        return localTexts();
      });

      const pair = await harness.pair(bytes);
      pair.alice.detach();
      const alice = createDocxEditor({
        container: document.createElement('div'),
        document: pair.alice.room.document,
        author: 'Alice',
        modules: [reviewModule(), collaborationModule({ session: pair.alice.room.session })],
      });
      editors.push(alice);
      const flush = () => pair.alice.room.session.flushPendingJournals();
      const aliceTexts = () => texts(alice.surface!.session.currentPackage());
      const bobTexts = () => texts(harness.packageOf(pair.bob));
      const peerDeletes = (index: number) => {
        const count = bobTexts().length;
        if (count < 2) return;
        harness.apply(pair.bob, [
          { op: 'deleteBlock', blockId: harness.paragraphIdAt(pair.bob, index % (count - 1)) },
        ]);
      };
      let done = 0;
      for (const edit of edits) {
        later();
        if (edit.peer?.concurrent) pair.pause();
        if (edit.peer?.concurrent) peerDeletes(edit.peer.index);
        if (apply(alice, edit)) done += 1;
        flush();
        if (edit.peer?.concurrent) pair.resume();
        else if (edit.peer) peerDeletes(edit.peer.index);
        flush();
      }
      expect([case_, done]).toEqual([case_, steps]);
      const edited = aliceTexts();
      const phases = PHASES.map((type, phase) => {
        for (let step = 0; step < done; step += 1) {
          alice.exec({ type });
          flush();
        }
        const shown = aliceTexts();
        expect([case_, phase, bobTexts()]).toEqual([case_, phase, shown]);
        return shown;
      });
      // A cycle loses nothing: each undo shows the first undo, each redo shows the edits.
      for (const [phase, type] of PHASES.entries()) {
        expect([case_, phase, phases[phase]]).toEqual([
          case_,
          phase,
          type === 'undo' ? phases[0] : edited,
        ]);
      }
      if (!withPeer) expect([case_, phases]).toEqual([case_, localPhases]);
    });
  }
}
