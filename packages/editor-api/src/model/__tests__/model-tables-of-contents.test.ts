/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/editor-api/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// `document.tablesOfContents`: the TOC fields of the main body (ECMA-376 Part 1, §17.16.5.68).
import { describe, expect, test } from 'bun:test';
import { createFixedMeasurer } from '@docx-editor.dev/core/layout';
import { DocxEditor, DocxEditorError } from '../../index.ts';
import { mainXmlOf } from './support/documents.ts';
import { withStyles } from './support/style-documents.ts';

const STYLES =
  '<w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/></w:style>' +
  '<w:style w:type="paragraph" w:styleId="Heading1"><w:name w:val="heading 1"/>' +
  '<w:pPr><w:outlineLvl w:val="0"/></w:pPr></w:style>';

const row = (title: string, page: string) =>
  `<w:p><w:r><w:t>${title}</w:t></w:r><w:r><w:tab/></w:r><w:r><w:t>${page}</w:t></w:r></w:p>`;

/** A TOC field with two stale rows, in a table of contents gallery control. */
function toc(instruction = 'TOC \\o "1-3" \\h \\z', control = '') {
  return (
    `<w:sdt><w:sdtPr>${control}<w:docPartObj><w:docPartGallery w:val="Table of Contents"/>` +
    '<w:docPartUnique/></w:docPartObj></w:sdtPr><w:sdtContent>' +
    '<w:p><w:r><w:t>Contents</w:t></w:r></w:p>' +
    `<w:p><w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText xml:space="preserve"> ${instruction} </w:instrText></w:r>` +
    '<w:r><w:fldChar w:fldCharType="separate"/></w:r><w:r><w:t>Intro</w:t></w:r><w:r><w:tab/></w:r><w:r><w:t>9</w:t></w:r></w:p>' +
    row('Second', '9') +
    '<w:p><w:r><w:fldChar w:fldCharType="end"/></w:r></w:p>' +
    '</w:sdtContent></w:sdt>'
  );
}

const heading = (text: string, pageBreak = false) =>
  `<w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr>${pageBreak ? '<w:r><w:br w:type="page"/></w:r>' : ''}<w:r><w:t>${text}</w:t></w:r></w:p>`;

const figures =
  '<w:p><w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText xml:space="preserve"> TOC \\h \\c "Figure" </w:instrText></w:r>' +
  '<w:r><w:fldChar w:fldCharType="separate"/></w:r><w:r><w:t>Figure 1</w:t></w:r></w:p>' +
  '<w:p><w:r><w:fldChar w:fldCharType="end"/></w:r></w:p>';

function documentWith(tocXml = toc(), extra = '') {
  return withStyles(
    STYLES,
    tocXml + extra + heading('Intro') + heading('Second', true) + '<w:sectPr/>'
  );
}

const pagination = { pagination: { measurer: createFixedMeasurer(6, 14) } };

async function codeOf(run: () => Promise<unknown>): Promise<string | undefined> {
  try {
    await run();
  } catch (error) {
    return error instanceof DocxEditorError ? error.code : String(error);
  }
  return undefined;
}

describe('document.tablesOfContents', () => {
  test('lists the TOC fields of the body and reads their switches', async () => {
    const runtime = await DocxEditor.createServer(documentWith(toc(), figures));
    await runtime.run(async (context) => {
      const tables = context.document.tablesOfContents;
      tables.load(
        'items/upperHeadingLevel,items/lowerHeadingLevel,items/arePageNumbersIncluded,' +
          'items/areBuiltInHeadingStylesUsed,items/areFieldsUsed,items/areHyperlinksUsedOnWeb,' +
          'items/arePageNumbersHiddenOnWeb'
      );
      await context.sync();
      // The `\c` field is a table of figures, so it is not in this collection.
      expect(tables.items).toHaveLength(1);
      const [table] = tables.items;
      expect({
        upperHeadingLevel: table!.upperHeadingLevel,
        lowerHeadingLevel: table!.lowerHeadingLevel,
        arePageNumbersIncluded: table!.arePageNumbersIncluded,
        areBuiltInHeadingStylesUsed: table!.areBuiltInHeadingStylesUsed,
        areFieldsUsed: table!.areFieldsUsed,
        areHyperlinksUsedOnWeb: table!.areHyperlinksUsedOnWeb,
        arePageNumbersHiddenOnWeb: table!.arePageNumbersHiddenOnWeb,
      }).toEqual({
        upperHeadingLevel: 1,
        lowerHeadingLevel: 3,
        arePageNumbersIncluded: true,
        areBuiltInHeadingStylesUsed: true,
        areFieldsUsed: false,
        areHyperlinksUsedOnWeb: true,
        arePageNumbersHiddenOnWeb: true,
      });
      const range = table!.range;
      range.load('text');
      await context.sync();
      expect(range.text).toContain('Intro');
      expect(range.text).toContain('Second');
      expect(range.text).not.toContain('Contents');
    });
    runtime.dispose();
  });

  test('answers an empty collection for a document with no table of contents', async () => {
    const runtime = await DocxEditor.createServer(withStyles(STYLES, heading('Intro')));
    await runtime.run(async (context) => {
      const tables = context.document.tablesOfContents;
      tables.load('items');
      await context.sync();
      expect(tables.items).toEqual([]);
    });
    runtime.dispose();
  });

  test('updatePageNumbers rewrites each row from the pages and keeps the rows', async () => {
    const runtime = await DocxEditor.createServer(documentWith(), pagination);
    await runtime.run(async (context) => {
      const tables = context.document.tablesOfContents;
      tables.load('items');
      await context.sync();
      tables.items[0]!.updatePageNumbers();
      await context.sync();
    });
    const xml = await mainXmlOf(runtime);
    expect(xml).toMatch(/Intro<\/w:t>[\s\S]*?<w:t[^>]*>1<\/w:t>/);
    expect(xml).toMatch(/Second<\/w:t>[\s\S]*?<w:t[^>]*>2<\/w:t>/);
    expect(xml).not.toMatch(/<w:t[^>]*>9<\/w:t>/);
    runtime.dispose();
  });

  test('updatePageNumbers refuses without pagination and leaves the document unchanged', async () => {
    const runtime = await DocxEditor.createServer(documentWith());
    const before = await mainXmlOf(runtime);
    const code = await codeOf(() =>
      runtime.run(async (context) => {
        const tables = context.document.tablesOfContents;
        tables.load('items');
        await context.sync();
        tables.items[0]!.updatePageNumbers();
        await context.sync();
      })
    );
    expect(code).toBe('NotSupported');
    expect(await mainXmlOf(runtime)).toBe(before);
    runtime.dispose();
  });

  test('updatePageNumbers refuses switches the engine cannot read', async () => {
    const runtime = await DocxEditor.createServer(
      documentWith(toc('TOC \\o "1-3" \\p "-"')),
      pagination
    );
    const code = await codeOf(() =>
      runtime.run(async (context) => {
        const tables = context.document.tablesOfContents;
        tables.load('items');
        await context.sync();
        tables.items[0]!.updatePageNumbers();
        await context.sync();
      })
    );
    expect(code).toBe('NotSupported');
    runtime.dispose();
  });

  test('updatePageNumbers refuses `\\n` with a level range', async () => {
    const runtime = await DocxEditor.createServer(
      documentWith(toc('TOC \\o "1-3" \\n "2-3"')),
      pagination
    );
    const code = await codeOf(() =>
      runtime.run(async (context) => {
        const tables = context.document.tablesOfContents;
        tables.load('items');
        await context.sync();
        tables.items[0]!.updatePageNumbers();
        await context.sync();
      })
    );
    expect(code).toBe('NotSupported');
    runtime.dispose();
  });

  for (const order of ['edit first', 'update first'] as const) {
    test(`updatePageNumbers refuses to share a sync with an edit (${order})`, async () => {
      const runtime = await DocxEditor.createServer(documentWith(), pagination);
      const before = await mainXmlOf(runtime);
      const code = await codeOf(() =>
        runtime.run(async (context) => {
          const tables = context.document.tablesOfContents;
          tables.load('items');
          await context.sync();
          const edit = () => context.document.body.insertParagraph('More text', 'Start');
          if (order === 'edit first') edit();
          tables.items[0]!.updatePageNumbers();
          if (order === 'update first') edit();
          await context.sync();
        })
      );
      expect(code).toBe('ConflictingChanges');
      expect(await mainXmlOf(runtime)).toBe(before);
      runtime.dispose();
    });
  }

  test('updatePageNumbers refuses under TrackMineOnly', async () => {
    const runtime = await DocxEditor.createServer(documentWith(), {
      ...pagination,
      author: 'Ada',
    });
    const code = await codeOf(() =>
      runtime.run(async (context) => {
        context.document.changeTrackingMode = 'TrackMineOnly';
        const tables = context.document.tablesOfContents;
        tables.load('items');
        await context.sync();
        tables.items[0]!.updatePageNumbers();
        await context.sync();
      })
    );
    expect(code).toBe('NotSupported');
    runtime.dispose();
  });

  test('delete removes the field and its rows, and the headings stay', async () => {
    const runtime = await DocxEditor.createServer(documentWith());
    await runtime.run(async (context) => {
      const tables = context.document.tablesOfContents;
      tables.load('items');
      await context.sync();
      const table = tables.items[0]!;
      table.delete();
      await context.sync();

      const again = context.document.tablesOfContents;
      again.load('items');
      await context.sync();
      expect(again.items).toEqual([]);

      // The deleted object refuses rather than naming something else.
      table.load('upperHeadingLevel');
      const code = await codeOf(() => context.sync());
      expect(code).toBe('InvalidObjectPath');
    });
    const xml = await mainXmlOf(runtime);
    expect(xml).not.toContain('TOC \\o');
    expect(xml).toContain('Intro');
    expect(xml).toContain('Second');
    runtime.dispose();
  });

  test('delete refuses a table of contents in a locked content control', async () => {
    const runtime = await DocxEditor.createServer(
      documentWith(toc(undefined, '<w:lock w:val="sdtContentLocked"/>'))
    );
    const before = await mainXmlOf(runtime);
    const code = await codeOf(() =>
      runtime.run(async (context) => {
        const tables = context.document.tablesOfContents;
        tables.load('items');
        await context.sync();
        tables.items[0]!.delete();
        await context.sync();
      })
    );
    expect(code).toBe('InvalidArgument');
    expect(await mainXmlOf(runtime)).toBe(before);
    runtime.dispose();
  });

  test('refuses writes, add, markTocEntry, and unread properties with NotSupported', async () => {
    const runtime = await DocxEditor.createServer(documentWith());
    await runtime.run(async (context) => {
      const tables = context.document.tablesOfContents;
      tables.load('items');
      await context.sync();
      const table = tables.items[0]!;
      const body = context.document.body.getRange('Whole');
      const refusals = [
        () => (table.upperHeadingLevel = 2),
        () => (table.arePageNumbersIncluded = false),
        () => table.set({}),
        () => table.tableId,
        () => table.tabLeader,
        () => table.arePageNumbersRightAligned,
        () => table.load('tableId'),
        () => tables.add(body),
        () => tables.markTocEntry(body),
      ];
      for (const refusal of refusals) {
        let code: string | undefined;
        try {
          refusal();
        } catch (error) {
          code = error instanceof DocxEditorError ? error.code : String(error);
        }
        expect(code).toBe('NotSupported');
      }
    });
    runtime.dispose();
  });
});
