/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
/**
 * A content control in run content (`CT_SdtRun`, ECMA-376 Part 1 §17.5.2.31) stays when two
 * participants each delete a different part of its text at the same time. It shows its
 * placeholder text (`w:showingPlcHdr`, §17.5.2.39), as when one person empties it.
 */
import { afterEach, describe, expect, setSystemTime, test } from 'bun:test';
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
afterEach(() => {
  setSystemTime();
  return closePeers();
});

const ITEMS = ['Ann', 'Bea', 'Cat']
  .map((name) => `<w:listItem w:displayText="${name}" w:value="${name}"/>`)
  .join('');
const DATE = '<w:date><w:dateFormat w:val="yyyy-MM-dd"/></w:date>';
const TYPED = 'Click here to enter text.';
const SPACES = '     ';
const KINDS = [
  ['plain text', '<w:text/>', 'Red', 'Sky', TYPED],
  ['rich text', '<w:richText/>', 'Red', 'Sky', TYPED],
  ['untyped', '', 'Red', 'Sky', SPACES],
  ['dropdown', `<w:dropDownList>${ITEMS}</w:dropDownList>`, 'Bea', 'Cat', 'Choose an item.'],
  ['combo box', `<w:comboBox>${ITEMS}</w:comboBox>`, 'Bea', 'Cat', 'Choose an item.'],
  ['date', DATE, '2026-05-01', '2026-06-02', 'Click here to enter a date.'],
] as const;

const control = (type: string, content: string, id = 7): string =>
  `<w:sdt><w:sdtPr><w:id w:val="${id}"/>${type}</w:sdtPr><w:sdtContent>${content}</w:sdtContent></w:sdt>`;
const build = (middle: string): Uint8Array =>
  zipDocument(para(run('First')) + para(run('A ') + middle + run(' Z')) + para(run('end')));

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
function remove(person: Peer, from: number, to: number): void {
  select(person, from, to);
  expect(person.editor.exec({ type: 'deleteText' }).ok).toBe(true);
}
const type = (person: Peer, at: number, text: string): void => {
  select(person, at);
  expect(person.editor.exec({ type: 'insertText', text }).ok).toBe(true);
};
/** The text between `A ` and ` Z` in the saved document, and how many controls and prompts. */
async function shown(a: Peer, b: Peer): Promise<[text: string, controls: number, prompts: number]> {
  const xml = await converged(a, b);
  const count = (part: string): number => xml.split(part).length - 1;
  return [/A (.*) Z/.exec(plainText(xml))![1]!, count('<w:sdt>'), count('<w:showingPlcHdr')];
}

for (const clients of [
  [11, 22],
  [22, 11],
] as const) {
  describe(`client IDs ${clients.join(' and ')}`, () => {
    const join = async (from: { ydoc: Y.Doc } | Uint8Array) => {
      const a = await open('Alice', clients[0], from);
      const b = await open('Bob', clients[1], a);
      exchange(a, b);
      return { a, b };
    };
    const two = (middle: string) => join(build(middle));
    // A stored room can hold an empty control without placeholder text, where two values set at
    // the same time both stay.
    const twoInEmpty = async (type: string) =>
      join(
        stored(await seedGeneration(build(control(type, '')), 'field-update', { keepBound: true }))
      );

    for (const [name, kind, first, second, prompt] of KINDS)
      for (const [undoes, redoes] of [
        ['ab', 'ab'],
        ['ab', 'ba'],
        ['ba', 'ab'],
      ] as const)
        test(`each deletes one of two values in a ${name} control, undo ${undoes}, redo ${redoes}`, async () => {
          const { a, b } = await twoInEmpty(kind);
          const person = { a, b };
          set(a, first);
          set(b, second);
          exchange(a, b);
          const [both] = await shown(a, b);
          expect([first + second, second + first]).toContain(both);
          const middle = 2 + first.length;
          remove(a, 2, middle);
          remove(b, middle, middle + second.length);
          exchange(a, b);
          expect(await shown(a, b)).toEqual([prompt, 1, 1]);
          for (let round = 0; round < 2; round += 1) {
            const kept = { a: both.slice(0, first.length), b: both.slice(first.length) };
            step(person[undoes[0] as 'a'], 'undo');
            exchange(a, b);
            expect(await shown(a, b)).toEqual([kept[undoes[0] as 'a'], 1, 0]);
            step(person[undoes[1] as 'a'], 'undo');
            exchange(a, b);
            expect(await shown(a, b)).toEqual([both, 1, 0]);
            step(person[redoes[0] as 'a'], 'redo');
            exchange(a, b);
            expect(await shown(a, b)).toEqual([kept[redoes[1] as 'a'], 1, 0]);
            step(person[redoes[1] as 'a'], 'redo');
            exchange(a, b);
            expect(await shown(a, b)).toEqual([prompt, 1, 1]);
          }
        });

    test('each deletes a different part of one value', async () => {
      const { a, b } = await two(control('<w:text/>', run('Redwood')));
      remove(a, 2, 5);
      remove(b, 5, 9);
      exchange(a, b);
      expect(await shown(a, b)).toEqual([TYPED, 1, 1]);
      step(b, 'undo');
      exchange(a, b);
      expect(await shown(a, b)).toEqual(['wood', 1, 0]);
    });

    test('the deleted parts overlap', async () => {
      const { a, b } = await two(control('<w:text/>', run('Redwood')));
      remove(a, 2, 6);
      remove(b, 4, 9);
      exchange(a, b);
      expect(await shown(a, b)).toEqual([TYPED, 1, 1]);
    });

    for (const [alices, bobs, rest] of [
      [[2, 6], [4, 9], 'Re'],
      [[2, 4], [3, 9], 'R'],
      [[2, 8], [7, 9], 'Redwo'],
    ] as const)
      test(`the undo of ${alices}, which overlaps ${bobs}, shows only the text it returns`, async () => {
        const { a, b } = await two(control('<w:text/>', run('Redwood')));
        remove(a, alices[0], alices[1]);
        remove(b, bobs[0], bobs[1]);
        exchange(a, b);
        expect(await shown(a, b)).toEqual([TYPED, 1, 1]);
        for (let round = 0; round < 2; round += 1) {
          step(a, 'undo');
          exchange(a, b);
          expect(await shown(a, b)).toEqual([rest, 1, 0]);
          step(b, 'undo');
          exchange(a, b);
          expect(await shown(a, b)).toEqual(['Redwood', 1, 0]);
          step(b, 'redo');
          exchange(a, b);
          expect(await shown(a, b)).toEqual([rest, 1, 0]);
          step(a, 'redo');
          exchange(a, b);
          expect(await shown(a, b)).toEqual([TYPED, 1, 1]);
        }
      });

    /** Deletions in `abcdef`, as the person, the start, and the end. */
    const crossed = async (...edits: readonly (readonly ['a' | 'b', number, number])[]) => {
      const person = await two(control('<w:text/>', run('abcdef')));
      for (const [who, from, to] of edits) {
        setSystemTime(new Date(Date.now() + 2000));
        remove(person[who], 2 + from, 2 + to);
      }
      exchange(person.a, person.b);
      expect(await shown(person.a, person.b)).toEqual([TYPED, 1, 1]);
      return async (who: 'a' | 'b', history: 'undo' | 'redo') => {
        setSystemTime(new Date(Date.now() + 2000));
        step(person[who], history);
        exchange(person.a, person.b);
        return shown(person.a, person.b);
      };
    };

    test('returned text that starts with a letter which stays deleted replaces the placeholder', async () => {
      const edit = await crossed(['a', 3, 6], ['b', 0, 4]);
      expect(await edit('a', 'undo')).toEqual(['ef', 1, 0]);
    });

    test('the undo of the second of two deletions replaces the placeholder text', async () => {
      const edit = await crossed(['a', 0, 1], ['b', 1, 5], ['a', 4, 5]);
      expect(await edit('a', 'undo')).toEqual(['f', 1, 0]);
      expect(await edit('a', 'redo')).toEqual([TYPED, 1, 1]);
    });

    test('a redo brings no placeholder text back beside text of the other person', async () => {
      const edit = await crossed(['b', 3, 6], ['a', 0, 4]);
      await edit('a', 'undo');
      expect(await edit('b', 'undo')).toEqual(['abcdef', 1, 0]);
      expect(await edit('b', 'redo')).toEqual(['abc', 1, 0]);
      expect(await edit('a', 'redo')).toEqual([TYPED, 1, 1]);
    });

    for (const [alices, bobs] of [
      [
        [[2, 3], 'undo', [3, 6]],
        [0, 3],
      ],
      [
        [[0, 3], 'undo', [3, 6]],
        [0, 3],
      ],
      [
        [[0, 5], 'undo', [4, 6]],
        [0, 4],
      ],
    ] as const)
      test(`an undo of ${bobs} that arrives after the deletion, beside ${alices}, shows only its text`, async () => {
        const { a, b } = await two(control('<w:text/>', run('abcdef')));
        for (const edit of alices) {
          setSystemTime(new Date(Date.now() + 2000));
          if (edit === 'undo') step(a, 'undo');
          else remove(a, 2 + edit[0], 2 + edit[1]);
        }
        remove(b, 2 + bobs[0], 2 + bobs[1]);
        const send = (): void =>
          Y.applyUpdate(
            a.ydoc,
            Y.encodeStateAsUpdate(b.ydoc, Y.encodeStateVector(a.ydoc)),
            'relay'
          );
        send();
        step(b, 'undo');
        send();
        exchange(a, b);
        expect(await shown(a, b)).toEqual(['abcdef'.slice(...bobs), 1, 0]);
      });

    test('three people each delete a part', async () => {
      const { a, b } = await two(control('<w:text/>', run('Redwood')));
      const c = await open('Carol', 33, a);
      exchange(a, b, c);
      remove(a, 2, 4);
      remove(b, 4, 6);
      remove(c, 6, 9);
      exchange(a, b, c);
      expect(await shown(a, b)).toEqual([TYPED, 1, 1]);
      expect(await shown(b, c)).toEqual([TYPED, 1, 1]);
    });

    test('one person types over the placeholder text', async () => {
      const { a, b } = await two(control('<w:text/>', run('Redwood')));
      remove(a, 2, 5);
      remove(b, 5, 9);
      exchange(a, b);
      set(b, 'Oak');
      exchange(a, b);
      expect(await shown(a, b)).toEqual(['Oak', 1, 0]);
      step(b, 'undo');
      exchange(a, b);
      expect(await shown(a, b)).toEqual([TYPED, 1, 1]);
    });

    for (const who of ['a', 'b'] as const)
      test(`a control that ${who} removes later stays away`, async () => {
        const { a, b } = await two(control('<w:text/>', run('Redwood')));
        remove(a, 2, 5);
        remove(b, 5, 9);
        exchange(a, b);
        const remover = { a, b }[who];
        remove(remover, 0, 4 + TYPED.length);
        exchange(a, b);
        expect(await converged(a, b)).not.toContain('<w:sdt>');
        step(remover, 'undo');
        exchange(a, b);
        expect(await shown(a, b)).toEqual([TYPED, 1, 1]);
        step(remover, 'redo');
        exchange(a, b);
        expect(await converged(a, b)).not.toContain('<w:sdt>');
      });

    test('a person who removes the control after they saw the other deletion removes it', async () => {
      const { a, b } = await two(control('<w:text/>', run('Redwood')));
      remove(a, 2, 5);
      exchange(a, b);
      remove(b, 0, 8);
      exchange(a, b);
      expect(await converged(a, b)).not.toContain('<w:sdt>');
      step(b, 'undo');
      exchange(a, b);
      expect(await shown(a, b)).toEqual(['wood', 1, 0]);
    });

    test('a person who removes the whole control at the same time removes it', async () => {
      const { a, b } = await two(control('<w:text/>', run('Redwood')));
      remove(a, 2, 5);
      remove(b, 0, 11);
      exchange(a, b);
      expect(await converged(a, b)).not.toContain('<w:sdt>');
    });

    test('text that somebody types at the same time stays alone', async () => {
      const { a, b } = await two(control('<w:text/>', run('Redwood')));
      remove(a, 2, 5);
      remove(b, 5, 9);
      type(b, 4, 'x');
      exchange(a, b);
      expect(await shown(a, b)).toEqual(['x', 1, 0]);
    });

    test('a control inside another one keeps both', async () => {
      const { a, b } = await two(control('<w:richText/>', control('<w:text/>', run('Redwood'), 8)));
      remove(a, 2, 5);
      remove(b, 5, 9);
      exchange(a, b);
      expect(await shown(a, b)).toEqual([TYPED, 2, 1]);
    });

    test('the repair works when one person left', async () => {
      const { a, b } = await two(control('<w:text/>', run('Redwood')));
      remove(a, 2, 5);
      const room = stored(Y.encodeStateAsUpdate(a.ydoc));
      a.destroy();
      remove(b, 5, 9);
      const c = await open('Carol', 33, room);
      exchange(b, c);
      expect(await shown(b, c)).toEqual([TYPED, 1, 1]);
    });

    test('bold on the rest at the same time keeps the control', async () => {
      const { a, b } = await two(control('<w:text/>', run('Redwood')));
      remove(a, 2, 5);
      select(b, 2, 5);
      expect(b.editor.exec({ type: 'toggleMark', mark: 'bold' }).ok).toBe(true);
      remove(b, 5, 9);
      exchange(a, b);
      expect(await shown(a, b)).toEqual([TYPED, 1, 1]);
    });

    test('a comment on a part of the value keeps one control', async () => {
      const { a, b } = await two(control('<w:text/>', run('Redwood')));
      select(a, 2, 5);
      expect(a.editor.addComment('Check this').ok).toBe(true);
      exchange(a, b);
      remove(a, 2, 5);
      remove(b, 5, 9);
      exchange(a, b);
      expect(await shown(a, b)).toEqual([TYPED, 1, 1]);
    });

    // §17.13.4.3 and §17.13.4.4: the ends of a comment can stand inside the control.
    for (const from of [2, 4])
      for (const mode of ['editing', 'suggesting'] as const)
        for (const at of [2, 5])
          test(`typing at ${at} while ${mode}, beside a comment from ${from}, keeps one control`, async () => {
            const { a, b } = await two(control('<w:text/>', run('Ann')));
            select(a, at === 5 ? from : 2, at === 5 ? 5 : 7 - from);
            expect(a.editor.addComment('Check this').ok).toBe(true);
            expect(b.editor.exec({ type: 'setEditingMode', mode }).ok).toBe(true);
            type(b, at, 'xy');
            exchange(a, b);
            const xml = await converged(a, b);
            expect(xml.split('<w:sdt>').length - 1).toBe(1);
            expect(xml).toContain('<w:commentRangeStart');
          });
  });
}
