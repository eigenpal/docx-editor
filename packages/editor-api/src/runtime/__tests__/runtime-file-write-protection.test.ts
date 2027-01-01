/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/editor-api/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
import { GlobalRegistrator } from '@happy-dom/global-registrator';
if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();

import { expect, test } from 'bun:test';
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate';
import { createDocxEditor } from '@docx-editor.dev/core/editor';
import { reviewModule } from '../../../../pro/src/review/review-module.ts';
import { DocxEditor } from '../../browser.ts';
import type { RequestContext } from '../../index.ts';
import { docx } from './support/docx.ts';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';

function source(request: string): Uint8Array {
  const files = unzipSync(docx('<w:p><w:r><w:t>Draft</w:t></w:r></w:p>'));
  files['word/settings.xml'] = strToU8(`<w:settings xmlns:w="${W}">${request}</w:settings>`);
  files['word/_rels/document.xml.rels'] = strToU8(
    '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
      '<Relationship Id="rId9" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/settings" Target="settings.xml"/></Relationships>'
  );
  files['[Content_Types].xml'] = strToU8(
    strFromU8(files['[Content_Types].xml']!).replace(
      '</Types>',
      '<Override PartName="/word/settings.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.settings+xml"/></Types>'
    )
  );
  return zipSync(files);
}

const choice = '<w:writeProtection w:recommended="1"/>';
const locked = { debugInfo: { innerError: { code: 'edit.read-only' } } };
const change = async (context: RequestContext) => {
  const range = context.document.body.search('Draft').getFirst();
  range.insertText('Edited', 'Replace');
  await context.sync();
};

test.each([choice, '<w:writeProtection/>'])(
  'server opens %s for reading and does not change content or settings',
  async (request) => {
    const runtime = await DocxEditor.createServer(source(request), { author: 'Editor' });
    try {
      await runtime.run(async (context) => {
        const body = context.document.body;
        body.load('text');
        await context.sync();
        expect(body.text).toBe('Draft');
      });
      await expect(runtime.run(change)).rejects.toMatchObject(locked);
      await expect(
        runtime.run(async (context) => {
          context.document.body.getRange('Whole').insertComment('Note');
          await context.sync();
        })
      ).rejects.toMatchObject(locked);
      const saved = unzipSync(await runtime.save());
      expect(strFromU8(saved['word/document.xml']!)).toContain('Draft');
      expect(strFromU8(saved['word/settings.xml']!)).toContain(request);
      expect(saved['word/comments.xml']).toBeUndefined();
    } finally {
      runtime.dispose();
    }
  }
);

test('the server host can decline a recommendation for one open', async () => {
  const runtime = await DocxEditor.createServer(source(choice), { readOnlyRecommendation: 'edit' });
  try {
    await runtime.run(change);
    const saved = await runtime.save();
    expect(strFromU8(unzipSync(saved)['word/document.xml']!)).toContain('Edited');
    const next = await DocxEditor.createServer(saved);
    try {
      await expect(
        next.run(async (context) => {
          context.document.body.insertParagraph('More', 'End');
          await context.sync();
        })
      ).rejects.toMatchObject(locked);
    } finally {
      next.dispose();
    }
  } finally {
    runtime.dispose();
  }
});

test.each(['<w:writeProtection/>', '<w:writeProtection w:recommended="true" w:hashValue="AA=="/>'])(
  'an explicit recommendation choice cannot lift %s',
  async (request) => {
    const runtime = await DocxEditor.createServer(source(request), {
      readOnlyRecommendation: 'edit',
    });
    try {
      await expect(runtime.run(change)).rejects.toMatchObject(locked);
    } finally {
      runtime.dispose();
    }
  }
);

test('the server rejects unknown opening choices and honors enforced restrictions', async () => {
  await expect(
    DocxEditor.createServer(source(choice), {
      // @ts-expect-error a JavaScript caller supplied an invalid option
      readOnlyRecommendation: 'other',
    })
  ).rejects.toMatchObject({ code: 'InvalidArgument' });
  const runtime = await DocxEditor.createServer(
    source(choice + '<w:documentProtection w:edit="readOnly" w:enforcement="1"/>'),
    { readOnlyRecommendation: 'edit' }
  );
  try {
    await expect(runtime.run(change)).rejects.toMatchObject({
      debugInfo: { innerError: { code: 'edit.protected-content' } },
    });
  } finally {
    runtime.dispose();
  }
});

test('browser automation follows the reader’s decision', async () => {
  const container = document.createElement('div');
  const editor = createDocxEditor({ container, fonts: [], document: source(choice) });
  const runtime = DocxEditor.createBrowser(editor);
  try {
    await expect(runtime.run(change)).rejects.toMatchObject(locked);
    expect(editor.setEditingMode('editing').ok).toBe(true);
    await runtime.run(change);
    expect(editor.surface!.session.bodyText()).toBe('Edited');
  } finally {
    runtime.dispose();
    editor.destroy();
  }
});

test.each([choice, '<w:writeProtection/>'])(
  'a server replacement cannot change the opening request to %s',
  async (request) => {
    const runtime = await DocxEditor.createServer(source(''));
    try {
      await runtime.run(change);
      await expect(
        runtime.run(async (context) => {
          context.document.body.insertFileFromBase64(
            Buffer.from(source(request)).toString('base64'),
            'Replace'
          );
          await context.sync();
        })
      ).rejects.toMatchObject({ debugInfo: { innerError: { code: 'edit.protected-content' } } });
      const saved = unzipSync(await runtime.save());
      expect(strFromU8(saved['word/document.xml']!)).toContain('Edited');
      expect(strFromU8(saved['word/settings.xml']!)).not.toContain('writeProtection');
    } finally {
      runtime.dispose();
    }
  }
);

test('a preview follows the same opening choice as the live editor', async () => {
  const host = document.createElement('div');
  const container = document.createElement('div');
  host.append(container);
  document.body.append(host);
  const editor = createDocxEditor({
    container,
    fonts: [],
    document: source(choice),
    author: 'Editor',
    modules: [reviewModule()],
  });
  const runtime = DocxEditor.createBrowser(editor, { author: 'Editor' });
  try {
    await expect(runtime.preview(change)).rejects.toMatchObject(locked);
    expect(editor.setEditingMode('editing').ok).toBe(true);
    const preview = await runtime.preview(change);
    expect(host.querySelector('[data-docx-preview]')?.textContent).toContain('Edited');
    expect(editor.surface!.session.bodyText()).toBe('Draft');
    preview.discard();
    const comment = await runtime.preview(async (context) => {
      context.document.body.getRange('Whole').insertComment('Preview note');
      await context.sync();
    });
    comment.discard();
    expect(editor.snapshot().canUndo).toBe(false);
  } finally {
    runtime.dispose();
    editor.destroy();
    host.remove();
  }
});
