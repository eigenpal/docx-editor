/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/editor-api/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// `Range.insertField` with `MergeField` (MERGEFIELD, ECMA-376 §17.16.5.35): the field names a
// data field, takes its own switches and the `\*` text formats (§17.16.4.3), and is never
// evaluated. `Field.result.insertText` writes the text the field shows until a merge fills it.
import { describe, expect, test } from 'bun:test';
import { strFromU8, unzipSync } from 'fflate';
import { DocxEditor, type DocxEditorServerRuntime, type RequestContext } from '../../index.ts';
import { docx, p } from './support/docx.ts';

const AUTHOR = 'Merge agent';
const SAMPLE = docx(p('Dear , welcome.'));

async function documentXml(runtime: DocxEditorServerRuntime): Promise<string> {
  return strFromU8(unzipSync(await runtime.save())['word/document.xml']!);
}

async function bodyText(c: RequestContext): Promise<string> {
  c.document.body.load('text');
  await c.sync();
  return c.document.body.text;
}

/** Insert a merge field after "Dear " and show `shown` until a merge fills it in. */
async function insertMergeField(
  runtime: DocxEditorServerRuntime,
  text: string,
  shown: string,
  options: { tracked?: boolean; fieldType?: 'MergeField' | 'Empty' } = {}
): Promise<void> {
  await runtime.run(async (c) => {
    if (options.tracked) c.document.changeTrackingMode = 'TrackMineOnly';
    const field = c.document.body
      .search('Dear ')
      .getFirst()
      .insertField('After', options.fieldType ?? 'MergeField', text);
    await c.sync();
    field.result.insertText(shown, 'Replace');
    await c.sync();
  });
}

describe('Range.insertField with MergeField', () => {
  test('writes a complex MERGEFIELD whose result shows the tag, and keeps it on reopen', async () => {
    const runtime = await DocxEditor.createServer(SAMPLE, { author: AUTHOR });
    try {
      await insertMergeField(runtime, 'FirstName \\* MERGEFORMAT', '«FirstName»');
      await runtime.run(async (c) => {
        expect(await bodyText(c)).toBe('Dear «FirstName», welcome.');
        const field = c.document.body.fields.getFirst();
        field.load('code');
        await c.sync();
        expect(field.code.trim()).toBe('MERGEFIELD FirstName \\* MERGEFORMAT');
      });
      const xml = await documentXml(runtime);
      expect(xml).toMatch(
        /w:fldCharType="begin".*<w:instrText[^>]*> MERGEFIELD FirstName \\\* MERGEFORMAT <\/w:instrText>.*w:fldCharType="separate".*<w:t>«FirstName»<\/w:t>.*w:fldCharType="end"/
      );
      const reopened = await DocxEditor.createServer(await runtime.save(), { author: AUTHOR });
      try {
        await reopened.run(async (c) => {
          expect(await bodyText(c)).toBe('Dear «FirstName», welcome.');
        });
      } finally {
        reopened.dispose();
      }
    } finally {
      runtime.dispose();
    }
  });

  test('takes a quoted name with spaces and the before and after text switches', async () => {
    const runtime = await DocxEditor.createServer(SAMPLE, { author: AUTHOR });
    try {
      await insertMergeField(runtime, '"First Name" \\b "Mx " \\f "!"', '«First Name»');
      expect(await documentXml(runtime)).toContain(
        '> MERGEFIELD &quot;First Name&quot; \\b &quot;Mx &quot; \\f &quot;!&quot; </w:instrText>'
      );
    } finally {
      runtime.dispose();
    }
  });

  test('takes a quoted name that matches a refused field type', async () => {
    const runtime = await DocxEditor.createServer(SAMPLE, { author: AUTHOR });
    try {
      await insertMergeField(runtime, '"Link"', '«Link»');
      expect(await documentXml(runtime)).toContain('> MERGEFIELD &quot;Link&quot; </w:instrText>');
    } finally {
      runtime.dispose();
    }
  });

  test('takes the numeric and date picture switches', async () => {
    const runtime = await DocxEditor.createServer(SAMPLE, { author: AUTHOR });
    try {
      await insertMergeField(runtime, 'Amount \\# "0.00"', '«Amount»');
      expect(await documentXml(runtime)).toContain(
        '> MERGEFIELD Amount \\# &quot;0.00&quot; </w:instrText>'
      );
    } finally {
      runtime.dispose();
    }
  });

  test('takes the whole instruction with Empty', async () => {
    const runtime = await DocxEditor.createServer(SAMPLE, { author: AUTHOR });
    try {
      await insertMergeField(runtime, 'MERGEFIELD City \\m', '«City»', { fieldType: 'Empty' });
      expect(await documentXml(runtime)).toContain('> MERGEFIELD City \\m </w:instrText>');
    } finally {
      runtime.dispose();
    }
  });

  test('a tracked merge field and its result are one insertion that reject removes', async () => {
    const runtime = await DocxEditor.createServer(SAMPLE, { author: AUTHOR });
    try {
      await insertMergeField(runtime, 'FirstName', '«FirstName»', { tracked: true });
      const xml = await documentXml(runtime);
      expect(xml.match(/<w:ins /g)).toHaveLength(1);
      expect(/<w:ins [^>]*>(.*?)<\/w:ins>/.exec(xml)![1]).toContain('«FirstName»');
      await runtime.run(async (c) => {
        c.document.body.revisions.rejectAll();
        await c.sync();
        expect(await bodyText(c)).toBe('Dear , welcome.');
      });
    } finally {
      runtime.dispose();
    }
  });

  for (const text of [
    '',
    'First Name',
    'FirstName \\* "Upper"',
    'FirstName \\b',
    'FirstName \\h',
    'FirstName INCLUDETEXT',
    'Link',
    'FirstName \\b "https://example.com"',
  ]) {
    test(`refuses ${JSON.stringify(text)} and writes nothing`, async () => {
      const runtime = await DocxEditor.createServer(SAMPLE, { author: AUTHOR });
      try {
        const before = await documentXml(runtime);
        let failure: unknown;
        await runtime
          .run(async (c) => {
            c.document.body.search('Dear ').getFirst().insertField('After', 'MergeField', text);
            await c.sync();
          })
          .catch((error: unknown) => {
            failure = error;
          });
        expect(failure).toMatchObject({ code: 'InvalidArgument' });
        expect(await documentXml(runtime)).toBe(before);
      } finally {
        runtime.dispose();
      }
    });
  }
});
