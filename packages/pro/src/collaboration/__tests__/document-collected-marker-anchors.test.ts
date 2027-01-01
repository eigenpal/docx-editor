/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// Text can follow the characters before the deleted text it was typed after. A participant
// who suggested a deletion (w:del, ECMA-376 Part 1 §17.13.5.14) keeps the deleted formatting
// markers for undo, and the other participants collect them. A later split of the paragraph
// (w:p, §17.3.1.22) still shows the text in the same place for everyone. The text never goes
// past the start of the paragraph it was typed in, and an undone join takes it back.
import { afterEach, expect, test } from 'bun:test';
import * as Y from 'yjs';
import { reviewModule } from '../../review/review-module.ts';
import {
  closePeers,
  para,
  peer,
  run,
  savedXml,
  stored,
  sync,
  type Peer,
} from './document-field-peers.ts';
import { zipDocument } from './document-peer-support.ts';
import { joinAnchors } from '../document/paragraph-text-identity.ts';

afterEach(closePeers);

const BODY =
  para(
    run('A ') +
      run('in ') +
      '<w:r><w:rPr><w:b/></w:rPr><w:t>Ann</w:t></w:r>' +
      run(' out') +
      run(' Z')
  ) + para(run('end'));

const select = ({ editor }: Peer, paragraph: number, from: number, to = from): void => {
  const paragraphId = editor.surface!.session.paragraphIds()[paragraph]!;
  editor.surface!.setSelection({
    anchor: { paragraphId, offset: from },
    head: { paragraphId, offset: to },
  });
};
const split = (at: Peer, paragraph: number, offset: number): void => {
  select(at, paragraph, offset);
  expect(at.editor.exec({ type: 'splitParagraph' }).ok).toBe(true);
};
/** The text of each paragraph in the saved file. */
const paragraphs = async (at: Peer): Promise<string[]> =>
  (await savedXml(at))
    .split(/<w:p[ >]/)
    .slice(1)
    .map((xml) => [...xml.matchAll(/<w:t(?: [^>]*)?>([^<]*)</g)].map(([, text]) => text).join(''));

for (const [alice, bob] of [
  [11, 22],
  [22, 11],
] as const) {
  for (const order of ['after the edits arrive', 'at the same time'] as const) {
    test(`a split ${order} shows the same text for everyone (${alice}, ${bob})`, async () => {
      const modules = [reviewModule()];
      const a = await peer('Alice', undefined, zipDocument(BODY), undefined, alice, modules);
      const b = await peer('Bob', a, undefined, undefined, bob, modules);
      const exchange = () => {
        for (let round = 0; round < 3; round += 1) {
          sync(a, b);
          sync(b, a);
        }
      };
      exchange();
      split(a, 0, 2);
      b.editor.exec({ type: 'setEditingMode', mode: 'suggesting' });
      select(b, 0, 2, 12);
      b.editor.surface!.deleteBackward();
      b.editor.exec({ type: 'setEditingMode', mode: 'editing' });
      exchange();

      if (order === 'at the same time') split(b, 0, 1);
      select(a, 1, 10);
      expect(a.editor.exec({ type: 'insertText', text: 'Cat' }).ok).toBe(true);
      select(a, 1, 0, 10);
      a.editor.surface!.deleteBackward();
      exchange();
      if (order === 'after the edits arrive') {
        split(b, 0, 1);
        exchange();
      }

      const late = await peer(
        'Late',
        stored(Y.encodeStateAsUpdate(b.ydoc)),
        undefined,
        undefined,
        33
      );
      for (const at of [a, b, late]) {
        expect(await paragraphs(at)).toEqual(['A', ' ', 'Cat Z', 'end']);
      }
    });
  }
}

const BIG_CAR = zipDocument(
  para(run('First ')) +
    para(
      run('The ') +
        '<w:r><w:rPr><w:b/></w:rPr><w:t>big</w:t></w:r>' +
        run(' red ') +
        '<w:r><w:rPr><w:b/></w:rPr><w:t>car</w:t></w:r>'
    ) +
    para(run('end'))
);
for (const [alice, bob] of [
  [11, 22],
  [22, 11],
] as const) {
  for (const count of [3, 11, 14]) {
    test(`an undone join takes back text after ${count} deleted characters (${alice}, ${bob})`, async () => {
      const a = await peer('Alice', undefined, BIG_CAR, undefined, alice);
      const b = await peer('Bob', a, undefined, undefined, bob);
      select(a, 1, 0);
      a.editor.surface!.deleteBackward();
      sync(a, b);
      select(b, 0, 21);
      expect(b.editor.exec({ type: 'insertText', text: 'Cat' }).ok).toBe(true);
      sync(a, b);
      select(b, 0, 21 - count, 21);
      b.editor.surface!.deleteBackward();
      sync(a, b);
      expect(a.editor.exec({ type: 'undo' }).ok).toBe(true);
      sync(a, b);
      const kept = 'The big red car'.slice(0, 15 - count);
      for (const at of [a, b]) {
        expect(await paragraphs(at)).toEqual(['First ', `${kept}Cat`, 'end']);
      }
    });
  }
}

// One person, no concurrent edit: the paragraph before the text is split after its anchor went.
test('text after a short deleted text stays in its paragraph, and a join keeps it', async () => {
  const a = await peer('Alice', undefined, zipDocument(para(run('A in Z')) + para(run('end'))));
  split(a, 0, 2);
  select(a, 1, 2);
  expect(a.editor.exec({ type: 'insertText', text: 'Cat' }).ok).toBe(true);
  select(a, 1, 0, 2);
  a.editor.surface!.deleteBackward();
  split(a, 0, 1);
  expect(await paragraphs(a)).toEqual(['A', ' ', 'Cat Z', 'end']);
  select(a, 2, 0);
  a.editor.surface!.deleteBackward();
  expect(await paragraphs(a)).toEqual(['A', ' Cat Z', 'end']);
});

const type = (at: Peer, paragraph: number, offset: number, text: string): void => {
  select(at, paragraph, offset);
  expect(at.editor.exec({ type: 'insertText', text }).ok).toBe(true);
};
const remove = (at: Peer, paragraph: number, from: number, to: number): void => {
  select(at, paragraph, from, to);
  at.editor.surface!.deleteBackward();
};

test('text typed over a joined text stays when a split moved the text before it', async () => {
  const body = para(run('First part and second')) + para(run('end'));
  const a = await peer('Alice', undefined, zipDocument(body));
  split(a, 0, 11);
  split(a, 0, 5);
  select(a, 1, 0);
  a.editor.surface!.deleteBackward();
  type(a, 0, 9, 'X');
  remove(a, 0, 5, 9);
  expect(await paragraphs(a)).toEqual(['FirstXt ', 'and second', 'end']);
});

test('text typed over new text in an empty paragraph stays in its paragraph', async () => {
  const body = para(run('First part and second')) + para(run('end'));
  const a = await peer('Alice', undefined, zipDocument(body));
  split(a, 0, 11);
  split(a, 0, 11);
  type(a, 1, 0, 'The next');
  select(a, 1, 0);
  a.editor.surface!.deleteBackward();
  type(a, 0, 14, 'X');
  remove(a, 0, 11, 14);
  expect(await paragraphs(a)).toEqual(['First part X next', 'and second', 'end']);
});

for (const splits of [1, 2])
  test(`an undone deletion before ${splits} splits takes no text back`, async () => {
    const a = await peer('Alice', undefined, zipDocument(para(run('A in Z')) + para(run('end'))));
    split(a, 0, 2);
    type(a, 1, 2, 'Cat');
    remove(a, 1, 0, 2);
    if (splits === 2) split(a, 0, 1);
    remove(a, splits - 1, 0, splits === 1 ? 2 : 1);
    expect(a.editor.exec({ type: 'undo' }).ok).toBe(true);
    const before = splits === 1 ? ['A '] : ['A', ' '];
    expect(await paragraphs(a)).toEqual([...before, 'Cat Z', 'end']);
    select(a, splits, 0);
    a.editor.surface!.deleteBackward();
    expect(await paragraphs(a)).toEqual([...before.slice(0, -1), `${before.at(-1)}Cat Z`, 'end']);
  });

const HELLO = zipDocument(para(run('Hello big red car')) + para(run('end')));
/** Edits that leave copies of `red car` in the paragraph, before the concurrent edits. */
const FIRST = {
  'a new paragraph was joined back': (at: Peer) => {
    split(at, 0, 10);
    select(at, 1, 0);
    at.editor.surface!.deleteBackward();
  },
  'a deletion was undone': (at: Peer) => {
    remove(at, 0, 10, 13);
    expect(at.editor.exec({ type: 'undo' }).ok).toBe(true);
  },
};
for (const [alice, bob] of [
  [11, 22],
  [22, 11],
] as const) {
  for (const [name, first] of Object.entries(FIRST)) {
    test(`text goes with its paragraph in a concurrent split after ${name} (${alice}, ${bob})`, async () => {
      const a = await peer('Alice', undefined, HELLO, undefined, alice);
      const b = await peer('Bob', a, undefined, undefined, bob);
      first(a);
      sync(a, b);
      split(a, 0, 6);
      type(b, 0, 12, 'X');
      remove(b, 0, 10, 12);
      sync(a, b);
      const late = await peer(
        'Late',
        stored(Y.encodeStateAsUpdate(b.ydoc)),
        undefined,
        undefined,
        33
      );
      for (const at of [a, b, late]) {
        expect(await paragraphs(at)).toEqual(['Hello ', 'big Xd car', 'end']);
      }
      select(a, 1, 0);
      a.editor.surface!.deleteBackward();
      sync(a, b);
      for (const at of [a, b]) expect(await paragraphs(at)).toEqual(['Hello big Xd car', 'end']);
    });
  }

  test(`text goes back with its paragraph when one of two adjacent joins is undone (${alice}, ${bob})`, async () => {
    const body = zipDocument(para(run('One')) + para(run('Two')) + para(run('Six')));
    const a = await peer('Alice', undefined, body, undefined, alice);
    const b = await peer('Bob', a, undefined, undefined, bob);
    select(a, 1, 0);
    a.editor.surface!.deleteBackward();
    select(b, 2, 0);
    b.editor.surface!.deleteBackward();
    sync(a, b);
    type(b, 0, 8, 'E');
    remove(b, 0, 7, 8);
    sync(a, b);
    expect(a.editor.exec({ type: 'undo' }).ok).toBe(true);
    sync(a, b);
    for (const at of [a, b]) expect(await paragraphs(at)).toEqual(['One', 'TwoSEx']);
  });
}

test('the search behind an anchor stops at the same character when markers were collected', () => {
  const kept = new Y.Doc({ gc: false });
  const collected = new Y.Doc();
  kept.clientID = 11;
  const text = kept.getText('p');
  // Bold on every second character: a marker stands before and after each of those.
  for (let at = 0; at < 30; at += 1) text.insert(at, 'x', at % 2 ? { b: true } : { b: null });
  text.insert(30, 'y', { b: null });
  const last = `11:${Y.getState(kept.store, 11) - 1}`;
  text.delete(0, 31);
  Y.applyUpdate(collected, Y.encodeStateAsUpdate(kept));

  const characters = new Set<string>();
  for (const item of kept.store.clients.get(11)!) {
    if (item instanceof Y.Item && item.content instanceof Y.ContentString) {
      for (let at = 0; at < item.length; at += 1) characters.add(`11:${item.id.clock + at}`);
    }
  }
  const search = (doc: Y.Doc) =>
    joinAnchors(doc.getText('p'), last).filter((identity) => characters.has(identity));
  expect(search(kept).length).toBeGreaterThan(1);
  expect(search(collected)).toEqual(search(kept));
});
