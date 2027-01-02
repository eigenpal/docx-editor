/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
/**
 * A control (`w:sdt`, ECMA-376 Part 1 §17.5.2.31) keeps a value when one participant undoes the
 * suggestion for it while another accepts that suggestion.
 */
import { afterEach, describe, expect, test } from 'bun:test';
import { reviewModule } from '../../review/review-module.ts';
import { zipDocument } from './document-peer-support.ts';
import {
  closePeers,
  converged,
  para,
  peer,
  plainText,
  run,
  sync,
  type Peer,
} from './document-field-peers.ts';
afterEach(closePeers);

const LIST = `<w:dropDownList>${['Ann', 'Bea', 'Cat', 'Dan'].map((name) => `<w:listItem w:displayText="${name}" w:value="${name}"/>`).join('')}</w:dropDownList>`;
const INLINE = `${run('A ')}<w:sdt><w:sdtPr>${LIST}</w:sdtPr><w:sdtContent>${run('Ann')}</w:sdtContent></w:sdt>${run(' Z')}`;
const SHAPES = {
  'in a line': zipDocument(para(INLINE) + para(run('end'))),
  'around a paragraph': zipDocument(
    `<w:sdt><w:sdtPr>${LIST}</w:sdtPr><w:sdtContent>${para(run('Ann'))}</w:sdtContent></w:sdt>${para(run('end'))}`
  ),
};
const ORDERS = [
  [11, 22, 33],
  [22, 11, 33],
  [33, 22, 11],
] as const;

const exchange = (...people: Peer[]): void => {
  for (let round = 0; round < 4; round += 1)
    for (const a of people) for (const b of people) if (a !== b) sync(a, b);
};
const mode = (person: Peer, name: 'suggesting' | 'editing'): void =>
  void expect(person.editor.exec({ type: 'setEditingMode', mode: name }).ok).toBe(true);
const suggest = (person: Peer, value: string): void => {
  mode(person, 'suggesting');
  const surface = person.editor.surface!;
  expect(surface.contentControls.setValue(surface.layout().contentControls![0]!.id, value)).toBe(
    true
  );
  mode(person, 'editing');
};
const all = (person: Peer, op: 'acceptAllRevisions' | 'rejectAllRevisions'): void =>
  void expect(person.editor.surface!.session.applyTreeOps([{ op }]).committed).toBe(true);
const undo = (person: Peer): void => person.editor.surface!.undo();
const redo = (person: Peer): void => person.editor.surface!.redo();
const controls = (xml: string): string[] =>
  [...xml.matchAll(/<w:sdt>.*?<\/w:sdt>/gs)].map(([control]) => plainText(control));

async function people(bytes: Uint8Array, clients: readonly number[]): Promise<Peer[]> {
  const list: Peer[] = [];
  for (const [index, client] of clients.entries())
    list.push(
      await peer(`P${index}`, list[0], index ? undefined : bytes, undefined, client, [
        reviewModule(),
      ])
    );
  exchange(...list);
  return list;
}

for (const [shape, bytes] of Object.entries(SHAPES))
  for (const clients of ORDERS)
    describe(`a control ${shape}, clients ${clients.join(', ')}`, () => {
      test('one undoes the suggestion while another accepts it', async () => {
        const [a, b] = (await people(bytes, clients.slice(0, 2))) as [Peer, Peer];
        suggest(a, 'Bea');
        exchange(a, b);
        undo(a);
        all(b, 'acceptAllRevisions');
        exchange(a, b);
        expect(controls(await converged(a, b))).toEqual(['Bea']);
        redo(a);
        exchange(a, b);
        expect(controls(await converged(a, b))).toEqual(['Bea']);
      });

      test('two participants accept it', async () => {
        const [a, b, c] = (await people(bytes, clients)) as [Peer, Peer, Peer];
        suggest(a, 'Bea');
        exchange(a, b, c);
        undo(a);
        all(b, 'acceptAllRevisions');
        all(c, 'acceptAllRevisions');
        exchange(a, b, c);
        expect(controls(await converged(a, b))).toEqual(['Bea']);
        await converged(b, c);
      });

      test('the undo of the accept brings the old value back', async () => {
        const [a, b] = (await people(bytes, clients.slice(0, 2))) as [Peer, Peer];
        suggest(a, 'Bea');
        exchange(a, b);
        undo(a);
        all(b, 'acceptAllRevisions');
        exchange(a, b);
        undo(b);
        exchange(a, b);
        expect(controls(await converged(a, b))).toEqual(['Ann']);
      });

      test('the author deletes the value after the accept, and it stays deleted', async () => {
        for (const batched of [false, true]) {
          const [a, b] = (await people(bytes, clients.slice(0, 2))) as [Peer, Peer];
          suggest(a, 'Bea');
          exchange(a, b);
          all(b, 'acceptAllRevisions');
          sync(b, a);
          if (!batched) exchange(a, b);
          const { surface } = a.editor;
          const paragraphId = surface!.session.paragraphIds()[0]!;
          const from = shape === 'in a line' ? 2 : 0;
          surface!.setSelection({
            anchor: { paragraphId, offset: from },
            head: { paragraphId, offset: from + 3 },
          });
          surface!.deleteBackward();
          exchange(a, b);
          expect(controls(await converged(a, b)).join()).not.toMatch(/Ann|Bea/);
        }
      });

      test('an undo after the accept keeps the accepted value', async () => {
        const [a, b] = (await people(bytes, clients.slice(0, 2))) as [Peer, Peer];
        suggest(a, 'Bea');
        exchange(a, b);
        all(b, 'acceptAllRevisions');
        exchange(a, b);
        undo(a);
        exchange(a, b);
        expect(controls(await converged(a, b))).toEqual(['Bea']);
      });

      test('a reject beside the undo leaves the old value', async () => {
        const [a, b] = (await people(bytes, clients.slice(0, 2))) as [Peer, Peer];
        suggest(a, 'Bea');
        exchange(a, b);
        undo(a);
        all(b, 'rejectAllRevisions');
        exchange(a, b);
        expect(controls(await converged(a, b))).toEqual(['Ann']);
      });
    });
