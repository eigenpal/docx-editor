// Where indented paragraphs, list items, and pictures of a Google Docs copy sit on the page.
//
// Each style below is what Google Docs writes for the layout that the test names.

import { GlobalRegistrator } from '@happy-dom/global-registrator';
if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();

import { describe, expect, test } from 'bun:test';
import { readOoxmlPackage } from '../../store/package/ooxml-package.ts';
import { serializeOoxmlPart } from '../../store/package/ooxml-tree.ts';
import { mount, paragraph, putCaret } from './paginated-surface-fixtures.ts';

const PNG =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';

const docs = (inner: string): string =>
  `<meta charset="utf-8"><b style="font-weight:normal;" id="docs-internal-guid-0123">${inner}</b>`;
const p = (style: string, inner = '<span>Text</span>', dir = 'ltr'): string =>
  `<p dir="${dir}" style="${style}">${inner}</p>`;

function savedBody(html: string): Element {
  const { surface } = mount(paragraph('AB'));
  putCaret(surface, 1);
  surface.pasteRich('', html);
  const read = readOoxmlPackage(surface.session.save());
  if (!read.ok) throw new Error(`the saved file does not open: ${read.reason}`);
  const part = read.package.parts.get('/word/document.xml')!;
  return new DOMParser().parseFromString(serializeOoxmlPart(part), 'application/xml')
    .documentElement.children[0]!;
}

const attributes = (element: Element | undefined): Record<string, string> =>
  Object.fromEntries(Array.from(element?.attributes ?? []).map((a) => [a.name, a.value]));

/** `w:ind` of the paragraph that reads `text`. */
function indentOf(html: string, text = 'Text'): Record<string, string> {
  const found = Array.from(savedBody(html).getElementsByTagName('w:p')).find(
    (node) => node.textContent === text
  );
  if (found === undefined) throw new Error(`no paragraph reads ${text}`);
  return attributes(found.getElementsByTagName('w:ind')[0]);
}

/** Paste `html` between two other paragraphs, so that it keeps its own paragraph format. */
const between = (html: string): string =>
  docs(`${p('', '<span>First</span>')}${html}${p('', '<span>Last</span>')}`);

describe('a hanging indent from Google Docs', () => {
  test('keeps the first line and the other lines in place', () => {
    const html = between(p('margin-left: 72pt;text-indent: -36pt;padding:0pt 0pt 0pt 36pt;'));
    expect(indentOf(html)).toEqual({ 'w:left': '2160', 'w:hanging': '720' });
  });

  test('may start in the page margin', () => {
    const html = between(p('margin-left: -18pt;text-indent: -36pt;padding:0pt 0pt 0pt 36pt;'));
    expect(indentOf(html)).toEqual({ 'w:left': '360', 'w:hanging': '720' });
  });

  test('keeps its place beside a border, whose space takes over the padding', () => {
    const border = 'border-left:solid #cc0000 1.5pt;padding:6pt 6pt 6pt 6pt;';
    const html = between(p(`margin-left: 72pt;text-indent: -36pt;${border}`));
    expect(indentOf(html)).toEqual({ 'w:left': '2160', 'w:hanging': '720' });
    expect(savedBody(html).getElementsByTagName('w:left')[0]!.getAttribute('w:space')).toBe('6');
  });

  test('hangs from the right in a right-to-left paragraph', () => {
    const style = 'margin-left: 72pt;text-indent: -36pt;padding:0pt 36pt 0pt 0pt;';
    // `w:left` is the start side, which is on the right here.
    expect(indentOf(between(p(style, '<span>Text</span>', 'rtl')))).toEqual({
      'w:left': '720',
      'w:right': '1440',
      'w:hanging': '720',
    });
  });

  test('leaves other indents as stated', () => {
    expect(indentOf(between(p('margin-left: 36pt;')))).toEqual({ 'w:left': '720' });
    expect(indentOf(between(p('margin-left: 36pt;text-indent: 18pt;')))).toEqual({
      'w:left': '720',
      'w:firstLine': '360',
    });
  });

  test('is read as CSS in a paste from another source', () => {
    const style = 'margin-left: 72pt;text-indent: -36pt;padding:0pt 0pt 0pt 36pt;';
    const html = `${p('', '<span>First</span>')}${p(style)}${p('', '<span>Last</span>')}`;
    expect(indentOf(html)).toEqual({ 'w:left': '1440', 'w:hanging': '720' });
  });
});

describe('the indent of a Google Docs list item', () => {
  const list = (style: string, dir = 'ltr'): string =>
    between(
      `<ul style="padding-inline-start:48px"><li dir="${dir}" aria-level="1" style="${style}">${p('', '<span>Text</span>', dir)}</li></ul>`
    );

  test('comes from the list level when the item states none', () => {
    expect(indentOf(list('list-style-type:disc;'))).toEqual({});
  });

  test('adds its margin and padding to the level', () => {
    expect(indentOf(list('margin-left: 72pt;padding-left: 18pt;'))).toEqual({
      'w:left': '2520',
      'w:hanging': '720',
    });
    expect(indentOf(list('margin-left: 36pt;'))).toEqual({ 'w:left': '1440' });
  });

  test('stays on the page when the item moves past the margin', () => {
    expect(indentOf(list('margin-left: -200pt;'))).toEqual({ 'w:left': '0' });
  });

  test('is on the right in a right-to-left item', () => {
    expect(indentOf(list('margin-right: 36pt;', 'rtl'))).toEqual({ 'w:left': '1440' });
  });
});

/** The placement of the one picture that `style` describes, with `before` in front of it. */
function picture(style: string, wrap = (html: string): string => between(html), before = '') {
  const image = `<img alt="Chart" src="${PNG}" width="160" height="80" style="${style}" />`;
  const body = savedBody(
    wrap(p('margin-top:12pt;margin-bottom:12pt;', `${before}${image}<span>Text</span>`))
  );
  const one = (tag: string): Element | undefined => body.getElementsByTagName(tag)[0];
  return {
    inline: one('wp:inline') !== undefined,
    align: one('wp:align')?.textContent,
    top: [attributes(one('wp:positionV')).relativeFrom, one('wp:positionV')?.textContent],
    square: attributes(one('wp:wrapSquare')).wrapText,
    breaks: one('wp:wrapTopAndBottom') !== undefined,
    extent: attributes(one('wp:extent')),
    effect: attributes(one('wp:effectExtent')),
    turn: attributes(one('a:xfrm')).rot,
    line: attributes(one('a:ln')).w,
    dash: attributes(one('a:prstDash')).val,
  };
}

describe('a picture from Google Docs', () => {
  for (const side of ['left', 'right'] as const) {
    test(`has the text around it, on the ${side}`, () => {
      const found = picture(`float:${side};border:none;`);
      expect(found).toMatchObject({ inline: false, align: side });
      expect(found).toMatchObject({ square: 'bothSides', breaks: false, turn: undefined });
    });
  }

  test('breaks the text', () => {
    const found = picture('display:block;border:none;');
    expect(found).toMatchObject({ inline: false, breaks: true, square: undefined });
  });

  test('is level with the text, below the space before the paragraph', () => {
    for (const style of ['float:left;', 'display:block;']) {
      expect(picture(style).top).toEqual(['paragraph', '152400']);
    }
  });

  test('leaves out the space that the paragraph above already has', () => {
    const after = (points: number) => (html: string) =>
      docs(`${p(`margin-bottom:${points}pt;`)}${html}${p('')}`);
    expect(picture('float:left;', after(8)).top).toEqual(['paragraph', '50800']);
    expect(picture('float:left;', after(20)).top).toEqual(['paragraph', '0']);
    // Text that reads like a format is not a format.
    const text = (html: string): string =>
      docs(`${p('', '<span> w:after="240"</span>')}${html}${p('')}`);
    expect(picture('float:left;', text).top).toEqual(['paragraph', '152400']);
  });

  test('is level with a picture on the other side', () => {
    const one = (side: string): string =>
      `<img src="${PNG}" width="160" height="80" style="float:${side};" />`;
    const text = `${one('left')}${one('right')}<span>Text</span>`;
    const body = savedBody(between(p('margin-top:12pt;', text)));
    const tops = Array.from(body.getElementsByTagName('wp:positionV'));
    expect(tops.map((top) => top.textContent)).toEqual(['152400', '152400']);
  });

  test('is level with its own line when text comes before it', () => {
    expect(picture('float:left;', undefined, '<span>Before</span>').top).toEqual(['line', '0']);
    const linked = '<a href="https://example.com/"><span>Before</span></a>';
    expect(picture('float:left;', undefined, linked).top).toEqual(['line', '0']);
  });

  test('is level with its line inside a link', () => {
    const image = `<a href="https://example.com/"><img src="${PNG}" style="float:left;" /></a>`;
    const top = (inner: string): string | null =>
      savedBody(between(p('margin-top:12pt;', inner)))
        .getElementsByTagName('wp:positionV')[0]!
        .getAttribute('relativeFrom');
    expect(top(`${image}<span>Text</span>`)).toBe('paragraph');
    expect(top(`<span>Before</span>${image}`)).toBe('line');
  });

  test('stays in line with the text', () => {
    const found = picture('border:none;');
    expect(found).toMatchObject({ inline: true, effect: {}, line: undefined });
  });

  test('keeps its turn and its size, with room for the turned box', () => {
    const found = picture('border:none;transform:rotate(0.52rad);');
    expect(found).toMatchObject({ inline: true, turn: '1800000' });
    expect(found.extent).toEqual({ cx: '1524000', cy: '762000' });
    // The turned box is 1700823 by 1421912 EMU.
    expect(found.effect).toEqual({ l: '88411', t: '329956', r: '88411', b: '329956' });
  });

  test('needs no more room at a right angle', () => {
    const found = picture('border:none;transform:rotate(-1.57rad);');
    expect(found).toMatchObject({ turn: '16200000', effect: {} });
  });

  test('keeps its border', () => {
    const found = picture('float:left;border:3pt dotted #cc0000;');
    expect(found).toMatchObject({ line: '38100', dash: 'sysDot' });
    expect(found.effect).toEqual({ l: '38100', t: '38100', r: '38100', b: '38100' });
  });

  test('ignores a turn or a border that is not a number', () => {
    const found = picture('float:left;border:9e99pt solid;transform:rotate(9999999rad);');
    expect(found.turn).toBeUndefined();
    expect(Number(found.line ?? 0)).toBeLessThanOrEqual(24 * 12_700);
  });

  test('stays in line in a paste from another source', () => {
    const plain = (html: string): string => html;
    const found = picture('float:right;border:3pt solid;transform:rotate(0.52rad);', plain);
    expect(found).toMatchObject({ inline: true, turn: undefined, line: undefined });
  });
});
