/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
/**
 * Two people delete overlapping parts of one text (`w:t`, CT_Text, ECMA-376 Part 1 §17.3.3.31)
 * and both undo. Each undo puts back what its author deleted, so the paragraph holds the
 * shared part twice and shows it once. The text behind the hidden copy stays behind all of the
 * text that the undos put back, in a paragraph and in a content control (`w:sdt`, CT_SdtRun,
 * §17.5.2.31).
 */
import { afterEach, describe, expect, setSystemTime, test } from 'bun:test';
import * as Y from 'yjs';
import {
  createPeerHarness,
  nodeText,
  walk,
  zipDocument,
  type Peer,
} from './document-peer-support.ts';

const run = (text: string): string => `<w:r><w:t xml:space="preserve">${text}</w:t></w:r>`;
const control = (content: string): string =>
  `<w:sdt><w:sdtPr><w:id w:val="7"/><w:text/></w:sdtPr><w:sdtContent>${content}</w:sdtContent></w:sdt>`;
const PLACES = [
  ['one run', run('A Redwood Z')],
  ['three runs', run('A Re') + run('dwo') + run('od Z')],
  ['a content control', run('A ') + control(run('Redwood')) + run(' Z')],
] as const;

/** What Alice and Bob delete of `A Redwood Z`. */
const DELETIONS = [
  ['the start and the end', [2, 6], [4, 9]],
  ['almost the same word', [2, 4], [3, 9]],
  ['the end and the start', [4, 9], [2, 6]],
  ['a part inside the other', [2, 9], [4, 6]],
] as const;

/** The body's first paragraph, and the text in its content controls. */
function shown(peer: Peer): { text: string; controls: string[] } {
  let text: string | undefined;
  const controls: string[] = [];
  walk(peer.store.bodyStore().part.root, (node) => {
    if (node.kind === 'paragraph') text ??= nodeText(node);
    if (node.kind !== 'textValue' && node.localName === 'sdtContent') controls.push(nodeText(node));
  });
  return { text: text ?? '', controls };
}

function exchange(peers: readonly Peer[]): void {
  for (let round = 0; round < 2; round += 1)
    for (const from of peers)
      for (const to of peers)
        if (from !== to)
          Y.applyUpdate(
            to.ydoc,
            Y.encodeStateAsUpdate(from.ydoc, Y.encodeStateVector(to.ydoc)),
            'relay'
          );
}

for (const [order, clients] of [
  ['Alice first', { alice: 101, bob: 202, late: 303 }],
  ['Bob first', { alice: 202, bob: 101, late: 303 }],
] as const) {
  describe(`undos of overlapping deletions (${order})`, () => {
    const harness = createPeerHarness(`overlapping-deletion-undos-${order}`, {}, clients);
    let now = 1_800_000_000_000;
    /** Each step is its own undo step. */
    const later = (): void => void setSystemTime(new Date((now += 2000)));
    afterEach(() => {
      harness.cleanup();
      setSystemTime();
    });

    for (const [place, content] of PLACES)
      for (const [name, first, second] of DELETIONS)
        for (const undone of ['Alice', 'Bob'] as const)
          test(`${place}, ${name}, ${undone} undoes first`, async () => {
            const { alice, bob, pause } = await harness.pair(
              zipDocument(`<w:p>${content}</w:p><w:p>${run('End')}</w:p><w:sectPr/>`)
            );
            pause();
            const peers = [alice, bob];
            const before = shown(alice);
            expect(before.text).toBe('A Redwood Z');
            expect(before.controls).toEqual(content.includes('w:sdt') ? ['Redwood'] : []);
            const remove = (peer: Peer, [start, end]: readonly [number, number]): void => {
              later();
              const paragraphId = harness.paragraphIdAt(peer, 0);
              harness.apply(peer, [{ op: 'deleteText', paragraphId, start, end }]);
            };
            const step = (peer: Peer, redo = false): void => {
              later();
              if (redo) peer.room.session.redo();
              else peer.room.session.undo();
              exchange(peers);
              expect(shown(alice)).toEqual(shown(bob));
            };
            remove(alice, first);
            remove(bob, second);
            exchange(peers);
            const [one, two] = undone === 'Alice' ? [alice, bob] : [bob, alice];
            step(one);
            step(two);
            expect(shown(alice)).toEqual(before);

            // The same after a redo and another undo, and for a person who joins then.
            step(two, true);
            step(two);
            expect(shown(alice)).toEqual(before);
            harness.expectConverged(alice, bob);
            const late = await harness.join(alice, 'late');
            expect(shown(late)).toEqual(before);

            // Text typed behind the word stays there.
            later();
            harness.apply(bob, [
              {
                op: 'insertText',
                paragraphId: harness.paragraphIdAt(bob, 0),
                offset: 10,
                text: 'and ',
              },
            ]);
            exchange(peers);
            expect(shown(alice).text).toBe('A Redwood and Z');
            expect(shown(bob)).toEqual(shown(alice));
          });

    test('text typed between the two undos stays behind the deleted text', async () => {
      const { alice, bob, pause } = await harness.pair(
        zipDocument(`<w:p>${run('abcde')}</w:p><w:p>${run('End')}</w:p><w:sectPr/>`)
      );
      const late = await harness.joinDetached(alice, 'late');
      pause();
      const peers = [alice, bob, late];
      exchange(peers);
      const edit = (peer: Peer, op: 'deleteText' | 'insertText', from: number): void => {
        later();
        const paragraphId = harness.paragraphIdAt(peer, 0);
        harness.apply(peer, [
          op === 'insertText'
            ? { op, paragraphId, offset: from, text: 'X' }
            : { op, paragraphId, start: 1, end: from },
        ]);
      };
      edit(alice, 'deleteText', 3);
      edit(bob, 'deleteText', 5);
      exchange(peers);
      later();
      bob.room.session.undo();
      exchange(peers);
      expect(shown(late).text).toBe('ade');
      edit(late, 'insertText', 3);
      exchange(peers);
      later();
      alice.room.session.undo();
      exchange(peers);
      for (const peer of peers) expect(shown(peer).text).toBe('abcdeX');
    });
  });
}
