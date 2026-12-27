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

/** One checklist item. Google Docs draws the box as a picture, but not in every copy. */
const check = (text: string, checked: boolean, box = ''): string =>
  `<li dir="ltr" role="checkbox" aria-checked="${checked}" style="list-style-type:none" aria-level="1">${box}${p(text)}</li>`;
const BOX =
  '<img src="data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==" ' +
  'width="17.599999999999998px" height="17.599999999999998px" alt="unchecked" aria-roledescription="checkbox" style="margin-right:3px;" />';

/** Paste between the letters of a paragraph `AB` and return the saved parts, parsed. */
function saved(html: string): { body: Element; numbering: Element | null } {
  const { surface } = mount(paragraph('AB'));
  putCaret(surface, 1);
  surface.pasteRich('', html);
  const read = readOoxmlPackage(surface.session.save());
  if (!read.ok) throw new Error(`the saved file does not open: ${read.reason}`);
  const root = (part: string): Element | null => {
    const found = read.package.parts.get(part);
    if (found === undefined) return null;
    return new DOMParser().parseFromString(serializeOoxmlPart(found), 'application/xml')
      .documentElement;
  };
  return { body: root('/word/document.xml')!.children[0]!, numbering: root('/word/numbering.xml') };
}

const all = (parent: Element, tag: string): Element[] =>
  Array.from(parent.getElementsByTagName(tag));
const val = (parent: Element, tag: string): string | null =>
  parent.getElementsByTagName(tag)[0]?.getAttribute('w:val') ?? null;

/** Each list item as `<number format> <level text> <text>`, from the numbering it points at. */
function listItems(html: string): string[] {
  const { body, numbering } = saved(html);
  return all(body, 'w:p')
    .filter((node) => all(node, 'w:numPr').length > 0)
    .map((node) => {
      const num = all(numbering!, 'w:num').find(
        (entry) => entry.getAttribute('w:numId') === val(node, 'w:numId')
      )!;
      const abstract = all(numbering!, 'w:abstractNum').find(
        (entry) => entry.getAttribute('w:abstractNumId') === val(num, 'w:abstractNumId')
      )!;
      const level = all(abstract, 'w:lvl').find(
        (entry) => entry.getAttribute('w:ilvl') === val(node, 'w:ilvl')
      )!;
      const text = all(node, 'w:t').map((run) => run.textContent);
      return `${val(level, 'w:numFmt')} ${val(level, 'w:lvlText')} ${text.join('')}`;
    });
}

/** The grid, in twips, and the table width, as `<type> <twips>`. */
function tableWidths(html: string): { grid: number[]; width: string } {
  const { body } = saved(html);
  const width = all(body, 'w:tblW')[0]!;
  return {
    grid: all(body, 'w:gridCol').map((column) => Number(column.getAttribute('w:w'))),
    width: `${width.getAttribute('w:type')} ${width.getAttribute('w:w')}`,
  };
}

/**
 * Paste between the letters of a paragraph `AB` and outline the saved body: one string per
 * paragraph, `*` before a list item, `/` for a line break, and `[a|b]` for a table row.
 */
function pasted(html: string): string[] {
  const { body } = saved(html);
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

describe('Google Docs lists', () => {
  const numbered = (format: string, text: string): string =>
    `<li dir="ltr" style="list-style-type:${format}">${p(text)}</li>`;

  test('keep the number format of each level, which only the items state', () => {
    const html = docs(
      `<ol>${numbered('decimal', 'one')}<ol>${numbered('lower-alpha', 'two')}` +
        `<ol>${numbered('lower-roman', 'three')}</ol></ol>${numbered('decimal', 'four')}</ol>`
    );
    expect(listItems(html)).toEqual([
      'decimal %1. Aone',
      'lowerLetter %2. two',
      'lowerRoman %3. three',
      'decimal %1. four',
    ]);
  });

  test('keep the number format when the first item only wraps a nested list', () => {
    const nested = `<li style="list-style-type:none"><ol type="a"><li>in</li></ol></li>`;
    expect(listItems(`<ol>${nested}<li>out</li></ol>`)).toContain('decimal %1. out');
  });

  test('paste each checklist item as one item with its state as the marker', () => {
    const items = check('open', false, BOX) + check('done', true, BOX) + check('last', false);
    const html = docs(p('One') + `<ul>${items}<ul>${check('nested', true)}</ul></ul>`);
    expect(pasted(html)).toEqual(['AOne', '*open', '*done', '*last', '*nested', 'B']);
    expect(listItems(html)).toEqual(
      ['☐ open', '☒ done', '☐ last', '☒ nested'].map((item) => `bullet ${item}`)
    );
    expect(all(saved(html).body, 'w:drawing')).toHaveLength(0);
  });

  test('keep a picture that is not the box of a checklist item', () => {
    const picture = BOX.replace(' aria-roledescription="checkbox"', '');
    const html = docs(`<ul>${check('x', false, BOX).replace(p('x'), p('x') + picture)}</ul>`);
    expect(all(saved(html).body, 'w:drawing')).toHaveLength(1);
  });
});

describe('Google Docs column widths', () => {
  const sized = (cols: string, style = '', cells = cell(p('a')) + cell(p('b')) + cell(p('c'))) =>
    docs(
      `<div><table style="border:none;${style}"><colgroup>${cols}</colgroup>` +
        `<tbody><tr>${cells}</tr></tbody></table></div>`
    );
  const COLS = '<col width="72" /><col width="24" /><col width="108" />';

  test('come from the column elements and set the size of a table without a width', () => {
    // 72, 24, and 108 pixels at 15 twips each.
    const expected = { grid: [1080, 360, 1620], width: 'auto 0' };
    expect(tableWidths(sized(COLS))).toEqual(expected);
    const merged = `<td colspan="2">${p('a')}</td>${cell(p('c'))}`;
    expect(tableWidths(sized(COLS, '', merged))).toEqual(expected);
  });

  test('share out the width that the table states', () => {
    expect(tableWidths(sized(COLS, 'width:153pt'))).toEqual({
      grid: [1080, 360, 1620],
      width: 'dxa 3060',
    });
    expect(tableWidths(sized(COLS, 'width:306pt')).grid).toEqual([2160, 720, 3240]);
  });

  test('repeat for a column element that spans several columns', () => {
    expect(tableWidths(sized('<col width="60" span="2" /><col width="120" />')).grid).toEqual([
      900, 900, 1800,
    ]);
  });

  test('stay equal when a column has no usable width', () => {
    for (const cols of [
      '<col width="72" /><col /><col width="108" />',
      '<col width="72" /><col width="24" />',
      '<col width="50%" /><col width="25%" /><col width="25%" />',
    ]) {
      expect(tableWidths(sized(cols)).grid).toEqual([3120, 3120, 3120]);
    }
  });

  test('give way to widths on every cell', () => {
    const cells = [100, 200, 100].map((width) => `<td width="${width}">${p('x')}</td>`).join('');
    expect(tableWidths(sized(COLS, 'width:300pt', cells)).grid).toEqual([1500, 3000, 1500]);
  });
});

describe('Google Docs formatting', () => {
  /** The first element with this tag in the saved body, as XML without namespaces. */
  const xml = (html: string, tag: string): string =>
    (all(saved(html).body, tag)[0]?.outerHTML ?? '').replace(/ xmlns:\w+="[^"]*"/g, '');

  test('keeps its line spacing, which the CSS states 1.2 times larger', () => {
    const lines = ['1.2', '1.38', '1.7999999999999998', '2.4'].map(
      (height) => `<p style="line-height:${height}">${span('x')}</p>`
    );
    const spacing = all(saved(docs(lines.join('') + p('end'))).body, 'w:spacing');
    expect(spacing.map((node) => node.getAttribute('w:line'))).toEqual([
      '240',
      '276',
      '360',
      '480',
    ]);
    // Other sources state the real multiple.
    expect(xml(`<p style="line-height:1.38">x</p><p>y</p>`, 'w:spacing')).toContain('w:line="331"');
  });

  test('keeps a page break at the end of a paragraph', () => {
    const box = '<span style="width:100px;display:inline-block;position:relative;"></span>';
    const html = docs(`<p>${span('One')}${span(box)}</p>` + p('Two'));
    expect(pasted(html)).toEqual(['AOne/', 'TwoB']);
    expect(xml(html, 'w:br')).toContain('w:type="page"');
    expect(pasted(`<p>One${box}</p><p>Two</p>`)).toEqual(['AOne', 'TwoB']);
  });

  test('gives each heading its heading style and keeps the format of its text', () => {
    const text = '<span style="font-size:16pt;font-weight:400">Plan</span>';
    const { body } = saved(docs(p('One') + `<h2 dir="ltr">${text}</h2>` + p('Two')));
    const heading = all(body, 'w:p')[1]!;
    expect(val(heading, 'w:pStyle')).toBe('Heading2');
    expect(val(heading, 'w:sz')).toBe('32');
    expect(val(heading, 'w:b')).toBe('0');
  });

  test('gives a list marker the font, size, and color of its item', () => {
    const li =
      '<li style="font-size:18pt;font-family:Georgia,serif;color:#cc0000;font-weight:700;' +
      `text-decoration:line-through">${p('x')}</li>`;
    const mark = all(all(saved(docs(`<ul>${li}</ul>`)).body, 'w:pPr')[0]!, 'w:rPr')[0]!;
    expect(all(mark, 'w:rFonts')[0]!.getAttribute('w:ascii')).toBe('Georgia');
    expect([val(mark, 'w:sz'), val(mark, 'w:color')]).toEqual(['36', 'CC0000']);
    expect(all(mark, 'w:b')).toHaveLength(1);
    expect(all(mark, 'w:strike')).toHaveLength(0);
  });

  test('keeps the space between a paragraph border and the text', () => {
    const boxed = (padding: string): Array<string | null> => {
      const style = `border:solid #cc0000 0.75pt;${padding}`;
      const { body } = saved(docs(p('One') + `<p style="${style}">${span('x')}</p>` + p('Two')));
      return ['w:top', 'w:left', 'w:bottom', 'w:right'].map((edge) =>
        all(all(body, 'w:pBdr')[0]!, edge)[0]!.getAttribute('w:space')
      );
    };
    expect(boxed('padding:6pt 6pt 6pt 6pt')).toEqual(['6', '6', '6', '6']);
    expect(boxed('padding:1pt 2pt;padding-left:99pt')).toEqual(['1', '31', '1', '2']);
    expect(boxed('padding:-4pt')).toEqual(['0', '0', '0', '0']);
  });

  test('keeps the alternative text of a picture', () => {
    const picture = BOX.replace(' aria-roledescription="checkbox"', '');
    const alt = (value: string): string | null =>
      all(
        saved(docs(`<p>${picture.replace('alt="unchecked"', value)}</p>` + p('x'))).body,
        'wp:docPr'
      )[0]!.getAttribute('descr');
    expect(alt('alt="A &lt;b&gt; &quot;box&quot;"')).toBe('A <b> "box"');
    expect(alt('alt=""')).toBeNull();
    expect(alt(`alt="${'x'.repeat(5000)}"`)).toHaveLength(4096);
  });
});

describe('a Google Docs horizontal line', () => {
  // A browser closes the paragraph before the line and opens an empty one after it.
  for (const [name, rule] of [
    ['as written', '<p style="margin-top:3pt"><hr /></p>'],
    ['as a browser parses it', '<p style="margin-top:3pt"></p><hr /><p></p>'],
  ] as const) {
    test(`is one empty paragraph with a bottom border, ${name}`, () => {
      const html = docs(p('One') + rule + p('Two') + rule);
      expect(pasted(html)).toEqual(['AOne', '', 'Two', '', 'B']);
      const { body } = saved(html);
      expect(all(body, 'w:pBdr')).toHaveLength(2);
      const line = all(body, 'w:p')[1]!;
      expect(val(line, 'w:bottom')).toBe('single');
      expect(all(line, 'w:spacing')[0]!.getAttribute('w:before')).toBe('60');
    });
  }

  test('stays out of a paste from another source', () => {
    expect(pasted('<p>One</p><hr><p>Two</p>')).toEqual(['AOne', 'TwoB']);
  });
});

describe('Google Docs tables', () => {
  test('keep the borders and the fill of a merged cell on every row', () => {
    const style = 'border:solid #ff0000 1pt;background-color:#eeeeee';
    const html = docs(
      `<table><tbody><tr><td rowspan="2" style="${style}">${p('a')}</td>${cell(p('b'))}</tr>` +
        `<tr>${cell(p('c'))}</tr></tbody></table>`
    );
    const [first, , second] = all(saved(html).body, 'w:tcPr');
    for (const properties of [first!, second!]) {
      expect(all(properties, 'w:vMerge')).toHaveLength(1);
      expect(val(properties, 'w:bottom')).toBe('single');
      expect(all(properties, 'w:shd')[0]!.getAttribute('w:fill')).toBe('EEEEEE');
    }
  });

  test('repeat a pinned header row and keep the format of its text', () => {
    const html = docs(
      `<table><thead><tr><th>${p('Head')}</th></tr></thead>` +
        `<tbody><tr>${cell(p('body'))}</tr></tbody></table>`
    );
    const { body } = saved(html);
    const [head, row] = all(body, 'w:tr');
    expect(all(head!, 'w:tblHeader')).toHaveLength(1);
    expect(all(row!, 'w:tblHeader')).toHaveLength(0);
    expect(all(head!, 'w:jc')).toHaveLength(0);
    expect(val(head!, 'w:b')).toBe('0');
  });

  test('share the rest of the table width between the columns without a width', () => {
    const cells = ['a', 'b', 'c', 'd'].map((text) => cell(p(text))).join('');
    const widths = (cols: string): number[] =>
      tableWidths(
        docs(
          `<table style="width:468pt"><colgroup>${cols}</colgroup><tbody><tr>${cells}</tr></tbody></table>`
        )
      ).grid;
    expect(widths('<col width="173" /><col width="173" /><col /><col />')).toEqual([
      2595, 2595, 2085, 2085,
    ]);
    // Nothing is left to share, so every column takes the same width.
    expect(widths('<col width="600" /><col width="24" /><col /><col />')).toEqual([
      2340, 2340, 2340, 2340,
    ]);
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
