/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
/**
 * Two controls (`w:sdt`, ECMA-376 Part 1 §17.5.2.31) with no text between them each keep their own
 * value and their own `w:id` (§17.5.2.18) when two participants suggest a value in each.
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
const control = (id: number, value: string): string =>
  `<w:sdt><w:sdtPr><w:id w:val="${id}"/>${LIST}</w:sdtPr><w:sdtContent>${run(value)}</w:sdtContent></w:sdt>`;
const document = (between: string): Uint8Array =>
  zipDocument(
    para(`${run('A ')}${control(101, 'Ann')}${between}${control(202, 'Bea')}${run(' Z')}`) +
      para(run('end'))
  );

const exchange = (a: Peer, b: Peer): void => {
  for (let round = 0; round < 3; round += 1) {
    sync(a, b);
    sync(b, a);
  }
};
const suggest = (person: Peer, index: number, value: string): void => {
  expect(person.editor.exec({ type: 'setEditingMode', mode: 'suggesting' }).ok).toBe(true);
  const surface = person.editor.surface!;
  const { id } = surface.layout().contentControls![index]!;
  expect(surface.contentControls.setValue(id, value)).toBe(true);
};
const all = (person: Peer, op: 'acceptAllRevisions' | 'rejectAllRevisions'): void =>
  void expect(person.editor.surface!.session.applyTreeOps([{ op }]).committed).toBe(true);
const controls = (xml: string): string[] =>
  [...xml.matchAll(/<w:sdt>.*?<\/w:sdt>/gs)].map(
    ([text]) => `${/<w:id w:val="(\d+)"/.exec(text)?.[1]}=${plainText(text)}`
  );

for (const [name, between] of [
  ['next to each other', ''],
  ['with a space between them', run(' ')],
] as const)
  for (const clients of [
    [11, 22],
    [22, 11],
  ] as const)
    for (const swapped of [false, true])
      describe(`two controls ${name}, clients ${clients.join(', ')}, ${swapped ? 'second' : 'first'} exchange order`, () => {
        for (const [op, expected] of [
          ['rejectAllRevisions', ['101=Ann', '202=Bea']],
          ['acceptAllRevisions', ['101=Dan', '202=Cat']],
        ] as const)
          test(op, async () => {
            const bytes = document(between);
            const a = await peer('A', undefined, bytes, undefined, clients[0], [reviewModule()]);
            const b = await peer('B', a, undefined, undefined, clients[1], [reviewModule()]);
            exchange(a, b);
            suggest(a, 1, 'Cat');
            suggest(b, 0, 'Dan');
            if (swapped) exchange(b, a);
            else exchange(a, b);
            await converged(a, b);
            all(a, op);
            exchange(a, b);
            expect(controls(await converged(a, b))).toEqual([...expected]);
          });
      });
