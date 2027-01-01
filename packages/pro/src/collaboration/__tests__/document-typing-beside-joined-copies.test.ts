/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/

// Two participants join paragraphs (`w:p`, CT_P, ECMA-376 Part 1 §17.3.1.22) at the same time, so
// the shared text holds two copies of the joined text. Typing of one participant is in only one of
// the copies. It shows at the place where they typed it, and the next typing stays there too.

import { afterEach, describe, expect, setSystemTime, test } from 'bun:test';
import * as Y from 'yjs';
import {
  readOoxmlPackage,
  writeOoxmlPackage,
  type OoxmlPackage,
  type TreeDocOp,
} from '@docx-editor.dev/core/store';
import {
  createPeerHarness,
  nodeText,
  walk,
  zipDocument,
  type Peer,
} from './document-peer-support.ts';

let now = 1_800_000_000_000;
/** Move past the shared undo manager's capture window, so each action is its own step. */
function later(): void {
  now += 2_000;
  setSystemTime(new Date(now));
}

const cleanups: (() => void)[] = [];
afterEach(() => {
  cleanups.splice(0).forEach((cleanup) => cleanup());
  setSystemTime();
});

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

/** One paragraph from its text, where `>` is a tab and `*` a picture. */
const paragraph = (line: string): string =>
  `<w:p>${[...line.matchAll(/[^>*]+|[>*]/g)]
    .map(([part]) =>
      part === '>' ? '<w:tab/>' : part === '*' ? PICTURE : `<w:t xml:space="preserve">${part}</w:t>`
    )
    .map((content) => `<w:r>${content}</w:r>`)
    .join('')}</w:p>`;

const documentOf = (lines: readonly string[]): Uint8Array =>
  zipDocument(`${lines.map(paragraph).join('')}<w:sectPr/>`, {
    overrides: '<Default Extension="png" ContentType="image/png"/>',
    documentRels:
      '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
      `<Relationship Id="rId1" Type="${OFFICE}/image" Target="media/image1.png"/></Relationships>`,
    extraXml: { 'word/media/image1.png': 'image' },
  });

/** Each body paragraph in the notation of `paragraph`. */
function linesOf(pkg: OoxmlPackage): string[] {
  const lines: string[] = [];
  walk(pkg.parts.get('/word/document.xml')!.root, (node) => {
    if (node.kind === 'textValue') return;
    if (node.localName === 'p') lines.push('');
    else if (node.localName === 't') lines[lines.length - 1] += nodeText(node);
    else if (node.localName === 'tab') lines[lines.length - 1] += '>';
    else if (node.localName === 'drawing') lines[lines.length - 1] += '*';
  });
  return lines;
}

const ORDERS = [
  { alice: 10, bob: 20, carol: 30 },
  { alice: 20, bob: 10, carol: 30 },
  { alice: 30, bob: 20, carol: 10 },
] as const;

/** Every relation between the three client IDs, and so between the two copies. */
const ALL_ORDERS = [
  ...ORDERS,
  { alice: 10, bob: 30, carol: 20 },
  { alice: 20, bob: 30, carol: 10 },
  { alice: 30, bob: 10, carol: 20 },
] as const;

/** Three participants of one document. An edit reaches the others only through `exchange`. */
async function open(lines: readonly string[], ids: (typeof ALL_ORDERS)[number]) {
  const harness = createPeerHarness('typing-beside-joined-copies', undefined, ids);
  cleanups.push(harness.cleanup);
  const { alice, bob, pause } = await harness.pair(documentOf(lines));
  const carol = await harness.joinDetached(alice, 'carol');
  pause();
  const peers = [alice, bob, carol];
  const edit = (peer: Peer, op: (id: (index: number) => string) => TreeDocOp): void => {
    later();
    harness.apply(peer, [op((index) => harness.paragraphIdAt(peer, index))]);
  };
  /** Type over a selection from `start` in a line of `length` letters to the next line. */
  const replaceBreak = (peer: Peer, index: number, start: number, length: number, text: string) => {
    later();
    const firstId = harness.paragraphIdAt(peer, index);
    harness.apply(peer, [
      ...(start < length
        ? [{ op: 'deleteText', paragraphId: firstId, start, end: length } as const]
        : []),
      { op: 'joinParagraphs', firstId, secondId: harness.paragraphIdAt(peer, index + 1) },
      { op: 'insertText', paragraphId: firstId, offset: start, text },
    ]);
  };
  return {
    replaceBreak,
    alice,
    bob,
    carol,
    join: (peer: Peer, index: number) =>
      edit(peer, (id) => ({ op: 'joinParagraphs', firstId: id(index), secondId: id(index + 1) })),
    type: (peer: Peer, index: number, offset: number, text: string) =>
      edit(peer, (id) => ({ op: 'insertText', paragraphId: id(index), offset, text })),
    remove: (peer: Peer, index: number, start: number, end: number) =>
      edit(peer, (id) => ({ op: 'deleteText', paragraphId: id(index), start, end })),
    step: (peer: Peer, direction: 'undo' | 'redo') => {
      later();
      expect(peer.room.session[direction]()).toBe(true);
    },
    /** Deliver every edit to everyone. The second time delivers what a peer wrote in reply. */
    exchange: () => {
      for (let time = 0; time < 2; time += 1) {
        for (const from of peers) {
          for (const { ydoc } of peers) {
            if (ydoc === from.ydoc) continue;
            const update = Y.encodeStateAsUpdate(from.ydoc, Y.encodeStateVector(ydoc));
            Y.applyUpdate(ydoc, update, 'relay');
          }
        }
      }
    },
    expectLines: (expected: readonly string[]) => {
      for (const peer of peers) {
        const pkg = peer.store.currentPackage();
        expect(linesOf(pkg)).toEqual([...expected]);
        const saved = readOoxmlPackage(writeOoxmlPackage(pkg));
        if (!saved.ok) throw new Error('the saved document does not open');
        expect(linesOf(saved.package)).toEqual([...expected]);
      }
    },
  };
}

type Room = Awaited<ReturnType<typeof open>>;

const CASES: readonly {
  readonly name: string;
  readonly lines: readonly string[];
  readonly edits: (room: Room) => void;
  /** An edit after everyone has the edits above. */
  readonly next?: (room: Room) => void;
  readonly expected: readonly string[];
}[] = [
  {
    name: 'a letter inside text that both joined',
    lines: ['c', 'd', 'ef', 'gh'],
    edits: ({ alice, carol, join, type }) => {
      join(alice, 1);
      join(alice, 1);
      join(carol, 2);
      type(carol, 2, 3, 'F');
      join(carol, 0);
    },
    expected: ['cdefgFh'],
  },
  {
    name: 'a letter behind a tab and a letter that both joined',
    lines: ['c', 'd', 'ef', '>gh'],
    edits: ({ alice, carol, join, type }) => {
      join(alice, 1);
      join(alice, 1);
      join(carol, 2);
      type(carol, 2, 4, 'F');
      join(carol, 0);
    },
    expected: ['cdef>gFh'],
  },
  {
    name: 'a letter in one copy, while the other participant has the copy without it',
    lines: ['e', 'fgh', 'klm'],
    edits: ({ alice, bob, carol, join, type }) => {
      join(alice, 0);
      join(bob, 1);
      type(bob, 1, 4, 'A');
      join(carol, 1);
    },
    expected: ['efghkAlm'],
  },
  {
    name: 'typing behind a letter in a line that two participants joined',
    lines: ['ab', 'cd', 'h'],
    edits: ({ alice, bob, join, remove, type, replaceBreak }) => {
      remove(alice, 1, 1, 2);
      join(alice, 0);
      type(alice, 0, 1, 'A');
      replaceBreak(bob, 0, 0, 2, 'B');
    },
    next: ({ carol, type }) => type(carol, 0, 3, 'Z'),
    expected: ['BcAZ', 'h'],
  },
  {
    name: 'typing at the end of a line that three participants joined',
    lines: ['ab', 'd', 'ef'],
    edits: ({ alice, bob, carol, join, type, replaceBreak }) => {
      type(alice, 2, 2, 'A');
      join(bob, 0);
      replaceBreak(bob, 0, 2, 3, 'B');
      join(carol, 1);
      replaceBreak(carol, 0, 0, 2, 'C');
    },
    next: ({ carol, type }) => type(carol, 0, 5, 'Z'),
    expected: ['CefABZ'],
  },
  {
    name: 'typing behind two letters beside a replaced selection',
    lines: ['e', 'fg', 'h'],
    edits: ({ alice, bob, carol, join, type, replaceBreak }) => {
      type(alice, 1, 1, 'A');
      type(alice, 1, 2, 'C');
      replaceBreak(bob, 1, 0, 2, 'E');
      join(carol, 1);
    },
    next: ({ alice, type }) => type(alice, 1, 4, 'Z'),
    expected: ['e', 'EhACZ'],
  },
  {
    name: 'a letter between a tab and the text behind it',
    lines: ['a', '>bc', 'e'],
    edits: ({ alice, carol, join, type }) => {
      join(alice, 0);
      join(carol, 0);
      type(carol, 0, 2, 'C');
    },
    expected: ['a>Cbc', 'e'],
  },
  {
    name: 'a letter typed while an undo returns the text in front of it',
    lines: ['a', 'd', 'gh', 'j'],
    edits: ({ alice, bob, carol, join, remove }) => {
      join(alice, 2);
      remove(alice, 1, 0, 1);
      join(alice, 0);
      join(bob, 2);
      join(bob, 1);
      join(carol, 1);
    },
    next: ({ bob, carol, remove, type, step, exchange }) => {
      remove(bob, 0, 0, 1);
      exchange();
      type(carol, 0, 2, 'E');
      exchange();
      step(bob, 'undo');
    },
    expected: ['aghEj'],
  },
];

/** Alice and Bob both join line 1 into line 0, and Bob types at the join. */
const AT_JOIN: readonly (Omit<(typeof CASES)[number], 'edits'> & {
  readonly edits?: (room: Room) => void;
  readonly offset: number;
  readonly typed?: string;
})[] = [
  { name: 'an empty line', lines: ['', 'cd'], offset: 0, expected: ['Xcd'] },
  { name: 'an empty line, a word', lines: ['', 'cd'], offset: 0, typed: 'Hi', expected: ['Hicd'] },
  { name: 'a line that ends with a tab', lines: ['ab>', 'cd'], offset: 3, expected: ['ab>Xcd'] },
  {
    name: 'a line that ends with a picture',
    lines: ['ab*', 'cd'],
    offset: 3,
    expected: ['ab*Xcd'],
  },
  {
    name: 'a letter that another participant deletes',
    lines: ['abh', 'ij'],
    offset: 3,
    edits: ({ carol, remove }) => remove(carol, 0, 2, 3),
    expected: ['abXij'],
  },
  {
    name: 'an empty line, an undo and a redo',
    lines: ['', 'cd'],
    offset: 0,
    next: ({ bob, step }) => {
      step(bob, 'undo');
      step(bob, 'redo');
    },
    expected: ['Xcd'],
  },
  ...[
    { name: 'an empty line', lines: ['', 'cd'], offset: 0, expected: ['Xcd'] },
    { name: 'a line that ends with a tab', lines: ['ab>', 'cd'], offset: 3, expected: ['ab>Xcd'] },
  ].map((one) => ({
    ...one,
    name: `${one.name}, an undo and a redo of the typing and the join`,
    edits: ({ bob, step }: Room) => {
      step(bob, 'undo');
      step(bob, 'undo');
      step(bob, 'redo');
      step(bob, 'redo');
    },
  })),
  ...[
    { name: 'a tab', lines: ['ab', '>cd'], offset: 3, expected: ['abXcd'] },
    { name: 'a picture', lines: ['ab', '*cd'], offset: 3, expected: ['abXcd'] },
    { name: 'a tab in an empty line', lines: ['', '>cd'], offset: 1, expected: ['Xcd'] },
  ].map((one) => ({
    ...one,
    name: `${one.name} that its author deletes then`,
    edits: ({ bob, remove }: Room) => remove(bob, 0, one.offset - 1, one.offset),
  })),
  {
    name: 'an empty line, then typing at the start',
    lines: ['', 'cd'],
    offset: 0,
    next: ({ carol, type }) => type(carol, 0, 0, 'Y'),
    expected: ['YXcd'],
  },
  {
    name: 'an empty line, then typing at the end',
    lines: ['', 'cd'],
    offset: 0,
    next: ({ carol, type }) => type(carol, 0, 3, 'Y'),
    expected: ['XcdY'],
  },
];

describe('typing in front of text that two participants joined stays in front of it', () => {
  for (const { name, lines, offset, typed = 'X', edits, next, expected } of AT_JOIN) {
    for (const ids of ALL_ORDERS) {
      test(`behind ${name}, client IDs ${Object.values(ids).join(', ')}`, async () => {
        const room = await open(lines, ids);
        room.join(room.alice, 0);
        room.join(room.bob, 0);
        room.type(room.bob, 0, offset, typed);
        edits?.(room);
        room.exchange();
        if (next) {
          next(room);
          room.exchange();
        }
        room.expectLines(expected);
      });
    }
  }
});

describe('typing in text that two participants joined stays where it was typed', () => {
  for (const { name, lines, edits, next, expected } of CASES) {
    for (const ids of ALL_ORDERS) {
      test(`${name}, client IDs ${Object.values(ids).join(', ')}`, async () => {
        const room = await open(lines, ids);
        edits(room);
        room.exchange();
        if (next) {
          next(room);
          room.exchange();
        }
        room.expectLines(expected);
      });
    }
  }
});
