/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/editor-api/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
import { expect, test } from 'bun:test';
import { createDocxEditor } from '@docx-editor.dev/core/editor';
import { DocxEditor } from '@docx-editor.dev/editor-api/browser';
import { buildDocx } from '../../../../../scripts/compare-corpus/docx-builder.ts';
import { mainXmlOf, p, reopen, serverRuntime } from './support/documents.ts';

const source = (attributes = 'w:edGrp="everyone"', restriction = '') =>
  buildDocx({
    settings: `<w:documentProtection w:edit="readOnly" w:enforcement="1" ${restriction}/>`,
    body:
      p('Locked') +
      `<w:p><w:permStart w:id="7" ${attributes}/>` +
      '<w:r><w:t>Sunday</w:t></w:r><w:permEnd w:id="7"/></w:p>' +
      p('Unchanged'),
  });
const refused = {
  code: 'GeneralException',
  debugInfo: { innerError: { code: 'edit.protected-content' } },
};

test('a range write survives reopen, keeps the document protected, and preserves both endpoints', async () => {
  const api = await serverRuntime(source());
  try {
    await api.run(async (ctx) => {
      const match = ctx.document.body.search('Sunday').getFirst();
      const written = match.insertText('Tuesday', 'Replace');
      written.load('text');
      await ctx.sync();
      expect(written.text).toBe('Tuesday');
    });
    const copy = await reopen(api);
    try {
      await copy.run(async (ctx) => {
        ctx.document.body.search('Tuesday').getFirst().font.bold = true;
        await ctx.sync();
      });
      const xml = await mainXmlOf(copy);
      expect(xml).toMatch(/<w:permStart [^>]+\/><w:r><w:rPr><w:b[\s/>]/);
      expect(xml).toContain('Tuesday</w:t></w:r><w:permEnd');
      expect(xml).not.toContain('<w:pPr><w:rPr>');
      await expect(
        copy.run(async (ctx) => {
          ctx.document.body.search('Locked').getFirst().delete();
          await ctx.sync();
        })
      ).rejects.toMatchObject(refused);
      await copy.run(async (ctx) => {
        ctx.document.body.search('Tuesday').getFirst().delete();
        await ctx.sync();
      });
      const deleted = await mainXmlOf(copy);
      expect(deleted).not.toContain('Tuesday');
      expect(deleted).toContain('Locked');
      expect(deleted).toContain('Unchanged');
      expect(deleted).toContain('<w:permEnd');
    } finally {
      copy.dispose();
    }
  } finally {
    api.dispose();
  }
});

test('one denied write rolls back all replacements in the sync', async () => {
  const api = await serverRuntime(source());
  try {
    const before = await mainXmlOf(api);
    await expect(
      api.run(async (ctx) => {
        for (const word of ['Sunday', 'Locked'])
          ctx.document.body.search(word).getFirst().insertText('Monday', 'Replace');
        await ctx.sync();
      })
    ).rejects.toMatchObject(refused);
    expect(await mainXmlOf(api)).toBe(before);
  } finally {
    api.dispose();
  }
});

test('author names do not prove access and a formatting restriction still applies', async () => {
  for (const [attrs, restriction] of [
    ['w:ed="Reader" w:edGrp="everyone"', ''],
    ['w:edGrp="editors"', ''],
    ['w:edGrp="everyone"', 'w:formatting="1"'],
  ] as const) {
    const api = await serverRuntime(source(attrs, restriction));
    try {
      const before = await mainXmlOf(api);
      await expect(
        api.run(async (ctx) => {
          ctx.document.body.search('Sunday').getFirst().font.italic = true;
          await ctx.sync();
        })
      ).rejects.toMatchObject(refused);
      expect(await mainXmlOf(api)).toBe(before);
    } finally {
      api.dispose();
    }
  }
});

test('the browser API respects both the editing range and the host viewing mode', async () => {
  for (const mode of ['edit', 'view'] as const) {
    const editor = createDocxEditor({
      container: document.createElement('div'),
      mode,
      document: source(),
      fonts: [],
    });
    const api = DocxEditor.createBrowser(editor);
    const replace = (key: string) =>
      api.run(async (ctx) => {
        ctx.document.body.search(key).getFirst().insertText('Tuesday', 'Replace');
        await ctx.sync();
      });
    try {
      if (mode === 'edit') {
        await replace('Sunday');
        await api.run(async (ctx) => {
          ctx.document.body.search('Tuesday').getFirst().font.bold = true;
          await ctx.sync();
        });
        await expect(replace('Locked')).rejects.toMatchObject(refused);
      } else {
        await expect(replace('Sunday')).rejects.toMatchObject({
          code: 'GeneralException',
          debugInfo: { innerError: { code: 'edit.read-only' } },
        });
      }
      const expected = mode === 'edit' ? 'Tuesday' : 'Sunday';
      expect(editor.surface!.session.bodyText()).toBe(`Locked\n${expected}\nUnchanged`);
    } finally {
      api.dispose();
      editor.destroy();
    }
  }
});

test('a range replacement preserves the order of touching permissions', async () => {
  const opening = (id: number) => '<w:permStart w:id="' + id + '" w:edGrp="everyone"/>';
  const closing = (id: number) => '<w:permEnd w:id="' + id + '"/>';
  const run = (s: string) => '<w:r><w:t>' + s + '</w:t></w:r>';
  for (const prefix of [
    opening(3) + run('A') + closing(3) + opening(4),
    opening(3) + run('A') + opening(4) + run('B') + closing(3),
  ]) {
    const api = await serverRuntime(
      buildDocx({
        settings: '<w:documentProtection w:edit="readOnly" w:enforcement="1"/>',
        body: '<w:p>' + prefix + run('Sunday') + closing(4) + '</w:p>',
      })
    );
    try {
      await api.run(async (ctx) => {
        ctx.document.body.search('Sunday').getFirst().insertText('Monday', 'Replace');
        await ctx.sync();
      });
      const xml = await mainXmlOf(api);
      expect(xml).toContain(run('Monday') + closing(4));
      expect(xml.indexOf('Monday')).toBeGreaterThan(xml.indexOf(closing(3)));
    } finally {
      api.dispose();
    }
  }
});

test('the full formatting range needs one permission in one paragraph', async () => {
  const grant = (id: number, text: string) =>
    '<w:permStart w:id="' +
    id +
    '" w:edGrp="everyone"/><w:r><w:t>' +
    text +
    '</w:t></w:r><w:permEnd w:id="' +
    id +
    '"/>';
  for (const multi of [false, true]) {
    const body = '<w:p>' + grant(1, 'a') + (multi ? '</w:p><w:p>' : '') + grant(2, 'b') + '</w:p>';
    const api = await serverRuntime(
      buildDocx({ body, settings: '<w:documentProtection w:edit="readOnly" w:enforcement="1"/>' })
    );
    try {
      const before = await mainXmlOf(api);
      await expect(
        api.run(async (ctx) => {
          const target = multi
            ? ctx.document.body.getRange()
            : ctx.document.body.search('ab').getFirst();
          target.font.bold = true;
          await ctx.sync();
        })
      ).rejects.toMatchObject(refused);
      expect(await mainXmlOf(api)).toBe(before);
    } finally {
      api.dispose();
    }
  }
});

test('a protected column inside a row control keeps its permissions across sync and reopen', async () => {
  const start = '<w:permStart w:id="7" w:edGrp="everyone" w:colFirst="1" w:colLast="1"/>';
  const end = '<w:permEnd w:id="7"/>';
  const cell = (text: string) => `<w:tc>${p(text)}</w:tc>`;
  const bytes = buildDocx({
    settings: '<w:documentProtection w:edit="readOnly" w:enforcement="1"/>',
    body:
      '<w:tbl><w:tblPr/><w:tblGrid>' +
      '<w:gridCol w:w="1500"/>'.repeat(3) +
      '</w:tblGrid><w:sdt><w:sdtContent><w:tr>' +
      `<w:tc>${start}${p('West')}</w:tc>` +
      `<w:customXml w:element="total">${cell('Five')}</w:customXml>` +
      `<w:tc>${p('East')}${end}</w:tc>` +
      '</w:tr></w:sdtContent></w:sdt></w:tbl><w:p/>',
  });
  const api = await serverRuntime(bytes);
  try {
    const original = await mainXmlOf(api);
    const replace = (words: string[]) =>
      api.run(async (ctx) => {
        for (const word of words)
          ctx.document.body.search(word).getFirst().insertText('Six', 'Replace');
        await ctx.sync();
      });
    await expect(replace(['Five', 'West'])).rejects.toMatchObject(refused);
    expect(await mainXmlOf(api)).toBe(original);
    await replace(['Five']);
    expect(await mainXmlOf(api)).toBe(original.replace('>Five</w:t>', '>Six</w:t>'));
    const copy = await reopen(api);
    try {
      await expect(
        copy.run(async (ctx) => {
          ctx.document.body.search('East').getFirst().delete();
          await ctx.sync();
        })
      ).rejects.toMatchObject(refused);
      await copy.run(async (ctx) => {
        ctx.document.body.search('Six').getFirst().font.italic = true;
        await ctx.sync();
      });
      expect(await mainXmlOf(copy)).toMatch(
        /<w:customXml [^>]+><w:tc>.*?<w:i[ />].*?>Six<\/w:t>.*?<\/w:customXml>/s
      );
    } finally {
      copy.dispose();
    }
  } finally {
    api.dispose();
  }
});
