/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
/**
 * One participant empties a content control, which then shows its placeholder text
 * (`w:showingPlcHdr`, ECMA-376 Part 1 §17.5.2.39), while others suggest text in it. The
 * placeholder text goes, as it does beside a value, and the suggestions stay.
 */
import { afterEach, expect, test } from 'bun:test';
import { reviewModule } from '../../review/review-module.ts';
import { zipDocument } from './document-peer-support.ts';
import { closePeers, converged, para, peer, run, sync, type Peer } from './document-field-peers.ts';
afterEach(closePeers);

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const REL = 'http://schemas.openxmlformats.org/package/2006/relationships';
const PROMPT = 'Enter a value';
const GLOSSARY =
  `<w:glossaryDocument xmlns:w="${W}"><w:docParts><w:docPart><w:docPartPr><w:name w:val="Empty"/>` +
  '<w:category><w:name w:val="General"/><w:gallery w:val="placeholder"/></w:category></w:docPartPr>' +
  `<w:docPartBody><w:p><w:r><w:t>${PROMPT}</w:t></w:r></w:p></w:docPartBody></w:docPart>` +
  '</w:docParts></w:glossaryDocument>';
const control = (content: string): string =>
  '<w:sdt><w:sdtPr><w:placeholder><w:docPart w:val="Empty"/></w:placeholder><w:text/></w:sdtPr>' +
  `<w:sdtContent>${content}</w:sdtContent></w:sdt>`;
const PLACES = {
  'in a line': para(run('A ') + control(run('mid')) + run(' Z')) + para(run('end')),
  'around a paragraph': control(para(run('mid'))) + para(run('end')),
};
const document = (body: string): Uint8Array =>
  zipDocument(body, {
    overrides:
      '<Override PartName="/word/glossary/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.glossary+xml"/>',
    documentRels: `<Relationships xmlns="${REL}"><Relationship Id="rId9" Type="${R}/glossaryDocument" Target="glossary/document.xml"/></Relationships>`,
    extraXml: { 'word/glossary/document.xml': GLOSSARY },
  });

/** The saved controls: `P` for the placeholder flag, `+` before a suggested insertion. */
const controlsOf = (xml: string): string =>
  (xml.match(/<w:sdt>.*?<\/w:sdt>/gs) ?? [])
    .map((saved) =>
      saved
        .replace('<w:showingPlcHdr/>', 'P:')
        .replace(/<w:ins [^>]*>/g, '+')
        .replace(/<[^>]*>/g, '')
    )
    .join('|');

for (const [place, body] of Object.entries(PLACES))
  for (const ids of [
    [11, 22, 33],
    [33, 22, 11],
  ] as const)
    test(`suggestions in a control ${place} replace its placeholder, clients ${ids.join(', ')}`, async () => {
      const a = await peer('Alice', undefined, document(body), undefined, ids[0], [reviewModule()]);
      const b = await peer('Bob', a, undefined, undefined, ids[1], [reviewModule()]);
      const c = await peer('Cleo', a, undefined, undefined, ids[2], [reviewModule()]);
      const people = [a, b, c];
      const saved = async (): Promise<string> => {
        for (let round = 0; round < 4; round += 1)
          for (const from of people) for (const to of people) if (from !== to) sync(from, to);
        const xml = await converged(a, b);
        expect(await converged(b, c)).toBe(xml);
        return controlsOf(xml);
      };
      const step = (person: Peer, type: 'undo' | 'redo'): void =>
        expect(person.editor.exec({ type }).ok).toBe(true);
      await saved();

      const start = place === 'in a line' ? 2 : 0;
      const select = (person: Peer, from: number): void => {
        const surface = person.editor.surface!;
        const paragraphId = surface.session.paragraphIds()[0]!;
        surface.setSelection({
          anchor: { paragraphId, offset: start + from },
          head: { paragraphId, offset: start + 3 },
        });
      };
      select(a, 0);
      a.editor.surface!.deleteBackward();
      for (const [person, text] of [
        [b, 'Q'],
        [c, 'R'],
      ] as const) {
        person.editor.setMode('suggesting');
        select(person, 3);
        expect(person.editor.exec({ type: 'insertText', text }).ok).toBe(true);
      }
      const both = ids[1] < ids[2] ? '+Q+R' : '+R+Q';
      expect(await saved()).toBe(both);
      step(b, 'undo');
      expect(await saved()).toBe('+R');
      step(c, 'undo');
      expect(await saved()).toBe(`P:${PROMPT}`);
      step(b, 'redo');
      expect(await saved()).toBe('+Q');
      step(c, 'redo');
      expect(await saved()).toBe(both);
      step(a, 'undo');
      expect(await saved()).toBe(`mid${both}`);
    });
