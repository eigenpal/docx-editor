/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// The first of two paragraphs (w:p, CT_P, ECMA-376 Part 1 §17.3.1.22) ends with a tab
// (w:tab, §17.3.3.32), a break (w:br, CT_Br, §17.3.3.1), or a picture (w:drawing, CT_Drawing,
// §17.3.3.9). Alice joins the paragraphs, Bob types in the joined text, and Alice undoes the
// join. Bob's run (w:r, CT_R, §17.3.2.25) then shows in the second paragraph under an ID with
// that paragraph's tag. A second join copies the ID and removes the paragraph. An edit of that
// run has to go to the paragraph that shows it, not to the one the tag names. After a split,
// the ID has the tags of several paragraphs: of one that is gone, or of live ones that no
// longer show the run.

import { afterEach, describe, expect, setSystemTime, test } from 'bun:test';
import { writeOoxmlPackage, type OoxmlPackage } from '@docx-editor.dev/core/store';
import { BODY, createPeerHarness, walk, zipDocument, type Peer } from './document-peer-support.ts';
import { loadPackage } from './document-support.ts';

const DRAWING = 'http://schemas.openxmlformats.org/drawingml/2006';
const NODES = {
  tab: '<w:tab/>',
  break: '<w:br/>',
  picture:
    `<w:drawing xmlns:wp="${DRAWING}/wordprocessingDrawing" xmlns:a="${DRAWING}/main" ` +
    `xmlns:pic="${DRAWING}/picture"><wp:inline><wp:extent cx="381000" cy="381000"/>` +
    `<wp:docPr id="1" name="P"/><a:graphic><a:graphicData uri="${DRAWING}/picture"><pic:pic>` +
    '<pic:nvPicPr><pic:cNvPr id="1" name="P"/><pic:cNvPicPr/></pic:nvPicPr><pic:blipFill>' +
    '<a:blip r:embed="rId1"/></pic:blipFill><pic:spPr/></pic:pic></a:graphicData></a:graphic>' +
    '</wp:inline></w:drawing>',
};
const r = (content: string) => `<w:r>${content}</w:r>`;
const t = (text: string) => r(`<w:t>${text}</w:t>`);
const p = (...runs: string[]) => `<w:p>${runs.join('')}</w:p>`;

let now = 1_800_000_000_000;
/** Move past the shared undo manager's capture window, so the next edit is its own step. */
function later(): void {
  now += 2_000;
  setSystemTime(new Date(now));
}

/** The text of each paragraph, with `*` for a tab, a break, or a picture. */
function texts(pkg: OoxmlPackage): string[] {
  const found: string[] = [];
  walk(pkg.parts.get(pkg.mainDocumentPart)!.root, (node) => {
    if (node.kind === 'paragraph') found.push('');
    else if (node.kind === 'textValue') found[found.length - 1] += node.value;
    else if (['tab', 'br', 'drawing'].includes(node.localName)) found[found.length - 1] += '*';
  });
  return found;
}

for (const order of [
  { alice: 10, bob: 20, carol: 30 },
  { alice: 20, bob: 10, carol: 5 },
]) {
  describe(`client ids alice ${order.alice}, bob ${order.bob}`, () => {
    const harness = createPeerHarness(
      `repeated-join-${order.alice}`,
      { offlineEditing: true },
      order
    );
    afterEach(() => {
      harness.cleanup();
      setSystemTime();
    });

    /** Both peers show `ab*cCd`, where a second join brought `cCd` back. */
    async function rejoined(node: keyof typeof NODES) {
      const pair = await harness.pair(
        zipDocument(p(t('ab'), r(NODES[node])) + p(t('c'), t('d')) + '<w:sectPr/>')
      );
      const { alice, bob } = pair;
      const shown = (peer: Peer) => texts(harness.packageOf(peer));
      const ids = () => {
        const found: string[] = [];
        walk(harness.packageOf(alice).parts.get('/word/document.xml')!.root, (child) => {
          if (child.kind === 'paragraph') found.push(child.id);
        });
        return found;
      };
      const expectBoth = (expected: string[]) => {
        expect(shown(alice)).toEqual(expected);
        harness.expectConverged(alice, bob);
        for (const peer of [alice, bob]) expect(peer.room.session.status()).toBe('ready');
      };
      const type = (peer: Peer, offset: number, text: string, index = 0) => {
        later();
        const paragraphId = ids()[index]!;
        harness.apply(peer, [{ op: 'insertText', paragraphId, offset, text }], BODY);
      };
      const split = (peer: Peer, offset: number, index = 0) => {
        later();
        const paragraphId = ids()[index]!;
        harness.apply(peer, [{ op: 'splitParagraph', paragraphId, offset }], BODY);
      };
      const join = () => {
        later();
        const [firstId, secondId] = ids();
        harness.apply(
          alice,
          [{ op: 'joinParagraphs', firstId: firstId!, secondId: secondId! }],
          BODY
        );
      };
      join();
      type(bob, 4, 'C');
      expectBoth(['ab*cCd']);
      later();
      expect(alice.room.session.undo()).toBe(true);
      expectBoth(['ab*', 'cCd']);
      join();
      expectBoth(['ab*cCd']);
      return { pair, alice, bob, ids, type, split, expectBoth, shown };
    }

    for (const node of Object.keys(NODES) as (keyof typeof NODES)[]) {
      for (const typist of ['alice', 'bob'] as const) {
        test(`${typist} types in the run that came back, after a ${node}`, async () => {
          const { type, expectBoth, shown, ...peers } = await rejoined(node);
          const other = typist === 'alice' ? 'bob' : 'alice';
          type(peers[typist], 5, 'X');
          expectBoth(['ab*cCXd']);
          type(peers[typist], 6, 'Y');
          type(other === 'bob' ? peers.bob : peers.alice, 7, 'Z');
          expectBoth(['ab*cCXYZd']);

          const carol = await harness.join(peers.bob, 'carol');
          expect(shown(carol)).toEqual(['ab*cCXYZd']);
          type(carol, 8, 'W');
          expectBoth(['ab*cCXYZWd']);
          expect(shown(carol)).toEqual(['ab*cCXYZWd']);
          expect(carol.room.session.undo()).toBe(true);
          expectBoth(['ab*cCXYZd']);
          const saved = writeOoxmlPackage(harness.packageOf(peers.alice));
          expect(texts(loadPackage(saved))).toEqual(['ab*cCXYZd']);

          later();
          expect(peers[other].room.session.undo()).toBe(true);
          expectBoth(['ab*cCXYd']);
          expect(peers[other].room.session.redo()).toBe(true);
          expectBoth(['ab*cCXYZd']);
        });
      }

      for (const at of [1, 2, 3]) {
        test(`typing after a split at ${at}, with a ${node} before the run`, async () => {
          const { alice, bob, type, split, expectBoth, shown } = await rejoined(node);
          const first = 'ab*cCd'.slice(0, at);
          const rest = 'ab*cCd'.slice(at);
          split(alice, at);
          expectBoth([first, rest]);
          const after = 5 - at;
          type(alice, after, 'X', 1);
          expectBoth([first, rest.replace('d', 'Xd')]);
          type(bob, after + 1, 'Y', 1);
          expectBoth([first, rest.replace('d', 'XYd')]);

          const carol = await harness.join(bob, 'carol');
          type(carol, after + 2, 'Z', 1);
          expectBoth([first, rest.replace('d', 'XYZd')]);
          expect(shown(carol)).toEqual(shown(alice));
          later();
          expect(alice.room.session.undo()).toBe(true);
          expectBoth([first, rest.replace('d', 'YZd')]);
        });
      }

      test(`typing after two splits, with a ${node} before the run`, async () => {
        const { alice, bob, type, split, expectBoth } = await rejoined(node);
        split(alice, 1);
        split(alice, 1, 1);
        expectBoth(['a', 'b', '*cCd']);
        type(bob, 3, 'X', 2);
        expectBoth(['a', 'b', '*cCXd']);
        type(alice, 4, 'Y', 2);
        expectBoth(['a', 'b', '*cCXYd']);
      });

      test(`typing after a split and an undo of the join, with a ${node}`, async () => {
        const { alice, bob, type, split, expectBoth, shown } = await rejoined(node);
        split(bob, 2);
        later();
        expect(alice.room.session.undo()).toBe(true);
        const before = shown(alice);
        expect(before.join('')).toBe('ab*cCd');
        const index = before.findIndex((text) => text.includes('C'));
        const after = before[index]!.indexOf('C') + 1;
        type(alice, after, 'X', index);
        type(bob, after + 1, 'Y', index);
        expectBoth(before.map((text) => text.replace('C', 'CXY')));
      });

      test(`both type there at the same time, after a ${node}`, async () => {
        const { pair, alice, bob, type, expectBoth, shown } = await rejoined(node);
        pair.pause();
        type(alice, 5, 'X');
        type(bob, 5, 'Y');
        pair.resume();
        const [text] = shown(alice);
        expect(['ab*cCXYd', 'ab*cCYXd']).toContain(text!);
        expectBoth([text!]);
      });

      test(`one deletes the letter while the other types after it, after a ${node}`, async () => {
        const { pair, alice, bob, ids, type, expectBoth } = await rejoined(node);
        pair.pause();
        type(alice, 5, 'X');
        later();
        harness.apply(bob, [{ op: 'deleteText', paragraphId: ids()[0]!, start: 4, end: 5 }], BODY);
        pair.resume();
        expectBoth(['ab*cXd']);
      });
    }
  });
}
