/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// A paste over a selection joins the paragraphs (w:p, CT_P, ECMA-376 Part 1 §17.3.1.22) it
// covers and lists a new paragraph with the joined text's tail. A peer splits that paragraph,
// then the paste is undone. The undo lists the joined paragraphs again, and the peer's
// paragraph, which holds a tail of their text, shows after them on every replica, also on a
// replica that joins later and after a save and reopen. A paragraph listed after the peer's
// paragraph moves with it, and a split of a paragraph the undo listed again stays with it.
import { afterEach, describe, expect, setSystemTime, test } from 'bun:test';
import { GlobalRegistrator } from '@happy-dom/global-registrator';
import { createDocxEditor } from '@docx-editor.dev/core/editor';
import {
  findNode,
  replaceChildren,
  withPart,
  writeOoxmlPackage,
  type OoxmlNode,
  type OoxmlPackage,
  type TreeDocOp,
} from '@docx-editor.dev/core/store';
import { reviewModule } from '../../review/review-module.ts';
import { collaborationModule } from '../collaboration-module.ts';
import { BODY, createPeerHarness, walk, zipDocument, type Peer } from './document-peer-support.ts';
import { loadPackage } from './document-support.ts';

if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();
type Editor = ReturnType<typeof createDocxEditor>;
const editors: Editor[] = [];

let now = 1_800_000_000_000;
/** Move past the shared undo manager's capture window, so the next edit is its own step. */
function later(): void {
  now += 2_000;
  setSystemTime(new Date(now));
}

const paragraph = (text: string) => `<w:p><w:r><w:t xml:space="preserve">${text}</w:t></w:r></w:p>`;

function texts(pkg: OoxmlPackage): string[] {
  const found: string[] = [];
  const textOf = (node: OoxmlNode): string => {
    if (node.kind === 'textValue') return '';
    if (node.localName === 't') {
      return node.children.map((child) => (child.kind === 'textValue' ? child.value : '')).join('');
    }
    return node.children.map(textOf).join('');
  };
  walk(pkg.parts.get(pkg.mainDocumentPart)!.root, (node) => {
    if (node.kind === 'paragraph') found.push(textOf(node));
  });
  return found;
}

const reopened = (pkg: OoxmlPackage) => texts(loadPackage(writeOoxmlPackage(pkg)));

/** Move the body block at index `from` to index `to`, in one transaction, as a block drag does. */
function moveBlock(peer: Peer, from: number, to: number): void {
  const result = peer.store.transact(BODY, (context) =>
    context.applyPackage((pkg) => {
      const part = pkg.parts.get(pkg.mainDocumentPart)!;
      let bodyId: string | undefined;
      walk(part.root, (node) => {
        if (node.kind !== 'textValue' && node.localName === 'body') bodyId ??= node.id;
      });
      const body = findNode(part, bodyId!);
      if (!body || body.kind === 'textValue') throw new Error('no body');
      const children = [...body.children];
      const [block] = children.splice(from, 1);
      children.splice(to, 0, block!);
      const edited = replaceChildren(part, body.id, children);
      if (!edited.ok) throw new Error('move refused');
      return withPart(pkg, edited.part);
    })
  );
  if (!result.ok) throw new Error(result.reason);
  peer.port.flushPendingJournals();
}

afterEach(() => {
  for (const editor of editors.splice(0)) editor.destroy();
  setSystemTime();
});

interface Case {
  readonly name: string;
  readonly own: readonly string[];
  /** Paste `lines` over the selection from `from` to `to`; equal points paste at the caret. */
  readonly from: readonly [number, number];
  readonly to: readonly [number, number];
  readonly lines: readonly string[];
  /** The peer's edits after the paste, each by the paragraph indexes it shows then. */
  readonly peer: readonly ((at: (index: number) => string) => TreeDocOp)[];
  readonly undone: readonly string[];
  /** The peer's edits after the undo, and what every replica shows then. */
  readonly after?: {
    readonly peer: readonly ((at: (index: number) => string) => TreeDocOp)[];
    readonly shown: readonly string[];
    /** Whether a redo and an undo follow, and the undo shows `shown` again. */
    readonly cycle?: boolean;
  };
}

const CASES: readonly Case[] = [
  {
    name: 'two joined paragraphs',
    own: ['ab', 'cdef'],
    from: [0, 1],
    to: [1, 1],
    lines: ['X', 'Y'],
    peer: [(at) => ({ op: 'splitParagraph', paragraphId: at(1), offset: 2 })],
    undone: ['ab', 'cd', 'ef', 'Z.'],
  },
  {
    name: 'three joined paragraphs',
    own: ['abcd', 'efghij', 'klmnop'],
    from: [0, 0],
    to: [2, 1],
    lines: ['A', 'B', 'CD'],
    peer: [(at) => ({ op: 'splitParagraph', paragraphId: at(2), offset: 4 })],
    undone: ['abcd', 'efghij', 'klm', 'nop', 'Z.'],
  },
  {
    name: 'a paragraph the peer listed after its split',
    own: ['ab', 'cdef'],
    from: [0, 1],
    to: [1, 1],
    lines: ['X', 'Y'],
    peer: [
      (at) => ({ op: 'splitParagraph', paragraphId: at(1), offset: 2 }),
      (at) => ({ op: 'splitParagraph', paragraphId: at(2), offset: 2 }),
    ],
    undone: ['ab', 'cd', 'ef', '', 'Z.'],
  },
  {
    name: 'a split of the paragraph the undo listed again',
    own: ['ab', 'cdef'],
    from: [0, 1],
    to: [1, 1],
    lines: ['X', 'Y'],
    peer: [(at) => ({ op: 'splitParagraph', paragraphId: at(1), offset: 2 })],
    undone: ['ab', 'cd', 'ef', 'Z.'],
    after: {
      peer: [(at) => ({ op: 'splitParagraph', paragraphId: at(1), offset: 1 })],
      shown: ['ab', 'c', 'd', 'ef', 'Z.'],
    },
  },
  {
    name: 'a split of a paragraph the undo listed again, then a redo and an undo',
    own: ['abcd', 'efghij', 'klmnop'],
    from: [0, 0],
    to: [2, 1],
    lines: ['A', 'B', 'CD'],
    peer: [(at) => ({ op: 'splitParagraph', paragraphId: at(2), offset: 4 })],
    undone: ['abcd', 'efghij', 'klm', 'nop', 'Z.'],
    after: {
      peer: [(at) => ({ op: 'splitParagraph', paragraphId: at(1), offset: 3 })],
      shown: ['abcd', 'efg', 'hij', 'klm', 'nop', 'Z.'],
      cycle: true,
    },
  },
  {
    // Control: a paste at the caret joins nothing, and its undo lists nothing again.
    name: 'a paste at the caret',
    own: ['ab', 'cdef'],
    from: [1, 1],
    to: [1, 1],
    lines: ['X', 'Y'],
    peer: [(at) => ({ op: 'splitParagraph', paragraphId: at(2), offset: 2 })],
    undone: ['ab', 'cd', 'ef', 'Z.'],
  },
];

for (const order of [
  { alice: 1, bob: 2 },
  { alice: 2, bob: 1 },
]) {
  describe(`client ids alice ${order.alice}, bob ${order.bob}`, () => {
    const harness = createPeerHarness(
      `undo-relisted-split-order-${order.alice}`,
      { offlineEditing: true },
      order
    );
    afterEach(() => harness.cleanup());

    for (const case_ of CASES) {
      test(`${case_.name}: the peer's paragraph shows after the paragraphs the undo lists again`, async () => {
        const bytes = zipDocument(
          `${case_.own.map(paragraph).join('')}${paragraph('Z.')}<w:sectPr/>`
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
        const flush = () => pair.alice.room.session.flushPendingJournals();
        const shown = () => texts(alice.surface!.session.currentPackage());
        const expectEverywhere = (expected: readonly string[], ...peers: Peer[]) => {
          expect(shown()).toEqual([...expected]);
          for (const peer of peers) expect(texts(harness.packageOf(peer))).toEqual([...expected]);
          expect(reopened(alice.surface!.session.currentPackage())).toEqual([...expected]);
        };
        const ids = alice.surface!.session.paragraphIds();
        const point = ([index, offset]: readonly [number, number]) => ({
          paragraphId: ids[index]!,
          offset,
        });
        alice.surface!.setSelection({ anchor: point(case_.from), head: point(case_.to) });
        later();
        expect(alice.exec({ type: 'paste', html: '', text: case_.lines.join('\n') }).ok).toBe(true);
        flush();
        const peerEdits = (edits: Case['peer']) => {
          for (const edit of edits)
            harness.apply(pair.bob, [edit((index) => harness.paragraphIdAt(pair.bob, index))]);
        };
        peerEdits(case_.peer);
        const edited = shown();
        for (const type of ['undo', 'redo', 'undo'] as const) {
          alice.exec({ type });
          flush();
          expectEverywhere(type === 'undo' ? case_.undone : edited, pair.bob);
        }
        // A replica that joins now reads the order from the shared state alone.
        const carol = await harness.join(pair.bob, 'carol');
        expectEverywhere(case_.undone, pair.bob, carol);
        if (case_.after) {
          peerEdits(case_.after.peer);
          flush();
          expectEverywhere(case_.after.shown, pair.bob, carol);
          if (case_.after.cycle) {
            for (const type of ['redo', 'undo'] as const) {
              alice.exec({ type });
              flush();
            }
            expectEverywhere(case_.after.shown, pair.bob, carol);
          }
        }
      });
    }

    // A drag that lists a paragraph before another paragraph's removed entry is no undo: a
    // paragraph split off it stays where the drag left it.
    test('a drag of a split paragraph past the paragraph split off it', async () => {
      const pair = await harness.pair(
        zipDocument(`${['Alpha beta', 'Second', 'Third'].map(paragraph).join('')}<w:sectPr/>`)
      );
      const { alice, bob } = pair;
      harness.apply(alice, [
        { op: 'splitParagraph', paragraphId: harness.paragraphIdAt(alice, 0), offset: 6 },
      ]);
      harness.apply(bob, [{ op: 'deleteBlock', blockId: harness.paragraphIdAt(bob, 2) }]);
      moveBlock(alice, 0, 1);
      const expected = ['beta', 'Alpha ', 'Third'];
      expect(texts(harness.packageOf(alice))).toEqual(expected);
      expect(texts(harness.packageOf(bob))).toEqual(expected);
      const carol = await harness.join(bob, 'carol');
      expect(texts(harness.packageOf(carol))).toEqual(expected);
      expect(texts(harness.packageOf(await harness.remount(alice)))).toEqual(expected);
    });

    // A peer's undo lists a deleted paragraph again, and a delete takes that entry out. A
    // drag that lists a paragraph right before that removed entry is no undo: the paragraph
    // split off the dragged one stays where the drag left it.
    test('a drag before an entry a peer undo listed again', async () => {
      const pair = await harness.pair(
        zipDocument(`${['abcdef', 'Mid', 'Z.'].map(paragraph).join('')}<w:sectPr/>`)
      );
      const { alice, bob } = pair;
      later();
      harness.apply(bob, [{ op: 'deleteBlock', blockId: harness.paragraphIdAt(bob, 1) }]);
      expect(bob.room.session.undo()).toBe(true);
      bob.port.flushPendingJournals();
      later();
      harness.apply(alice, [
        { op: 'splitParagraph', paragraphId: harness.paragraphIdAt(alice, 0), offset: 2 },
      ]);
      harness.apply(alice, [{ op: 'deleteBlock', blockId: harness.paragraphIdAt(alice, 2) }]);
      moveBlock(alice, 0, 1);
      const expected = ['cdef', 'ab', 'Z.'];
      expect(texts(harness.packageOf(alice))).toEqual(expected);
      expect(texts(harness.packageOf(bob))).toEqual(expected);
      const carol = await harness.join(bob, 'carol');
      expect(texts(harness.packageOf(carol))).toEqual(expected);
      expect(reopened(harness.packageOf(carol))).toEqual(expected);
    });

    // A dragged paragraph keeps its split points, but it shows where the drag put it, also
    // when an undo then lists the paragraph after it again.
    test('a drag of a split paragraph, then an undo lists the paragraph after it again', async () => {
      const pair = await harness.pair(
        zipDocument(`${['abcdef', 'Z.'].map(paragraph).join('')}<w:sectPr/>`)
      );
      const { alice, bob } = pair;
      later();
      harness.apply(alice, [
        { op: 'splitParagraph', paragraphId: harness.paragraphIdAt(alice, 0), offset: 2 },
      ]);
      later();
      harness.apply(alice, [
        { op: 'splitParagraph', paragraphId: harness.paragraphIdAt(alice, 1), offset: 2 },
      ]);
      harness.apply(bob, [{ op: 'deleteBlock', blockId: harness.paragraphIdAt(bob, 1) }]);
      later();
      moveBlock(alice, 1, 0);
      const expected = ['ef', 'ab', 'Z.'];
      expect(texts(harness.packageOf(alice))).toEqual(expected);
      later();
      harness.apply(alice, [{ op: 'deleteBlock', blockId: harness.paragraphIdAt(alice, 1) }]);
      expect(alice.room.session.undo()).toBe(true);
      expect(texts(harness.packageOf(alice))).toEqual(expected);
      expect(texts(harness.packageOf(bob))).toEqual(expected);
      const carol = await harness.join(bob, 'carol');
      expect(texts(harness.packageOf(carol))).toEqual(expected);
      expect(reopened(harness.packageOf(carol))).toEqual(expected);
    });

    // A peer drags a paragraph split off a paragraph that an undo then unlists: the drag
    // holds, also when an undo lists the paragraph after it again first.
    test('a drag of a paragraph split off a paragraph an undo then unlists', async () => {
      const pair = await harness.pair(
        zipDocument(`${['abcdef', 'Z.'].map(paragraph).join('')}<w:sectPr/>`)
      );
      const { alice, bob } = pair;
      later();
      harness.apply(alice, [
        { op: 'splitParagraph', paragraphId: harness.paragraphIdAt(alice, 0), offset: 2 },
      ]);
      later();
      harness.apply(bob, [
        { op: 'splitParagraph', paragraphId: harness.paragraphIdAt(bob, 1), offset: 2 },
      ]);
      moveBlock(bob, 2, 0);
      expect(texts(harness.packageOf(alice))).toEqual(['ef', 'ab', 'cd', 'Z.']);
      later();
      harness.apply(alice, [{ op: 'deleteBlock', blockId: harness.paragraphIdAt(alice, 1) }]);
      expect(alice.room.session.undo()).toBe(true);
      later();
      expect(alice.room.session.undo()).toBe(true);
      const expected = ['ef', 'abcd', 'Z.'];
      expect(texts(harness.packageOf(alice))).toEqual(expected);
      expect(texts(harness.packageOf(bob))).toEqual(expected);
      const carol = await harness.join(bob, 'carol');
      expect(texts(harness.packageOf(carol))).toEqual(expected);
      expect(reopened(harness.packageOf(carol))).toEqual(expected);
    });

    // A peer drags the paragraph a paste over a selection kept below the pasted text, then
    // splits that text. The undo lists the joined paragraphs again, but the dragged paragraph
    // stays below the text the peer split off, where the drag put it.
    test('a peer drags the first paragraph of a paste, splits the paste, and the paste is undone', async () => {
      const pair = await harness.pair(
        zipDocument(
          `${['abcdefg', 'hijk', 'lmno'].map(paragraph).join('')}${paragraph('Z.')}<w:sectPr/>`
        )
      );
      pair.alice.detach();
      const alice = createDocxEditor({
        container: document.createElement('div'),
        document: pair.alice.room.document,
        author: 'Alice',
        modules: [reviewModule(), collaborationModule({ session: pair.alice.room.session })],
      });
      editors.push(alice);
      const flush = () => pair.alice.room.session.flushPendingJournals();
      const select = (from: readonly [number, number], to: readonly [number, number]) => {
        const ids = alice.surface!.session.paragraphIds();
        const point = ([index, offset]: readonly [number, number]) => ({
          paragraphId: ids[index]!,
          offset,
        });
        alice.surface!.setSelection({ anchor: point(from), head: point(to) });
      };
      const at = (index: number) => harness.paragraphIdAt(pair.bob, index);
      harness.apply(pair.bob, [{ op: 'joinParagraphs', firstId: at(0), secondId: at(1) }]);
      later();
      select([0, 1], [1, 1]);
      expect(alice.exec({ type: 'paste', html: '', text: 'P\nQR\nS' }).ok).toBe(true);
      flush();
      later();
      select([1, 2], [2, 1]);
      expect(alice.exec({ type: 'insertText', text: 'T' }).ok).toBe(true);
      flush();
      harness.apply(pair.bob, [{ op: 'insertText', paragraphId: at(1), offset: 1, text: 'y' }]);
      moveBlock(pair.bob, 0, 1);
      harness.apply(pair.bob, [{ op: 'splitParagraph', paragraphId: at(0), offset: 4 }]);
      for (let undo = 0; undo < 2; undo += 1) {
        alice.exec({ type: 'undo' });
        flush();
      }
      // The drag holds: `ymno` shows above the dragged paragraph. Where `l` shows is the same
      // as before this rule.
      const expected = ['ymno', 'abcdefghijk', 'l', 'Z.'];
      expect(texts(alice.surface!.session.currentPackage())).toEqual(expected);
      expect(texts(harness.packageOf(pair.bob))).toEqual(expected);
      const carol = await harness.join(pair.bob, 'carol');
      expect(texts(harness.packageOf(carol))).toEqual(expected);
      expect(reopened(alice.surface!.session.currentPackage())).toEqual(expected);
    });

    // A peer splits a pasted paragraph at its start: the split moves only text the paste
    // typed, no tail of a joined paragraph, so the undo leaves the peer's paragraph where it
    // is listed.
    for (const grouped of [true, false]) {
      test(`a peer splits pasted text at its start${grouped ? ', paste and Enter in one step' : ''}`, async () => {
        const pair = await harness.pair(
          zipDocument(
            `${['abcd', 'efgh', 'ij', 'klm'].map(paragraph).join('')}${paragraph('Z.')}<w:sectPr/>`
          )
        );
        pair.alice.detach();
        const alice = createDocxEditor({
          container: document.createElement('div'),
          document: pair.alice.room.document,
          author: 'Alice',
          modules: [reviewModule(), collaborationModule({ session: pair.alice.room.session })],
        });
        editors.push(alice);
        const flush = () => pair.alice.room.session.flushPendingJournals();
        const caret = (index: number, offset: number) => {
          const ids = alice.surface!.session.paragraphIds();
          const point = { paragraphId: ids[index]!, offset };
          alice.surface!.setSelection({ anchor: point, head: point });
        };
        const ids = alice.surface!.session.paragraphIds();
        alice.surface!.setSelection({
          anchor: { paragraphId: ids[3]!, offset: 0 },
          head: { paragraphId: ids[4]!, offset: 1 },
        });
        later();
        const group = grouped ? alice.beginHistoryGroup() : undefined;
        const options = group ? { historyGroup: group } : undefined;
        expect(alice.exec({ type: 'paste', html: '', text: 'P\nQ' }, options).ok).toBe(true);
        if (!grouped) later();
        caret(4, 1);
        expect(alice.exec({ type: 'splitParagraph' }, options).ok).toBe(true);
        group?.end();
        flush();
        harness.apply(pair.bob, [
          { op: 'splitParagraph', paragraphId: harness.paragraphIdAt(pair.bob, 4), offset: 0 },
        ]);
        if (!grouped) {
          harness.apply(pair.bob, [
            {
              op: 'insertText',
              paragraphId: harness.paragraphIdAt(pair.bob, 5),
              offset: 0,
              text: 'x',
            },
          ]);
        }
        for (let undo = 0; undo < (grouped ? 1 : 2); undo += 1) {
          alice.exec({ type: 'undo' });
          flush();
        }
        const expected = ['abcd', 'efgh', 'ij', 'klm', grouped ? '' : 'x', 'Z.'];
        expect(texts(alice.surface!.session.currentPackage())).toEqual(expected);
        expect(texts(harness.packageOf(pair.bob))).toEqual(expected);
        const carol = await harness.join(pair.bob, 'carol');
        expect(texts(harness.packageOf(carol))).toEqual(expected);
        expect(reopened(alice.surface!.session.currentPackage())).toEqual(expected);
      });
    }

    // Bob's undo lists "Z." again, and Alice's paste then takes that entry out. The undo of
    // the paste lists "Z." a third time, right after Bob's paragraph "y", which holds a tail
    // of the pasted paragraph's text. "Z." is listed again, not split off "y", so "y" shows
    // after "h", the paragraph whose tail it holds. The undo puts "cdefg" back at the end of
    // the first paragraph (#2371).
    for (const reconnect of [false, true])
      test(`an undo lists a paragraph again after the peer split a pasted paragraph${reconnect ? ', while offline' : ''}`, async () => {
        const pair = await harness.pair(
          zipDocument(`${paragraph('abcdefg')}${paragraph('Z.')}<w:sectPr/>`)
        );
        const mount = (peer: Peer, author: string) => {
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
        const select = (editor: Editor, from: [number, number], to: [number, number]) => {
          const ids = editor.surface!.session.paragraphIds();
          const point = ([index, offset]: [number, number]) => ({
            paragraphId: ids[index]!,
            offset,
          });
          editor.surface!.setSelection({ anchor: point(from), head: point(to) });
        };
        const together = (edits: () => void) => {
          pair.pause();
          edits();
          flush();
          pair.resume();
          flush();
        };
        later();
        together(() => {
          select(alice, [1, 2], [1, 2]);
          expect(alice.exec({ type: 'paste', html: '', text: '\nhi' }).ok).toBe(true);
          select(bob, [0, 3], [1, 1]);
          expect(bob.exec({ type: 'insertText', text: 'w' }).ok).toBe(true);
        });
        later();
        bob.exec({ type: 'undo' });
        flush();
        later();
        together(() => {
          select(alice, [0, 2], [2, 0]);
          expect(alice.exec({ type: 'paste', html: '', text: 'P\nQ\nRS' }).ok).toBe(true);
          select(bob, [2, 2], [2, 1]);
          expect(bob.exec({ type: 'insertText', text: 'y' }).ok).toBe(true);
        });
        later();
        select(bob, [1, 0], [1, 0]);
        const group = bob.beginHistoryGroup();
        bob.exec({ type: 'splitParagraph' }, { historyGroup: group });
        select(bob, [3, 3], [3, 3]);
        bob.exec({ type: 'splitParagraph' }, { historyGroup: group });
        group.end();
        flush();
        expect(texts(alice.surface!.session.currentPackage())).toEqual([
          'abP',
          '',
          'Q',
          'RSh',
          'y',
        ]);
        const edited = texts(alice.surface!.session.currentPackage());
        const expected = ['abcdefg', '', 'Z.', 'h', 'y'];
        const expectBoth = (shown: readonly string[]) => {
          expect(texts(alice.surface!.session.currentPackage())).toEqual([...shown]);
          expect(texts(bob.surface!.session.currentPackage())).toEqual([...shown]);
          expect(reopened(bob.surface!.session.currentPackage())).toEqual([...shown]);
        };
        for (const type of ['undo', 'redo', 'undo'] as const) {
          later();
          if (reconnect) together(() => void alice.exec({ type }));
          else {
            alice.exec({ type });
            flush();
          }
          expectBoth(type === 'undo' ? expected : edited);
        }
        // A replica that joins from the saved room state reads the same order.
        const carol = await harness.join(pair.bob, 'carol');
        expect(texts(harness.packageOf(carol))).toEqual(expected);
        expect(reopened(harness.packageOf(carol))).toEqual(expected);
        expect(reopened(alice.surface!.session.currentPackage())).toEqual(expected);
      });

    // The peer splits while the paste is undone, and the replicas then reconnect.
    for (const case_ of CASES.slice(0, 2)) {
      test(`${case_.name}: a peer splits while the paste is undone`, async () => {
        const bytes = zipDocument(
          `${case_.own.map(paragraph).join('')}${paragraph('Z.')}<w:sectPr/>`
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
        const ids = alice.surface!.session.paragraphIds();
        const point = ([index, offset]: readonly [number, number]) => ({
          paragraphId: ids[index]!,
          offset,
        });
        alice.surface!.setSelection({ anchor: point(case_.from), head: point(case_.to) });
        later();
        expect(alice.exec({ type: 'paste', html: '', text: case_.lines.join('\n') }).ok).toBe(true);
        pair.alice.room.session.flushPendingJournals();
        pair.pause();
        for (const edit of case_.peer)
          harness.apply(pair.bob, [edit((index) => harness.paragraphIdAt(pair.bob, index))]);
        alice.exec({ type: 'undo' });
        pair.alice.room.session.flushPendingJournals();
        pair.resume();
        pair.alice.room.session.flushPendingJournals();
        expect(texts(alice.surface!.session.currentPackage())).toEqual([...case_.undone]);
        expect(texts(harness.packageOf(pair.bob))).toEqual([...case_.undone]);
        expect(reopened(alice.surface!.session.currentPackage())).toEqual([...case_.undone]);
      });
    }
  });
}
