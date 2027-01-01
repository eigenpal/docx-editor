/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/

// A paragraph (`w:p`, CT_P, ECMA-376 Part 1 §17.3.1.22) holds only a tab (`w:tab`, §17.3.3.32),
// a break (`w:br`, CT_Br, §17.3.3.1), or a picture (`w:drawing`, CT_Drawing, §17.3.3.9). One
// participant types in it while another joins it to the paragraph before it. No character
// stands beside the typed text, so it shows beside the node the join moved.

import { afterEach, describe, expect, setSystemTime, spyOn, test } from 'bun:test';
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
import { TextMarks } from '../document/paragraph-text-marks.ts';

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
  { label: 'alice has the lower client ID', ids: { alice: 10, bob: 20, carol: 30 } },
  { label: 'alice has the higher client ID', ids: { alice: 20, bob: 10, carol: 30 } },
] as const;

const text = (value: string) => `<w:r><w:t>${value}</w:t></w:r>`;
const DRAWINGML = 'http://schemas.openxmlformats.org/drawingml/2006';
const OFFICE = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const PICTURE =
  `<w:drawing xmlns:wp="${DRAWINGML}/wordprocessingDrawing" xmlns:a="${DRAWINGML}/main" ` +
  `xmlns:pic="${DRAWINGML}/picture"><wp:inline><wp:extent cx="381000" cy="1143000"/>` +
  '<wp:docPr id="1" name="Picture"/><wp:cNvGraphicFramePr/>' +
  `<a:graphic><a:graphicData uri="${DRAWINGML}/picture"><pic:pic>` +
  '<pic:nvPicPr><pic:cNvPr id="1" name="Picture"/><pic:cNvPicPr/></pic:nvPicPr>' +
  '<pic:blipFill><a:blip r:embed="rId1"/><a:stretch><a:fillRect/></a:stretch></pic:blipFill>' +
  '<pic:spPr><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></pic:spPr>' +
  '</pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing>';
const PARTS = {
  overrides: '<Default Extension="png" ContentType="image/png"/>',
  documentRels:
    '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
    `<Relationship Id="rId1" Type="${OFFICE}/image" Target="media/image1.png"/></Relationships>`,
  extraXml: { 'word/media/image1.png': 'image' },
};
const p = (content: string) => `<w:p>${content}</w:p>`;
/** How each paragraph with a lone node reads: `>` is a tab, `|` a break, `*` a picture. */
const LONE = {
  'a tab': { xml: '<w:r><w:tab/></w:r>', line: '>' },
  'a bold tab': { xml: '<w:r><w:rPr><w:b/></w:rPr><w:tab/></w:r>', line: '>' },
  'a break': { xml: '<w:r><w:br/></w:r>', line: '|' },
  'a picture': { xml: `<w:r>${PICTURE}</w:r>`, line: '*' },
  'a tab in a link': {
    xml: '<w:hyperlink w:anchor="a"><w:r><w:tab/></w:r></w:hyperlink>',
    line: '>',
  },
  'a tab in a content control': {
    xml: '<w:sdt><w:sdtPr><w:id w:val="7"/></w:sdtPr><w:sdtContent><w:r><w:tab/></w:r></w:sdtContent></w:sdt>',
    line: '>',
  },
} as const;
const TAB = LONE['a tab'].xml;

const linesOf = (pkg: OoxmlPackage): string[] => {
  const lines: string[] = [];
  walk(pkg.parts.get('/word/document.xml')!.root, (node) => {
    if (node.kind === 'textValue') return;
    if (node.localName === 'p') lines.push('');
    else if (node.localName === 't') lines[lines.length - 1] += nodeText(node);
    else if (node.localName === 'tab') lines[lines.length - 1] += '>';
    else if (node.localName === 'br') lines[lines.length - 1] += '|';
    else if (node.localName === 'drawing') lines[lines.length - 1] += '*';
  });
  return lines;
};

async function openRoom(ids: Readonly<Record<string, number>>, ...paragraphs: string[]) {
  const harness = createPeerHarness('typing-beside-lone-node', { offlineEditing: true }, ids);
  cleanups.push(harness.cleanup);
  const pair = await harness.pair(zipDocument(`${paragraphs.map(p).join('')}<w:sectPr/>`, PARTS));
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
  const type = (peer: Peer, index: number, offset: number, value: string) =>
    apply(peer, { op: 'insertText', paragraphId: paragraph(peer, index), offset, text: value });
  const remove = (peer: Peer, index: number, start: number, end: number) =>
    apply(peer, { op: 'deleteText', paragraphId: paragraph(peer, index), start, end });
  const split = (peer: Peer, index: number, offset: number) =>
    apply(peer, { op: 'splitParagraph', paragraphId: paragraph(peer, index), offset });
  const join = (peer: Peer, index: number) =>
    apply(peer, {
      op: 'joinParagraphs',
      firstId: paragraph(peer, index),
      secondId: paragraph(peer, index + 1),
    });
  const removeParagraph = (peer: Peer, index: number) =>
    apply(peer, { op: 'deleteBlock', blockId: paragraph(peer, index) });
  const undo = (peer: Peer) => {
    later();
    expect(peer.room.session.undo()).toBe(true);
  };
  const redo = (peer: Peer) => {
    later();
    expect(peer.room.session.redo()).toBe(true);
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
    type,
    remove,
    removeParagraph,
    split,
    join,
    undo,
    redo,
    expectLines,
  };
}

for (const { label, ids } of ORDERS) {
  describe(`typing beside a lone node while another participant joins: ${label}`, () => {
    for (const [name, { xml, line }] of Object.entries(LONE)) {
      for (const offset of [0, 1]) {
        test(`${name}, typing at offset ${offset}`, async () => {
          const room = await openRoom(ids, text('One'), xml, text('end'));
          const { alice, bob, type, join, undo, redo, expectLines } = room;
          const typed = offset ? `${line}QR` : `QR${line}`;
          room.pause();
          type(alice, 1, offset, 'Q');
          type(alice, 1, offset + 1, 'R');
          join(bob, 0);
          room.resume();
          expectLines([`One${typed}`, 'end'], await room.harness.join(bob, 'carol'));
          undo(bob);
          expectLines(['One', typed, 'end']);
          redo(bob);
          expectLines([`One${typed}`, 'end']);
          undo(alice);
          expectLines([`One${typed.replace('R', '')}`, 'end']);
          undo(alice);
          expectLines([`One${line}`, 'end']);
          redo(alice);
          redo(alice);
          expectLines([`One${typed}`, 'end']);
          // The next edit writes the paragraph again.
          type(bob, 0, 0, 'y');
          expectLines([`yOne${typed}`, 'end'], await room.harness.join(alice, 'dave'));
        });
      }
    }

    test.each([
      { offset: 0, line: 'OneQ>>' },
      { offset: 1, line: 'One>Q>' },
      { offset: 2, line: 'One>>Q' },
    ])('typing at offset $offset of a paragraph with two tabs', async ({ offset, line }) => {
      const room = await openRoom(ids, text('One'), '<w:r><w:tab/><w:tab/></w:r>', text('end'));
      const { alice, bob, type, join, expectLines } = room;
      room.pause();
      type(alice, 1, offset, 'Q');
      join(bob, 0);
      room.resume();
      expectLines([line, 'end'], await room.harness.join(bob, 'carol'));
    });

    test('both participants type beside the tab', async () => {
      const room = await openRoom(ids, text('One'), TAB, text('end'));
      const { alice, bob, type, join, expectLines } = room;
      room.pause();
      type(alice, 1, 1, 'Q');
      join(bob, 0);
      type(bob, 0, 4, 'Z');
      room.resume();
      expectLines(['One>QZ', 'end'], await room.harness.join(bob, 'carol'));
    });

    test('the text stays when the tab is deleted after the join', async () => {
      const room = await openRoom(ids, text('One'), TAB, text('end'));
      const { alice, bob, type, join, remove, undo, expectLines } = room;
      room.pause();
      type(alice, 1, 1, 'Q');
      join(bob, 0);
      room.resume();
      remove(bob, 0, 3, 4);
      expectLines(['OneQ', 'end'], await room.harness.join(bob, 'carol'));
      undo(bob);
      expectLines(['One>Q', 'end']);
    });

    test('two participants join the paragraph at the same time', async () => {
      const room = await openRoom(ids, text('One'), TAB, text('end'));
      const { alice, bob, type, join, expectLines } = room;
      room.pause();
      type(alice, 1, 1, 'Q');
      join(alice, 0);
      join(bob, 0);
      room.resume();
      expectLines(['One>Q', 'end'], await room.harness.join(bob, 'carol'));
    });

    test('text joined behind the tab stays when the tab moves too', async () => {
      const room = await openRoom(ids, text('One'), TAB, text('Two'), text('end'));
      const { alice, bob, type, join, undo, redo, expectLines } = room;
      room.pause();
      join(bob, 0);
      join(alice, 1);
      room.resume();
      expectLines(['One>Two', 'end'], await room.harness.join(bob, 'carol'));
      undo(bob);
      expectLines(['One', '>Two', 'end']);
      redo(bob);
      expectLines(['One>Two', 'end']);
      undo(alice);
      expectLines(['One>', 'Two', 'end']);
      redo(alice);
      expectLines(['One>Two', 'end']);
      type(alice, 0, 7, 'Z');
      expectLines(['One>TwoZ', 'end'], await room.harness.join(bob, 'dave'));
    });

    test('three joins at the same time', async () => {
      const room = await openRoom(ids, text('Zero'), text('One'), TAB, text('Two'), text('end'));
      const { alice, bob, join, expectLines } = room;
      room.pause();
      join(alice, 0);
      join(alice, 1);
      join(bob, 1);
      room.resume();
      expectLines(['ZeroOne>Two', 'end'], await room.harness.join(bob, 'carol'));
    });

    // Text that waits beside a tab goes to the live paragraph that holds the tab, not to a
    // piece of a deleted paragraph that shows the tab too.
    test('undone joins show every letter once', async () => {
      const room = await openRoom(ids, text('a'), text('ghij'), `${TAB}${text('mopq')}`);
      const { alice, bob, type, join, remove, undo, expectLines } = room;
      room.pause();
      join(alice, 1);
      remove(bob, 1, 1, 2);
      room.resume();
      expectLines(['a', 'gij>mopq']);
      room.pause();
      join(bob, 0);
      join(alice, 0);
      room.resume();
      expectLines(['agij>mopq']);
      room.pause();
      undo(bob);
      undo(bob);
      type(bob, 0, 3, 'C');
      undo(alice);
      undo(alice);
      room.resume();
      const shown = linesOf(room.harness.packageOf(alice));
      expect([...shown.join('')].sort().join('')).toBe('>Caghijmopq');
      expectLines(shown, await room.harness.join(bob, 'carol'));
    });

    // The joined paragraph was written again after the join, so its copy of the tab is one of
    // its own. Text typed after the tab goes back with it. Text typed in front of it stays
    // behind the text it was joined to, as it does in front of a letter.
    test.each([
      { offset: 0, joined: 'zOneQ>', undone: ['zOneQ', '>'] },
      { offset: 1, joined: 'zOne>Q', undone: ['zOne', '>Q'] },
    ])(
      'an edit, then an undone join, typing at offset $offset',
      async ({ offset, joined, undone }) => {
        const room = await openRoom(ids, text('One'), TAB, text('end'));
        const { alice, bob, type, join, undo, redo, expectLines } = room;
        room.pause();
        type(alice, 1, offset, 'Q');
        join(bob, 0);
        room.resume();
        type(alice, 0, 0, 'z');
        expectLines([joined, 'end']);
        undo(bob);
        expectLines([...undone, 'end'], await room.harness.join(bob, 'carol'));
        redo(bob);
        expectLines([joined, 'end']);
        undo(bob);
        expectLines([...undone, 'end']);
      }
    );

    test('more text beside the tab, then an undone join', async () => {
      const room = await openRoom(ids, text('One'), TAB, text('end'));
      const { alice, bob, type, join, undo, expectLines } = room;
      room.pause();
      type(alice, 1, 1, 'Q');
      join(bob, 0);
      room.resume();
      type(alice, 0, 5, 'R');
      expectLines(['One>QR', 'end']);
      undo(bob);
      expectLines(['One', '>QR', 'end'], await room.harness.join(bob, 'carol'));
    });

    test.each([
      { name: 'a tab', first: TAB, second: TAB, line: '>>Q' },
      {
        name: 'a picture',
        first: LONE['a picture'].xml,
        second: LONE['a picture'].xml,
        line: '**Q',
      },
      { name: 'a tab before a letter', first: TAB, second: `${TAB}${text('a')}`, line: '>>Qa' },
      { name: 'nothing', first: '', second: TAB, line: '>Q' },
    ])('the paragraph before holds only $name', async ({ first, second, line }) => {
      const room = await openRoom(ids, first, second, text('end'));
      const { alice, bob, type, join, undo, redo, expectLines } = room;
      room.pause();
      type(alice, 1, 1, 'Q');
      join(bob, 0);
      room.resume();
      expectLines([line, 'end'], await room.harness.join(bob, 'carol'));
      undo(alice);
      expectLines([line.replace('Q', ''), 'end']);
      redo(alice);
      expectLines([line, 'end']);
    });

    test('both participants type after their own tab', async () => {
      const room = await openRoom(ids, TAB, TAB, text('end'));
      const { alice, bob, type, join, expectLines } = room;
      room.pause();
      type(alice, 1, 1, 'Q');
      join(bob, 0);
      type(bob, 0, 1, 'Z');
      room.resume();
      expectLines(['>Z>Q', 'end'], await room.harness.join(bob, 'carol'));
    });

    test.each([
      { last: '', line: '>>>' },
      { last: text('ab'), line: '>>>ab' },
    ])('two participants join three paragraphs to $line', async ({ last, line }) => {
      const room = await openRoom(ids, TAB, TAB, `${TAB}${last}`, text('end'));
      const { alice, bob, join, expectLines } = room;
      room.pause();
      join(bob, 0);
      join(alice, 1);
      room.resume();
      expectLines([line, 'end'], await room.harness.join(bob, 'carol'));
    });

    test.each([
      { offset: 0, lines: ['One', 'Q>'] },
      { offset: 1, lines: ['One', '>Q'] },
    ])('a join and a split back, typing at offset $offset', async ({ offset, lines }) => {
      const room = await openRoom(ids, text('One'), TAB, text('end'));
      const { alice, bob, type, join, split, expectLines } = room;
      room.pause();
      type(alice, 1, offset, 'Q');
      join(bob, 0);
      split(bob, 0, 3);
      room.resume();
      expectLines([...lines, 'end'], await room.harness.join(bob, 'carol'));
    });

    // A participant splits the paragraph and deletes the first part. Text typed beside the
    // tab that moved stays. Text typed beside the letter that was deleted goes with it.
    test.each([
      { name: 'after the tab', offset: 2, line: '>Q' },
      { name: 'after the deleted letter', offset: 1, line: '>' },
    ])('a split and a deleted first part, typing $name', async ({ offset, line }) => {
      const room = await openRoom(ids, `${text('x')}${TAB}`, text('end'));
      const { alice, bob, type, split, removeParagraph, expectLines } = room;
      room.pause();
      type(alice, 0, offset, 'Q');
      split(bob, 0, 1);
      removeParagraph(bob, 0);
      room.resume();
      expectLines([line, 'end'], await room.harness.join(bob, 'carol'));
    });
  });
}

// A joined paragraph can lose the node in front of the joined text. Every participant shows
// the same text then: one who saw that node live, one who did not, and one who joins later.
describe('a deleted node in front of joined ones', () => {
  const SIX = [
    [10, 20, 30],
    [10, 30, 20],
    [20, 10, 30],
    [20, 30, 10],
    [30, 10, 20],
    [30, 20, 10],
  ] as const;
  const PICTURES = `<w:r>${PICTURE}</w:r>`;
  for (const [alice, bob, carol] of SIX) {
    test.each([
      { name: 'tabs', node: TAB, joinAgain: true, typed: '>Q>' },
      { name: 'pictures', node: PICTURES, joinAgain: true, typed: '*Q*' },
      { name: 'two tabs', node: TAB, joinAgain: false, typed: '>Q' },
    ])(`$name, client IDs ${alice}, ${bob}, ${carol}`, async ({ node, joinAgain, typed }) => {
      const paragraphs = joinAgain ? [node, node, node] : [node, node];
      const room = await openRoom({ alice, bob, carol, dave: 5 }, ...paragraphs, text('end'));
      const third = await room.harness.joinDetached(room.alice, 'carol');
      const peers = [room.alice, room.bob, third];
      room.pause();
      room.type(room.alice, 1, 1, 'Q');
      room.remove(room.bob, 0, 0, 1);
      if (joinAgain) room.join(third, 1);
      room.join(third, 0);
      for (let round = 0; round < 2; round += 1) {
        for (const from of peers) {
          for (const to of peers) {
            if (from !== to) Y.applyUpdate(to.ydoc, Y.encodeStateAsUpdate(from.ydoc), 'relay');
          }
        }
      }
      room.expectLines([typed, 'end'], third, await room.harness.join(room.alice, 'dave'));
    });
  }
});

for (const { label, ids } of ORDERS) {
  describe(`typing in an emptied paragraph that is joined behind a lone node: ${label}`, () => {
    for (const [name, { xml, line }] of Object.entries(LONE)) {
      // A content control that loses its tab shows a placeholder instead of an empty paragraph.
      if (name === 'a tab in a content control') continue;
      test(name, async () => {
        const room = await openRoom(ids, text('One'), xml, xml, text('end'));
        const { alice, bob, type, remove, join, expectLines } = room;
        room.pause();
        remove(alice, 2, 0, 1);
        join(alice, 1);
        type(bob, 2, 1, 'Q');
        join(bob, 0);
        room.resume();
        expectLines([`One${line}Q`, 'end'], await room.harness.join(bob, 'carol'));
        // The next edit writes the paragraph again.
        type(bob, 0, 0, 'y');
        expectLines([`yOne${line}Q`, 'end'], await room.harness.join(alice, 'dave'));
      });
    }

    test('an undo of the join gives the text its paragraph back', async () => {
      const room = await openRoom(ids, text('One'), TAB, TAB, text('end'));
      const { alice, bob, type, remove, join, undo, expectLines } = room;
      room.pause();
      remove(alice, 2, 0, 1);
      join(alice, 1);
      type(bob, 2, 1, 'Q');
      join(bob, 0);
      room.resume();
      undo(alice);
      expectLines(['One>', 'Q', 'end'], await room.harness.join(bob, 'carol'));
    });

    test('two emptied paragraphs keep their order', async () => {
      const room = await openRoom(ids, text('One'), TAB, TAB, TAB, text('end'));
      const { alice, bob, type, remove, join, expectLines } = room;
      room.pause();
      remove(alice, 2, 0, 1);
      remove(alice, 3, 0, 1);
      join(alice, 1);
      join(alice, 1);
      type(bob, 2, 1, 'Q');
      type(bob, 3, 1, 'R');
      join(bob, 0);
      room.resume();
      expectLines(['One>QR', 'end'], await room.harness.join(bob, 'carol'));
    });

    test('the tab is deleted later', async () => {
      const room = await openRoom(ids, text('One'), TAB, TAB, text('end'));
      const { alice, bob, type, remove, join, undo, expectLines } = room;
      room.pause();
      remove(alice, 2, 0, 1);
      join(alice, 1);
      type(bob, 2, 1, 'Q');
      join(bob, 0);
      room.resume();
      remove(alice, 0, 3, 4);
      expectLines(['OneQ', 'end'], await room.harness.join(bob, 'carol'));
      undo(alice);
      expectLines(['One>Q', 'end']);
    });
  });
}

describe('a tab deleted in the paragraph that two joins reach', () => {
  const IDS = [
    [10, 20, 30],
    [10, 30, 20],
    [20, 10, 30],
    [20, 30, 10],
    [30, 10, 20],
    [30, 20, 10],
  ] as const;
  for (const [alice, bob, carol] of IDS) {
    for (const last of ['alice', 'bob', 'carol'] as const) {
      test(`client IDs ${alice}, ${bob}, ${carol}, updates of ${last} arrive last`, async () => {
        const room = await openRoom({ alice, bob, carol, dave: 5 }, TAB, TAB, TAB, text('d'));
        const third = await room.harness.joinDetached(room.alice, 'carol');
        const peers = { alice: room.alice, bob: room.bob, carol: third };
        room.pause();
        room.type(room.bob, 2, 0, 'Q');
        room.remove(room.alice, 2, 0, 1);
        room.join(room.bob, 0);
        room.join(room.alice, 1);
        room.remove(third, 0, 0, 1);
        const order = [...Object.values(peers).filter((peer) => peer !== peers[last]), peers[last]];
        for (let round = 0; round < 2; round += 1) {
          for (const from of order) {
            for (const to of order) {
              if (from !== to) Y.applyUpdate(to.ydoc, Y.encodeStateAsUpdate(from.ydoc), 'relay');
            }
          }
        }
        // A participant who joins later reads the shared state alone.
        const late = await room.harness.join(room.alice, 'dave');
        const lines = linesOf(room.harness.packageOf(late));
        expect(lines.at(-1)).toBe('d');
        for (const peer of order) expect(linesOf(room.harness.packageOf(peer))).toEqual(lines);
      });
    }
  }
});

test('many emptied paragraphs read the deleted letters beside the tab once', async () => {
  const letters = 4000;
  /** How many marks Bob reads while `count` emptied paragraphs are joined behind the tab. */
  const marksRead = async (count: number): Promise<number> => {
    const tabs = Array.from({ length: count + 1 }, () => TAB);
    const room = await openRoom(ORDERS[0].ids, text('One'), ...tabs, text('end'));
    const { alice, bob, type, remove, join, expectLines } = room;
    type(alice, 1, 1, 'x'.repeat(letters));
    remove(alice, 1, 1, 1 + letters);
    room.pause();
    for (let at = 0; at < count; at += 1) remove(alice, 2 + at, 0, 1);
    for (let at = 0; at < count; at += 1) join(alice, 1);
    for (let at = 0; at < count; at += 1) type(bob, 2 + at, 1, 'Q');
    join(bob, 0);
    const reads = spyOn(TextMarks.prototype, 'origin');
    try {
      room.resume();
      expectLines([`One>${'Q'.repeat(count)}`, 'end']);
      return reads.mock.calls.length;
    } finally {
      reads.mockRestore();
    }
  };
  const few = await marksRead(2);
  expect(few).toBeGreaterThan(letters);
  // Each paragraph read all the letters again: seconds for a long paragraph.
  expect(await marksRead(22)).toBeLessThan(few * 1.5);
});
