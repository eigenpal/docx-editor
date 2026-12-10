// A Latin opening bracket after East Asian text never ends a line.
//
// The default kinsoku tables (`w:kinsoku`, ECMA-376 Part 1, 17.3.1.16) list `$ ( [ {` and the
// opening quotes among the characters that cannot end a line. Chinese papers cite sources as
// `不平等[3]`, often as a superscript run inside a content control. A line could end after
// the `[` when a digit or a Latin letter followed it, so the next line opened with `3]`.

import { describe, expect, test } from 'bun:test';
import { readOoxmlPart, type OoxmlNode } from '@docx-editor.dev/core/store';
import { breakParagraph } from '../paragraph-flow.ts';
import { createFixedMeasurer, layoutSemanticDocument } from '../semantic-layout.ts';
import { linesOf as layoutLines } from '../semantic-records.ts';
import { buildStyleCascadeTable } from '../style-cascade.ts';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
/** 6pt per character at 11pt, so a 36pt measure holds six. */
const measurer = createFixedMeasurer(6, 14);

function read(xml: string, name: string) {
  const result = readOoxmlPart(xml, { name, contentType: 'application/xml' });
  if (!result.ok) throw new Error(result.reason);
  return result.part;
}

const documentOf = (body: string) =>
  read(`<w:document xmlns:w="${W}"><w:body>${body}</w:body></w:document>`, '/word/document.xml');

function paragraph(body: string): OoxmlNode {
  const found = documentOf(body).root.children[0]!.children.find(
    (child) => child.kind === 'paragraph'
  );
  if (!found) throw new Error('no paragraph');
  return found;
}

const run = (text: string, superscript = false) =>
  `<w:r><w:rPr><w:sz w:val="22"/>${superscript ? '<w:vertAlign w:val="superscript"/>' : ''}</w:rPr><w:t xml:space="preserve">${text}</w:t></w:r>`;

/** The citation shape that reference managers write: a locked inline content control. */
const citation = (text: string) =>
  `<w:sdt><w:sdtPr><w:tag w:val="cite"/><w:lock w:val="contentLocked"/></w:sdtPr><w:sdtContent>${run(text, true)}</w:sdtContent></w:sdt>`;

const lines = (body: string, width: number): string[] =>
  breakParagraph(paragraph(body), 'p', 0, width, measurer, undefined, null).map((line) =>
    line.spans.map((span) => span.text).join('')
  );

// A document with a settings part, as most saved documents have. The paragraph policy
// then carries the settings, so the layout takes the same path as an opened file.
const settings = read(
  `<w:settings xmlns:w="${W}"><w:compat><w:compatSetting w:name="compatibilityMode" w:uri="http://schemas.microsoft.com/office/word" w:val="15"/></w:compat></w:settings>`,
  '/word/settings.xml'
);

function documentLines(body: string, width: number): string[] {
  const layout = layoutSemanticDocument(documentOf(body), 0, {
    measurer,
    styleCascade: buildStyleCascadeTable(null, undefined, settings.root),
    geometry: {
      width: width + 20,
      height: 400,
      margin: { top: 10, bottom: 10, left: 10, right: 10 },
    },
  });
  return layoutLines(layout).map((line) => line.spans.map((span) => span.text).join(''));
}

/** A line that ends with an opening mark from the default tables. */
const ENDS_OPEN = /[$([{‘“]$/u;
/** A line that starts inside a bracketed group: a digit or letter followed by its closing mark. */
const OPENS_INSIDE = /^[0-9A-Za-z]+[)\]}]/u;

describe('a Latin opening bracket after East Asian text', () => {
  test('a superscript citation in a content control stays whole', () => {
    const body = `<w:p>${run('通勤不平等')}${citation('[3]')}${run('。但前述综述认为')}</w:p>`;
    for (const width of [30, 36, 42, 45, 48]) {
      const laid = documentLines(body, width);
      expect(laid.join('')).toBe('通勤不平等[3]。但前述综述认为');
      for (const line of laid) {
        expect(line).not.toMatch(ENDS_OPEN);
        expect(line).not.toMatch(OPENS_INSIDE);
      }
    }
    // The line still breaks before the bracket, which the default tables allow after an ideograph.
    expect(documentLines(body, 36)[0]).toBe('通勤不平等');
  });

  test('a bracketed figure in one run stays whole without a settings part', () => {
    for (const text of [
      '通勤不平等[3]。但前述',
      '通勤不平等(3)。但前述',
      '通勤不平等{a}。但前述',
    ]) {
      for (const width of [30, 36, 42, 48]) {
        const laid = lines(`<w:p>${run(text)}</w:p>`, width);
        expect(laid.join('')).toBe(text);
        for (const line of laid) {
          expect(line).not.toMatch(ENDS_OPEN);
          expect(line).not.toMatch(OPENS_INSIDE);
        }
      }
    }
  });

  test('a bracket in its own run without a language stays with the next run', () => {
    // Only the runs around the bracket declare an East Asian language (`w:lang`,
    // ECMA-376 Part 1, 17.3.2.20), so the next run's no-line-end set applies.
    const zh = (text: string) =>
      `<w:r><w:rPr><w:sz w:val="22"/><w:lang w:eastAsia="zh-CN"/></w:rPr><w:t>${text}</w:t></w:r>`;
    const body = `<w:p>${zh('通勤不平等')}${run('[')}${zh('3]。但前述综述认为')}</w:p>`;
    for (const width of [30, 36, 42, 48]) {
      for (const laid of [lines(body, width), documentLines(body, width)]) {
        expect(laid.join('')).toBe('通勤不平等[3]。但前述综述认为');
        for (const line of laid) {
          expect(line).not.toMatch(ENDS_OPEN);
          expect(line).not.toMatch(OPENS_INSIDE);
        }
      }
    }
  });

  test('a full-width opening bracket without a language never ends a line', () => {
    // The built-in no-line-end set still applies when the next run's table omits the mark.
    for (const [mark, lang] of [
      ['［', 'zh-TW'],
      ['＜', 'zh-CN'],
    ] as const) {
      const body = `<w:p>${run(`中文中文中${mark}`)}<w:r><w:rPr><w:sz w:val="22"/><w:lang w:eastAsia="${lang}"/></w:rPr><w:t>注中文中文</w:t></w:r></w:p>`;
      for (const width of [30, 36, 42]) {
        const laid = lines(body, width);
        expect(laid.join('')).toBe(`中文中文中${mark}注中文中文`);
        for (const line of laid) expect(line.endsWith(mark)).toBe(false);
      }
    }
  });

  test('an opening quote or a currency sign stays with the Latin text after it', () => {
    expect(lines(`<w:p>${run('他回答说“OK”。')}</w:p>`, 36)).toEqual(['他回答说', '“OK”。']);
    expect(lines(`<w:p>${run('售价约为$5。')}</w:p>`, 36)).toEqual(['售价约为', '$5。']);
  });

  test('Latin text keeps its word boundaries', () => {
    // No East Asian text precedes the bracket, so the default tables do not apply.
    expect(lines(`<w:p>${run('see [3] and (a) here')}</w:p>`, 42)).toEqual([
      'see [3] ',
      'and (a) ',
      'here',
    ]);
  });
});
