import { GlobalRegistrator } from '@happy-dom/global-registrator';
if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();

import { afterEach, expect, test } from 'bun:test';
import { selectCellRectangle } from './paginated-surface-fixtures.ts';
import { strFromU8, unzipSync } from 'fflate';
import { createDocxEditor, type DocxEditorInstance } from '../docx-editor.ts';
import { linesOf } from '../../layout/semantic-records.ts';
import { caretAt } from '../../layout/index.ts';
import { openDocumentForExport } from '../../export/export-session.ts';
import { docx, textbox } from './replace-all-matches-fixture.ts';
import { phoneticGuide } from '../../layout/__tests__/ruby-fixture.ts';
import { paragraphMarkOf } from '../../layout/paragraph-markup-metadata.ts';
import {
  tableRowOccurrenceTargetFrom,
  visitTableOccurrences,
} from '../../layout/table-interaction-targets.ts';
import { MOVE_ROWS_WRAPPED, planRowDrop, planColumnDrop } from '../table-move-plan.ts';
import { planTableRowHeightResize } from '../table-command-plan.ts';

const editors: DocxEditorInstance[] = [];
const containers: HTMLElement[] = [];
afterEach(() => {
  for (const editor of editors.splice(0)) editor.destroy();
  for (const container of containers.splice(0)) container.remove();
});

function open(data: Uint8Array, proofing = false) {
  const container = document.createElement('div');
  document.body.append(container);
  containers.push(container);
  const editor = createDocxEditor({
    container,
    document: data,
    fonts: [],
    modules: proofing
      ? [
          {
            id: 'test-proofing',
            proofing: {
              bind({ pages }) {
                pages.spellcheck = true;
                return { takeNativeFocus: () => false, destroy() {} };
              },
            },
          },
        ]
      : [],
  });
  editors.push(editor);
  const surface = editor.surface!;
  const all = (selector: string) => Array.from(container.querySelectorAll<HTMLElement>(selector));
  const labels = () => all('[data-docx-xml]').map((el) => el.textContent);
  const marked = (kind: string) =>
    all('[data-docx-proof-error~="' + kind + '"]')
      .map((el) => el.textContent)
      .join('');
  return { editor, surface, all, labels, marked };
}

const run = (text: string, props = '') =>
  '<w:r>' + props + '<w:t xml:space="preserve">' + text + '</w:t></w:r>';
const p = (xml: string) => '<w:p>' + xml + '</w:p>';
const custom = (name: string, content = '', label?: string) =>
  '<w:customXml w:element="' +
  name +
  '">' +
  (label === undefined
    ? ''
    : '<w:customXmlPr><w:placeholder w:val="' + label + '"/></w:customXmlPr>') +
  content +
  '</w:customXml>';
const tags = '<w:showXMLTags/>';
const names = '<w:alwaysShowPlaceholderText/>';
const proof = (type: string) => '<w:proofErr w:type="' + type + '"/>';
const typo = proof('spellStart') + run('blu') + run('birrd') + proof('spellEnd');
const grammar = proof('gramStart') + run('were flying') + proof('gramEnd');
const example = p(run('A ') + typo + run(' ') + grammar + run(' low.'));
const hideSpelling = '<w:hideSpellingErrors/>';
const hideGrammar = '<w:hideGrammaticalErrors/>';

test('spelling and grammar visibility are independent, including explicit false', () => {
  for (const [settings, spelling, grammar] of [
    ['', 'blubirrd', 'were flying'],
    [hideSpelling, '', 'were flying'],
    [hideGrammar, 'blubirrd', ''],
    [hideGrammar + hideSpelling, '', ''],
    [
      '<w:hideGrammaticalErrors w:val="off"/><w:hideSpellingErrors w:val="0"/>',
      'blubirrd',
      'were flying',
    ],
  ] as const) {
    const { marked, surface, all } = open(docx(example, settings));
    expect(marked('spelling')).toBe(spelling);
    expect(marked('grammar')).toBe(grammar);
    expect(surface.session.bodyText()).toBe('A blubirrd were flying low.');
    for (const el of all('[data-docx-proof-error]'))
      expect(el.getAttribute('aria-invalid')).toBe(el.dataset.docxProofError);
  }
});

test('overlapping anchors respect each no-proof run, nested starts and unmatched ends', () => {
  const text =
    proof('spellEnd') +
    run('A') +
    proof('gramStart') +
    proof('spellStart') +
    run('B') +
    run('C', '<w:rPr><w:noProof/></w:rPr>') +
    proof('gramEnd') +
    proof('spellStart') +
    run('D') +
    proof('spellEnd') +
    run('E') +
    proof('spellEnd') +
    proof('gramStart') +
    run('F');
  const { marked, all } = open(docx(p(text)));
  expect(marked('spelling')).toBe('BDE');
  expect(marked('grammar')).toBe('B');
  expect(all('[aria-invalid="spelling"]')[0]?.textContent).toBe('B');
  expect(all('[data-start][spellcheck="false"]')[0]?.textContent).toBe('C');
});

test('host marks follow the document, preserve stored annotations and leave Find alone', () => {
  const { editor, all } = open(docx(example, hideSpelling), true);
  expect(all('.docx-pages')[0]?.spellcheck).toBe(false);
  const word = editor.findMatches('blubirrd');
  expect(editor.setHighlights('check', word, { kind: 'grammar' })).toEqual({
    applied: 1,
    unavailable: 0,
  });
  expect(editor.setHighlights('check', word, { kind: 'spelling' })).toEqual({
    applied: 0,
    unavailable: 1,
  });
  expect(all('[data-highlight-set="check"]')).toHaveLength(0);
  expect(editor.setHighlights('find', word)).toEqual({ applied: 1, unavailable: 0 });
  const visible = open(docx(example), true);
  expect(visible.all('.docx-pages')[0]?.spellcheck).toBe(true);
  visible.editor.setHighlights('another', visible.editor.findMatches('were'), { kind: 'spelling' });
  expect(visible.all('[data-docx-proof-error="grammar"]')[0]?.getAttribute('aria-invalid')).toBe(
    'spelling'
  );
  visible.editor.clearHighlights('another');
  expect(visible.all('[data-docx-proof-error="grammar"]')[0]?.getAttribute('aria-invalid')).toBe(
    'grammar'
  );
  const hidden = open(docx(example, hideGrammar), true);
  expect(hidden.all('[data-docx-hide-grammar]')[0]?.spellcheck).toBe(true);
  expect(
    hidden.editor.setHighlights('check', hidden.editor.findMatches('were'), { kind: 'grammar' })
      .unavailable
  ).toBe(1);
});

test('a prompt wins over the default name, and run content suppresses both', () => {
  const body = p(
    custom('First') +
      custom('Second', '', 'Enter a name') +
      custom('Third', run(''), 'Ignored') +
      custom('Fourth', run('Secret', '<w:rPr><w:vanish/></w:rPr>'), 'Ignored') +
      custom('Outer', custom('Inner', run('Path')))
  );
  expect(open(docx(body)).labels()).toEqual(['Enter a name']);
  expect(open(docx(body, names)).labels()).toEqual(['First', 'Enter a name']);
  expect(open(docx(body, names + '<w:showXMLTags w:val="false"/>')).labels()).toEqual([
    'First',
    'Enter a name',
  ]);
  expect(open(docx(body, tags)).labels()).toEqual([
    '<First>',
    '</First>',
    '<Second>',
    'Enter a name',
    '</Second>',
    '<Third>',
    '</Third>',
    '<Fourth>',
    '</Fourth>',
    '<Outer>',
    '<Inner>',
    '</Inner>',
    '</Outer>',
  ]);
});

test('block boundaries have a single owner even when neighboring paragraph text repeats', () => {
  const repeated = p(run('Same text'));
  const body = repeated + custom('Path', repeated + custom('Stop', repeated) + repeated) + repeated;
  const { all, surface, labels } = open(docx(body, tags));
  expect(labels()).toEqual(['<Path>', '<Stop>', '</Stop>', '</Path>']);
  expect(
    all('[data-docx-xml]').every(
      (el) => !el.hasAttribute('data-start') && el.contentEditable === 'false'
    )
  ).toBe(true);
  expect(surface.session.bodyText()).toBe(Array(5).fill('Same text').join('\n'));
});

test('prompt text stays inert and one long label fits a narrow line', () => {
  const body =
    p(custom('Place', '', '&lt;img src=&quot;bad&quot; /&gt;')) +
    p(custom('Guide', '', 'Wide'.repeat(160))) +
    '<w:sectPr><w:pgSz w:w="4000" w:h="12000"/><w:pgMar w:left="500" w:right="500"/></w:sectPr>';
  const { labels, all, surface } = open(docx(body));
  expect(labels()[0]).toBe('<img src="bad" />');
  expect(all('.docx-pages img')).toHaveLength(0);
  expect(labels()[1]!.endsWith('…')).toBe(true);
  const spans = linesOf(surface.layout()).flatMap((l) => l.spans);
  expect(spans).toHaveLength(2);
  expect(spans.every((s) => s.range.start === s.range.end && s.box.width <= 150)).toBe(true);
});

test('labels occupy screen space without changing copy, search, typing or saved text', async () => {
  const text = p(run('Lead ') + custom('Guide', '', 'Enter a name') + run(' back'));
  const { editor, surface, labels } = open(docx(text, tags + names));
  const ordinary = open(docx(p(run('Lead ') + run(' back'))));
  const point = { paragraphId: surface.session.paragraphIds()[0]!, offset: 7 };
  const before = caretAt(ordinary.surface.layout(), {
    ...point,
    paragraphId: ordinary.surface.session.paragraphIds()[0]!,
  });
  expect(caretAt(surface.layout(), point)!.x).toBeGreaterThan(before!.x);
  surface.selectAll();
  expect(surface.selectedText()).toBe('Lead  back');
  expect(surface.copyFlavours().text).toBe('Lead  back');
  expect(surface.copyFlavours().html).not.toContain('Enter a name');
  expect(editor.findMatches('Enter a name')).toHaveLength(0);
  surface.setSelection({ anchor: point, head: point });
  surface.type('!');
  expect(surface.session.bodyText()).toBe('Lead  b!ack');
  expect(editor.exec({ type: 'undo' }).ok).toBe(true);
  expect(editor.exec({ type: 'redo' }).ok).toBe(true);
  const bytes = new Uint8Array(await editor.save());
  const xml = strFromU8(unzipSync(bytes)['word/document.xml']!);
  expect(xml.match(/Enter a name/g)).toHaveLength(1);
  expect(xml).toContain('w:placeholder');
  expect(xml).not.toContain('&lt;Guide');
  const reopened = open(bytes);
  expect(reopened.surface.session.bodyText()).toBe('Lead  b!ack');
  expect(reopened.labels()).toEqual(labels());
  const printed = openDocumentForExport(bytes);
  if (!printed.ok) throw new Error(printed.reason);
  try {
    const lines = linesOf(await printed.session.layout());
    expect(
      lines
        .flatMap((l) => l.spans)
        .map((s) => s.text)
        .join('')
    ).toBe('Lead  b!ack');
  } finally {
    printed.session.dispose();
  }
});

test('proof anchors keep their positions across a save, an undo, and a reload', async () => {
  const { editor, surface, marked } = open(docx(example, hideGrammar));
  const at = { paragraphId: surface.session.paragraphIds()[0]!, offset: 0 };
  surface.setSelection({ anchor: at, head: at });
  surface.type('First ');
  expect(marked('spelling')).toBe('blubirrd');
  expect(editor.exec({ type: 'undo' }).ok).toBe(true);
  expect(editor.exec({ type: 'redo' }).ok).toBe(true);
  const saved = new Uint8Array(await editor.save());
  const xml = strFromU8(unzipSync(saved)['word/document.xml']!);
  expect(xml.match(/<w:proofErr\b/g)).toHaveLength(4);
  const next = open(saved);
  expect(next.marked('grammar')).toBe('');
  expect(next.marked('spelling')).toBe('blubirrd');
});

test('unplaced prompts continue exactly once through unequal columns', () => {
  const values = Array.from({ length: 24 }, (_, i) => 'Stop' + i);
  const paragraph = p(
    '<w:pPr><w:widowControl w:val="false"/></w:pPr>' +
      values.map((name) => custom(name)).join('') +
      run('行')
  );
  const columns =
    '<w:sectPr><w:pgSz w:w="5500" w:h="2400"/>' +
    '<w:pgMar w:left="500" w:right="500" w:top="500" w:bottom="500"/>' +
    '<w:cols w:equalWidth="0"><w:col w:w="1700" w:space="200"/><w:col w:w="2600"/></w:cols></w:sectPr>';
  const { labels, surface } = open(docx(paragraph + columns, names));
  expect(surface.layout().pages.length).toBeGreaterThan(1);
  expect(labels()).toEqual(values);
  expect(surface.session.bodyText()).toBe('行');
});

test('screen-only line and page breaks stay out of field updates', async () => {
  const counts = ['Lines', 'Pages']
    .map((name) =>
      p('<w:fldSimple w:instr=" DOCPROPERTY ' + name + ' ">' + run('old') + '</w:fldSimple>')
    )
    .join('');
  const page =
    '<w:sectPr><w:pgSz w:w="5000" w:h="3000"/><w:pgMar w:left="500" w:right="500" w:top="500" w:bottom="500"/></w:sectPr>';
  const section = (settings: string) =>
    open(
      docx(
        p(Array.from({ length: 14 }, () => custom('LongName')).join('') + run('End')) +
          counts +
          page,
        settings
      )
    );
  const live = section(tags + names),
    printed = section('');
  expect(live.surface.layout().pages.length).toBeGreaterThan(printed.surface.layout().pages.length);
  async function update(editor: DocxEditorInstance) {
    expect(editor.exec({ type: 'updateFields', scope: 'document' }).ok).toBe(true);
    const bytes = new Uint8Array(await editor.save());
    const xml = strFromU8(unzipSync(bytes)['word/document.xml']!);
    return [...xml.matchAll(/<w:t(?: [^>]*)?>(\d+)<\/w:t>/g)].map((m) => m[1]);
  }
  expect(await update(printed.editor)).toEqual(['3', '1']);
  expect(await update(live.editor)).toEqual(['3', '1']);
});

const reading = '<w:readModeInkLockDown w:actualPg="0" w:w="540" w:h="690" w:fontSz="150%"/>';

test('a reading page scales XML labels without changing print or saved field results', async () => {
  const count = p('<w:fldSimple w:instr=" DOCPROPERTY Pages ">' + run('old') + '</w:fldSimple>');
  const body = p(custom('Bird') + run(' Tail')) + example.repeat(16) + count;
  const { surface, editor, labels, marked } = open(docx(body, tags + names + reading));
  expect(labels().slice(0, 3)).toEqual(['<Bird>', 'Bird', '</Bird>']);
  const sizes = linesOf(surface.layout())
    .flatMap((line) => line.spans)
    .filter((span) => typeof paragraphMarkOf(span) === 'object')
    .map((span) => span.style.fontSizePt);
  expect(sizes).toEqual([13.5, 16.5, 13.5]);
  expect(marked('spelling')).toContain('blubirrd');
  expect(surface.layout().pages.length).toBeGreaterThan(1);
  expect(editor.exec({ type: 'updateFields', scope: 'document' }).ok).toBe(true);
  const bytes = new Uint8Array(await editor.save());
  expect(strFromU8(unzipSync(bytes)['word/document.xml']!)).toMatch(/<w:t[^>]*>1<\/w:t>/);
  expect(open(bytes).labels()).toEqual(labels());
});

test('a proofing mark follows the base word and respects each excluded run', () => {
  const guide =
    '<w:r>' +
    phoneticGuide({ base: run('will') + run('ow', '<w:rPr><w:noProof/></w:rPr>') }) +
    '</w:r>';
  for (const revised of [false, true]) {
    const content = revised ? '<w:ins w:id="4" w:author="A">' + guide + '</w:ins>' : guide;
    const body = p(proof('spellStart') + custom('Name', content) + proof('spellEnd'));
    const { all, marked, labels } = open(docx(body, tags + reading));
    expect(labels()).toEqual(['<Name>', '</Name>']);
    expect(marked('spelling')).toBe('will');
    expect(all('rt [data-docx-proof-error]')).toHaveLength(0);
    if (revised) expect(all('[data-docx-proof-layer="spelling"]')[0]?.textContent).toBe('will');
    expect(open(docx(body, tags + hideSpelling)).marked('spelling')).toBe('');
  }
});

test('a base run can restore proofing inside a group that disables it', () => {
  const hide = '<w:rPr><w:noProof/></w:rPr>';
  const allow = '<w:rPr><w:noProof w:val="0"/></w:rPr>';
  const guide = phoneticGuide({ base: run('will', allow) + run('ow') });
  const body = p(
    proof('gramStart') + '<w:r>' + hide + guide + '</w:r>' + run(' tree', hide) + proof('gramEnd')
  );
  const { marked, all } = open(docx(body));
  expect(marked('grammar')).toBe('will');
  expect(all('rt [data-docx-proof-error]')).toHaveLength(0);
  expect(open(docx(body, hideGrammar)).marked('grammar')).toBe('');
});

test('a prompt in one empty block follows an edit in another paragraph', () => {
  const { surface, labels, editor } = open(docx(custom('Trip', p('') + p(''), 'Choose')));
  expect(labels()).toEqual(['Choose']);
  const at = { paragraphId: surface.session.paragraphIds()[1]!, offset: 0 };
  surface.setSelection({ anchor: at, head: at });
  surface.type('Set');
  surface.flushPendingInput();
  expect(labels()).toEqual([]);
  expect(editor.exec({ type: 'undo' }).ok).toBe(true);
  expect(labels()).toEqual(['Choose']);
});

test('a custom XML element with a field result has content', () => {
  const result = custom(
    'Who',
    '<w:fldSimple w:instr=" MERGEFIELD Name ">' + run('Ada') + '</w:fldSimple>',
    'Enter name'
  );
  const { labels, all } = open(docx(p(result), tags + names));
  expect(labels()).toEqual(['<Who>', '</Who>']);
  expect(all('[data-docx-field]')[0]?.textContent).toBe('Ada');
});

test('a form field keeps the position of each marker inside the buffered result', () => {
  const edge = (type: string) => '<w:r><w:fldChar w:fldCharType="' + type + '"/></w:r>';
  const form =
    edge('begin') +
    '<w:r><w:instrText> FORMTEXT </w:instrText></w:r>' +
    edge('separate') +
    custom('Who', proof('spellStart') + run('Typpo') + proof('spellEnd')) +
    edge('end');
  const { labels, marked, all } = open(docx(p(form), tags));
  expect(labels()).toEqual(['<Who>', '</Who>']);
  expect(marked('spelling')).toBe('Typpo');
  expect(all('[data-docx-xml], [data-docx-proof-error]').map((e) => e.textContent)).toEqual([
    '<Who>',
    'Typpo',
    '</Who>',
  ]);
});

test('underline and strike keep their style under a saved proofing mark', () => {
  const body = p(
    proof('spellStart') +
      run('Start', '<w:rPr><w:u w:val="single" w:color="008000"/></w:rPr>') +
      run('Next', '<w:rPr><w:strike/></w:rPr>') +
      proof('spellEnd')
  );
  const { all } = open(docx(body));
  const [a, b] = all('[data-docx-proof-error]');
  expect(a!.style.textDecorationLine).toBe('');
  expect(a!.querySelector('span')?.style.textDecorationLine).toBe('underline');
  expect(b!.style.textDecorationLine).toBe('');
  expect(b!.querySelector('span')?.style.textDecorationLine).toBe('line-through');
});

test('a block without a paragraph has a visible label but no text of its own', () => {
  const body = p(run('Start')) + custom('Route') + p(run('End'));
  const { labels, surface } = open(docx(body, names + tags));
  expect(labels()).toEqual(['<Route>', 'Route', '</Route>']);
  expect(surface.session.bodyText()).toBe('Start\nEnd');
  surface.selectAll();
  expect(surface.selectedText()).toBe('Start\nEnd');
  expect(open(docx(custom('Empty', '', 'Enter'))).labels()).toEqual(['Enter']);
});

test('a proofing mark can continue into the next paragraph and through a split', () => {
  const body =
    p(run('The ') + proof('gramStart') + run('first')) +
    p(run('other')) +
    p(run('last') + proof('gramEnd') + run(' end'));
  const { marked, surface, editor } = open(docx(body));
  expect(marked('grammar')).toBe('firstotherlast');
  const at = { paragraphId: surface.session.paragraphIds()[1]!, offset: 2 };
  surface.setSelection({ anchor: at, head: at });
  surface.splitParagraph();
  expect(marked('grammar')).toBe('firstotherlast');
  expect(editor.exec({ type: 'undo' }).ok).toBe(true);
  expect(marked('grammar')).toBe('firstotherlast');
});

test('a split cell continues prompts at one offset when a floating drawing forces a new break', () => {
  // w:tbl, w:tr, w:tc (CT_Tbl, CT_Row, CT_Tc, §§17.4.37, 17.4.78, 17.4.65).
  // w:drawing (CT_Drawing, §17.3.3.9) with wp:anchor and wp:wrapNone
  // (CT_Anchor and CT_WrapNone, §§20.4.2.3, 20.4.2.15) prevents line reuse.
  const box = textbox('Note').replace('914400', '38100').replace('457200', '38100');
  const values = Array.from({ length: 24 }, (_, i) => 'Stop' + i);
  const cell = p(
    '<w:pPr><w:widowControl w:val="false"/></w:pPr>' +
      values.map((name) => custom(name)).join('') +
      run('行') +
      box
  );
  const table =
    '<w:tbl><w:tblPr><w:tblW w:w="1700" w:type="dxa"/></w:tblPr>' +
    '<w:tblGrid><w:gridCol w:w="1700"/></w:tblGrid><w:tr><w:tc>' +
    '<w:tcPr><w:tcW w:w="1700" w:type="dxa"/></w:tcPr>' +
    cell +
    '</w:tc></w:tr></w:tbl>';
  const page =
    '<w:sectPr><w:pgSz w:w="5500" w:h="2400"/>' +
    '<w:pgMar w:left="500" w:right="500" w:top="500" w:bottom="500"/></w:sectPr>';
  const { surface } = open(docx(table + p('') + page, names));
  const lines = linesOf(surface.layout());
  const marks = lines
    .flatMap((line) => line.spans)
    .map(paragraphMarkOf)
    .filter((mark) => typeof mark === 'object');
  expect(marks.map((mark) => mark.text)).toEqual(values);
  expect(lines.some((line) => line.spans.some((span) => span.text === '行'))).toBe(true);
});

test('story-level proofing anchors can enclose blocks or pair with an inline anchor', () => {
  const body =
    proof('gramStart') +
    p(run('A')) +
    proof('spellStart') +
    custom('Route', p(run('B') + proof('gramEnd') + run('C'))) +
    p(run('D')) +
    proof('spellEnd') +
    p(run('E') + proof('gramStart') + run('F')) +
    proof('gramEnd') +
    p(run('G'));
  const { marked } = open(docx(body));
  expect(marked('grammar')).toBe('ABF');
  expect(marked('spelling')).toBe('BCD');
});

test('a tracked insertion and a saved spelling wave keep independent decorations', () => {
  // w:ins (CT_RunTrackChange, ECMA-376 Part 1 §17.13.5.18).
  const text = p(
    proof('spellStart') +
      '<w:ins w:id="4" w:author="A">' +
      run('wrng') +
      '</w:ins>' +
      proof('spellEnd')
  );
  const { all } = open(docx(text));
  const marked = all('[data-docx-proof-error="spelling"][data-revision-kind="insert"]');
  expect(marked).toHaveLength(1);
  expect(marked[0]!.querySelector('[data-docx-proof-layer="spelling"]')?.textContent).toBe('wrng');
});

test('nested block controls keep their real XML content when tag labels are visible', () => {
  let body = custom('Trip', p(run('Visible')));
  for (let i = 0; i < 16; i++)
    body = '<w:sdt><w:sdtPr/><w:sdtContent>' + body + '</w:sdtContent></w:sdt>';
  const { surface, labels, all } = open(docx(body, tags));
  expect(labels()).toEqual(['<Trip>', '</Trip>']);
  expect(all('[data-start]').some((node) => node.textContent === 'Visible')).toBe(true);
  surface.selectAll();
  expect(surface.selectedText()).toBe('Visible');
});

test('a removed paragraph mark keeps the XML boundaries of its merged paragraph', () => {
  const deleted = '<w:pPr><w:rPr><w:del w:author="A" w:id="3"/></w:rPr></w:pPr>';
  const block = custom(
    'Trip',
    p(deleted + run('A') + proof('spellStart') + run('B')) +
      p(run('C') + proof('spellEnd') + run('D'))
  );
  const { surface, labels, marked } = open(docx(block, tags));
  for (const mode of ['proposed', 'original', 'all-markup'] as const) {
    surface.setRevisionDisplayMode(mode);
    expect(labels()).toEqual(['<Trip>', '</Trip>']);
    expect(marked('spelling')).toBe('BC');
  }
});

test('a hidden cell mark leaves room for a visible block prompt', () => {
  const table =
    '<w:tbl><w:tblPr/><w:tblGrid><w:gridCol w:w="3500"/></w:tblGrid><w:tr><w:tc>' +
    '<w:tcPr><w:tcW w:w="3500" w:type="dxa"/><w:hideMark/></w:tcPr>' +
    custom('Trip', p(''), 'Choose') +
    '</w:tc></w:tr></w:tbl>';
  const { surface, labels } = open(docx(p(run('Plan')) + table + p('')));
  const line = linesOf(surface.layout()).find((l) =>
    l.spans.some((span) => typeof paragraphMarkOf(span) === 'object')
  );
  expect(labels()).toEqual(['Choose']);
  expect(line?.box.height ?? 0).toBeGreaterThan(0);
});

test('a style separator keeps the next prompt across unequal columns', () => {
  const values = Array.from({ length: 24 }, (_, i) => 'Stop' + i);
  const a = p(
    '<w:pPr><w:widowControl w:val="false"/><w:rPr><w:vanish/><w:specVanish/></w:rPr></w:pPr>' +
      values.map((name) => custom(name)).join('') +
      run('行')
  );
  const b = p(custom('Last') + run('End'));
  const page =
    '<w:sectPr><w:pgSz w:w="5500" w:h="2400"/>' +
    '<w:pgMar w:left="500" w:right="500" w:top="500" w:bottom="500"/>' +
    '<w:cols w:equalWidth="0"><w:col w:w="1700" w:space="200"/><w:col w:w="2600"/></w:cols></w:sectPr>';
  const { labels } = open(docx(a + b + page, names));
  expect(labels()).toEqual([...values, 'Last']);
});

test('proofing endpoints in a simple field stop at the result and preserve its XML labels', () => {
  const result =
    '<w:fldSimple w:instr=" MERGEFIELD Code ">' +
    custom('Code', run('B')) +
    proof('spellEnd') +
    '</w:fldSimple>';
  const { surface, labels, marked } = open(
    docx(p(proof('spellStart') + run('A')) + p(result + run('C')), tags)
  );
  expect(marked('spelling')).toBe('AB');
  expect(labels()).toEqual(['<Code>', '</Code>']);
  surface.selectAll();
  expect(surface.selectedText()).toBe('A\nBC');
});

test('an enclosing XML block finds runs beyond 32 physical XML levels', () => {
  let inner = custom('Path', p(run('Visible')));
  for (let i = 0; i < 30; i++)
    inner = '<w:sdt><w:sdtPr/><w:sdtContent>' + inner + '</w:sdtContent></w:sdt>';
  const { surface, labels } = open(docx(custom('Trip', inner, 'Choose'), tags + names));
  expect(labels()).toEqual(['<Trip>', '<Path>', '</Path>', '</Trip>']);
  surface.selectAll();
  expect(surface.selectedText()).toBe('Visible');
});

test('empty XML blocks with nested markup keep the prompt and the authored children', () => {
  for (const [content, retained] of [
    [custom('Path'), 'w:element="Path"'],
    ['<w:bookmarkStart w:id="0" w:name="Route"/><w:bookmarkEnd w:id="0"/>', 'w:name="Route"'],
    ['<w:sdt><w:sdtPr/><w:sdtContent/></w:sdt>', 'w:sdtContent'],
  ] as const) {
    const body = p(run('Start')) + custom('Trip', content, 'Choose') + p(run('End'));
    const { surface, labels } = open(docx(body));
    expect(labels()).toEqual(['Choose']);
    surface.selectAll();
    expect(surface.copyFlavours().text).toBe('Start\nEnd');
    const saved = surface.session.save();
    const xml = strFromU8(unzipSync(saved)['word/document.xml']!);
    expect(xml).toContain(retained);
    expect(xml.match(/<w:p[ />]/g)).toHaveLength(2);
    expect(open(saved).labels()).toEqual(['Choose']);
  }
});

test('hidden paragraph marks leave both XML edges on the first visible paragraph', () => {
  // w:vanish (CT_OnOff, §17.3.2.41) on w:pPr/w:rPr (CT_ParaRPr, §17.3.1.29).
  const hidden = p('<w:pPr><w:rPr><w:vanish/></w:rPr></w:pPr>');
  for (const last of [run('Visible'), '']) {
    const block = custom('Trip', hidden + hidden + p(last), 'Choose');
    const { surface, labels } = open(docx(p(run('Plan')) + block + p(run('End')), tags));
    expect(labels()).toEqual(last ? ['<Trip>', '</Trip>'] : ['<Trip>', 'Choose', '</Trip>']);
    surface.selectAll();
    expect(surface.selectedText()).toBe(last ? 'Plan\nVisible\nEnd' : 'Plan\n\nEnd');
  }
});

test('a hidden paragraph mark moves visible inline labels without adding a copied line', () => {
  const hidden = '<w:pPr><w:rPr><w:vanish/></w:rPr></w:pPr>';
  const labels = p(hidden + custom('Guide', custom('Day'))) + p(hidden + custom('Path'));
  const body = p(run('Plan')) + labels + p(run('End'));
  for (const [settings, expected] of [
    ['', []],
    [tags, ['<Guide>', '<Day>', '</Day>', '</Guide>', '<Path>', '</Path>']],
    [names, ['Day', 'Guide', 'Path']],
    [
      tags + names,
      ['<Guide>', '<Day>', 'Day', '</Day>', 'Guide', '</Guide>', '<Path>', 'Path', '</Path>'],
    ],
  ] as const) {
    const view = open(docx(body, settings));
    expect(view.labels()).toEqual([...expected]);
    view.surface.selectAll();
    expect(view.surface.copyFlavours().text).toBe('Plan\nEnd');
    expect(open(view.surface.session.save()).labels()).toEqual([...expected]);
  }
});

test('hidden paragraph marks do not expose XML labels inside a hidden revision', () => {
  const deleted = '<w:del w:author="A" w:id="4">' + custom('Guide') + '</w:del>';
  const first = p('<w:pPr><w:rPr><w:vanish/></w:rPr></w:pPr>' + deleted);
  const { surface, labels } = open(docx(first + p(run('Next')), tags + names));
  surface.setRevisionDisplayMode('all-markup');
  expect(labels()).toEqual(['<Guide>', 'Guide', '</Guide>']);
  surface.setRevisionDisplayMode('proposed');
  expect(labels()).toEqual([]);
  surface.setRevisionDisplayMode('original');
  expect(labels()).toEqual(['<Guide>', 'Guide', '</Guide>']);
});

test('labels before a table or merged paragraph add no text positions or copied lines', () => {
  const hidden = p('<w:pPr><w:rPr><w:vanish/></w:rPr></w:pPr>' + custom('Guide'));
  const table =
    '<w:tbl><w:tblPr/><w:tblGrid><w:gridCol w:w="3500"/></w:tblGrid><w:tr><w:tc>' +
    p(run('Cell')) +
    '</w:tc></w:tr></w:tbl>';
  const removed = '<w:pPr><w:rPr><w:del w:author="A" w:id="3"/></w:rPr></w:pPr>';
  const joined = p(removed + run('First')) + p(run('Last'));
  for (const [next, expected] of [
    [table, 'Cell'],
    [joined, 'FirstLast'],
  ] as const) {
    const body = p(run('Plan')) + hidden + next + p(run('End'));
    for (const setting of ['', tags + names]) {
      const { surface, labels } = open(docx(body, setting));
      surface.setRevisionDisplayMode('proposed');
      expect(labels()).toEqual(setting ? ['<Guide>', 'Guide', '</Guide>'] : []);
      surface.selectAll();
      expect(surface.selectedText()).toBe('Plan\n' + expected + '\nEnd');
      expect(surface.copyFlavours().text).toBe('Plan\n' + expected + '\nEnd');
    }
  }
});

const tableGrid =
  '<w:tblPr><w:tblW w:type="dxa" w:w="8000"/><w:tblLayout w:type="fixed"/></w:tblPr>' +
  '<w:tblGrid><w:gridCol w:w="4000"/><w:gridCol w:w="4000"/></w:tblGrid>';
const tableCell = (content: string) => '<w:tc><w:tcPr/>' + content + '</w:tc>';

test('a vertical merge at either row edge keeps both XML tags beside visible text', () => {
  const merge = (start: boolean) =>
    '<w:tc><w:tcPr>' +
    (start ? '<w:vMerge w:val="restart"/>' : '<w:vMerge/>') +
    '</w:tcPr>' +
    p(start ? run('Route') : '') +
    '</w:tc>';
  for (const left of [false, true]) {
    const row = (start: boolean) => {
      const other = tableCell(p(run(start ? 'Opens' : 'Noon')));
      return '<w:tr>' + (left ? merge(start) + other : other + merge(start)) + '</w:tr>';
    };
    const body =
      '<w:tbl>' + tableGrid + row(true) + custom('Hours', row(false)) + '</w:tbl>' + p(run('End'));
    const { surface, labels } = open(docx(body, tags));
    expect(labels()).toEqual(['<Hours>', '</Hours>']);
    const point = { paragraphId: surface.session.paragraphIds()[left ? 3 : 2]!, offset: 1 };
    surface.setSelection({ anchor: point, head: point });
    surface.type('x');
    expect(labels()).toEqual(['<Hours>', '</Hours>']);
  }
});

test('XML rows and cells keep text, labels, and selection in reading order', async () => {
  const cells = custom('Gate', tableCell(p(run('North'))), 'Choose') + tableCell(p(run('Noon')));
  const body =
    '<w:tbl>' +
    tableGrid +
    custom('Hours', '<w:tr>' + cells + '</w:tr>') +
    '<w:tr>' +
    tableCell(p(run('West'))) +
    tableCell(p(run('Dusk'))) +
    '</w:tr>' +
    '</w:tbl>' +
    p(run('End'));
  const { surface, editor, labels, all } = open(docx(body, tags + names));
  const order = ['North', 'Noon', 'West', 'Dusk', 'End'];
  expect(labels()).toEqual(['<Hours>', '<Gate>', '</Gate>', '</Hours>']);
  expect(
    all('[data-start]')
      .map((node) => node.textContent)
      .join('')
  ).toBe(order.join(''));
  expect(editor.findMatches('North')).toHaveLength(1);
  expect(editor.findMatches('Hours')).toHaveLength(0);
  surface.selectAll();
  expect(surface.selectedText()).toBe(order.join('\n'));
  expect(surface.copyFlavours().text).toBe(order.join('\n'));
  const point = { paragraphId: surface.session.paragraphIds()[0]!, offset: 2 };
  surface.setSelection({ anchor: point, head: point });
  expect(editor.exec({ type: 'insertText', text: 'X' }).ok).toBe(true);
  expect(surface.session.bodyText()).toBe('NoXrth\nNoon\nWest\nDusk\nEnd');
  expect(editor.exec({ type: 'undo' }).ok).toBe(true);
  expect(surface.session.bodyText()).toBe(order.join('\n'));
  expect(editor.exec({ type: 'redo' }).ok).toBe(true);
  const bytes = new Uint8Array(await editor.save());
  const reopened = open(bytes);
  expect(reopened.surface.session.bodyText()).toBe('NoXrth\nNoon\nWest\nDusk\nEnd');
  expect(reopened.labels()).toEqual(['<Hours>', '<Gate>', '</Gate>', '</Hours>']);
  const printed = openDocumentForExport(bytes);
  if (!printed.ok) throw new Error(printed.reason);
  try {
    const lines = linesOf(await printed.session.layout());
    expect(lines.flatMap((line) => line.spans.map((span) => span.text)).join('')).toBe(
      'NoXrthNoonWestDuskEnd'
    );
  } finally {
    printed.session.dispose();
  }
});

test('typing inside an empty XML cell removes only its prompt', () => {
  const cell = custom('Gate', tableCell('<w:p/>'));
  const body =
    '<w:tbl>' +
    tableGrid +
    '<w:tr>' +
    cell +
    tableCell(p(run('Noon'))) +
    '</w:tr></w:tbl>' +
    p(run('End'));
  const { surface, labels } = open(docx(body, names + tags));
  expect(labels()).toEqual(['<Gate>', 'Gate', '</Gate>']);
  expect(surface.session.bodyText()).toBe('\nNoon\nEnd');
  const point = { paragraphId: surface.session.paragraphIds()[0]!, offset: 0 };
  surface.setSelection({ anchor: point, head: point });
  surface.type('West');
  surface.flushPendingInput();
  expect(labels()).toEqual(['<Gate>', '</Gate>']);
  expect(surface.session.bodyText()).toBe('West\nNoon\nEnd');
});

test('wrapped rows remain editable without XML tags and respect a control lock', () => {
  for (const locked of [false, true]) {
    const lock = locked ? '<w:lock w:val="contentLocked"/>' : '';
    const cells = tableCell(p(run('North'))) + tableCell(p(run('Noon')));
    const row =
      '<w:sdt><w:sdtPr>' +
      lock +
      '</w:sdtPr><w:sdtContent>' +
      custom('Gate', '<w:tr>' + cells + '</w:tr>') +
      '</w:sdtContent></w:sdt>';
    const { surface, editor, labels } = open(
      docx('<w:tbl>' + tableGrid + custom('Hours', row) + '</w:tbl>' + p(run('End')))
    );
    expect(labels()).toEqual([]);
    expect(surface.session.bodyText()).toBe('North\nNoon\nEnd');
    const point = { paragraphId: surface.session.paragraphIds()[1]!, offset: 1 };
    surface.setSelection({ anchor: point, head: point });
    const insert = { type: 'insertText', text: 'X' } as const;
    expect(editor.can(insert).ok).toBe(!locked);
    expect(editor.exec(insert).ok).toBe(!locked);
    expect(surface.session.bodyText()).toBe(locked ? 'North\nNoon\nEnd' : 'North\nNXoon\nEnd');
  }
});

test('row and column commands cannot drop a row inside custom XML', () => {
  const row = (a: string, b: string) =>
    '<w:tr>' + tableCell(p(run(a))) + tableCell(p(run(b))) + '</w:tr>';
  const body =
    '<w:tbl>' +
    tableGrid +
    row('West', 'Dusk') +
    custom('Hours', row('North', 'Noon')) +
    '</w:tbl>' +
    p(run('End'));
  const { surface, editor } = open(docx(body));
  const point = { paragraphId: surface.session.paragraphIds()[0]!, offset: 1 };
  surface.setSelection({ anchor: point, head: point });
  const original = surface.session.part();
  for (const command of [
    { type: 'deleteColumn' },
    { type: 'insertColumn', where: 'right' },
    { type: 'moveColumn', direction: 'right' },
    { type: 'toggleHeaderRow' },
  ] as const) {
    expect(editor.can(command).ok).toBe(false);
    expect(editor.exec(command).ok).toBe(false);
    expect(surface.session.part()).toBe(original);
  }
  const remove = { type: 'deleteRow' } as const;
  expect(editor.can(remove).ok).toBe(true);
  expect(editor.exec(remove).ok).toBe(true);
  expect(surface.session.bodyText()).toBe('North\nNoon\nEnd');
  expect(editor.can(remove).ok).toBe(false);
  expect(editor.exec(remove).ok).toBe(false);
  expect(editor.exec({ type: 'undo' }).ok).toBe(true);
  expect(surface.session.bodyText()).toBe('West\nDusk\nNorth\nNoon\nEnd');
  surface.setSelection({ anchor: point, head: point });
  expect(editor.exec({ type: 'selectTableRegion', region: 'column' }).ok).toBe(true);
  expect(surface.selectedText()).toBe('West\nNorth');
  expect(editor.exec({ type: 'deleteColumn' }).ok).toBe(false);
  expect(surface.session.part()).toBe(original);
  expect(editor.exec({ type: 'deleteRow' }).ok).toBe(false);
  expect(surface.session.part()).toBe(original);
  expect(editor.exec({ type: 'deleteTable' }).ok).toBe(true);
  expect(surface.session.bodyText()).toBe('End');
  expect(editor.exec({ type: 'undo' }).ok).toBe(true);
  expect(surface.session.bodyText()).toBe('West\nDusk\nNorth\nNoon\nEnd');
});

test('row moves identify the wrapper for the caret, the row handle, and a drop', () => {
  const row = (a: string) =>
    '<w:tr>' + tableCell(p(run(a))) + tableCell(p(run('Noon'))) + '</w:tr>';
  const wrapped = custom('Hours', row('North'));
  const { surface, editor } = open(
    docx('<w:tbl>' + tableGrid + row('West') + row('East') + wrapped + '</w:tbl>' + p(run('End')))
  );
  const part = surface.session.part();
  const reason = { ok: false, code: 'unsupported', reason: MOVE_ROWS_WRAPPED };
  const command = { type: 'moveRow', direction: 'down' } as const;
  const point = { paragraphId: surface.session.paragraphIds()[0]!, offset: 1 };
  surface.setSelection({ anchor: point, head: point });
  expect(editor.can(command)).toMatchObject(reason);
  expect(editor.exec(command)).toMatchObject(reason);
  const column = { type: 'moveColumn', direction: 'right' } as const;
  const wrappedReason = {
    ok: false,
    code: 'unsupported',
    reason: expect.stringContaining('custom XML'),
  };
  expect(editor.can(column)).toMatchObject(wrappedReason);
  expect(editor.exec(column)).toMatchObject(wrappedReason);
  const layout = surface.layout();
  let checked = 0;
  visitTableOccurrences(layout, (ref) => {
    const target = tableRowOccurrenceTargetFrom(layout.revision, ref);
    expect(editor.can({ ...command, target })).toMatchObject(reason);
    expect(planRowDrop({ part, visualRtl: false }, target.tableId, target.rowId, 0)).toMatchObject(
      reason
    );
    if (ref.rowIndex === 2) {
      expect(editor.can({ type: 'insertRow', where: 'above', target })).toMatchObject(
        wrappedReason
      );
      const gridId = ref.row.cells[0]!.gridColumnId!;
      expect(planColumnDrop({ part, visualRtl: false }, target.tableId, gridId, 2)).toMatchObject(
        wrappedReason
      );
      expect(
        planTableRowHeightResize(
          {
            part,
            layout,
            selection: surface.state().selection,
            storeRevision: layout.revision,
            cellSelection: null,
            themeColors: [],
            editable: true,
            viewing: false,
          },
          target,
          720
        )
      ).toMatchObject(wrappedReason);
    }
    checked += 1;
  });
  expect(checked).toBe(3);
  expect(surface.session.part()).toBe(part);
});

test('row insertion uses the selected edge when the second row is inside custom XML', () => {
  const row = (a: string, b: string) =>
    '<w:tr>' + tableCell(p(run(a))) + tableCell(p(run(b))) + '</w:tr>';
  const body =
    '<w:tbl>' +
    tableGrid +
    row('West', 'Dusk') +
    custom('Hours', row('North', 'Noon')) +
    '</w:tbl>' +
    p(run('End'));
  for (const [first, last] of [
    [0, 1],
    [1, 0],
  ] as const) {
    const { surface, editor } = open(docx(body));
    selectCellRectangle(surface, { row: first, column: 0 }, { row: last, column: 0 });
    expect(surface.selectedText()).toBe('West\nNorth');
    const before = surface.session.part();
    const below = { type: 'insertRow', where: 'below' } as const;
    const reason = {
      ok: false,
      code: 'unsupported',
      reason: expect.stringContaining('custom XML'),
    };
    expect(editor.can(below)).toMatchObject(reason);
    expect(editor.exec(below)).toMatchObject(reason);
    expect(surface.session.part()).toBe(before);
    expect(editor.exec({ type: 'insertRow', where: 'above' }).ok).toBe(true);
    expect(surface.session.bodyText()).toBe('\n\nWest\nDusk\nNorth\nNoon\nEnd');
    expect(editor.exec({ type: 'undo' }).ok).toBe(true);
    expect(surface.session.bodyText()).toBe('West\nDusk\nNorth\nNoon\nEnd');
  }
});

test('moving rows includes a row selected through its custom XML cell', async () => {
  const row = (name: string, wrapped = false) => {
    const cell = tableCell(p(run(name)));
    return (
      '<w:tr>' +
      (wrapped ? custom('Gate', cell) : cell) +
      tableCell(p(run(name.toLowerCase()))) +
      '</w:tr>'
    );
  };
  const body =
    '<w:tbl>' + tableGrid + row('A') + row('B', true) + row('C') + '</w:tbl>' + p(run('End'));
  for (const [a, b, direction, expected] of [
    [0, 1, 'down', 'C\nc\nA\na\nB\nb\nEnd'],
    [2, 1, 'up', 'B\nb\nC\nc\nA\na\nEnd'],
  ] as const) {
    const { surface, editor } = open(docx(body, tags));
    selectCellRectangle(surface, { row: a, column: 0 }, { row: b, column: 0 });
    const command = { type: 'moveRow', direction } as const;
    expect(editor.can(command).ok).toBe(true);
    expect(editor.exec(command).ok).toBe(true);
    expect(surface.session.bodyText()).toBe(expected);
    const reopened = open(new Uint8Array(await editor.save()));
    expect(reopened.surface.session.bodyText()).toBe(expected);
    expect(reopened.labels()).toEqual(['<Gate>', '</Gate>']);
    expect(editor.exec({ type: 'undo' }).ok).toBe(true);
    expect(surface.session.bodyText()).toBe('A\na\nB\nb\nC\nc\nEnd');
    expect(editor.exec({ type: 'redo' }).ok).toBe(true);
    expect(surface.session.bodyText()).toBe(expected);
  }
});
