// Pasting the HTML that Google Docs and Chrome put on the clipboard.
//
// Google Docs wraps a copy in `<b id="docs-internal-guid-...">` and writes an empty paragraph
// as a bare `<br>` between blocks. Chrome ends a copy of a whole line with
// `<br class="Apple-interchange-newline">`.

import { GlobalRegistrator } from '@happy-dom/global-registrator';
if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();

import { describe, expect, test } from 'bun:test';
import { readOoxmlPackage } from '../../store/package/ooxml-package.ts';
import { serializeOoxmlPart } from '../../store/package/ooxml-tree.ts';
import { mount, paragraph, putCaret } from './paginated-surface-fixtures.ts';

const LINE_END = '<br class="Apple-interchange-newline">';

const docs = (inner: string): string =>
  `<meta charset="utf-8"><b style="font-weight:normal;" id="docs-internal-guid-0123">${inner}</b>`;
const span = (text: string): string => `<span style="font-weight:400">${text}</span>`;
const p = (text: string): string => `<p dir="ltr">${span(text)}</p>`;
const item = (text: string): string => `<li dir="ltr" aria-level="1">${p(text)}</li>`;
const cell = (inner: string): string => `<td>${inner}</td>`;
const table = (...cells: string[]): string =>
  `<div dir="ltr" align="left"><table><tbody><tr>${cells.join('')}</tr></tbody></table></div>`;

/**
 * Paste between the letters of a paragraph `AB` and outline the saved body: one string per
 * paragraph, `*` before a list item, `/` for a line break, and `[a|b]` for a table row.
 */
function pasted(html: string): string[] {
  const { surface } = mount(paragraph('AB'));
  putCaret(surface, 1);
  surface.pasteRich('', html);
  const read = readOoxmlPackage(surface.session.save());
  if (!read.ok) throw new Error(`the saved file does not open: ${read.reason}`);
  const xml = serializeOoxmlPart(read.package.parts.get('/word/document.xml')!);
  const body = new DOMParser().parseFromString(xml, 'application/xml').documentElement.children[0]!;
  const text = (node: Element): string =>
    (node.tagName === 'w:p' && node.getElementsByTagName('w:numPr').length > 0 ? '*' : '') +
    Array.from(node.getElementsByTagName('*'))
      .map((e) => (e.tagName === 'w:t' ? e.textContent : e.tagName === 'w:br' ? '/' : ''))
      .join('');
  const outline = (parent: Element): string[] =>
    Array.from(parent.children).flatMap((child) => {
      if (child.tagName === 'w:p') return [text(child)];
      if (child.tagName !== 'w:tbl') return [];
      return Array.from(child.getElementsByTagName('w:tr')).map((row) => {
        const cells = Array.from(row.getElementsByTagName('w:tc'));
        return `[${cells.map((tc) => outline(tc).join(' ¶ ')).join('|')}]`;
      });
    });
  return outline(body);
}

describe('a Google Docs copy', () => {
  test('keeps its paragraphs, list and table', () => {
    const html = docs(
      p('One') +
        p('Two') +
        `<ul>${item('x')}${item('y')}</ul>` +
        table(cell(p('c1')), cell(p('c2')))
    );
    expect(pasted(html)).toEqual(['AOne', 'Two', '*x', '*y', '[c1|c2]', 'B']);
  });

  test('pastes each empty paragraph as one empty paragraph', () => {
    const html = docs(
      p('One') +
        '<br />' +
        p('Two') +
        '<br /><br />' +
        `<ul>${item('x')}</ul>` +
        '<br />' +
        table(cell(p('c1') + '<br />' + p('c2')), cell('<br />')) +
        p('Three')
    );
    expect(pasted(html)).toEqual(['AOne', '', 'Two', '', '', '*x', '', '[c1 ¶  ¶ c2|]', 'ThreeB']);
  });

  test('keeps a line break inside a paragraph', () => {
    const html = docs(`<p>${span('One')}${span('<br />')}${span('Two')}</p>` + p('Three'));
    expect(pasted(html)).toEqual(['AOne/Two', 'ThreeB']);
    expect(pasted(docs(p('One') + span('x') + '<br />' + span('y')))).toEqual(['AOne', 'x/yB']);
    expect(pasted(docs(p('One') + '<h3><br /></h3>' + p('Two')))).toEqual(['AOne', '/', 'TwoB']);
  });

  test('pastes part of a paragraph inline', () => {
    expect(pasted(docs(span('word')))).toEqual(['AwordB']);
    expect(pasted('<p>x</p>' + docs('<br />' + span('y')))).toEqual(['Ax', '/yB']);
  });

  test('pastes one whole paragraph without a break after it', () => {
    expect(pasted(docs(p('One')) + LINE_END)).toEqual(['AOneB']);
  });
});

describe('a web page written in Google Docs', () => {
  test('keeps a paragraph whole when its inline text carries the wrapper id', () => {
    const inline = '<span id="docs-internal-guid-0123">two</span>';
    expect(pasted(`<p>one ${inline} three</p><p>four</p>`)).toEqual(['Aone two three', 'fourB']);
  });

  test('does not read a bold element with the wrapper id as a wrapper', () => {
    const bold = '<b id="docs-internal-guid-0123"><p>one</p><p>two</p></b>';
    expect(pasted(bold)).toEqual(['AonetwoB']);
  });

  test('keeps a break between blocks outside the wrapper', () => {
    expect(pasted('<p>one</p><br><p>two</p>')).toEqual(['Aone', '/', 'twoB']);
  });
});

describe('the line break that ends a browser copy', () => {
  test('adds nothing after text, paragraphs or a list', () => {
    expect(pasted(`<span>word</span>${LINE_END}`)).toEqual(['AwordB']);
    expect(pasted(`<p>One</p><p>Two</p>${LINE_END}`)).toEqual(['AOne', 'TwoB']);
    expect(pasted(`<ul><li>x</li><li>y</li></ul>${LINE_END}`)).toEqual(['*Ax', '*y', 'B']);
  });

  test('adds nothing when Windows markup follows it', () => {
    const html = `<html>\r\n<body>\r\n<!--StartFragment--><span>word</span>${LINE_END}<!--EndFragment-->\r\n</body>\r\n</html>`;
    expect(pasted(html)).toEqual(['AwordB']);
  });

  test('stays a break when the copy continues after it', () => {
    expect(pasted(`${LINE_END}<span>word</span>`)).toEqual(['A/wordB']);
    expect(pasted(`<span>word</span>${LINE_END}tail`)).toEqual(['Aword/tailB']);
  });
});
