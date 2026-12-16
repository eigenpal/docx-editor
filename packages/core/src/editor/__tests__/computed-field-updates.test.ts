// Field result edits go through the surface so selection, guards, undo, and save
// all see the same changes. ECMA-376 Part 1, fldChar (CT_FldChar §17.16.18),
// fldSimple (CT_SimpleField §17.16.19), and instrText (CT_Text §17.16.23).
import { GlobalRegistrator } from '@happy-dom/global-registrator';
if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();
import { afterEach, expect, test } from 'bun:test';
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate';
import { createDocxEditor, type DocxEditorInstance } from '../docx-editor.ts';
import { docx } from './replace-all-matches-fixture.ts';
const esc = (s: string) =>
  s.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('"', '&quot;');
const run = (s: string) => '<w:r><w:t xml:space="preserve">' + esc(s) + '</w:t></w:r>';
const p = (s: string, props = '') => '<w:p><w:pPr>' + props + '</w:pPr>' + s + '</w:p>';
const simple = (code: string, result = 'stale') =>
  '<w:fldSimple w:instr="' + esc(code) + '">' + run(result) + '</w:fldSimple>';
const marker = (type: string, locked = false) =>
  '<w:r><w:fldChar w:fldCharType="' + type + '"' + (locked ? ' w:fldLock="true"' : '') + '/></w:r>';
const codeRun = (code: string, lang = '') =>
  '<w:r>' +
  (lang ? '<w:rPr><w:lang w:val="' + lang + '"/></w:rPr>' : '') +
  '<w:instrText xml:space="preserve">' +
  esc(code) +
  '</w:instrText></w:r>';
const complex = (instructions: string, result = 'old', locked = false) =>
  marker('begin', locked) + instructions + marker('separate') + run(result) + marker('end');
const mark = (s: string, name = 'Start', id = 1) =>
  '<w:bookmarkStart w:id="' +
  id +
  '" w:name="' +
  name +
  '"/>' +
  run(s) +
  '<w:bookmarkEnd w:id="' +
  id +
  '"/>';
const editors: (() => void)[] = [];
function mount(body: string | Uint8Array, date?: Date) {
  const container = document.createElement('div');
  document.body.appendChild(container);
  const editor = createDocxEditor({
    container,
    document: typeof body === 'string' ? docx(body) : body,
    ...(date ? { fieldDate: date } : {}),
  });
  editors.push(() => {
    editor.destroy();
    container.remove();
  });
  return editor;
}
afterEach(() => {
  for (const clean of editors.splice(0)) clean();
});
const all = { type: 'updateFields', scope: 'document' } as const;
function at(editor: DocxEditorInstance, index: number) {
  const surface = editor.surface!;
  const pos = { paragraphId: surface.session.paragraphIds()[index]!, offset: 0 };
  surface.setSelection({ anchor: pos, head: pos });
}
async function xml(editor: DocxEditorInstance) {
  return strFromU8(unzipSync(new Uint8Array(await editor.save()))['word/document.xml']!);
}
async function results(editor: DocxEditorInstance) {
  const tree = new DOMParser().parseFromString(await xml(editor), 'application/xml');
  return Array.from(tree.getElementsByTagName('w:p'), (para) =>
    Array.from(para.getElementsByTagName('w:t'), (t) => t.textContent).join('')
  );
}
test('chapter resets use outline levels and independent series, including a selection after a heading', async () => {
  const chapter = (n: number) =>
    p(run('Chapter ' + n), n === 1 ? '<w:pStyle w:val="Heading1"/>' : '<w:outlineLvl w:val="0"/>');
  const caption = (code: string) => p(simple('SEQ ' + code));
  const ed = mount(
    chapter(1) +
      caption('Fig \\s 1') +
      caption('Table \\s 1') +
      p(run('Sub'), '<w:pStyle w:val="Heading2"/>') +
      caption('Fig \\s 1') +
      caption('Table \\s 2') +
      chapter(2) +
      caption('Fig \\s 1') +
      caption('Fig \\s 1 \\* Roman') +
      caption('Table \\s 1') +
      caption('Fig \\r 0') +
      caption('Fig \\h') +
      caption('Fig \\c') +
      caption('Fig \\h \\* Arabic')
  );
  at(ed, 8);
  expect(ed.exec({ type: 'updateFields' }).ok).toBe(true);
  expect((await results(ed)).slice(7, 10)).toEqual(['stale', 'II', 'stale']);
  expect(ed.exec(all).ok).toBe(true);
  const want = [
    'Chapter 1',
    '1',
    '1',
    'Sub',
    '2',
    '1',
    'Chapter 2',
    '1',
    'II',
    '1',
    '0',
    '',
    '1',
    '2',
  ];
  expect(await results(ed)).toEqual(want);
  ed.exec({ type: 'undo' });
  expect((await results(ed)).slice(7, 10)).toEqual(['stale', 'II', 'stale']);
  ed.exec({ type: 'redo' });
  expect(await results(mount(new Uint8Array(await ed.save())))).toEqual(want);
});
test('position labels read the instruction language and the physical page', async () => {
  const label = (lang: string, code = 'REF Start \\p') => p(complex(codeRun(code, lang)));
  const ed = mount(
    label('fr-FR') +
      p(mark('Harbor')) +
      label('pl-PL') +
      label('de-DE') +
      p('<w:fldSimple w:instr="REF Start \\p"/>') +
      label('es-ES') +
      p(run('Next'), '<w:pageBreakBefore/>') +
      [
        'fr',
        'pt-BR',
        'zh-TW',
        'ja-JP',
        'cs-CZ',
        'he-IL',
        'hi-IN',
        'ko-KR',
        'nl-NL',
        'tr-TR',
        'uk-UA',
        'zh-Hans-CN',
        'zh-Hant-HK',
        'und',
      ]
        .map((lang) => label(lang, 'PAGEREF Start \\p'))
        .join('')
  );
  expect(ed.exec(all).ok).toBe(true);
  expect(await results(ed)).toEqual([
    'ci-dessous',
    'Harbor',
    'powyżej',
    'oben',
    'above',
    'arriba',
    'Next',
    'à la page 1',
    'na página 1',
    '在第 1 頁',
    '1 ページ',
    'na straně 1',
    'בעמוד 1',
    'पृष्ठ 1 पर',
    '1페이지',
    'op pagina 1',
    '1 sayfasında',
    'на сторінці 1',
    '在第 1 页',
    '在第 1 頁',
    'old',
  ]);
});
function withData(body: string, settings = '', modified = '2025-03-19T13:00:00Z') {
  const files = unzipSync(docx(body, settings));
  const ns = 'http://schemas.openxmlformats.org/officeDocument/2006/';
  const cp = 'http://schemas.openxmlformats.org/package/2006/';
  const vt = ns + 'docPropsVTypes';
  const custom = (name: string, val: string, pid: number) =>
    '<property name="' +
    name +
    '" fmtid="{D5CDD505-2E9C-101B-9397-08002B2CF9AE}" pid="' +
    pid +
    '">' +
    val +
    '</property>';
  for (const [key, rel, type, content] of [
    [
      'core',
      cp + 'relationships/metadata/core-properties',
      'application/vnd.openxmlformats-package.core-properties+xml',
      '<cp:coreProperties xmlns:cp="' +
        cp +
        'metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:dcterms="http://purl.org/dc/terms/"><dc:title>light &amp; air</dc:title><dc:creator>Ann</dc:creator><dc:description>Fine</dc:description><dc:subject>Tide</dc:subject><cp:keywords>sun</cp:keywords><cp:revision>12</cp:revision><cp:lastModifiedBy>Kim</cp:lastModifiedBy><cp:category>Stories</cp:category><dcterms:created>2024-02-29T12:00:00Z</dcterms:created><dcterms:modified>' +
        modified +
        '</dcterms:modified><cp:lastPrinted>2019-08-03T11:00:00Z</cp:lastPrinted></cp:coreProperties>',
    ],
    [
      'app',
      ns + 'relationships/extended-properties',
      'application/vnd.openxmlformats-officedocument.extended-properties+xml',
      '<Properties xmlns="' +
        ns +
        'extended-properties"><Company>Pier</Company><Manager>Sam</Manager><Words>2345</Words><Characters>7642</Characters><CharactersWithSpaces>8822</CharactersWithSpaces><Pages>29</Pages><Lines>33</Lines><Paragraphs>12</Paragraphs><TotalTime>60</TotalTime></Properties>',
    ],
    [
      'custom',
      ns + 'relationships/custom-properties',
      'application/vnd.openxmlformats-officedocument.custom-properties+xml',
      '<Properties xmlns="' +
        ns +
        'custom-properties" xmlns:vt="' +
        vt +
        '">' +
        custom('Project name', '<vt:lpwstr>Ocean</vt:lpwstr>', 2) +
        custom('Batch', '<vt:i4>17</vt:i4>', 3) +
        custom('Checked', '<vt:bool>true</vt:bool>', 4) +
        custom('Start', '<vt:filetime>2002-10-10T12:00:00Z</vt:filetime>', 5) +
        '</Properties>',
    ],
  ] as const) {
    const name = 'docProps/' + key + '.xml';
    files[name] = strToU8(content);
    files['[Content_Types].xml'] = strToU8(
      strFromU8(files['[Content_Types].xml']!).replace(
        '</Types>',
        '<Override PartName="/' + name + '" ContentType="' + type + '"/></Types>'
      )
    );
    files['_rels/.rels'] = strToU8(
      strFromU8(files['_rels/.rels']!).replace(
        '</Relationships>',
        '<Relationship Id="rel' +
          key +
          '" Type="' +
          rel +
          '" Target="' +
          name +
          '"/></Relationships>'
      )
    );
  }
  return zipSync(files);
}
const vars =
  '<w:docVars><w:docVar w:name="Port Name" w:val="Blue Port"/><w:docVar w:name="Qty" w:val="7"/><w:docVar w:name="dup" w:val="x"/><w:docVar w:name="DUP" w:val="y"/></w:docVars>';
const examples = (codes: string[]) =>
  codes.map((code, i) => p(i % 2 ? simple(code, 'old') : complex(codeRun(code)))).join('');
test('updates metadata, live counts and variables without changing property parts or invoking setters', async () => {
  const input = withData(
    examples([
      'TITLE \\* Caps',
      'AUTHOR',
      'SUBJECT',
      'COMMENTS',
      'KEYWORDS',
      'LASTSAVEDBY',
      'REVNUM',
      'EDITTIME',
      'NUMWORDS \\# "#,##0"',
      'NUMCHARS',
      'DOCPROPERTY CharactersWithSpaces',
      'DOCPROPERTY Pages',
      'DOCPROPERTY Lines',
      'DOCPROPERTY Paragraphs',
      'DOCPROPERTY Manager',
      'DOCPROPERTY Company',
      'DOCPROPERTY Category',
      'DOCPROPERTY "Project name"',
      'DOCPROPERTY Batch \\* Roman',
      'DOCPROPERTY Checked',
      'DOCVARIABLE "port name" \\* Upper',
      'DOCVARIABLE qty',
      'DOCVARIABLE dup',
      'DOCPROPERTY Missing',
      'TITLE "another value"',
      'AUTHOR \\z',
      'DOCVARIABLE __proto__',
    ]),
    vars
  );
  const ed = mount(input);
  const want = [
    'Light & Air',
    'Ann',
    'Tide',
    'Fine',
    'sun',
    'Kim',
    '12',
    '60',
    '   0',
    '0',
    '0',
    '2',
    '27',
    '27',
    'Sam',
    'Pier',
    'Stories',
    'Ocean',
    'XVII',
    'True',
    'BLUE PORT',
    '7',
    'old',
    'old',
    'old',
    'old',
    'old',
  ];
  at(ed, 1);
  expect(ed.exec({ type: 'updateFields' }).ok).toBe(true);
  expect((await results(ed)).slice(0, 3)).toEqual(['old', 'Ann', 'old']);
  expect(ed.exec(all).ok).toBe(true);
  expect(await results(ed)).toEqual(want);
  const output = new Uint8Array(await ed.save());
  expect(await results(mount(output))).toEqual(want);
  for (const key of [
    'docProps/core.xml',
    'docProps/custom.xml',
    'docProps/app.xml',
    'word/settings.xml',
  ]) {
    const values = (bytes: Uint8Array) =>
      new DOMParser().parseFromString(strFromU8(unzipSync(bytes)[key]!), 'application/xml')
        .documentElement!.textContent;
    expect(values(output)).toBe(values(input));
  }
  at(ed, 22);
  expect(ed.can({ type: 'updateFields' }).ok).toBe(false);
  ed.exec({ type: 'undo' });
  expect((await results(ed)).slice(0, 3)).toEqual(['old', 'Ann', 'old']);
});
test('date updates use the host moment and the stored property instants with one undo', async () => {
  const ed = mount(
    withData(
      examples([
        'DATE',
        'TIME',
        'DATE \\@ "yyyy/MM/dd"',
        'TIME \\@ "h:mm AM/PM"',
        'CREATEDATE \\@ "yyyy"',
        'SAVEDATE \\@ "MM-yyyy"',
        'PRINTDATE \\@ "yy"',
        'DOCPROPERTY CreateTime \\@ "yyyy"',
        'DOCPROPERTY LastSavedTime \\@ "MMM"',
        'DOCPROPERTY LastPrinted \\@ "yyyy"',
        'DOCPROPERTY Start \\@ "yyyy"',
        'DATE \\* MERGEFORMAT',
        'DATE \\@ "bad"',
      ]) +
        p(complex(codeRun('DATE \\@ "MMMM"', 'fr-FR'))) +
        p(complex(codeRun('DATE'), 'locked', true))
    ),
    new Date(2026, 1, 16, 14, 9, 7)
  );
  expect(ed.exec(all).ok).toBe(true);
  const want = [
    '2026-02-16',
    '14:09:07',
    '2026/02/16',
    '2:09 PM',
    '2024',
    '03-2025',
    '19',
    '2024',
    'Mar',
    '2019',
    '2002',
    '2026-02-16',
    'old',
    'février',
    'locked',
  ];
  expect(await results(ed)).toEqual(want);
  expect(await results(mount(new Uint8Array(await ed.save())))).toEqual(want);
  ed.exec({ type: 'undo' });
  expect((await results(ed)).slice(0, 14)).toEqual(Array(14).fill('old'));
});
test('saved dates reject impossible offsets and accept the boundary', async () => {
  const ed = mount(withData(examples(['SAVEDATE', '= 1+1']), '', '2026-07-12T10:00:00+14:59'));
  expect(ed.exec(all).ok).toBe(true);
  expect(await results(ed)).toEqual(['old', '2']);
  const ok = mount(withData(examples(['SAVEDATE \\@ "yyyy"']), '', '2026-07-12T10:00:00+14:00'));
  expect(ok.exec(all).ok).toBe(true);
  expect(await results(ok)).toEqual(['2026']);
});
test('a clock is sampled once on F9, not on open or save, and invalid property dates do not roll over', async () => {
  const ed = mount(
    withData(
      examples(['TIME', 'TIME', 'SAVEDATE', 'DATE \\@ "yyyy-MM-dd"']),
      '',
      '2025-02-29T12:00:00Z'
    )
  );
  expect(await results(ed)).toEqual(['old', 'old', 'old', 'old']);
  expect(ed.exec(all).ok).toBe(true);
  const [first, second, invalid, date] = await results(ed);
  expect(first).toMatch(/^\d\d:\d\d:\d\d$/);
  expect(second).toBe(first);
  expect(invalid).toBe('old');
  expect(date).toMatch(/^\d{4}-\d\d-\d\d$/);
});
test('updates conditions, comparison fields, numeric switches and bookmark arithmetic as one edit', async () => {
  const rows = [
    ['= 2+3*4', '14'],
    ['= -2^2', '4'],
    ['= 7/2 \\# "0.00"', '3.50'],
    ['= SUM(A, 2, 4)', '11'],
    ['= ROUND(2.675,2)', '2.68'],
    ['= ABS(-4)+MOD(-21,5)', '3'],
    ['= INT(-4.6)', '-4'],
    ['= MAX(1, MIN(7,3), 2)', '3'],
    ['= SIGN(-3) + COUNT(4,5,6)', '2'],
    ['= AVERAGE(1,2,3)', '2'],
    ['= PRODUCT(4,2) \\* Roman', 'VIII'],
    ['= AND(A>1,NOT(FALSE))', '1'],
    ['= OR(0,TRUE)', '1'],
    ['= 75*20%', '15'],
    ['= ROUND(159.7,-1)', '160'],
    ['IF A >= 5 "At least five" "Fewer"', 'At least five'],
    ['IF 2 > 10 "yes" "no"', 'no'],
    ['IF "a" = "A" "equal" "different" \\* Upper', 'EQUAL'],
    ['IF 1 = 0 "yes" ""', ''],
    ['IF "A?" <> "aß" "two" "other"', 'two'],
    ['COMPARE "N*th" = "North"', '1'],
    ['COMPARE 3 <= 2', '0'],
    ['COMPARE "x" < "z"', '1'],
    ['COMPARE 7 <> 6', '1'],
    ['IF 2=2 "a \\"quoted\\" value" "other"', 'a "quoted" value'],
    ['= 0.1+0.2', '0.3'],
    ['= 0.1+0.2=0.3', '1'],
    ['= INT(0.29*100)', '29'],
    ['= MOD(1.2,0.2)', '0'],
    ['= SIGN(SUM(0.1,0.2,-0.3))', '0'],
    ['= DEFINED(A)', '1'],
    ['= DEFINED(MissingPrice)', '0'],
    ['= (2^3-1)/(2+1)', '2.33'],
    ['= 1000 \\# "#,##0.000"', '1,000.000'],
  ];
  const ed = mount(p(mark('5', 'A')) + examples(rows.map(([code]) => code!)));
  const initial = await results(ed);
  expect(ed.exec(all).ok).toBe(true);
  const want = ['5', ...rows.map(([, expected]) => expected)];
  expect(await results(ed)).toEqual(want);
  expect(await results(mount(new Uint8Array(await ed.save())))).toEqual(want);
  ed.exec({ type: 'undo' });
  expect(await results(ed)).toEqual(initial);
  ed.exec({ type: 'redo' });
  expect(await results(ed)).toEqual(want);
});

test('updates values inside conditions without overwriting hidden operands or unrelated fields', async () => {
  const qty = complex(codeRun('DOCVARIABLE Qty'), 'cached qty');
  const condition = complex(codeRun('COMPARE ') + qty + codeRun(' >= 5'), 'cached compare');
  const product = complex(
    codeRun('= PRODUCT(') +
      simple('REF Price', 'cached price') +
      codeRun(', ') +
      qty +
      codeRun(') \\# "0.00"'),
    'cached total'
  );
  const field = complex(
    codeRun(' IF ') + condition + codeRun(' = 1 "Total ') + product + codeRun('" "Too few" '),
    'receipt'
  );
  const body =
    p(mark('3', 'Price')) +
    p(field) +
    p(
      complex(
        codeRun('IF "') +
          simple('DOCVARIABLE "Port Name"', 'old name') +
          codeRun('" = "blue*" "yes" "no"')
      )
    ) +
    p(simple('TITLE'));
  const ed = mount(withData(body, vars));
  const before = await results(ed);
  at(ed, 1);
  expect(ed.can({ type: 'updateFields' }).ok).toBe(true);
  expect(ed.exec({ type: 'updateFields' }).ok).toBe(true);
  const one = [
    '3',
    'cached qtycached comparecached pricecached qtycached totalTotal 21.00',
    'old nameold',
    'stale',
  ];
  expect(await results(ed)).toEqual(one);
  expect(ed.exec(all).ok).toBe(true);
  const after = [...one.slice(0, 2), 'old nameyes', 'light & air'];
  expect(await results(ed)).toEqual(after);
  const saved = new Uint8Array(await ed.save());
  const reopened = mount(saved);
  expect(await results(reopened)).toEqual(after);
  expect(reopened.exec(all).ok).toBe(true);
  expect(await results(reopened)).toEqual(after);
  ed.exec({ type: 'undo' });
  expect(await results(ed)).toEqual(one);
  ed.exec({ type: 'undo' });
  expect(await results(ed)).toEqual(before);
});

test('nested locations use their own page and the bookmarked page, including a field with no cached operand', async () => {
  const ref = marker('begin') + codeRun('PAGEREF Start') + marker('end');
  const form = complex(
    codeRun('= ') +
      complex(codeRun('PAGE'), 'old page') +
      codeRun(' + ') +
      ref +
      codeRun(' + ') +
      simple('NUMPAGES', 'old count')
  );
  const ed = mount(p(mark('here')) + p(form, '<w:pageBreakBefore/>'));
  at(ed, 1);
  expect(ed.exec({ type: 'updateFields' }).ok).toBe(true);
  expect((await results(ed))[1]).toBe('old pageold count5');
});

test('rejects invalid and external operands, locks, ambiguous references, protected results and malformed syntax', async () => {
  const bad = [
    '= 1/0',
    '= MOD(3,0)',
    '= 10^99',
    '= MISSING + 2',
    '= SUM(1)',
    '= AND(1,0,1)',
    '= 1,2',
    '= 0x10',
    '= 1e4',
    '= (3',
    '= 4+',
    '= 2^2^3',
    '= __proto__(1)',
    '= 9 \\# "0.00000000000"',
    '= 1 \\* CHARFORMAT',
    '= MAX(1,2;3)',
    'IF 1 = 1 "yes"',
    'IF 1 = 1 "yes" "no" extra',
    'COMPARE 1 = 1 extra',
    'IF 1 = 1 "yes "no"',
    'IF 2 == 2 "yes" "no"',
    'IF 1 = 1 "x" "y" \\q',
    '= ' + '('.repeat(9) + '1' + ')'.repeat(9),
    '= ' + '1+'.repeat(40) + '2',
    '= ' + '9'.repeat(4096),
  ];
  const nest = (arg: string, locked = false) => p(complex(codeRun('= 1 + ') + arg, 'old', locked));
  const rich = p(
    marker('begin') +
      codeRun('IF 1 = 1 "ok" "bad"') +
      marker('separate') +
      simple('= 4', 'keep') +
      marker('end')
  );
  const body =
    examples(bad) +
    nest(complex(codeRun('DOCVARIABLE Qty'), 'secret', true)) +
    nest(simple('DOCVARIABLE Qty'), true) +
    nest(simple('DDE source', '12')) +
    nest(simple('INCLUDETEXT "bad"', '42')) +
    nest(simple('REF Missing', '2')) +
    nest(simple('DOCVARIABLE Formula', '2')) +
    rich +
    p(simple('=3'));
  const ed = mount(
    withData(
      body,
      '<w:docVars><w:docVar w:name="Formula" w:val="3 + 4"/><w:docVar w:name="Qty" w:val="3"/></w:docVars>'
    )
  );
  const initial = await results(ed);
  expect(ed.exec(all).ok).toBe(true);
  expect(await results(ed)).toEqual([...initial.slice(0, -1), '3']);
  expect(await xml(ed)).toContain('DDE source');
});
function chapters(body: string) {
  const files = unzipSync(docx(body));
  const w = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
  const rel = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/';
  const types = ['styles', 'numbering'];
  files['[Content_Types].xml'] = strToU8(
    strFromU8(files['[Content_Types].xml']!).replace(
      '</Types>',
      types
        .map(
          (name) =>
            '<Override PartName="/word/' +
            name +
            '.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.' +
            name +
            '+xml"/>'
        )
        .join('') + '</Types>'
    )
  );
  files['word/_rels/document.xml.rels'] = strToU8(
    '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
      types
        .map(
          (name) =>
            '<Relationship Id="' + name + '" Type="' + rel + name + '" Target="' + name + '.xml"/>'
        )
        .join('') +
      '</Relationships>'
  );
  files['word/styles.xml'] = strToU8(
    '<w:styles xmlns:w="' +
      w +
      '">' +
      '<w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/></w:style>' +
      '<w:style w:type="paragraph" w:styleId="Heading1"><w:name w:val="Heading 1"/><w:pPr><w:numPr><w:ilvl w:val="0"/><w:numId w:val="5"/></w:numPr><w:outlineLvl w:val="0"/></w:pPr></w:style>' +
      '<w:style w:type="character" w:styleId="Term"><w:name w:val="Key term"/></w:style></w:styles>'
  );
  files['word/numbering.xml'] = strToU8(
    '<w:numbering xmlns:w="' +
      w +
      '"><w:abstractNum w:abstractNumId="2"><w:lvl w:ilvl="0"><w:start w:val="1"/><w:numFmt w:val="decimal"/><w:lvlText w:val="Chapter %1."/></w:lvl></w:abstractNum><w:num w:numId="5"><w:abstractNumId w:val="2"/></w:num></w:numbering>'
  );
  return zipSync(files);
}

test('caption prefixes and counter resets use the same numbered headings, including a forward lookup', async () => {
  const title = (s: string) => p(run(s), '<w:pStyle w:val="Heading1"/>');
  const caption = p(simple('STYLEREF 1 \\s') + run('-') + complex(codeRun('SEQ Figure \\s 1')));
  const label = (s: string) => p(simple('STYLEREF "Heading 1" ' + s));
  const term = (s: string) =>
    '<w:r><w:rPr><w:rStyle w:val="Term"/></w:rPr><w:t>' + s + '</w:t></w:r>';
  const ed = mount(
    chapters(
      label('') +
        title('North') +
        caption +
        caption +
        label('\\l \\* Upper') +
        label('\\n') +
        p(complex(codeRun('STYLEREF 1 \\p', 'de-DE'))) +
        title('South') +
        caption +
        p(
          term('first') +
            simple('STYLEREF "Key term"') +
            run(' / ') +
            simple('STYLEREF "Key term" \\l') +
            term('last')
        ) +
        p(
          complex(codeRun('IF "') + simple('STYLEREF 1', 'cached') + codeRun('" = "South" "S" "N"'))
        ) +
        label('\\z')
    )
  );
  at(ed, 0);
  expect(ed.exec({ type: 'updateFields' }).ok).toBe(true);
  expect((await results(ed))[0]).toBe('North');
  expect(ed.exec(all).ok).toBe(true);
  const want = [
    'North',
    'North',
    '1-1',
    '1-2',
    'SOUTH',
    'Chapter 1',
    'oben',
    'South',
    '2-1',
    'firstfirst / lastlast',
    'cachedS',
    'stale',
  ];
  expect(await results(ed)).toEqual(want);
  expect(await results(mount(new Uint8Array(await ed.save())))).toEqual(want);
});

test('one list separator per document, scalar operands, and inactive results', async () => {
  const body =
    examples(['=SUM(1;5;4)', '=SUM(1,5,4)', '=ROUND(12.345;2)', '= MAX(1;2,3)']) +
    p(
      complex(
        codeRun('IF ') + simple('DOCVARIABLE Data', 'keep') + codeRun(' = "*" "literal" "no"')
      )
    ) +
    p(complex(codeRun('IF 1 = 0 "yes" "') + simple('DOCVARIABLE Data', 'other') + codeRun('"')));
  const settings =
    '<w:docVars><w:docVar w:name="Data" w:val="A &quot; \\* Upper &amp; B"/></w:docVars><w:listSeparator w:val=";"/>';
  const ed = mount(withData(body, settings));
  expect(ed.exec(all).ok).toBe(true);
  expect(await results(ed)).toEqual([
    '10',
    'old',
    '12.35',
    'old',
    'keepliteral',
    'otherA " \\* Upper & B',
  ]);
});
test('counts body text once across runs and refreshes the counts after an edit', async () => {
  const ed = mount(
    withData(
      p(run('Hel') + run('lo world')) +
        p(run('A:B')) +
        examples([
          'NUMWORDS',
          'NUMCHARS',
          'DOCPROPERTY CharactersWithSpaces',
          'DOCPROPERTY Paragraphs',
          'DOCPROPERTY Words',
        ])
    )
  );
  expect(ed.exec(all).ok).toBe(true);
  const want = ['Hello world', 'A:B', '4', '13', '14', '7', '4'];
  expect(await results(ed)).toEqual(want);
  at(ed, 0);
  expect(ed.exec({ type: 'insertText', text: 'Hi ' }).ok).toBe(true);
  expect(ed.exec(all).ok).toBe(true);
  const edited = ['Hi Hello world', 'A:B', '5', '15', '17', '7', '5'];
  expect(await results(ed)).toEqual(edited);
  const again = mount(new Uint8Array(await ed.save()));
  expect(again.exec(all).ok).toBe(true);
  expect(await results(again)).toEqual(edited);
  ed.exec({ type: 'undo' });
  expect(await results(ed)).toEqual([edited[0], ...want.slice(1)]);
});
test('a document update crosses the per-operation limit, including a selection after the live reference limit', async () => {
  const group = Array.from({ length: 20 }, () => simple('REF Price', '?')).join('');
  const ed = mount(
    p(mark('7', 'Price')) +
      p(group).repeat(26) +
      p(simple('REF Price', '!')) +
      p(simple('= 40+2', '?'))
  );
  const before = await results(ed);
  at(ed, 27);
  expect(ed.exec({ type: 'updateFields' }).ok).toBe(true);
  const one = await results(ed);
  expect(one).toEqual([...before.slice(0, 27), '7', '?']);
  expect(ed.exec(all).ok).toBe(true);
  const want = ['7', ...Array.from({ length: 26 }, () => '7'.repeat(20)), '7', '42'];
  expect(await results(ed)).toEqual(want);
  expect(await results(mount(new Uint8Array(await ed.save())))).toEqual(want);
  expect(ed.exec({ type: 'undo' }).ok).toBe(true);
  expect(await results(ed)).toEqual(one);
  expect(ed.exec({ type: 'redo' }).ok).toBe(true);
  expect(await results(ed)).toEqual(want);
}, 30000);
test('a provisional page or count cannot disable a valid division before pagination', async () => {
  const ratio = (input: string) =>
    complex(codeRun('=12/(') + simple(input, 'saved') + codeRun(' - 1)'));
  const ed = mount(
    p(run('two words')) + p(ratio('PAGE'), '<w:pageBreakBefore/>') + p(ratio('NUMWORDS'))
  );
  for (const index of [1, 2]) {
    at(ed, index);
    expect(ed.exec({ type: 'updateFields' }).ok).toBe(true);
    expect((await results(ed))[index]).toBe('saved12');
  }
  const first = mount(p(ratio('PAGE')));
  expect(first.exec(all).ok).toBe(false);
  expect(await results(first)).toEqual(['savedold']);
});
test('F9 fills absent results without duplicating markers or changing locked and unknown fields', async () => {
  const blank = (code: string) => '<w:fldSimple w:instr="' + esc(code) + '"/>';
  const bare = (code: string, separator = false, locked = false) =>
    marker('begin', locked) + codeRun(code) + (separator ? marker('separate') : '') + marker('end');
  const body =
    p(mark('12')) +
    p(blank('= 1 + 1')) +
    p(bare('= 3 * 4')) +
    p(bare('IF 3 > 2 "up" "down"', true)) +
    p(blank('REF Start')) +
    p(bare('REF Start', true)) +
    p(blank('SEQ Figure')) +
    p(bare('= 1', false, true)) +
    p(blank('INCLUDETEXT "missing"')) +
    p(bare('UNKNOWN FIELD'));
  const ed = mount(body);
  const old = await xml(ed);
  at(ed, 1);
  expect(ed.exec({ type: 'updateFields' }).ok).toBe(true);
  expect(await results(ed)).toEqual(['12', '2', '', '', '', '', '', '', '', '']);
  expect(ed.exec(all).ok).toBe(true);
  const expected = ['12', '2', '12', 'up', '12', '12', '1', '', '', ''];
  expect(await results(ed)).toEqual(expected);
  const updated = await xml(ed);
  expect(updated.match(/w:fldCharType="separate"/g)).toHaveLength(3);
  const next = mount(new Uint8Array(await ed.save()));
  expect(await results(next)).toEqual(expected);
  expect(next.exec(all).ok).toBe(true);
  expect(await xml(next)).toBe(updated);
  expect(ed.exec({ type: 'undo' }).ok).toBe(true);
  expect(ed.exec({ type: 'undo' }).ok).toBe(true);
  expect(await xml(ed)).toBe(old);
  expect(ed.exec({ type: 'redo' }).ok).toBe(true);
  expect(ed.exec({ type: 'redo' }).ok).toBe(true);
  expect(await results(ed)).toEqual(expected);
});
// Cell references, ECMA-376 Part 1 §17.16.3.5. Use a real tbl (CT_Tbl
// §17.4.37), tr (CT_Row §17.4.78) and tc (CT_Tc §17.4.65) for selection.
const grid = (rows: string[][]) =>
  '<w:tbl><w:tblPr/><w:tblGrid>' +
  rows[0]!.map(() => '<w:gridCol w:w="1700"/>').join('') +
  '</w:tblGrid>' +
  rows
    .map(
      (row) =>
        '<w:tr>' +
        row
          .map(
            (txt) =>
              '<w:tc><w:tcPr/>' +
              p(txt.startsWith('<') ? txt : txt.startsWith('=') ? simple(txt) : run(txt)) +
              '</w:tc>'
          )
          .join('') +
        '</w:tr>'
    )
    .join('') +
  '</w:tbl>';

test('a selected table total reads dependent formulas afresh without updating the subtotals', async () => {
  const ed = mount(
    grid([
      ['Count', 'Unit price', 'Amount'],
      ['2', run('1') + run('2'), '= A2 * B2'],
      ['3', '7.50', '= PRODUCT(A3,B3)'],
      ['Due', '', '= SUM(ABOVE) \\# "0.00"'],
    ]) + p(run('End'))
  );
  at(ed, 11);
  const old = await results(ed);
  expect(ed.exec({ type: 'updateFields' }).ok).toBe(true);
  expect((await results(ed)).slice(5, 12)).toEqual([
    'stale',
    '3',
    '7.50',
    'stale',
    'Due',
    '',
    '46.50',
  ]);
  expect(ed.exec({ type: 'undo' }).ok).toBe(true);
  expect(await results(ed)).toEqual(old);
  expect(ed.exec(all).ok).toBe(true);
  const updated = await results(ed);
  expect(updated.slice(5, 12)).toEqual(['24', '3', '7.50', '22.5', 'Due', '', '46.50']);
  const reopened = mount(new Uint8Array(await ed.save()));
  expect(await results(reopened)).toEqual(updated);
  at(reopened, 3);
  expect(reopened.exec({ type: 'insertText', text: '1' }).ok).toBe(true);
  at(reopened, 11);
  expect(reopened.exec({ type: 'updateFields' }).ok).toBe(true);
  expect((await results(reopened)).slice(5, 12)).toEqual([
    '24',
    '3',
    '7.50',
    '22.5',
    'Due',
    '',
    '166.50',
  ]);
});

test('table lists stop at text and gaps, count a first blank as zero, and stay in their table', async () => {
  const ed = mount(
    grid([
      ['12', '= COUNT(BELOW)', '= SUM(BELOW)'],
      ['', '10', '1'],
      ['2', '20', '= SUM(Left)'],
      ['3', 'text', ''],
      ['= AVERAGE(ABOVE)', '40', '= SUM(ABOVE)'],
    ]) +
      grid([
        ['= MAX(RIGHT)', '-5', '-1', 'end', '66'],
        ['= MIN(RIGHT)', '2.3', '', '1', '2'],
        ['= COUNT(RIGHT)', '', '3', 'label', '2'],
        ['= SUM(RIGHT)', '2', '', '4', '8'],
      ])
  );
  expect(ed.exec(all).ok).toBe(true);
  expect(await results(ed)).toEqual([
    '12',
    '2',
    '23',
    '',
    '10',
    '1',
    '2',
    '20',
    '22',
    '3',
    'text',
    '',
    '2.5',
    '40',
    '46',
    '-1',
    '-5',
    '-1',
    'end',
    '66',
    '2.3',
    '2.3',
    '',
    '1',
    '2',
    '2',
    '',
    '3',
    'label',
    '2',
    '2',
    '2',
    '',
    '4',
    '8',
    '',
  ]);
});

test('rectangles, whole rows and columns, and table operands in a nested condition', async () => {
  const ed = mount(
    grid([
      ['1', '2', '3'],
      ['4', '5', '6'],
      ['= SUM(B1:C2)', '= SUM(A1:A2,B1:C1)', '= COUNT(A1:B2)'],
      ['= MAX(1:2)', '= MIN(1:1,2:2)', '= PRODUCT(A1:A2)'],
      [
        '= A1 + C2',
        '= SUM(A2:A2)',
        complex(codeRun('IF ') + simple('=SUM(A1:C2)', 'cost') + codeRun(' > 15 "ok" "bad"')),
      ],
    ]) +
      grid([
        ['1', '2', '= SUM(A:B)'],
        ['4', '5', '= MAX(B:B)'],
      ])
  );
  expect(ed.exec(all).ok).toBe(true);
  expect(await results(ed)).toEqual([
    '1',
    '2',
    '3',
    '4',
    '5',
    '6',
    '16',
    '10',
    '4',
    '6',
    '1',
    '4',
    '7',
    '4',
    'costok',
    '1',
    '2',
    '12',
    '4',
    '5',
    '5',
    '',
  ]);
});

test('never substitute saved, external, ambiguous, or cyclic cell values in a calculation', async () => {
  const bad = [
    '= B1',
    '= SUM(A1:B2)',
    '= SUM(A1:Z999999)',
    '= A0',
    '= A500000',
    '=SUM(B:B)',
    '= ABS(A1:B1)',
    '= (A1:B1)',
    '= SUM(LEFT,1)',
    '= SUM(A1:A1+1)',
  ];
  const cycle = grid([
    ['=B1', '=A1', '=SUM(LEFT)'],
    ['= A2', '=SUM(A1:C2)', '=C1'],
  ]);
  const invalid = grid(bad.map((code) => ['12', code]));
  const external = grid([
    [simple('INCLUDETEXT "missing"', '12'), '= A1 + 4'],
    [
      marker('begin', true) + codeRun('= 7') + marker('separate') + run('3') + marker('end'),
      '= A2 + 5',
    ],
  ]);
  const merged = grid([['1', '= A1+1']]).replace(
    '<w:tcPr/>',
    '<w:tcPr><w:gridSpan w:val="2"/></w:tcPr>'
  );
  const ed = mount(cycle + invalid + external + merged + p(simple('=40+2')));
  const original = await results(ed);
  expect(ed.exec(all).ok).toBe(true);
  expect(await results(ed)).toEqual([...original.slice(0, -1), '42']);
});
