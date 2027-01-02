/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
import {
  closePeers,
  converged,
  para,
  peer,
  plainText,
  run,
  savedXml,
  stored,
  sync,
  type Peer,
} from './document-field-peers.ts';
import { zipDocument } from './document-peer-support.ts';
import { afterEach, describe, expect, test } from 'bun:test';
import * as Y from 'yjs';

afterEach(closePeers);

// A control that shows its placeholder (w:showingPlcHdr, CT_SdtPr, ECMA-376 §17.5.2.39).
const HINT = '<w:r><w:rPr><w:rStyle w:val="PlaceholderText"/></w:rPr><w:t>Hint</w:t></w:r>';
const control = (content: string) =>
  '<w:sdt><w:sdtPr><w:showingPlcHdr/><w:text/></w:sdtPr><w:sdtContent>' +
  `${content}</w:sdtContent></w:sdt>`;

const KINDS = [
  // A run-level control (§17.5.2.31) stands in the line, so its text starts at offset 1.
  {
    kind: 'an inline control',
    document: zipDocument(para(run('q') + control(HINT) + run('z'))),
    paragraph: 0,
    start: 1,
  },
  // A block-level control (§17.5.2.29) holds the whole paragraph.
  {
    kind: 'a block control',
    document: zipDocument(para(run('q')) + control(para(HINT)) + para(run('z'))),
    paragraph: 1,
    start: 0,
  },
] as const;

const exchange = (a: Peer, b: Peer) => {
  // What one editor repairs is an update for the other one.
  for (let round = 0; round < 3; round += 1) {
    a.session.flushPendingJournals();
    b.session.flushPendingJournals();
    sync(a, b);
  }
};

/** The text of the document, with `?` where a control says that it shows its placeholder. */
const shown = (xml: string) => plainText(xml.replace(/<w:showingPlcHdr\/>/, '<w:t>?</w:t>'));
const both = async (a: Peer, b: Peer) => shown(await converged(a, b));
const reopened = async (from: Peer) =>
  shown(await savedXml(await peer('Cy', stored(Y.encodeStateAsUpdate(from.ydoc)))));

for (const { kind, document, paragraph, start } of KINDS)
  for (const ids of [
    [11, 22],
    [22, 11],
  ] as const)
    describe(`undo of text in the placeholder of ${kind}, client order ${ids}`, () => {
      const select = ({ editor }: Peer, from: number, to = from) => {
        const surface = editor.surface!;
        const paragraphId = surface.session.paragraphIds()[paragraph]!;
        surface.setSelection({
          anchor: { paragraphId, offset: start + from },
          head: { paragraphId, offset: start + to },
        });
      };
      const type = ({ editor }: Peer, text: string) => editor.surface!.type(text);

      /** Bob typed `Z` in the placeholder, and Ann has it. */
      async function filled() {
        const ann = await peer('Ann', undefined, document, undefined, ids[0]);
        const bob = await peer('Bob', ann, undefined, undefined, ids[1]);
        select(bob, 1);
        type(bob, 'Z');
        exchange(ann, bob);
        expect(await both(ann, bob)).toBe('qZz');
        return { ann, bob };
      }

      const EDITS = [
        ['adds text beside it', (ann: Peer) => (select(ann, 1), type(ann, 'A')), 'qZAz'],
        ['replaces it', (ann: Peer) => (select(ann, 0, 1), type(ann, 'A')), 'qAz'],
      ] as const;

      for (const [name, edit, after] of EDITS) {
        test(`Ann ${name} and leaves`, async () => {
          const { ann, bob } = await filled();
          edit(ann);
          exchange(ann, bob);
          expect(await both(ann, bob)).toBe(after);
          ann.destroy();

          bob.editor.surface!.undo();
          expect(shown(await savedXml(bob))).toBe('qAz');
          expect(await reopened(bob)).toBe('qAz');
          bob.editor.surface!.redo();
          expect(shown(await savedXml(bob))).toBe(after);
          bob.editor.surface!.undo();
          expect(shown(await savedXml(bob))).toBe('qAz');

          // The control holds a value, so the next letter goes beside it.
          select(bob, 1);
          type(bob, '!');
          expect(shown(await savedXml(bob))).toBe('qA!z');
        });

        test(`Ann ${name} and stays`, async () => {
          const { ann, bob } = await filled();
          edit(ann);
          exchange(ann, bob);

          bob.editor.surface!.undo();
          exchange(ann, bob);
          expect(await both(ann, bob)).toBe('qAz');
          // Without a value, the control shows its placeholder.
          ann.editor.surface!.undo();
          exchange(ann, bob);
          expect(await both(ann, bob)).toBe('q?Hintz');
          ann.editor.surface!.redo();
          exchange(ann, bob);
          expect(await both(ann, bob)).toBe('qAz');
          select(ann, 1);
          type(ann, '!');
          exchange(ann, bob);
          expect(await both(ann, bob)).toBe('qA!z');
        });
      }
    });
