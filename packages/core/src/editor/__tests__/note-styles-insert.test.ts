// Inserting a note in the editor defines the note styles in the same undo step (issue #2230).
//
// The reference character style makes the painted citation superscript (w:vertAlign,
// ECMA-376 §17.3.2.42). Undo takes the note and the styles it added back together.

import { GlobalRegistrator } from '@happy-dom/global-registrator';
if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();

import { afterEach, describe, expect, test } from 'bun:test';
import { strToU8, zipSync } from 'fflate';
import { createDocxEditor, type DocxEditorInstance } from '../docx-editor.ts';
import type { OoxmlNode, OoxmlPackage } from '@docx-editor.dev/core/store';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const CT = 'http://schemas.openxmlformats.org/package/2006/content-types';
const REL = 'http://schemas.openxmlformats.org/package/2006/relationships';

function source(): Uint8Array {
  return zipSync({
    '[Content_Types].xml': strToU8(
      `<Types xmlns="${CT}"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>` +
        '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>' +
        '<Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/></Types>'
    ),
    '_rels/.rels': strToU8(
      `<Relationships xmlns="${REL}"><Relationship Id="rId1" Type="${R}/officeDocument" Target="word/document.xml"/></Relationships>`
    ),
    'word/_rels/document.xml.rels': strToU8(
      `<Relationships xmlns="${REL}"><Relationship Id="rIdS" Type="${R}/styles" Target="styles.xml"/></Relationships>`
    ),
    'word/styles.xml': strToU8(
      `<w:styles xmlns:w="${W}"><w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/></w:style></w:styles>`
    ),
    'word/document.xml': strToU8(
      `<w:document xmlns:w="${W}" xmlns:r="${R}"><w:body><w:p><w:r><w:t>Hello</w:t></w:r></w:p><w:sectPr/></w:body></w:document>`
    ),
  });
}

const editors: DocxEditorInstance[] = [];
const containers: HTMLElement[] = [];
afterEach(() => {
  for (const editor of editors.splice(0)) editor.destroy();
  for (const container of containers.splice(0)) container.remove();
});

function mount(): { editor: DocxEditorInstance; container: HTMLElement } {
  const container = document.createElement('div');
  document.body.append(container);
  const editor = createDocxEditor({ container, document: source() });
  editors.push(editor);
  containers.push(container);
  return { editor, container };
}

function styleIds(pkg: OoxmlPackage): string[] {
  const ids: string[] = [];
  const visit = (node: OoxmlNode) => {
    if (node.kind === 'textValue') return;
    if (node.localName === 'style') {
      ids.push(node.attributes.find((a) => a.localName === 'styleId')?.value ?? '');
    }
    for (const child of node.children) visit(child);
  };
  for (const part of pkg.parts.values()) if (part.root.localName === 'styles') visit(part.root);
  return ids;
}

describe('inserting a note in the editor', () => {
  for (const [noteKind, reference, text] of [
    ['footnote', 'FootnoteReference', 'FootnoteText'],
    ['endnote', 'EndnoteReference', 'EndnoteText'],
  ] as const) {
    test(`${noteKind}: styles arrive and leave with the note in one undo step`, () => {
      const { editor, container } = mount();
      const surface = editor.surface!;
      const paragraphId = surface.session.paragraphIds()[0]!;
      surface.setSelection({
        anchor: { paragraphId, offset: 5 },
        head: { paragraphId, offset: 5 },
      });
      expect(editor.exec({ type: 'insertNote', noteKind }).ok).toBe(true);
      expect(styleIds(surface.session.currentPackage())).toEqual(['Normal', reference, text]);
      // The painted citation is raised: the reference style is superscript.
      const citation = container.querySelector<HTMLElement>('[data-docx-note-ref]');
      expect(Number.parseFloat(citation?.style.top ?? '0')).toBeLessThan(0);

      expect(editor.exec({ type: 'undo' }).ok).toBe(true);
      expect(styleIds(surface.session.currentPackage())).toEqual(['Normal']);

      expect(editor.exec({ type: 'redo' }).ok).toBe(true);
      expect(styleIds(surface.session.currentPackage())).toEqual(['Normal', reference, text]);
    });
  }

  test('converting notes adds the target styles in the same undo step', () => {
    const { editor } = mount();
    const surface = editor.surface!;
    const paragraphId = surface.session.paragraphIds()[0]!;
    surface.setSelection({ anchor: { paragraphId, offset: 5 }, head: { paragraphId, offset: 5 } });
    expect(editor.exec({ type: 'insertNote', noteKind: 'footnote' }).ok).toBe(true);
    surface.exitNote();
    expect(editor.exec({ type: 'convertAllNotes', fromKind: 'footnote' }).ok).toBe(true);
    const all = ['Normal', 'FootnoteReference', 'FootnoteText', 'EndnoteReference', 'EndnoteText'];
    expect(styleIds(surface.session.currentPackage())).toEqual(all);
    expect(editor.exec({ type: 'undo' }).ok).toBe(true);
    expect(styleIds(surface.session.currentPackage())).toEqual(all.slice(0, 3));
  });
});
