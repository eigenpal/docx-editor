/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
/**
 * Whether placeholder text (`w:showingPlcHdr`, ECMA-376 Part 1 §17.5.2.39) shows again in a
 * control in run content (`CT_SdtRun`, §17.5.2.31) that two people emptied. It does, unless one
 * edit removed the control, or the control shows in another paragraph now.
 */
import { afterEach, describe, expect, setSystemTime, test } from 'bun:test';
import { readOoxmlPackage, serializeOoxmlPart } from '@docx-editor.dev/core/store';
import * as Y from 'yjs';
import { reviewModule } from '../../review/review-module.ts';
import { deliverAsEarlier } from './control-earlier-version-support.ts';
import { zipDocument } from './document-peer-support.ts';
import { closePeers, para, peer, plainText, run, type Peer } from './document-field-peers.ts';

afterEach(() => {
  setSystemTime();
  return closePeers();
});

const PROMPT = 'Click here to enter text.';

/** A paragraph in which `{…}` is a plain text control. */
function documentOf(line: string): Uint8Array {
  const [, before, value, after] = /^(.*)\{(.*)\}(.*)$/.exec(line)!;
  const control = `<w:sdt><w:sdtPr><w:id w:val="7"/><w:text/></w:sdtPr><w:sdtContent>${run(value!)}</w:sdtContent></w:sdt>`;
  const rest = after ? run(after) : '';
  return zipDocument(para(run('First')) + para(run(before!) + control + rest) + para(run('end')));
}

/** The text between the first and the last paragraph. */
const lineOf = (person: Peer): string =>
  person.editor.surface!.session.bodyText().split('\n').slice(1, -1).join('\n');

/** Put the cursor after `text`, or select it. `!` is the placeholder text. */
function select(person: Peer, text: string, only: 'end' | 'all'): void {
  const surface = person.editor.surface!;
  const wanted = text.replace('!', PROMPT);
  const lines = surface.session.bodyText().split('\n');
  const at = lines.findIndex((line, index) => index > 0 && line.includes(wanted));
  expect(at).toBeGreaterThan(0);
  const paragraphId = surface.session.paragraphIds()[at]!;
  const start = lines[at]!.indexOf(wanted);
  const head = { paragraphId, offset: start + wanted.length };
  surface.setSelection({ anchor: only === 'end' ? head : { paragraphId, offset: start }, head });
}

/**
 * Two people edit. `0 -abc` deletes, `0 enter A` presses Enter after `A`, `0 replace q k`
 * replaces all, `0 set T` sets the value, `0 undo`, `0 redo`, and `=` delivers. When `isEarlier`,
 * the second person is on an earlier version, which remembers no deletion in a control.
 */
async function play(
  line: string,
  history: string,
  clients: readonly [number, number],
  isEarlier = false
): Promise<readonly [Peer, Peer]> {
  let now = Date.parse('2026-01-01T00:00:00Z');
  setSystemTime(new Date(now));
  const open = (at: 0 | 1, from?: Peer): Promise<Peer> =>
    peer(`person ${at}`, from, from ? undefined : documentOf(line), undefined, clients[at], [
      reviewModule(),
    ]);
  const first = await open(0);
  const second = await open(1, first);
  const exchange = (): void => {
    for (let round = 0; round < 4; round += 1)
      for (const [from, to] of [
        [first, second],
        [second, first],
      ] as const)
        Y.applyUpdate(
          to.ydoc,
          Y.encodeStateAsUpdate(from.ydoc, Y.encodeStateVector(to.ydoc)),
          'relay'
        );
  };
  /** Whether the line shows more letters than the placeholder text, as after an undo. */
  const isBesideText = (): boolean => /[a-f]{3}/.test(lineOf(second).replaceAll(PROMPT, ''));
  const deliver = isEarlier ? deliverAsEarlier(first, second, isBesideText) : exchange;
  deliver();
  for (const edit of history.split(', ')) {
    now += 2000;
    setSystemTime(new Date(now));
    if (edit === '=') {
      deliver();
      continue;
    }
    const [who, what, ...words] = edit.split(' ') as [string, string, ...string[]];
    const { editor } = who === '0' ? first : second;
    if (what.startsWith('-')) {
      select(who === '0' ? first : second, what.slice(1), 'all');
      expect(editor.exec({ type: 'deleteText' }).ok).toBe(true);
    } else if (what === 'enter') {
      select(who === '0' ? first : second, words[0]!, 'end');
      expect(editor.exec({ type: 'splitParagraph' }).ok).toBe(true);
    } else if (what === 'replace') {
      const [query, text] = words as [string, string];
      expect(editor.exec({ type: 'replaceAllMatches', query, text }).ok).toBe(true);
    } else if (what === 'set') {
      const [control] = editor.surface!.layout().contentControls!;
      expect(editor.surface!.contentControls.setValue(control!.id, words[0]!)).toBe(true);
    } else expect(editor.exec({ type: what as 'undo' | 'redo' }).ok).toBe(true);
  }
  deliver();
  return [first, second];
}

/** The text each person saves without the placeholder text, and the count of controls and flags. */
async function saved(people: readonly Peer[]): Promise<(readonly [string, number, number])[]> {
  const found: (readonly [string, number, number])[] = [];
  for (const person of people) {
    const loaded = readOoxmlPackage(new Uint8Array(await person.editor.save()));
    if (!loaded.ok) throw new Error('The saved document does not open');
    const { parts, mainDocumentPart } = loaded.package;
    const xml = serializeOoxmlPart(parts.get(mainDocumentPart)!);
    const count = (part: string): number => xml.split(part).length - 1;
    const text = plainText(xml).replaceAll(PROMPT, '!').replace(/\s+/g, ' ');
    found.push([text, count('<w:sdt>'), count('<w:showingPlcHdr')]);
  }
  return found;
}

for (const clients of [
  [11, 22],
  [22, 11],
] as const)
  describe(`client IDs ${clients.join(' and ')}`, () => {
    test.each([
      ['a replacement', '1 replace q k, =, 0 -abc, 1 -def'],
      ['the undo of a replacement', '1 replace q k, =, 1 undo, =, 0 -abc, 1 -def'],
      ['a replacement and a redo', '1 replace q k, =, 1 -abc, =, 0 -def, 1 undo, =, 1 redo'],
      [
        'a replacement and a later redo',
        '1 replace q k, =, 1 -abc, =, 0 -def, =, 1 undo, =, 1 redo',
      ],
    ] as const)('text replaced on both sides keeps an emptied control: %s', async (_, history) => {
      const people = await play('Aq[{abcdef}]Zq', history, clients);
      for (const [text, controls, flags] of await saved(people)) {
        expect([controls, flags]).toEqual([1, 1]);
        expect(text).toMatch(/A[qk]\[!\]Z[qk]/);
      }
    });

    test.each([
      [
        'a clear, an undo and an Enter at the same time',
        '1 set T, =, 1 undo, 0 -T, 1 enter A, =, 1 -[!abcdef',
      ],
      ['an undo and a later Enter', '1 -abc, =, 0 -def, =, 1 undo, =, 1 enter A, =, 1 -[abc'],
    ] as const)('a control at the end moves once: %s', async (_, history) => {
      for (const isEarlier of [false, true]) {
        const people = await play('A[{abcdef}', history, clients, isEarlier);
        for (const [text, controls, flags] of await saved(people)) {
          expect([controls, flags]).toEqual([1, 1]);
          expect(text).toBe('FirstA!end');
        }
      }
    });
  });
