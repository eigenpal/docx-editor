/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
/**
 * One participant clears a content control, which then shows its placeholder text
 * (`w:showingPlcHdr`, ECMA-376 Part 1 §17.5.2.39), while another one edits the value and uses
 * undo and redo. What the first one did not have when they cleared the control stays.
 */
import { afterEach, describe, expect, test } from 'bun:test';
import * as Y from 'yjs';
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
const R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const REL = 'http://schemas.openxmlformats.org/package/2006/relationships';
const PROMPT = 'HINT';
const GLOSSARY =
  `<w:glossaryDocument xmlns:w="${W}"><w:docParts><w:docPart><w:docPartPr><w:name w:val="Empty"/>` +
  '<w:category><w:name w:val="General"/><w:gallery w:val="placeholder"/></w:category></w:docPartPr>' +
  `<w:docPartBody><w:p><w:r><w:t>${PROMPT}</w:t></w:r></w:p></w:docPartBody></w:docPart>` +
  '</w:docParts></w:glossaryDocument>';
const TYPES = {
  'plain text control': '<w:text/>',
  'combo box': `<w:comboBox>${['Ann Lee', 'Bea Orr', 'Dan Roy'].map((name) => `<w:listItem w:displayText="${name}" w:value="${name}"/>`).join('')}</w:comboBox>`,
};
const control = (type: string, content: string): string =>
  `<w:sdt><w:sdtPr><w:placeholder><w:docPart w:val="Empty"/></w:placeholder>${type}</w:sdtPr>` +
  `<w:sdtContent>${content}</w:sdtContent></w:sdt>`;
const PLACES = {
  'in a line': (type: string) =>
    para(run('A ') + control(type, run('Ann Lee')) + run(' Z')) + para(run('end')),
  'around a paragraph': (type: string) => control(type, para(run('Ann Lee'))) + para(run('end')),
};
const document = (body: string): Uint8Array =>
  zipDocument(body, {
    overrides:
      '<Override PartName="/word/glossary/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.glossary+xml"/>',
    documentRels: `<Relationships xmlns="${REL}"><Relationship Id="rId9" Type="${R}/glossaryDocument" Target="glossary/document.xml"/></Relationships>`,
    extraXml: { 'word/glossary/document.xml': GLOSSARY },
  });

/** The saved control, with `P:` for the placeholder flag. */
const saved = async (a: Peer, b: Peer): Promise<string> => {
  for (let round = 0; round < 3; round += 1) {
    sync(a, b);
    sync(b, a);
  }
  const xml = await converged(a, b);
  return (xml.match(/<w:sdt>.*?<\/w:sdt>/gs) ?? [])
    .map((sdt) => plainText(sdt.replace('<w:showingPlcHdr/>', 'P:')))
    .join('|');
};

for (const [place, body] of Object.entries(PLACES))
  for (const [name, type] of Object.entries(TYPES))
    for (const ids of [
      [11, 22],
      [22, 11],
    ] as const)
      describe(`a ${name} ${place}, clients ${ids.join(' and ')}`, () => {
        const start = place === 'in a line' ? 2 : 0;
        const edit = (person: Peer, from: number, to: number, text: string): void => {
          const surface = person.editor.surface!;
          const paragraphId = surface.session.paragraphIds()[0]!;
          surface.setSelection({
            anchor: { paragraphId, offset: start + from },
            head: { paragraphId, offset: start + to },
          });
          if (text) person.editor.exec({ type: 'insertText', text });
          else surface.deleteBackward();
        };
        const step = (person: Peer, ...types: ('undo' | 'redo')[]): void => {
          for (const type of types) expect(person.editor.exec({ type }).ok).toBe(true);
        };
        const pick = (person: Peer, value: string): void => {
          const surface = person.editor.surface!;
          surface.contentControls.setValue(surface.layout().contentControls![0]!.id, value);
        };
        async function pair(): Promise<[Peer, Peer]> {
          const bytes = document(body(type));
          const a = await peer('Alice', undefined, bytes, undefined, ids[0]);
          return [a, await peer('Bob', a, undefined, undefined, ids[1])];
        }

        for (const [what, change, text] of [
          [
            'typed, undone and redone',
            (person: Peer) => {
              edit(person, 7, 7, 'pq');
              step(person, 'undo', 'redo');
            },
            'pq',
          ],
          [
            'typed, deleted and returned',
            (person: Peer) => {
              edit(person, 7, 7, 'pq');
              edit(person, 7, 9, '');
              step(person, 'undo');
            },
            'pq',
          ],
          [
            'typed over the value, undone and redone',
            (person: Peer) => {
              edit(person, 0, 7, 'pq');
              step(person, 'undo', 'redo');
            },
            'pq',
          ],
          [
            'set, undone and redone',
            (person: Peer) => {
              pick(person, 'Dan Roy');
              step(person, 'undo', 'redo');
            },
            'Dan Roy',
          ],
        ] as const)
          test(`text ${what} stays when another person clears the control`, async () => {
            const [a, b] = await pair();
            change(a);
            edit(b, 0, 7, '');
            expect(await saved(a, b)).toBe(text);
          });

        if (name === 'combo box')
          for (const [what, other, texts] of [
            ['another value', 'Bea Orr', ['Dan Roy', 'Bea Orr']],
            ['a cleared control', '', ['Dan Roy']],
          ] as const)
            test(`a value with a returned first letter does not stay beside ${what}`, async () => {
              const [a, b] = await pair();
              pick(a, 'Dan Roy');
              edit(a, 0, 1, '');
              step(a, 'undo');
              if (other) pick(b, other);
              else edit(b, 0, 7, '');
              expect<readonly string[]>(texts).toContain(await saved(a, b));
            });

        test('a value that was cleared does not return with an undo of an edit in it', async () => {
          const [a, b] = await pair();
          pick(b, 'Dan Roy');
          expect(await saved(a, b)).toBe('Dan Roy');
          edit(a, 0, 7, '');
          pick(b, 'Bea Orr');
          step(b, 'undo');
          expect(await saved(a, b)).toBe(`P:${PROMPT}`);
        });

        for (const [how, refill] of [
          ['sets', (person: Peer) => pick(person, 'Dan Roy')],
          ['types', (person: Peer) => edit(person, 0, PROMPT.length, 'Dan Roy')],
        ] as const)
          test(`text typed while another person clears the control and then ${how} a value stays`, async () => {
            const [a, b] = await pair();
            edit(a, 7, 7, 'pq');
            edit(b, 0, 7, '');
            // Only Bob has both edits when he fills the control again.
            Y.applyUpdate(b.ydoc, Y.encodeStateAsUpdate(a.ydoc), 'relay');
            refill(b);
            sync(a, b);
            sync(b, a);
            const [line] = a.editor.surface!.session.bodyText().split('\n');
            const end = line!.length - 2 * start;
            edit(a, end, end, 'xy');
            const text = await saved(a, b);
            expect(text).toContain('Dan Roy');
            expect(text).toContain('xy');
            expect(text).not.toContain(PROMPT);
          });

        test('the control stays when a cleared edit of another person is undone and redone', async () => {
          const [a, b] = await pair();
          const c = await peer('Carol', a);
          const all = (): void => {
            for (let round = 0; round < 3; round += 1)
              for (const from of [a, b, c])
                for (const to of [a, b, c]) if (from !== to) sync(from, to);
          };
          edit(b, 3, 3, 'pq');
          all();
          pick(a, 'Dan Roy');
          all();
          edit(c, 0, 7, '');
          step(a, 'undo');
          all();
          step(a, 'redo');
          all();
          await converged(b, c);
          expect(await saved(a, b)).toBe(`P:${PROMPT}`);
        });

        test('the opened value does not return with an undo after it was cleared', async () => {
          const [a, b] = await pair();
          edit(a, 0, 7, '');
          pick(b, 'Bea Orr');
          step(b, 'undo');
          expect(await saved(a, b)).toBe(`P:${PROMPT}`);
        });
      });
