/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// A suggestion in a placeholder (`w:showingPlcHdr`, CT_SdtPr, ECMA-376 Part 1, §17.5.2.39) of a
// block, cell or row control (§§17.5.2.29, 17.5.2.32, 17.5.2.30) strikes the placeholder and drops
// its flag. Another person can add text to this value. An undo of the suggestion must not show the
// placeholder beside that text, because the next letter would replace both.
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

const HINT = '<w:r><w:rPr><w:rStyle w:val="PlaceholderText"/></w:rPr><w:t>Hint</w:t></w:r>';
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
  [INLINE, documentOf(para(control(HINT)))],
  ['a block control', documentOf(control(para(HINT)))],
  ['a cell control', documentOf(table(`<w:tr>${control(cell(para(HINT)))}</w:tr>`))],
  ['a row control', documentOf(table(control(`<w:tr>${cell(para(HINT))}</w:tr>`)))],
] as const;
const EDITS = [
  ['text', (ann: Peer) => ann.editor.surface!.type('Hey')],
  ['a tab', (ann: Peer) => ann.editor.surface!.insertTab()],
  ['a line break', (ann: Peer) => ann.editor.surface!.insertLineBreak()],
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
      .replace(/<w:br\/>/g, '<w:t>/</w:t>')
      .replace(/<w:del [\s\S]*?<\/w:del>/g, '')
  ).replace(/\s/g, '');
const both = async (a: Peer, b: Peer) => shown(await converged(a, b));
const reopened = async (from: Peer) =>
  shown(await savedXml(await peer('Cy', stored(Y.encodeStateAsUpdate(from.ydoc)))));

/** The offsets that a node takes: its characters, tabs and breaks, struck ones too. */
function lengthOf(node: OoxmlNode | null): number {
  if (!node) return 0;
  if (node.kind === 'textValue') return node.value.length;
  if (node.localName === 'tab' || node.localName === 'br') return 1;
  return node.children.reduce((sum, child) => sum + lengthOf(child), 0);
}

/** Put the caret at the end of the control's paragraph, or at `offset`. */
function caret({ editor }: Peer, offset?: number, paragraph = 1) {
  const surface = editor.surface!;
  const paragraphId = surface.session.paragraphIds()[paragraph]!;
  const end = offset ?? lengthOf(findNode(surface.session.part(), paragraphId));
  const point = { paragraphId, offset: end };
  surface.setSelection({ anchor: point, head: point });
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
    describe.each(EDITS)(`undo of %s suggested in ${kind}, client order ${ids}`, (name, edit) => {
      // A tab and a break go behind an inline control, and so does the text typed after them.
      const placeholder = kind === INLINE && name !== 'text' ? '?Hint' : '';
      async function suggested() {
        const ann = await peer('Ann', undefined, bytes, undefined, ids[0]);
        const bob = await peer('Bob', ann, undefined, undefined, ids[1]);
        ann.editor.surface!.setEditingMode('suggest');
        caret(ann, 1);
        edit(ann);
        exchange(ann, bob);
        return { ann, bob };
      }

      for (const accepts of [false, true])
        test(`keeps text typed ${accepts ? 'after' : 'before'} the acceptance`, async () => {
          const { ann, bob } = await suggested();
          if (accepts) bob.editor.exec({ type: 'acceptAllRevisions' });
          typeAtEnd(bob, 'zx');
          exchange(ann, bob);
          ann.editor.surface!.undo();
          exchange(ann, bob);
          expect(await both(ann, bob)).toBe(`q${placeholder}zxz`);
          expect(await reopened(bob)).toBe(`q${placeholder}zxz`);
          typeAtEnd(bob, '!');
          exchange(ann, bob);
          expect(await both(ann, bob)).toBe(`q${placeholder}zx!z`);
        });

      test('a redo shows the suggestion beside the text, and an undo removes it again', async () => {
        const { ann, bob } = await suggested();
        typeAtEnd(bob, 'zx');
        exchange(ann, bob);
        const before = await both(ann, bob);
        for (let round = 0; round < 2; round += 1) {
          ann.editor.surface!.undo();
          exchange(ann, bob);
          expect(await both(ann, bob)).toBe(`q${placeholder}zxz`);
          ann.editor.surface!.redo();
          exchange(ann, bob);
          expect(await both(ann, bob)).toBe(before);
        }
      });

      test('the placeholder shows again when the text goes', async () => {
        const { ann, bob } = await suggested();
        typeAtEnd(bob, 'zx');
        exchange(ann, bob);
        ann.editor.surface!.undo();
        exchange(ann, bob);
        bob.editor.surface!.undo();
        exchange(ann, bob);
        expect(await both(ann, bob)).toBe('q?Hintz');
        bob.editor.surface!.redo();
        exchange(ann, bob);
        expect(await both(ann, bob)).toBe(`q${placeholder}zxz`);
      });

      test('crossed decisions keep the text of both', async () => {
        const { ann, bob } = await suggested();
        ann.editor.surface!.setEditingMode('edit');
        ann.editor.exec({ type: 'acceptAllRevisions' });
        bob.editor.exec({ type: 'rejectAllRevisions' });
        exchange(ann, bob);
        typeAtEnd(bob, 'zx');
        exchange(ann, bob);
        expect(await both(ann, bob)).toContain('zx');
        for (let step = 0; step < 2; step += 1) {
          ann.editor.surface!.undo();
          exchange(ann, bob);
          expect(await both(ann, bob)).toContain('zx');
        }
        typeAtEnd(bob, '!');
        exchange(ann, bob);
        expect(await both(ann, bob)).toContain('zx!');
      });
    });

// One flag covers all the cells of a row control (§17.5.2.30).
test('an undo in one cell of a row control keeps text that another person typed in the next', async () => {
  const row = control(`<w:tr>${cell(para(HINT))}${cell('<w:p/>')}</w:tr>`);
  const ann = await peer('Ann', undefined, documentOf(table(row)));
  const bob = await peer('Bob', ann);
  ann.editor.surface!.setEditingMode('suggest');
  caret(ann, 1);
  ann.editor.surface!.type('Hey');
  exchange(ann, bob);
  caret(bob, 0, 2);
  bob.editor.surface!.type('zx');
  exchange(ann, bob);
  ann.editor.surface!.undo();
  exchange(ann, bob);
  expect(await both(ann, bob)).toBe('qzxz');
  caret(bob, 2, 2);
  bob.editor.surface!.type('!');
  exchange(ann, bob);
  expect(await both(ann, bob)).toBe('qzx!z');
  bob.editor.surface!.undo();
  bob.editor.surface!.undo();
  exchange(ann, bob);
  expect(await both(ann, bob)).toBe('q?Hintz');
});

/**
 * Edits of two people: `a` is Ann and `b` is Bob. `undo` and `redo` take all their steps, `undo1`
 * takes one, `=` exchanges, and other text is typed at the end.
 */
async function play(bytes: Uint8Array, ids: readonly [number, number], script: string) {
  const ann = await peer('Ann', undefined, bytes, undefined, ids[0]);
  const bob = await peer('Bob', ann, undefined, undefined, ids[1]);
  const states: string[] = [];
  for (const word of script.split(' ')) {
    if (word === '=') {
      exchange(ann, bob);
      states.push(await both(ann, bob));
      continue;
    }
    const at = word.startsWith('a:') ? ann : bob;
    const edit = word.slice(2);
    const surface = at.editor.surface!;
    if (edit === 'suggest') surface.setEditingMode('suggest');
    else if (edit === 'undo1') surface.undo();
    else if (edit === 'undo') for (let step = 0; step < 4; step += 1) surface.undo();
    else if (edit === 'redo') for (let step = 0; step < 4; step += 1) surface.redo();
    else typeAtEnd(at, edit);
  }
  return states;
}

for (const [kind, bytes] of KINDS)
  for (const ids of [
    [11, 22],
    [22, 11],
  ] as const)
    describe(`placeholder of ${kind}, client order ${ids}`, () => {
      // Ann's redo hides the placeholder text, so Bob's undo returns only the flag.
      test('a flag that came back without its text shows again with it', async () => {
        const states = await play(
          bytes,
          ids,
          'b:Z = a:A = b:undo1 = a:undo = a:redo = b:redo = b:undo1 = a:undo ='
        );
        expect(states.slice(-3)).toEqual(['qZAz', 'qAz', 'q?Hintz']);
      });

      test.each(['', 'a:suggest '])(
        'two crossed undos return it with its flag: %s',
        async (mode) => {
          expect((await play(bytes, ids, `${mode}a:A b:B = a:undo b:undo =`)).at(-1)).toBe(
            'q?Hintz'
          );
        }
      );

      test('two undos return it after more text was typed beside a suggestion', async () => {
        const states = await play(bytes, ids, 'a:suggest a:A b:B = b:C = a:undo = b:undo =');
        expect(states.slice(-2)).toEqual(['qBCz', 'q?Hintz']);
      });

      test('an undo of the other edit keeps the flag beside a suggestion', async () => {
        expect((await play(bytes, ids, 'a:suggest b:B a:A = b:undo = a:undo =')).at(-1)).toBe(
          'q?Hintz'
        );
      });

      test('the next letter keeps text typed during an undo', async () => {
        const states = await play(
          bytes,
          ids,
          'a:suggest a:Hey = b:zx a:undo = a:redo = a:undo = b:! ='
        );
        expect(states.slice(-2)).toEqual(['qzxz', 'qzx!z']);
      });

      test('it returns when text typed beside it was replaced with it', async () => {
        const states = await play(
          bytes,
          ids,
          'a:A = a:undo b:B = a:C a:undo1 = a:redo = b:D = a:undo b:undo ='
        );
        expect(states.at(-1)).toBe('q?Hintz');
      });
    });
