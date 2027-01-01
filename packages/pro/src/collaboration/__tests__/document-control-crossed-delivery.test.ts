/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
/**
 * Crossed deletions in a content control in run content (`CT_SdtRun`, ECMA-376 Part 1
 * §17.5.2.31) when each update arrives alone, as a server delivers it. The control shows one
 * placeholder text (`w:showingPlcHdr`, §17.5.2.39) or its remaining text, and the sessions stop
 * answering each other.
 */
import { afterEach, describe, expect, setSystemTime, test } from 'bun:test';
import { readOoxmlPackage, serializeOoxmlPart } from '@docx-editor.dev/core/store';
import * as Y from 'yjs';
import { reviewModule } from '../../review/review-module.ts';
import {
  forgetPartialDeletion,
  partialDeletionsOf,
} from '../document/control-partial-deletions.ts';
import { TEXT_DELETIONS_KEY, textDeletionsOf } from '../document/paragraph-text-deletions.ts';
import { prepareCollaborationServerDocument } from '../server-document.ts';
import { zipDocument } from './document-peer-support.ts';
import { recordsOf } from './room-records-support.ts';
import { closePeers, para, peer, plainText, run, type Peer } from './document-field-peers.ts';
afterEach(() => {
  setSystemTime();
  return closePeers();
});

const PROMPT = 'Click here to enter text.';
const CONTROL = `<w:sdt><w:sdtPr><w:id w:val="7"/><w:text/></w:sdtPr><w:sdtContent>${run('abcdef')}</w:sdtContent></w:sdt>`;
const DOCUMENT = zipDocument(
  para(run('First')) + para(run('A ') + CONTROL + run(' Z')) + para(run('end'))
);
/** More deliveries than any of these histories needs: then the sessions answer without end. */
const MAX_DELIVERIES = 100;

interface Room {
  readonly people: readonly Peer[];
  /** Deliver the waiting updates one by one, only those for `to` if it is given. */
  readonly deliver: (to?: number) => void;
}

async function room(clients: readonly number[]): Promise<Room> {
  setSystemTime(new Date('2026-01-01T00:00:00Z'));
  const people: Peer[] = [];
  for (const [at, client] of clients.entries())
    people.push(
      await peer(`person ${at}`, people[0], at ? undefined : DOCUMENT, undefined, client, [
        reviewModule(),
      ])
    );
  const waiting: { readonly to: number; readonly update: Uint8Array }[] = [];
  people.forEach((person, from) =>
    person.ydoc.on('update', (update: Uint8Array, origin: unknown) => {
      if (origin === 'relay') return;
      people.forEach((_, to) => to !== from && waiting.push({ to, update }));
    })
  );
  const deliver = (only?: number): void => {
    let deliveries = 0;
    for (;;) {
      const at = waiting.findIndex(({ to }) => only === undefined || to === only);
      if (at < 0) return;
      const [{ to, update }] = waiting.splice(at, 1) as [(typeof waiting)[number]];
      Y.applyUpdate(people[to]!.ydoc, update, 'relay');
      deliveries += 1;
      if (deliveries > MAX_DELIVERIES)
        throw new Error('The sessions answer each other without end');
    }
  };
  return { people, deliver };
}

/** Each edit is a step of its own in the history: undo joins edits within half a second. */
const nextStep = (): void => void setSystemTime(new Date(Date.now() + 2000));

/** The range of the control's text in the paragraph that ends with ` Z`. */
function valueOf(person: Peer): { paragraphId: string; start: number; text: string } {
  const { session } = person.editor.surface!;
  const lines = session.bodyText().split('\n');
  const at = lines.findIndex((line) => line.endsWith(' Z'));
  const start = lines[at]!.startsWith('A ') ? 2 : lines[at]!.startsWith(' ') ? 1 : 0;
  return { paragraphId: session.paragraphIds()[at]!, start, text: lines[at]!.slice(start, -2) };
}

/** Delete `text`, which is a part of what the control shows to this person. */
function remove(person: Peer, text: string): void {
  const value = valueOf(person);
  const from = value.text.indexOf(text);
  expect(from).toBeGreaterThanOrEqual(0);
  const point = (offset: number) => ({ paragraphId: value.paragraphId, offset });
  person.editor.surface!.setSelection({
    anchor: point(value.start + from),
    head: point(value.start + from + text.length),
  });
  expect(person.editor.exec({ type: 'deleteText' }).ok).toBe(true);
}

/** Delete the control with the spaces around it, so that the edit removes the control. */
function removeControl(person: Peer): void {
  const { paragraphId, start, text } = valueOf(person);
  person.editor.surface!.setSelection({
    anchor: { paragraphId, offset: start - 1 },
    head: { paragraphId, offset: start + text.length + 1 },
  });
  expect(person.editor.exec({ type: 'deleteText' }).ok).toBe(true);
}

/** Type in the control, after its first character. */
function type(person: Peer, text: string): void {
  const { paragraphId, start } = valueOf(person);
  const point = { paragraphId, offset: start + 1 };
  person.editor.surface!.setSelection({ anchor: point, head: point });
  expect(person.editor.exec({ type: 'insertText', text }).ok).toBe(true);
}

/** Press Enter after the `A` in front of the control. */
function enter(person: Peer): void {
  const surface = person.editor.surface!;
  const at = surface.session
    .bodyText()
    .split('\n')
    .findIndex((line) => line.startsWith('A '));
  const point = { paragraphId: surface.session.paragraphIds()[at]!, offset: 1 };
  surface.setSelection({ anchor: point, head: point });
  expect(person.editor.exec({ type: 'splitParagraph' }).ok).toBe(true);
}

const set = (person: Peer, value: string): void => {
  const surface = person.editor.surface!;
  const [first] = surface.layout().contentControls!;
  expect(surface.contentControls.setValue(first!.id, value)).toBe(true);
};

/** What each person saves: the text between `A` and `Z`, the controls and the prompts in it. */
async function saved({ people }: Room): Promise<(readonly [string, number, number])[]> {
  const found: (readonly [string, number, number])[] = [];
  for (const person of people) {
    const loaded = readOoxmlPackage(new Uint8Array(await person.editor.save()));
    if (!loaded.ok) throw new Error('The saved document does not open');
    const { parts, mainDocumentPart } = loaded.package;
    const xml = serializeOoxmlPart(parts.get(mainDocumentPart)!);
    const count = (part: string): number => xml.split(part).length - 1;
    const text = /A (.*) Z/.exec(plainText(xml))?.[1] ?? 'no text';
    found.push([text, count('<w:sdt>'), count('<w:showingPlcHdr')]);
  }
  return found;
}

/** `0 -abc` deletes, `0 +y` types, `0 clear`, `0 enter`, `0 remove`, `0 undo`, `0 redo`; `=` delivers. */
async function play(clients: readonly number[], history: string): Promise<Room> {
  return playIn(await room(clients), history);
}

async function playIn(made: Room, history: string): Promise<Room> {
  for (const edit of history.split(', ')) {
    nextStep();
    if (edit === '=') {
      made.deliver();
      continue;
    }
    const [who, what] = edit.split(' ') as [string, string];
    const person = made.people[Number(who)]!;
    if (what === 'enter') enter(person);
    else if (what === 'remove') removeControl(person);
    else if (what === 'clear') remove(person, valueOf(person).text);
    else if (what.startsWith('-')) remove(person, what.slice(1));
    else if (what.startsWith('+')) type(person, what.slice(1));
    else expect(person.editor.exec({ type: what as 'undo' | 'redo' }).ok).toBe(true);
  }
  made.deliver();
  return made;
}

const rememberedOf = (person: Peer) =>
  [...partialDeletionsOf(recordsOf({ room: person })).values()].flatMap((controls) => [
    ...controls.values(),
  ]);

/**
 * The same two people, where the second one is on an earlier version: their undo does not record
 * that placeholder text of the first one goes, and the removal of a control does not
 * record the text in it that the first one deleted before. Their updates pass a document that
 * removes those records.
 */
function asEarlier({ people }: Room): Room {
  const [first, second] = people as [Peer, Peer];
  const records = recordsOf({ room: second });
  const between = new Y.Doc();
  prepareCollaborationServerDocument(between);
  const deletions = between.getMap(TEXT_DELETIONS_KEY);
  const send = (from: Y.Doc, to: Y.Doc): void =>
    Y.applyUpdate(to, Y.encodeStateAsUpdate(from, Y.encodeStateVector(to)), 'relay');
  send(second.ydoc, between);
  // An earlier version records only the text that its own edit deletes.
  const known = textDeletionsOf(records);
  const record = known.record.bind(known);
  known.record = (runs) =>
    record(
      runs.flatMap(({ client, from, to }) =>
        Array.from({ length: to - from }, (_, at) => from + at)
          .filter((clock) => !known.isDeleted(client, clock))
          .map((clock) => ({ client, from: clock, to: clock + 1 }))
      )
    );
  /** Records of the second person that name placeholder text of the first one beside text. */
  const strip = (): void => {
    // Nothing shows beside the placeholder text when it stands alone or the control is gone.
    const isRemoved = !second.editor.surface!.session.bodyText().includes(' Z');
    if (isRemoved || valueOf(second).text === PROMPT) return;
    const writerOf = (key: string): string => key.slice(1).split(':')[0]!;
    const writers = new Set([...deletions.keys()].map(writerOf));
    for (const [key, value] of [...deletions.entries()]) {
      const [author] = String(value).split(':');
      if (author !== writerOf(key) && writers.has(author!)) deletions.delete(key);
    }
  };
  const deliver = (): void => {
    for (let round = 0; round < 4; round += 1) {
      // An earlier version remembers no deletion, so it writes no placeholder text for it.
      for (const entry of rememberedOf(second)) forgetPartialDeletion(records, entry);
      send(second.ydoc, between);
      strip();
      send(between, first.ydoc);
      send(first.ydoc, between);
      send(between, second.ydoc);
    }
  };
  return { people, deliver };
}

const EMPTY = [PROMPT, 1, 1] as const;
const left = (text: string) => [text, 1, 0] as const;
const HISTORIES: readonly (readonly [string, string, readonly [string, number, number]])[] = [
  ['an Enter at the same time', '0 -abc, 1 -def, 1 enter', EMPTY],
  ['an Enter before the last deletion', '1 enter, 0 -abc, 1 -def', EMPTY],
  ['an Enter and then an undo of it', '0 -abc, 1 -def, 1 enter, =, 1 undo', EMPTY],
  ['an Enter after both deletions', '0 -abc, 1 -def, =, 0 enter', EMPTY],
  ['an Enter and an undo of one part', '0 -abc, 1 -def, 1 enter, =, 0 undo', left('abc')],
  ['the same and a redo', '0 -abc, 1 -def, 1 enter, =, 0 undo, =, 0 redo', EMPTY],
  ['two parts around an Enter', '0 -def, 1 -a, 1 enter, 1 -bc', EMPTY],
  [
    'two parts around an Enter, and the undo of both',
    '0 -def, 1 -a, 1 enter, 1 -bc, =, 0 undo',
    left('def'),
  ],
  ['a clear beside a part that returns', '1 -a, =, 1 undo, 0 -bcdef, 1 enter', left('a')],
  [
    'an undo after an Enter while the other person undoes too',
    '1 -cdef, 1 enter, 1 -a, 0 -abcd, 0 undo, 1 undo',
    left('ab'),
  ],
  ['an Enter and two undos', '0 -abc, 1 -def, =, 0 enter, =, 0 undo, 0 undo', left('abc')],
  [
    'an Enter and two undos with a delivery between them',
    '0 -abc, 1 -def, =, 0 enter, =, 0 undo, =, 0 undo',
    left('abc'),
  ],
  [
    'an Enter, two undos and two redos',
    '0 -abc, 1 -def, =, 0 enter, =, 0 undo, =, 0 undo, =, 0 redo, =, 0 redo',
    EMPTY,
  ],
  [
    'an Enter, two undos and the undo of the other person',
    '0 -abc, 1 -def, =, 0 enter, =, 0 undo, =, 0 undo, =, 1 undo',
    left('abcdef'),
  ],
  ['the undo of both parts at the same time', '0 -abc, 1 -def, =, 0 undo, 1 undo', left('abcdef')],
];

for (const clients of [
  [11, 22, 33],
  [22, 11, 33],
  [33, 22, 11],
]) {
  describe(`client IDs ${clients.join(', ')}`, () => {
    for (const [name, history, expected] of HISTORIES)
      test(`crossed deletions with ${name}`, async () => {
        const made = await play(clients.slice(0, 2), history);
        expect(await saved(made)).toEqual([expected, expected]);
      });

    test('three people who delete and undo beside an Enter', async () => {
      const made = await play(clients, '1 enter, 1 -abcd, 0 -ef, 1 -e, 0 undo, 1 undo');
      expect(await saved(made)).toEqual([left('ef'), left('ef'), left('ef')]);
    });

    for (const parts of [['abcdef'], ['ab', 'cdef']])
      test(`two values set at once beside a deletion in ${parts.length} steps come to rest`, async () => {
        const made = await room(clients);
        const [alice, bob, carol] = made.people as [Peer, Peer, Peer];
        set(carol, 'q');
        set(alice, 'r');
        made.deliver(0);
        for (const part of parts) {
          nextStep();
          remove(bob, part);
        }
        made.deliver();
        const views = await saved(made);
        expect(['qr', 'rq']).toContain(views[0]![0]);
        for (const view of views) expect(view).toEqual([views[0]![0], 1, 0]);
      });

    test('the undo of a person on an earlier version, which leaves the placeholder text', async () => {
      const { people, deliver } = await room(clients.slice(0, 2));
      const [alice, bob] = people as [Peer, Peer];
      const send = (from: Y.Doc, to: Y.Doc): void =>
        Y.applyUpdate(to, Y.encodeStateAsUpdate(from, Y.encodeStateVector(to)), 'relay');
      remove(alice, 'abc');
      remove(bob, 'def');
      deliver(0);
      send(alice.ydoc, bob.ydoc);
      nextStep();
      const before = new Set(bob.ydoc.getMap(TEXT_DELETIONS_KEY).keys());
      expect(bob.editor.exec({ type: 'undo' }).ok).toBe(true);
      // An earlier version does not record that the placeholder text goes.
      const earlier = new Y.Doc();
      send(bob.ydoc, earlier);
      const deletions = earlier.getMap(TEXT_DELETIONS_KEY);
      const added = [...deletions.keys()].filter((key) => !before.has(key));
      expect(added).toHaveLength(1);
      deletions.delete(added[0]!);
      send(earlier, alice.ydoc);
      expect(await saved({ people: [alice], deliver })).toEqual([left('def')]);
    });

    test('the undo and redo of a person on an earlier version after a full clear', async () => {
      const { people, deliver } = await room(clients.slice(0, 2));
      const [alice, bob] = people as [Peer, Peer];
      const send = (from: Y.Doc, to: Y.Doc): void =>
        Y.applyUpdate(to, Y.encodeStateAsUpdate(from, Y.encodeStateVector(to)), 'relay');
      const view = (): Promise<unknown> => saved({ people: [alice], deliver });
      remove(bob, 'abc');
      deliver();
      nextStep();
      remove(alice, 'def');
      deliver();
      expect(await view()).toEqual([EMPTY]);
      const earlier = new Y.Doc();
      const deletions = earlier.getMap(TEXT_DELETIONS_KEY);
      for (let round = 0; round < 2; round += 1) {
        const before = new Set(bob.ydoc.getMap(TEXT_DELETIONS_KEY).keys());
        nextStep();
        expect(bob.editor.exec({ type: 'undo' }).ok).toBe(true);
        send(bob.ydoc, earlier);
        // An earlier version does not record that the placeholder text goes.
        for (const key of [...deletions.keys()]) if (!before.has(key)) deletions.delete(key);
        send(earlier, alice.ydoc);
        expect(await view()).toEqual([left('abc')]);
        send(alice.ydoc, bob.ydoc);
        nextStep();
        expect(bob.editor.exec({ type: 'redo' }).ok).toBe(true);
        send(bob.ydoc, earlier);
        send(earlier, alice.ydoc);
        expect(await view()).toEqual([EMPTY]);
        send(alice.ydoc, bob.ydoc);
      }
    });

    // Each history in a room with a person on an earlier version, whose undo does not record that
    // the placeholder text goes, and in a room where both have this version.
    test.each([
      ['an undo and a redo of both', '0 undo, =, 1 redo, =, 0 redo, =', EMPTY],
      ['typed text that its author undoes', '0 +y, =, 1 redo, =, 0 undo, =', EMPTY],
      ['a clear after an Enter of the other person', '1 enter, =, 1 clear, =', EMPTY],
      ['a clear after an Enter of the same person', '0 enter, =, 1 clear, =', EMPTY],
      ['a second clear after an Enter', '1 enter, =, 0 clear, =', EMPTY],
    ] as const)('placeholder text shows again after %s', async (_, rest, expected) => {
      for (const isEarlier of [false, true]) {
        let made = await room(clients.slice(0, 2));
        if (isEarlier) made = asEarlier(made);
        await playIn(made, `1 -abc, =, 0 clear, =, 1 undo, =, ${rest}`);
        expect(await saved(made)).toEqual([expected, expected]);
      }
    });

    test('a clear and an undo cross beside an Enter, and the control is cleared again', async () => {
      for (const again of [0, 1]) {
        const made = await room(clients.slice(0, 2));
        set(made.people[1]!, 'T');
        await playIn(made, '=, 0 clear, 1 undo, 1 enter, =');
        expect(await saved(made)).toEqual([left('abcdef'), left('abcdef')]);
        await playIn(made, `${again} clear, =`);
        expect(await saved(made)).toEqual([EMPTY, EMPTY]);
        await playIn(made, `${again} undo, =`);
        expect(await saved(made)).toEqual([left('abcdef'), left('abcdef')]);
      }
    });

    test('a control that one person removes does not return with a later edit', async () => {
      const made = await room(clients.slice(0, 2));
      await playIn(made, '1 -abc, =, 0 clear, =, 1 undo, =');
      await playIn(made, '0 remove, =');
      for (const view of await saved(made)) expect(view.slice(1)).toEqual([0, 0]);
      await playIn(made, '0 undo, =');
      expect(await saved(made)).toEqual([left('abc'), left('abc')]);
      await playIn(made, '0 redo, =');
      for (const view of await saved(made)) expect(view.slice(1)).toEqual([0, 0]);
    });

    // §17.5.2.31: the control goes with its content, and the text of others does not bring it back.
    test.each([
      ['a deletion of the other person', '0 -abc, =, 1 remove', 1],
      ['a clear by the same person', '0 -abc, =, 1 clear, =, 1 remove', 1],
      ['a clear, an undo and an Enter at once', '=T, 1 undo, 0 clear, 1 enter, =, 1 remove', 1],
      ['the same, when the other person removes', '=T, 1 undo, 0 clear, 1 enter, =, 0 remove', 0],
      ['an Enter of the first person', '1 -abc, =, 0 clear, =, 1 undo, =, 0 enter, =, 1 remove', 1],
      ['an Enter of the other one', '1 -abc, =, 0 clear, =, 1 undo, =, 1 enter, =, 0 remove', 0],
      ['two Enters at once', '0 -cde, =, 0 enter, 1 enter, 1 remove', 1],
    ] as const)('a removed control stays away after %s', async (_, history, who) => {
      for (const isEarlier of [false, true]) {
        let made = await room(clients.slice(0, 2));
        if (isEarlier) made = asEarlier(made);
        const isSet = history.startsWith('=T, ');
        if (isSet) set(made.people[1]!, 'T');
        made.deliver();
        await playIn(made, history.replace('=T, ', ''));
        for (const rest of ['=', `${who} undo, =, ${who} redo`]) {
          await playIn(made, rest);
          for (const view of await saved(made)) expect(view.slice(1)).toEqual([0, 0]);
        }
      }
    });

    test('a control that one person clears keeps the text that an undo returns', async () => {
      const made = await room(clients.slice(0, 2));
      const [alice, bob] = made.people as [Peer, Peer];
      const { paragraphId, start } = valueOf(alice);
      const point = { paragraphId, offset: start + 1 };
      alice.editor.surface!.setSelection({ anchor: point, head: point });
      expect(alice.editor.exec({ type: 'insertText', text: 'y' }).ok).toBe(true);
      nextStep();
      remove(alice, 'ef');
      made.deliver();
      nextStep();
      expect(alice.editor.exec({ type: 'undo' }).ok).toBe(true);
      remove(bob, 'aybcd');
      made.deliver();
      expect(await saved(made)).toEqual([left('ef'), left('ef')]);
    });

    test('a value set after an undo of another one comes to rest', async () => {
      const made = await room(clients);
      const [alice, bob, carol] = made.people as [Peer, Peer, Peer];
      set(alice, 'q');
      made.deliver();
      nextStep();
      remove(bob, 'q');
      made.deliver();
      nextStep();
      alice.editor.exec({ type: 'undo' });
      made.deliver(2);
      nextStep();
      set(carol, 'z');
      set(alice, 'r');
      made.deliver();
      const views = await saved(made);
      expect(['rz', 'zr']).toContain(views[0]![0]);
      for (const view of views) expect(view).toEqual([views[0]![0], 1, 0]);
    });
  });
}
