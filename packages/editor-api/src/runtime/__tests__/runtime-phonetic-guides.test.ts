/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/editor-api/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
import { expect, test } from 'bun:test';
import { strFromU8, unzipSync } from 'fflate';
import { DocxEditor } from '../../index.ts';
import { docx } from './support/docx.ts';

const markup =
  '<w:p><w:r><w:t>ab</w:t><w:ruby><w:rubyPr><w:rubyAlign w:val="center"/>' +
  '<w:hps w:val="12"/><w:hpsRaise w:val="24"/><w:hpsBaseText w:val="24"/>' +
  '<w:lid w:val="en-US"/></w:rubyPr><w:rt><w:r><w:t>WIL-oh</w:t></w:r></w:rt>' +
  '<w:rubyBase><w:r><w:t>wil</w:t></w:r><w:r><w:t>low</w:t></w:r></w:rubyBase>' +
  '</w:ruby><w:t>cd</w:t></w:r></w:p>';
const source = docx(markup);
const xml = (bytes: Uint8Array) => strFromU8(unzipSync(bytes)['word/document.xml']!);

test('read base text once and only return matches that cover complete phonetic guides', async () => {
  const runtime = await DocxEditor.createServer(source);
  try {
    await runtime.run(async (context) => {
      const body = context.document.body;
      const paragraph = body.paragraphs.getFirst();
      const whole = paragraph.getRange('Whole');
      const partial = paragraph.search('wil');
      partial.load('items');
      const queries = [
        'willow',
        'WIL-oh',
        'wil',
        'low',
        'bwil',
        'lowc',
        'bwillowc',
        'abcd',
        'cd',
      ].map((q) => body.search(q));
      paragraph.load('text');
      whole.load('text');
      for (const query of queries) query.load('items');
      await context.sync();
      expect(partial.items).toHaveLength(0);
      expect(paragraph.text).toBe('abwillowcd');
      expect(whole.text).toBe('abwillowcd');
      expect(queries.map((q) => q.items.length)).toEqual([1, 0, 0, 0, 0, 0, 1, 0, 1]);
      const match = queries[0]!.items[0]!;
      const around = queries[6]!.items[0]!;
      // A derived range must resolve before it can serve as the search scope.
      const complete = whole.search('willow');
      complete.load('items');
      match.load('text');
      around.load('text');
      await context.sync();
      expect(complete.items).toHaveLength(1);
      expect([match.text, around.text]).toEqual(['willow', 'bwillowc']);
      queries[8]!.items[0]!.insertText('end', 'Replace');
      await context.sync();
    });
    const bytes = await runtime.save();
    expect(xml(bytes)).toContain('<w:ruby>');
    const next = await DocxEditor.createServer(bytes);
    try {
      await next.run(async (context) => {
        const body = context.document.body;
        body.load('text');
        await context.sync();
        expect(body.text).toBe('abwillowend');
      });
    } finally {
      next.dispose();
    }
  } finally {
    runtime.dispose();
  }
});

test.each(['replace', 'accept', 'reject'])(
  'replace a complete guide and %s the change',
  async (decision) => {
    const runtime = await DocxEditor.createServer(source, { author: 'Reviewer' });
    try {
      await runtime.run(async (context) => {
        if (decision !== 'replace') context.document.changeTrackingMode = 'TrackMineOnly';
        const results = context.document.body.search('willow');
        results.load('items');
        await context.sync();
        expect(results.items).toHaveLength(1);
        results.items[0]!.insertText('oak', 'Replace');
        await context.sync();
      });
      if (decision !== 'replace') {
        expect(xml(await runtime.save())).toMatch(/<w:del [^>]*>(?:(?!<\/w:del>).)*<w:ruby>/s);
        await runtime.run(async (context) => {
          if (decision === 'accept') context.document.revisions.acceptAll();
          else context.document.revisions.rejectAll();
          await context.sync();
        });
      }
      const saved = await runtime.save();
      const result = xml(saved);
      expect(result.includes('<w:ruby>')).toBe(decision === 'reject');
      expect(result.includes('WIL-oh')).toBe(decision === 'reject');
      const next = await DocxEditor.createServer(saved);
      try {
        await next.run(async (context) => {
          const body = context.document.body;
          body.load('text');
          await context.sync();
          expect(body.text).toBe(decision === 'reject' ? 'abwillowcd' : 'aboakcd');
        });
      } finally {
        next.dispose();
      }
    } finally {
      runtime.dispose();
    }
  }
);

test('a rich text control reports the same base as its paragraph', async () => {
  const tag = '<w:sdt><w:sdtPr><w:id w:val="12"/><w:richText/></w:sdtPr><w:sdtContent>';
  const runtime = await DocxEditor.createServer(
    docx(markup.replace('<w:p>', '<w:p>' + tag).replace('</w:p>', '</w:sdtContent></w:sdt></w:p>'))
  );
  try {
    await runtime.run(async (context) => {
      const control = context.document.contentControls.getFirst();
      const paragraph = context.document.body.paragraphs.getFirst();
      control.load('text');
      paragraph.load('text');
      await context.sync();
      expect(control.text).toBe('abwillowcd');
      expect(paragraph.text).toBe(control.text);
    });
  } finally {
    runtime.dispose();
  }
});
