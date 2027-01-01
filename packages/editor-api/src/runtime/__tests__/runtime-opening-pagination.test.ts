/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/editor-api/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// A large document takes input while its later pages still lay out. A page field updated then
// must read the whole pagination, not the pages laid out so far.

import { GlobalRegistrator } from '@happy-dom/global-registrator';
if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();

import { expect, test } from 'bun:test';
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate';
import { withStyles } from '../../model/__tests__/support/style-documents.ts';
import { WITH_STORY_BOOKMARKS } from '../../model/__tests__/support/documents.ts';
import { createDocxEditor } from '@docx-editor.dev/core/editor';
import { DocxEditor as DocxEditorBrowser } from '../../browser.ts';
import { docx } from './support/docx.ts';

const words = ' with enough ordinary words to wrap over several lines of a page'.repeat(3);

function largeDocument(): Uint8Array {
  const body: string[] = [
    '<w:p><w:fldSimple w:instr=" NUMPAGES "><w:r><w:t>1</w:t></w:r></w:fldSimple></w:p>',
  ];
  for (let index = 0; index < 3000; index += 1) {
    body.push(`<w:p><w:r><w:t>Paragraph ${index}${words}</w:t></w:r></w:p>`);
  }
  return docx(body.join('') + '<w:sectPr/>');
}

test('a page field updated during the opening counts every page', async () => {
  const editor = createDocxEditor({ document: largeDocument() });
  const pendingAtUpdate = new Promise<boolean>((resolve) => {
    const off = editor.on('change', () => {
      if (!editor.surface) return;
      off();
      const container = document.querySelector('[data-docx-test-host]')!;
      resolve(container.hasAttribute('data-docx-layout-pending'));
    });
  });
  const container = document.createElement('div');
  container.setAttribute('data-docx-test-host', '');
  document.body.append(container);
  editor.attach(container);
  try {
    // Updated in the mount's own task, before any background slice runs.
    expect(await pendingAtUpdate).toBe(true);
    const runtime = DocxEditorBrowser.createBrowser(editor);
    let pendingInRun = false;
    await runtime.run(async (context) => {
      pendingInRun = container.hasAttribute('data-docx-layout-pending');
      const field = context.document.body.fields.getFirst();
      await context.sync();
      field.updateResult();
      await context.sync();
    });
    expect(pendingInRun).toBe(true);
    const pages = editor.surface!.layout().pages.length;
    expect(pages).toBeGreaterThan(20);
    expect(container.hasAttribute('data-docx-layout-pending')).toBe(false);
    const xml = strFromU8(unzipSync(new Uint8Array(await editor.save()))['word/document.xml']!);
    const cached = xml.match(/NUMPAGES[^>]*>[\s\S]*?<w:t[^>]*>(\d+)<\/w:t>/)?.[1];
    expect(cached).toBe(String(pages));
  } finally {
    editor.destroy();
    container.remove();
  }
}, 120_000);

function savedView(settings: string, extra = '', input = WITH_STORY_BOOKMARKS) {
  const parts = unzipSync(input);
  const replace = (key: string, from: string, to: string) => {
    parts[key] = strToU8(strFromU8(parts[key]!).replace(from, to));
  };
  replace('word/document.xml', '<w:body>', '<w:body>' + extra);
  replace(
    'word/_rels/document.xml.rels',
    '</Relationships>',
    '<Relationship Id="rSettings" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/settings" Target="settings.xml"/></Relationships>'
  );
  replace(
    '[Content_Types].xml',
    '</Types>',
    '<Override PartName="/word/settings.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.settings+xml"/></Types>'
  );
  parts['word/settings.xml'] = strToU8(
    '<w:settings xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">' +
      settings +
      '</w:settings>'
  );
  return zipSync(parts);
}

test('mounted field updates count printed pages in a virtual reading view', async () => {
  const field = (code: string) =>
    '<w:p><w:fldSimple w:instr=" ' + code + ' "><w:r><w:t>9</w:t></w:r></w:fldSimple></w:p>';
  const bytes = savedView(
    '<w:readModeInkLockDown w:actualPg="0" w:w="540" w:h="690" w:fontSz="200%"/>',
    field('NUMPAGES') + '<w:p><w:r><w:t>Line</w:t></w:r></w:p>'.repeat(16) + field('PAGE')
  );
  const editor = createDocxEditor({
    container: document.createElement('div'),
    document: bytes,
    fonts: [],
  });
  const runtime = DocxEditorBrowser.createBrowser(editor);
  try {
    expect(editor.surface!.layout().pages.length).toBeGreaterThan(1);
    await runtime.run(async (context) => {
      const fields = context.document.body.fields;
      fields.load('items/code');
      await context.sync();
      expect(fields.items.map((f) => f.code.trim())).toEqual(['NUMPAGES', 'PAGE']);
      for (const field of fields.items) field.updateResult();
      await context.sync();
    });
    const xml = strFromU8(unzipSync(new Uint8Array(await editor.save()))['word/document.xml']!);
    expect(
      Array.from(xml.matchAll(/<w:fldSimple\b[^>]*>[\s\S]*?<w:t>(\d+)<\/w:t>/g), (m) => m[1])
    ).toEqual(['1', '1']);
  } finally {
    runtime.dispose();
    editor.destroy();
  }
});

test('selecting a bookmark restores the running story on a compact page', async () => {
  const editor = createDocxEditor({
    container: document.createElement('div'),
    document: savedView('<w:doNotDisplayPageBoundaries/>'),
    fonts: [],
  });
  const runtime = DocxEditorBrowser.createBrowser(editor);
  try {
    for (const name of ['InHeader', 'InFooter']) {
      expect(editor.surface!.layout().pages[0]!.header).toBeUndefined();
      await runtime.run(async (context) => {
        const target = context.document.getBookmarkRangeOrNullObject(name);
        await context.sync();
        expect(target.isNullObject).toBe(false);
        target.select();
        await context.sync();
      });
      expect(editor.snapshot().scope.kind).toBe('headerFooter');
      expect(editor.surface!.state().selection.head.offset).toBe('in the header'.length);
      editor.surface!.exitHeaderFooter();
    }
  } finally {
    runtime.dispose();
    editor.destroy();
  }
});

test('mounted TOC updates use printed heading pages and keep the gallery control', async () => {
  const toc =
    '<w:sdt><w:sdtPr><w:docPartObj><w:docPartGallery w:val="Table of Contents"/>' +
    '<w:docPartUnique/></w:docPartObj></w:sdtPr><w:sdtContent>' +
    '<w:p><w:r><w:fldChar w:fldCharType="begin"/></w:r>' +
    '<w:r><w:instrText xml:space="preserve"> TOC \\o "1-3" \\h </w:instrText></w:r>' +
    '<w:r><w:fldChar w:fldCharType="separate"/></w:r><w:r><w:t>Intro</w:t></w:r>' +
    '<w:r><w:tab/></w:r><w:r><w:t>9</w:t></w:r></w:p>' +
    '<w:p><w:r><w:fldChar w:fldCharType="end"/></w:r></w:p></w:sdtContent></w:sdt>';
  const bytes = withStyles(
    '<w:style w:type="paragraph" w:styleId="Heading1"><w:name w:val="heading 1"/>' +
      '<w:pPr><w:outlineLvl w:val="0"/></w:pPr></w:style>',
    toc +
      '<w:p><w:r><w:t>Line</w:t></w:r></w:p>'.repeat(16) +
      '<w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr><w:r><w:t>Intro</w:t></w:r></w:p><w:sectPr/>'
  );
  const editor = createDocxEditor({
    container: document.createElement('div'),
    document: savedView(
      '<w:readModeInkLockDown w:actualPg="0" w:w="540" w:h="690" w:fontSz="200%"/>',
      '',
      bytes
    ),
    fonts: [],
  });
  const runtime = DocxEditorBrowser.createBrowser(editor);
  try {
    expect(editor.surface!.layout().pages.length).toBeGreaterThan(1);
    await runtime.run(async (context) => {
      const tables = context.document.tablesOfContents;
      tables.load('items');
      await context.sync();
      expect(tables.items).toHaveLength(1);
      tables.items[0]!.updatePageNumbers();
      await context.sync();
    });
    const xml = strFromU8(unzipSync(new Uint8Array(await editor.save()))['word/document.xml']!);
    expect(xml).toMatch(/Intro<\/w:t>[\s\S]*?<w:t[^>]*>1<\/w:t>/);
    expect(xml.match(/<w:docPartUnique\b/g)).toHaveLength(1);
  } finally {
    runtime.dispose();
    editor.destroy();
  }
});
