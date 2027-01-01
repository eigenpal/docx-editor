/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
/**
 * A content control (`w:sdt`, ECMA-376 Part 1 §17.5.2.31) can still show two values after two
 * participants set it at the same time, for example when the one whose value stays has left. The
 * next value that somebody sets replaces both.
 */
import { afterEach, describe, expect, test } from 'bun:test';
import * as Y from 'yjs';
import { reviewModule } from '../../review/review-module.ts';
import { seedGeneration } from '../room-generation.ts';
import { zipDocument } from './document-peer-support.ts';
import {
  closePeers,
  converged,
  para,
  peer,
  plainText,
  run,
  stored,
  sync,
  type Peer,
} from './document-field-peers.ts';
afterEach(closePeers);

const DROPDOWN = `<w:dropDownList>${['Ann', 'Bea', 'Cat', 'Dan'].map((name) => `<w:listItem w:displayText="${name}" w:value="${name}"/>`).join('')}</w:dropDownList>`;
const CHECKBOX =
  '<w14:checkbox xmlns:w14="http://schemas.microsoft.com/office/word/2010/wordml">' +
  '<w14:checked w14:val="0"/><w14:checkedState w14:val="2612" w14:font="MS Gothic"/>' +
  '<w14:uncheckedState w14:val="2610" w14:font="MS Gothic"/></w14:checkbox>';
const build = (type: string, content: string): Uint8Array =>
  zipDocument(
    para(run('First')) +
      para(
        `${run('A ')}<w:sdt><w:sdtPr>${type}</w:sdtPr><w:sdtContent>${content}</w:sdtContent></w:sdt>${run(' Z')}`
      ) +
      para(run('end'))
  );

const exchange = (...people: Peer[]): void => {
  for (let round = 0; round < 3; round += 1)
    for (const a of people) for (const b of people) if (a !== b) sync(a, b);
};
const open = (name: string, client: number, from: { ydoc: Y.Doc } | Uint8Array) =>
  from instanceof Uint8Array
    ? peer(name, undefined, from, undefined, client, [reviewModule()])
    : peer(name, from, undefined, undefined, client, [reviewModule()]);
const set = (person: Peer, value: string): void => {
  const surface = person.editor.surface!;
  const [first] = surface.layout().contentControls!;
  expect(surface.contentControls.setValue(first!.id, value)).toBe(true);
};
const step = (person: Peer, type: 'undo' | 'redo'): void =>
  void expect(person.editor.exec({ type }).ok).toBe(true);
/** Put the selection in the second paragraph. */
function select(person: Peer, from: number, to = from): void {
  const surface = person.editor.surface!;
  const paragraphId = surface.session.paragraphIds()[1]!;
  surface.setSelection({
    anchor: { paragraphId, offset: from },
    head: { paragraphId, offset: to },
  });
}
/** What stands between `A ` and ` Z` in the saved document, for two people who agree. */
async function value(a: Peer, b: Peer): Promise<string> {
  const marks = (await converged(a, b)).replace(
    /<w:sym [^>]*w:char="(\w+)"[^>]*>/gi,
    (_, code: string) => String.fromCodePoint(parseInt(code, 16))
  );
  return /A ?(.*) Z/.exec(plainText(marks))![1]!;
}

for (const [low, high] of [
  ['first', 'second'],
  ['second', 'first'],
] as const) {
  describe(`the ${high} participant has the higher client ID`, () => {
    const clients = low === 'first' ? ([11, 22] as const) : ([22, 11] as const);
    const join = async (from: { ydoc: Y.Doc } | Uint8Array) => {
      const a = await open('Alice', clients[0], from);
      const b = await open('Bob', clients[1], a);
      exchange(a, b);
      return { a, b };
    };
    const two = (bytes: Uint8Array) => join(bytes);
    // A new room shows a prompt in an empty control. A stored room can hold one without a prompt,
    // where two values set at the same time both stay.
    const twoInEmpty = async (type: string) =>
      join(stored(await seedGeneration(build(type, ''), 'field-update', { keepBound: true })));

    for (const [name, type, content, first, second, next, shown] of [
      ['another value', DROPDOWN, run('Ann'), 'Bea', 'Cat', 'Dan', 'Dan'],
      ['the value shown first', DROPDOWN, run('Ann'), 'Bea', 'Cat', 'Cat', 'Cat'],
      ['the value shown second', DROPDOWN, run('Ann'), 'Bea', 'Cat', 'Bea', 'Bea'],
      ['a checkbox state', CHECKBOX, run('☐'), 'true', 'true', 'false', '☐'],
    ] as const)
      test(`${name} replaces what a person who left set and what another person set`, async () => {
        const { a, b } = await two(build(type, content));
        set(a, first);
        set(b, second);
        const room = stored(Y.encodeStateAsUpdate(a.ydoc));
        a.destroy();
        const c = await open('Carol', 33, room);
        exchange(b, c);
        const before = await value(b, c);
        set(c, next);
        exchange(b, c);
        expect(await value(b, c)).toBe(shown);
        step(c, 'undo');
        exchange(b, c);
        expect(await value(b, c)).toBe(before);
        step(c, 'redo');
        exchange(b, c);
        expect(await value(b, c)).toBe(shown);
      });

    for (const next of ['Ann', 'Cat', 'Dan'])
      test(`${next} replaces a value that a comment on the old one stands around`, async () => {
        const { a, b } = await two(build(DROPDOWN, run('Ann')));
        select(a, 3, 4);
        expect(a.editor.addComment('Check this').ok).toBe(true);
        exchange(a, b);
        const [loser, winner] = low === 'first' ? [a, b] : [b, a];
        set(loser, 'Dan');
        set(winner, 'Bea');
        exchange(a, b);
        expect(await value(a, b)).toBe('Bea');
        set(a, next);
        exchange(a, b);
        expect(await value(a, b)).toBe(next);
        step(a, 'undo');
        exchange(a, b);
        expect(await value(a, b)).toBe('Bea');
      });

    test('the next value replaces both when one person split the paragraph', async () => {
      const { a, b } = await two(build(DROPDOWN, run('Ann')));
      set(a, 'Bea');
      select(b, 1);
      expect(b.editor.exec({ type: 'splitParagraph' }).ok).toBe(true);
      set(b, 'Cat');
      exchange(a, b);
      set(a, 'Dan');
      exchange(a, b);
      expect(plainText(await converged(a, b))).toBe('FirstA Dan Zend');
    });

    test('one of two values set at the same time stays in an empty control of a new room', async () => {
      const { a, b } = await two(build(DROPDOWN, ''));
      set(a, 'Bea');
      set(b, 'Cat');
      exchange(a, b);
      expect(['Bea', 'Cat']).toContain(await value(a, b));
      step(a, 'undo');
      step(b, 'undo');
      exchange(a, b);
      expect(await value(a, b)).toBe('Choose an item.');
    });

    test('the next value replaces both in a control that the room left empty', async () => {
      const { a, b } = await twoInEmpty(DROPDOWN);
      set(a, 'Bea');
      set(b, 'Cat');
      exchange(a, b);
      set(b, 'Dan');
      exchange(a, b);
      expect(await value(a, b)).toBe('Dan');
    });

    for (const [name, remove] of [
      ['deletes', (person: Peer) => void person.editor.exec({ type: 'deleteText' })],
      ['types over', (person: Peer) => void person.editor.exec({ type: 'insertText', text: 'Q' })],
    ] as const)
      test(`the other value stays when somebody ${name} one of two values`, async () => {
        const { a, b } = await twoInEmpty(DROPDOWN.replaceAll('dropDownList', 'comboBox'));
        set(a, 'Bea');
        set(b, 'Cat');
        exchange(a, b);
        const both = await value(a, b);
        select(a, 2, 5);
        remove(a);
        exchange(a, b);
        const left = await value(a, b);
        // The prompt of the deleted value can stay until somebody sets the control.
        expect(left.replace('Choose an item.', '')).toBe(
          `${name === 'deletes' ? '' : 'Q'}${both.slice(3)}`
        );
        step(a, 'undo');
        exchange(a, b);
        expect(await value(a, b)).toBe(both);
      });

    // `Cat` and the prompt `Choose an item.` start with the same letter.
    for (const own of [true, false])
      for (const turns of [true, false])
        test(`undo and redo of both deletions, ${own ? 'own' : 'other'} value, ${turns ? 'in turn' : 'at once'}`, async () => {
          const { a, b } = await twoInEmpty(DROPDOWN);
          set(a, 'Bea');
          set(b, 'Cat');
          exchange(a, b);
          const both = await value(a, b);
          const people = [
            [a, own ? 'Bea' : 'Cat'],
            [b, own ? 'Cat' : 'Bea'],
          ] as const;
          const controls = async (): Promise<number> =>
            (await converged(a, b)).split('<w:sdt>').length - 1;
          for (const [person, name] of people) {
            const start = 2 + (await value(person, person)).indexOf(name);
            select(person, start, start + 3);
            expect(person.editor.exec({ type: 'deleteText' }).ok).toBe(true);
            if (turns) exchange(a, b);
          }
          exchange(a, b);
          // The two values are in one control. When each person deletes one of them at the same
          // time, nobody clears the control, so no prompt comes and the control goes until an undo.
          const cleared = turns ? /^(Choose an item\.){1,2}$/ : '';
          const matches = (text: string): void =>
            void (typeof cleared === 'string'
              ? expect(text).toBe(cleared)
              : expect(text).toMatch(cleared));
          matches(await value(a, b));
          for (let round = 0; round < 2; round += 1)
            for (const type of ['undo', 'redo'] as const) {
              for (const [person] of people) {
                step(person, type);
                if (turns) exchange(a, b);
              }
              exchange(a, b);
              if (type === 'undo') expect(await value(a, b)).toBe(both);
              else matches(await value(a, b));
              if (turns || type === 'undo') expect(await controls()).toBe(1);
            }
        });

    for (const next of ['2024-02-03', '2025-11-16', '2024-12-31'])
      for (const undoer of ['a', 'b'] as const)
        test(`${next} keeps its first characters while ${undoer} undoes a value that starts the same`, async () => {
          const DATE = '<w:date><w:dateFormat w:val="yyyy-MM-dd"/></w:date>';
          const { a, b } = await twoInEmpty(DATE);
          set(a, '2024-02-03');
          set(b, '2025-11-16');
          exchange(a, b);
          expect((await value(a, b)).length).toBe(20);
          const [undoes, sets] = undoer === 'a' ? [a, b] : [b, a];
          step(undoes, 'undo');
          set(sets, next);
          exchange(a, b);
          expect(await value(a, b)).toBe(next);
        });

    test('a checkbox that somebody sets keeps the label in its control', async () => {
      const { a, b } = await two(build(CHECKBOX, run('☐') + run(' I agree')));
      set(a, 'true');
      exchange(a, b);
      expect(await value(a, b)).toBe('☒ I agree');
      set(b, 'false');
      exchange(a, b);
      expect(await value(a, b)).toBe('☐ I agree');
    });

    test('typing over a suggestion inside a value keeps the rest of the value', async () => {
      const combo = DROPDOWN.replaceAll('dropDownList', 'comboBox');
      const { a, b } = await two(build(combo, run('See note')));
      const suggest = (mode: 'suggesting' | 'editing') =>
        expect(a.editor.exec({ type: 'setEditingMode', mode }).ok).toBe(true);
      suggest('suggesting');
      select(a, 6);
      expect(a.editor.exec({ type: 'insertText', text: 'WV' }).ok).toBe(true);
      suggest('editing');
      select(a, 6, 8);
      expect(a.editor.exec({ type: 'toggleMark', mark: 'bold' }).ok).toBe(true);
      expect(a.editor.exec({ type: 'insertText', text: 'Q' }).ok).toBe(true);
      exchange(a, b);
      expect(await value(a, b)).toBe('See Qnote');
    });

    test('bold on one of two values, and a letter typed in it, keep the other one', async () => {
      const combo = DROPDOWN.replaceAll('dropDownList', 'comboBox');
      const { a, b } = await twoInEmpty(combo);
      set(a, 'Bea');
      set(b, 'Cat');
      exchange(a, b);
      const both = await value(a, b);
      expect(['BeaCat', 'CatBea']).toContain(both);
      select(a, 2, 5);
      expect(a.editor.exec({ type: 'toggleMark', mark: 'bold' }).ok).toBe(true);
      exchange(a, b);
      expect(await value(a, b)).toBe(both);
      select(a, 3);
      expect(a.editor.exec({ type: 'insertText', text: 'x' }).ok).toBe(true);
      exchange(a, b);
      expect(await value(a, b)).toBe(`${both[0]}x${both.slice(1)}`);
      select(b, 3);
      expect(b.editor.exec({ type: 'toggleMark', mark: 'italic' }).ok).toBe(true);
      expect(b.editor.exec({ type: 'insertText', text: 'y' }).ok).toBe(true);
      exchange(a, b);
      expect(await value(a, b)).toBe(`${both[0]}yx${both.slice(1)}`);
    });
  });
}
