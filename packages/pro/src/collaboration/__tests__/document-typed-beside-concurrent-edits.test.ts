/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
/**
 * Text that one participant types keeps its place and its formatting when another participant
 * edits the text beside it: in front of a content control (`w:sdt`, ECMA-376 Part 1
 * §17.5.2.31) whose value a peer replaces or deletes, and after bold or plain text
 * (`w:b`, §17.3.2.1) that a peer undoes.
 */
import { afterEach, describe, expect, test } from 'bun:test';
import { reviewModule } from '../../review/review-module.ts';
import { zipDocument } from './document-peer-support.ts';
import { closePeers, converged, para, peer, run, sync, type Peer } from './document-field-peers.ts';
afterEach(closePeers);

const exchange = (a: Peer, b: Peer): void => {
  for (let round = 0; round < 3; round += 1) {
    sync(a, b);
    sync(b, a);
  }
};
const select = (person: Peer, from: number, to = from): void => {
  const surface = person.editor.surface!;
  const paragraphId = surface.session.paragraphIds()[0]!;
  surface.setSelection({
    anchor: { paragraphId, offset: from },
    head: { paragraphId, offset: to },
  });
};
const two = async (body: string, clients: readonly [number, number]): Promise<[Peer, Peer]> => {
  const bytes = zipDocument(para(body) + para(run('end')));
  const a = await peer('A', undefined, bytes, undefined, clients[0], [reviewModule()]);
  const b = await peer('B', a, undefined, undefined, clients[1], [reviewModule()]);
  exchange(a, b);
  return [a, b];
};
/** The first paragraph: a control as `[text]`, and each run with `*` after it when it is bold. */
const shown = async (a: Peer, b: Peer): Promise<string> => {
  const xml = await converged(a, b);
  const first = /<w:p[ >].*?<\/w:p>/s.exec(xml)![0];
  return [...first.matchAll(/<w:r[ >].*?<\/w:r>|<w:sdtContent>|<\/w:sdtContent>/gs)]
    .map(([part]) => {
      if (part === '<w:sdtContent>') return '[';
      if (part === '</w:sdtContent>') return ']';
      const text = [...part.matchAll(/<w:t[ >][^<]*/g)].map(([t]) => t.replace(/^.*?>/, ''));
      return text.join('') + (/<w:b\/>/.test(part) ? '*' : '');
    })
    .join('|')
    .replaceAll('[|', '[')
    .replaceAll('|]', ']');
};
const BOLD = (text: string): string => `<w:r><w:rPr><w:b/></w:rPr><w:t>${text}</w:t></w:r>`;
const toggleBold = (person: Peer): void =>
  void expect(person.editor.exec({ type: 'toggleMark', mark: 'bold' }).ok).toBe(true);

for (const clients of [
  [11, 22],
  [22, 11],
] as const)
  describe(`clients ${clients.join(', ')}`, () => {
    const control = `<w:sdt><w:sdtPr><w:richText/></w:sdtPr><w:sdtContent>${run('Ada')}</w:sdtContent></w:sdt>`;
    for (const [name, edit, value] of [
      ['replaces', (b: Peer) => b.editor.surface!.type('Z'), 'Z'],
      ['deletes', (b: Peer) => b.editor.surface!.deleteBackward(), 'Click here to enter text.'],
    ] as const)
      test(`a replacement in front of a control stays whole when a peer ${name} the value`, async () => {
        const [a, b] = await two(run('PName') + control, clients);
        select(a, 1, 5);
        for (const letter of 'Bob') a.editor.surface!.type(letter);
        select(b, 5, 8);
        edit(b);
        exchange(a, b);
        expect(await shown(a, b)).toBe(`PBob|[${value}]`);
        b.editor.surface!.undo();
        exchange(a, b);
        expect(await shown(a, b)).toBe('PBob|[Ada]');
        b.editor.surface!.redo();
        exchange(a, b);
        expect(await shown(a, b)).toBe(`PBob|[${value}]`);
      });

    for (const [name, from, left] of [
      ['the value', 3, 'pre'],
      ['the value and the text before it', 2, 'pr'],
    ] as const)
      for (const together of [false, true])
        test(`an undone deletion of ${name} returns when a peer filled the control${together ? ' at the same time' : ''}`, async () => {
          const [a, b] = await two(run('pre') + control + run('post'), clients);
          select(b, from, 6);
          b.editor.surface!.deleteBackward();
          exchange(a, b);
          expect(await shown(a, b)).toBe(`${left}|[Click here to enter text.]|post`);
          select(a, left.length + 1);
          for (const letter of 'XYZ') a.editor.surface!.type(letter);
          if (!together) exchange(a, b);
          b.editor.surface!.undo();
          exchange(a, b);
          const text = (await shown(a, b)).replace(/[|[\]]/g, '');
          expect([...text].sort().join('')).toBe([...'preAdaXYZpost'].sort().join(''));
          expect(text).toContain('XYZ');
          expect(text).toStartWith(left);
          expect(text).toEndWith('post');
        });

    for (const [name, from, to] of [
      ['the first letter of the value', 3, 4],
      ['the first letter of the value and the letter before it', 2, 4],
    ] as const)
      for (const together of [false, true])
        test(`an undone deletion of ${name} leaves a typed word whole${together ? ', at the same time' : ''}`, async () => {
          const [a, b] = await two(run('pre') + control + run('post'), clients);
          select(b, from, to);
          b.editor.surface!.deleteBackward();
          exchange(a, b);
          select(a, from);
          for (const letter of 'Bob') a.editor.surface!.type(letter);
          if (!together) exchange(a, b);
          b.editor.surface!.undo();
          exchange(a, b);
          const text = (await shown(a, b)).replace(/[|[\]]/g, '');
          expect(text).toContain('Bob');
          expect([...text.replace('Bob', '')].sort()).toEqual([...'preAdapost'].sort());
        });

    for (const mode of ['suggesting', 'editing'] as const)
      test(`text typed after undone text keeps its formatting, ${mode}`, async () => {
        const [a, b] = await two(run('a') + BOLD('d'), clients);
        expect(a.editor.exec({ type: 'setEditingMode', mode }).ok).toBe(true);
        select(a, 2);
        toggleBold(a);
        a.editor.surface!.type('X');
        exchange(a, b);
        select(b, 3);
        for (const letter of '!?') b.editor.surface!.type(letter);
        exchange(a, b);
        a.editor.surface!.undo();
        exchange(a, b);
        expect(await shown(a, b)).toBe('a|d*|!?');
        a.editor.surface!.redo();
        exchange(a, b);
        expect((await shown(a, b)).replace('X|!', 'X!')).toBe('a|d*|X!?');
      });

    test('an undone format also leaves text a peer typed inside it', async () => {
      const [a, b] = await two(run('word'), clients);
      select(a, 0, 4);
      toggleBold(a);
      exchange(a, b);
      select(b, 2);
      b.editor.surface!.type('!');
      exchange(a, b);
      expect(await shown(a, b)).toBe('wo!rd*');
      a.editor.surface!.undo();
      exchange(a, b);
      expect(await shown(a, b)).toBe('wo!rd');
    });
  });
