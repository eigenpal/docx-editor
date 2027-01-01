/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/

// Text beside a picture (`w:drawing`, CT_Drawing, ECMA-376 Part 1 §17.3.3.9) or a tab (`w:tab`,
// §17.3.3.32) can arrive in a run (`w:r`, CT_R, §17.3.2.25) that has no text element (`w:t`,
// CT_Text, §17.3.3.31), so a repair gives it one. When an undo of a join puts such text in two
// paragraphs, each repaired element needs an ID of its own, or no participant can open the room.

import { afterEach, describe, expect, setSystemTime, test } from 'bun:test';
import * as Y from 'yjs';
import {
  readOoxmlPackage,
  writeOoxmlPackage,
  type OoxmlElement,
  type OoxmlPackage,
} from '@docx-editor.dev/core/store';
import { asLogicalId } from '../document/identity.ts';
import { DEFAULT_DOCUMENT_LIMITS } from '../document/limits.ts';
import { InlineIndex } from '../document/paragraph-inline-index.ts';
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

const DRAWINGML = 'http://schemas.openxmlformats.org/drawingml/2006';
const RELATIONSHIPS = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const PICTURE = `<w:drawing xmlns:wp="${DRAWINGML}/wordprocessingDrawing" xmlns:a="${DRAWINGML}/main" xmlns:pic="${DRAWINGML}/picture"><wp:inline><wp:extent cx="381000" cy="381000"/><wp:docPr id="1" name="P"/><wp:cNvGraphicFramePr/><a:graphic><a:graphicData uri="${DRAWINGML}/picture"><pic:pic><pic:nvPicPr><pic:cNvPr id="1" name="P"/><pic:cNvPicPr/></pic:nvPicPr><pic:blipFill><a:blip r:embed="rId1"/><a:stretch><a:fillRect/></a:stretch></pic:blipFill><pic:spPr><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></pic:spPr></pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing>`;
const PARTS = {
  overrides: '<Default Extension="png" ContentType="image/png"/>',
  documentRels: `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="${RELATIONSHIPS}/image" Target="media/image1.png"/></Relationships>`,
  extraXml: { 'word/media/image1.png': 'image' },
};

/** `*` is a picture, `>` is a tab, and `|` is a break (`w:br`, CT_Br, §17.3.3.1). */
const NODES: Readonly<Record<string, string>> = {
  '*': PICTURE,
  '>': '<w:tab/>',
  '|': '<w:br/>',
};
const MARKS: Readonly<Record<string, string>> = { drawing: '*', tab: '>', br: '|' };

const paragraphXml = (line: string): string =>
  `<w:p>${[...line.matchAll(/[*>|]|[^*>|]+/g)]
    .map(([part]) => `<w:r>${NODES[part] ?? `<w:t>${part}</w:t>`}</w:r>`)
    .join('')}</w:p>`;

const paragraphsOf = (pkg: OoxmlPackage): OoxmlElement[] => {
  const found: OoxmlElement[] = [];
  walk(pkg.parts.get('/word/document.xml')!.root, (node) => {
    if (node.kind !== 'textValue' && node.localName === 'p') found.push(node);
  });
  return found;
};

const linesOf = (pkg: OoxmlPackage): string[] =>
  paragraphsOf(pkg).map((paragraph) => {
    let line = '';
    walk(paragraph, (node) => {
      if (node.kind === 'textValue') return;
      line += node.localName === 't' ? nodeText(node) : (MARKS[node.localName] ?? '');
    });
    return line;
  });

const ORDERS = [
  { label: 'ascending client IDs', ids: { alice: 10, bob: 20, carol: 30, late: 40 } },
  { label: 'descending client IDs', ids: { alice: 30, bob: 20, carol: 10, late: 40 } },
  { label: 'the typing participant first', ids: { alice: 20, bob: 10, carol: 30, late: 5 } },
] as const;

async function openRoom(ids: Readonly<Record<string, number>>, lines: readonly string[]) {
  const harness = createPeerHarness('repaired-text-ids', { offlineEditing: true }, ids);
  cleanups.push(harness.cleanup);
  const pair = await harness.pair(
    zipDocument(`${lines.map(paragraphXml).join('')}<w:sectPr/>`, PARTS)
  );
  pair.pause();
  const { alice, bob } = pair;
  const carol = await harness.joinDetached(alice, 'carol');
  const peers = [alice, bob, carol];
  const idAt = (peer: Peer, index: number) => paragraphsOf(harness.packageOf(peer))[index]!.id;
  const sync = (): void => {
    for (let round = 0; round < 2; round += 1)
      for (const { ydoc: from } of peers)
        for (const { ydoc: to } of peers)
          if (from !== to)
            Y.applyUpdate(to, Y.encodeStateAsUpdate(from, Y.encodeStateVector(to)), 'sync');
  };
  const type = (peer: Peer, index: number, offset: number, text: string) =>
    harness.apply(peer, [{ op: 'insertText', paragraphId: idAt(peer, index), offset, text }], BODY);
  return {
    alice,
    bob,
    carol,
    sync,
    type,
    /** Type directly before the first `mark` the participant sees. */
    typeBefore: (peer: Peer, mark: string, text: string): void => {
      const seen = linesOf(harness.packageOf(peer));
      const index = seen.findIndex((line) => line.includes(mark));
      type(peer, index, seen[index]!.indexOf(mark), text);
    },
    /** Type directly after the first `mark` the participant sees. */
    typeAfter: (peer: Peer, mark: string, text: string): void => {
      const seen = linesOf(harness.packageOf(peer));
      const index = seen.findIndex((line) => line.includes(mark));
      type(peer, index, seen[index]!.indexOf(mark) + 1, text);
    },
    join: (peer: Peer, index = 0) =>
      harness.apply(
        peer,
        [{ op: 'joinParagraphs', firstId: idAt(peer, index), secondId: idAt(peer, index + 1) }],
        BODY
      ),
    split: (peer: Peer, index: number, offset: number) =>
      harness.apply(peer, [{ op: 'splitParagraph', paragraphId: idAt(peer, index), offset }], BODY),
    /** Every participant shows `expected`, also after a save, and a new one can open the room. */
    expectLines: async (expected: readonly string[]): Promise<void> => {
      for (const peer of peers) expect(peer.room.session.status()).toBe('ready');
      const late = await harness.join(alice, 'late');
      for (const peer of [...peers, late]) {
        expect(peer.room.session.status()).toBe('ready');
        harness.expectConverged(alice, peer);
        expect(linesOf(harness.packageOf(peer))).toEqual([...expected]);
        const reopened = readOoxmlPackage(writeOoxmlPackage(harness.packageOf(peer)));
        if (!reopened.ok) throw new Error(reopened.reason);
        expect(linesOf(reopened.package)).toEqual([...expected]);
      }
    },
  };
}

for (const { label, ids } of ORDERS) {
  describe(`text beside a picture after an undone join: ${label}`, () => {
    // Bob types `A` after the second paragraph's node while Alice joins the first two.
    test.each([
      { lines: ['a*', 'b*c'], before: 'A', expected: ['a*B', 'b*Ac'] },
      { lines: ['a*', 'b*c'], before: 'b', expected: ['a*B', 'b*Ac'] },
      { lines: ['a>', 'b*c'], before: 'A', expected: ['a>B', 'b*Ac'] },
      { lines: ['a|', 'b*c'], before: 'A', expected: ['a|B', 'b*Ac'] },
    ])('$lines with `B` typed before $before', async ({ lines, before, expected }) => {
      const room = await openRoom(ids, lines);
      room.type(room.bob, 1, 2, 'A');
      room.join(room.alice);
      room.sync();
      room.typeBefore(room.bob, before, 'B');
      room.sync();
      room.alice.room.session.undo();
      room.sync();
      await room.expectLines(expected);
    });

    test('text typed at the same time as the undo', async () => {
      const room = await openRoom(ids, ['a*', 'b*c']);
      room.type(room.bob, 1, 2, 'A');
      room.join(room.alice);
      room.sync();
      room.typeBefore(room.bob, 'A', 'B');
      room.alice.room.session.undo();
      room.sync();
      await room.expectLines(['a*B', 'b*Ac']);
    });

    test('text typed on both sides of a letter joined to a picture', async () => {
      const room = await openRoom(ids, ['*', 'a']);
      room.type(room.bob, 1, 1, 'A');
      room.join(room.alice);
      room.sync();
      room.typeBefore(room.bob, 'a', 'B');
      room.typeBefore(room.bob, 'A', 'C');
      room.sync();
      room.alice.room.session.undo();
      room.sync();
      await room.expectLines(['*B', 'aCA']);
    });

    // The repair is written by the next edit, a second join copies it, and an undo makes it again.
    describe.each(['a*', 'a>', 'a|'])('a repair that an edit wrote, after %s', (line) => {
      const openRepaired = async () => {
        const room = await openRoom(ids, [line, 'b*c']);
        room.type(room.bob, 1, 2, 'Q');
        room.join(room.alice);
        room.sync();
        room.typeBefore(room.bob, 'b', 'R');
        room.sync();
        room.alice.room.session.undo();
        room.sync();
        return room;
      };

      test('two participants', async () => {
        const room = await openRepaired();
        room.typeBefore(room.bob, 'Q', 'E');
        room.sync();
        room.typeAfter(room.alice, 'Q', 'B');
        room.join(room.bob);
        room.sync();
        room.typeAfter(room.alice, 'Q', 'C');
        room.sync();
        room.bob.room.session.undo();
        room.sync();
        await room.expectLines([`${line}B`, 'b*Cc']);
      });

      test('three participants and two undos', async () => {
        const room = await openRepaired();
        room.typeAfter(room.carol, 'Q', 'E');
        room.join(room.alice);
        room.sync();
        room.typeAfter(room.carol, 'Q', 'B');
        room.bob.room.session.undo();
        room.sync();
        room.alice.room.session.undo();
        room.sync();
        await room.expectLines([`${line}E`, 'b*Bc']);
      });
    });
  });
}

for (const { label, ids } of ORDERS) {
  describe(`typing after an undone join and a split: ${label}`, () => {
    for (const mark of Object.keys(NODES)) {
      for (const again of [false, true]) {
        test(`beside ${mark}${again ? ', joined again' : ''}`, async () => {
          const room = await openRoom(ids, [`ab${mark}`, 'cd']);
          const { alice, bob, carol, sync, type, join, split, expectLines } = room;
          const step = (edit: () => void): void => {
            later();
            edit();
            sync();
          };
          step(() => join(alice));
          step(() => type(bob, 0, 4, 'C'));
          step(() => alice.room.session.undo());
          if (again) step(() => join(alice));
          const at = again ? 0 : 1;
          step(() => split(alice, at, again ? 4 : 1));
          step(() => type(bob, at + 1, 1, 'Y'));
          step(() => type(carol, at + 1, 2, 'Z'));
          const first = again ? [`ab${mark}c`] : [`ab${mark}`, 'c'];
          await expectLines([...first, 'CYZd']);
          step(() => join(alice, at));
          await expectLines(again ? [`ab${mark}cCYZd`] : [`ab${mark}`, 'cCYZd']);
        });
      }
    }
  });
}

describe('the ID a repaired text element shows', () => {
  const first = asLogicalId('p1');
  const second = asLogicalId('p2');
  /** Two paragraphs whose text is in the run `R`, with no text element. */
  const openIndex = () => {
    const nodes = new Y.Doc().getMap<Y.Map<unknown>>('nodes');
    const textOf = (id: string): Y.Text => {
      const record = new Y.Map<unknown>();
      nodes.set(id, record);
      const text = new Y.Text();
      record.set('inline', text);
      text.insert(0, 'a', { r: '{"i":"R"}' });
      return text;
    };
    const texts = { first: textOf('p1'), second: textOf('p2') };
    const index = new InlineIndex(
      nodes,
      DEFAULT_DOCUMENT_LIMITS,
      () => false,
      (left, right) => (left < right ? -1 : left > right ? 1 : 0)
    );
    return { index, texts };
  };

  test('follows the ID its run shows in the paragraph', () => {
    const { index } = openIndex();
    expect(index.shownId(first, 'R~t')).toBe('R~t');
    expect(index.shownId(second, 'R~t')).toBe(`${index.shownId(second, 'R')}~t`);
    expect(index.shownId(second, 'R~t')).not.toBe('R~t');
  });

  test('changes, and its paragraph reads again, when another text takes or gives up the ID', () => {
    const { index, texts } = openIndex();
    expect(index.shownId(first, 'R~t')).toBe('R~t');
    index.takeAffected();
    texts.second.format(0, 1, { t: '{"i":"R~t"}' });
    index.paragraphChanged(second);
    expect(index.takeAffected().has(first)).toBe(true);
    expect(index.shownId(first, 'R~t')).not.toBe(index.shownId(second, 'R~t'));
    texts.second.format(0, 1, { t: null });
    index.paragraphChanged(second);
    expect(index.takeAffected().has(first)).toBe(true);
    expect(index.shownId(first, 'R~t')).toBe('R~t');
  });

  test('stays apart from the same derived ID in the text of another paragraph', () => {
    const { index, texts } = openIndex();
    const derived = index.shownId(second, 'R~t');
    index.takeAffected();
    texts.first.format(0, 1, { t: JSON.stringify({ i: derived }) });
    index.paragraphChanged(first);
    expect(index.takeAffected().has(second)).toBe(true);
    expect(index.shownId(first, derived)).toBe(derived);
    expect(index.shownId(second, 'R~t')).not.toBe(derived);
    expect(index.freeId(second, derived)).not.toBe(derived);
    expect(index.owner(index.shownId(second, 'R~t'))).toBe(second);
    texts.first.format(0, 1, { t: null });
    index.paragraphChanged(first);
    expect(index.takeAffected().has(second)).toBe(true);
    expect(index.shownId(second, 'R~t')).toBe(derived);
  });

  test('stays apart when another text names many IDs that the paragraph would take', () => {
    const { index, texts } = openIndex();
    const tag = index.shownId(second, 'R').slice('R'.length);
    const names = Array.from({ length: 200 }, (_, depth) => `Q${tag.repeat(depth)}`);
    for (const name of names) texts.first.insert(0, 'a', { r: JSON.stringify({ i: name }) });
    index.paragraphChanged(first);
    expect(names).not.toContain(index.freeId(second, 'Q'));
  });
});
