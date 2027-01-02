/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// A suggestion in a placeholder whose text has no placeholder style. Only `w:showingPlcHdr`
// (CT_SdtPr, ECMA-376 Part 1, §17.5.2.39) says that the text is a placeholder, so the control
// keeps the flag until an acceptance. Another person's text goes beside the suggestion.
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
import { findNode, type OoxmlNode } from '@docx-editor.dev/core/store';
import { afterEach, describe, expect, test } from 'bun:test';
import * as Y from 'yjs';

afterEach(closePeers);

const HINT = para(run('Hint'));
const control = (content: string) =>
  `<w:sdt><w:sdtPr><w:showingPlcHdr/><w:richText/></w:sdtPr><w:sdtContent>${content}` +
  '</w:sdtContent></w:sdt>';
const cell = (content: string) =>
  `<w:tc><w:tcPr><w:tcW w:w="2000" w:type="dxa"/></w:tcPr>${content}</w:tc>`;
const table = (rows: string) =>
  `<w:tbl><w:tblPr/><w:tblGrid><w:gridCol w:w="2000"/></w:tblGrid>${rows}</w:tbl>`;
const documentOf = (content: string) => zipDocument(para(run('q')) + content + para(run('z')));

const INLINE = 'an inline control';
const KINDS = [
  [INLINE, documentOf(para(control(run('Hint'))))],
  ['a block control', documentOf(control(HINT))],
  ['a cell control', documentOf(table(`<w:tr>${control(cell(HINT))}</w:tr>`))],
  ['a row control', documentOf(table(control(`<w:tr>${cell(HINT)}</w:tr>`)))],
] as const;
const EDITS = [
  ['text', 'Hey', ({ editor }: Peer) => editor.surface!.type('Hey')],
  ['a tab', '→', ({ editor }: Peer) => editor.surface!.insertTab()],
] as const;

const exchange = (a: Peer, b: Peer) => {
  for (let round = 0; round < 3; round += 1) {
    a.session.flushPendingJournals();
    b.session.flushPendingJournals();
    sync(a, b);
  }
};
/** The text, with `?` for the flag and without struck text. */
const shown = (xml: string) =>
  plainText(
    xml
      .replace(/<w:showingPlcHdr\/>/g, '<w:t>?</w:t>')
      .replace(/<w:tab\/>/g, '<w:t>→</w:t>')
      .replace(/<w:del [\s\S]*?<\/w:del>/g, '')
  ).replace(/\s/g, '');
const decide = ({ editor }: Peer, decision: 'accept' | 'reject') =>
  expect(editor.surface!.session.applyTreeOps([{ op: `${decision}AllRevisions` }]).committed).toBe(
    true
  );
const both = async (a: Peer, b: Peer) => shown(await converged(a, b));
const reopened = async (from: Peer) =>
  shown(await savedXml(await peer('Cy', stored(Y.encodeStateAsUpdate(from.ydoc)))));

function lengthOf(node: OoxmlNode | null): number {
  if (!node) return 0;
  if (node.kind === 'textValue') return node.value.length;
  if (node.localName === 'tab') return 1;
  return node.children.reduce((sum, child) => sum + lengthOf(child), 0);
}
function caret({ editor }: Peer, offset?: number) {
  const { session, setSelection } = editor.surface!;
  const paragraphId = session.paragraphIds()[1]!;
  const point = {
    paragraphId,
    offset: offset ?? lengthOf(findNode(session.part(), paragraphId)),
  };
  setSelection({ anchor: point, head: point });
}
const typeAtEnd = (at: Peer, text: string) => {
  caret(at);
  at.editor.surface!.type(text);
};

for (const [kind, bytes] of KINDS)
  for (const ids of [
    [11, 22],
    [22, 11],
  ] as const)
    // A tab goes behind an inline control, which then keeps its placeholder.
    describe.each(EDITS.filter(([name]) => kind !== INLINE || name === 'text'))(
      `%s suggested in ${kind}, client order ${ids}`,
      (_, value, edit) => {
        async function suggested() {
          const ann = await peer('Ann', undefined, bytes, undefined, ids[0]);
          const bob = await peer('Bob', ann, undefined, undefined, ids[1]);
          ann.editor.surface!.setEditingMode('suggest');
          caret(ann, 1);
          edit(ann);
          exchange(ann, bob);
          return { ann, bob };
        }

        test('stays beside text that another person types', async () => {
          const { ann, bob } = await suggested();
          expect(await both(ann, bob)).toBe(`q?${value}z`);
          typeAtEnd(bob, 'zx');
          exchange(ann, bob);
          expect(await both(ann, bob)).toBe(`q${value}zxz`);
          expect(await reopened(ann)).toBe(`q${value}zxz`);
          bob.editor.surface!.undo();
          exchange(ann, bob);
          expect(await both(ann, bob)).toBe(`q?${value}z`);
          bob.editor.surface!.redo();
          exchange(ann, bob);
          expect(await both(ann, bob)).toBe(`q${value}zxz`);
          decide(bob, 'accept');
          exchange(ann, bob);
          expect(await both(ann, bob)).toBe(`q${value}zxz`);
        });

        test('is the value after an acceptance', async () => {
          const { ann, bob } = await suggested();
          decide(bob, 'accept');
          exchange(ann, bob);
          expect(await both(ann, bob)).toBe(`q${value}z`);
          typeAtEnd(bob, '!');
          exchange(ann, bob);
          expect(await both(ann, bob)).toBe(`q${value}!z`);
        });

        test('gives the placeholder back after a rejection', async () => {
          const { ann, bob } = await suggested();
          decide(bob, 'reject');
          exchange(ann, bob);
          expect(await both(ann, bob)).toBe('q?Hintz');
          expect(await reopened(bob)).toBe('q?Hintz');
          typeAtEnd(bob, '!');
          exchange(ann, bob);
          expect(await both(ann, bob)).toBe('q!z');
        });

        test('gives the placeholder back after an undo', async () => {
          const { ann, bob } = await suggested();
          for (let round = 0; round < 2; round += 1) {
            for (let step = 0; step < 3; step += 1) ann.editor.surface!.undo();
            exchange(ann, bob);
            expect(await both(ann, bob)).toBe('q?Hintz');
            for (let step = 0; step < 3; step += 1) ann.editor.surface!.redo();
            exchange(ann, bob);
            expect(await both(ann, bob)).toBe(`q?${value}z`);
          }
        });

        test('an undo of it keeps the text of the other person', async () => {
          const { ann, bob } = await suggested();
          typeAtEnd(bob, 'zx');
          exchange(ann, bob);
          ann.editor.surface!.undo();
          exchange(ann, bob);
          typeAtEnd(bob, '!');
          exchange(ann, bob);
          expect(await both(ann, bob)).toContain('zx!z');
          expect(await reopened(bob)).toContain('zx!z');
        });

        test('stays when the other person types at the same time', async () => {
          const ann = await peer('Ann', undefined, bytes, undefined, ids[0]);
          const bob = await peer('Bob', ann, undefined, undefined, ids[1]);
          ann.editor.surface!.setEditingMode('suggest');
          caret(ann, 1);
          edit(ann);
          caret(bob, 1);
          bob.editor.surface!.type('zx');
          exchange(ann, bob);
          const texts = async () => {
            const text = await both(ann, bob);
            expect(text).toContain(value);
            expect(text).toContain('zx');
          };
          await texts();
          typeAtEnd(bob, '!');
          exchange(ann, bob);
          await texts();
        });
      }
    );
