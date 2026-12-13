import { expect, test } from 'bun:test';
import {
  applyTreeOp,
  textFormFieldsOf,
  type OoxmlElement,
  type OoxmlPart,
} from '../../store/index.ts';
import { applyProtectedTextFormEdit } from '../../store/store/tree-op-field-results.ts';
import { createParagraphLayoutCache, createSessionBreakCache } from '../layout-cache.ts';
import { createLayoutSession } from '../layout-session.ts';
import type { SemanticLayoutOptions } from '../semantic-layout-options.ts';
import { readTableStructure } from '../semantic-table.ts';
import { tableTextUpdateTestRecorder } from '../table-text-session.ts';
import {
  layoutContext,
  load as withDrawing,
  squareAnchorInCell,
} from './anchored-drawing-test-fixtures.ts';
import {
  cell,
  lay,
  load,
  para,
  row,
  styleCascade,
  table,
  SECT,
} from './table-row-keep-fixtures.ts';

const field =
  '<w:p><w:r><w:fldChar w:fldCharType="begin"><w:ffData><w:textInput/></w:ffData></w:fldChar></w:r>' +
  '<w:r><w:instrText> FORMTEXT </w:instrText></w:r>' +
  '<w:r><w:fldChar w:fldCharType="separate"/></w:r>' +
  '<w:r><w:rPr><w:b/></w:rPr><w:t>old</w:t></w:r>' +
  '<w:r><w:fldChar w:fldCharType="end"/></w:r></w:p>';
const pinned =
  '<w:tblpPr w:horzAnchor="margin" w:vertAnchor="page" w:tblpXSpec="center" w:tblpYSpec="center"/>';

function fixture(
  floating: boolean,
  at: number,
  properties = '',
  merged = true,
  rowProps = '',
  content = field
) {
  const rows = Array.from({ length: 40 }, (_, i) => {
    const first =
      i === at
        ? cell(content, properties + (merged ? '<w:vMerge w:val="restart"/>' : ''))
        : merged && i === at + 1
          ? cell('<w:p/>', '<w:vMerge/>')
          : cell(para('A'));
    return '<w:tr>' + (i === at ? rowProps : '') + first + cell(para('B')) + '</w:tr>';
  });
  return load(table(rows, floating ? pinned : ''));
}

function paragraphAt(part: OoxmlPart, at: number, block = 0) {
  const body = part.root.children.find((n) => n.kind === 'body')!;
  const table = body.children.find((n) => n.kind === 'table')! as OoxmlElement;
  const paragraph = readTableStructure(table, 310, 0, styleCascade)!.rows[at]!.cells[0]!.blocks[
    block
  ]!;
  if (paragraph.kind !== 'paragraph') throw Error('field paragraph');
  return paragraph;
}

function insert(part: OoxmlPart, at: number, text: string, block = 0) {
  const paragraph = paragraphAt(part, at, block);
  const result = applyProtectedTextFormEdit(
    part,
    { op: 'insertText', paragraphId: paragraph.id, offset: 1, text },
    textFormFieldsOf(paragraph)[0]!
  );
  if (!result.ok) throw Error(result.reason);
  return result.part;
}

function check(part: OoxmlPart, at: number, text: string, expectUpdate: boolean, block = 0) {
  const options = { session: createLayoutSession(), cache: createParagraphLayoutCache() };
  const before = lay(part, 15, options);
  const edited = insert(part, at, text, block);
  const observer = tableTextUpdateTestRecorder();
  try {
    const next = lay(edited, 15, options);
    expect(next.pages).toEqual(lay(edited).pages);
    expect(observer.updates > 0).toBe(expectUpdate);
    if (expectUpdate)
      expect(next.pages.filter((page, i) => before.pages[i] !== page)).toHaveLength(1);
    expect(lay(part, 15, options).pages).toEqual(before.pages);
    expect(lay(edited, 15, options).pages).toEqual(next.pages);
  } finally {
    observer.dispose();
  }
}

for (const floating of [false, true]) {
  for (const merged of [false, true]) {
    test(`a one-line form result keeps the other pages (floating=${floating}, merged=${merged})`, () => {
      check(fixture(floating, 5, '', merged), 5, 'abc', true);
    });
  }
  test(`either result in a merged cell with two fields can keep its pages (floating=${floating})`, () => {
    const part = fixture(floating, 5, '', true, '', field + field);
    for (const block of [0, 1]) {
      check(part, 5, 'abc', true, block);
      check(part, 5, 'content '.repeat(12), false, block);
    }
  });
  test(`a wrapped field result paginates again (floating=${floating})`, () => {
    check(fixture(floating, 5), 5, 'content '.repeat(12), false);
  });
  test(`a field at the table edge keeps the full placement (floating=${floating})`, () => {
    check(fixture(floating, 0), 0, 'abc', false);
  });
}

test('a vertically centered result uses the full merge height', () => {
  check(fixture(true, 5, '<w:vAlign w:val="center"/>'), 5, 'abc', false);
});

const height = (rule: string) => `<w:trPr><w:trHeight w:val="480" w:hRule="${rule}"/></w:trPr>`;

for (const rule of ['atLeast', 'exact']) {
  test(`a bottom-aligned result fits its own ${rule} row`, () => {
    const part = fixture(true, 5, '<w:vAlign w:val="bottom"/>', false, height(rule));
    check(part, 5, 'x', true);
    check(part, 5, 'wrap '.repeat(12), false);
  });
}
test('a merged head in an exact row needs the span height', () => {
  check(fixture(false, 5, '', true, height('exact')), 5, 'abc', false);
});

test('a second edit on a wrapped result keeps pages once the lines fit', () => {
  const wrapped = insert(fixture(true, 5), 5, 'content '.repeat(4));
  check(wrapped, 5, 'x', true);
});

for (const anchor of ['page', 'text']) {
  test(`typing in a table positioned at the ${anchor} preserves its line boxes`, () => {
    const part = load(
      table(
        Array.from({ length: 40 }, (_, i) => row(String(i))),
        pinned.replace('w:vertAnchor="page"', `w:vertAnchor="${anchor}"`)
      )
    );
    const options = { session: createLayoutSession(), cache: createParagraphLayoutCache() };
    const before = lay(part, 15, options);
    expect(before.pages.length).toBeGreaterThan(1);
    const paragraphId = paragraphAt(part, 5).id;
    const recorder = tableTextUpdateTestRecorder();
    try {
      for (const text of ['abc', 'a long entry '.repeat(10)]) {
        const result = applyTreeOp(part, { op: 'insertText', paragraphId, offset: 1, text });
        if (!result.ok) throw Error(result.reason);
        const prior = recorder.updates;
        const next = lay(result.part, 15, options);
        expect(next.pages).toEqual(lay(result.part).pages);
        expect(recorder.updates - prior).toBe(text === 'abc' ? 1 : 0);
        expect(lay(part, 15, options).pages).toEqual(before.pages);
      }
    } finally {
      recorder.dispose();
    }
  });
}

for (const wrap of ['none', 'square']) {
  test(`a ${wrap} drawing in another row keeps its position after a form edit`, () => {
    const anchor = squareAnchorInCell({ text: 'Logo', layoutInCell: '1' });
    const xml =
      wrap === 'none' ? anchor.replace(/<wp:wrapSquare [^>]*\/>/, '<wp:wrapNone/>') : anchor;
    const part = withDrawing(
      xml.replace('</w:tbl>', `<w:tr>${cell(field)}</w:tr><w:tr>${cell(para('B'))}</w:tr></w:tbl>`)
    );
    const session = createLayoutSession();
    const cache = createParagraphLayoutCache();
    const inlineDrawingLayout = layoutContext(part);
    const before = lay(part, 15, { session, cache, inlineDrawingLayout });
    expect(before.pages[0]!.anchoredDrawings).toHaveLength(1);
    expect(before.pages[0]!.anchoredDrawings![0]!.wrap).toBe(
      wrap === 'none' ? 'inFront' : 'square'
    );
    const edited = insert(part, 1, 'x');
    const observer = tableTextUpdateTestRecorder();
    try {
      const updated = lay(edited, 15, { session, cache, inlineDrawingLayout });
      expect(updated.pages).toEqual(
        lay(edited, 15, { inlineDrawingLayout: layoutContext(edited) }).pages
      );
      expect(observer.updates).toBe(wrap === 'none' ? 1 : 0);
    } finally {
      observer.dispose();
    }
  });
}

for (const floating of [false, true]) {
  test(`restoring a wrapped field reuses its page breaks in both directions (floating=${floating})`, () => {
    const original = fixture(floating, 5);
    const edited = insert(original, 5, 'content '.repeat(45));
    const options = { session: createLayoutSession(), cache: createSessionBreakCache() };
    const before = lay(original, 15, options);
    const after = lay(edited, 15, options);
    expect(before.pages.length).toBeGreaterThan(1);
    expect(after.pages).toEqual(lay(edited).pages);
    for (const [part, prior] of [
      [original, before],
      [edited, after],
    ] as const) {
      const restored = lay(part, 15, options);
      expect(restored.pages).toEqual(lay(part).pages);
      expect(
        restored.pages.map((page, i) => page.fragments === prior.pages[i]?.fragments).every(Boolean)
      ).toBe(true);
    }

    // A later text edit must start with the checkpoints for the restored table.
    const next = insert(edited, 5, 'new '.repeat(20));
    expect(lay(next, 15, options).pages).toEqual(lay(next).pages);
  });
}

test('the table reflow history keeps only one previous layout', () => {
  const original = fixture(false, 5);
  const options = { session: createLayoutSession(), cache: createSessionBreakCache() };
  const before = lay(original, 15, options);
  for (const count of [16, 44]) {
    const edit = insert(original, 5, 'content '.repeat(count));
    expect(lay(edit, 15, options).pages).toEqual(lay(edit).pages);
  }
  const next = lay(original, 15, options);
  expect(next.pages).toEqual(before.pages);
  expect(next.pages.some((page, i) => page.fragments !== before.pages[i]?.fragments)).toBe(true);
});

const changes: [string, Partial<SemanticLayoutOptions>][] = [
  ['an updated producer', { producer: 'b' }],
  ['a note reserve', { pageBottomReserves: new Map([[1, 35]]) }],
  ['a changed drawing', { drawingLayoutEpoch: 'two' }],
  ['a changed projection', { projectionEpoch: 'two' }],
  ['a cleared cache', {}],
];
for (const [name, extra] of changes) {
  test(`${name} invalidates a prior table reflow`, () => {
    const original = fixture(false, 5);
    const edited = insert(original, 5, 'content '.repeat(45));
    const options = {
      session: createLayoutSession(),
      cache: createSessionBreakCache(),
      producer: 'a',
      drawingLayoutEpoch: 'one',
      projectionEpoch: 'one',
    } satisfies Partial<SemanticLayoutOptions>;
    const first = lay(original, 15, options);
    lay(edited, 15, options);
    if (name === 'a cleared cache') options.cache.clear();
    const actual = lay(original, 15, { ...options, ...extra });
    expect(actual.pages).toEqual(lay(original, 15, extra).pages);
    expect(actual.pages.some((page, i) => page.fragments !== first.pages[i]?.fragments)).toBe(true);
  });
}

const textControl =
  '<w:sdt><w:sdtPr><w:id w:val="17"/><w:text/></w:sdtPr><w:sdtContent>' +
  '<w:r><w:t>abc</w:t></w:r></w:sdtContent></w:sdt>';

for (const control of [true, false]) {
  test(`repeated text edits retain the section break after the table (control=${control})`, () => {
    const content = control ? textControl : '<w:r><w:t>abc</w:t></w:r>';
    const rows = Array.from(
      { length: 40 },
      (_, i) =>
        '<w:tr>' +
        cell(i === 5 ? '<w:p>' + content + '</w:p>' : para('A')) +
        cell(para('B')) +
        '</w:tr>'
    );
    const next = '<w:p><w:pPr>' + SECT + '</w:pPr></w:p>' + para('next section');
    let part = load(table(rows) + para('after') + next);
    const options = { session: createLayoutSession(), cache: createParagraphLayoutCache() };
    lay(part, 15, options);
    const observer = tableTextUpdateTestRecorder();
    try {
      for (const text of ['x', 'y', 'z', 'ą']) {
        const paragraphId = paragraphAt(part, 5).id;
        const result = applyTreeOp(part, { op: 'insertText', paragraphId, offset: 1, text });
        if (!result.ok) throw Error(result.reason);
        part = result.part;
        const before = observer.updates;
        const warm = lay(part, 15, options);
        expect(warm.pages).toEqual(lay(part).pages);
        expect(observer.updates).toBe(before + 1);
      }
      const overflow = applyTreeOp(part, {
        op: 'insertText',
        paragraphId: paragraphAt(part, 5).id,
        offset: 1,
        text: 'new content '.repeat(10),
      });
      if (!overflow.ok) throw Error(overflow.reason);
      const before = observer.updates;
      expect(lay(overflow.part, 15, options).pages).toEqual(lay(overflow.part).pages);
      expect(observer.updates).toBe(before);
    } finally {
      observer.dispose();
    }
  });
}
