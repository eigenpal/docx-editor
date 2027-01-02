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
import { reviewModule } from '../../review/review-module.ts';
import { zipDocument } from './document-peer-support.ts';
import {
  caret,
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
/** Select `length` characters of the value from `from`. */
function select(person: Peer, place: string, from: number, length: number): void {
  const surface = person.editor.surface!;
  const paragraphId = surface.session.paragraphIds()[0]!;
  const start = (place === 'in a line' ? 2 : 0) + from;
  surface.setSelection({
    anchor: { paragraphId, offset: start },
    head: { paragraphId, offset: start + length },
  });
}
const comment = (person: Peer, place: string, from: number, length: number): void => {
  select(person, place, from, length);
  expect(person.editor.addComment('Check this')).toEqual({ ok: true, changed: true });
};
const suggest = (person: Peer, value: string): void => {
  expect(person.editor.exec({ type: 'setEditingMode', mode: 'suggesting' }).ok).toBe(true);
  set(person, value);
};
const typeAt = (person: Peer, place: string, at: number, text: string): void => {
  select(person, place, at, 0);
  expect(person.editor.exec({ type: 'insertText', text }).ok).toBe(true);
};
const suggestLetter = (person: Peer, place: string, at: number, text: string): void => {
  expect(person.editor.exec({ type: 'setEditingMode', mode: 'suggesting' }).ok).toBe(true);
  typeAt(person, place, at, text);
};
const bold = (person: Peer, place: string, from: number, length: number): void => {
  select(person, place, from, length);
  expect(person.editor.exec({ type: 'toggleMark', mark: 'bold' }).ok).toBe(true);
};
/** The document's text, with `{-deleted}` and `{+inserted}` suggestions. */
async function marked(a: Peer, b: Peer): Promise<string> {
  const marks = (await converged(a, b))
    .replace(/<w:sym [^>]*w:char="(\w+)"[^>]*>/g, '$1')
    .replace(/<w:del [^>]*>/g, '{-')
    .replace(/<w:ins [^>]*>/g, '{+')
    .replace(/<\/w:(?:del|ins)>/g, '}');
  return plainText(marks)
    .replace(/end$/, '')
    .replace(/^A | Z$/g, '');
}
const count = (xml: string, tag: RegExp): number => xml.match(tag)?.length ?? 0;
const ANCHORS = /<w:comment(?:RangeStart|RangeEnd|Reference) /g;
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
  const a = await peer('Alice', undefined, bytes, undefined, first, [reviewModule()]);
  const b = await peer('Bob', a, undefined, undefined, second, [reviewModule()]);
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

      for (const [name, again] of [
        ['picks it again', (a: Peer) => set(a, 'Bea')],
        ['makes a part of it bold', (a: Peer) => bold(a, place, 1, 2)],
        ['comments on a part of it', (a: Peer) => comment(a, place, 1, 1)],
      ] as const)
        test(`a value stays one choice when its author ${name}`, async () => {
          const { a, b } = await two(build(DROPDOWN, 'Ann'), order);
          set(a, 'Bea');
          again(a);
          set(b, 'Cat');
          exchange(a, b);
          const kept = order[0] > order[1] ? 'Bea' : 'Cat';
          expect(await converged(a, b)).toContain(`w:lastValue="${kept}"`);
          expect([textOf(a), textOf(b)]).toEqual([kept, kept]);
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

      test('a label typed beside a checkbox that another person checks stays', async () => {
        const { a, b } = await two(build(CHECKBOX, '☐'), order);
        set(a, 'true');
        typeAt(b, place, 1, 'xy');
        exchange(a, b);
        const { text } = await reads(a, b);
        expect(text).toEndWith('xy');
        expect(text).toHaveLength(3);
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

      test('a pick replaces what another person types in a combo box, also when reopened', async () => {
        const { a, b } = await two(build(COMBO, 'Ann'), order);
        caret(a, 0, place === 'in a line' ? 4 : 2);
        expect(a.editor.exec({ type: 'insertText', text: 'x' }).ok).toBe(true);
        set(b, 'Cat');
        exchange(a, b);
        expect(await reads(a, b)).toEqual({ text: 'Cat', attribute: 'Cat' });
        const reopened = await peer('Rex', undefined, new Uint8Array(await a.editor.save()));
        expect(textOf(reopened)).toBe('Cat');
        step(b, 'undo');
        exchange(a, b);
        expect((await reads(a, b)).text).toBe('Anxn');
      });

      // Review marks and bookmarks inside the control are no values (`CT_MarkupRange`).
      for (const [name, from, length] of [
        ['the value', 0, 3],
        ['a part of the value', 1, 1],
      ] as const) {
        test(`a comment on ${name} stays when another person picks`, async () => {
          const { a, b } = await two(build(DROPDOWN, 'Ann'), order);
          set(a, 'Bea');
          comment(b, place, from, length);
          exchange(a, b);
          const xml = await converged(a, b);
          expect([textOf(a), textOf(b)]).toEqual(['Bea', 'Bea']);
          expect(xml).toContain('w:lastValue="Bea"');
          expect(count(xml, ANCHORS)).toBe(3);
        });

        test(`a pick after a comment on ${name} keeps the comment`, async () => {
          const { a, b } = await two(build(DROPDOWN, 'Ann'), order);
          set(a, 'Bea');
          exchange(a, b);
          comment(b, place, from, length);
          exchange(a, b);
          expect(await reads(a, b)).toEqual({ text: 'Bea', attribute: 'Bea' });
          set(a, 'Dan');
          exchange(a, b);
          expect(await reads(a, b)).toEqual({ text: 'Dan', attribute: 'Dan' });
          expect(count(await savedXml(b), ANCHORS)).toBe(3);
        });
      }

      for (const suggesting of [false, true])
        for (const from of [0, 2])
          test(`a comment from ${from} to the end and text ${suggesting ? 'suggested' : 'typed'} there keep one control`, async () => {
            const { a, b } = await two(build(PLAIN, 'Ann'), order);
            comment(a, place, from, 3 - from);
            (suggesting ? suggestLetter : typeAt)(b, place, 3, 'xy');
            exchange(a, b);
            expect((await reads(a, b)).text).toBe('Annxy');
            const xml = await converged(a, b);
            expect(count(xml, ANCHORS)).toBe(3);
            const content = /<w:sdtContent>.*<\/w:sdtContent>/s.exec(xml)![0];
            expect(plainText(content)).toBe('Annxy');
          });

      test('two people comment on one value, and both comments stay', async () => {
        const { a, b } = await two(build(DROPDOWN, 'Ann'), order);
        comment(a, place, 0, 3);
        comment(b, place, 0, 3);
        exchange(a, b);
        expect((await reads(a, b)).text).toBe('Ann');
        expect(count(await savedXml(a), ANCHORS)).toBe(6);
      });

      test('a bookmark in the value stays when another person picks', async () => {
        const { a, b } = await two(build(DATE, '2026-05-01'), order);
        set(a, '2026-06-02');
        select(b, place, 0, 10);
        expect(b.editor.exec({ type: 'insertBookmark', name: 'Due' }).ok).toBe(true);
        exchange(a, b);
        expect(await reads(a, b)).toEqual({ text: '2026-06-02', attribute: '2026-06-02' });
        expect(count(await savedXml(a), /<w:bookmark(?:Start|End) /g)).toBe(2);
      });

      for (const [name, type, before, mine, theirs, later] of [
        ['dropdown', DROPDOWN, 'Ann', 'Bea', 'Cat', 'Dan'],
        ['date', DATE, '2026-05-01', '2026-06-02', '2026-07-03', '2026-08-04'],
        ['combo box', COMBO, 'Ann', 'Bea', 'Cat', ''],
      ] as const) {
        const next = later === '' ? 'cleared' : 'set again';
        test(`an undo of a ${name} ${next} since does not bring the other value back`, async () => {
          const { a, b } = await two(build(type, before), order);
          set(a, mine);
          set(b, theirs);
          exchange(a, b);
          set(b, later);
          exchange(a, b);
          const shown = { text: later, attribute: later };
          expect(await reads(a, b)).toEqual(shown);
          step(a, 'undo');
          exchange(a, b);
          expect(await reads(a, b)).toEqual(shown);
          step(b, 'undo');
          exchange(a, b);
          expect(await reads(a, b)).toEqual({ text: theirs, attribute: theirs });
        });
      }

      test('an undo after the control was deleted with its line returns no value', async () => {
        const { a, b } = await two(build(DROPDOWN, 'Ann'), order);
        set(a, 'Bea');
        set(b, 'Cat');
        exchange(a, b);
        select(b, 'around a paragraph', 0, place === 'in a line' ? 7 : 3);
        expect(b.editor.exec({ type: 'deleteText' }).ok).toBe(true);
        exchange(a, b);
        // A control around the paragraph stays and shows its prompt.
        const left = textOf(a);
        expect(left).not.toMatch(/Ann|Bea|Cat/);
        step(a, 'undo');
        exchange(a, b);
        await converged(a, b);
        expect(textOf(a)).toBe(left);
      });

      for (const [name, type, before, mine, theirs] of [
        ['dropdown', DROPDOWN, 'Ann', 'Bea', 'Cat'],
        ['date', DATE, '2026-05-01', '2026-06-02', '2026-07-03'],
      ] as const)
        for (const at of ['at the same time', 'before'] as const)
          test(`a ${name} set ${at} replaces the value an undo puts back`, async () => {
            const { a, b } = await two(build(type, before), order);
            const shown = { text: theirs, attribute: theirs };
            set(a, mine);
            exchange(a, b);
            if (at === 'at the same time') step(a, 'undo');
            set(b, theirs);
            exchange(a, b);
            if (at === 'before') {
              step(a, 'undo');
              exchange(a, b);
            }
            expect(await reads(a, b)).toEqual(shown);
            step(a, 'redo');
            exchange(a, b);
            expect(await reads(a, b)).toEqual(shown);
          });

      test('a pick replaces the value another person redoes at the same time', async () => {
        const { a, b } = await two(build(DROPDOWN, 'Ann'), order);
        set(a, 'Bea');
        step(a, 'undo');
        exchange(a, b);
        step(a, 'redo');
        set(b, 'Cat');
        exchange(a, b);
        expect(await reads(a, b)).toEqual({ text: 'Cat', attribute: 'Cat' });
        step(b, 'undo');
        exchange(a, b);
        expect(await reads(a, b)).toEqual({ text: 'Bea', attribute: 'Bea' });
      });

      for (const [name, type, before, mine, theirs, shown] of [
        ['dropdown', DROPDOWN, 'Ann', 'Bea', 'Cat', 'Cat'],
        ['combo box', COMBO, 'Ann', 'Bea', 'Cat', 'Cat'],
        ['date', DATE, '2026-05-01', '2026-07-03', '2026-06-02', '2026-06-02'],
        ['checkbox', CHECKBOX, '☐', null, 'true', '2612'],
      ] as const) {
        const suggestion = `{-${before}}{+${shown}}`;

        for (const [action, result] of [
          ['acceptAllRevisions', shown],
          ['rejectAllRevisions', before],
        ] as const)
          test(`an undo of ${action} returns the whole suggestion in a ${name}`, async () => {
            const { a, b } = await two(build(type, before), order);
            suggest(b, theirs);
            exchange(a, b);
            expect(await marked(a, b)).toBe(suggestion);
            expect(a.editor.exec({ type: action }).ok).toBe(true);
            exchange(a, b);
            expect(await marked(a, b)).toBe(result);
            step(a, 'undo');
            exchange(a, b);
            expect(await marked(a, b)).toBe(suggestion);
            step(a, 'redo');
            exchange(a, b);
            expect(await marked(a, b)).toBe(result);
          });

        if (mine === null) continue;
        test(`a pick over a suggestion in a ${name} is whole, through undo and redo`, async () => {
          const { a, b } = await two(build(type, before), order);
          suggest(b, theirs);
          exchange(a, b);
          set(a, mine);
          exchange(a, b);
          expect(await marked(a, b)).toBe(`{-${before}}${mine}`);
          step(a, 'undo');
          exchange(a, b);
          expect(await marked(a, b)).toBe(suggestion);
          step(a, 'redo');
          exchange(a, b);
          expect(await marked(a, b)).toBe(`{-${before}}${mine}`);
        });

        test(`a suggestion in a ${name} stays beside a pick at the same time`, async () => {
          const { a, b } = await two(build(type, before), order);
          set(a, mine);
          suggest(b, theirs);
          exchange(a, b);
          expect(await marked(a, b)).toBe(`${mine}{+${shown}}`);
          step(a, 'undo');
          exchange(a, b);
          expect(await marked(a, b)).toBe(`${before}{+${shown}}`);
          step(a, 'redo');
          exchange(a, b);
          expect(await marked(a, b)).toBe(`${mine}{+${shown}}`);
        });
      }

      // An edit inside a value is not a new value: it merges by character, as typing does.
      for (const [name, type, value, cut] of [
        ['combo box', COMBO, 'Ann Lee', 3],
        ['date', DATE, '2026-05-01', 4],
      ] as const) {
        const head = value.slice(0, cut);
        const tail = value.slice(cut);

        test(`an undo of a letter suggested in a ${name} and then accepted marks no text`, async () => {
          const { a, b } = await two(build(type, value), order);
          suggestLetter(a, place, cut, 'X');
          exchange(a, b);
          expect(await marked(a, b)).toBe(`${head}{+X}${tail}`);
          expect(b.editor.exec({ type: 'acceptAllRevisions' }).ok).toBe(true);
          exchange(a, b);
          expect(await marked(a, b)).toBe(`${head}X${tail}`);
          step(a, 'undo');
          exchange(a, b);
          expect(await marked(a, b)).toBe(value);
        });

        for (const [action, edit, after] of [
          ['types', (b: Peer) => typeAt(b, place, 1, 'Y'), `${value[0]}Y${value.slice(1)}`],
          ['comments', (b: Peer) => comment(b, place, 1, 1), value],
          ['makes a part bold', (b: Peer) => bold(b, place, 1, 1), value],
        ] as const) {
          const kept = async (b: Peer): Promise<void> => {
            const xml = await savedXml(b);
            if (action === 'comments')
              expect(xml).toMatch(
                /<w:commentRangeStart [^>]*>(?:(?!<w:commentRangeEnd).)*<w:t[ >].*<w:commentRangeEnd /
              );
            if (action === 'makes a part bold') expect(xml).toContain('<w:b/>');
          };

          test(`a letter suggested in a ${name} while another person ${action} keeps both`, async () => {
            const { a, b } = await two(build(type, value), order);
            suggestLetter(a, place, cut, 'X');
            edit(b);
            exchange(a, b);
            const at = after.length - tail.length;
            expect(await marked(a, b)).toBe(`${after.slice(0, at)}{+X}${after.slice(at)}`);
            await kept(b);
          });

          test(`an undo of a letter suggested in a ${name} keeps it when another person ${action}`, async () => {
            const { a, b } = await two(build(type, value), order);
            suggestLetter(a, place, cut, 'X');
            exchange(a, b);
            edit(b);
            exchange(a, b);
            step(a, 'undo');
            exchange(a, b);
            expect(await marked(a, b)).toBe(after);
            await kept(b);
          });
        }
      }

      for (const [name, type, before, value, cut] of [
        ['combo box', COMBO, 'Bea', 'Ann Lee', 3],
        ['dropdown', DROPDOWN, 'Ann', 'Bea', 1],
        ['date', DATE, '2026-05-01', '2026-06-02', 4],
      ] as const)
        for (const [action, mark] of [
          ['bold', bold],
          ['commented', comment],
        ] as const)
          for (const by of ['the same person', 'another person'] as const)
            test(`an undo returns the deleted part of a ${name} that ${by} made ${action}`, async () => {
              const { a, b } = await two(build(type, before), order);
              set(b, value);
              exchange(a, b);
              mark(by === 'another person' ? b : a, place, cut, value.length - cut);
              exchange(a, b);
              select(a, place, cut, value.length - cut);
              if (!a.editor.exec({ type: 'deleteText' }).ok) a.editor.surface!.deleteBackward();
              exchange(a, b);
              expect(textOf(b)).toBe(value.slice(0, cut));
              step(a, 'undo');
              exchange(a, b);
              expect(await marked(a, b)).toBe(value);
            });

      test('a deleted part of a value returns each time, and gives way to a later pick', async () => {
        const { a, b } = await two(build(COMBO, 'Bea'), order);
        set(b, 'Ann Lee');
        exchange(a, b);
        bold(b, place, 3, 4);
        exchange(a, b);
        const cut = (): void => {
          select(a, place, 3, 4);
          expect(a.editor.exec({ type: 'deleteText' }).ok).toBe(true);
          exchange(a, b);
          expect(textOf(b)).toBe('Ann');
        };
        for (let round = 0; round < 3; round += 1) {
          cut();
          step(a, 'undo');
          exchange(a, b);
          expect(await marked(a, b)).toBe('Ann Lee');
        }
        step(a, 'redo');
        exchange(a, b);
        expect(await marked(a, b)).toBe('Ann');
        set(b, 'Cat');
        exchange(a, b);
        step(a, 'undo');
        exchange(a, b);
        expect(await reads(a, b)).toEqual({ text: 'Cat', attribute: 'Cat' });
      });

      test('a deleted part of a value returns after many later deletions in the line', async () => {
        const { a, b } = await two(build(COMBO, 'Ann Lee'), order);
        set(b, 'Bea Orr');
        exchange(a, b);
        comment(b, place, 3, 2);
        exchange(a, b);
        select(a, place, 3, 2);
        if (!a.editor.exec({ type: 'deleteText' }).ok) a.editor.surface!.deleteBackward();
        exchange(a, b);
        expect(textOf(b)).toBe('Bearr');
        const after = place === 'in a line' ? 6 : 5;
        typeAt(a, place, after, 'x'.repeat(140));
        exchange(a, b);
        for (let left = 140; left > 0; left -= 1) {
          select(a, place, after + left, 0);
          a.editor.surface!.deleteBackward();
          sync(a, b);
        }
        exchange(a, b);
        expect(textOf(b)).toBe('Bearr');
        for (let steps = 0; steps < 200 && textOf(a) !== 'Bea Orr'; steps += 1)
          if (!a.editor.exec({ type: 'undo' }).ok) break;
        exchange(a, b);
        expect(await marked(a, b)).toBe('Bea Orr');
      });

      test('a value set over a cleared control gives the placeholder back when undone', async () => {
        const { a, b } = await two(build(`<w:showingPlcHdr/>${COMBO}`, 'Pick one'), order);
        set(a, 'Bea');
        set(b, 'Cat');
        exchange(a, b);
        step(a, 'undo');
        step(b, 'undo');
        exchange(a, b);
        expect(textOf(a)).toBe('Pick one');
        expect(count(await converged(a, b), /<w:showingPlcHdr\/>/g)).toBe(1);
      });

      test('a pick stays in the control when the value that lost before it is undone', async () => {
        const { a, b } = await two(build(COMBO, 'Ann'), order);
        // The value of the higher client ID stays.
        const [winner, loser] = order[0] > order[1] ? [a, b] : [b, a];
        set(winner, 'Bea');
        set(loser, 'Cat');
        set(winner, 'Dan');
        exchange(a, b);
        step(loser, 'undo');
        set(loser, 'Bea');
        set(winner, 'Cat');
        exchange(a, b);
        const { text } = await reads(a, b);
        expect(['Bea', 'Cat']).toContain(text);
        const [content] = /<w:sdtContent>.*<\/w:sdtContent>/s.exec(await converged(a, b))!;
        expect(plainText(content)).toBe(text);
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

for (const order of ORDERS)
  test(`a later pick stays when a comment had split the control, clients ${order.join(' and ')}`, async () => {
    const { a, b } = await two(PLACES['in a line'](COMBO, 'Ann Lee'), order);
    // The value of the higher client ID stays.
    const [winner, loser] = order[0] > order[1] ? [a, b] : [b, a];
    comment(loser, 'in a line', 3, 2);
    exchange(a, b);
    set(loser, 'Dan');
    set(winner, 'Bea');
    exchange(a, b);
    expect(textOf(a)).toBe('Bea');
    set(loser, 'Cat');
    exchange(a, b);
    expect(textOf(b)).toBe(textOf(a));
    expect(textOf(a)).toBe('Cat');
  });
