/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
/**
 * Two participants suggest values for one content control (`w:sdt`, ECMA-376 Part 1 §17.5.2) at
 * the same time, or decide differently about one suggested value. The document keeps one
 * control with one `w:id` (§17.5.2.18), and the control keeps a value.
 */
import { afterEach, describe, expect, test } from 'bun:test';
import * as Y from 'yjs';
import type { OoxmlNode } from '@docx-editor.dev/core/store';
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
const DATE =
  '<w:date w:fullDate="2026-05-01T00:00:00Z"><w:dateFormat w:val="yyyy-MM-dd"/></w:date>';
const CHECKBOX =
  '<w14:checkbox xmlns:w14="http://schemas.microsoft.com/office/word/2010/wordml">' +
  '<w14:checked w14:val="0"/><w14:checkedState w14:val="2612" w14:font="MS Gothic"/>' +
  '<w14:uncheckedState w14:val="2610" w14:font="MS Gothic"/></w14:checkbox>';

const control = (type: string, content: string): string =>
  `<w:sdt><w:sdtPr><w:id w:val="77"/>${type}</w:sdtPr><w:sdtContent>${content}</w:sdtContent></w:sdt>`;
const PLACES = {
  'in a line': (type: string, value: string) =>
    zipDocument(para(run('A ') + control(type, run(value)) + run(' Z')) + para(run('end'))),
  'around a paragraph': (type: string, value: string) =>
    zipDocument(control(type, para(run(value))) + para(run('end'))),
};
/** A control that a link (`w:hyperlink`, §17.16.22) holds, in the same line. */
const inLink = (type: string, value: string) =>
  zipDocument(
    para(
      run('A ') +
        `<w:hyperlink w:anchor="mark">${control(type, run(value))}</w:hyperlink>` +
        run(' Z')
    ) + para(run('end'))
  );
const ORDERS = [
  [11, 22],
  [22, 11],
] as const;

const step = (person: Peer, type: 'undo' | 'redo'): void =>
  void expect(person.editor.exec({ type }).ok).toBe(true);
const suggest = (person: Peer, value: string): void => {
  expect(person.editor.exec({ type: 'setEditingMode', mode: 'suggesting' }).ok).toBe(true);
  const surface = person.editor.surface!;
  const [first] = surface.layout().contentControls!;
  expect(surface.contentControls.setValue(first!.id, value)).toBe(true);
};
const decideAll = (person: Peer, op: 'acceptAllRevisions' | 'rejectAllRevisions'): void =>
  void expect(person.editor.surface!.session.applyTreeOps([{ op }]).committed).toBe(true);
const stopCapturing = ({ session }: Peer): void =>
  (session as unknown as { undoManager: Y.UndoManager }).undoManager.stopCapturing();
/** Accept or reject the suggestions of one author, each in its own undo step. */
const decide = (person: Peer, author: string, type: 'accept' | 'reject'): number => {
  let count = 0;
  const { session } = person.editor.surface!;
  const next = (node: OoxmlNode): TreeRevision | null => {
    if (node.kind === 'textValue') return null;
    const read = (name: string) => node.attributes.find((one) => one.localName === name)?.value;
    if (['ins', 'del'].includes(node.localName) && read('author') === author)
      return { id: read('id')!, author, date: read('date')! };
    for (const child of node.children) {
      const found = next(child);
      if (found) return found;
    }
    return null;
  };
  for (let left = 8; left > 0; left -= 1) {
    const revision = next(session.part().root);
    if (!revision) return count;
    stopCapturing(person);
    count += 1;
    expect(session.applyTreeOps([{ op: `${type}Revision`, revision }]).committed).toBe(true);
  }
  return count;
};
const exchange = (...people: Peer[]): void => {
  for (let round = 0; round < 3; round += 1)
    for (const a of people) for (const b of people) if (a !== b) sync(a, b);
};
/** The document's text, with `{-deleted}` and `{+inserted}` suggestions, and its one control. */
async function reads(a: Peer, b: Peer): Promise<{ text: string; value: string | null }> {
  const xml = await converged(a, b);
  expect(xml.match(/<w:sdt>/g)).toHaveLength(1);
  expect(xml.match(/<w:id w:val="77"\/>/g)).toHaveLength(1);
  const text = plainText(
    xml
      .replace(/<w:del [^>]*>/g, '{-')
      .replace(/<w:ins [^>]*>/g, '{+')
      .replace(/<\/w:(?:del|ins)>/g, '}')
  )
    .replace(/end$/, '')
    .replace(/^A | Z$/g, '');
  const value = /(?:w:lastValue|w:fullDate|<w14:checked w14:val)="([^"]*)"/.exec(xml);
  return { text, value: value?.[1]?.replace('T00:00:00Z', '') ?? null };
}

async function two(bytes: Uint8Array, [first, second]: readonly [number, number]) {
  const a = await peer('Alice', undefined, bytes, undefined, first, [reviewModule()]);
  const b = await peer('Bob', a, undefined, undefined, second, [reviewModule()]);
  exchange(a, b);
  return { a, b };
}

type TreeRevision = { id: string; author: string; date: string };

const KINDS = [
  ['dropdown', DROPDOWN, 'Ann', 'Bea', 'Cat', 'Ann', 'Bea', 'Cat'],
  ['date', DATE, '2026-05-01', '2026-06-02', '2026-07-03', null, '2026-06-02', '2026-07-03'],
  ['text control', '<w:text/>', 'Ann', 'Bea', 'Cat', null, null, null],
] as const;

/** Split the first paragraph in front of its control. */
const split = (person: Peer): void => {
  expect(person.editor.exec({ type: 'setEditingMode', mode: 'editing' }).ok).toBe(true);
  caret(person, 0, 1);
  expect(person.editor.exec({ type: 'splitParagraph' }).ok).toBe(true);
};

for (const order of ORDERS) {
  describe(`a paragraph split in front of its control, clients ${order.join(' and ')}`, () => {
    for (const splitter of ['the first', 'the second'])
      test(`two suggested values stay in one control when ${splitter} splits`, async () => {
        const { a, b } = await two(PLACES['in a line'](DROPDOWN, 'Ann'), order);
        if (splitter === 'the first') split(a);
        else split(b);
        suggest(a, 'Bea');
        suggest(b, 'Cat');
        exchange(a, b);
        const { text } = await reads(a, b);
        expect(text).toContain('{+Bea}');
        expect(text).toContain('{+Cat}');
        // Each suggestion keeps its own properties. The old value can lose its strike.
        step(a, 'undo');
        exchange(a, b);
        expect(await reads(a, b)).toMatchObject({
          text: expect.stringContaining('{+Cat}'),
          value: 'Cat',
        });
        step(a, 'redo');
        step(b, 'undo');
        exchange(a, b);
        expect(await reads(a, b)).toMatchObject({
          text: expect.stringContaining('{+Bea}'),
          value: 'Bea',
        });
      });
  });
}

for (const order of ORDERS)
  test(`a comment on one of two values leaves no empty control, clients ${order.join(' and ')}`, async () => {
    // The end mark (`w:commentRangeEnd`, §17.13.4.3) stands between the two values.
    for (const value of ['Bea', 'Cat', 'Dan']) {
      const { a, b } = await two(PLACES['in a line'](DROPDOWN, 'Ann'), order);
      const choose = (person: Peer, name: string): void => {
        const surface = person.editor.surface!;
        expect(
          surface.contentControls.setValue(surface.layout().contentControls![0]!.id, name)
        ).toBe(true);
      };
      split(a);
      choose(a, 'Bea');
      choose(b, 'Cat');
      exchange(a, b);
      expect((await reads(a, b)).text).toContain('CatBea');
      const [commenter, setter] = order[0] < order[1] ? [b, a] : [a, b];
      const surface = commenter.editor.surface!;
      const paragraphId = surface.session.paragraphIds()[1]!;
      surface.setSelection({
        anchor: { paragraphId, offset: 1 },
        head: { paragraphId, offset: 4 },
      });
      expect(commenter.editor.addComment('Check this').ok).toBe(true);
      choose(setter, value);
      exchange(a, b);
      expect((await reads(a, b)).text).toBe(value);
      expect(await savedXml(a)).toContain('<w:commentRangeEnd');
      closePeers();
    }
  });

for (const order of ORDERS)
  for (const [mode, place, build] of [
    ['editing', 'in a line', PLACES['in a line']],
    ['suggesting', 'in a line', PLACES['in a line']],
    ['editing', 'in a link', inLink],
    ['suggesting', 'in a link', inLink],
  ] as const)
    test(`marks between two parts of a control ${place} stay in it while ${mode}, clients ${order.join(' and ')}`, async () => {
      // The comment on the old value and the new value arrive at the same time, so a mark that
      // the commenter put at the edge of the control can stand between the two values.
      for (const [from, to] of [
        [2, 5],
        [1, 6],
        [5, 6],
        [3, 5],
      ] as const)
        for (const then of ['nothing', 'set', 'undo'] as const) {
          const { a, b } = await two(build(DROPDOWN, 'Ann'), order);
          const surface = a.editor.surface!;
          const paragraphId = surface.session.paragraphIds()[0]!;
          surface.setSelection({
            anchor: { paragraphId, offset: from },
            head: { paragraphId, offset: to },
          });
          expect(a.editor.addComment('Check this').ok).toBe(true);
          const choose = (person: Peer, name: string): void => {
            const target = person.editor.surface!;
            const [first] = target.layout().contentControls!;
            expect(target.contentControls.setValue(first!.id, name)).toBe(true);
          };
          expect(b.editor.exec({ type: 'setEditingMode', mode }).ok).toBe(true);
          choose(b, 'Cat');
          exchange(a, b);
          expect((await reads(a, b)).text).toContain('Cat');
          if (then === 'set') choose(a, 'Bea');
          if (then === 'undo') step(b, 'undo');
          exchange(a, b);
          const { text } = await reads(a, b);
          expect(text).toContain({ nothing: 'Cat', set: 'Bea', undo: 'A' }[then]);
          closePeers();
        }
    });

for (const order of ORDERS) {
  describe(`a comment on a control, clients ${order.join(' and ')}`, () => {
    // `w:commentRangeStart` (§17.13.4.4) splits the content that the new value replaces.
    for (const [name, type, old, mine] of KINDS)
      for (const start of [2, 3])
        test(`a ${name} set while a comment is added at ${start} stays one control`, async () => {
          const { a, b } = await two(PLACES['in a line'](type, old), order);
          const surface = a.editor.surface!;
          const paragraphId = surface.session.paragraphIds()[0]!;
          surface.setSelection({
            anchor: { paragraphId, offset: start },
            head: { paragraphId, offset: 2 + old.length },
          });
          expect(a.editor.addComment('Check this').ok).toBe(true);
          const target = b.editor.surface!;
          const [control] = target.layout().contentControls!;
          expect(target.contentControls.setValue(control!.id, mine)).toBe(true);
          exchange(a, b);
          expect((await reads(a, b)).text).toBe(mine);
        });
  });
}

for (const [place, build] of Object.entries(PLACES)) {
  for (const order of ORDERS) {
    describe(`a control ${place}, clients ${order.join(' and ')}`, () => {
      for (const [name, type, old, mine, theirs, oldValue, myValue, theirValue] of KINDS) {
        test(`two suggested values for a ${name} stay in one control`, async () => {
          const { a, b } = await two(build(type, old), order);
          suggest(a, mine);
          suggest(b, theirs);
          exchange(a, b);
          const { text } = await reads(a, b);
          expect(text).toContain(`{+${mine}}`);
          expect(text).toContain(`{+${theirs}}`);
          decide(a, 'Bob', 'reject');
          decide(a, 'Alice', 'accept');
          exchange(a, b);
          // A rejection removes `w:fullDate`: the date it restores is not recorded anywhere.
          expect(await reads(a, b)).toEqual({
            text: mine,
            value: type === DATE ? null : myValue,
          });
        });

        test(`an undo of one suggested ${name} leaves the other`, async () => {
          const { a, b } = await two(build(type, old), order);
          suggest(a, mine);
          suggest(b, theirs);
          exchange(a, b);
          step(a, 'undo');
          exchange(a, b);
          const left = await reads(a, b);
          expect(left.text).toBe(`{-${old}}{+${theirs}}`);
          // A control around the paragraph has one shared value, which the undo takes back.
          if (place === 'in a line') expect(left.value).toBe(theirValue);
          step(b, 'undo');
          exchange(a, b);
          expect(await reads(a, b)).toMatchObject({ text: old });
        });

        test(`an accept and a reject of one suggested ${name} keep a value`, async () => {
          const { a, b } = await two(build(type, old), order);
          suggest(a, mine);
          exchange(a, b);
          decideAll(a, 'acceptAllRevisions');
          decideAll(b, 'rejectAllRevisions');
          Y.applyUpdate(b.ydoc, Y.encodeStateAsUpdate(a.ydoc), 'relay');
          exchange(a, b);
          const kept = await reads(a, b);
          expect<(typeof kept)[]>([
            { text: mine, value: myValue },
            { text: old, value: oldValue },
          ]).toContainEqual(kept);
          const late = await peer('Cara', stored(Y.encodeStateAsUpdate(b.ydoc)));
          expect(await savedXml(late)).toBe(await savedXml(b));
          caret(a, 1, 3);
          expect(a.editor.exec({ type: 'insertText', text: '!' }).ok).toBe(true);
          exchange(a, b);
          await converged(a, b);
        });

        test(`crossing decisions about a ${name} keep one value`, async () => {
          const { a, b } = await two(build(type, old), order);
          suggest(a, mine);
          exchange(a, b);
          decideAll(a, 'acceptAllRevisions');
          decideAll(b, 'rejectAllRevisions');
          const [fromA, fromB] = [a, b].map(({ ydoc }) => Y.encodeStateAsUpdate(ydoc));
          Y.applyUpdate(b.ydoc, fromA!, 'relay');
          Y.applyUpdate(a.ydoc, fromB!, 'relay');
          exchange(a, b);
          expect(await reads(a, b)).toEqual(
            order[0] > order[1] ? { text: mine, value: myValue } : { text: old, value: oldValue }
          );
          const seen: string[] = [];
          for (const [person, type] of [
            [a, 'undo'],
            [a, 'redo'],
            [b, 'undo'],
            [b, 'redo'],
          ] as const) {
            step(person, type);
            exchange(a, b);
            const { text } = await reads(a, b);
            seen.push(text);
          }
          // Each undo and redo shows one of the two values, and the redo of both the first one.
          expect(seen).toEqual(
            order[0] > order[1] ? [old, mine, mine, mine] : [old, old, mine, old]
          );
        });

        for (const set of ['the one who accepted', 'the one who rejected'])
          test(`undoing a value that ${set} set for a ${name} leaves one value`, async () => {
            const { a, b } = await two(build(type, old), order);
            suggest(a, mine);
            exchange(a, b);
            decideAll(a, 'acceptAllRevisions');
            decideAll(b, 'rejectAllRevisions');
            exchange(a, b);
            const setter = set === 'the one who accepted' ? a : b;
            expect(setter.editor.exec({ type: 'setEditingMode', mode: 'editing' }).ok).toBe(true);
            stopCapturing(setter);
            const surface = setter.editor.surface!;
            const [first] = surface.layout().contentControls!;
            expect(surface.contentControls.setValue(first!.id, theirs)).toBe(true);
            exchange(a, b);
            expect((await reads(a, b)).text).toBe(theirs);
            // The second undo takes back the decision: either value can return, and the
            // suggested one is a suggestion again when its rejection goes.
            for (const type of ['undo', 'undo', 'redo'] as const) {
              step(setter, type);
              exchange(a, b);
              expect([old, mine, `{+${mine}}`]).toContain((await reads(a, b)).text);
            }
          });

        test(`two people who accept different values of a ${name} keep one`, async () => {
          const { a, b } = await two(build(type, old), order);
          suggest(a, mine);
          suggest(b, theirs);
          exchange(a, b);
          const mySteps = decide(a, 'Bob', 'reject') + decide(a, 'Alice', 'accept');
          const theirSteps = decide(b, 'Alice', 'reject') + decide(b, 'Bob', 'accept');
          const [fromA, fromB] = [a, b].map(({ ydoc }) => Y.encodeStateAsUpdate(ydoc));
          Y.applyUpdate(b.ydoc, fromA!, 'relay');
          Y.applyUpdate(a.ydoc, fromB!, 'relay');
          exchange(a, b);
          const { text, value } = await reads(a, b);
          expect(text).toBe(order[0] > order[1] ? mine : theirs);
          if (type === DROPDOWN) expect(value).toBe(text);
          for (const [person, type, times] of [
            [a, 'undo', mySteps],
            [a, 'redo', mySteps],
            [b, 'undo', theirSteps],
            [b, 'redo', theirSteps],
          ] as const) {
            for (let left = times; left > 0; left -= 1) {
              step(person, type);
              exchange(a, b);
              const { text } = await reads(a, b);
              expect<string[]>([mine, theirs]).toContain(text);
            }
          }
          expect((await reads(a, b)).text).toBe(text);
        });
      }

      test('a participant who clears the control after a decision gets no value back', async () => {
        const { a, b } = await two(build(DROPDOWN, 'Ann'), order);
        suggest(a, 'Bea');
        exchange(a, b);
        decideAll(a, 'acceptAllRevisions');
        expect(a.editor.exec({ type: 'setEditingMode', mode: 'editing' }).ok).toBe(true);
        const surface = a.editor.surface!;
        const start = place === 'in a line' ? 2 : 0;
        const paragraphId = surface.session.paragraphIds()[0]!;
        surface.setSelection({
          anchor: { paragraphId, offset: start },
          head: { paragraphId, offset: start + 3 },
        });
        surface.deleteBackward();
        decideAll(b, 'rejectAllRevisions');
        exchange(a, b);
        // The value of the rejection can stay, but the accepted one was cleared.
        expect(await converged(a, b)).not.toContain('>Bea<');
      });

      test('an accept and a reject of a suggested checkbox keep a mark', async () => {
        const { a, b } = await two(build(CHECKBOX, '☐'), order);
        suggest(a, 'true');
        exchange(a, b);
        decideAll(a, 'acceptAllRevisions');
        decideAll(b, 'rejectAllRevisions');
        exchange(a, b);
        const { text, value } = await reads(a, b);
        expect([text, value]).toEqual(value === '1' ? ['☒', '1'] : ['☐', '0']);
      });
    });
  }
}
