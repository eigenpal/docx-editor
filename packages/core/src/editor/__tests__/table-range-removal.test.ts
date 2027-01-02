import { GlobalRegistrator } from '@happy-dom/global-registrator';
if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();

import { afterEach, expect, test } from 'bun:test';
import { strFromU8, unzipSync } from 'fflate';
import { createDocxEditor, type DocxEditorInstance } from '../docx-editor.ts';
import { docx, selectCellRectangle } from './paginated-surface-fixtures.ts';
import { stubReviewModule } from './review-test-module.ts';

const editors: DocxEditorInstance[] = [];
afterEach(() => {
  for (const editor of editors.splice(0)) editor.destroy();
});

const limits = 'w:colFirst="1" w:colLast="1"';
const start = `<w:bookmarkStart w:id="7" w:name="Season" ${limits}/>`;
const end = '<w:bookmarkEnd w:id="7"/>';
const grant = `<w:permStart w:id="a" w:edGrp="everyone" ${limits}/>`;
const close = '<w:permEnd w:id="a"/>';
const go = { type: 'goToBookmark', name: 'Season' } as const;
const remove = { type: 'deleteRow' } as const;
// w:tblPr (CT_TblPr, §17.4.59) precedes w:tblGrid (CT_TblGrid, §17.4.48).
const grid = '<w:tblPr/><w:tblGrid>' + '<w:gridCol w:w="1700"/>'.repeat(3) + '</w:tblGrid>';
const run = (text: string) => `<w:r><w:t>${text}</w:t></w:r>`;
const cell = (text: string) =>
  `<w:tc><w:p><w:pPr><w:spacing w:after="120"/></w:pPr>${text}</w:p></w:tc>`;
const row = (a: string, b: string, c: string) => `<w:tr>${cell(a)}${cell(b)}${cell(c)}</w:tr>`;
const second = row(run('D'), run('E'), run('F'));
function table(first = start, last = end) {
  return (
    `<w:tbl>${grid}` +
    row(first + run('A'), run('B'), run('C')) +
    second +
    row(run('G'), run('H'), run('I') + last) +
    '</w:tbl><w:p/>'
  );
}

function open(input: string | Uint8Array, at = 0, suggest = false) {
  const editor = createDocxEditor({
    container: document.createElement('div'),
    fonts: [],
    document: typeof input === 'string' ? docx(input) : input,
    ...(suggest
      ? { modules: [stubReviewModule()], mode: 'suggesting' as const, author: 'Editor' }
      : {}),
  });
  editors.push(editor);
  const surface = editor.surface!;
  const point = { paragraphId: surface.session.paragraphIds()[at]!, offset: 0 };
  surface.setSelection({ anchor: point, head: point });
  return editor;
}

const saved = async (editor: DocxEditorInstance) => new Uint8Array(await editor.save());
const xml = (bytes: Uint8Array) => strFromU8(unzipSync(bytes)['word/document.xml']!);

for (const [at, text] of [
  [0, 'E\nH'],
  [3, 'B\nH'],
  [6, 'B\nE'],
] as const) {
  test(`keeps only the surviving bookmarked cells after deleting row ${at / 3 + 1}`, async () => {
    const editor = open(table(), at);
    expect(editor.can(remove).ok).toBe(true);
    expect(editor.exec(remove).ok).toBe(true);
    expect(editor.exec(go).ok).toBe(true);
    expect(editor.surface!.selectedText()).toBe(text);
    expect(editor.exec({ type: 'undo' }).ok).toBe(true);
    expect(editor.exec(go).ok).toBe(true);
    expect(editor.surface!.selectedText()).toBe('B\nE\nH');
    expect(editor.exec({ type: 'redo' }).ok).toBe(true);
    const bytes = await saved(editor);
    const body = xml(bytes);
    expect(body.match(/<w:bookmarkStart\b/g)).toHaveLength(1);
    expect(body.match(/<w:bookmarkEnd\b/g)).toHaveLength(1);
    expect(body).toContain('w:colLast="1"');
    expect(body).not.toMatch(/<w:bookmarkStart\b[^>]*\/><w:pPr>/);
    const reopened = open(bytes);
    expect(reopened.exec(go).ok).toBe(true);
    expect(reopened.surface!.selectedText()).toBe(text);
  });
}

test('removing the whole range removes both markers, never a point in another row', async () => {
  for (const [a, b] of [
    [start, end],
    [grant, close],
  ] as const) {
    const editor = open(table(a + b, ''));
    expect(editor.exec(remove).ok).toBe(true);
    expect(xml(await saved(editor))).not.toMatch(/<w:(bookmark|perm)(Start|End)/);
    expect(editor.exec({ type: 'undo' }).ok).toBe(true);
    expect(xml(await saved(editor))).toContain(b);
  }
});

test('keeps overlapping bookmark markers in source order when the ends converge on one row', async () => {
  const inner = start.replace('Season', 'Other').replace('id="7"', 'id="8"');
  const stop = end.replace('id="7"', 'id="8"');
  const editor = open(table(start + inner, stop + end).replace(second, ''));
  expect(editor.exec(remove).ok).toBe(true);
  const bytes = await saved(editor);
  const body = xml(bytes);
  expect(body.indexOf('name="Season"')).toBeLessThan(body.indexOf('name="Other"'));
  const reopened = open(bytes);
  for (const name of ['Season', 'Other']) {
    expect(reopened.exec({ ...go, name }).ok).toBe(true);
    expect(reopened.surface!.selectedText()).toBe('H');
  }
});

test('refuses to tear a permission or an ordinary bookmark across a deletion', async () => {
  for (const [a, b] of [
    [grant, close],
    [grant.replace(limits, ''), close],
    [start.replace(limits, ''), end],
  ] as const) {
    for (const [at, command] of [
      [0, remove],
      [6, remove],
      [0, { type: 'deleteColumn' }],
      [2, { type: 'deleteColumn' }],
      [0, { type: 'deleteCells', shift: 'left' }],
    ] as const) {
      const editor = open(table(a, b), at);
      const before = xml(await saved(editor));
      expect(editor.can(command).ok).toBe(false);
      expect(editor.exec(command).ok).toBe(false);
      expect(xml(await saved(editor))).toBe(before);
      expect(editor.snapshot().canUndo).toBe(false);
    }
  }
});

test('a dormant column permission cannot transfer to a different cell', async () => {
  for (const command of [
    { type: 'insertColumn', where: 'left' },
    { type: 'deleteColumn' },
    { type: 'splitCell', rows: 1, cols: 2 },
    { type: 'moveColumn', direction: 'right' },
    { type: 'deleteCells', shift: 'left' },
  ] as const) {
    const editor = open(table(grant, close), 4);
    const before = xml(await saved(editor));
    expect(editor.can(command).ok).toBe(false);
    expect(editor.exec(command).ok).toBe(false);
    expect(xml(await saved(editor))).toBe(before);
  }
});

test('a column beyond the grant stays editable if both markers survive', async () => {
  const editor = open(table(grant, close), 1);
  expect(editor.exec({ type: 'insertColumn', where: 'right' }).ok).toBe(true);
  const reopened = open(await saved(editor), 2);
  expect(reopened.exec({ type: 'deleteColumn' }).ok).toBe(true);
  expect(xml(await saved(reopened))).toContain(limits);
});

test('a suggested deletion cannot leave a bookmark or permission with only one end', async () => {
  for (const input of [table(), table(grant, close)]) {
    const editor = open(input, 0, true);
    const before = xml(await saved(editor));
    expect(editor.can(remove).ok).toBe(false);
    expect(editor.exec(remove).ok).toBe(false);
    expect(xml(await saved(editor))).toBe(before);
  }
});

test('deleting both markers outside the saved columns cannot erase a surviving range', async () => {
  for (const [a, b] of [
    [start, end],
    [grant, close],
    [grant.replace(limits, ''), close],
    [start.replace(limits, ''), end],
  ] as const) {
    const input = table('', b).replace(run('C'), a + run('C'));
    const editor = open(input, 2);
    const command = { type: 'deleteColumn' } as const;
    const before = xml(await saved(editor));
    expect(editor.can(command).ok).toBe(false);
    expect(editor.exec(command).ok).toBe(false);
    expect(xml(await saved(editor))).toBe(before);
  }
});

test('refuses to relocate an ambiguous bookmark or move a marker outside its wrapper', async () => {
  for (const a of [
    start.replace('w:name=', 'w:displacedByCustomXml="next" w:name='),
    start.replace(limits, 'w:colFirst="1" w:colLast="6"'),
    start + start,
    '<w:customXml w:element="item">' + start + '</w:customXml>',
    '<w:sdt><w:sdtContent>' + start + '</w:sdtContent></w:sdt>',
  ]) {
    const editor = open(table(a, end));
    const before = xml(await saved(editor));
    expect(editor.can(remove).ok).toBe(false);
    expect(editor.exec(remove).ok).toBe(false);
    expect(xml(await saved(editor))).toBe(before);
  }
});

test('a permission does not prevent deleting cells in another row', async () => {
  const input = table(grant, '').replace(run('F'), run('F') + close);
  const editor = open(input, 6);
  const shift = { type: 'deleteCells', shift: 'left' } as const;
  expect(editor.can(shift).ok).toBe(true);
  expect(editor.exec(shift).ok).toBe(true);
  const body = xml(await saved(editor));
  expect(body).toContain(limits);
  expect(body).not.toContain('>G<');
});

test('moving an edge row cannot change which cells the range includes', async () => {
  for (const input of [table(), table(grant, close)]) {
    const editor = open(input, 3);
    const move = { type: 'moveRow', direction: 'up' } as const;
    const before = xml(await saved(editor));
    expect(editor.can(move).ok).toBe(false);
    expect(editor.exec(move).ok).toBe(false);
    expect(xml(await saved(editor))).toBe(before);
  }
});

test('shifting cells up cannot move a permission from another column into the row above', async () => {
  for (const [first, last] of [
    [grant, close],
    [grant.replace('w:edGrp="everyone"', 'w:ed="Editor"'), close],
    [grant.replace(limits, ''), close],
    [start, end],
  ] as const) {
    for (const [from, to, at] of [
      ['D', 'I', 0],
      ['D', 'G', 0],
      ['C', 'G', 0],
      ['F', 'I', 2],
    ] as const) {
      const input = table('', '')
        .replace(run(from), first + run(from))
        .replace(run(to), run(to) + last);
      const editor = open(input, at);
      const shift = { type: 'deleteCells', shift: 'up' } as const;
      const before = xml(await saved(editor));
      expect(editor.can(shift).ok).toBe(false);
      expect(editor.exec(shift).ok).toBe(false);
      expect(xml(await saved(editor))).toBe(before);
      expect(editor.snapshot().canUndo).toBe(false);
    }
  }
});

test('moving an outer row cannot split the range across two tables', async () => {
  for (const input of [table(), table(grant, close)]) {
    const editor = open(input, 6);
    const move = { type: 'moveRow', direction: 'down' } as const;
    const before = xml(await saved(editor));
    expect(editor.can(move).ok).toBe(false);
    expect(editor.exec(move).ok).toBe(false);
    expect(xml(await saved(editor))).toBe(before);
  }
});

test('row and column moves respect both inline and between-cell range markers', async () => {
  for (const [first, last] of [
    [grant.replace(limits, ''), close],
    [start.replace(limits, ''), end],
  ] as const) {
    const plain = table('', '');
    const column = { type: 'moveColumn', direction: 'right' } as const;
    const atB = plain.replace(run('B'), first + run('B')).replace(run('C'), run('C') + last);
    for (const [input, at, command] of [
      [atB, 0, column],
      [atB, 1, column],
      [plain.replace(cell(run('B')), first + cell(run('B')) + last), 0, column],
      [plain.replace(second, first + second + last), 3, { type: 'moveRow', direction: 'up' }],
      [plain.replace(second, first + second + last), 1, { type: 'deleteCells', shift: 'up' }],
      [
        plain.replace(run('D'), first + run('D')).replace(run('F'), run('F') + last),
        1,
        { type: 'deleteCells', shift: 'up' },
      ],
    ] as const) {
      const editor = open(input, at);
      const before = xml(await saved(editor));
      expect(editor.can(command).ok).toBe(false);
      expect(editor.exec(command).ok).toBe(false);
      expect(xml(await saved(editor))).toBe(before);
    }
  }
});

test('a range entirely inside one cell moves with it', async () => {
  const editor = open(table('', '').replace(run('A'), start.replace(limits, '') + run('A') + end));
  const move = { type: 'moveColumn', direction: 'right' } as const;
  expect(editor.can(move).ok).toBe(true);
  expect(editor.exec(move).ok).toBe(true);
  const reopened = open(await saved(editor));
  expect(reopened.exec(go).ok).toBe(true);
  expect(reopened.surface!.selectedText()).toBe('A');
});

test('a merge cannot bring outside text into a permission or remove a bookmark boundary', async () => {
  const plain = table('', '');
  for (const [input, across] of [
    [plain.replace(second, grant.replace(limits, '') + second + close), false],
    [
      plain
        .replace(run('E'), grant.replace(limits, '') + run('E'))
        .replace(run('I'), run('I') + close),
      false,
    ],
    [table(grant, close), false],
    [table(), true],
    [plain.replace(cell(run('B')), grant.replace(limits, '') + cell(run('B')) + close), true],
  ] as const) {
    const editor = open(input);
    selectCellRectangle(
      editor.surface!,
      { row: 0, column: across ? 0 : 1 },
      { row: across ? 0 : 1, column: 1 }
    );
    const command = { type: 'mergeCells' } as const;
    const before = xml(await saved(editor));
    expect(editor.can(command).ok).toBe(false);
    expect(editor.exec(command).ok).toBe(false);
    expect(xml(await saved(editor))).toBe(before);
  }
});

test('a pending row or cell revision cannot take the surviving bookmark marker', async () => {
  for (const [kind, change] of [
    ['tr', 'ins'],
    ['tr', 'del'],
    ['tc', 'cellIns'],
    ['tc', 'cellDel'],
  ] as const) {
    const openTag = `<w:${kind}>`;
    const mark = `<w:${kind}Pr><w:${change} w:id="14" w:author="Other"/></w:${kind}Pr>`;
    const editor = open(table().replace(second, second.replace(openTag, openTag + mark)));
    const before = xml(await saved(editor));
    expect(editor.can(remove).ok).toBe(false);
    expect(editor.exec(remove).ok).toBe(false);
    expect(xml(await saved(editor))).toBe(before);
  }
});

test('refuses excessive overlapping marker moves before editing the row', async () => {
  const ids = Array.from({ length: 1001 }, (_, i) => i);
  const starts = ids
    .map((i) => `<w:bookmarkStart w:id="${i}" w:name="Range${i}" ${limits}/>`)
    .join('');
  const ends = ids
    .reverse()
    .map((i) => `<w:bookmarkEnd w:id="${i}"/>`)
    .join('');
  const editor = open(table(starts, ends));
  const before = xml(await saved(editor));
  expect(editor.can(remove).ok).toBe(false);
  expect(editor.exec(remove).ok).toBe(false);
  expect(xml(await saved(editor))).toBe(before);
  expect(editor.snapshot().canUndo).toBe(false);
});

test('a shift or merge can pass a complete range that stays in place', async () => {
  for (const [a, b, column] of [
    ['A', 'B', 2],
    ['C', 'D', 1],
  ] as const) {
    for (const action of ['deleteCells', 'mergeCells'] as const) {
      const first = start.replace(limits, '');
      const plain = table('', '')
        .replace(run(a), first + run(a))
        .replace(run(b), run(b) + end);
      const editor = open(plain, column);
      const command =
        action === 'deleteCells'
          ? ({ type: action, shift: 'up' } as const)
          : ({ type: action } as const);
      if (action === 'mergeCells')
        selectCellRectangle(editor.surface!, { row: 0, column }, { row: 1, column });
      expect(editor.can(command).ok).toBe(true);
      expect(editor.exec(command).ok).toBe(true);
      const bytes = await saved(editor);
      const marked = xml(bytes)
        .split(/<w:bookmarkStart\b[^>]*\/>/)[1]!
        .split('<w:bookmarkEnd')[0]!;
      expect(Array.from(marked.matchAll(/<w:t>([^<]*)<\/w:t>/g), (match) => match[1])).toEqual([
        a,
        b,
      ]);
      expect(open(bytes).exec(go).ok).toBe(true);
    }
  }
});

test('selecting a column through enclosed rows does not allow moving its markers into them', async () => {
  for (const middle of [
    `<w:customXml w:element="item">${second}</w:customXml>`,
    `<w:sdt><w:sdtContent>${second}</w:sdtContent></w:sdt>`,
  ]) {
    for (const at of [0, 6]) {
      const editor = open(table().replace(second, middle), at);
      const before = xml(await saved(editor));
      expect(editor.can(remove).ok).toBe(false);
      expect(editor.exec(remove).ok).toBe(false);
      expect(xml(await saved(editor))).toBe(before);
      expect(editor.exec(go).ok).toBe(true);
      expect(editor.surface!.selectedText()).toBe('B\nE\nH');
    }
  }
});
