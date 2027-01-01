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

/** A paragraph's XML: each `>` is a tab (`w:tab`, §17.3.3.32), and the rest is text. */
const paragraphXml = (content: string): string =>
  `<w:p>${content
    .split(/(>)/)
    .filter(Boolean)
    .map((part) =>
      part === '>' ? '<w:r><w:tab/></w:r>' : `<w:r><w:t xml:space="preserve">${part}</w:t></w:r>`
    )
    .join('')}</w:p>`;

const linesOf = (pkg: OoxmlPackage): string[] => {
  const lines: string[] = [];
  walk(pkg.parts.get('/word/document.xml')!.root, (node) => {
    if (node.kind === 'textValue') return;
    if (node.localName === 'p') lines.push('');
    else if (node.localName === 't') lines[lines.length - 1] += nodeText(node);
    else if (node.localName === 'tab') lines[lines.length - 1] += '>';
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
