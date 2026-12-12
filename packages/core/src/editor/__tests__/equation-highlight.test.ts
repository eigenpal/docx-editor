// A highlight over a selection that holds an equation (`m:oMath`, ECMA-376 Part 1, 22.1.2.77)
// reaches the equation's math runs (`m:r`, 22.1.2.87): each takes `w:highlight` (17.3.2.15)
// in its `w:rPr`, after its `m:rPr`. A selected equation also gets a selection band.
import { GlobalRegistrator } from '@happy-dom/global-registrator';
if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();

import { afterEach, expect, test } from 'bun:test';
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate';
import { createDocxEditor, type DocxEditorInstance } from '../docx-editor.ts';
import { selectionMarkRects } from '../../layout/selection-rects.ts';
import { stubReviewModule } from './review-test-module.ts';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const M = 'http://schemas.openxmlformats.org/officeDocument/2006/math';
const CT = 'http://schemas.openxmlformats.org/package/2006/content-types';
const REL = 'http://schemas.openxmlformats.org/package/2006/relationships';
const OD = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument';

function docx(body: string): Uint8Array {
  return zipSync({
    '[Content_Types].xml': strToU8(
      `<Types xmlns="${CT}"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>` +
        '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>'
    ),
    '_rels/.rels': strToU8(
      `<Relationships xmlns="${REL}"><Relationship Id="rId1" Type="${OD}" Target="word/document.xml"/></Relationships>`
    ),
    'word/document.xml': strToU8(
      `<w:document xmlns:w="${W}" xmlns:m="${M}"><w:body>${body}</w:body></w:document>`
    ),
  });
}

const text = (value: string) => `<w:r><w:t xml:space="preserve">${value}</w:t></w:r>`;
/** "x" with a math style, then a fraction a/b: three math runs. */
const EQUATION =
  '<m:oMath><m:r><m:rPr><m:sty m:val="p"/></m:rPr><m:t>x</m:t></m:r>' +
  '<m:f><m:num><m:r><m:t>a</m:t></m:r></m:num><m:den><m:r><m:t>b</m:t></m:r></m:den></m:f>' +
  '</m:oMath>';

/** A fraction a/b with default formatting, which compact text can edit. */
const PLAIN =
  '<m:oMath><m:f><m:num><m:r><m:t>a</m:t></m:r></m:num><m:den><m:r><m:t>b</m:t></m:r></m:den></m:f></m:oMath>';

const editors: { editor: DocxEditorInstance; container: HTMLElement }[] = [];
afterEach(() => {
  for (const { editor, container } of editors.splice(0)) {
    editor.destroy();
    container.remove();
  }
});

function open(body: string): DocxEditorInstance {
  const container = document.createElement('div');
  document.body.append(container);
  const editor = createDocxEditor({
    container,
    document: docx(body),
    author: 'Reviewer',
    modules: [stubReviewModule()],
  });
  if (!editor.surface) throw new Error('surface failed to mount');
  editors.push({ editor, container });
  return editor;
}

function selectWholeParagraph(editor: DocxEditorInstance): void {
  editor.surface!.selectAll();
}

/** Each math run of the saved document as its children's names, with `w:highlight` values. */
async function savedMathRuns(editor: DocxEditorInstance): Promise<string[]> {
  const xml = strFromU8(unzipSync(new Uint8Array(await editor.save()))['word/document.xml']!);
  return [...xml.matchAll(/<m:r>(.*?)<\/m:r>/g)].map((match) =>
    [...match[1]!.matchAll(/<(m:rPr|w:rPr|m:t)\b|<w:highlight w:val="(\w+)"/g)]
      .map((part) => (part[2] ? `highlight=${part[2]}` : part[1]!))
      .join(' ')
  );
}

const highlight = (editor: DocxEditorInstance, value: string) =>
  editor.exec({ type: 'setMarkAttr', mark: 'highlight', attr: 'val', value });

test('a highlight over a line reaches the math runs of its equation', async () => {
  const editor = open(`<w:p>${text('Ratio ')}${EQUATION}${text(' end')}</w:p>`);
  selectWholeParagraph(editor);
  expect(highlight(editor, 'yellow')).toMatchObject({ ok: true });
  expect(await savedMathRuns(editor)).toEqual([
    'm:rPr w:rPr highlight=yellow m:t',
    'w:rPr highlight=yellow m:t',
    'w:rPr highlight=yellow m:t',
  ]);
  // One undo step takes the text and the equation back together.
  expect(editor.exec({ type: 'undo' }).ok).toBe(true);
  expect(await savedMathRuns(editor)).toEqual(['m:rPr m:t', 'm:t', 'm:t']);
  expect(editor.exec({ type: 'redo' }).ok).toBe(true);
  expect(await savedMathRuns(editor)).toEqual([
    'm:rPr w:rPr highlight=yellow m:t',
    'w:rPr highlight=yellow m:t',
    'w:rPr highlight=yellow m:t',
  ]);
});

test("no highlight removes the math runs' own highlight and keeps their other properties", async () => {
  const fonts = '<w:rPr><w:rFonts w:ascii="Cambria Math" w:hAnsi="Cambria Math"/></w:rPr>';
  const editor = open(
    `<w:p>${text('Ratio ')}<m:oMath><m:r>${fonts}<m:t>x</m:t></m:r><m:r><m:t>y</m:t></m:r></m:oMath></w:p>`
  );
  selectWholeParagraph(editor);
  highlight(editor, 'yellow');
  expect(highlight(editor, 'none')).toMatchObject({ ok: true });
  // `none` would count as formatting: the math runs lose the property instead. The emptied
  // `w:rPr` stays, so a concurrent write merges into it.
  expect(await savedMathRuns(editor)).toEqual(['w:rPr m:t', 'w:rPr m:t']);
  const xml = strFromU8(unzipSync(new Uint8Array(await editor.save()))['word/document.xml']!);
  expect(xml).toContain(
    '<m:r><w:rPr><w:rFonts w:ascii="Cambria Math" w:hAnsi="Cambria Math"/></w:rPr><m:t>x</m:t></m:r>'
  );
});

/** The equation at the start of the first paragraph's equation, as the popover reads it. */
function equationAt(editor: DocxEditorInstance, offset: number) {
  const paragraphId = editor.surface!.session.paragraphIds()[0]!;
  editor.surface!.setSelection({
    anchor: { paragraphId, offset },
    head: { paragraphId, offset },
  });
  return editor.surface!.equations.equationAtCaret()!;
}

test('no highlight over a plain equation leaves it as it is, and compact editing stays on', async () => {
  const editor = open(`<w:p>${text('Ratio ')}${PLAIN}${text(' end')}</w:p>`);
  const before = await savedEquation(editor);
  expect(equationAt(editor, 6).linear).not.toBe('');
  selectWholeParagraph(editor);
  highlight(editor, 'none');
  expect(await savedEquation(editor)).toBe(before);
  expect(equationAt(editor, 6).linear).not.toBe('');
});

test('a highlighted equation turns compact editing off until the highlight is removed', () => {
  const editor = open(`<w:p>${text('Ratio ')}${PLAIN}</w:p>`);
  const linear = equationAt(editor, 6).linear;
  expect(linear).not.toBe('');
  selectWholeParagraph(editor);
  highlight(editor, 'yellow');
  // A formatted equation refuses compact replacement rather than drop its formatting.
  expect(equationAt(editor, 6).linear).toBe('');
  selectWholeParagraph(editor);
  highlight(editor, 'none');
  expect(equationAt(editor, 6).linear).toBe(linear);
});

test('a selection that covers part of an equation leaves it alone', async () => {
  const editor = open(`<w:p>${text('Ratio ')}${EQUATION}${text(' end')}</w:p>`);
  const paragraphId = editor.surface!.session.paragraphIds()[0]!;
  // "Ratio" only: the equation atom is outside the range.
  editor.surface!.setSelection({
    anchor: { paragraphId, offset: 0 },
    head: { paragraphId, offset: 5 },
  });
  highlight(editor, 'yellow');
  expect(await savedMathRuns(editor)).toEqual(['m:rPr m:t', 'm:t', 'm:t']);
});

test('an equation inside a tracked insertion keeps its runs as they are', async () => {
  // `w:ins` (17.13.5.18): a format there would need a tracked record inside the equation.
  const editor = open(
    `<w:p>${text('Ratio ')}<w:ins w:id="1" w:author="Ada" w:date="2026-01-01T00:00:00Z">` +
      `${EQUATION}</w:ins>${text(' end')}</w:p>`
  );
  selectWholeParagraph(editor);
  highlight(editor, 'yellow');
  expect(await savedMathRuns(editor)).toEqual(['m:rPr m:t', 'm:t', 'm:t']);
});

test('a display equation takes the highlight in each of its math runs', async () => {
  const editor = open(`<w:p><m:oMathPara>${EQUATION}</m:oMathPara></w:p>`);
  selectWholeParagraph(editor);
  expect(highlight(editor, 'green')).toMatchObject({ ok: true });
  expect(await savedMathRuns(editor)).toEqual([
    'm:rPr w:rPr highlight=green m:t',
    'w:rPr highlight=green m:t',
    'w:rPr highlight=green m:t',
  ]);
});

test('a selection over an equation draws a band over it; a caret draws none', () => {
  const editor = open(`<w:p>${text('Ratio ')}${EQUATION}${text(' end')}</w:p>`);
  const surface = editor.surface!;
  const layout = surface.publishedLayout();
  const paragraphId = surface.session.paragraphIds()[0]!;
  const order = surface.session.paragraphIds();
  const span = layout.pages[0]!.fragments.flatMap((fragment) =>
    fragment.kind === 'paragraph'
      ? fragment.lines.flatMap((line) => line.spans.filter((candidate) => candidate.equation))
      : []
  )[0]!;
  const at = (start: number, end: number) =>
    selectionMarkRects(
      layout,
      { anchor: { paragraphId, offset: start }, head: { paragraphId, offset: end } },
      order
    );
  const bands = at(0, span.range.end + 2);
  expect(bands).toHaveLength(1);
  expect(bands[0]!.x).toBeCloseTo(span.box.x, 6);
  expect(bands[0]!.width).toBeCloseTo(span.box.width, 6);
  // A range that stops before the equation draws nothing: native selection shows the text.
  expect(at(0, span.range.start)).toEqual([]);
  expect(at(span.range.start, span.range.start)).toEqual([]);
});

const containerOf = (editor: DocxEditorInstance) =>
  editors.find((entry) => entry.editor === editor)!.container;

/** The fill of each painted equation's line extent, or '' for none. */
function equationFills(editor: DocxEditorInstance): string[] {
  return [...containerOf(editor).querySelectorAll<HTMLElement>('.docx-equation-hit')].map(
    (hit) => hit.style.backgroundColor
  );
}

test('an equation whose runs share one highlight fills its whole extent', () => {
  // A delimiter (`m:d`, 22.1.2.24) adds fence parts beside the highlighted runs.
  const delimited =
    '<m:oMath><m:d><m:e><m:r><m:t>a</m:t></m:r><m:r><m:t>+</m:t></m:r>' +
    '<m:r><m:t>b</m:t></m:r></m:e></m:d></m:oMath>';
  const editor = open(`<w:p>${text('Ratio ')}${EQUATION}${text(' and ')}${delimited}</w:p>`);
  expect(equationFills(editor)).toEqual(['', '']);
  selectWholeParagraph(editor);
  highlight(editor, 'yellow');
  expect(equationFills(editor)).toEqual(['#ffff00', '#ffff00']);
  const hit = containerOf(editor).querySelector<HTMLElement>('.docx-equation-hit')!;
  // Marked as highlighted body text is, so dark mode keeps the authored color.
  expect(hit.dataset.highlight).toBe('yellow');
});

test('an equation with runs of different fills keeps each fill on its own runs', () => {
  const mixed =
    '<m:oMath><m:r><w:rPr><w:highlight w:val="yellow"/></w:rPr><m:t>x</m:t></m:r>' +
    '<m:r><m:t>=</m:t></m:r></m:oMath>';
  const editor = open(`<w:p>${text('Ratio ')}${mixed}</w:p>`);
  expect(equationFills(editor)).toEqual(['']);
});

/** The `m:oMath` of the saved first paragraph. */
async function savedEquation(editor: DocxEditorInstance): Promise<string> {
  const xml = strFromU8(unzipSync(new Uint8Array(await editor.save()))['word/document.xml']!);
  return /<m:oMath>.*?<\/m:oMath>/.exec(xml)![0];
}

test('each structure takes the highlight in its control properties, last in its properties', async () => {
  // `m:d` (22.1.2.24) without `m:dPr` gets one; `m:nary` keeps its `m:chr` before `m:ctrlPr`
  // (22.1.2.23), which is the last child of a structure's property element.
  const editor = open(
    `<w:p>${text('Sum ')}<m:oMath><m:d><m:e><m:r><m:t>a</m:t></m:r></m:e></m:d>` +
      '<m:nary><m:naryPr><m:chr m:val="∑"/></m:naryPr><m:sub/><m:sup/><m:e><m:r><m:t>x</m:t></m:r></m:e></m:nary>' +
      '</m:oMath></w:p>'
  );
  selectWholeParagraph(editor);
  highlight(editor, 'yellow');
  const control = '<m:ctrlPr><w:rPr><w:highlight w:val="yellow"/></w:rPr></m:ctrlPr>';
  const equation = await savedEquation(editor);
  expect(equation).toContain(`<m:d><m:dPr>${control}</m:dPr><m:e>`);
  expect(equation).toContain(`<m:naryPr><m:chr m:val="∑"/>${control}</m:naryPr>`);
  // No highlight takes the control properties away again, and keeps the other properties.
  highlight(editor, 'none');
  const cleared = await savedEquation(editor);
  expect(cleared).not.toContain('w:highlight');
  expect(cleared).toContain('<m:naryPr><m:chr m:val="∑"/><m:ctrlPr><w:rPr/></m:ctrlPr></m:naryPr>');
  // Undo takes back both writes.
  editor.exec({ type: 'undo' });
  editor.exec({ type: 'undo' });
  expect(await savedEquation(editor)).not.toContain('m:ctrlPr');
});

test('a structure whose control properties hold a tracked change keeps them', async () => {
  const tracked =
    '<m:ctrlPr><w:ins w:author="Ada" w:date="2026-01-01T00:00:00Z" w:id="7">' +
    '<w:rPr><w:b/></w:rPr></w:ins></m:ctrlPr>';
  const editor = open(
    `<w:p>${text('Sum ')}<m:oMath><m:d><m:dPr>${tracked}</m:dPr>` +
      '<m:e><m:r><m:t>a</m:t></m:r></m:e></m:d></m:oMath></w:p>'
  );
  selectWholeParagraph(editor);
  highlight(editor, 'yellow');
  const equation = await savedEquation(editor);
  expect(equation).toContain(`<m:dPr>${tracked}</m:dPr>`);
  expect(equation).toContain('<m:r><w:rPr><w:highlight w:val="yellow"/></w:rPr><m:t>a</m:t></m:r>');
});

test('a highlight with change tracking on leaves the equation as it is', async () => {
  // A tracked format records `w:rPrChange` (17.13.5.31), which this does not author in math.
  const editor = open(`<w:p>${text('Ratio ')}${EQUATION}${text(' end')}</w:p>`);
  expect(editor.exec({ type: 'setEditingMode', mode: 'suggesting' }).ok).toBe(true);
  selectWholeParagraph(editor);
  highlight(editor, 'yellow');
  const xml = strFromU8(unzipSync(new Uint8Array(await editor.save()))['word/document.xml']!);
  expect(xml).toContain('w:rPrChange');
  expect(await savedMathRuns(editor)).toEqual(['m:rPr m:t', 'm:t', 'm:t']);
  expect(await savedEquation(editor)).not.toContain('m:ctrlPr');
});

test('a highlight over an equation alone with change tracking on changes nothing', async () => {
  const editor = open(`<w:p>${text('Ratio ')}${PLAIN}${text(' end')}</w:p>`);
  expect(editor.exec({ type: 'setEditingMode', mode: 'suggesting' }).ok).toBe(true);
  const paragraphId = editor.surface!.session.paragraphIds()[0]!;
  editor.surface!.setSelection({
    anchor: { paragraphId, offset: 6 },
    head: { paragraphId, offset: 7 },
  });
  const before = await savedEquation(editor);
  expect(highlight(editor, 'yellow')).toMatchObject({ changed: false });
  expect(await savedEquation(editor)).toBe(before);
  // No empty step lands on the undo stack.
  expect(editor.exec({ type: 'undo' })).toMatchObject({ ok: false, reason: 'nothing to undo' });
});
