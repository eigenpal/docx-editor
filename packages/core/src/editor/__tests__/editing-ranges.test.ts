import { afterEach, expect, test } from 'bun:test';
import { strFromU8, unzipSync } from 'fflate';
import { TreeDocumentStore } from '../../store/index.ts';
import { contentControlsIn } from '../../store/package/content-control-nodes.ts';
import { createDocxEditor } from '../docx-editor.ts';
import { docx } from './replace-all-matches-fixture.ts';
import { reviewModule } from '../../../../pro/src/review/review-module.ts';

const editors: ReturnType<typeof createDocxEditor>[] = [];
afterEach(() => {
  for (const editor of editors.splice(0)) editor.destroy();
});

const protection = (extra = '') =>
  `<w:documentProtection w:edit="readOnly" w:enforcement="1" ${extra}/>`;
const everyone = 'w:edGrp="everyone"';
const start = (who = everyone) => `<w:permStart w:id="visitor" ${who}/>`;
const end = '<w:permEnd w:id="visitor"/>';
const run = (text: string) =>
  `<w:r><w:t${text.trim() === text ? '' : ' xml:space="preserve"'}>${text}</w:t></w:r>`;
const p = (inner: string) => `<w:p>${inner}</w:p>`;
const visit = (inner = run('day')) => p(run('On ') + start() + inner + end + run(' only'));
const write = { type: 'insertText', text: 'Mon' } as const;
const bold = { type: 'toggleMark', mark: 'bold' } as const;
const locked = { ok: false, code: 'locked' };
const xml = (saved: ArrayBuffer, part = 'document') =>
  strFromU8(unzipSync(new Uint8Array(saved))[`word/${part}.xml`]!);

function open(body: string, settings = protection(), mode?: 'view' | 'edit' | 'suggesting') {
  const editor = createDocxEditor({
    document: docx(body, settings),
    container: document.createElement('div'),
    author: 'Reader',
    fonts: [],
    modules: [reviewModule()],
    mode,
  });
  editors.push(editor);
  const surface = () => editor.surface!;
  const select = (from: number, to = from, i = 0, j = i) => {
    const ids = surface().session.paragraphIds();
    surface().setSelection({
      anchor: { paragraphId: ids[i]!, offset: from },
      head: { paragraphId: ids[j]!, offset: to },
    });
  };
  return { editor, select, surface, text: () => surface().session.bodyText() };
}

test('replacing all permitted text keeps both boundaries available after save and history', async () => {
  const { editor, select, text } = open(visit());
  expect(editor.snapshot().documentProtection).toMatchObject({ edit: 'readOnly', enforced: true });
  expect(editor.snapshot().editingMode).toBe('editing');
  for (const [from, to] of [
    [2, 3],
    [7, 6],
    [0, 3],
    [4, 8],
  ] as const) {
    select(from, to);
    expect(editor.can(write)).toMatchObject({ ...locked, reason: 'this content is locked' });
    expect(editor.exec(write)).toMatchObject(locked);
  }
  select(6, 3);
  expect(editor.can(write).ok).toBe(true);
  expect(editor.exec(write)).toEqual({ ok: true, changed: true });
  expect(text()).toBe('On Mon only');
  editor.exec({ type: 'undo' });
  expect(text()).toBe('On day only');
  editor.exec({ type: 'redo' });
  const saved = await editor.save();
  expect(xml(saved)).toMatch(/<w:permStart [^>]+\/><w:r><w:t>Mon<\/w:t><\/w:r><w:permEnd /);
  expect(xml(saved, 'settings')).toContain('w:enforcement="1"');
  editor.load(saved);
  select(3);
  expect(editor.exec({ type: 'insertText', text: '[' }).ok).toBe(true);
  select(7);
  expect(editor.exec({ type: 'pasteWithoutFormatting', text: ']' }).ok).toBe(true);
  expect(text()).toBe('On [Mon] only');
  select(3, 8);
  expect(editor.exec({ type: 'deleteText' }).ok).toBe(true);
  expect(text()).toBe('On  only');
  select(3);
  expect(editor.exec(write).ok).toBe(true);
  expect(text()).toBe('On Mon only');
  select(2);
  expect(editor.exec(write)).toMatchObject(locked);
});

test('both displaced markers stay outside the custom XML after replacement', async () => {
  const body = visit('<w:customXml w:element="Day">' + run('day') + '</w:customXml>')
    .replace(start(), start(everyone + ' w:displacedByCustomXml="next"'))
    .replace(end, '<w:permEnd w:id="visitor" w:displacedByCustomXml="prev"/>');
  const { editor, select } = open(body);
  select(3, 6);
  expect(editor.exec(write).ok).toBe(true);
  const content = xml(await editor.save());
  expect(content).toMatch(
    /<w:permStart [^>]*w:displacedByCustomXml="next"[^>]*\/><w:customXml w:element="Day">/
  );
  expect(content).toContain(run('Mon') + '</w:customXml><w:permEnd');
  expect(content).toContain('w:displacedByCustomXml="prev"');
});

test('displaced block markers retain both paragraphs in custom XML across save and reopen', async () => {
  const body =
    p(run('First')) +
    start(everyone + ' w:displacedByCustomXml="next"') +
    '<w:customXml w:element="Days">' +
    p(run('Fri')) +
    p(run('Sat')) +
    '</w:customXml>' +
    '<w:permEnd w:id="visitor" w:displacedByCustomXml="prev"/>' +
    p(run('Last'));
  const { editor, select, text } = open(body);
  select(1, 1, 1, 2);
  expect(editor.exec(write)).toMatchObject(locked);
  for (const i of [0, 3]) {
    select(0, 1, i);
    expect(editor.exec(write)).toMatchObject(locked);
  }
  for (const i of [1, 2]) {
    select(0, 3, i);
    expect(editor.exec(write).ok).toBe(true);
  }
  expect(text()).toBe('First\nMon\nMon\nLast');
  const saved = await editor.save();
  expect(xml(saved)).toMatch(
    /<w:permStart [^>]*w:displacedByCustomXml="next"[^>]*\/><w:customXml w:element="Days">/
  );
  expect(xml(saved)).toMatch(/<\/w:customXml><w:permEnd [^>]*w:displacedByCustomXml="prev"/);
  editor.load(saved);
  expect(text()).toBe('First\nMon\nMon\nLast');
  for (let i = 0; i < 4; i++) {
    select(0, 1, i);
    expect(editor.can(write).ok).toBe(i === 1 || i === 2);
  }
});

test('two disjoint or overlapping grants never authorize one operation across their union', () => {
  const second = start().replace('visitor', 'staff');
  const last = end.replace('visitor', 'staff');
  for (const middle of [end + run('b') + second, second + run('b') + end]) {
    const { editor, select, text } = open(p(start() + run('a') + middle + run('c') + last));
    select(0, 3);
    expect(editor.exec(write)).toMatchObject(locked);
    expect(text()).toBe('abc');
    select(2, 3);
    expect(editor.exec(write).ok).toBe(true);
    expect(text()).toBe('abMon');
  }
});

test('formatting needs a selected range and independent formatting permission', async () => {
  for (const block of [false, true]) {
    const { editor, select } = open(visit(), protection(block ? 'w:formatting="1"' : ''));
    select(0, 4);
    expect(editor.exec(bold)).toMatchObject(locked);
    select(4);
    expect(editor.can(bold)).toMatchObject(locked);
    select(4, 6);
    expect(editor.can(bold).ok).toBe(!block);
    expect(editor.exec(bold).ok).toBe(!block);
    const content = xml(await editor.save());
    expect(/<w:b[\s/>]/.test(content)).toBe(!block);
    select(3, 6);
    expect(editor.exec(write).ok).toBe(true);
  }
});

test('named identities, unsupported groups and incomplete or duplicate markers fail closed', () => {
  const value = run('day');
  for (const inner of [
    ...[
      '',
      'w:ed="Reader"',
      everyone + ' w:ed="Reader"',
      'w:edGrp="editors"',
      'w:edGrp="none"',
      everyone + ' w:colFirst="0"',
      everyone + ' w:colLast="0"',
      everyone + ' w:colFirst="0" w:colLast="1"',
      everyone + ' w:displacedByCustomXml="left"',
    ].map((attr) => start(attr) + value + end),
    start() + value,
    value + end,
    end + value + start(),
    start() + start() + value + end,
    start() + value + end + end,
    start() + value + end.replace('visitor', 'staff'),
  ]) {
    const { editor, select, surface, text } = open(p(inner));
    select(1);
    expect(editor.snapshot().editingMode).toBe('viewing');
    expect(editor.exec(write)).toMatchObject(locked);
    surface().type('X');
    expect(text()).toBe('day');
  }
});

test('viewing, tracking and structural operations remain restricted', () => {
  const { editor, select, text } = open(visit());
  select(4, 6);
  expect(editor.setEditingMode('suggesting')).toMatchObject(locked);
  expect(editor.exec({ type: 'insertBreak', kind: 'line' })).toMatchObject(locked);
  expect(editor.exec({ type: 'insertTable', rows: 1, cols: 1 })).toMatchObject(locked);
  expect(editor.exec({ type: 'paste', text: 'x\ny' })).toMatchObject(locked);
  expect(editor.exec({ type: 'paste', text: 'x', html: '<b>x</b>' })).toMatchObject(locked);
  expect(editor.addComment('note').ok).toBe(false);
  expect(text()).toBe('On day only');
  expect(editor.setEditingMode('viewing').ok).toBe(true);
  expect(editor.exec(write)).toMatchObject(locked);
  expect(editor.setEditingMode('editing').ok).toBe(true);
  for (const session of [
    open(visit(), protection(), 'view'),
    open(visit(), '<w:trackRevisions/>' + protection()),
    open(visit(), protection(), 'suggesting'),
  ]) {
    session.select(3);
    expect(session.editor.exec(write)).toMatchObject(locked);
    expect(session.text()).toBe('On day only');
  }
  editor.load(docx(p(run('Locked')), protection()));
  expect(editor.snapshot().editingMode).toBe('viewing');
  editor.load(docx(visit(), protection()));
  expect(editor.snapshot().editingMode).toBe('editing');
});

test('the store rolls back a legal edit followed by a protected edit or package callback', () => {
  const { surface } = open(visit());
  const store = new TreeDocumentStore(surface().session.currentPackage());
  const paragraphId = surface().session.paragraphIds()[0]!;
  const before = store.part;
  const inside = { op: 'insertText', paragraphId, offset: 4, text: 'Z' } as const;
  expect(
    store.transact((ctx) => {
      expect(ctx.apply(inside)).toBe(true);
      ctx.apply({ ...inside, offset: 1 });
    })
  ).toMatchObject({ ok: false, reason: 'locked' });
  expect(store.part).toBe(before);
  let called = false;
  expect(
    store.transact((ctx) => {
      ctx.apply(inside);
      ctx.applyPackage((pkg) => {
        called = true;
        return pkg;
      });
    })
  ).toMatchObject({ ok: false, reason: 'locked' });
  expect(called).toBe(false);
  expect(store.part).toBe(before);
});

const cell = (text: string, before = '', after = '', props = '') =>
  `<w:tc><w:tcPr>${props}</w:tcPr>${before}${p(run(text))}${after}</w:tc>`;
const row = (cells: string, props = '') => `<w:tr>${props}${cells}</w:tr>`;
const table = (rows: string) =>
  '<w:tbl><w:tblGrid>' + '<w:gridCol w:w="1440"/>'.repeat(3) + '</w:tblGrid>' + rows + '</w:tbl>';
const columns = (from: string, to: string) =>
  start(`${everyone} w:colFirst="${from}" w:colLast="${to}"`);

test('column grants use grid starts and spans, including a skipped first column', async () => {
  const grant = columns('1', '1');
  const body = table(
    row(cell('a', grant) + cell('b') + cell('c')) +
      row(cell('d', '', '', '<w:gridSpan w:val="2"/>') + cell('e')) +
      row(cell('f') + cell('g', '', end), '<w:trPr><w:gridBefore w:val="1"/></w:trPr>') +
      row(cell('h') + cell('i') + cell('j'))
  );
  const { editor, select, text } = open(body);
  for (let i = 0; i < 10; i++) {
    select(0, 1, i);
    const granted = i === 1 || i === 5;
    expect(editor.can(write).ok).toBe(granted);
    expect(editor.exec(write).ok).toBe(granted);
  }
  expect(text()).toBe('a\nMon\nc\nd\ne\nMon\ng\nh\ni\nj\n');
  editor.load(await editor.save());
  select(0, 1, 3);
  expect(editor.exec(write)).toMatchObject(locked);
  select(0, 3, 5);
  expect(editor.exec(bold).ok).toBe(true);
});

function checkColumnGrant(body: string, permitted: boolean) {
  const { editor, select, surface } = open(body);
  select(0);
  const store = new TreeDocumentStore(surface().session.currentPackage());
  const before = store.part;
  const paragraphId = surface().session.paragraphIds()[0]!;
  const result = store.transact((ctx) => {
    ctx.apply({ op: 'insertText', paragraphId, offset: 0, text: 'X' });
  });
  expect(result.ok, body).toBe(permitted);
  if (!permitted) expect(store.part).toBe(before);
  expect(editor.can(write).ok).toBe(permitted);
  expect(editor.exec(write).ok).toBe(permitted);
}

test('column permissions use the same decimal grid values as the displayed cells', () => {
  for (const one of ['1', '+1', ' 1 ', '0000001', ' +0000001 ']) {
    const skip = `<w:trPr><w:gridBefore w:val="${one}"/></w:trPr>`;
    for (const n of ['0', '1']) {
      checkColumnGrant(table(row(cell('a', columns(n, n), end), skip)), n === '1');
    }
    const span = `<w:gridSpan w:val="${one.replace('1', '2')}"/>`;
    for (const n of ['0', '1']) {
      checkColumnGrant(table(row(cell('a', columns('0', n), end, span))), n === '1');
    }
  }
});

test('column permissions refuse unclear or oversized grid properties', () => {
  const grant = columns('0', '0');
  for (const value of ['x', '', '1.2', '-1', '1025', '00000001', '99999999999999999999999']) {
    const skip = `<w:trPr><w:gridBefore w:val="${value}"/></w:trPr>`;
    checkColumnGrant(table(row(cell('a', grant, end), skip)), false);
    checkColumnGrant(table(row(cell('a', grant, end, `<w:gridSpan w:val="${value}"/>`))), false);
  }
  // A span beyond the table reader's digit limit cannot authorize even a full-width selection.
  checkColumnGrant(
    table(row(cell('a', columns('0', '1'), end, '<w:gridSpan w:val="00000002"/>'))),
    false
  );
  for (const props of [
    '<w:gridBefore/>',
    '<w:gridBefore w:val="0"/><w:gridBefore w:val="1"/>',
    '<w:gridAfter w:val="bad"/>',
  ]) {
    checkColumnGrant(table(row(cell('a', grant, end), '<w:trPr>' + props + '</w:trPr>')), false);
  }
  for (const props of [
    '<w:gridSpan/>',
    '<w:gridSpan w:val="0"/>',
    '<w:gridSpan w:val="1"/><w:gridSpan w:val="2"/>',
    '<w:vMerge w:val="invalid"/>',
    '<w:vMerge w:val="restart"/><w:vMerge/>',
  ]) {
    checkColumnGrant(table(row(cell('a', grant, end, props))), false);
  }
  checkColumnGrant(
    table(row(cell('a', columns('4', '4'), end), '<w:trPr><w:gridBefore w:val="4"/></w:trPr>')),
    false
  );
});

test('a vertical merge must stay inside the permitted rows', () => {
  const body = table(
    row(
      cell('a', columns('0', '1'), '', '<w:vMerge w:val="restart"/>') +
        cell('b') +
        cell('c', '', end)
    ) + row(cell('', '', '', '<w:vMerge/>') + cell('d') + cell('e'))
  );
  const { editor, select } = open(body);
  select(0, 1);
  expect(editor.exec(write)).toMatchObject(locked);
  select(0, 1, 1);
  expect(editor.exec(write).ok).toBe(true);
});

test('padded permission indices still select only the middle column', () => {
  const grant = columns('00000001', ' +000000001 ');
  const { editor, select } = open(table(row(cell('a', grant) + cell('b') + cell('c', '', end))));
  for (const column of [0, 1, 2]) {
    select(0, 1, column);
    expect(editor.can(write).ok).toBe(column === 1);
    expect(editor.exec(write).ok).toBe(column === 1);
  }
});

test('invalid table limits never widen the grant', () => {
  for (const [first, last] of [
    ['-1', '1'],
    ['1', '0'],
    ['1', '3'],
    ['1.5', '2'],
    ['1\u00a0', '2'],
    ['0', '9007199254740993'],
  ] as const) {
    const { editor, select } = open(
      table(row(cell('a', columns(first, last)) + cell('b') + cell('c', '', end)))
    );
    select(0, 1, 1);
    expect(editor.exec(write)).toMatchObject(locked);
  }
});

test('the store refuses a field, an unknown wrapper, a control or a tracked insertion', () => {
  for (const inner of [
    '<w:fldSimple w:instr="PAGE">' + run('day') + '</w:fldSimple>',
    '<w:unknown>' + run('day') + '</w:unknown>',
    '<w:sdt><w:sdtPr/><w:sdtContent>' + run('day') + '</w:sdtContent></w:sdt>',
    '<w:ins w:id="1" w:author="Reader">' + run('day') + '</w:ins>',
  ]) {
    const { editor, select, surface } = open(visit(inner));
    expect(editor.snapshot().editingMode).toBe('viewing');
    select(3);
    expect(editor.exec(write)).toMatchObject(locked);
    const store = new TreeDocumentStore(surface().session.currentPackage());
    const paragraphId = surface().session.paragraphIds()[0]!;
    expect(
      store.transact((ctx) => {
        ctx.apply({ op: 'insertText', paragraphId, offset: 3, text: 'X' });
      })
    ).toMatchObject({ ok: false, reason: 'locked' });
  }
});

test('a host request for suggestions cannot become untracked typing on a second load', () => {
  const { editor, select, text } = open(visit(), protection(), 'suggesting');
  for (const body of [visit(), p(run('Locked')), visit()]) {
    expect(editor.snapshot().editingMode).toBe('viewing');
    editor.load(docx(body, protection()));
    expect(editor.snapshot().editingMode).toBe('viewing');
    select(3);
    expect(editor.can(write)).toMatchObject(locked);
    expect(editor.exec(write)).toMatchObject(locked);
  }
  expect(text()).toBe('On day only');
  editor.load(docx(visit(), ''));
  expect(editor.snapshot().editingMode).toBe('suggesting');
  expect(editor.setEditingMode('editing').ok).toBe(true);
  editor.load(docx(visit(), protection()));
  select(3, 6);
  expect(editor.exec(write).ok).toBe(true);
  expect(text()).toBe('On Mon only');
});

test('a replacement stays in the second of two touching grants', async () => {
  const second = start().replace('visitor', 'staff');
  const last = end.replace('visitor', 'staff');
  for (const suffix of ['', 'z']) {
    const body = p(start() + run('a') + end + second + run('b' + suffix) + last);
    const { editor, select, text } = open(body);
    select(1, 2);
    expect(editor.exec(write).ok).toBe(true);
    expect(text()).toBe('aMon' + suffix);
    const saved = await editor.save();
    const document = xml(saved);
    expect(document).toContain(run('a') + end + '<w:permStart ');
    expect(document.slice(document.indexOf(end) + end.length)).toContain('Mon');
    editor.load(saved);
    select(1, 4);
    expect(editor.exec(write).ok).toBe(true);
    expect(text()).toBe('aMon' + suffix);
  }
});

test('paragraph and run property revisions keep the text protected', () => {
  const attr = 'w:id="7" w:author="Reader"';
  const revision = '<w:rPrChange ' + attr + '><w:rPr/></w:rPrChange>';
  for (const body of [
    visit('<w:r><w:rPr><w:b/>' + revision + '</w:rPr><w:t>day</w:t></w:r>'),
    ...[
      '<w:pPrChange ' + attr + '><w:pPr/></w:pPrChange>',
      '<w:rPr>' + revision + '</w:rPr>',
      '<w:rPr><w:ins ' + attr + '/></w:rPr>',
      '<w:rPr><w:del ' + attr + '/></w:rPr>',
      '<w:numPr><w:ins ' + attr + '/></w:numPr>',
    ].map((props) => visit().replace('<w:p>', '<w:p><w:pPr>' + props + '</w:pPr>')),
  ]) {
    const { editor, select } = open(body);
    expect(editor.snapshot().editingMode).toBe('viewing');
    select(3, 6);
    expect(editor.exec(write)).toMatchObject(locked);
  }
});

test('overlapping grants on unsupported text do not lock the next paragraph', () => {
  const ids = Array.from({ length: 150 }, (_, i) => String(i));
  const links = p('<w:hyperlink w:anchor="gate">' + run('Visit') + '</w:hyperlink>').repeat(
    ids.length
  );
  const body =
    ids.map((id) => start().replace('visitor', id)).join('') +
    links +
    ids
      .reverse()
      .map((id) => end.replace('visitor', id))
      .join('') +
    visit();
  const { editor, select, text } = open(body);
  expect(editor.snapshot().editingMode).toBe('editing');
  select(0, 5);
  expect(editor.exec(write)).toMatchObject(locked);
  select(3, 6, ids.length);
  expect(editor.exec(write).ok).toBe(true);
  expect(text().endsWith('On Mon only')).toBe(true);
});

test('a replacement after an overlap stays outside the grant that just ended', async () => {
  const second = start().replace('visitor', 'staff');
  const last = end.replace('visitor', 'staff');
  const { editor, select, text } = open(
    p(start() + run('a') + second + run('b') + end + run('c') + last)
  );
  select(2, 3);
  expect(editor.exec(write).ok).toBe(true);
  expect(text()).toBe('abMon');
  const content = xml(await editor.save());
  expect(content).toContain(end + run('Mon') + last);
  expect(editor.exec({ type: 'undo' }).ok).toBe(true);
  expect(text()).toBe('abc');
  expect(editor.exec({ type: 'redo' }).ok).toBe(true);
  expect(xml(await editor.save())).toBe(content);
});

test('a reader can keep suggesting or viewing across protected loads', () => {
  const { editor, select } = open(visit(), '', 'edit');
  expect(editor.setEditingMode('suggesting').ok).toBe(true);
  for (const body of [p(run('Locked')), visit()]) {
    editor.load(docx(body, protection()));
    expect(editor.snapshot().editingMode).toBe('viewing');
    select(3);
    expect(editor.exec(write)).toMatchObject(locked);
  }
  editor.load(docx(visit(), ''));
  expect(editor.snapshot().editingMode).toBe('suggesting');
  editor.load(docx(visit(), protection()));
  expect(editor.setEditingMode('viewing').ok).toBe(true);
  editor.load(docx(visit(), ''));
  expect(editor.snapshot().editingMode).toBe('viewing');
});

test('overlapping column grants cannot hide a later eligible cell', () => {
  const ids = Array.from({ length: 150 }, (_, i) => String(i));
  const openings = ids.map((id) => columns('1', '1').replace('visitor', id)).join('');
  const closings = ids
    .reverse()
    .map((id) => end.replace('visitor', id))
    .join('');
  const body = table(
    row('<w:tc>' + openings + p(run('a')).repeat(ids.length) + closings + '</w:tc>' + cell('b')) +
      row(cell('c', columns('0', '0'), end) + cell('d'))
  );
  const { editor, select, text } = open(body);
  expect(editor.snapshot().editingMode).toBe('editing');
  select(0, 1);
  expect(editor.exec(write)).toMatchObject(locked);
  select(0, 1, ids.length + 1);
  expect(editor.exec(write).ok).toBe(true);
  expect(text().endsWith('b\nMon\nd\n')).toBe(true);
});

test('overlapping grants check the complete merged cell and paragraph position', () => {
  const other = (first: string, last: string) => columns(first, last).replace('visitor', 'other');
  const stop = end.replace('visitor', 'other');
  for (const [first, last, expected] of [
    ['0', '1', true],
    ['0', '0', false],
    ['1', '1', false],
  ] as const) {
    const span = '<w:gridSpan w:val="2"/>';
    const body = table(
      row(
        cell(
          'a',
          columns('2', '2') + other(first, last),
          '',
          span + '<w:vMerge w:val="restart"/>'
        ) + cell('b', '', end)
      ) + row(cell('', '', stop, span + '<w:vMerge/>') + cell('c'))
    );
    const { editor, select } = open(body);
    expect(editor.snapshot().editingMode).toBe('editing');
    select(0, 1);
    expect(editor.can(write).ok).toBe(expected);
    select(0, 1, 1);
    expect(editor.can(write).ok).toBe(true);
    select(0, 1, 3);
    expect(editor.can(write)).toMatchObject(locked);
  }
  for (const [first, last, expected] of [
    ['0', '1', true],
    ['0', '0', false],
    ['1', '1', false],
  ] as const) {
    const body = table(
      row(
        cell('a', columns('2', '2') + other(first, last), stop + end, '<w:gridSpan w:val="2"/>') +
          cell('b')
      )
    );
    const { editor, select } = open(body);
    expect(editor.snapshot().editingMode).toBe(expected ? 'editing' : 'viewing');
    select(0, 1);
    expect(editor.exec(write).ok).toBe(expected);
    select(0, 1, 1);
    expect(editor.exec(write)).toMatchObject(locked);
  }
});

test('deleting before insertion keeps a replacement in its original permission', async () => {
  const opening = start().replace('visitor', 'other');
  const closing = end.replace('visitor', 'other');
  for (const wrapped of [
    '<w:customXml w:element="Day">' + run('bc') + '</w:customXml>',
    run('b') + '<w:bookmarkEnd w:id="7"/>' + run('c'),
  ]) {
    for (const prefix of [start() + run('a') + end + opening, start() + opening + run('a') + end]) {
      const bookmark = wrapped.includes('bookmarkEnd')
        ? '<w:bookmarkStart w:id="7" w:name="Day"/>'
        : '';
      const { editor, select, text } = open(p(bookmark + prefix + wrapped + closing));
      select(1, 3);
      expect(editor.exec(write).ok).toBe(true);
      expect(text()).toBe('aMon');
      const saved = await editor.save();
      const part = xml(saved);
      expect(part.indexOf('Mon')).toBeGreaterThan(part.indexOf(end));
      expect(part.indexOf('Mon')).toBeLessThan(part.indexOf(closing));
      if (wrapped.startsWith('<w:customXml'))
        expect(part).toContain('<w:customXml w:element="Day">' + run('Mon') + '</w:customXml>');
      else expect(part).toContain('<w:bookmarkEnd w:id="7"/>' + run('Mon'));
      editor.load(saved);
      select(1, 4);
      expect(editor.exec(write).ok).toBe(true);
      expect(text()).toBe('aMon');
    }
  }
});

test('an open field in a preceding paragraph owns its result until the field ends', () => {
  const mark = (kind: string) => '<w:r><w:fldChar w:fldCharType="' + kind + '"/></w:r>';
  const content =
    p(mark('begin') + '<w:r><w:instrText>TOC</w:instrText></w:r>' + mark('separate')) +
    visit() +
    p(mark('end'));
  const { editor, select } = open(content);
  expect(editor.snapshot().editingMode).toBe('viewing');
  const separate = visit().replaceAll('visitor', 'outside');
  editor.load(docx(content + separate, protection()));
  expect(editor.snapshot().editingMode).toBe('editing');
  select(3, 6, 1);
  expect(editor.can(write)).toMatchObject(locked);
  expect(editor.exec(write)).toMatchObject(locked);
  select(3, 6, 3);
  expect(editor.exec(write).ok).toBe(true);
});

test('deleting granted text keeps pre-existing empty runs and their session attributes', async () => {
  const empty = '<w:r w:rsidR="00112233"><w:rPr><w:b/></w:rPr></w:r>';
  const last = '<w:r w:rsidR="00112244"><w:rPr><w:i/></w:rPr></w:r>';
  for (const [body, from, to, after] of [
    [p(run('On ') + empty + start() + run('day') + end + last + run(' only')), 4, 5, 'On dy only'],
    [start() + p(empty + run('day') + last) + end, 0, 3, ''],
    [p(empty + start() + run('day') + end + last), 0, 3, ''],
  ] as const) {
    const { editor, select, text } = open(body);
    select(from, to);
    expect(editor.exec({ type: 'deleteText' }).ok).toBe(true);
    expect(text()).toBe(after);
    const saved = await editor.save();
    const part = xml(saved);
    expect(part).toContain(empty);
    expect(part).toContain(last);
    expect(part).not.toContain('<w:r/>');
    expect(editor.exec({ type: 'undo' }).ok).toBe(true);
    expect(editor.exec({ type: 'redo' }).ok).toBe(true);
    expect(xml(await editor.save())).toBe(part);
    editor.load(saved);
    expect(text()).toBe(after);
    expect(xml(await editor.save())).toContain(empty);
  }
});

const wrap = (children: string) => `<w:customXml w:element="item">${children}</w:customXml>`;
const sdt = (children: string, props = '') =>
  `<w:sdt><w:sdtPr>${props}</w:sdtPr><w:sdtContent>${children}</w:sdtContent></w:sdt>`;

test('column permissions follow row and cell controls and keep the original lock scope', async () => {
  const grant = columns('1', '1');
  const body = table(
    sdt(row(cell('a', grant) + cell('b') + cell('c')), '<w:lock w:val="contentLocked"/>') +
      wrap(row(cell('d') + sdt(wrap(cell('e')), '<w:lock w:val="sdtLocked"/>') + cell('f'))) +
      sdt(row(cell('g') + sdt(cell('h'), '<w:lock w:val="sdtContentLocked"/>') + cell('i'))) +
      wrap(
        sdt(row(wrap(cell('j')) + cell('k', '', end), '<w:trPr><w:gridBefore w:val="1"/></w:trPr>'))
      )
  );
  const { editor, select, text } = open(body);
  const original = xml(await editor.save());
  for (let i = 0; i < 11; i++) {
    select(0, 1, i);
    const allowed = i === 4 || i === 9;
    expect(editor.can(write).ok, String(i)).toBe(allowed);
    expect(editor.exec(write).ok, String(i)).toBe(allowed);
  }
  expect(text().trim()).toBe('a\nb\nc\nd\nMon\nf\ng\nh\ni\nMon\nk');
  const saved = await editor.save();
  expect(xml(saved)).toBe(
    original.replace('>e</w:t>', '>Mon</w:t>').replace('>j</w:t>', '>Mon</w:t>')
  );
  expect(editor.exec({ type: 'undo' }).ok).toBe(true);
  expect(text().trim().endsWith('\nj\nk')).toBe(true);
  expect(editor.exec({ type: 'redo' }).ok).toBe(true);
  expect(xml(await editor.save())).toBe(xml(saved));
  editor.load(saved);
  select(0, 1, 1);
  expect(editor.exec(write)).toMatchObject(locked);
  select(0, 3, 4);
  expect(editor.exec(bold).ok).toBe(true);
});

test('column permissions cannot use hidden cells, ambiguous properties, or partial merges', () => {
  const grant = columns('0', '0');
  const single = cell('a', grant, end);
  const other = cell('b');
  const extra = (content: string) => `<x:extra xmlns:x="urn:extra">${content}</x:extra>`;
  for (const body of [
    row(sdt(single).replace('<w:sdt>', '<w:sdt>' + extra(other))),
    sdt(row(single)).replace('<w:sdt>', '<w:sdt>' + extra(row(other))),
    wrap(row(cell('a', grant, end, '<w:gridSpan w:val="2"/>'))),
    sdt(row(cell('a', grant, end, '<w:vMerge w:val="restart"/>'))) +
      wrap(row(cell('', '', '', '<w:vMerge/>'))),
    wrap(row(cell('a', grant, end, extra('<w:gridSpan w:val="2"/>')))),
    sdt(row(single)).replace('<w:sdtContent>', '<w:sdtContent/><w:sdtContent>'),
    row(wrap(single)) + extra(row(other)),
  ])
    checkColumnGrant(table(body), false);
});

test('leading columns inferred for a bookmark cannot supply an editing permission', () => {
  const first = row(cell('a', columns('1', '1')) + cell('b') + cell('c'));
  const last = row(cell('d') + cell('e', '', end), '<w:trPr><w:gridBefore w:val="1"/></w:trPr>');
  for (const rows of [first + last, wrap(first) + sdt(last)]) {
    const { editor, select } = open('<w:tbl>' + rows + '</w:tbl>');
    for (const index of [1, 3]) {
      select(0, 1, index);
      expect(editor.exec(write)).toMatchObject(locked);
    }
  }
});

test('only untyped and rich-text cell controls accept edits in permitted columns', () => {
  const single = cell('a', columns('0', '0'), end);
  for (const props of ['', '<w:richText/>', '<w:temporary w:val="0"/><w:richText/>'])
    checkColumnGrant(table(row(sdt(single, props))), true);
  for (const props of [
    '<w:text/>',
    '<w:richText/><w:text/>',
    '<w:temporary w:val="0"/><w:temporary/>',
  ])
    checkColumnGrant(table(row(sdt(single, props))), false);
});

test('typing inside a permitted cell honors both control boundaries and refuses other owners', async () => {
  const grant = columns('0', '0');
  const body = table(sdt(row(sdt(cell('Apr', grant, end)) + sdt(cell('Jun')))));
  const { editor, select, surface, text } = open(body);
  const store = new TreeDocumentStore(surface().session.currentPackage());
  const original = store.part;
  const paragraphId = surface().session.paragraphIds()[0]!;
  const controls = contentControlsIn(original.root);
  expect(controls).toHaveLength(3);
  const inside = controls[2]!.node.id;
  const refused = store.transact((ctx) => {
    ctx.apply({ op: 'insertText', paragraphId, offset: 1, inside, text: 'X' });
  });
  expect(refused).toMatchObject({ ok: false, reason: 'locked' });
  expect(store.part).toBe(original);
  for (const [offset, expected] of [
    [0, 'MonApr'],
    [1, 'AMonpr'],
    [3, 'AprMon'],
  ] as const) {
    select(offset);
    expect(editor.can(write).ok).toBe(true);
    expect(editor.exec(write)).toMatchObject({ ok: true, changed: true });
    expect(text().trim()).toBe(expected + '\nJun');
    expect(editor.exec({ type: 'undo' }).ok).toBe(true);
    expect(text().trim()).toBe('Apr\nJun');
  }
  expect(editor.exec({ type: 'redo' }).ok).toBe(true);
  editor.load(await editor.save());
  expect(text().trim()).toBe('AprMon\nJun');
  select(0, 0, 1);
  expect(editor.exec(write)).toMatchObject(locked);
});

test('typing at the end of a permitted run stays before the next run in a row or cell control', async () => {
  const grant = columns('0', '0');
  const content = '<w:tc>' + p(grant + run('Apr') + end + run('Jun')) + '</w:tc>';
  for (const body of [sdt(row(content)), row(sdt(content)), sdt(row(sdt(content)))]) {
    const { editor, select, text } = open(table(body));
    select(3);
    expect(editor.can(write).ok).toBe(true);
    expect(editor.exec(write)).toMatchObject({ ok: true, changed: true });
    expect(text().trim()).toBe('AprMonJun');
    const saved = await editor.save();
    const permitted = xml(saved).split('<w:permEnd')[0]!.split('<w:permStart')[1]!;
    expect(permitted).toContain('Mon');
    expect(permitted).not.toContain('Jun');
    editor.load(saved);
    select(6, 7);
    expect(editor.exec(write)).toMatchObject(locked);
    select(6);
    expect(editor.exec(write).ok).toBe(true);
    expect(text().trim()).toBe('AprMonMonJun');
  }
});

test('column permissions require unambiguous row and cell control properties', () => {
  const single = cell('a', columns('0', '0'), end);
  const lock = '<w:lock w:val="contentLocked"/>';
  const branch = (s: string) =>
    '<mc:AlternateContent xmlns:mc="http://schemas.openxmlformats.org/markup-compatibility/2006" ' +
    'xmlns:w14="http://schemas.microsoft.com/office/word/2010/wordml">' +
    '<mc:Choice Requires="w14">' +
    s +
    '</mc:Choice><mc:Fallback>' +
    s +
    '</mc:Fallback></mc:AlternateContent>';
  const bound = '<w:dataBinding w:xpath="/entry"/>';
  const process =
    '<x:wrap xmlns:x="urn:other" xmlns:mc="http://schemas.openxmlformats.org/markup-compatibility/2006" ' +
    'mc:Ignorable="x" mc:ProcessContent="x:wrap">' +
    bound +
    '</x:wrap>';
  for (const properties of [branch(lock), branch(bound), process]) {
    checkColumnGrant(table(sdt(row(single), properties)), false);
    checkColumnGrant(table(row(sdt(single, properties))), false);
  }
  const outer = sdt(row(single)).replace(
    '<w:sdtPr></w:sdtPr>',
    branch('<w:sdtPr>' + lock + '</w:sdtPr>')
  );
  checkColumnGrant(table(outer), false);
});

test('a range cannot override a protected control or include unrelated controls', () => {
  const grant = columns('0', '0');
  const single = cell('a', grant, end);
  for (const props of [
    '<w:lock w:val="contentLocked"/>',
    '<w:lock w:val="sdtContentLocked"/>',
    '<w:lock w:val="unlocked"/><w:lock w:val="contentLocked"/>',
    '<w:showingPlcHdr/>',
    '<w:temporary/>',
    '<w:dataBinding w:xpath="/entry"/>',
  ])
    checkColumnGrant(table(sdt(row(sdt(single)), props)), false);
  checkColumnGrant(sdt(table(row(single))), false);
  checkColumnGrant(table(row('<w:tc>' + sdt(p(grant + run('a') + end)) + '</w:tc>')), false);
  checkColumnGrant(table(sdt(row(cell('a', start(), end)))), false);
  checkColumnGrant(table(sdt(row(cell('a', grant.replace('everyone', 'editors'), end)))), false);
  checkColumnGrant(
    table(sdt(row(cell('a', grant.replace('w:edGrp', 'w:ed="Reader" w:edGrp'), end)))),
    false
  );
  checkColumnGrant(table(sdt(row(cell('a', grant)))), false);
});
