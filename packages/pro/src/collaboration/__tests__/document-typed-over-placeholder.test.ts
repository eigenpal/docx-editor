/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// A value that starts or ends with the same letter as the placeholder text it replaces
// (`w:showingPlcHdr`, CT_SdtPr, ECMA-376 Part 1 §17.5.2.39). The letter is not shared: an undo
// returns all of the placeholder text, and another person's value keeps every letter.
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
import { zipDocument } from './document-peer-support.ts';
import { afterEach, expect, test } from 'bun:test';
import * as Y from 'yjs';

afterEach(closePeers);

const HINT = '<w:r><w:rPr><w:rStyle w:val="PlaceholderText"/></w:rPr><w:t>Hint</w:t></w:r>';
const control = (type: string, content: string) =>
  `<w:sdt><w:sdtPr><w:showingPlcHdr/><w:${type}/></w:sdtPr><w:sdtContent>${content}` +
  '</w:sdtContent></w:sdt>';
const cell = `<w:tc><w:tcPr><w:tcW w:w="2000" w:type="dxa"/></w:tcPr>${para(HINT)}</w:tc>`;
const PLACES = {
  inline: para(control('text', HINT)),
  block: control('richText', para(HINT)),
  cell:
    '<w:tbl><w:tblPr/><w:tblGrid><w:gridCol w:w="2000"/></w:tblGrid>' +
    `<w:tr>${control('richText', cell)}</w:tr></w:tbl>`,
};
type Place = keyof typeof PLACES;
const places = Object.keys(PLACES) as Place[];

/** The text, with `?` for the placeholder flag and `~` for the placeholder style. */
const shown = (xml: string) =>
  plainText(
    xml
      .replace(/<w:showingPlcHdr\/>/g, '<w:t>?</w:t>')
      .replace(/<w:rStyle w:val="PlaceholderText"\/>/g, '<w:t>~</w:t>')
  ).replace(/\s/g, '');

function exchange(a: Peer, b: Peer) {
  for (let round = 0; round < 3; round += 1) {
    a.session.flushPendingJournals();
    b.session.flushPendingJournals();
    sync(a, b);
  }
}

async function both(a: Peer, b: Peer) {
  exchange(a, b);
  const live = shown(await converged(a, b));
  const again = await peer('Cy', stored(Y.encodeStateAsUpdate(a.ydoc)));
  expect(shown(await savedXml(again))).toBe(live);
  again.destroy();
  return live;
}

async function pair(place: Place, clients: readonly [number, number] = [11, 22]) {
  const bytes = zipDocument(para(run('q')) + PLACES[place] + para(run('z')));
  const ann = await peer('Ann', undefined, bytes, undefined, clients[0]);
  const bob = await peer('Bob', ann, undefined, undefined, clients[1]);
  return [ann, bob] as const;
}

function type(from: Peer, text: string, offset = 0) {
  caret(from, 1, offset);
  from.editor.surface!.type(text);
}

// `Hey` shares the first letter of `Hint`, `Cat` the last one, and `Hot` both.
for (const place of places)
  for (const value of ['Hey', 'Cat', 'Hot', 'Hint'])
    test(`an undo of ${value} returns all of the placeholder text in ${place} content`, async () => {
      const [ann, bob] = await pair(place);
      type(ann, value, 1);
      expect(await both(ann, bob)).toBe(`q${value}z`);
      for (let round = 0; round < 2; round += 1) {
        ann.editor.surface!.undo();
        expect(await both(ann, bob)).toBe('q?~Hintz');
        ann.editor.surface!.redo();
        expect(await both(ann, bob)).toBe(`q${value}z`);
      }
    });

for (const place of places)
  test(`a value typed letter by letter in ${place} content undoes to the placeholder`, async () => {
    const [ann, bob] = await pair(place);
    caret(ann, 1, 0);
    for (const letter of 'Hey') {
      ann.editor.surface!.type(letter);
      exchange(ann, bob);
    }
    expect(await both(ann, bob)).toBe('qHeyz');
    for (let step = 0; step < 3; step += 1) ann.editor.surface!.undo();
    expect(await both(ann, bob)).toBe('q?~Hintz');
  });

for (const place of places)
  for (const clients of [
    [11, 22],
    [22, 11],
  ] as const)
    test(`two values typed at once in ${place} content keep every letter, client ${clients[0]}`, async () => {
      const [ann, bob] = await pair(place, clients);
      type(ann, 'Hey');
      type(bob, 'Bob');
      expect(['qHeyBobz', 'qBobHeyz']).toContain(await both(ann, bob));
      bob.editor.surface!.undo();
      expect(await both(ann, bob)).toBe('qHeyz');
      bob.editor.surface!.redo();
      expect(['qHeyBobz', 'qBobHeyz']).toContain(await both(ann, bob));
    });
