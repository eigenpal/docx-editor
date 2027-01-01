/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/

// Two participants join paragraphs at the same time, so a tab and the text after it show from
// the text of a joined paragraph. A key press and its undo then write the tab (`w:tab`,
// CT_Empty, ECMA-376 Part 1 §17.3.3.32) or picture (`w:drawing`, CT_Drawing, §17.3.3.9) again.
// The text after it was typed after the first write, so the undo took that text from everyone.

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

/** One paragraph from its text, where `>` is a tab, `|` a line break and `*` a picture. */
const paragraph = (line: string): string =>
  `<w:p>${[...line.matchAll(/[^>|*]+|[>|*]/g)]
    .map(([part]) =>
      part === '>'
        ? '<w:tab/>'
        : part === '|'
          ? '<w:br/>'
          : part === '*'
            ? PICTURE
            : `<w:t xml:space="preserve">${part}</w:t>`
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
    else if (node.localName === 'br') lines[lines.length - 1] += '|';
    else if (node.localName === 'drawing') lines[lines.length - 1] += '*';
  });
  return lines;
}

const ORDERS = [
  { alice: 10, bob: 20, carol: 30 },
  { alice: 20, bob: 10, carol: 30 },
  { alice: 30, bob: 20, carol: 10 },
] as const;

/** Three participants of one document. An edit reaches the others only through `exchange`. */
async function open(lines: readonly string[], ids: (typeof ORDERS)[number]) {
  const harness = createPeerHarness('typing-after-restored-tab', undefined, ids);
  cleanups.push(harness.cleanup);
  const { alice, bob, pause } = await harness.pair(documentOf(lines));
  const carol = await harness.joinDetached(alice, 'carol');
  pause();
  const peers = [alice, bob, carol];
  const edit = (peer: Peer, op: (id: (index: number) => string) => TreeDocOp): void => {
    later();
    harness.apply(peer, [op((index) => harness.paragraphIdAt(peer, index))]);
  };
  return {
    alice,
    bob,
    carol,
    join: (peer: Peer, index: number) =>
      edit(peer, (id) => ({ op: 'joinParagraphs', firstId: id(index), secondId: id(index + 1) })),
    split: (peer: Peer, index: number, offset: number) =>
      edit(peer, (id) => ({ op: 'splitParagraph', paragraphId: id(index), offset })),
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

/** Bob joins the third paragraph while Carol joins the last two to the ones before them. */
async function joined(lines: readonly string[], ids: (typeof ORDERS)[number]) {
  const room = await open(lines, ids);
  room.join(room.bob, 1);
  room.join(room.carol, 0);
  room.join(room.carol, 1);
  room.exchange();
  return room;
}

/** A tab, a line break or a picture, and two of them side by side. */
const PAIRS = [
  ['a picture and a tab', '*>'],
  ['a picture and a line break', '*|'],
  ['two pictures', '**'],
  ['a tab and a picture', '>*'],
  ['two tabs', '>>'],
] as const;
const MARKS = [['a tab', '>'], ['a line break', '|'], ['a picture', '*'], ...PAIRS] as const;

const CASES = [
  { name: 'a tab', lines: ['c', 'g', 'h', 'i>l'], whole: 'cghi>l' },
  { name: 'a picture', lines: ['c', 'g', 'h', 'i*l'], whole: 'cghi*l' },
  { name: 'several tabs', lines: ['c', 'g', 'h', 'i>>l>m'], whole: 'cghi>>l>m' },
  { name: 'words', lines: ['cd', 'gh', 'hi', 'in>last words'], whole: 'cdghhiin>last words' },
] as const;

describe('text after a tab or picture that an undo writes again stays in the document', () => {
  for (const { name, lines, whole } of CASES) {
    for (const ids of ORDERS) {
      test(`${name}, client IDs ${Object.values(ids).join(', ')}`, async () => {
        const { bob, carol, type, step, exchange, expectLines } = await joined(lines, ids);
        expectLines([whole]);
        type(bob, 0, 0, 'Z');
        exchange();
        expectLines([`Z${whole}`]);
        for (const direction of ['undo', 'redo', 'undo'] as const) {
          step(bob, direction);
          exchange();
          expectLines([direction === 'undo' ? whole : `Z${whole}`]);
        }

        // Another participant's key press and undo write it once more.
        type(carol, 0, 0, 'Y');
        exchange();
        expectLines([`Y${whole}`]);
        step(carol, 'undo');
        exchange();
        expectLines([whole]);

        // A key press at the end still lands at the end.
        type(carol, 0, whole.length, 'Q');
        exchange();
        expectLines([`${whole}Q`]);
      });
    }
  }

  test('a deletion of the tab after the undo leaves the text in place', async () => {
    const room = await joined(['c', 'g', 'h', 'i>l'], ORDERS[0]);
    room.type(room.bob, 0, 0, 'Z');
    room.exchange();
    room.step(room.bob, 'undo');
    room.exchange();
    room.remove(room.alice, 0, 4, 5);
    room.exchange();
    room.expectLines(['cghil']);
    room.step(room.alice, 'undo');
    room.exchange();
    room.expectLines(['cghi>l']);
  });

  for (const ids of ORDERS) {
    const order = `client IDs ${Object.values(ids).join(', ')}`;

    for (const [name, last] of [
      ['two tabs', 'h>i>j'],
      ['two line breaks', 'h|i|j'],
      ['two pictures', 'h*i*j'],
      ['words', 'Name>Role>City'],
      ['two tabs in front', '>>i'],
    ] as const) {
      test(`an undone join of a paragraph with ${name}, ${order}`, async () => {
        const { alice, bob, join, step, exchange, expectLines } = await open(['a', 'c', last], ids);
        join(alice, 1);
        join(alice, 0);
        join(bob, 0);
        exchange();
        expectLines([`ac${last}`]);
        step(alice, 'undo');
        exchange();
        expectLines([`ac${last}`]);
      });
    }

    test(`an undone join while another participant types in front, ${order}`, async () => {
      const { alice, bob, carol, join, type, step, exchange, expectLines } = await open(
        ['a', 'c', 'h>i>j', 'k'],
        ids
      );
      join(alice, 1);
      join(alice, 0);
      join(bob, 0);
      join(carol, 2);
      join(carol, 0);
      exchange();
      type(bob, 0, 0, 'Q');
      exchange();
      expectLines(['Qach>i>jk']);
      step(alice, 'undo');
      exchange();
      expectLines(['Qach>i>jk']);
    });

    test(`a join that an undo and a redo write again, ${order}`, async () => {
      const { alice, bob, join, step, exchange, expectLines } = await open(
        ['c', 'de', '>fghij', '>>'],
        ids
      );
      join(alice, 0);
      join(bob, 1);
      exchange();
      expectLines(['cde>fghij', '>>']);
      step(bob, 'undo');
      exchange();
      expectLines(['cde', '>fghij', '>>']);
      step(bob, 'redo');
      exchange();
      expectLines(['cde>fghij', '>>']);
    });

    test(`joins and a split that an undo and a redo write again, ${order}`, async () => {
      const { bob, carol, join, split, step, exchange, expectLines } = await open(
        ['ab>cd', 'ef|g', '>h|i', 'j>k>l>m'],
        ids
      );
      join(bob, 1);
      join(bob, 1);
      split(carol, 0, 1);
      join(carol, 2);
      join(carol, 2);
      exchange();
      expectLines(['a', 'b>cd', 'ef|g>h|ij>k>l>m']);
      step(carol, 'undo');
      exchange();
      step(carol, 'redo');
      exchange();
      expectLines(['a', 'b>cd', 'ef|g>h|ij>k>l>m']);
    });

    test(`a split in front of a tab that an undo returns at the same time, ${order}`, async () => {
      const { alice, bob, split, remove, step, exchange, expectLines } = await open(
        ['ab>cd', 'ef'],
        ids
      );
      remove(alice, 0, 2, 3);
      step(alice, 'undo');
      split(bob, 0, 1);
      exchange();
      expectLines(['a', 'b>cd', 'ef']);
    });

    test(`a picture that an undo writes again stays in front of its text, ${order}`, async () => {
      const { alice, bob, carol, join, type, step, exchange, expectLines } = await open(
        ['c', 'd', 'ef', '*gh'],
        ids
      );
      join(alice, 1);
      join(alice, 1);
      join(carol, 2);
      type(carol, 2, 2, 'F');
      join(carol, 0);
      exchange();
      expectLines(['cdefF*gh']);
      type(bob, 0, 0, 'Z');
      exchange();
      step(bob, 'undo');
      exchange();
      expectLines(['cdefF*gh']);
    });

    for (const [lines, joined, typed] of [
      [['c', 'g', 'h', 'i>l'], 'cghi>l', 'cZghi>l'],
      [['One', 'Two', 'Role', 'City>Code'], 'OneTwoRoleCity>Code', 'OZneTwoRoleCity>Code'],
      [['One', 'Two', 'Role', 'City*Code'], 'OneTwoRoleCity*Code', 'OZneTwoRoleCity*Code'],
    ] as const) {
      test(`two undos at the same time keep ${joined}, ${order}`, async () => {
        const { alice, bob, carol, join, type, step, exchange, expectLines } = await open(
          lines,
          ids
        );
        join(bob, 1);
        join(carol, 0);
        join(carol, 1);
        exchange();
        expectLines([joined]);
        type(bob, 0, 0, 'X');
        step(bob, 'undo');
        type(carol, 0, 0, 'Y');
        step(carol, 'undo');
        exchange();
        expectLines([joined]);
        // The next key press writes the joined text into the first paragraph.
        type(alice, 0, 1, 'Z');
        exchange();
        expectLines([typed]);
      });
    }

    for (const [name, last, offset, expected] of [
      ['the second tab', 'NameRole>City>Code', 14, 'TitleNameRole>City>ZCode'],
      ['the first tab', 'NameRole>City>Code', 9, 'TitleNameRole>ZCity>Code'],
      ['a line break', 'NameRole>City|Code', 14, 'TitleNameRole>City|ZCode'],
      ['a line break before a tab', 'NameRole|City>Code', 9, 'TitleNameRole|ZCity>Code'],
      ['two tabs', 'NameRole>>City', 10, 'TitleNameRole>>ZCity'],
      ['a picture and a tab', 'NameRole*>City', 10, 'TitleNameRole*>ZCity'],
      ['a tab and a picture', 'NameRole>*City', 10, 'TitleNameRole>*ZCity'],
      ['two pictures', 'NameRole**City', 10, 'TitleNameRole**ZCity'],
      ['a picture and a line break', 'NameRole*|City', 10, 'TitleNameRole*|ZCity'],
    ] as const) {
      test(`text typed right after ${name} beside an undone split, ${order}`, async () => {
        const { alice, bob, join, split, type, step, exchange, expectLines } = await open(
          ['Title', last],
          ids
        );
        split(alice, 1, 4);
        type(bob, 1, offset, 'Z');
        exchange();
        step(alice, 'undo');
        join(bob, 0);
        exchange();
        expectLines([expected]);
      });
    }

    test(`a split in front of text whose tab an undo writes again, ${order}`, async () => {
      const { alice, carol, join, split, step, exchange } = await open(
        ['One', 'Two', 'Role>City'],
        ids
      );
      join(alice, 0);
      join(carol, 1);
      exchange();
      split(alice, 0, 10);
      exchange();
      step(alice, 'undo');
      split(carol, 0, 3);
      exchange();
      const lines = linesOf(alice.store.currentPackage()).map((line) => line.replace(/>/g, ''));
      expect(lines).toEqual(['One', 'TwoRoleCity']);
    });

    for (const [name, mark] of MARKS) {
      test(`a split in front of the last of ${name} stays there after several undos, ${order}`, async () => {
        const { alice, bob, carol, join, split, type, step, exchange, expectLines } = await open(
          ['a', `b${mark}c`],
          ids
        );
        join(alice, 0);
        split(carol, 1, 0);
        step(carol, 'undo');
        exchange();
        type(bob, 0, 0, 'X');
        step(bob, 'undo');
        type(carol, 0, 0, 'Y');
        step(carol, 'undo');
        exchange();
        type(alice, 0, 3 + mark.length, 'Z');
        step(alice, 'undo');
        split(bob, 0, 1 + mark.length);
        exchange();
        expectLines([`ab${mark.slice(0, -1)}`, `${mark.at(-1)}c`]);
      });
    }

    // Typed between the first and the second of a tab pair, the letter takes that first tab along
    // on every version, so those two pairs only have the other offset.
    for (const [name, mark, offset] of [
      ...MARKS.map(([name, mark]) => [name, mark, 0] as const),
      ...MARKS.filter(([, mark]) => !mark.startsWith('>') || mark === '>').map(
        ([name, mark]) => [name, mark, 1] as const
      ),
    ]) {
      for (const enter of [false, true]) {
        const label = `${offset === 0 ? 'before' : 'inside'}${enter ? ', with an undone Enter' : ''}`;
        test(`${name} stays after joins and undos, typed ${label}, ${order}`, async () => {
          const { alice, bob, carol, join, split, type, step, exchange } = await open(
            ['a', 'b', `${mark}c`],
            ids
          );
          type(alice, 2, offset, 'Q');
          join(alice, 0);
          join(alice, 0);
          split(bob, 2, 0);
          join(carol, 1);
          exchange();
          step(bob, 'undo');
          if (enter) {
            split(bob, 1, 0);
            join(bob, 1);
          }
          step(alice, 'undo');
          join(bob, 0);
          exchange();
          for (const { store } of [alice, bob, carol]) {
            const shown = linesOf(store.currentPackage()).map((line) => line.replace('Q', ''));
            expect(shown).toEqual([`ab${mark}c`]);
          }
        });
      }
    }

    for (const [name, mark] of MARKS) {
      test(`${name} stays behind its word when two people join and one splits, ${order}`, async () => {
        const whole = `NameCity${mark}Code`;
        // A split right after two of them depends on the order of the client IDs on every version.
        for (const offset of [1, 2, 3, 4, 5, 6, 7, ...(mark.length === 1 ? [9] : [])]) {
          const { alice, carol, join, split, type, step, exchange, expectLines } = await open(
            ['Name', `City${mark}Code`],
            ids
          );
          join(alice, 0);
          join(carol, 0);
          exchange();
          step(alice, 'undo');
          split(alice, 0, offset);
          type(carol, 0, 9 + mark.length, 'x');
          step(carol, 'undo');
          exchange();
          expectLines([whole.slice(0, offset), whole.slice(offset)]);
        }
      });
    }

    for (const [name, mark] of [
      ['a tab', '>'],
      ['a line break', '|'],
      ['a picture', '*'],
    ] as const) {
      test(`a letter typed right after ${name} shows after joins and an undone split, ${order}`, async () => {
        for (const redo of [true, false]) {
          const { alice, bob, carol, join, split, type, step, exchange, expectLines } = await open(
            ['a', 'b', `c${mark}d`],
            ids
          );
          join(alice, 1);
          join(carol, 1);
          exchange();
          type(alice, 1, 3, 'Q');
          if (redo) {
            step(alice, 'undo');
            step(alice, 'redo');
          }
          join(carol, 0);
          exchange();
          type(bob, 0, 6, 'E');
          step(bob, 'undo');
          split(carol, 0, 3);
          step(carol, 'undo');
          exchange();
          // Without the undo and redo, the letter can show in front of the mark.
          if (redo) expectLines([`abc${mark}Qd`]);
          for (const { store } of [alice, bob, carol]) {
            const [shown, ...others] = linesOf(store.currentPackage());
            expect(others).toEqual([]);
            expect([`abc${mark}Qd`, `abcQ${mark}d`]).toContain(shown!);
          }
        }
      });
    }

    for (const [name, steps] of [
      ['before the first join', ['join 2', 'type 2', 'join 0']],
      ['after both joins', ['join 2', 'join 0', 'type 1']],
      ['after joins from the top', ['join 0', 'join 1', 'type 1']],
      ['before the others know of it', ['join 2', 'type 2', 'exchange', 'join 0']],
    ] as const) {
      test(`a letter typed in joined words shows, typed ${name}, ${order}`, async () => {
        const { alice, carol, join, type, exchange, expectLines } = await open(
          ['c', 'd', 'ef', 'gh'],
          ids
        );
        join(alice, 1);
        for (const step of steps) {
          const [action, index] = step.split(' ');
          if (action === 'join') join(carol, Number(index));
          else if (action === 'type') type(carol, Number(index), 3, 'F');
          else exchange();
        }
        exchange();
        expectLines(['cdefgFh']);
      });
    }

    test(`two people add text after one tab and a join is undone, ${order}`, async () => {
      const { alice, bob, carol, join, type, step, exchange } = await open(['k', 'n>', 'o'], ids);
      type(alice, 1, 2, 'Z');
      join(bob, 0);
      join(carol, 1);
      join(carol, 0);
      step(carol, 'undo');
      exchange();
      const lines = linesOf(alice.store.currentPackage());
      expect(lines).toHaveLength(1);
      expect([...lines[0]!].sort().join('')).toBe('>Zkno');
    });

    test(`a letter typed behind a picture and a tab that undone joins return, ${order}`, async () => {
      const { alice, bob, carol, join, type, step, exchange } = await open(
        ['', 'c', 'f*', '>h'],
        ids
      );
      join(alice, 2);
      exchange();
      join(alice, 0);
      join(bob, 1);
      join(bob, 0);
      step(bob, 'undo');
      join(carol, 1);
      exchange();
      step(carol, 'undo');
      const last = linesOf(carol.store.currentPackage());
      type(carol, last.length - 1, last.at(-1)!.length, 'Q');
      exchange();
      const shown = linesOf(alice.store.currentPackage()).join('');
      expect([...shown].sort().join('')).toBe('*>Qcfh');
    });

    test(`two undos and a split at the same time show each letter once, ${order}`, async () => {
      const { alice, bob, carol, join, split, step, exchange } = await open(
        ['a', 'd', 'f', 'h>', 'kl>'],
        ids
      );
      join(alice, 3);
      join(alice, 0);
      join(carol, 3);
      join(carol, 1);
      exchange();
      split(alice, 1, 1);
      exchange();
      step(alice, 'undo');
      step(alice, 'undo');
      split(bob, 2, 2);
      join(carol, 0);
      exchange();
      const shown = linesOf(alice.store.currentPackage()).join('');
      expect([...shown.replace(/>/g, '')].sort().join('')).toBe('adfhkl');
    });
  }
});
