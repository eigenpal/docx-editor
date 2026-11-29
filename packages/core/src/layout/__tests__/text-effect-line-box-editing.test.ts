// A line that a text shadow (`w14:shadow`, an extension child of `w:rPr`, CT_RPr, ECMA-376
// Part 1 17.3.2.28) makes taller, edited in a live session.
//
// Typing in and beside the shadowed run must leave the incremental layout equal to the layout
// of the same bytes opened again, the caret must stay on the taller line, and undo must give
// the first layout back. `text-effect-line-box.test.ts` holds the caret and selection geometry.

import { GlobalRegistrator } from '@happy-dom/global-registrator';
if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();

import { afterEach, describe, expect, test } from 'bun:test';
import { strToU8, zipSync } from 'fflate';
import { createDocxEditor, type DocxEditorInstance } from '../../editor/docx-editor.ts';
import { caretAt } from '../semantic-interaction.ts';
import { linesOf } from '../semantic-records.ts';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const W14 = 'http://schemas.microsoft.com/office/word/2010/wordml';
const CT = 'http://schemas.openxmlformats.org/package/2006/content-types';
const REL = 'http://schemas.openxmlformats.org/package/2006/relationships';
const OD = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument';

// An 8pt blur with a 3pt offset that points down and right.
const SHADOW =
  '<w14:shadow w14:blurRad="101600" w14:dist="38100" w14:dir="2700000" w14:sx="100000" ' +
  'w14:sy="100000" w14:kx="0" w14:ky="0" w14:algn="tl"><w14:srgbClr w14:val="000000"/></w14:shadow>';
const SPACING =
  '<w:pPr><w:spacing w:before="0" w:after="0" w:line="240" w:lineRule="auto"/></w:pPr>';
const run = (text: string, rPr = '') =>
  `<w:r><w:rPr><w:sz w:val="28"/>${rPr}</w:rPr><w:t xml:space="preserve">${text}</w:t></w:r>`;
const body = (effect: string) =>
  `<w:p>${SPACING}${run('Plain ')}${run('shadowed', effect)}${run(' words')}</w:p>` +
  `<w:p>${SPACING}${run('Next paragraph')}</w:p>` +
  '<w:sectPr><w:pgSz w:w="12240" w:h="15840"/>' +
  '<w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440"/></w:sectPr>';

function docx(content: string): Uint8Array {
  return zipSync({
    '[Content_Types].xml': strToU8(
      `<Types xmlns="${CT}">` +
        '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
        '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>' +
        '</Types>'
    ),
    '_rels/.rels': strToU8(
      `<Relationships xmlns="${REL}"><Relationship Id="rId1" Type="${OD}" Target="word/document.xml"/></Relationships>`
    ),
    'word/document.xml': strToU8(
      `<w:document xmlns:w="${W}" xmlns:w14="${W14}"><w:body>${content}</w:body></w:document>`
    ),
  });
}

const open: DocxEditorInstance[] = [];
const containers = new WeakMap<DocxEditorInstance, HTMLElement>();

afterEach(() => {
  for (const editor of open.splice(0)) editor.destroy();
});

function mount(bytes: Uint8Array): DocxEditorInstance {
  const container = document.createElement('div');
  const editor = createDocxEditor({ container, document: bytes });
  open.push(editor);
  containers.set(editor, container);
  if (!editor.surface) throw new Error('surface failed to mount');
  return editor;
}

/** Every line as `[y, height, baseline]` and every span as `[text, x]`, in thousandths of a point. */
const placed = (editor: DocxEditorInstance) =>
  linesOf(editor.surface!.layout()).map((line) => ({
    line: [line.box.y, line.box.height, line.baseline].map((value) => Math.round(value * 1000)),
    spans: line.spans.map((span) => [span.text, Math.round(span.box.x * 1000)] as const),
  }));
const lineAt = (editor: DocxEditorInstance, index: number) =>
  linesOf(editor.surface!.layout())[index]!;
const firstParagraph = (editor: DocxEditorInstance) => editor.surface!.session.paragraphIds()[0]!;

function typeAt(editor: DocxEditorInstance, offset: number, text: string): void {
  const position = { paragraphId: firstParagraph(editor), offset };
  editor.surface!.setSelection({ anchor: position, head: position });
  editor.surface!.type(text);
}

describe('a line with shadowed text in a live session', () => {
  test('the shadow makes the line taller and moves the next paragraph down', () => {
    const plain = mount(docx(body('')));
    const lit = mount(docx(body(SHADOW)));
    const grown = lineAt(lit, 0).box.height - lineAt(plain, 0).box.height;
    // 14pt text: an 8pt blur reaches 2.54pt on each side.
    expect(grown).toBeCloseTo(2 * 8 * Math.pow(14 / 72, 0.7), 3);
    expect(lineAt(lit, 1).box.y - lineAt(plain, 1).box.y).toBeCloseTo(grown, 3);
    expect(lineAt(lit, 1).box.height).toBeCloseTo(lineAt(plain, 1).box.height, 5);
  });

  for (const [name, offset] of [
    ['before the shadowed run', 3],
    ['inside the shadowed run', 9],
    ['after the shadowed run', 16],
  ] as const) {
    test(`typing ${name} equals the same bytes opened again, and undo restores it`, async () => {
      const editor = mount(docx(body(SHADOW)));
      const original = placed(editor);
      typeAt(editor, offset, 'xy');
      const incremental = placed(editor);
      expect(incremental).not.toEqual(original);
      // The line keeps its shadow room while its text changes.
      expect(incremental[0]!.line).toEqual(original[0]!.line);
      const reopened = mount(new Uint8Array(await editor.save()));
      expect(incremental).toEqual(placed(reopened));
      const caret = caretAt(editor.surface!.layout(), {
        paragraphId: firstParagraph(editor),
        offset: offset + 2,
      })!;
      expect(caret.lineId).toBe(lineAt(editor, 0).id);
      editor.surface!.undo();
      expect(placed(editor)).toEqual(original);
    });
  }

  test('deleting the shadowed run gives the line its plain height back', async () => {
    const plain = mount(docx(body('')));
    const editor = mount(docx(body(SHADOW)));
    const original = placed(editor);
    const paragraphId = firstParagraph(editor);
    editor.surface!.setSelection({
      anchor: { paragraphId, offset: 6 },
      head: { paragraphId, offset: 14 },
    });
    expect(editor.surface!.deleteSelection()).toBe(true);
    expect(lineAt(editor, 0).box.height).toBeCloseTo(lineAt(plain, 0).box.height, 5);
    expect(lineAt(editor, 0).effectDepth).toBeUndefined();
    expect(lineAt(editor, 1).box.y).toBeCloseTo(lineAt(plain, 1).box.y, 5);
    const reopened = mount(new Uint8Array(await editor.save()));
    expect(placed(editor)).toEqual(placed(reopened));
    editor.surface!.undo();
    expect(placed(editor)).toEqual(original);
  });

  test('typing in an empty paragraph with a shadowed mark keeps the line and its caret', async () => {
    const mark = `<w:pPr><w:spacing w:before="0" w:after="0" w:line="240" w:lineRule="auto"/><w:rPr><w:sz w:val="28"/>${SHADOW}</w:rPr></w:pPr>`;
    const editor = mount(docx(`<w:p>${mark}</w:p><w:p>${SPACING}${run('Next paragraph')}</w:p>`));
    const empty = lineAt(editor, 0);
    const paragraphId = firstParagraph(editor);
    const before = caretAt(editor.surface!.layout(), { paragraphId, offset: 0 })!;
    // The caret has the height of the text, not of the taller line.
    expect(before.height).toBeLessThan(empty.box.height - 4);
    expect(before.y).toBeCloseTo(empty.box.y + empty.leading, 5);
    typeAt(editor, 0, 'a');
    const reopened = mount(new Uint8Array(await editor.save()));
    expect(placed(editor)).toEqual(placed(reopened));
    editor.surface!.undo();
    expect(lineAt(editor, 0).box.height).toBeCloseTo(empty.box.height, 5);
  });

  test('the painted text starts below the room above it, and the room below is line box', () => {
    const editor = mount(docx(body(SHADOW)));
    const line = lineAt(editor, 0);
    const painted = containers.get(editor)!.querySelector<HTMLElement>('.docx-line')!;
    const scale = parseFloat(painted.style.height) / line.box.height;
    const runs = [...painted.querySelectorAll<HTMLElement>('.layout-run-text')];
    expect(runs.length).toBeGreaterThanOrEqual(3);
    for (const run of runs) {
      // Every run on the line, plain or shadowed, stands the same distance below the line top.
      expect(parseFloat(run.style.paddingTop) / scale).toBeCloseTo(line.leading, 3);
      expect(parseFloat(run.style.height) / scale).toBeCloseTo(
        line.box.height - line.effectDepth!,
        3
      );
    }
  });

  test('the saved document keeps the shadow element', async () => {
    const editor = mount(docx(body(SHADOW)));
    typeAt(editor, 9, 'xy');
    const reopened = mount(new Uint8Array(await editor.save()));
    expect(lineAt(reopened, 0).box.height).toBeCloseTo(lineAt(editor, 0).box.height, 5);
    expect(
      lineAt(reopened, 0)
        .spans.map((span) => span.text)
        .join('')
    ).toContain('shaxydowed');
  });
});
