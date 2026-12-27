// A deletion takes the positional tabs (`w:ptab`, CT_PTab, ECMA-376 Part 1 §17.3.3.23) it
// covers. A positional tab has no offset, so a deletion of offsets alone left it, and its
// leader (`ST_PTabLeader`, §17.18.72) still painted a row of dots.

import { GlobalRegistrator } from '@happy-dom/global-registrator';
if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();

import { afterEach, describe, expect, test } from 'bun:test';
import { strToU8, zipSync } from 'fflate';
import { findNode } from '../../store/package/ooxml-edit.ts';
import type { OoxmlNode } from '../../store/package/ooxml-tree.ts';
import { paragraphTextOf } from '../../store/store/tree-ops.ts';
import { createDocxEditor, type DocxEditorInstance } from '../docx-editor.ts';
import { stubReviewModule } from './review-test-module.ts';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const CT = 'http://schemas.openxmlformats.org/package/2006/content-types';
const REL = 'http://schemas.openxmlformats.org/package/2006/relationships';
const OD = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument';

const PTAB = '<w:ptab w:alignment="right" w:relativeTo="margin" w:leader="dot"/>';
const text = (value: string) => `<w:t xml:space="preserve">${value}</w:t>`;
const run = (inner: string) => `<w:r>${inner}</w:r>`;
const paragraph = (inner: string) => `<w:p>${inner}</w:p>`;
/** `label`, a dotted positional tab, and `page`, in one run. */
const entry = (label: string, page: string) => paragraph(run(text(label) + PTAB + text(page)));
/** A content control keeps its paragraphs from going as whole blocks. */
const control = (inner: string) =>
  `<w:sdt><w:sdtPr><w:id w:val="7"/><w:text/></w:sdtPr><w:sdtContent>${inner}</w:sdtContent></w:sdt>`;

const editors: DocxEditorInstance[] = [];
afterEach(() => {
  for (const editor of editors.splice(0)) editor.destroy();
});

function mount(body: string): DocxEditorInstance {
  const editor = createDocxEditor({
    container: document.createElement('div'),
    author: 'Reviewer',
    modules: [stubReviewModule()],
    document: zipSync({
      '[Content_Types].xml': strToU8(
        `<Types xmlns="${CT}"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>` +
          '<Default Extension="xml" ContentType="application/xml"/>' +
          '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>'
      ),
      '_rels/.rels': strToU8(
        `<Relationships xmlns="${REL}"><Relationship Id="rId1" Type="${OD}" Target="word/document.xml"/></Relationships>`
      ),
      'word/document.xml': strToU8(
        `<w:document xmlns:w="${W}"><w:body>${body}<w:sectPr/></w:body></w:document>`
      ),
    }),
  });
  if (!editor.surface) throw new Error('surface failed to mount');
  editors.push(editor);
  return editor;
}

const ids = (editor: DocxEditorInstance) => editor.surface!.session.paragraphIds();
const texts = (editor: DocxEditorInstance) =>
  ids(editor).map((id) => paragraphTextOf(editor.surface!.session.part(), id) ?? '');

/** The positional tabs of each paragraph, or of the whole story. */
function tabs(editor: DocxEditorInstance, within?: string): number {
  const part = editor.surface!.session.part();
  let count = 0;
  const walk = (node: OoxmlNode): void => {
    if (node.kind === 'textValue') return;
    if (node.localName === 'ptab') count += 1;
    node.children.forEach(walk);
  };
  walk(within ? findNode(part, within)! : part.root);
  return count;
}

function select(
  editor: DocxEditorInstance,
  [from, start]: readonly [number, number],
  [to, end]: readonly [number, number]
): void {
  const order = ids(editor);
  editor.surface!.setSelection({
    anchor: { paragraphId: order[from]!, offset: start },
    head: { paragraphId: order[to]!, offset: end },
  });
}

function selectAllAndDelete(editor: DocxEditorInstance): void {
  expect(editor.exec({ type: 'selectAll' }).ok).toBe(true);
  editor.surface!.deleteBackward();
}

describe('Select All and Delete', () => {
  const cases: readonly (readonly [string, string])[] = [
    ['between two texts', entry('Introduction', '1') + entry('Appendix', '58')],
    [
      'when the paragraphs join',
      paragraph(run(text('x')) + control(run(text('y')))) + entry('Introduction', '1'),
    ],
    [
      'at both paragraph edges',
      paragraph(run(text('x')) + control(run(text('y')))) +
        paragraph(run(PTAB + text('middle') + PTAB)) +
        paragraph(run(PTAB + text('last') + PTAB)),
    ],
    [
      'alone in a paragraph',
      paragraph(run(text('x')) + control(run(text('y')))) +
        paragraph(run(PTAB)) +
        paragraph(run(text('last'))) +
        paragraph(run(PTAB)),
    ],
    [
      'beside a content control',
      paragraph(run(text('Name: ')) + control(run(text('Ada'))) + run(PTAB)) + entry('Date', '2'),
    ],
  ];
  for (const [name, body] of cases) {
    test(`leaves no positional tab ${name}`, () => {
      const editor = mount(body);
      const before = { texts: texts(editor), tabs: tabs(editor) };
      expect(before.tabs).toBeGreaterThan(0);
      selectAllAndDelete(editor);
      expect(editor.snapshot().lastRejection).toBeNull();
      expect(texts(editor).join('')).toBe('');
      expect(tabs(editor)).toBe(0);
      expect(editor.exec({ type: 'undo' }).ok).toBe(true);
      expect({ texts: texts(editor), tabs: tabs(editor) }).toEqual(before);
    });
  }

  test('typing over the selection leaves no positional tab', () => {
    const editor = mount(
      paragraph(run(PTAB + text('Title') + PTAB)) + entry('Introduction', '1') + entry('B', '2')
    );
    editor.exec({ type: 'selectAll' });
    editor.surface!.type('new');
    expect(texts(editor)).toEqual(['new']);
    expect(tabs(editor)).toBe(0);
  });
});

describe('Select All and Delete in one paragraph', () => {
  const CENTER = '<w:ptab w:alignment="center" w:relativeTo="margin" w:leader="none"/>';
  const both = paragraph(run(PTAB + text('Title') + PTAB));

  test('takes the leaders at both ends, and undo brings them back', () => {
    const editor = mount(both);
    selectAllAndDelete(editor);
    expect(texts(editor)).toEqual(['']);
    expect(tabs(editor)).toBe(0);
    expect(editor.exec({ type: 'undo' }).ok).toBe(true);
    expect({ texts: texts(editor), tabs: tabs(editor) }).toEqual({ texts: ['Title'], tabs: 2 });
  });

  test('takes a leader that has no text beside it', () => {
    const editor = mount(paragraph(run(PTAB)));
    selectAllAndDelete(editor);
    expect(tabs(editor)).toBe(0);
  });

  test('strikes a leader that is alone in a content control', () => {
    const editor = mount(paragraph(control(run(PTAB))) + paragraph(run(text('x'))));
    expect(editor.exec({ type: 'setEditingMode', mode: 'suggesting' }).ok).toBe(true);
    selectAllAndDelete(editor);
    expect(editor.exec({ type: 'acceptAllRevisions' }).ok).toBe(true);
    expect(tabs(editor)).toBe(0);
  });

  test('keeps a tab that shows nothing and only places text', () => {
    const editor = mount(paragraph(run(CENTER + text('Title'))));
    selectAllAndDelete(editor);
    expect(texts(editor)).toEqual(['']);
    expect(tabs(editor)).toBe(1);
  });

  test('strikes the leaders as a suggestion', () => {
    const editor = mount(both);
    expect(editor.exec({ type: 'setEditingMode', mode: 'suggesting' }).ok).toBe(true);
    selectAllAndDelete(editor);
    expect(tabs(editor)).toBe(2);
    expect(editor.exec({ type: 'acceptAllRevisions' }).ok).toBe(true);
    expect(texts(editor).join('')).toBe('');
    expect(tabs(editor)).toBe(0);
  });
});

describe('a deletion inside one paragraph', () => {
  test('takes the tab between the deleted characters', () => {
    const editor = mount(entry('Introduction', '12'));
    select(editor, [0, 10], [0, 13]);
    editor.surface!.deleteBackward();
    expect(texts(editor)).toEqual(['Introducti2']);
    expect(tabs(editor)).toBe(0);
  });

  test('keeps a tab at its edge', () => {
    const editor = mount(entry('Introduction', '1'));
    select(editor, [0, 0], [0, 12]);
    editor.surface!.deleteBackward();
    expect(texts(editor)).toEqual(['1']);
    expect(tabs(editor)).toBe(1);
    select(editor, [0, 1], [0, 1]);
    editor.surface!.deleteBackward();
    expect(texts(editor)).toEqual(['']);
    expect(tabs(editor)).toBe(1);
  });
});

test('a range across paragraphs keeps the tabs outside it', () => {
  const editor = mount(entry('One', '1') + entry('Two', '2') + entry('Three', '3'));
  select(editor, [0, 4], [2, 5]);
  editor.surface!.deleteBackward();
  expect(texts(editor).join('|')).toBe('One1|3');
  expect(ids(editor).map((id) => tabs(editor, id))).toEqual([1, 1]);
});

test('a suggested deletion strikes the tab, and Accept removes it', () => {
  const editor = mount(entry('Introduction', '1') + paragraph(run(PTAB)) + entry('B', '2'));
  expect(editor.exec({ type: 'setEditingMode', mode: 'suggesting' }).ok).toBe(true);
  selectAllAndDelete(editor);
  expect(tabs(editor)).toBe(3);
  const outside: string[] = [];
  const walk = (node: OoxmlNode, struck: boolean): void => {
    if (node.kind === 'textValue') return;
    if (node.localName === 'ptab' && !struck) outside.push(node.id);
    for (const child of node.children) walk(child, struck || node.localName === 'del');
  };
  walk(editor.surface!.session.part().root, false);
  expect(outside).toEqual([]);
  expect(editor.exec({ type: 'acceptAllRevisions' }).ok).toBe(true);
  expect(texts(editor).join('')).toBe('');
  expect(tabs(editor)).toBe(0);
});
