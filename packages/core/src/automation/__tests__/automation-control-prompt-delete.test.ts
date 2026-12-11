// Range deletion over inline content controls through the automation API.
//
// An inline control has a boundary at each end of its content. A deletion past both boundaries
// removes the control. A deletion that holds all of the content but stays inside a boundary
// keeps the control, which shows its prompt (`w:showingPlcHdr`, ECMA-376 §17.5.2.39). A control
// with no type element is rich text (§17.5.2.26); without prompt text of its own it shows five
// spaces.

import { describe, expect, test } from 'bun:test';
import { docx, handlesAt, open, roots, savedMainXml, textAt } from './support/protocol.ts';
import type { AutomationHost } from '../protocol.ts';

const run = (text: string) => `<w:r><w:t xml:space="preserve">${text}</w:t></w:r>`;
const control = (text: string, type = '') =>
  `<w:sdt><w:sdtPr><w:tag w:val="demo"/>${type}</w:sdtPr><w:sdtContent>${run(text)}</w:sdtContent></w:sdt>`;
/** "ab" [2,4) "CD" "ef" in the last paragraph. */
const line = (type = '') => `<w:p>${run('ab')}${control('CD', type)}${run('ef')}</w:p>`;
const PROMPT = 'Click here to enter text.';
/** The prompt of an untyped control without prompt text of its own. */
const BLANK = '     ';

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
  for (const [name, type, prompt] of [
    ['an untyped control', '', BLANK],
    ['a rich text control', '<w:richText/>', PROMPT],
    ['a plain text control', '<w:text/>', PROMPT],
  ] as const) {
    test(`${name} keeps its place and shows its prompt`, () => {
      const host = open(docx(line(type)));
      expect(deleteSpan(host, 2, 4).ok).toBe(true);
      expect(bodyText(host)).toBe(`ab${prompt}ef`);
      const xml = savedMainXml(host);
      expect(xml).toContain('<w:tag w:val="demo"/>');
      expect(xml).toContain('<w:showingPlcHdr/>');
    });
  }

  test('a range over the content of two adjacent controls keeps both with their prompts', () => {
    const host = open(docx(`<w:p>${run('ab')}${control('C')}${control('D')}${run('ef')}</w:p>`));
    expect(deleteSpan(host, 2, 4).ok).toBe(true);
    expect(bodyText(host)).toBe(`ab${BLANK}${BLANK}ef`);
    expect(savedMainXml(host).split('<w:showingPlcHdr/>')).toHaveLength(3);
  });

  test('a range inside the control keeps the rest of its content', () => {
    const host = open(docx(line()));
    expect(deleteSpan(host, 2, 3).ok).toBe(true);
    expect(bodyText(host)).toBe('abDef');
    expect(savedMainXml(host)).not.toContain('<w:showingPlcHdr/>');
  });

  test('a range past both boundaries removes the control', () => {
    const host = open(docx(line('<w:text/>')));
    expect(deleteSpan(host, 1, 5).ok).toBe(true);
    expect(bodyText(host)).toBe('af');
    expect(savedMainXml(host)).not.toContain('<w:sdt>');
  });

  test('a range from before the control to the end of its content keeps it with its prompt', () => {
    const host = open(docx(line()));
    expect(deleteSpan(host, 1, 4).ok).toBe(true);
    expect(bodyText(host)).toBe(`a${BLANK}ef`);
    expect(savedMainXml(host)).toContain('<w:showingPlcHdr/>');
  });

  test('a range from the previous paragraph to the end of the content keeps it with its prompt', () => {
    const host = open(docx(`<w:p>${run('zz')}</w:p>${line()}`));
    expect(deleteSpan(host, 1, 4, 0, 1).ok).toBe(true);
    // A range from inside a paragraph keeps the edge paragraphs apart (#2410).
    expect(bodyText(host)).toBe(`z\r${BLANK}ef`);
    expect(savedMainXml(host)).toContain('<w:showingPlcHdr/>');
  });

  test('a range across paragraph marks past both boundaries removes the control', () => {
    const host = open(docx(`<w:p>${run('zz')}</w:p>${line()}`));
    expect(deleteSpan(host, 1, 5, 0, 1).ok).toBe(true);
    expect(bodyText(host)).toBe('z\rf');
    expect(savedMainXml(host)).not.toContain('<w:sdt>');
  });

  for (const [name, start, end] of [
    ['exactly the content', 2, 4],
    ['from before the control to the end of its content', 1, 4],
    ['from the content to after the control', 2, 5],
  ] as const) {
    test(`a range ${name} of a contentLocked control refuses`, () => {
      const host = open(docx(line('<w:lock w:val="contentLocked"/>')));
      expect(deleteSpan(host, start, end).ok).toBe(false);
      expect(bodyText(host)).toBe('abCDef');
    });
  }

  test('a range past both boundaries of a contentLocked control removes it', () => {
    const host = open(docx(line('<w:lock w:val="contentLocked"/>')));
    expect(deleteSpan(host, 1, 5).ok).toBe(true);
    expect(bodyText(host)).toBe('af');
    expect(savedMainXml(host)).not.toContain('<w:sdt>');
  });

  test('a range past both boundaries of an sdtLocked control refuses', () => {
    const host = open(docx(line('<w:lock w:val="sdtLocked"/>')));
    expect(deleteSpan(host, 1, 5).ok).toBe(false);
    expect(bodyText(host)).toBe('abCDef');
  });
});

describe('controls with no content of their own to empty', () => {
  const checkbox =
    '<w:sdt><w:sdtPr><w14:checkbox><w14:checked w14:val="0"/>' +
    '<w14:uncheckedState w14:val="2610" w14:font="MS Gothic"/></w14:checkbox></w:sdtPr>' +
    `<w:sdtContent>${run('\u2610')}</w:sdtContent></w:sdt>`;

  test('a range from before a checkbox control to its end removes the control', () => {
    const host = open(docx(`<w:p>${run('ab')}${checkbox}${run('ef')}</w:p>`));
    expect(deleteSpan(host, 1, 3).ok).toBe(true);
    expect(bodyText(host)).toBe('aef');
    expect(savedMainXml(host)).not.toContain('<w:sdt>');
  });

  const shown =
    '<w:sdt><w:sdtPr><w:tag w:val="demo"/><w:showingPlcHdr/></w:sdtPr>' +
    `<w:sdtContent>${run('PP')}</w:sdtContent></w:sdt>`;

  test('a range from before a control that shows its prompt to its end removes the control', () => {
    const host = open(docx(`<w:p>${run('ab')}${shown}${run('ef')}</w:p>`));
    expect(deleteSpan(host, 1, 4).ok).toBe(true);
    expect(bodyText(host)).toBe('aef');
    expect(savedMainXml(host)).not.toContain('<w:sdt>');
  });

  test('a range of exactly the prompt keeps the control', () => {
    const host = open(docx(`<w:p>${run('ab')}${shown}${run('ef')}</w:p>`));
    deleteSpan(host, 2, 4);
    expect(savedMainXml(host)).toContain('<w:tag w:val="demo"/>');
  });
  const outer = (inner: string) =>
    '<w:sdt><w:sdtPr><w:tag w:val="outer"/><w:lock w:val="sdtLocked"/></w:sdtPr>' +
    `<w:sdtContent>${inner}</w:sdtContent></w:sdt>`;

  for (const [name, inner, end] of [
    ['a checkbox control', `${run('x')}${checkbox}`, 4],
    ['a checkbox control first', `${checkbox}${run('x')}`, 4],
    ['only a checkbox control', checkbox, 3],
    ['a control that shows its prompt', `${run('x')}${shown}`, 5],
  ] as const) {
    test(`exactly the content of an sdtLocked control that holds ${name} shows its prompt`, () => {
      const host = open(docx(`<w:p>${run('ab')}${outer(inner)}${run('ef')}</w:p>`));
      expect(deleteSpan(host, 2, end).ok).toBe(true);
      expect(bodyText(host)).toBe(`ab${BLANK}ef`);
      expect(savedMainXml(host)).toContain('<w:showingPlcHdr/>');
      expect(savedMainXml(host)).not.toContain('w14:checkbox');
    });
  }

  const plain = (inner: string) =>
    `<w:sdt><w:sdtPr><w:tag w:val="outer"/></w:sdtPr><w:sdtContent>${inner}</w:sdtContent></w:sdt>`;

  for (const [order, inner] of [
    ['before', `${checkbox}${run('x')}`],
    ['after', `${run('x')}${checkbox}`],
  ] as const) {
    test(`exactly the content of a control with a checkbox ${order} its text shows its prompt`, () => {
      const host = open(docx(`<w:p>${run('ab')}${plain(inner)}${run('ef')}</w:p>`));
      expect(deleteSpan(host, 2, 4).ok).toBe(true);
      expect(bodyText(host)).toBe(`ab${BLANK}ef`);
      const xml = savedMainXml(host);
      expect(xml).toContain('<w:tag w:val="outer"/>');
      expect(xml).toContain('<w:showingPlcHdr/>');
      expect(xml).not.toContain('w14:checkbox');
    });
  }

  test('exactly the content of a nested text control keeps it with its prompt', () => {
    const inner = `<w:sdt><w:sdtPr><w:tag w:val="inner"/></w:sdtPr><w:sdtContent>${run('y')}</w:sdtContent></w:sdt>`;
    const host = open(
      docx(`<w:p>${run('ab')}${plain(`${run('x')}${inner}${run('z')}`)}${run('ef')}</w:p>`)
    );
    expect(deleteSpan(host, 3, 4).ok).toBe(true);
    const xml = savedMainXml(host);
    expect(xml).toContain('<w:tag w:val="inner"/>');
    expect(bodyText(host)).toBe(`abx${BLANK}zef`);
  });
});
