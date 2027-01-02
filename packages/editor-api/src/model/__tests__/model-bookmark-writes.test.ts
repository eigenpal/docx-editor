/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/editor-api/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// Range.insertBookmark, Range.getBookmarks, Document.deleteBookmark, Document.getBookmarkRange,
// Document.getBookmarkRangeOrNullObject and Bookmark.delete, against a server runtime, with a
// save and reopen where the document's shape changed.

import { describe, expect, test } from 'bun:test';
import { strFromU8, unzipSync } from 'fflate';
import { isDocxEditorError } from '../../runtime/errors.ts';
import { DocxEditor } from '../../index.ts';
import type { DocxEditorServerRuntime } from '../../runtime/runtime.ts';
import {
  WITH_BOOKMARKED_STORIES,
  docx,
  mainXmlOf,
  p,
  reopen,
  serverRuntime,
} from './support/documents.ts';

async function codeOf(call: () => Promise<unknown>): Promise<string> {
  try {
    await call();
  } catch (error) {
    if (isDocxEditorError(error)) return error.code;
    throw error;
  }
  throw new Error('the call did not fail');
}

// Every character is unique, so a search names exactly one range.
const SAMPLE = docx(
  '<w:p><w:r><w:t>pqrs</w:t></w:r><w:bookmarkStart w:id="1" w:name="rng"/>' +
    '<w:r><w:t>tuv</w:t></w:r><w:bookmarkEnd w:id="1"/><w:r><w:t>wxyz</w:t></w:r>' +
    '<w:bookmarkStart w:id="2" w:name="pt"/><w:bookmarkEnd w:id="2"/>' +
    '<w:bookmarkStart w:id="3" w:name="_hid"/><w:r><w:t>ABC</w:t></w:r><w:bookmarkEnd w:id="3"/></w:p>'
);
const TEXT = 'pqrstuvwxyzABC';

/** The names `getBookmarks` answers for offsets `start`..`end` of the first paragraph. */
async function namesIn(
  runtime: DocxEditorServerRuntime,
  start: number,
  end: number,
  includeHidden?: boolean,
  includeAdjacent?: boolean
): Promise<string[]> {
  return runtime.run(async (context) => {
    const found = context.document.body.search(TEXT.slice(start, end), {
      matchCase: true,
    });
    found.load('items');
    await context.sync();
    const names = found.items[0]!.getBookmarks(includeHidden, includeAdjacent);
    await context.sync();
    return names.value;
  });
}

describe('Range.getBookmarks', () => {
  test('answers bookmarks that share text, point bookmarks inside, and only those', async () => {
    const runtime = await serverRuntime(SAMPLE);
    expect(await namesIn(runtime, 4, 7)).toEqual(['rng']);
    expect(await namesIn(runtime, 5, 6)).toEqual(['rng']);
    expect(await namesIn(runtime, 0, 4)).toEqual([]);
    expect(await namesIn(runtime, 7, 9)).toEqual([]);
    expect(await namesIn(runtime, 10, 12)).toEqual(['pt']);
    expect(await namesIn(runtime, 9, 11)).toEqual([]);
  });

  test('adds adjacent bookmarks and hidden ones on request', async () => {
    const runtime = await serverRuntime(SAMPLE);
    expect(await namesIn(runtime, 0, 4, false, true)).toEqual(['rng']);
    expect(await namesIn(runtime, 9, 11, false, true)).toEqual(['pt']);
    expect(await namesIn(runtime, 11, 14)).toEqual(['pt']);
    expect(await namesIn(runtime, 11, 14, true)).toEqual(['pt', '_hid']);
  });

  test('an empty range answers the bookmark that starts there', async () => {
    const runtime = await serverRuntime(
      docx(
        '<w:p><w:bookmarkStart w:id="1" w:name="lead"/><w:r><w:t>Lead</w:t></w:r>' +
          '<w:bookmarkEnd w:id="1"/></w:p>'
      )
    );
    const names = await runtime.run(async (context) => {
      const result = context.document.body.getRange('Start').getBookmarks();
      await context.sync();
      return result.value;
    });
    expect(names).toEqual(['lead']);
  });

  test('refuses non-boolean flags', async () => {
    const runtime = await serverRuntime(SAMPLE);
    expect(
      await codeOf(() =>
        runtime.run(async (context) => {
          const range = context.document.body.getRange('Whole');
          (range.getBookmarks as (hidden: unknown) => unknown)('yes');
          await context.sync();
        })
      )
    ).toBe('InvalidArgument');
  });
});

describe('Range.insertBookmark', () => {
  test('bookmarks a range, survives save and reopen, and moves a same-name bookmark', async () => {
    const runtime = await serverRuntime(docx(p('Hello world')));
    await runtime.run(async (context) => {
      const found = context.document.body.search('world');
      found.load('items');
      await context.sync();
      found.items[0]!.insertBookmark('Greeting');
      await context.sync();
    });
    const reopened = await reopen(runtime);
    const text = await reopened.run(async (context) => {
      const range = context.document.getBookmarkRange('greeting');
      range.load('text');
      await context.sync();
      return range.text;
    });
    expect(text).toBe('world');
    await reopened.run(async (context) => {
      const found = context.document.body.search('Hello');
      found.load('items');
      await context.sync();
      found.items[0]!.insertBookmark('GREETING');
      await context.sync();
    });
    const xml = await mainXmlOf(reopened);
    expect(xml.match(/w:bookmarkStart/g)).toHaveLength(1);
    expect(xml).toContain('w:name="GREETING"');
  });

  test('adds a hidden bookmark with an underscore name', async () => {
    const runtime = await serverRuntime(docx(p('Hello')));
    await runtime.run(async (context) => {
      context.document.body.getRange('Start').insertBookmark('_Ref1');
      await context.sync();
    });
    expect(await mainXmlOf(runtime)).toContain('w:name="_Ref1"');
  });

  test('refuses invalid names without writing', async () => {
    const runtime = await serverRuntime(docx(p('Hello')));
    for (const name of ['1st', 'two words', 'a-b', 'x'.repeat(41), '']) {
      expect(
        await codeOf(() =>
          runtime.run(async (context) => {
            context.document.body.getRange('Whole').insertBookmark(name);
            await context.sync();
          })
        )
      ).toBe('InvalidArgument');
    }
    expect(await mainXmlOf(runtime)).not.toContain('bookmarkStart');
  });

  test('a bad name fails the sync, not the call, and the batch writes nothing', async () => {
    const runtime = await serverRuntime(docx(p('Hello')));
    const queued: string[] = [];
    const code = await codeOf(() =>
      runtime.run(async (context) => {
        const range = context.document.body.getRange('Whole');
        range.insertBookmark('Good');
        range.insertBookmark('');
        (context.document.deleteBookmark as (name: unknown) => void)(7);
        queued.push('queued');
        await context.sync();
      })
    );
    expect(queued).toEqual(['queued']);
    expect(code).toBe('InvalidArgument');
    expect(await mainXmlOf(runtime)).not.toContain('bookmarkStart');
  });

  test('moves a name another story declares, in the same sync', async () => {
    const runtime = await serverRuntime(WITH_BOOKMARKED_STORIES);
    await runtime.run(async (context) => {
      const sections = context.document.sections;
      sections.load('items');
      await context.sync();
      const header = sections.items[0]!.getHeader('Primary');
      await context.sync();
      const found = header.search('header');
      found.load('items');
      await context.sync();
      found.items[0]!.insertBookmark('first');
      // A missing name changes nothing and does not stop the header write.
      context.document.deleteBookmark('Missing');
      await context.sync();
    });
    const reopened = await reopen(runtime);
    expect(await mainXmlOf(reopened)).not.toContain('w:name="First"');
    const headerNames = await reopened.run(async (context) => {
      const sections = context.document.sections;
      sections.load('items');
      await context.sync();
      const header = sections.items[0]!.getHeader('Primary');
      await context.sync();
      const bookmarks = header.bookmarks;
      bookmarks.load('items');
      await context.sync();
      for (const bookmark of bookmarks.items) bookmark.load('name');
      await context.sync();
      return bookmarks.items.map((bookmark) => bookmark.name);
    });
    expect(headerNames).toContain('first');
  });

  test('replacing a bookmark range removes the bookmark with its text', async () => {
    const runtime = await serverRuntime(SAMPLE);
    await runtime.run(async (context) => {
      context.document.getBookmarkRange('rng').insertText('ZZ', 'Replace');
      await context.sync();
    });
    const xml = await mainXmlOf(runtime);
    expect(xml).toContain('ZZ');
    expect(xml).not.toContain('w:name="rng"');
  });

  test('writes directly with TrackMineOnly: a bookmark is not a revision', async () => {
    const runtime = await DocxEditor.createServer(docx(p('Hello')), { author: 'Agent' });
    await runtime.run(async (context) => {
      context.document.changeTrackingMode = 'TrackMineOnly';
      context.document.body.getRange('Whole').insertBookmark('Tracked');
      await context.sync();
    });
    const xml = await mainXmlOf(runtime);
    expect(xml).toContain('w:name="Tracked"');
    expect(xml).not.toContain('<w:ins');
  });

  test('moves a name from another story with TrackMineOnly, still without a revision', async () => {
    const runtime = await DocxEditor.createServer(WITH_BOOKMARKED_STORIES, { author: 'Agent' });
    await runtime.run(async (context) => {
      context.document.changeTrackingMode = 'TrackMineOnly';
      const sections = context.document.sections;
      sections.load('items');
      await context.sync();
      const header = sections.items[0]!.getHeader('Primary');
      await context.sync();
      const found = header.search('header');
      found.load('items');
      await context.sync();
      found.items[0]!.insertBookmark('first');
      await context.sync();
    });
    const xml = await mainXmlOf(runtime);
    expect(xml).not.toContain('w:name="First"');
    expect(xml).not.toContain('<w:del');
  });
});

describe('Document bookmarks by name', () => {
  test('getBookmarkRange reads the body before headers, and a missing name is ItemNotFound', async () => {
    const runtime = await serverRuntime(WITH_BOOKMARKED_STORIES);
    const text = await runtime.run(async (context) => {
      const range = context.document.getBookmarkRange('duplicate');
      range.load('text');
      await context.sync();
      return range.text;
    });
    expect(text).toBe('kept');
    expect(
      await codeOf(() =>
        runtime.run(async (context) => {
          context.document.getBookmarkRange('Missing');
          await context.sync();
        })
      )
    ).toBe('ItemNotFound');
    const isNull = await runtime.run(async (context) => {
      const range = context.document.getBookmarkRangeOrNullObject('Missing');
      await context.sync();
      return range.isNullObject;
    });
    expect(isNull).toBe(true);
  });

  test('deleteBookmark removes the markers, keeps the text, and ignores a missing name', async () => {
    const runtime = await serverRuntime(SAMPLE);
    await runtime.run(async (context) => {
      context.document.deleteBookmark('RNG');
      context.document.deleteBookmark('Missing');
      await context.sync();
    });
    const xml = await mainXmlOf(await reopen(runtime));
    expect(xml).not.toContain('w:name="rng"');
    expect(xml).toContain('tuv');
    expect(xml).toContain('w:name="pt"');
  });

  test('deleteBookmark shares a sync with an edit in another story, in either order', async () => {
    for (const deleteFirst of [true, false]) {
      const runtime = await serverRuntime(WITH_BOOKMARKED_STORIES);
      await runtime.run(async (context) => {
        const sections = context.document.sections;
        sections.load('items');
        await context.sync();
        const header = sections.items[0]!.getHeader('Primary');
        await context.sync();
        const found = header.search('header');
        found.load('items');
        await context.sync();
        if (deleteFirst) context.document.deleteBookmark('first');
        found.items[0]!.insertText(' line', 'End');
        if (!deleteFirst) context.document.deleteBookmark('first');
        await context.sync();
      });
      const parts = unzipSync(await runtime.save());
      const main = strFromU8(parts['word/document.xml'] as Uint8Array);
      const header = strFromU8(parts['word/header1.xml'] as Uint8Array);
      expect(main).not.toContain('w:name="First"');
      expect(main).toContain('>first<');
      expect(header).toContain(' line');
      expect(header).toContain('w:name="Duplicate"');
    }
  });

  test('Bookmark.delete removes the bookmark a collection named', async () => {
    const runtime = await serverRuntime(SAMPLE);
    await runtime.run(async (context) => {
      const bookmarks = context.document.body.bookmarks;
      bookmarks.load('items');
      await context.sync();
      bookmarks.items[0]!.delete();
      await context.sync();
    });
    expect(await mainXmlOf(runtime)).not.toContain('w:name="rng"');
  });
});

test('moving a bookmark into a third story removes every old part copy', async () => {
  const runtime = await serverRuntime(WITH_BOOKMARKED_STORIES);
  try {
    await runtime.run(async (context) => {
      context.document.sections
        .getFirst()
        .getFooter('Primary')
        .getRange('Whole')
        .insertBookmark('Duplicate');
      await context.sync();
    });
    for (const current of [runtime, await reopen(runtime)]) {
      const text = await current.run(async (context) => {
        const range = context.document.getBookmarkRange('Duplicate');
        range.load('text');
        await context.sync();
        return range.text;
      });
      expect(text).toBe('in the footer');
      const files = unzipSync(await current.save());
      expect(strFromU8(files['word/document.xml']!)).not.toContain('w:name="Duplicate"');
      expect(strFromU8(files['word/header1.xml']!)).not.toContain('w:name="Duplicate"');
      if (current !== runtime) current.dispose();
    }
  } finally {
    runtime.dispose();
  }
});

describe('table column bookmarks', () => {
  const cell = (value: string) => '<w:tc>' + p(value) + '</w:tc>';
  const bytes = docx(
    '<w:tbl><w:tblGrid>' +
      '<w:gridCol w:w="1500"/>'.repeat(3) +
      '</w:tblGrid>' +
      '<w:tr><w:tc><w:p><w:bookmarkStart w:id="6" w:name="Band" w:colFirst="1" w:colLast="1"/>' +
      '<w:r><w:t>North</w:t></w:r></w:p></w:tc>' +
      cell('Red') +
      cell('West') +
      '</w:tr>' +
      '<w:tr>' +
      cell('East') +
      '<w:tc>' +
      p('Blue') +
      p('Green') +
      '</w:tc>' +
      cell('South') +
      '<w:bookmarkEnd w:id="6"/></w:tr></w:tbl><w:p/>'
  );

  test('deleting either end row keeps the bookmarked cells in the remaining row', async () => {
    for (const [at, text] of [
      [0, 'Blue\rGreen'],
      [1, 'Red'],
    ] as const) {
      const runtime = await serverRuntime(bytes);
      try {
        await runtime.run(async (context) => {
          context.document.body.tables.getFirst().deleteRows(at);
          await context.sync();
          const range = context.document.getBookmarkRange('Band');
          range.load('text');
          await context.sync();
          expect(range.text).toBe(text);
        });
        const saved = await reopen(runtime);
        try {
          await saved.run(async (context) => {
            const range = context.document.getBookmarkRange('Band');
            range.load('text');
            await context.sync();
            expect(range.text).toBe(text);
          });
        } finally {
          saved.dispose();
        }
      } finally {
        runtime.dispose();
      }
    }
  });

  test('table changes leave an inactive column permission intact on refusal', async () => {
    const input = docx(
      '<w:tbl><w:tblPr/><w:tblGrid>' +
        '<w:gridCol w:w="1500"/>'.repeat(3) +
        '</w:tblGrid>' +
        '<w:tr><w:tc><w:p><w:permStart w:id="ed" w:edGrp="everyone" w:colFirst="1" w:colLast="1"/>' +
        '<w:r><w:t>North</w:t></w:r></w:p></w:tc>' +
        cell('Red') +
        cell('West') +
        '</w:tr>' +
        '<w:tr>' +
        cell('East') +
        cell('Blue') +
        cell('South') +
        '<w:permEnd w:id="ed"/></w:tr></w:tbl><w:p/>'
    );
    const runtime = await serverRuntime(input);
    try {
      const original = await mainXmlOf(runtime);
      for (const axis of ['row', 'column', 'columns', 'insert', 'merge', 'split'] as const) {
        expect(
          await codeOf(() =>
            runtime.run(async (context) => {
              const table = context.document.body.tables.getFirst();
              if (axis === 'row') table.deleteRows(1);
              else if (axis === 'insert') table.addColumns('Start', 1);
              else if (axis === 'merge') table.mergeCells(0, 0, 0, 1);
              else if (axis === 'split') table.getCell(0, 1).split(1, 2);
              else table.deleteColumns(1, axis === 'columns' ? 2 : 1);
              await context.sync();
            })
          )
        ).toBe('InvalidArgument');
        expect(await mainXmlOf(runtime)).toBe(original);
      }
    } finally {
      runtime.dispose();
    }
  });

  test('reads and formats only the bookmarked paragraphs by name and by handle', async () => {
    const runtime = await serverRuntime(bytes);
    await runtime.run(async (context) => {
      const byName = context.document.getBookmarkRange('band');
      const books = context.document.body.bookmarks;
      byName.load('text');
      books.load('items');
      await context.sync();
      expect(byName.text).toBe('Red\rBlue\rGreen');
      const byHandle = books.items[0]!.range;
      byHandle.load('text');
      const names = byName.getBookmarks();
      await context.sync();
      expect(byHandle.text).toBe(byName.text);
      expect(names.value).toEqual(['Band']);
      byHandle.font.bold = true;
      await context.sync();
    });
    const saved = await reopen(runtime);
    await saved.run(async (context) => {
      const body = context.document.body;
      const included = body.search('Blue').getFirst();
      const excluded = body.search('East').getFirst();
      const includedNames = included.getBookmarks();
      const excludedNames = excluded.getBookmarks();
      const band = context.document.getBookmarkRangeOrNullObject('Band');
      band.load('text');
      band.font.load('bold');
      excluded.font.load('bold');
      await context.sync();
      expect(band.text).toBe('Red\rBlue\rGreen');
      expect(band.font.bold).toBe(true);
      expect(excluded.font.bold).not.toBe(true);
      expect(includedNames.value).toEqual(['Band']);
      expect(excludedNames.value).toEqual([]);
    });
  });
  test('a column bookmark inside a row control only formats the selected custom XML cells', async () => {
    const start = '<w:bookmarkStart w:id="7" w:name="Band" w:colFirst="1" w:colLast="1"/>';
    const middle = (text: string) => `<w:customXml w:element="item">${cell(text)}</w:customXml>`;
    const input = docx(
      `<w:tbl><w:tblPr/><w:tblGrid>${'<w:gridCol w:w="1500"/>'.repeat(3)}</w:tblGrid>` +
        `<w:sdt><w:sdtContent><w:tr>${start}${cell('West')}${middle('One')}${cell('East')}</w:tr></w:sdtContent></w:sdt>` +
        `<w:tr>${cell('North')}${middle('Two')}${cell('South')}<w:bookmarkEnd w:id="7"/></w:tr></w:tbl><w:p/>`
    );
    const runtime = await serverRuntime(input);
    try {
      await runtime.run(async (ctx) => {
        const band = ctx.document.getBookmarkRange('Band');
        band.load('text');
        const inside = ctx.document.body.search('One').getFirst().getBookmarks();
        const outside = ctx.document.body.search('East').getFirst().getBookmarks();
        await ctx.sync();
        expect(band.text).toBe('One\rTwo');
        expect(inside.value).toEqual(['Band']);
        expect(outside.value).toEqual([]);
        band.font.bold = true;
        await ctx.sync();
      });
      const copy = await reopen(runtime);
      try {
        await copy.run(async (ctx) => {
          const band = ctx.document.getBookmarkRangeOrNullObject('Band');
          const other = ctx.document.body.search('East').getFirst();
          band.font.load('bold');
          other.font.load('bold');
          await ctx.sync();
          expect(band.font.bold).toBe(true);
          expect(other.font.bold).not.toBe(true);
        });
      } finally {
        copy.dispose();
      }
    } finally {
      runtime.dispose();
    }
  });

  test('cell collections find bookmarks even when both markers are in other cells', async () => {
    const runtime = await serverRuntime(bytes);
    await runtime.run(async (context) => {
      const table = context.document.body.tables.getFirst();
      const included = table.getCell(0, 1).body;
      const excluded = table.getCell(0, 0).body;
      await context.sync();
      const inside = included.bookmarks;
      const outside = excluded.bookmarks;
      inside.load('items');
      outside.load('items');
      await context.sync();
      expect(inside.items).toHaveLength(1);
      expect(outside.items).toHaveLength(0);
    });
  });
  test('a change to an excluded cell does not invalidate the bookmark', async () => {
    const runtime = await serverRuntime(bytes);
    await runtime.run(async (context) => {
      const band = context.document.getBookmarkRange('Band');
      band.load('text');
      await context.sync();
      context.document.body.search('West').getFirst().insertText('Far', 'Replace');
      await context.sync();
      band.font.bold = true;
      await context.sync();
      band.font.load('bold');
      await context.sync();
      expect(band.font.bold).toBe(true);
    });
  });
  test('an unsafe merge still has a name and can be removed', async () => {
    const runtime = await serverRuntime(
      docx(
        '<w:tbl><w:tblGrid>' +
          '<w:gridCol w:w="1500"/>'.repeat(3) +
          '</w:tblGrid>' +
          '<w:tr><w:tc><w:tcPr><w:gridSpan w:val="2"/></w:tcPr><w:p>' +
          '<w:bookmarkStart w:id="6" w:name="Band" w:colFirst="1" w:colLast="1"/>' +
          '<w:r><w:t>Both</w:t></w:r></w:p></w:tc>' +
          cell('Excluded') +
          '<w:bookmarkEnd w:id="6"/></w:tr></w:tbl><w:p/>'
      )
    );
    const code = await codeOf(() =>
      runtime.run(async (context) => {
        context.document.getBookmarkRange('Band').load('text');
        await context.sync();
      })
    );
    expect(code).toBe('NotSupported');
    await runtime.run(async (context) => {
      const books = context.document.body.bookmarks;
      books.load('items');
      const outside = context.document.body.search('Excluded').getFirst().getBookmarks();
      await context.sync();
      expect(outside.value).toEqual([]);
      expect(books.items).toHaveLength(1);
      books.items[0]!.delete();
      await context.sync();
    });
    expect(await mainXmlOf(runtime)).not.toContain('bookmarkStart');
  });

  test('refuses linear replacement and deletion without widening the range', async () => {
    const runtime = await serverRuntime(bytes);
    const before = await mainXmlOf(runtime);
    for (const method of ['replace', 'delete']) {
      const code = await codeOf(() =>
        runtime.run(async (context) => {
          const range = context.document.getBookmarkRange('Band');
          if (method === 'replace') range.insertText('New', 'Replace');
          else range.delete();
          await context.sync();
        })
      );
      expect(code).toBe('NotSupported');
      expect(await mainXmlOf(runtime)).toBe(before);
    }
  });
});
