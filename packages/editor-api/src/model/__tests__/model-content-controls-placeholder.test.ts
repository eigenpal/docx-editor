/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/editor-api/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// A control a script clears shows the text of the glossary entry that its `w:placeholder` names
// (CT_Placeholder, ECMA-376 Part 1 §17.5.2.25), in the body and in every other story.

import { GlobalRegistrator } from '@happy-dom/global-registrator';
if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();

import { expect, test } from 'bun:test';
import { strToU8, unzipSync, zipSync, strFromU8 } from 'fflate';
import { createDocxEditor } from '@docx-editor.dev/core/editor';
import { createBrowser } from '../../runtime/browser.ts';
import { createServer } from '../../runtime/server.ts';
import type { DocxEditorRuntime } from '../../runtime/runtime.ts';
import type { ContentControl } from '../content-controls.ts';
import { WITH_FURNITURE, mainXmlOf } from './support/documents.ts';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const PROMPT = '[Document title]';
const GENERIC = 'Click here to enter text.';

const run = (text: string) => `<w:r><w:t xml:space="preserve">${text}</w:t></w:r>`;
const control = (content: string, docPart: string | null, type = '<w:text/>') =>
  `<w:sdt><w:sdtPr>${docPart === null ? '' : `<w:placeholder><w:docPart w:val="${docPart}"/></w:placeholder>`}` +
  `${type}</w:sdtPr><w:sdtContent>${content}</w:sdtContent></w:sdt>`;
const inline = (docPart: string | null, type?: string) =>
  `<w:p>${run('A ')}${control(run('value'), docPart, type)}${run(' B')}</w:p>`;
const block = (docPart: string | null, type?: string) =>
  control(`<w:p>${run('value')}</w:p>`, docPart, type);

/** The furniture fixture with `inner` as the body, the header and the footnote content. */
function documentWith(inner: string): Uint8Array {
  const files = unzipSync(WITH_FURNITURE);
  const edit = (name: string, change: (xml: string) => string) => {
    files[name] = strToU8(change(strFromU8(files[name]!)));
  };
  edit('[Content_Types].xml', (xml) =>
    xml.replace(
      '</Types>',
      '<Override PartName="/word/glossary/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.glossary+xml"/></Types>'
    )
  );
  edit('word/_rels/document.xml.rels', (xml) =>
    xml.replace(
      '</Relationships>',
      `<Relationship Id="rId20" Type="${R}/glossaryDocument" Target="glossary/document.xml"/></Relationships>`
    )
  );
  edit('word/document.xml', (xml) => xml.replace('<w:body>', `<w:body>${inner}`));
  edit('word/header1.xml', (xml) => xml.replace(/<w:p>.*<\/w:p>/, inner));
  edit('word/footnotes.xml', (xml) => xml.replace(/<w:p>.*<\/w:p>/, `${inner}<w:p/>`));
  files['word/glossary/document.xml'] = strToU8(
    `<w:glossaryDocument xmlns:w="${W}"><w:docParts><w:docPart><w:docPartPr><w:name w:val="Title"/>` +
      '<w:category><w:name w:val="General"/><w:gallery w:val="placeholder"/></w:category>' +
      `</w:docPartPr><w:docPartBody><w:p>${run(PROMPT)}</w:p></w:docPartBody></w:docPart>` +
      '</w:docParts></w:glossaryDocument>'
  );
  return zipSync(files);
}

type Clear = (control: ContentControl) => void;
const byInsertText: Clear = (target) => target.insertText('', 'Replace');
const bySetValue: Clear = (target) => target.setValue({ kind: 'text', text: '' });

/** Clear the first control of the body, the header and the footnote; return what each shows. */
async function clearEverywhere(runtime: DocxEditorRuntime, clear: Clear) {
  return runtime.run(async (context) => {
    const section = context.document.sections.getFirst();
    const notes = context.document.body.footnotes;
    notes.load('items');
    await context.sync();
    const bodies = [context.document.body, section.getHeader('Primary'), notes.items[0]!.body];
    await context.sync();
    const targets = bodies.map((body) => body.contentControls.getFirst());
    await context.sync();
    // One batch writes one story.
    for (const target of targets) {
      clear(target);
      await context.sync();
    }
    for (const target of targets) target.load(['text', 'placeholderShown']);
    await context.sync();
    return targets.map((target) => ({ text: target.text, prompt: target.placeholderShown }));
  });
}

for (const [name, clear] of [
  ['insertText', byInsertText],
  ['setValue', bySetValue],
] as const) {
  for (const [shape, make] of [
    ['inline', inline],
    ['block', block],
  ] as const) {
    test(`${name} clears an ${shape} control to its own placeholder in each story`, async () => {
      const runtime = await createServer(documentWith(make('Title')));
      try {
        const shown = await clearEverywhere(runtime, clear);
        expect(shown).toEqual(Array(3).fill({ text: PROMPT, prompt: true }));
        const xml = await mainXmlOf(runtime);
        expect(xml).toContain('<w:showingPlcHdr/>');
        expect(xml).toContain('<w:docPart w:val="Title"/>');
        expect(xml).not.toContain(GENERIC);
      } finally {
        runtime.dispose();
      }
    });
  }
}

test('a control without a usable placeholder shows the prompt of its type', async () => {
  for (const docPart of [null, 'Missing']) {
    const runtime = await createServer(documentWith(inline(docPart)));
    try {
      const shown = await clearEverywhere(runtime, byInsertText);
      expect(shown).toEqual(Array(3).fill({ text: GENERIC, prompt: true }));
    } finally {
      runtime.dispose();
    }
  }
});

test('text written after a clear replaces the whole placeholder', async () => {
  const runtime = await createServer(documentWith(inline('Title')));
  try {
    await clearEverywhere(runtime, byInsertText);
    const shown = await clearEverywhere(runtime, (target) => target.insertText('new', 'Replace'));
    expect(shown).toEqual(Array(3).fill({ text: 'new', prompt: false }));
  } finally {
    runtime.dispose();
  }
});

test('the browser runtime clears a combo box to its own placeholder', async () => {
  const container = document.createElement('div');
  document.body.append(container);
  const editor = createDocxEditor({
    container,
    document: documentWith(inline('Title', '<w:comboBox/>')),
  });
  try {
    const shown = await clearEverywhere(createBrowser(editor), byInsertText);
    expect(shown).toEqual(Array(3).fill({ text: PROMPT, prompt: true }));
    for (let step = 0; step < 3; step += 1) expect(editor.exec({ type: 'undo' }).ok).toBe(true);
    expect(editor.surface!.session.bodyText()).toContain('A value B');
  } finally {
    editor.destroy();
    container.remove();
  }
});
