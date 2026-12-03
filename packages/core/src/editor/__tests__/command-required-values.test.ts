// Commands that write an element whose schema type requires `w:val` refuse a missing or
// unknown value, and `can` gives the same answer as `exec` (issue #2320).
//
// `jc` (Paragraph Alignment), ECMA-376 §17.3.1.13, `CT_Jc` requires `val`; its values are
// `ST_Jc`, §17.18.44.

import { GlobalRegistrator } from '@happy-dom/global-registrator';
if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();

import { describe, expect, test } from 'bun:test';
import { strToU8, zipSync } from 'fflate';
import { serializeOoxmlPart } from '@docx-editor.dev/core/store';
import type { EditorCommand } from '@docx-editor.dev/core/contracts/editor';
import { createDocxEditor, type DocxEditorInstance } from '../docx-editor.ts';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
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
      `<w:document xmlns:w="${W}"><w:body>${body}</w:body></w:document>`
    ),
  });
}

const mounted: DocxEditorInstance[] = [];

function mount(): DocxEditorInstance {
  const container = document.createElement('div');
  document.body.append(container);
  const editor = createDocxEditor({
    container,
    document: docx('<w:p><w:r><w:t>Hello world</w:t></w:r></w:p>'),
  });
  if (!editor.surface) throw new Error('surface failed to mount');
  const id = editor.surface.session.paragraphIds()[0]!;
  editor.surface.setSelection({
    anchor: { paragraphId: id, offset: 0 },
    head: { paragraphId: id, offset: 5 },
  });
  mounted.push(editor);
  return editor;
}

const xmlOf = (editor: DocxEditorInstance) => serializeOoxmlPart(editor.surface!.session.part());

const ALIGNMENT_REASON = "setAlignment requires an align of 'left', 'center', 'right' or 'justify'";

describe('setAlignment value', () => {
  // Untyped callers (plain JS, agents, JSON from a server) can send any of these.
  const bad = [
    { type: 'setAlignment' },
    { type: 'setAlignment', align: null },
    { type: 'setAlignment', align: '' },
    { type: 'setAlignment', align: 'middle' },
    { type: 'setAlignment', align: 'both' },
  ] as unknown as EditorCommand[];

  for (const command of bad) {
    test(`refuses ${JSON.stringify(command)} in can and exec, and writes nothing`, () => {
      const editor = mount();
      const before = xmlOf(editor);
      const refusal = { ok: false, code: 'invalidArgs', reason: ALIGNMENT_REASON };
      expect(editor.can(command)).toEqual(refusal);
      expect(editor.exec(command)).toEqual(refusal);
      expect(xmlOf(editor)).toBe(before);
      expect(xmlOf(editor)).not.toContain('<w:jc/>');
      expect(editor.isActive(command)).toBe(false);
    });
  }

  test('each named alignment still writes a schema value', () => {
    const editor = mount();
    const expected = { left: 'left', center: 'center', right: 'right', justify: 'both' } as const;
    for (const [align, val] of Object.entries(expected)) {
      const command = { type: 'setAlignment', align } as EditorCommand;
      expect(editor.can(command)).toEqual({ ok: true });
      expect(editor.exec(command).ok).toBe(true);
      expect(xmlOf(editor)).toContain(`<w:jc w:val="${val}"/>`);
    }
  });
});

describe('chart type value', () => {
  test('can refuses an unknown chart type, as exec does', () => {
    const editor = mount();
    for (const command of [
      { type: 'insertChart' },
      { type: 'insertChart', chartType: 'gantt' },
      { type: 'setChartType', chartType: 'gantt' },
    ] as unknown as EditorCommand[]) {
      const refusal = { ok: false, code: 'invalidArgs', reason: 'chart.errors.unsupportedType' };
      expect(editor.can(command)).toEqual(refusal);
      expect(editor.exec(command)).toEqual(refusal);
    }
    expect(
      editor.can({ type: 'insertChart', chartType: 'columnClustered' } as EditorCommand)
    ).toEqual({
      ok: true,
    });
  });
});
