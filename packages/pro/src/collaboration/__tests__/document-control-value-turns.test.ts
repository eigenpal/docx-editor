/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
/**
 * Three participants edit one content control (`w:sdt`, ECMA-376 Part 1 §17.5.2) in turn. Each
 * one has every earlier edit before the next edit, so there is no race: every document shows
 * what the person who edited last saw.
 */
import { afterEach, describe, expect, test } from 'bun:test';
import { reviewModule } from '../../review/review-module.ts';
import { zipDocument } from './document-peer-support.ts';
import { closePeers, converged, para, peer, run, sync, type Peer } from './document-field-peers.ts';
afterEach(closePeers);

const NAMES = ['Ann Lee', 'Bea Orr', 'Cat Poe', 'Dan Roy'];
const DAYS = ['2026-05-01', '2026-06-02', '2026-07-03', '2026-08-04'];
const COMBO = `<w:comboBox>${NAMES.map((name) => `<w:listItem w:displayText="${name}" w:value="${name}"/>`).join('')}</w:comboBox>`;
const DATE =
  '<w:date w:fullDate="2026-05-01T00:00:00Z"><w:dateFormat w:val="yyyy-MM-dd"/></w:date>';
const CHECKBOX =
  '<w14:checkbox xmlns:w14="http://schemas.microsoft.com/office/word/2010/wordml">' +
  '<w14:checked w14:val="0"/><w14:checkedState w14:val="2612" w14:font="MS Gothic"/>' +
  '<w14:uncheckedState w14:val="2610" w14:font="MS Gothic"/></w14:checkbox>';
const control = (type: string, content: string): string =>
  `<w:sdt><w:sdtPr>${type}</w:sdtPr><w:sdtContent>${content}</w:sdtContent></w:sdt>`;
const PLACES = {
  'in a line': (type: string, value: string) =>
    zipDocument(para(run('A ') + control(type, run(value)) + run(' Z')) + para(run('end'))),
  'around a paragraph': (type: string, value: string) =>
    zipDocument(control(type, para(run(value))) + para(run('end'))),
};
type Place = keyof typeof PLACES;
/** Client IDs of the three people: Yjs orders text by them, and a race goes to the highest. */
const ORDERS = [
  [11, 22, 33],
  [22, 11, 5],
  [33, 5, 22],
] as const;

/** How many random scripts each control and order runs. */
const SCRIPTS = Number(process.env.TURN_SCRIPTS ?? 2);

type Edit =
  | readonly [who: number, what: 'set', value: string]
  | readonly [who: number, what: 'type', at: number, text: string]
  | readonly [who: number, what: 'replace', from: number, to: number, text: string]
  | readonly [who: number, what: 'cut' | 'bold' | 'comment', from: number, to: number]
  | readonly [who: number, what: 'undo' | 'redo'];

const textOf = (person: Peer): string =>
  person.editor
    .surface!.session.bodyText()
    .replace(/\n?end$/, '')
    .replace(/^A | Z$/g, '');

function apply(person: Peer, place: Place, edit: Edit): void {
  const { editor } = person;
  const surface = editor.surface!;
  if (edit[1] === 'undo' || edit[1] === 'redo') return void editor.exec({ type: edit[1] });
  if (edit[1] === 'set') {
    const [first] = surface.layout().contentControls!;
    return void surface.contentControls.setValue(first!.id, edit[2]);
  }
  const paragraphId = surface.session.paragraphIds()[0]!;
  const start = place === 'in a line' ? 2 : 0;
  surface.setSelection({
    anchor: { paragraphId, offset: start + Number(edit[2]) },
    head: { paragraphId, offset: start + Number(edit[edit[1] === 'type' ? 2 : 3]) },
  });
  if (edit[1] === 'type') editor.exec({ type: 'insertText', text: edit[3] });
  else if (edit[1] === 'replace') editor.exec({ type: 'insertText', text: edit[4] });
  else if (edit[1] === 'cut') editor.exec({ type: 'deleteText' });
  else if (edit[1] === 'bold') editor.exec({ type: 'toggleMark', mark: 'bold' });
  else editor.addComment('Check this');
}

/** Three people on one document, and a way to make an edit that everyone then receives. */
async function table(bytes: Uint8Array, place: Place, ids: (typeof ORDERS)[number]) {
  const a = await peer('Alice', undefined, bytes, undefined, ids[0], [reviewModule()]);
  const b = await peer('Bob', a, undefined, undefined, ids[1], [reviewModule()]);
  const c = await peer('Cleo', a, undefined, undefined, ids[2], [reviewModule()]);
  const people = [a, b, c];
  const exchange = (): void => {
    for (let round = 0; round < 3; round += 1)
      for (const from of people) for (const to of people) if (from !== to) sync(from, to);
  };
  exchange();
  /** Returns the text the person saw after the edit, before anyone else had it. */
  const turn = (edit: Edit): string => {
    apply(people[edit[0]]!, place, edit);
    const seen = textOf(people[edit[0]]!);
    exchange();
    return seen;
  };
  return { people, turn };
}

for (const place of Object.keys(PLACES) as Place[]) {
  for (const ids of ORDERS) {
    describe(`a control ${place}, clients ${ids.join(', ')}`, () => {
      for (const [name, edits, text] of [
        [
          'typed after a commented part',
          [
            [0, 'set', 'Bea Orr'],
            [0, 'comment', 3, 5],
            [1, 'type', 5, 'hello'],
          ],
          'Bea Ohellorr',
        ],
        [
          'typed letter by letter after a bold part',
          [
            [0, 'set', 'Bea Orr'],
            [0, 'bold', 1, 3],
            [1, 'type', 3, 'h'],
            [1, 'type', 4, 'i'],
            [1, 'type', 5, 'j'],
          ],
          'Beahij Orr',
        ],
        [
          'typed over a bold part',
          [
            [0, 'set', 'Bea Orr'],
            [0, 'bold', 3, 5],
            [1, 'replace', 3, 5, 'XY'],
          ],
          'BeaXYrr',
        ],
        [
          'typed beside text a third person typed',
          [
            [0, 'set', 'Bea Orr'],
            [0, 'bold', 1, 3],
            [1, 'type', 3, 'one'],
            [2, 'type', 6, 'two'],
          ],
          'Beaonetwo Orr',
        ],
        [
          'typed in a commented part that came back',
          [
            [0, 'set', 'Bea Orr'],
            [0, 'comment', 1, 3],
            [1, 'cut', 1, 3],
            [1, 'undo'],
            [1, 'type', 2, 'x'],
          ],
          'Bexa Orr',
        ],
        [
          'typed at the end after an earlier comment by a third person',
          [
            [2, 'comment', 2, 3],
            [1, 'set', 'Cat Poe'],
            [1, 'comment', 4, 6],
            [2, 'type', 7, 'xy'],
          ],
          'Cat Poexy',
        ],
        [
          'typed at the end after a comment and two picks',
          [
            [0, 'comment', 0, 3],
            [2, 'set', 'Dan Roy'],
            [0, 'set', 'Cat Poe'],
            [2, 'type', 7, 'xyz'],
          ],
          'Cat Poexyz',
        ],
      ] as const satisfies readonly (readonly [string, readonly Edit[], string])[])
        test(`text ${name} stays`, async () => {
          const { people, turn } = await table(PLACES[place](COMBO, 'Ann Lee'), place, ids);
          for (const edit of edits) turn(edit);
          expect(people.map(textOf)).toEqual([text, text, text]);
          await converged(people[0]!, people[1]!);
        });

      for (const [name, type, value, edits, kept] of [
        [
          'an old value that a redo replaces',
          COMBO,
          'Ann Lee',
          [
            [0, 'set', 'Dan Roy'],
            [0, 'undo'],
            [1, 'type', 3, 'ij'],
            [0, 'redo'],
          ],
          'Dan Roy',
        ],
        [
          'an old date that a redo replaces',
          DATE,
          '2026-05-01',
          [
            [0, 'set', '2026-06-02'],
            [0, 'undo'],
            [1, 'type', 4, 'ij'],
            [0, 'redo'],
          ],
          '2026-06-02',
        ],
        [
          'a value whose pick is undone, and made bold,',
          COMBO,
          'Ann Lee',
          [
            [0, 'set', 'Dan Roy'],
            [1, 'type', 2, 'ij'],
            [1, 'bold', 2, 4],
            [0, 'undo'],
          ],
          'Ann Lee',
        ],
      ] as const satisfies readonly (readonly [string, string, string, readonly Edit[], string])[])
        test(`text typed in ${name} does not delete the value that returns`, async () => {
          const { people, turn } = await table(PLACES[place](type, value), place, ids);
          for (const edit of edits) turn(edit);
          const shown = people.map(textOf);
          for (const text of shown) {
            expect(text).toContain('ij');
            expect(text.replace('ij', '')).toBe(kept);
          }
          await converged(people[0]!, people[1]!);
        });

      test('text typed after a checkbox that was set twice stays', async () => {
        const { people, turn } = await table(PLACES[place](CHECKBOX, '☐'), place, ids);
        for (const edit of [
          [0, 'set', 'true'],
          [0, 'set', 'false'],
          [1, 'type', 1, 'x'],
          [1, 'type', 2, 'y'],
        ] as const)
          turn(edit);
        for (const person of people) expect(textOf(person)).toEndWith('xy');
        await converged(people[0]!, people[1]!);
      });

      test('an old value goes when its author undoes to it and sets the current value again', async () => {
        const { people, turn } = await table(PLACES[place](COMBO, 'Ann Lee'), place, ids);
        apply(people[0]!, place, [0, 'set', 'Bea Orr']);
        turn([0, 'set', 'Cat Poe']);
        turn([0, 'undo']);
        turn([2, 'set', 'Ann Lee']);
        apply(people[0]!, place, [0, 'undo']);
        turn([0, 'set', 'Ann Lee']);
        expect(people.map(textOf)).toEqual(['Ann Lee', 'Ann Lee', 'Ann Lee']);
        await converged(people[0]!, people[1]!);
      });

      test('edits in turn show everyone what the last person saw', async () => {
        let random = 7919 * (ids[0] + 1);
        const next = (below: number): number => (random = (random * 48271) % 2147483647) % below;
        for (const [type, values] of [
          [COMBO, NAMES],
          [DATE, DAYS],
        ] as const)
          for (let script = 0; script < SCRIPTS; script += 1) {
            const { people, turn } = await table(PLACES[place](type, values[0]!), place, ids);
            const done: Edit[] = [];
            for (let count = 0; count < 10; count += 1) {
              const who = next(3);
              const { length } = textOf(people[who]!);
              const from = next(length + 1);
              const to = Math.min(length, from + 1 + next(3));
              const letters = 'xyz'.slice(0, 1 + next(3));
              const what = next(8);
              const edit: Edit =
                what < 2
                  ? [who, 'set', values[next(4)]!]
                  : what < 4 || from === to
                    ? [who, 'type', from, letters]
                    : what === 4
                      ? [who, 'replace', from, to, letters]
                      : [who, (['cut', 'bold', 'comment'] as const)[what - 5]!, from, to];
              done.push(edit);
              const seen = turn(edit);
              expect([JSON.stringify(done), ...people.map(textOf)]).toEqual([
                JSON.stringify(done),
                seen,
                seen,
                seen,
              ]);
            }
            await converged(people[0]!, people[1]!);
            closePeers();
          }
      }, 60_000);
    });
  }
}
