// Inserting a note in the editor defines the note styles in the same undo step (issue #2230).
//
// The reference character style makes the painted citation superscript (w:vertAlign,
// ECMA-376 §17.3.2.42). Undo takes the note and the styles it added back together. A document
// without a styles part gets one (§11.3.12) in the same undo step.

import { GlobalRegistrator } from '@happy-dom/global-registrator';
if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();

import { afterEach, describe, expect, test } from 'bun:test';
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate';
import { createDocxEditor, type DocxEditorInstance } from '../docx-editor.ts';
import type { OoxmlNode, OoxmlPackage } from '@docx-editor.dev/core/store';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const CT = 'http://schemas.openxmlformats.org/package/2006/content-types';
const REL = 'http://schemas.openxmlformats.org/package/2006/relationships';

/** A document with a styles part that has no note styles, or with no styles part at all. */
function source(withStyles = true): Uint8Array {
  return zipSync({
    '[Content_Types].xml': strToU8(
      `<Types xmlns="${CT}"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>` +
        '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>' +
        (withStyles
          ? '<Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/>'
          : '') +
        '</Types>'
    ),
    '_rels/.rels': strToU8(
      `<Relationships xmlns="${REL}"><Relationship Id="rId1" Type="${R}/officeDocument" Target="word/document.xml"/></Relationships>`
    ),
    ...(withStyles
      ? {
          'word/_rels/document.xml.rels': strToU8(
            `<Relationships xmlns="${REL}"><Relationship Id="rIdS" Type="${R}/styles" Target="styles.xml"/></Relationships>`
          ),
          'word/styles.xml': strToU8(
            `<w:styles xmlns:w="${W}"><w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/></w:style></w:styles>`
          ),
        }
      : {}),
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

function mount(document_: Uint8Array = source()): {
  editor: DocxEditorInstance;
  container: HTMLElement;
} {
  const container = document.createElement('div');
  document.body.append(container);
  const editor = createDocxEditor({ container, document: document_ });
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

  test('a document without a styles part gets one, in the same undo step', async () => {
    const { editor, container } = mount(source(false));
    const surface = editor.surface!;
    const paragraphId = surface.session.paragraphIds()[0]!;
    surface.setSelection({ anchor: { paragraphId, offset: 5 }, head: { paragraphId, offset: 5 } });
    expect(editor.exec({ type: 'insertNote', noteKind: 'footnote' }).ok).toBe(true);
    expect(styleIds(surface.session.currentPackage())).toEqual([
      'FootnoteReference',
      'FootnoteText',
    ]);
    const citation = container.querySelector<HTMLElement>('[data-docx-note-ref]');
    expect(Number.parseFloat(citation?.style.top ?? '0')).toBeLessThan(0);

    // Save and reopen keep the part, its content type, and its one relationship.
    const files = unzipSync(new Uint8Array(await editor.save()));
    expect(Object.keys(files)).toContain('word/styles.xml');
    expect(strFromU8(files['[Content_Types].xml']!)).toContain('PartName="/word/styles.xml"');
    const rels = strFromU8(files['word/_rels/document.xml.rels']!);
    expect(rels.match(/relationships\/styles"/g)).toHaveLength(1);
    const reopened = mount(zipSync(files));
    expect(styleIds(reopened.editor.surface!.session.currentPackage())).toEqual([
      'FootnoteReference',
      'FootnoteText',
    ]);
    const reopenedCitation = reopened.container.querySelector<HTMLElement>('[data-docx-note-ref]');
    expect(Number.parseFloat(reopenedCitation?.style.top ?? '0')).toBeLessThan(0);

    // One undo takes the note and the new part back together.
    expect(editor.exec({ type: 'undo' }).ok).toBe(true);
    expect(styleIds(surface.session.currentPackage())).toEqual([]);
    const undone = unzipSync(new Uint8Array(await editor.save()));
    expect(Object.keys(undone)).not.toContain('word/styles.xml');
    expect(strFromU8(undone['[Content_Types].xml']!)).not.toContain('styles.xml');

    expect(editor.exec({ type: 'redo' }).ok).toBe(true);
    expect(styleIds(surface.session.currentPackage())).toEqual([
      'FootnoteReference',
      'FootnoteText',
    ]);
  });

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
