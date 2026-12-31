/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
/**
 * Two participants set one content control (`w:sdt`, ECMA-376 Part 1 §17.5.2) at the same time.
 * A dropdown (§17.5.2.15), a combo box (§17.5.2.5), a date (§17.5.2.7) and a checkbox hold one
 * choice, so one value stays, and placeholder text (§17.5.2.39) never joins a value.
 */
import { afterEach, describe, expect, test } from 'bun:test';
import * as Y from 'yjs';
import { zipDocument } from './document-peer-support.ts';
import {
  closePeers,
  converged,
  para,
  peer,
  run,
  savedXml,
  stored,
  sync,
  type Peer,
} from './document-field-peers.ts';
afterEach(closePeers);

const list = (type: string): string =>
  `<w:${type}>${['Ann', 'Bea', 'Cat', 'Dan'].map((name) => `<w:listItem w:displayText="${name}" w:value="${name}"/>`).join('')}</w:${type}>`;
const DROPDOWN = list('dropDownList');
const COMBO = list('comboBox');
const DATE =
  '<w:date w:fullDate="2026-05-01T00:00:00Z"><w:dateFormat w:val="yyyy-MM-dd"/></w:date>';
const CHECKBOX =
  '<w14:checkbox xmlns:w14="http://schemas.microsoft.com/office/word/2010/wordml">' +
  '<w14:checked w14:val="0"/><w14:checkedState w14:val="2612" w14:font="MS Gothic"/>' +
  '<w14:uncheckedState w14:val="2610" w14:font="MS Gothic"/></w14:checkbox>';
const PLAIN = '<w:text/>';

const control = (type: string, content: string): string =>
  `<w:sdt><w:sdtPr>${type}</w:sdtPr><w:sdtContent>${content}</w:sdtContent></w:sdt>`;
const PLACES = {
  'in a line': (type: string, value: string) =>
    zipDocument(para(run('A ') + control(type, run(value)) + run(' Z')) + para(run('end'))),
  'around a paragraph': (type: string, value: string) =>
    zipDocument(control(type, para(run(value))) + para(run('end'))),
};
/** Yjs orders two edits at one place by client ID, so each race runs both ways. */
const ORDERS = [
  [11, 22],
  [22, 11],
] as const;

const set = (person: Peer, value: string): void => {
  const surface = person.editor.surface!;
  const [first] = surface.layout().contentControls!;
  expect(surface.contentControls.setValue(first!.id, value)).toBe(true);
};
const step = (person: Peer, type: 'undo' | 'redo'): void =>
  void expect(person.editor.exec({ type }).ok).toBe(true);
const exchange = (...people: Peer[]): void => {
  for (let round = 0; round < 3; round += 1)
    for (const a of people) for (const b of people) if (a !== b) sync(a, b);
};
const textOf = (person: Peer): string =>
  person.editor
    .surface!.session.bodyText()
    .replace(/\n?end$/, '')
    .replace(/^A | Z$/g, '');

/** What the control shows, with the attribute that repeats its value. */
async function reads(a: Peer, b: Peer): Promise<{ text: string; attribute: string | null }> {
  const xml = await converged(a, b);
  expect(textOf(b)).toBe(textOf(a));
  expect(xml.match(/<w:sdt>/g)).toHaveLength(1);
  const attribute = /(?:w:lastValue|w:fullDate|<w14:checked w14:val)="([^"]*)"/.exec(xml);
  return { text: textOf(a), attribute: attribute?.[1]?.replace('T00:00:00Z', '') ?? null };
}

async function two(bytes: Uint8Array, [first, second]: readonly [number, number]) {
  const a = await peer('Alice', undefined, bytes, undefined, first);
  const b = await peer('Bob', a, undefined, undefined, second);
  exchange(a, b);
  return { a, b };
}

for (const [place, build] of Object.entries(PLACES)) {
  for (const order of ORDERS) {
    describe(`a control ${place}, clients ${order.join(' and ')}`, () => {
      for (const [name, type, before, mine, theirs] of [
        ['dropdown', DROPDOWN, 'Ann', 'Bea', 'Cat'],
        ['combo box', COMBO, 'Ann', 'Bea', 'Cat'],
        ['date', DATE, '2026-05-01', '2026-06-02', '2026-07-03'],
      ] as const) {
        const original = { text: before, attribute: type === DATE ? before : null };
        const value = (text: string) => ({ text, attribute: text });

        test(`a ${name} keeps one of two values, through undo and redo`, async () => {
          const { a, b } = await two(build(type, before), order);
          set(a, mine);
          set(b, theirs);
          exchange(a, b);
          const kept = order[0] > order[1] ? mine : theirs;
          expect(await reads(a, b)).toEqual(value(kept));
          const late = await peer('Cara', stored(Y.encodeStateAsUpdate(a.ydoc)));
          expect(await savedXml(late)).toBe(await savedXml(a));

          step(a, 'undo');
          exchange(a, b);
          expect(await reads(a, b)).toEqual(value(theirs));
          step(a, 'redo');
          exchange(a, b);
          expect(await reads(a, b)).toEqual(value(kept));
          step(b, 'undo');
          exchange(a, b);
          expect(await reads(a, b)).toEqual(value(mine));
          step(b, 'redo');
          exchange(a, b);
          expect(await reads(a, b)).toEqual(value(kept));
          step(a, 'undo');
          step(b, 'undo');
          exchange(a, b);
          expect(await reads(a, b)).toEqual(original);
        });

        test(`a ${name} that both set to one value holds it once`, async () => {
          const { a, b } = await two(build(type, before), order);
          set(a, mine);
          set(b, mine);
          exchange(a, b);
          expect(await reads(a, b)).toEqual(value(mine));
          step(a, 'undo');
          exchange(a, b);
          expect(await reads(a, b)).toEqual(value(mine));
        });
      }

      test('a person who picks twice offline still leaves one value', async () => {
        const { a, b } = await two(build(DROPDOWN, 'Ann'), order);
        set(a, 'Bea');
        set(b, 'Bea');
        set(b, 'Cat');
        exchange(a, b);
        const kept = order[0] > order[1] ? 'Bea' : 'Cat';
        expect(await reads(a, b)).toEqual({ text: kept, attribute: kept });
      });

      test('three people leave one value', async () => {
        const { a, b } = await two(build(DROPDOWN, 'Ann'), order);
        const c = await peer('Cara', a, undefined, undefined, 33);
        exchange(a, b, c);
        set(a, 'Bea');
        set(b, 'Cat');
        set(c, 'Dan');
        exchange(a, b, c);
        expect(await reads(a, b)).toEqual({ text: 'Dan', attribute: 'Dan' });
        expect(await converged(b, c)).toBe(await savedXml(a));
      });

      test('a checkbox that both check shows one mark', async () => {
        const { a, b } = await two(build(CHECKBOX, '☐'), order);
        set(a, 'true');
        set(b, 'true');
        exchange(a, b);
        const checked = await reads(a, b);
        expect(checked.text).toHaveLength(1);
        expect(checked.attribute).toBe('1');
        step(a, 'undo');
        exchange(a, b);
        expect(await reads(a, b)).toEqual(checked);
        step(b, 'undo');
        exchange(a, b);
        expect(await reads(a, b)).toEqual({ text: '☐', attribute: '0' });
      });

      for (const [name, type] of [
        ['combo box', COMBO],
        ['plain text control', PLAIN],
      ] as const)
        test(`a value stays when another person clears the ${name}`, async () => {
          const { a, b } = await two(build(type, 'Ann'), order);
          set(a, '');
          set(b, 'Cat');
          exchange(a, b);
          const value = { text: 'Cat', attribute: type === COMBO ? 'Cat' : null };
          expect(await reads(a, b)).toEqual(value);
          step(a, 'undo');
          exchange(a, b);
          expect(await reads(a, b)).toEqual(value);
          step(a, 'redo');
          exchange(a, b);
          expect(await reads(a, b)).toEqual(value);
          step(b, 'undo');
          exchange(a, b);
          expect((await reads(a, b)).text).toBe('');
        });

      test('text that two people set in a plain text control stays, both parts', async () => {
        const { a, b } = await two(build(PLAIN, 'Ann'), order);
        set(a, 'Bea');
        set(b, 'Cat');
        exchange(a, b);
        expect(['BeaCat', 'CatBea']).toContain((await reads(a, b)).text);
      });
    });
  }
}
