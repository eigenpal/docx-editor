/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/

// One participant types in a paragraph (`w:p`, CT_P, ECMA-376 Part 1 §17.3.1.22), or joins
// another one behind it. At the same time a participant joins that paragraph to the one before
// it and deletes every character (`w:t`, §17.3.3.31) beside the new text. The text shows where
// the deleted characters stood.

import { afterEach, describe, expect, setSystemTime, test } from 'bun:test';
import * as Y from 'yjs';
import {
  readOoxmlPackage,
  writeOoxmlPackage,
  type OoxmlElement,
  type OoxmlPackage,
  type TreeDocOp,
} from '@docx-editor.dev/core/store';
import {
  BODY,
  createPeerHarness,
  nodeText,
  walk,
  zipDocument,
  type Peer,
} from './document-peer-support.ts';
import { RELEASE_2_47_0_JOINED_TEXT_GZIP_BASE64 } from './fixtures/release-2.47.0-joined-text.ts';

const cleanups: (() => void)[] = [];
afterEach(() => {
  cleanups.splice(0).forEach((cleanup) => cleanup());
  setSystemTime();
});

let now = 1_800_000_000_000;
/** Move past the shared undo manager's capture window, so the next edit is its own step. */
function later(): void {
  now += 2_000;
  setSystemTime(new Date(now));
}

const ORDERS = [
  { label: 'alice has the lower client ID', ids: { alice: 10, bob: 20, carol: 30, dave: 40 } },
  { label: 'alice has the higher client ID', ids: { alice: 20, bob: 10, carol: 30, dave: 40 } },
] as const;

const DRAWING = 'http://schemas.openxmlformats.org/drawingml/2006';
/** An inline picture (`w:drawing`, CT_Drawing, §17.3.3.9). */
const PICTURE = `<w:drawing xmlns:wp="${DRAWING}/wordprocessingDrawing" xmlns:a="${DRAWING}/main" xmlns:pic="${DRAWING}/picture"><wp:inline><wp:extent cx="381000" cy="1143000"/><wp:docPr id="1" name="P"/><wp:cNvGraphicFramePr/><a:graphic><a:graphicData uri="${DRAWING}/picture"><pic:pic><pic:nvPicPr><pic:cNvPr id="1" name="P"/><pic:cNvPicPr/></pic:nvPicPr><pic:blipFill><a:blip r:embed="rId1"/><a:stretch><a:fillRect/></a:stretch></pic:blipFill><pic:spPr><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></pic:spPr></pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing>`;

/** A paragraph's XML: `>` is a tab (`w:tab`, §17.3.3.32), `*` a picture, and the rest text. */
const paragraphXml = (content: string): string =>
  `<w:p>${content
    .split(/([>*])/)
    .filter(Boolean)
    .map((part) =>
      part === '>'
        ? '<w:r><w:tab/></w:r>'
        : part === '*'
          ? `<w:r>${PICTURE}</w:r>`
          : `<w:r><w:t xml:space="preserve">${part}</w:t></w:r>`
    )
    .join('')}</w:p>`;

const linesOf = (pkg: OoxmlPackage): string[] => {
  const lines: string[] = [];
  walk(pkg.parts.get('/word/document.xml')!.root, (node) => {
    if (node.kind === 'textValue') return;
    if (node.localName === 'p') lines.push('');
    else if (node.localName === 't') lines[lines.length - 1] += nodeText(node);
    else if (node.localName === 'tab') lines[lines.length - 1] += '>';
    else if (node.localName === 'drawing') lines[lines.length - 1] += '*';
  });
  return lines;
};

async function openRoom(ids: Readonly<Record<string, number>>, ...paragraphs: string[]) {
  const harness = createPeerHarness('joined-text-beside-deleted', { offlineEditing: true }, ids);
  cleanups.push(harness.cleanup);
  const pair = await harness.pair(
    zipDocument(`${paragraphs.map(paragraphXml).join('')}<w:sectPr/>`)
  );
  const paragraph = (peer: Peer, index: number): string => {
    const found: OoxmlElement[] = [];
    walk(harness.packageOf(peer).parts.get('/word/document.xml')!.root, (node) => {
      if (node.kind !== 'textValue' && node.localName === 'p') found.push(node);
    });
    return found[index]!.id;
  };
  const apply = (peer: Peer, op: TreeDocOp): void => {
    later();
    harness.apply(peer, [op], BODY);
  };
  const expectLines = (lines: readonly string[], ...others: Peer[]): void => {
    for (const peer of [pair.alice, pair.bob, ...others]) {
      expect(peer.room.session.status()).toBe('ready');
      harness.expectConverged(pair.alice, peer);
      expect(linesOf(harness.packageOf(peer))).toEqual([...lines]);
      const reopened = readOoxmlPackage(writeOoxmlPackage(harness.packageOf(peer)));
      if (!reopened.ok) throw new Error(reopened.reason);
      expect(linesOf(reopened.package)).toEqual([...lines]);
    }
  };
  return {
    ...pair,
    harness,
    expectLines,
    type: (peer: Peer, index: number, offset: number, text: string) =>
      apply(peer, { op: 'insertText', paragraphId: paragraph(peer, index), offset, text }),
    tab: (peer: Peer, index: number, offset: number) =>
      apply(peer, { op: 'insertTab', paragraphId: paragraph(peer, index), offset }),
    remove: (peer: Peer, index: number, start: number, end: number) =>
      apply(peer, { op: 'deleteText', paragraphId: paragraph(peer, index), start, end }),
    removeParagraph: (peer: Peer, index: number) =>
      apply(peer, { op: 'deleteBlock', blockId: paragraph(peer, index) }),
    split: (peer: Peer, index: number, offset: number) =>
      apply(peer, { op: 'splitParagraph', paragraphId: paragraph(peer, index), offset }),
    join: (peer: Peer, index: number) =>
      apply(peer, {
        op: 'joinParagraphs',
        firstId: paragraph(peer, index),
        secondId: paragraph(peer, index + 1),
      }),
    /** Type over a selection from `start` of one paragraph to `end` of the next one. */
    typeOver: (peer: Peer, index: number, start: number, end: number, text: string) => {
      later();
      const firstId = paragraph(peer, index);
      const secondId = paragraph(peer, index + 1);
      const length = linesOf(harness.packageOf(peer))[index]!.length;
      harness.apply(
        peer,
        [
          ...(start < length
            ? [{ op: 'deleteText' as const, paragraphId: firstId, start, end: length }]
            : []),
          ...(end > 0 ? [{ op: 'deleteText' as const, paragraphId: secondId, start: 0, end }] : []),
          { op: 'joinParagraphs', firstId, secondId },
          ...(text
            ? [{ op: 'insertText' as const, paragraphId: firstId, offset: start, text }]
            : []),
        ],
        BODY
      );
    },
    undo: (peer: Peer) => {
      later();
      expect(peer.room.session.undo()).toBe(true);
    },
    redo: (peer: Peer) => {
      later();
      expect(peer.room.session.redo()).toBe(true);
    },
  };
}
type Room = Awaited<ReturnType<typeof openRoom>>;

/** Concurrent edits of both participants, and what everyone sees after them. */
const CASES: readonly {
  readonly name: string;
  readonly paragraphs: readonly string[];
  readonly edit: (room: Room) => void;
  readonly lines: readonly string[];
}[] = [
  {
    name: 'typed text stays when the letter beside it is deleted after a join',
    paragraphs: ['One', 'x', 'end'],
    edit: ({ alice, bob, type, join, remove }) => {
      type(alice, 1, 1, 'Q');
      join(bob, 0);
      remove(bob, 0, 3, 4);
    },
    lines: ['OneQ', 'end'],
  },
  {
    name: 'text typed in front of the deleted letter stays',
    paragraphs: ['One', 'x', 'end'],
    edit: ({ alice, bob, type, join, remove }) => {
      type(alice, 1, 0, 'Q');
      join(bob, 0);
      remove(bob, 0, 3, 4);
    },
    lines: ['OneQ', 'end'],
  },
  {
    name: 'typed text stays when the whole joined paragraph is deleted as text',
    paragraphs: ['One', 'x', 'end'],
    edit: ({ alice, bob, type, join, remove }) => {
      type(alice, 1, 1, 'Q');
      join(bob, 0);
      remove(bob, 0, 0, 4);
    },
    lines: ['Q', 'end'],
  },
  {
    name: 'typed text stays when the joined letter is split off and deleted',
    paragraphs: ['One', 'x', 'end'],
    edit: ({ alice, bob, type, join, remove, split }) => {
      type(alice, 1, 1, 'Q');
      join(bob, 0);
      split(bob, 0, 3);
      remove(bob, 1, 0, 1);
    },
    lines: ['OneQ', '', 'end'],
  },
  {
    name: 'typed text goes behind a tab in front of the deleted letter',
    paragraphs: ['One>', 'x', 'end'],
    edit: ({ alice, bob, type, join, remove }) => {
      type(alice, 1, 1, 'Q');
      join(bob, 0);
      remove(bob, 0, 4, 5);
    },
    lines: ['One>Q', 'end'],
  },
  {
    name: 'typed text follows two joins',
    paragraphs: ['ab', 'cd', 'x', 'end'],
    edit: ({ alice, bob, type, join, remove }) => {
      type(alice, 2, 1, 'Q');
      join(bob, 1);
      remove(bob, 1, 2, 3);
      join(bob, 0);
    },
    lines: ['abcdQ', 'end'],
  },
  {
    name: 'a paragraph joined to an emptied one stays',
    paragraphs: ['abcd', 'efgh', 'ijkl', 'mnop'],
    edit: ({ alice, bob, join, remove }) => {
      remove(alice, 2, 0, 4);
      join(alice, 2);
      join(alice, 0);
      join(bob, 1);
    },
    lines: ['abcdefghmnop'],
  },
  {
    name: 'a paragraph joined to an emptied one stays after a join in front of it',
    paragraphs: ['ab', 'cd', 'ef', 'gh'],
    edit: ({ alice, bob, join, remove }) => {
      join(alice, 0);
      remove(alice, 1, 0, 2);
      join(alice, 1);
      join(bob, 1);
    },
    lines: ['abcdgh'],
  },
  {
    name: 'text typed in a deleted paragraph is deleted with it',
    paragraphs: ['One', 'x', 'end'],
    edit: ({ alice, bob, type, removeParagraph }) => {
      type(alice, 1, 1, 'Q');
      removeParagraph(bob, 1);
    },
    lines: ['One', 'end'],
  },
  {
    name: 'the rest of a paragraph joined to a moved one stays when its first letters are deleted',
    paragraphs: ['ab', 'ij', 'lmo', 'end'],
    edit: ({ alice, bob, join, remove }) => {
      join(alice, 1);
      join(bob, 0);
      remove(bob, 1, 0, 2);
    },
    lines: ['abijo', 'end'],
  },
  {
    name: 'letters deleted before the join stay deleted',
    paragraphs: ['ab', 'ij', 'lmo', 'end'],
    edit: ({ alice, bob, join, remove }) => {
      join(alice, 1);
      remove(bob, 2, 0, 2);
      join(bob, 0);
    },
    lines: ['abijo', 'end'],
  },
  {
    name: 'text typed in place of a deleted letter stays when its paragraph is joined on both sides',
    paragraphs: ['abc', 'f', 'gh', 'end'],
    edit: ({ alice, bob, type, join, remove }) => {
      join(alice, 0);
      remove(bob, 1, 0, 1);
      type(bob, 1, 0, 'A');
      join(bob, 1);
    },
    lines: ['abcAgh', 'end'],
  },
  {
    name: 'text typed in place of a deleted letter stays when its paragraph is joined',
    paragraphs: ['ab', 'c', 'fg', 'end'],
    edit: ({ alice, bob, type, join, remove }) => {
      join(alice, 0);
      remove(bob, 1, 0, 1);
      type(bob, 1, 0, 'C');
    },
    lines: ['abC', 'fg', 'end'],
  },
  {
    name: 'text typed in an emptied paragraph stays when its paragraph is joined',
    paragraphs: ['ab', 'hi', 'jk', 'end'],
    edit: ({ alice, bob, type, join, remove }) => {
      remove(alice, 1, 0, 2);
      type(alice, 1, 0, 'A');
      join(bob, 0);
    },
    lines: ['abA', 'jk', 'end'],
  },
  {
    name: 'text typed in the empty half of a split stays when the paragraph is joined',
    paragraphs: ['a', 'bc', 'ij', 'end'],
    edit: ({ alice, bob, type, join, split }) => {
      split(alice, 1, 0);
      type(alice, 1, 0, 'A');
      join(bob, 0);
    },
    lines: ['aA', 'bc', 'ij', 'end'],
  },
  {
    name: 'text typed in the empty half of a split follows two joins',
    paragraphs: ['ab', 'ij', 'mo', 'end'],
    edit: ({ alice, bob, type, join, split }) => {
      join(alice, 1);
      join(alice, 0);
      split(bob, 2, 0);
      type(bob, 2, 0, 'B');
    },
    lines: ['abijB', 'mo', 'end'],
  },
  {
    name: 'text typed in place of a deleted word is deleted with its paragraph',
    paragraphs: ['One', 'xy', 'end'],
    edit: ({ alice, bob, type, remove, removeParagraph }) => {
      remove(alice, 1, 0, 2);
      type(alice, 1, 0, 'Q');
      removeParagraph(bob, 1);
    },
    lines: ['One', 'end'],
  },
];

for (const { label, ids } of ORDERS) {
  describe(`text beside deleted joined characters: ${label}`, () => {
    for (const { name, paragraphs, edit, lines } of CASES) {
      test(name, async () => {
        const room = await openRoom(ids, ...paragraphs);
        room.pause();
        edit(room);
        room.resume();
        room.expectLines(lines, await room.harness.join(room.bob, 'carol'));
        // The next edit writes the paragraph again.
        room.type(room.bob, 0, 0, 'y');
        const [first, ...rest] = lines;
        room.expectLines([`y${first}`, ...rest], await room.harness.join(room.alice, 'dave'));
      });
    }

    test('undo of the typing, the deletion, and the join', async () => {
      const room = await openRoom(ids, 'One', 'x', 'end');
      const { alice, bob, type, join, remove, undo, redo, expectLines } = room;
      room.pause();
      type(alice, 1, 1, 'Q');
      join(bob, 0);
      remove(bob, 0, 3, 4);
      room.resume();
      expectLines(['OneQ', 'end']);
      undo(bob);
      expectLines(['OnexQ', 'end']);
      redo(bob);
      expectLines(['OneQ', 'end']);
      undo(alice);
      expectLines(['One', 'end']);
      redo(alice);
      expectLines(['OneQ', 'end']);
      undo(bob);
      undo(bob);
      expectLines(['One', 'xQ', 'end'], await room.harness.join(bob, 'carol'));
    });

    test('text typed behind a deleted word stays when split paragraphs are joined', async () => {
      const room = await openRoom(ids, 'One two six', 'end');
      const { alice, bob, type, join, remove, split, expectLines } = room;
      split(alice, 0, 4);
      room.pause();
      type(bob, 1, 3, 'Cat');
      remove(bob, 1, 0, 3);
      join(alice, 0);
      room.resume();
      expectLines(['One Cat six', 'end'], await room.harness.join(bob, 'carol'));
    });

    test('a split-off paragraph goes back with its text, or is deleted with it', async () => {
      for (const deleted of [false, true]) {
        const room = await openRoom(ids, 'One', 'xy', 'end');
        const { alice, bob, type, join, remove, split, removeParagraph, expectLines } = room;
        join(alice, 0);
        split(bob, 0, 3);
        expectLines(['One', 'xy', 'end']);
        room.pause();
        remove(bob, 1, 0, 2);
        type(bob, 1, 0, 'Q');
        if (deleted) removeParagraph(alice, 1);
        else join(alice, 0);
        room.resume();
        expectLines([deleted ? 'One' : 'OneQ', 'end'], await room.harness.join(bob, 'carol'));
      }
    });

    test('an emptied paragraph that both see, then two joins', async () => {
      const room = await openRoom(ids, 'ab', 'cd', 'ef', 'gh');
      const { alice, bob, join, remove, undo, redo, expectLines } = room;
      remove(alice, 2, 0, 2);
      room.pause();
      join(alice, 2);
      join(alice, 0);
      join(bob, 1);
      room.resume();
      expectLines(['abcdgh'], await room.harness.join(bob, 'carol'));
      undo(alice);
      redo(alice);
      expectLines(['abcdgh']);
    });
  });
}

/** Send every edit to everyone. Twice: a participant can write a repair when it receives one. */
function exchange(peers: readonly Peer[]): void {
  for (let round = 0; round < 2; round += 1)
    for (const from of peers)
      for (const to of peers) {
        if (from === to) continue;
        const missing = Y.encodeStateAsUpdate(from.ydoc, Y.encodeStateVector(to.ydoc));
        Y.applyUpdate(to.ydoc, missing, 'relay');
      }
}

/** Every order of three client IDs: readers use them to order concurrent edits. */
const THREE_ORDERS = [
  { alice: 10, bob: 20, carol: 30 },
  { alice: 10, bob: 30, carol: 20 },
  { alice: 20, bob: 10, carol: 30 },
  { alice: 20, bob: 30, carol: 10 },
  { alice: 30, bob: 10, carol: 20 },
  { alice: 30, bob: 20, carol: 10 },
];

type Step = (room: Room, carol: Peer) => void;

/** The same for three participants. `lines` are the results that an order of IDs can give. */
const THREE: readonly {
  readonly name: string;
  readonly paragraphs: readonly string[];
  readonly edit: (room: Room, carol: Peer) => void;
  /** One step, or several that everyone gets one by one. */
  readonly then?: Step | readonly Step[];
  readonly lines: readonly (readonly string[])[];
}[] = [
  {
    name: 'a split and a join beside a paragraph that one participant deletes and returns',
    paragraphs: ['abc', 'de', 'f', 'end'],
    edit: ({ alice, bob, join, remove, removeParagraph, split, undo }, carol) => {
      remove(alice, 1, 0, 2);
      join(alice, 1);
      removeParagraph(bob, 2);
      undo(bob);
      split(carol, 0, 1);
      join(carol, 1);
    },
    lines: [['a', 'bcf', 'end']],
  },
  {
    name: 'the same beside an emptied paragraph',
    paragraphs: ['abc', 'de', 'f', 'end'],
    edit: ({ alice, bob, join, remove, removeParagraph, split, undo }, carol) => {
      remove(alice, 1, 0, 2);
      join(alice, 1);
      remove(alice, 0, 0, 3);
      removeParagraph(bob, 2);
      undo(bob);
      join(bob, 0);
      split(carol, 0, 1);
      join(carol, 1);
      removeParagraph(carol, 0);
    },
    lines: [['f', 'end']],
  },
  {
    name: 'words behind a selection that a participant types over',
    paragraphs: ['One', 'Two words here', 'end'],
    edit: ({ alice, bob, type, join, remove, split, removeParagraph }, carol) => {
      remove(alice, 1, 0, 1);
      join(alice, 0);
      type(alice, 0, 3, 'X');
      join(bob, 0);
      split(carol, 1, 9);
      removeParagraph(carol, 0);
    },
    lines: [['wo words here', 'end']],
  },
  {
    name: 'letters behind a selection that a participant types over',
    paragraphs: ['a', 'bcd', 'ef', 'end'],
    edit: ({ alice, bob, type, join, remove, split, removeParagraph }, carol) => {
      remove(alice, 1, 0, 1);
      join(alice, 0);
      type(alice, 0, 1, 'A');
      join(bob, 0);
      split(carol, 1, 2);
      removeParagraph(carol, 0);
    },
    lines: [['cd', 'ef', 'end']],
  },
  {
    name: 'typed text beside a joined letter',
    paragraphs: ['ab', 'cd', 'efg', 'hij', 'end'],
    edit: ({ alice, bob, type, join, split, removeParagraph }, carol) => {
      type(alice, 2, 0, 'A');
      join(alice, 1);
      type(bob, 1, 2, 'D');
      join(bob, 1);
      split(bob, 1, 4);
      removeParagraph(carol, 1);
    },
    lines: [
      ['ab', 'Aefg', 'hij', 'end'],
      ['ab', 'eAfg', 'hij', 'end'],
    ],
  },
  {
    name: 'a deletion of typed text that the next key press writes again',
    paragraphs: ['a', 'b', 'c', 'end'],
    edit: ({ alice, bob, type, join, remove }) => {
      join(alice, 0);
      remove(alice, 0, 0, 2);
      join(alice, 0);
      remove(alice, 0, 0, 1);
      type(alice, 0, 0, 'B');
      type(bob, 1, 1, 'D');
    },
    then: ({ alice, bob, type, remove }) => {
      type(alice, 0, 2, 'E');
      remove(bob, 0, 0, 2);
    },
    lines: [['E', 'end']],
  },
  {
    name: 'a typed letter that only its own deleted paragraph leads to',
    paragraphs: ['One', 'Two', 'Three words', 'end'],
    edit: ({ alice, join, typeOver }, carol) => {
      join(alice, 0);
      typeOver(alice, 1, 5, 0, 'D');
      typeOver(carol, 1, 3, 11, '');
      join(carol, 1);
    },
    lines: [['OneTwoDend']],
  },
  {
    name: 'a letter typed by a participant who joins no other paragraph',
    paragraphs: ['One', 'Two', 'Three words', 'end'],
    edit: ({ bob, alice, join, remove, typeOver }, carol) => {
      join(alice, 0);
      typeOver(bob, 2, 5, 0, 'D');
      join(carol, 1);
      remove(carol, 1, 3, 14);
      join(carol, 1);
    },
    lines: [['OneTwoDend']],
  },
  ...[
    {
      name: 'two participants type at the start of text that both show in another order',
      then: ({ alice, type }: Room, carol: Peer) => {
        type(alice, 0, 0, 'E');
        type(carol, 0, 0, 'G');
      },
      lines: [['EGWorldHello'], ['GEWorldHello']],
    },
    {
      name: 'one participant types behind text that another one deletes',
      then: ({ alice, bob, type, remove }: Room) => {
        type(alice, 0, 10, 'E');
        remove(bob, 0, 0, 10);
      },
      lines: [['E']],
    },
  ].map((end) => ({
    ...end,
    paragraphs: ['One', 'Two', 'Three', 'Four'],
    edit: ({ alice, bob, type, remove, join, removeParagraph, typeOver }: Room, carol: Peer) => {
      type(alice, 0, 1, 'Hello');
      remove(bob, 0, 0, 3);
      join(bob, 1);
      join(bob, 0);
      typeOver(carol, 2, 0, 4, 'World');
      removeParagraph(carol, 1);
    },
  })),
  {
    name: 'one participant types in front of text that another one deletes',
    paragraphs: ['a', 'bcd', 'ef', 'end'],
    edit: ({ alice, bob, type, join, remove }, carol) => {
      join(alice, 0);
      remove(alice, 0, 0, 4);
      join(alice, 0);
      type(bob, 0, 1, 'A');
      type(bob, 1, 2, 'D');
      remove(carol, 2, 0, 2);
    },
    then: ({ alice, bob, type, remove }) => {
      type(alice, 0, 0, 'Z');
      remove(bob, 0, 0, 2);
    },
    lines: [['Z', 'end']],
  },
  {
    name: 'an undo and a redo keep typing behind text that waits in front of a word',
    paragraphs: ['One', 'Two', 'Three', 'Four'],
    edit: ({ alice, bob, type, remove, join, removeParagraph, typeOver }, carol) => {
      type(alice, 0, 1, 'Hello');
      remove(bob, 0, 0, 3);
      join(bob, 1);
      join(bob, 0);
      typeOver(carol, 2, 0, 4, 'World');
      removeParagraph(carol, 1);
    },
    then: ({ alice, type, undo, redo }) => {
      type(alice, 0, 10, 'Q');
      undo(alice);
      redo(alice);
    },
    lines: [['WorldHelloQ']],
  },
  {
    name: 'an undo and a redo keep typing in front of text from three paragraphs',
    paragraphs: ['a', 'bcd', 'ef', 'end'],
    edit: ({ alice, bob, type, join, remove }) => {
      join(alice, 0);
      remove(alice, 0, 0, 4);
      join(alice, 0);
      type(bob, 0, 1, 'A');
      type(bob, 1, 2, 'D');
    },
    then: ({ alice, type, undo, redo }) => {
      type(alice, 0, 0, 'Z');
      undo(alice);
      redo(alice);
    },
    // The order of the two concurrent letters follows the client IDs.
    lines: [
      ['ZDAef', 'end'],
      ['ZADef', 'end'],
    ],
  },
  ...['>', '*'].map((node) => ({
    name: `text keeps its place beside a deleted paragraph that had a ${node === '>' ? 'tab' : 'picture'}`,
    paragraphs: ['abc', 'def', `gh${node}ijk`, 'lmno', 'end'],
    edit: ({ alice, bob, type, remove, join, removeParagraph, typeOver }: Room, carol: Peer) => {
      type(alice, 0, 1, 'HIJ');
      remove(bob, 0, 0, 3);
      join(bob, 1);
      join(bob, 0);
      typeOver(carol, 2, 0, 4, 'WXY');
      removeParagraph(carol, 1);
    },
    then: ({ alice, bob, type }: Room) => {
      type(alice, 0, 0, 'Q');
      type(bob, 0, 6, 'R');
    },
    lines: [['QWXYHIJR', 'end']],
  })),
  ...[false, true].map((edited) => ({
    name: `text typed in front of a letter that two deleted paragraphs moved${edited ? ', after a key press' : ''}`,
    paragraphs: ['b', 'd', 'fg', 'end'],
    edit: ({ alice, bob, type, join, typeOver }: Room) => {
      typeOver(alice, 1, 0, 1, 'A');
      type(bob, 2, 0, 'B');
      join(bob, 0);
    },
    ...(edited ? { then: ({ bob, type }: Room) => type(bob, 0, 0, 'Z') } : {}),
    lines: [[edited ? 'ZbABg' : 'bABg', 'end']],
  })),
  {
    name: 'text typed on both sides of a tab of a deleted paragraph keeps its order',
    paragraphs: ['d', 'g', '>hij', 'end'],
    edit: ({ alice, bob, type, join, removeParagraph }, carol) => {
      join(alice, 1);
      removeParagraph(alice, 1);
      type(bob, 2, 0, 'G');
      type(bob, 2, 5, 'K');
      join(carol, 0);
      join(carol, 0);
    },
    then: ({ alice, type }) => type(alice, 0, 0, 'Z'),
    lines: [['ZdGK', 'end']],
  },
  {
    name: 'text typed behind joined words stays there when a later split is undone',
    paragraphs: ['', 'One', 'Two', 'end'],
    edit: ({ alice, bob, type, join, remove }, carol) => {
      join(alice, 1);
      type(bob, 1, 0, 'Red');
      join(bob, 0);
      type(bob, 0, 3, 'Blue');
      join(carol, 0);
      remove(carol, 0, 0, 3);
    },
    then: [
      ({ bob, type }) => type(bob, 0, 10, 'Q'),
      ({ alice, split }) => split(alice, 0, 2),
      ({ alice, undo }) => undo(alice),
    ],
    lines: [['TwoRedBlueQ', 'end']],
  },
  ...[2, 4].map((offset) => ({
    name: `words typed beside deleted ones keep their order when a split at ${offset} is undone`,
    paragraphs: ['', 'Two', 'Three', 'Four', 'end'],
    edit: ({ alice, bob, type, join, remove, typeOver }: Room, carol: Peer) => {
      type(alice, 2, 2, 'Red');
      type(bob, 1, 1, 'Blue');
      typeOver(carol, 2, 1, 0, '');
      join(carol, 1);
      remove(carol, 1, 0, 8);
    },
    then: [
      ({ split }: Room, carol: Peer) => split(carol, 1, offset),
      ({ undo }: Room, carol: Peer) => undo(carol),
    ],
    lines: [['', 'BlueRed', 'end']],
  })),
  {
    name: 'words typed beside deleted ones keep their order when a deletion is undone',
    paragraphs: ['Two', 'Three', 'end'],
    edit: ({ alice, bob, type, join, remove }, carol) => {
      type(alice, 1, 2, 'Red');
      type(bob, 0, 1, 'Blue');
      join(carol, 0);
      remove(carol, 0, 0, 8);
    },
    then: [({ bob, remove }) => remove(bob, 0, 2, 4), ({ bob, undo }) => undo(bob)],
    lines: [['BlueRed', 'end']],
  },
  {
    name: 'text typed after an undo beside a deleted paragraph stays in front of the tab',
    paragraphs: ['One', 'Two', 'Three', 'end'],
    edit: ({ alice, bob, join, removeParagraph, tab }, carol) => {
      join(alice, 0);
      removeParagraph(bob, 1);
      tab(carol, 1, 1);
    },
    then: [
      ({ alice, type }) => type(alice, 0, 1, 'Q'),
      ({ alice, undo }) => undo(alice),
      ({ bob, type }) => type(bob, 0, 0, 'Z'),
    ],
    lines: [['ZOne>', 'Three', 'end']],
  },
  {
    name: 'a tab typed in joined text leaves the words in front of a picture there',
    paragraphs: ['abc', '*', 'gh', 'end'],
    edit: ({ alice, bob, type, join, remove, tab, typeOver }, carol) => {
      type(alice, 1, 0, 'A');
      type(alice, 0, 2, 'BCD');
      tab(alice, 2, 2);
      join(alice, 1);
      typeOver(bob, 0, 1, 0, '');
      remove(bob, 1, 0, 2);
      join(bob, 0);
      type(carol, 0, 1, 'E');
      type(carol, 1, 0, 'FGH');
      remove(carol, 2, 0, 2);
    },
    then: (room, carol) => room.tab(carol, 0, 9),
    // The order of the concurrent words follows the client IDs.
    lines: [
      ['aAFGH*>EB>CD', 'end'],
      ['aEFGHA*>B>CD', 'end'],
      ['aEAFGH*>B>CD', 'end'],
      ['aFGHA*>EB>CD', 'end'],
    ],
  },
  ...[
    { what: 'picture', mark: '*' },
    { what: 'tab', mark: '>' },
  ].flatMap(({ what, mark }) => [
    {
      name: `a ${what} deleted after two people joined its paragraph is gone`,
      paragraphs: ['ab', 'cd', `${mark}ef`, 'end'],
      edit: ({ alice, join }: Room, carol: Peer) => {
        join(alice, 1);
        join(carol, 0);
        join(carol, 0);
      },
      then: ({ remove }: Room, carol: Peer) => remove(carol, 0, 3, 6),
      lines: [['abcf', 'end']],
    },
    {
      name: `the undo of that deletion returns the ${what}`,
      paragraphs: ['ab', 'cd', `${mark}ef`, 'end'],
      edit: ({ alice, join }: Room, carol: Peer) => {
        join(alice, 1);
        join(carol, 0);
        join(carol, 0);
      },
      then: [
        ({ remove }: Room, carol: Peer) => remove(carol, 0, 3, 6),
        ({ undo }: Room, carol: Peer) => undo(carol),
      ],
      lines: [[`abcd${mark}ef`, 'end']],
    },
  ]),
  {
    name: 'a letter typed in a paragraph whose split is undone stays there when another person types',
    paragraphs: ['a', 'bcd', 'end'],
    edit: ({ alice, bob, type, join, remove }, carol) => {
      type(alice, 0, 0, 'B');
      remove(bob, 0, 0, 1);
      join(bob, 0);
      type(carol, 0, 0, 'C');
    },
    then: [
      ({ split }, carol) => split(carol, 0, 0),
      ({ bob, type }) => type(bob, 1, 1, 'E'),
      ({ undo }, carol) => undo(carol),
      ({ alice, type }) => type(alice, 0, 4, 'Z'),
    ],
    // The order of the concurrent letters follows the client IDs.
    lines: [
      ['BECbZcd', 'end'],
      ['CEBbZcd', 'end'],
    ],
  },
];

describe('text beside deleted joined characters: three participants', () => {
  for (const { name, paragraphs, edit, then, lines } of THREE) {
    for (const ids of THREE_ORDERS) {
      test(`${name}: client IDs ${Object.values(ids).join(', ')}`, async () => {
        const room = await openRoom({ ...ids, dave: 40 }, ...paragraphs);
        const { alice, bob, harness } = room;
        const carol = await harness.joinDetached(alice, 'carol');
        const peers = [alice, bob, carol];
        room.pause();
        edit(room, carol);
        exchange(peers);
        for (const step of then ? [then].flat() : []) {
          step(room, carol);
          exchange(peers);
        }
        const shown = linesOf(harness.packageOf(alice));
        expect(lines).toContainEqual(shown);
        room.expectLines(shown, carol, await harness.join(bob, 'dave'));
      });
    }
  }
});

/** A repeatable random number below `limit`. */
function randomFrom(seed: number): (limit: number) => number {
  let state = seed;
  return (limit) => {
    state = (Math.imul(state, 1_103_515_245) + 12_345) >>> 0;
    return Math.floor((state / 2 ** 32) * limit);
  };
}

describe('two participants type after everyone got the joins and deletions', () => {
  // Every typed letter is unique, so a letter that shows twice is a copy written as new text.
  // In the last three seeds, one key press alone once wrote shown letters a second time.
  const seeds = [...Array.from({ length: 60 }, (_, index) => index + 1), 221, 1005, 2391];
  for (const seed of seeds) {
    test(`no letter shows twice: seed ${seed}`, async () => {
      const random = randomFrom(seed);
      const ids = THREE_ORDERS[seed % THREE_ORDERS.length]!;
      const room = await openRoom({ ...ids, dave: 40 }, 'abc', 'de', 'fgh', 'ij');
      const { alice, bob, harness } = room;
      const carol = await harness.joinDetached(alice, 'carol');
      const peers = [alice, bob, carol];
      room.pause();
      let letter = 0x400;
      const word = (length: number): string =>
        String.fromCharCode(...Array.from({ length }, () => letter++));
      const lines = (peer: Peer): string[] => linesOf(harness.packageOf(peer));
      const type = (peer: Peer): void => {
        const index = random(lines(peer).length);
        const offset = random(2) * random(lines(peer)[index]!.length + 1);
        room.type(peer, index, offset, word(1 + random(4)));
      };
      const joinOrDelete = (peer: Peer): void => {
        const shown = lines(peer);
        const index = random(shown.length);
        const { length } = shown[index]!;
        if (random(2) === 0 && length > 0) {
          const start = random(length);
          room.remove(peer, index, start, start + 1 + random(length - start));
        } else if (index + 1 < shown.length) room.join(peer, index);
      };
      for (let round = 0; round < 3; round += 1) {
        for (const peer of peers) {
          if (random(2) === 0) type(peer);
          if (round < 2) for (let count = random(3); count >= 0; count -= 1) joinOrDelete(peer);
        }
        type(peers[round]!);
        type(peers[(round + 1) % 3]!);
        exchange(peers);
        const shown = [...lines(alice).join('')];
        expect(shown.filter((char, at) => shown.indexOf(char) !== at)).toEqual([]);
      }
      room.expectLines(lines(alice), carol, await harness.join(bob, 'dave'));
    });
  }
});

describe('a room that participants on release 2.47.0 wrote', () => {
  test('every letter shows, and a letter typed first stays first', async () => {
    const harness = createPeerHarness('released-joined-text', { offlineEditing: true });
    cleanups.push(harness.cleanup);
    const saved = new Y.Doc();
    const bytes = Buffer.from(RELEASE_2_47_0_JOINED_TEXT_GZIP_BASE64, 'base64');
    Y.applyUpdate(saved, Bun.gunzipSync(new Uint8Array(bytes)));
    const host = { ydoc: saved } as Peer;
    const readers = [
      await harness.joinDetached(host, 'dave'),
      await harness.joinDetached(host, 'erin'),
    ];
    const lines = () => readers.map((peer) => linesOf(harness.packageOf(peer)));
    expect(lines()).toEqual([
      ['QHelloWorld', 'Three'],
      ['QHelloWorld', 'Three'],
    ]);

    // An edit here keeps the letters that the released participants wrote.
    const first: OoxmlElement[] = [];
    walk(harness.packageOf(readers[0]!).parts.get('/word/document.xml')!.root, (node) => {
      if (node.kind !== 'textValue' && node.localName === 'p') first.push(node);
    });
    const insert = { op: 'insertText', paragraphId: first[0]!.id, offset: 6, text: ' ' } as const;
    harness.apply(readers[0]!, [insert], BODY);
    Y.applyUpdate(readers[1]!.ydoc, Y.encodeStateAsUpdate(readers[0]!.ydoc), 'relay');
    expect(lines()).toEqual([
      ['QHello World', 'Three'],
      ['QHello World', 'Three'],
    ]);
    saved.destroy();
  });
});
