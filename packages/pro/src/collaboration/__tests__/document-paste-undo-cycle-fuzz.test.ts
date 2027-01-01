/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// Seeded edits that split paragraphs (w:p, CT_P, ECMA-376 Part 1 §17.3.1.22), each its own undo
// step: a paste of several lines over a selection or at the caret, or Enter. In other seeds,
// each undo step is a history group of two or three Enters. A peer sometimes deletes a
// paragraph, or in other seeds joins two or splits one, after an edit or at the same time.
// Then every step is undone, redone, undone, redone, and undone. Both replicas converge after
// each phase, each undo phase shows what the first one showed, and each redo phase shows what
// the edits showed: a cycle loses nothing. With no peer edits, each phase also shows what a
// local editor shows. Set PASTE_UNDO_CYCLE_FUZZ_CASES, PASTE_UNDO_CYCLE_FUZZ_JOIN_CASES,
// PASTE_UNDO_CYCLE_FUZZ_SPLIT_CASES, or PASTE_UNDO_CYCLE_FUZZ_GROUP_CASES to run more.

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
/** Seeds whose peer joins two paragraphs instead of deleting one. */
const JOIN_CASES = Number(process.env.PASTE_UNDO_CYCLE_FUZZ_JOIN_CASES ?? 10);
/** Seeds whose peer splits a paragraph instead of deleting one. */
const SPLIT_CASES = Number(process.env.PASTE_UNDO_CYCLE_FUZZ_SPLIT_CASES ?? 10);
/**
 * Seeds past the default count that once failed: a peer's join, at the same time as a group
 * of Enters, of a paragraph the group took text from.
 */
const EXTRA_SEEDS: Partial<Record<string, readonly number[]>> = { groups: [628, 873] };
/** Seeds whose undo steps are groups of Enters, with any of the three peer edits. */
const GROUP_CASES = Number(process.env.PASTE_UNDO_CYCLE_FUZZ_GROUP_CASES ?? 10);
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

type PeerKind = 'deletes' | 'joins' | 'splits';

interface Edit {
  readonly from: readonly [number, number];
  readonly to: readonly [number, number];
  /** Lines to paste, or null for Enter. */
  readonly lines: readonly string[] | null;
  /**
   * A peer's edit of a paragraph, at the same time or after: its deletion, its join with the
   * next, or its split at `offset`.
   */
  readonly peer: {
    readonly index: number;
    readonly concurrent: boolean;
    readonly kind?: PeerKind;
    readonly offset?: number;
  } | null;
  /** More Enters in the same history group, each at its own place. */
  readonly more?: readonly (readonly [number, number])[];
}

/** Apply `edit` on `editor`, with its selection clamped to the paragraphs it shows. */
function apply(editor: Editor, edit: Edit): boolean {
  const select = (from: readonly [number, number], to: readonly [number, number]) => {
    const ids = editor.surface!.session.paragraphIds();
    const lines = texts(editor.surface!.session.currentPackage());
    const point = ([index, offset]: readonly [number, number]) => {
      const at = Math.min(index, ids.length - 1);
      return { paragraphId: ids[at]!, offset: Math.min(offset, lines[at]?.length ?? 0) };
    };
    editor.surface!.setSelection({ anchor: point(from), head: point(to) });
  };
  select(edit.from, edit.to);
  if (edit.more) {
    const group = editor.beginHistoryGroup();
    let ok = editor.exec({ type: 'splitParagraph' }, { historyGroup: group }).ok;
    for (const at of edit.more) {
      select(at, at);
      ok = editor.exec({ type: 'splitParagraph' }, { historyGroup: group }).ok && ok;
    }
    group.end();
    return ok;
  }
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

  // A paste splits the paragraph, and its last line goes in front of the letters that move. The
  // first line stays in the paragraph, so it is deleted with it, and does not follow the letters.
  test(`a peer deletes the paragraph that a paste splits, client ids alice ${order.alice}, bob ${order.bob}`, async () => {
    const pair = await harness.pair(
      zipDocument(`${paragraph('abcd')}${paragraph('Z.')}<w:sectPr/>`)
    );
    pair.alice.detach();
    const alice = createDocxEditor({
      container: document.createElement('div'),
      document: pair.alice.room.document,
      author: 'Alice',
      modules: [reviewModule(), collaborationModule({ session: pair.alice.room.session })],
    });
    editors.push(alice);
    later();
    pair.pause();
    harness.apply(pair.bob, [{ op: 'deleteBlock', blockId: harness.paragraphIdAt(pair.bob, 0) }]);
    expect(apply(alice, { from: [0, 2], to: [0, 2], lines: ['HH', 'o', 'x'], peer: null })).toBe(
      true
    );
    pair.alice.room.session.flushPendingJournals();
    pair.resume();
    pair.alice.room.session.flushPendingJournals();
    for (const type of [null, 'undo', 'redo'] as const) {
      later();
      if (type) alice.exec({ type });
      pair.alice.room.session.flushPendingJournals();
      const shown = type === 'undo' ? ['Z.'] : ['o', 'x', 'Z.'];
      expect(texts(alice.surface!.session.currentPackage())).toEqual(shown);
      expect(texts(harness.packageOf(pair.bob))).toEqual(shown);
    }
  });

  // A peer splits the paragraph a paste over a selection created, then the paste is undone.
  // Every character comes back, and the peer's new paragraph shows after the paragraphs the
  // undo lists again, whose text it took a tail of.
  for (const [own, from, to, lines, split, undone] of [
    [
      ['ab', 'cdef'],
      [0, 1],
      [1, 1],
      ['X', 'Y'],
      [1, 2],
      ['ab', 'cd', 'ef', 'Z.'],
    ],
    [
      ['abcd', 'efghij', 'klmnop'],
      [0, 0],
      [2, 1],
      ['A', 'B', 'CD'],
      [2, 4],
      ['abcd', 'efghij', 'klm', 'nop', 'Z.'],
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

  // Two pastes over selections, then a peer joins the last paragraph the second paste created
  // with the next one, then both pastes are undone. The first undo shows the joined text where
  // it joins the removed paragraph's text; the second puts the "i" of "fghi" back into the
  // paragraph the join deleted, and it shows after the "h" it follows.
  test(`a peer join after two pastes keeps every character, client ids alice ${order.alice}, bob ${order.bob}`, async () => {
    const own = ['abcde', 'fghi', 'jklmn'];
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
    for (const edit of [
      { from: [1, 3], to: [2, 1], lines: ['1A', 'B2'], peer: null },
      { from: [0, 2], to: [0, 5], lines: ['3', 'C', '45'], peer: null },
    ] as const) {
      later();
      expect(apply(alice, edit)).toBe(true);
      pair.alice.room.session.flushPendingJournals();
    }
    harness.apply(pair.bob, [
      {
        op: 'joinParagraphs',
        firstId: harness.paragraphIdAt(pair.bob, 2),
        secondId: harness.paragraphIdAt(pair.bob, 3),
      },
    ]);
    const edited = texts(alice.surface!.session.currentPackage());
    for (const type of PHASES) {
      for (let step = 0; step < 2; step += 1) {
        alice.exec({ type });
        pair.alice.room.session.flushPendingJournals();
      }
      const shown = texts(alice.surface!.session.currentPackage());
      expect(shown).toEqual(type === 'undo' ? ['abcdefghi', 'jklmn', 'Z.'] : edited);
      expect(texts(harness.packageOf(pair.bob))).toEqual(shown);
    }
  });

  // A peer joins two paragraphs that the steps took text from, then both steps are undone. The
  // join copies the text it removes into the paragraph before it, so the undo keeps none of
  // the steps' copies, and no paragraph break stays behind.
  test(`a peer join of paragraphs an Enter group took text from, client ids alice ${order.alice}, bob ${order.bob}`, async () => {
    const bytes = zipDocument(
      `${['abcd', 'efgh'].map(paragraph).join('')}${paragraph('Z.')}<w:sectPr/>`
    );
    const pair = await harness.pair(bytes);
    pair.alice.detach();
    const alice = createDocxEditor({
      container: document.createElement('div'),
      document: pair.alice.room.document,
      author: 'Alice',
      modules: [reviewModule(), collaborationModule({ session: pair.alice.room.session })],
    });
    editors.push(alice);
    for (const edit of [
      { from: [0, 2], to: [0, 2], lines: null, peer: null },
      { from: [1, 1], to: [1, 1], lines: null, peer: null, more: [[3, 2]] },
    ] as const) {
      later();
      expect(apply(alice, edit)).toBe(true);
      pair.alice.room.session.flushPendingJournals();
    }
    harness.apply(pair.bob, [
      {
        op: 'joinParagraphs',
        firstId: harness.paragraphIdAt(pair.bob, 0),
        secondId: harness.paragraphIdAt(pair.bob, 1),
      },
    ]);
    for (let step = 0; step < 2; step += 1) {
      alice.exec({ type: 'undo' });
      pair.alice.room.session.flushPendingJournals();
    }
    const shown = texts(alice.surface!.session.currentPackage());
    expect(shown).toEqual(['abcd', 'efgh', 'Z.']);
    expect(texts(harness.packageOf(pair.bob))).toEqual(shown);
  });

  for (const [peerKind, cases, salt] of [
    ['deletes', CASES, 0],
    ['joins', JOIN_CASES, 7],
    ['splits', SPLIT_CASES, 13],
    ['groups', GROUP_CASES, 19],
  ] as const)
    for (const seed of [
      ...Array.from({ length: cases }, (_, at) => at + 1),
      ...(EXTRA_SEEDS[peerKind] ?? []).filter((seed) => seed > cases),
    ]) {
      const name = peerKind === 'groups' ? 'Enter groups and a peer edit' : `a peer ${peerKind}`;
      test(`seed ${seed}, ${name}, client ids alice ${order.alice}, bob ${order.bob}`, async () => {
        const next = random(seed * 2654435761 + salt);
        const alphabet = ALPHABETS[next(ALPHABETS.length)]!;
        const word = (length: number) =>
          Array.from({ length }, () => alphabet[next(alphabet.length)]).join('');
        const own = Array.from({ length: 2 + next(2) }, () => word(2 + next(7)));
        const kinds = ['deletes', 'joins', 'splits'] as const;
        const edits: Edit[] = Array.from({ length: 1 + next(3) }, () => {
          const first = next(own.length + 1);
          const last = first + next(2);
          const kind = peerKind === 'groups' ? 2 : next(3);
          const start = next(8);
          const more =
            peerKind === 'groups'
              ? Array.from({ length: 1 + next(2) }, () => [next(own.length + 2), next(8)] as const)
              : undefined;
          return {
            from: [first, start],
            to: kind === 0 ? [last, next(8)] : [first, start],
            lines: kind === 2 ? null : Array.from({ length: 2 + next(2) }, () => word(next(4))),
            peer:
              next(3) === 0
                ? {
                    index: next(4),
                    concurrent: next(2) === 0,
                    ...(peerKind === 'deletes' || peerKind === 'joins'
                      ? {}
                      : {
                          kind: peerKind === 'groups' ? kinds[next(3)]! : peerKind,
                          offset: next(8),
                        }),
                  }
                : null,
            ...(more ? { more } : {}),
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
        const peerEdits = (peer: NonNullable<Edit['peer']>) => {
          const lines = bobTexts();
          if (lines.length < 2) return;
          const at = peer.index % (lines.length - 1);
          const id = harness.paragraphIdAt(pair.bob, at);
          const kind = peer.kind ?? peerKind;
          harness.apply(
            pair.bob,
            kind === 'joins'
              ? [
                  {
                    op: 'joinParagraphs',
                    firstId: id,
                    secondId: harness.paragraphIdAt(pair.bob, at + 1),
                  },
                ]
              : kind === 'splits'
                ? [
                    {
                      op: 'splitParagraph',
                      paragraphId: id,
                      offset: Math.min(peer.offset ?? 0, lines[at]!.length),
                    },
                  ]
                : [{ op: 'deleteBlock', blockId: id }]
          );
        };
        let done = 0;
        for (const edit of edits) {
          later();
          if (edit.peer?.concurrent) pair.pause();
          if (edit.peer?.concurrent) peerEdits(edit.peer);
          if (apply(alice, edit)) done += 1;
          flush();
          if (edit.peer?.concurrent) pair.resume();
          else if (edit.peer) peerEdits(edit.peer);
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
