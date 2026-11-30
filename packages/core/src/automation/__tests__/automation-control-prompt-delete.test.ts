// Deleting a range of exactly an inline control's content.
//
// The control stays and shows its prompt (`w:showingPlcHdr`, ECMA-376 §17.5.2.39). A control with
// no type element is rich text (§17.5.2.26), so it shows a prompt too. Ranges that leave the
// control's content in place, or that start before it, keep their plain text results.

import { describe, expect, test } from 'bun:test';
import { docx, handlesAt, open, roots, savedMainXml, textAt } from './support/protocol.ts';
import type { AutomationHost } from '../protocol.ts';

const run = (text: string) => `<w:r><w:t xml:space="preserve">${text}</w:t></w:r>`;
const control = (text: string, type = '') =>
  `<w:sdt><w:sdtPr><w:tag w:val="demo"/>${type}</w:sdtPr><w:sdtContent>${run(text)}</w:sdtContent></w:sdt>`;
/** "ab" [2,4) "CD" "ef" in the last paragraph. */
const line = (type = '') => `<w:p>${run('ab')}${control('CD', type)}${run('ef')}</w:p>`;
const PROMPT = 'Click here to enter text.';

function paragraph(host: AutomationHost, index = 0) {
  return handlesAt(
    host.execute({ operations: [{ op: 'getParagraphs', body: roots(host).body }] }),
    0
  )[index]!;
}

function bodyText(host: AutomationHost): string {
  return textAt(host.execute({ operations: [{ op: 'getText', target: roots(host).body }] }), 0);
}

function deleteSpan(host: AutomationHost, start: number, end: number, first = 0, last = first) {
  return host.execute({
    operations: [
      {
        op: 'replaceSpan',
        span: {
          start: { paragraph: paragraph(host, first), offset: start },
          end: { paragraph: paragraph(host, last), offset: end },
        },
        text: '',
      },
    ],
  });
}

describe('deleting exactly a control content', () => {
  for (const [name, type] of [
    ['an untyped control', ''],
    ['a rich text control', '<w:richText/>'],
    ['a plain text control', '<w:text/>'],
  ] as const) {
    test(`${name} keeps its place and shows its prompt`, () => {
      const host = open(docx(line(type)));
      expect(deleteSpan(host, 2, 4).ok).toBe(true);
      expect(bodyText(host)).toBe(`ab${PROMPT}ef`);
      const xml = savedMainXml(host);
      expect(xml).toContain('<w:tag w:val="demo"/>');
      expect(xml).toContain('<w:showingPlcHdr/>');
    });
  }

  test('a range over two whole controls refuses, so neither is left empty', () => {
    const host = open(docx(`<w:p>${run('ab')}${control('C')}${control('D')}${run('ef')}</w:p>`));
    const response = deleteSpan(host, 2, 4);
    expect(response.ok).toBe(false);
    expect(JSON.stringify(response)).toContain('would leave a content control empty');
    expect(bodyText(host)).toBe('abCDef');
  });

  test('a range inside the control keeps the rest of its content', () => {
    const host = open(docx(line()));
    expect(deleteSpan(host, 2, 3).ok).toBe(true);
    expect(bodyText(host)).toBe('abDef');
    expect(savedMainXml(host)).not.toContain('<w:showingPlcHdr/>');
  });

  test('a range from before the control writes no prompt text', () => {
    const host = open(docx(line('<w:text/>')));
    expect(deleteSpan(host, 1, 5).ok).toBe(true);
    expect(bodyText(host)).toBe('af');
    expect(savedMainXml(host)).not.toContain('<w:showingPlcHdr/>');
  });

  test('a range across a paragraph mark writes no prompt text', () => {
    const host = open(docx(`<w:p>${run('zz')}</w:p>${line()}`));
    expect(deleteSpan(host, 1, 4, 0, 1).ok).toBe(true);
    expect(bodyText(host)).toBe('zef');
    expect(savedMainXml(host)).not.toContain(PROMPT);
  });
});
