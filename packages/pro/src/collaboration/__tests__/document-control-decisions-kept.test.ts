/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
/**
 * A control (`w:sdt`, ECMA-376 Part 1 §17.5.2.31) that lost both texts to opposite decisions gets
 * one of them back. What somebody deletes for another reason stays deleted.
 */
import { afterEach, describe, expect, test } from 'bun:test';
import * as Y from 'yjs';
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

const DROPDOWN = `<w:dropDownList>${['Ann', 'Bea', 'Cat', 'Dan'].map((name) => `<w:listItem w:displayText="${name}" w:value="${name}"/>`).join('')}</w:dropDownList>`;
const DATE =
  '<w:date w:fullDate="2026-05-01T00:00:00Z"><w:dateFormat w:val="yyyy-MM-dd"/></w:date>';
const build = (content: string, type = DROPDOWN): Uint8Array =>
  zipDocument(
    para(
      `${run('A ')}<w:sdt><w:sdtPr>${type}</w:sdtPr><w:sdtContent>${content}</w:sdtContent></w:sdt>${run(' Z')}`
    ) + para(run('end'))
  );
const ORDERS = [
  [11, 22, 33],
  [11, 33, 22],
  [22, 11, 33],
  [22, 33, 11],
  [33, 11, 22],
  [33, 22, 11],
] as const;

const exchange = (...people: Peer[]): void => {
  for (let round = 0; round < 4; round += 1)
    for (const a of people) for (const b of people) if (a !== b) sync(a, b);
};
const mode = (person: Peer, name: 'suggesting' | 'editing'): void =>
  void expect(person.editor.exec({ type: 'setEditingMode', mode: name }).ok).toBe(true);
const set = (person: Peer, value: string): void => {
  const surface = person.editor.surface!;
  expect(surface.contentControls.setValue(surface.layout().contentControls![0]!.id, value)).toBe(
    true
  );
};
const suggest = (person: Peer, value: string): void => {
  mode(person, 'suggesting');
  set(person, value);
  mode(person, 'editing');
};
const all = (person: Peer, op: 'acceptAllRevisions' | 'rejectAllRevisions'): void =>
  void expect(person.editor.surface!.session.applyTreeOps([{ op }]).committed).toBe(true);
/** Delete the text from `from` to `to` in the first paragraph. */
function remove(person: Peer, from: number, to: number): void {
  const surface = person.editor.surface!;
  const paragraphId = surface.session.paragraphIds()[0]!;
  surface.setSelection({
    anchor: { paragraphId, offset: from },
    head: { paragraphId, offset: to },
  });
  surface.deleteBackward();
}
const textOf = (xml: string): string => plainText(xml).replace(/end$/, '');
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
/** Both sides decide before either sees the other, then both meet. */
function cross(accepts: Peer, rejects: Peer): void {
  all(accepts, 'acceptAllRevisions');
  all(rejects, 'rejectAllRevisions');
  const [first, second] = [accepts, rejects].map(({ ydoc }) => Y.encodeStateAsUpdate(ydoc));
  Y.applyUpdate(rejects.ydoc, first!, 'relay');
  Y.applyUpdate(accepts.ydoc, second!, 'relay');
}

for (const clients of ORDERS) {
  describe(`clients ${clients.join(', ')}`, () => {
    test('a control deleted after the decisions met stays deleted', async () => {
      const [a, b] = (await people(build(run('Ann')), clients.slice(0, 2))) as [Peer, Peer];
      suggest(a, 'Bea');
      exchange(a, b);
      cross(a, b);
      exchange(a, b);
      expect(['A Bea Z', 'A Ann Z']).toContain(textOf(await converged(a, b)));
      remove(b, 1, 6);
      exchange(a, b);
      expect(textOf(await converged(a, b))).toBe('AZ');
      remove(a, 0, 1);
      exchange(a, b);
      expect(textOf(await converged(a, b))).toBe('Z');
    });

    test('a value set after the decisions met, and then deleted, brings nothing back', async () => {
      const [a, b] = (await people(build(run('Ann')), clients.slice(0, 2))) as [Peer, Peer];
      suggest(a, 'Bea');
      exchange(a, b);
      cross(a, b);
      exchange(a, b);
      set(b, 'Cat');
      exchange(a, b);
      expect(textOf(await converged(a, b))).toBe('A Cat Z');
      remove(a, 2, 5);
      exchange(a, b);
      expect(textOf(await converged(a, b))).toBe('A Choose an item. Z');
    });

    test('text that a third participant deleted before the decisions met stays deleted', async () => {
      const [a, b, c] = (await people(build(run('Ann')), clients)) as [Peer, Peer, Peer];
      suggest(a, 'Bea');
      exchange(a, b, c);
      all(a, 'acceptAllRevisions');
      all(b, 'rejectAllRevisions');
      sync(a, c);
      expect(c.editor.surface!.session.bodyText().split('\n')[0]).toBe('A Bea Z');
      remove(c, 2, 5);
      sync(c, a);
      exchange(a, b, c);
      expect(textOf(await converged(a, b))).not.toContain('Bea');
      await converged(b, c);
    });

    test('three participants who decide leave one value', async () => {
      for (const rejecters of [1, 2]) {
        const [a, b, c] = (await people(build(run('Ann')), clients)) as [Peer, Peer, Peer];
        suggest(a, 'Bea');
        exchange(a, b, c);
        all(a, 'acceptAllRevisions');
        all(b, 'rejectAllRevisions');
        all(c, rejecters === 2 ? 'rejectAllRevisions' : 'acceptAllRevisions');
        exchange(a, b, c);
        const xml = await converged(a, b);
        expect(['A Ann Z', 'A Bea Z']).toContain(textOf(xml));
        expect(xml.match(/<w:sdt>/g)).toHaveLength(1);
        await converged(b, c);
      }
    });

    test('a letter deleted from the accepted value stays deleted', async () => {
      const [a, b] = (await people(build(run('Ann'), '<w:text/>'), clients.slice(0, 2))) as [
        Peer,
        Peer,
      ];
      suggest(a, 'Bea');
      exchange(a, b);
      all(a, 'acceptAllRevisions');
      remove(a, 4, 5);
      all(b, 'rejectAllRevisions');
      exchange(a, b);
      expect(['A Be Z', 'A Ann Z']).toContain(textOf(await converged(a, b)));
    });

    test('a bookmark in the control does not stop the value', async () => {
      const marked = `<w:bookmarkStart w:id="5" w:name="Name"/>${run('Ann')}<w:bookmarkEnd w:id="5"/>`;
      const [a, b] = (await people(build(marked), clients.slice(0, 2))) as [Peer, Peer];
      suggest(a, 'Bea');
      exchange(a, b);
      cross(a, b);
      exchange(a, b);
      const xml = await converged(a, b);
      expect(['A Bea Z', 'A Ann Z']).toContain(textOf(xml));
      expect(xml).toMatch(/<w:sdt>.*(?:Bea|Ann).*<\/w:sdt>/s);
    });

    test.each([
      ['a dropdown', DROPDOWN, ['Ann', 'Bea', 'Cat', 'Dan']],
      [
        'a combo box',
        DROPDOWN.replaceAll('dropDownList', 'comboBox'),
        ['Ann', 'Bea', 'Cat', 'Dan'],
      ],
      ['a date', DATE, ['2026-05-01', '2026-06-02', '2026-07-03', '2026-08-04']],
    ])(
      '%s with two accepted values keeps one when two people set it',
      async (_name, type, values) => {
        const [old, first, second, third] = values as [string, string, string, string];
        for (const picks of [
          [first, second],
          [second, first],
          [first, first],
          [third, first],
          [second, second],
        ] as const) {
          const [a, b, c] = (await people(build(run(old), type), clients)) as [Peer, Peer, Peer];
          suggest(a, first);
          suggest(b, second);
          exchange(a, b, c);
          all(a, 'acceptAllRevisions');
          exchange(a, b, c);
          expect(textOf(await converged(a, b))).toContain(first);
          for (const person of [b, c]) mode(person, 'editing');
          set(b, picks[0]);
          set(c, picks[1]);
          exchange(a, b, c);
          const xml = await converged(b, c);
          expect(picks.map((pick) => `A ${pick} Z`)).toContain(textOf(xml));
          expect(xml.match(/<w:sdt>/g)).toHaveLength(1);
          await converged(a, b);
          closePeers();
        }
      }
    );
  });
}
