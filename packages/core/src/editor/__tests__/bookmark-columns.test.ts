import { afterEach, expect, test } from 'bun:test';
import { strFromU8, unzipSync } from 'fflate';
import { createDocxEditor, type DocxEditorInstance } from '../docx-editor.ts';
import { docx, paragraph } from './paginated-surface-fixtures.ts';
import { mountPaginatedSurface } from '../paginated-surface.ts';
import { completeProgressiveOpen, progressiveOpenPending } from '../surface-progressive-open.ts';

const editors: DocxEditorInstance[] = [];
afterEach(() => {
  for (const editor of editors.splice(0)) editor.destroy();
});

function open(input: string | Uint8Array) {
  const container = document.createElement('div');
  const editor = createDocxEditor({
    container,
    fonts: [],
    document: typeof input === 'string' ? docx(input) : input,
  });
  editors.push(editor);
  return editor;
}

const start = (first: string, last: string) =>
  `<w:bookmarkStart w:id="7" w:name="Band" w:colFirst="${first}" w:colLast="${last}"/>`;
const end = '<w:bookmarkEnd w:id="7"/>';
const run = (text: string) => `<w:r><w:t>${text}</w:t></w:r>`;
const cell = (text: string) => `<w:tc><w:p>${run(text)}</w:p></w:tc>`;
const grid = '<w:tblGrid>' + '<w:gridCol w:w="1350"/>'.repeat(3) + '</w:tblGrid>';
const go = { type: 'goToBookmark', name: 'band' } as const;

function table(first = '1', last = '1', block = false) {
  return (
    `<w:tbl>${grid}<w:tr><w:tc>` +
    (block ? start(first, last) + '<w:p>' : '<w:p>' + start(first, last)) +
    run('A') +
    '</w:p></w:tc>' +
    cell('B') +
    cell('C') +
    '</w:tr><w:tr>' +
    cell('D') +
    cell('E') +
    '<w:tc><w:p>' +
    run('F') +
    (block ? '</w:p></w:tc>' + end : end + '</w:p></w:tc>') +
    '</w:tr><w:tr>' +
    cell('G') +
    cell('H') +
    cell('I') +
    '</w:tr></w:tbl><w:p/>'
  );
}

for (const [first, last, expected] of [
  ['1', '1', 'B\nE'],
  ['1', '2', 'B\tC\nE\tF'],
  ['0', '1', 'A\tB\nD\tE'],
  ['+01', '01', 'B\nE'],
  ['-0', '-00', 'A\nD'],
  ['2', '1', 'A\tB\tC\nD\tE\tF'],
  ['1', '9', 'A\tB\tC\nD\tE\tF'],
]) {
  test(`go to bookmark in grid columns ${first} through ${last}`, () => {
    const editor = open(table(first, last));
    expect(editor.exec(go).ok).toBe(true);
    expect(editor.surface!.selectedText()).toBe(expected);
  });
}

test('row-level markers, caret membership, and partial formatting keep excluded cells intact', async () => {
  const editor = open(table('1', '1', true));
  const surface = editor.surface!;
  const membership = surface.session.paragraphIds().map((paragraphId) => {
    const at = { paragraphId, offset: 0 };
    surface.setSelection({ anchor: at, head: at });
    return editor.query({ type: 'bookmarks' })[0]?.atSelection;
  });
  expect(membership.slice(0, 9)).toEqual([
    false,
    true,
    false,
    false,
    true,
    false,
    false,
    false,
    false,
  ]);
  expect(editor.exec(go).ok).toBe(true);
  expect(surface.selectedText()).toBe('B\nE');
  expect(editor.exec({ type: 'toggleMark', mark: 'bold' }).ok).toBe(true);
  const bold = async () => {
    const xml = strFromU8(unzipSync(new Uint8Array(await editor.save()))['word/document.xml']!);
    return [...xml.matchAll(/<w:tc>([\s\S]*?)<\/w:tc>/g)]
      .filter((match) => /<w:b[ />]/.test(match[1]!))
      .map((match) => match[1]!.match(/<w:t[^>]*>([A-I])<\/w:t>/)?.[1]);
  };
  expect(await bold()).toEqual(['B', 'E']);
  expect(editor.exec({ type: 'undo' }).ok).toBe(true);
  expect(await bold()).toEqual([]);
  expect(editor.exec({ type: 'redo' }).ok).toBe(true);
  expect(await bold()).toEqual(['B', 'E']);
  const reopened = open(new Uint8Array(await editor.save()));
  expect(reopened.exec(go).ok).toBe(true);
  expect(reopened.surface!.selectedText()).toBe('B\nE');
});

test('typing replaces the first included cell only and the bookmark survives', async () => {
  const editor = open(table());
  expect(editor.exec(go).ok).toBe(true);
  expect(editor.exec({ type: 'insertText', text: 'New' }).ok).toBe(true);
  const reopened = open(new Uint8Array(await editor.save()));
  expect(reopened.surface!.session.bodyText().trim()).toBe('A\nNew\nC\nD\nE\nF\nG\nH\nI');
  expect(reopened.exec(go).ok).toBe(true);
  expect(reopened.surface!.selectedText()).toBe('New\nE');
});

test('a range cannot expand across a merged cell outside its columns', () => {
  const xml = table()
    .replace('<w:tc><w:p>', '<w:tc><w:tcPr><w:gridSpan w:val="2"/></w:tcPr><w:p>')
    .replace(cell('B'), '');
  const editor = open('<w:p>' + run('Safe') + '</w:p>' + xml);
  const before = editor.surface!.state().selection;
  expect(editor.exec(go)).toMatchObject({ ok: false, code: 'unsupported' });
  expect(editor.surface!.state().selection).toEqual(before);
});

test('column limits outside a table do not change an ordinary selection', () => {
  const editor = open('<w:p>' + run('A') + start('1', '1') + run('B') + end + run('C') + '</w:p>');
  expect(editor.exec(go).ok).toBe(true);
  expect(editor.surface!.selectedText()).toBe('B');
});

test('resolves the saved grid columns again after a column insert and delete', async () => {
  const editor = open(table());
  const surface = editor.surface!;
  const at = { paragraphId: surface.session.paragraphIds()[1]!, offset: 0 };
  surface.setSelection({ anchor: at, head: at });
  expect(editor.exec({ type: 'insertColumn', where: 'right' }).ok).toBe(true);
  expect(editor.exec(go).ok).toBe(true);
  expect(surface.selectedText()).toBe('B\nE');
  const added = { paragraphId: surface.session.paragraphIds()[2]!, offset: 0 };
  surface.setSelection({ anchor: added, head: added });
  expect(editor.exec({ type: 'deleteColumn' }).ok).toBe(true);
  const reopened = open(new Uint8Array(await editor.save()));
  expect(reopened.exec(go).ok).toBe(true);
  expect(reopened.surface!.selectedText()).toBe('B\nE');
});

test('goes to complete vertical merges and cells that start with a nested table', () => {
  const merged = table()
    .replace(
      cell('B'),
      '<w:tc><w:tcPr><w:vMerge w:val="restart"/></w:tcPr><w:p>' + run('B') + '</w:p></w:tc>'
    )
    .replace(cell('E'), '<w:tc><w:tcPr><w:vMerge/></w:tcPr><w:p/></w:tc>');
  const nested = table().replace(
    cell('B'),
    '<w:tc><w:tbl><w:tr>' + cell('Nested') + '</w:tr></w:tbl><w:p>' + run('B') + '</w:p></w:tc>'
  );
  for (const xml of [merged, nested]) {
    const editor = open(xml);
    expect(editor.exec(go).ok).toBe(true);
    expect(editor.surface!.state().cellSelection?.cellIds).toHaveLength(2);
    expect(editor.surface!.selectedText()).toContain('B');
    expect(editor.surface!.selectedText()).not.toContain('C');
  }
});

test('refuses to widen a cell selection or silently change its grid columns', async () => {
  const editor = open(table());
  const surface = editor.surface!;
  const original = surface.session.bodyText();
  expect(editor.exec(go).ok).toBe(true);
  for (const name of ['Band', 'Other'])
    expect(editor.exec({ type: 'insertBookmark', name })).toMatchObject({
      ok: false,
      code: 'unsupported',
    });
  for (const [index, command] of [
    [1, { type: 'insertColumn', where: 'left' }],
    [1, { type: 'moveColumn', direction: 'right' }],
    [3, { type: 'deleteCells', shift: 'left' }],
    [6, { type: 'splitCell', rows: 1, cols: 2 }],
    [1, { type: 'deleteColumn' }],
    [2, { type: 'deleteColumn' }],
  ] as const) {
    const at = { paragraphId: surface.session.paragraphIds()[index]!, offset: 0 };
    surface.setSelection({ anchor: at, head: at });
    expect(editor.exec(command).ok).toBe(false);
    expect(surface.session.bodyText()).toBe(original);
  }
  expect(editor.exec({ type: 'undo' }).ok).toBe(false);
  const reopened = open(new Uint8Array(await editor.save()));
  expect(reopened.exec(go).ok).toBe(true);
  expect(reopened.surface!.selectedText()).toBe('B\nE');
});

test('a shift past the bookmark and both markers stays available', async () => {
  const editor = open(table());
  const surface = editor.surface!;
  const at = { paragraphId: surface.session.paragraphIds()[2]!, offset: 0 };
  surface.setSelection({ anchor: at, head: at });
  expect(editor.exec({ type: 'deleteCells', shift: 'left' }).ok).toBe(true);
  expect(surface.session.bodyText().trim()).toBe('A\nB\nD\nE\nF\nG\nH\nI');
  const reopened = open(new Uint8Array(await editor.save()));
  expect(reopened.exec(go).ok).toBe(true);
  expect(reopened.surface!.selectedText()).toBe('B\nE');
});

test('selects bookmarked cells past the initial opening pages', () => {
  const scroller = document.createElement('div');
  scroller.className = 'docx-editor__scroll-container';
  const host = scroller.appendChild(document.createElement('div'));
  const bytes = docx(paragraph('before').repeat(120) + table() + paragraph('after').repeat(100));
  const result = mountPaginatedSurface(host, bytes, {
    progressiveOpen: true,
  } as Parameters<typeof mountPaginatedSurface>[2]);
  if (!result.ok) throw new Error(result.reason);
  const { surface } = result;
  try {
    expect(progressiveOpenPending(surface)).toBe(true);
    expect(surface.bookmarkEditing.goTo('Band')).toBe(true);
    expect(surface.selectedText()).toBe('B\nE');
    completeProgressiveOpen(surface);
    expect(surface.selectedText()).toBe('B\nE');
  } finally {
    surface.destroy();
  }
});

const customXml = (content: string) => `<w:customXml w:element="entry">${content}</w:customXml>`;
const control = (content: string) => `<w:sdt><w:sdtContent>${content}</w:sdtContent></w:sdt>`;

test('column bookmarks select and format only the enclosed cells across row and cell controls', async () => {
  const enclosed = table('1', '1', true)
    .replace(cell('B'), control(customXml(cell('B'))))
    .replace(cell('E'), customXml(control(cell('E'))))
    .replace(/<w:tr>.*?<\/w:tr>/g, (row) => customXml(control(row)));
  const editor = open(enclosed);
  const surface = editor.surface!;
  const membership = surface.session.paragraphIds().flatMap((paragraphId, i) => {
    const point = { paragraphId, offset: 0 };
    surface.setSelection({ anchor: point, head: point });
    return editor.query({ type: 'bookmarks' })[0]?.atSelection ? [i] : [];
  });
  expect(membership).toEqual([1, 4]);
  expect(editor.exec(go).ok).toBe(true);
  expect(surface.selectedText()).toBe('B\nE');
  expect(editor.exec({ type: 'toggleMark', mark: 'bold' }).ok).toBe(true);
  const saved = new Uint8Array(await editor.save());
  const xml = strFromU8(unzipSync(saved)['word/document.xml']!);
  const formatted = [...xml.matchAll(/<w:tc>(.*?)<\/w:tc>/gs)]
    .filter((m) => /<w:b[ />]/.test(m[1]!))
    .map((m) => m[1]!.match(/<w:t[^>]*>([A-I])<\/w:t>/)?.[1]);
  expect(formatted).toEqual(['B', 'E']);
  expect(xml.match(/<w:customXml\b/g)).toHaveLength(5);
  expect(xml.match(/<w:sdt>/g)).toHaveLength(5);
  const copy = open(saved);
  expect(copy.exec(go).ok).toBe(true);
  expect(copy.surface!.selectedText()).toBe('B\nE');
  expect(copy.exec({ type: 'insertText', text: 'May' }).ok).toBe(true);
  expect(copy.surface!.session.bodyText().trim()).toBe('A\nMay\nC\nD\nE\nF\nG\nH\nI');
});

test('a bookmark uses the inferred width when a row skips a column without a table grid', () => {
  const first = '<w:tr>' + start('1', '1') + cell('A') + cell('B') + cell('C') + '</w:tr>';
  const last =
    '<w:tr><w:trPr><w:gridBefore w:val="1"/></w:trPr>' + cell('D') + cell('E') + end + '</w:tr>';
  for (const rows of [first + last, customXml(first) + control(last)]) {
    const editor = open('<w:tbl>' + rows + '</w:tbl><w:p/>');
    expect(editor.exec(go).ok).toBe(true);
    expect(editor.surface!.selectedText()).toBe('B\nD');
  }
});

test('a partial vertical merge is outside a column bookmark at either end', () => {
  const merged = (text: string, value: string) =>
    cell(text).replace('<w:tc>', '<w:tc><w:tcPr><w:vMerge w:val="' + value + '"/></w:tcPr>');
  const rows = [
    cell('A') + merged('B', 'restart') + cell('C'),
    cell('D') + merged('E', 'continue') + cell('F'),
  ];
  for (const index of [0, 1]) {
    const body = rows
      .map((row, i) =>
        customXml('<w:tr>' + (i === index ? start('1', '1') + row + end : row) + '</w:tr>')
      )
      .join('');
    const editor = open('<w:tbl>' + grid + body + '</w:tbl><w:p/>');
    const surface = editor.surface!;
    const point = { paragraphId: surface.session.paragraphIds()[1 + 3 * index]!, offset: 0 };
    surface.setSelection({ anchor: point, head: point });
    expect(editor.query({ type: 'bookmarks' })[0]?.atSelection).toBe(false);
    expect(editor.exec(go).ok).toBe(false);
  }
});

test('a range cannot skip a row or cell outside the content of a control', () => {
  const extra = (body: string) => `<x:extra xmlns:x="urn:extra">${body}</x:extra>`;
  for (const body of [
    table().replace(cell('B'), control(cell('B')).replace('<w:sdt>', '<w:sdt>' + extra(cell('X')))),
    table().replace(/<w:tr>.*?<\/w:tr>/, (row) =>
      control(row).replace('<w:sdt>', '<w:sdt>' + extra('<w:tr>' + cell('X') + '</w:tr>'))
    ),
  ]) {
    const editor = open(body);
    expect(editor.exec(go).ok).toBe(false);
    expect(editor.surface!.selectedText()).toBe('');
  }
});
