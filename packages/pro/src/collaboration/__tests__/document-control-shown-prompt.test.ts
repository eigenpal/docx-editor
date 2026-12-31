/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
/**
 * A cleared content control shows its placeholder text (`w:showingPlcHdr`, ECMA-376 Part 1
 * §17.5.2.39) while other participants set it, type in it, or undo. The placeholder goes when
 * text shows beside it, and a checkbox (`w14:checkbox`) shows one mark.
 */
import { afterEach, describe, expect, test } from 'bun:test';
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

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const W14 = 'http://schemas.microsoft.com/office/word/2010/wordml';
const R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const REL = 'http://schemas.openxmlformats.org/package/2006/relationships';
const GLOSSARY =
  `<w:glossaryDocument xmlns:w="${W}"><w:docParts><w:docPart><w:docPartPr><w:name w:val="Empty"/>` +
  '<w:category><w:name w:val="General"/><w:gallery w:val="placeholder"/></w:category></w:docPartPr>' +
  '<w:docPartBody><w:p><w:r><w:t>HINT</w:t></w:r></w:p></w:docPartBody></w:docPart>' +
  '</w:docParts></w:glossaryDocument>';

interface Kind {
  readonly properties: string;
  readonly shown: string;
  /** Another value to set, and how it shows. */
  readonly set: string;
  readonly shows: string;
}
const TEXT_KINDS: Record<string, Kind> = {
  'plain text control': {
    properties: '<w:text/>',
    shown: 'Ann Lee',
    set: 'Bea Orr',
    shows: 'Bea Orr',
  },
  'combo box': {
    properties: '<w:comboBox><w:listItem w:displayText="Bea Orr" w:value="b"/></w:comboBox>',
    shown: 'Ann Lee',
    set: 'b',
    shows: 'Bea Orr',
  },
  date: {
    properties:
      '<w:date w:fullDate="2026-05-01T00:00:00Z"><w:dateFormat w:val="yyyy-MM-dd"/></w:date>',
    shown: '2026-05-01',
    set: '2026-06-02',
    shows: '2026-06-02',
  },
};
const CHECKBOX: Kind = {
  properties:
    `<w14:checkbox xmlns:w14="${W14}"><w14:checked w14:val="0"/>` +
    '<w14:checkedState w14:val="2612" w14:font="MS Gothic"/>' +
    '<w14:uncheckedState w14:val="2610" w14:font="MS Gothic"/></w14:checkbox>',
  shown: '☐',
  set: 'true',
  shows: '☒',
};
const PLACES = ['in a line', 'around a paragraph'] as const;
type Place = (typeof PLACES)[number];

function document(place: Place, { properties, shown }: Kind): Uint8Array {
  const control = (content: string): string =>
    '<w:sdt><w:sdtPr><w:placeholder><w:docPart w:val="Empty"/></w:placeholder>' +
    `${properties}</w:sdtPr><w:sdtContent>${content}</w:sdtContent></w:sdt>`;
  const body =
    place === 'in a line'
      ? para(run('A ') + control(run(shown)) + run(' Z'))
      : control(para(run(shown)));
  return zipDocument(body + para(run('end')), {
    overrides:
      '<Override PartName="/word/glossary/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.glossary+xml"/>',
    documentRels: `<Relationships xmlns="${REL}"><Relationship Id="rId9" Type="${R}/glossaryDocument" Target="glossary/document.xml"/></Relationships>`,
    extraXml: { 'word/glossary/document.xml': GLOSSARY },
  });
}

/** A room with one participant per client ID, and what each one can do to its only control. */
async function open(place: Place, kind: Kind, ids: readonly number[]) {
  const people: Peer[] = [];
  for (const [index, id] of ids.entries())
    people.push(
      await peer(
        `Person ${index}`,
        people[0],
        index === 0 ? document(place, kind) : undefined,
        undefined,
        id
      )
    );
  const start = place === 'in a line' ? 2 : 0;
  const controlId = people[0]!.editor.surface!.layout().contentControls![0]!.id;
  const shownLength = (person: Peer): number => {
    const [line] = person.editor.surface!.session.bodyText().split('\n');
    return line!.length - 2 * start;
  };
  const select = (person: Peer, from: number, to: number): void => {
    const surface = person.editor.surface!;
    const paragraphId = surface.session.paragraphIds()[0]!;
    surface.setSelection({
      anchor: { paragraphId, offset: start + from },
      head: { paragraphId, offset: start + to },
    });
  };
  const syncAll = (): void => {
    for (let round = 0; round < 3; round += 1)
      for (const from of people) for (const to of people) if (from !== to) sync(from, to);
  };
  return {
    people,
    syncAll,
    type: (person: Peer, text: string, at: number) => {
      select(person, at, at);
      person.editor.exec({ type: 'insertText', text });
    },
    replace: (person: Peer, text: string) => {
      select(person, 0, shownLength(person));
      person.editor.exec({ type: 'insertText', text });
    },
    clear: (person: Peer) => {
      select(person, 0, shownLength(person));
      person.editor.surface!.deleteBackward();
    },
    set: (person: Peer, value: string) => {
      const surface = person.editor.surface!;
      const shown = surface.layout().contentControls?.[0]?.id ?? controlId;
      surface.contentControls.setValue(shown, value);
    },
    step: (person: Peer, type: 'undo' | 'redo') =>
      expect(person.editor.exec({ type }).ok).toBe(true),
    /** What the first line shows for everyone, with each control in brackets. */
    line: async (): Promise<string> => {
      syncAll();
      const seen = new Set<string>();
      for (const other of people.slice(1)) seen.add(await converged(people[0]!, other));
      expect(seen.size).toBe(1);
      const [xml] = seen;
      const marks = xml!
        .match(/<w:body>(.*?)<\/w:p>/s)![1]!
        .replace(/<w:sym [^>]*w:char="(\w+)"[^>]*>/gi, (_, code: string) =>
          String.fromCodePoint(Number.parseInt(code, 16))
        )
        .replace(/<w:sdt>/g, '[')
        .replace(/<\/w:sdt>|$/g, ']');
      return plainText(marks)
        .replace(/^A | Z(?=\]*$)/g, '')
        .replace(/\]+$/, ']');
    },
  };
}

const TWO = [
  [11, 22],
  [22, 11],
] as const;
const THREE = [
  [11, 22, 33],
  [11, 33, 22],
  [22, 11, 33],
  [22, 33, 11],
  [33, 11, 22],
  [33, 22, 11],
] as const;

for (const place of PLACES)
  for (const [name, kind] of Object.entries(TEXT_KINDS))
    describe(`a ${name} ${place}`, () => {
      for (const ids of TWO) {
        const clients = `clients ${ids.join(' and ')}`;

        for (const [where, at] of [
          ['before', 0],
          ['after', 2],
        ] as const)
          test(`text typed ${where} a value stays when its author undoes the value, ${clients}`, async () => {
            const room = await open(place, kind, ids);
            const [a, b] = room.people as [Peer, Peer];
            room.replace(a, 'pq');
            room.clear(b);
            room.syncAll();
            room.type(b, 'xy', at);
            room.syncAll();
            room.step(a, 'undo');
            const line = await room.line();
            expect(line).toContain('xy');
            // In a line, the text can leave the control with the value it was typed beside.
            if (place === 'around a paragraph') expect(line).toBe('[xy]');
            room.step(a, 'redo');
            expect(await room.line()).toBe(at === 0 ? '[xypq]' : '[pqxy]');
          });

        test(`a value that a redo returns removes the placeholder beside it, ${clients}`, async () => {
          const room = await open(place, kind, ids);
          const [a, b] = room.people as [Peer, Peer];
          room.set(a, kind.set);
          room.clear(b);
          room.step(a, 'undo');
          room.syncAll();
          room.step(a, 'redo');
          expect(await room.line()).toBe(`[${kind.shows}]`);
        });
      }

      for (const ids of THREE)
        test(`two typed texts leave no placeholder of a third person, clients ${ids.join(', ')}`, async () => {
          for (const whole of [true, false]) {
            const room = await open(place, kind, ids);
            const [a, b, c] = room.people as [Peer, Peer, Peer];
            for (const [person, text] of [
              [b, 'aa'],
              [a, 'cc'],
            ] as const)
              if (whole) room.replace(person, text);
              else room.type(person, text, 3);
            room.clear(c);
            // A list or a date in a line keeps one of two texts that replace its whole value.
            const both = ['[aacc]', '[ccaa]'];
            const one = ['[aa]', '[cc]'];
            const single = whole && place === 'in a line' && name !== 'plain text control';
            expect(single ? one : both).toContain(await room.line());
            closePeers();
          }
        });
    });

for (const place of PLACES)
  describe(`a checkbox ${place}`, () => {
    if (place === 'around a paragraph')
      for (const ids of TWO)
        test(`two marks set in a cleared control leave one, clients ${ids.join(' and ')}`, async () => {
          const room = await open(place, CHECKBOX, ids);
          const [a, b] = room.people as [Peer, Peer];
          room.clear(a);
          room.syncAll();
          room.set(b, 'false');
          room.set(a, 'true');
          expect(['[☐]', '[☒]']).toContain(await room.line());
        });

    for (const ids of THREE)
      test(`three people set it, one of them twice: clients ${ids.join(', ')}`, async () => {
        const room = await open(place, CHECKBOX, ids);
        const [a, b, c] = room.people as [Peer, Peer, Peer];
        room.set(a, 'true');
        room.set(b, 'false');
        room.set(c, 'true');
        room.set(c, 'true');
        expect(['[☐]', '[☒]']).toContain(await room.line());
      });
  });
