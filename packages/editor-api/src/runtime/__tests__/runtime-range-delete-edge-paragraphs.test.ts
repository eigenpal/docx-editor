/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/editor-api/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// `Range.delete()` across paragraphs removes a paragraph mark only together with its whole
// paragraph (`p`, ECMA-376 Part 1 §17.3.1.22, `CT_P`), so the edge paragraphs keep their
// properties (`pPr`, §17.3.1.26, `CT_PPr`). `insertText(text, 'Replace')` and a tracked
// deletion still join the first and last paragraphs.

import { describe, expect, test } from 'bun:test';
import { strFromU8, unzipSync } from 'fflate';
import { DocxEditor, type DocxEditorServerRuntime, type RequestContext } from '../../index.ts';
import { docx } from './support/docx.ts';

const para = (text: string, pPr = '') =>
  `<w:p>${pPr ? `<w:pPr>${pPr}</w:pPr>` : ''}<w:r><w:t xml:space="preserve">${text}</w:t></w:r></w:p>`;
const CENTER = '<w:jc w:val="center"/>';
const RIGHT = '<w:jc w:val="right"/>';
const INDENT = '<w:ind w:left="1440"/>';
const TWO = para('Hello world', CENTER) + para('Foo bar', RIGHT) + para('End');
const THREE =
  para('Hello world', CENTER) + para('Mid', INDENT) + para('Foo bar', RIGHT) + para('End');

const open = (body: string) => DocxEditor.createServer(docx(body), { author: 'Agent' });

interface Shown {
  readonly text: string;
  readonly alignment: string;
}

async function paragraphs(runtime: DocxEditorServerRuntime): Promise<Shown[]> {
  return runtime.run(async (context) => {
    const items = context.document.body.paragraphs;
    items.load('items/text,items/alignment');
    await context.sync();
    return items.items.map(({ text, alignment }) => ({ text, alignment }));
  });
}

async function documentXml(runtime: DocxEditorServerRuntime): Promise<string> {
  return strFromU8(unzipSync(await runtime.save())['word/document.xml']!);
}

/** Delete from the first match of `from` through the first match of `to`. */
const deleteBetween = (from: string, to: string) => async (context: RequestContext) => {
  const body = context.document.body;
  body.search(from).getFirst().expandTo(body.search(to).getFirst()).delete();
  await context.sync();
};

async function after(body: string, edit: (context: RequestContext) => Promise<void>) {
  const runtime = await open(body);
  try {
    await runtime.run(edit);
    return { shown: await paragraphs(runtime), xml: await documentXml(runtime) };
  } finally {
    runtime.dispose();
  }
}

describe('Range.delete keeps the edge paragraphs', () => {
  test('a range from inside the first paragraph keeps both paragraphs and their properties', async () => {
    const { shown } = await after(TWO, deleteBetween('world', 'Foo'));
    expect(shown).toHaveLength(3);
    expect(shown.slice(0, 2)).toEqual([
      { text: 'Hello ', alignment: 'Centered' },
      { text: ' bar', alignment: 'Right' },
    ]);
  });

  test('the paragraphs between the edges go', async () => {
    const { shown } = await after(THREE, deleteBetween('world', 'Foo'));
    expect(shown.map((item) => item.text)).toEqual(['Hello ', ' bar', 'End']);
    expect(shown[1]!.alignment).toBe('Right');
  });

  test('a range from the start of the first paragraph removes it, and the last keeps its properties', async () => {
    const { shown } = await after(TWO, deleteBetween('Hello', 'Foo'));
    expect(shown).toHaveLength(2);
    expect(shown[0]).toEqual({ text: ' bar', alignment: 'Right' });
  });

  test('a whole paragraph through the next paragraph start goes, and the next stays as it was', async () => {
    const { shown } = await after(TWO, async (context) => {
      const first = context.document.body.paragraphs.getFirst();
      const next = context.document.body.search('Foo').getFirst().getRange('Start');
      first.getRange('Whole').expandTo(next).delete();
      await context.sync();
    });
    expect(shown[0]).toEqual({ text: 'Foo bar', alignment: 'Right' });
    expect(shown).toHaveLength(2);
  });

  test('a range from the end of the first paragraph joins the two paragraphs', async () => {
    const { shown } = await after(TWO, async (context) => {
      const body = context.document.body;
      body.paragraphs.getFirst().getRange('End').expandTo(body.search('Foo').getFirst()).delete();
      await context.sync();
    });
    expect(shown[0]).toEqual({ text: 'Hello world bar', alignment: 'Centered' });
    expect(shown).toHaveLength(2);
  });

  test('a range from the end of the first paragraph across a whole paragraph keeps the edges', async () => {
    const { shown } = await after(THREE, async (context) => {
      const body = context.document.body;
      body.paragraphs.getFirst().getRange('End').expandTo(body.search('Foo').getFirst()).delete();
      await context.sync();
    });
    expect(shown.map((item) => item.text)).toEqual(['Hello world', ' bar', 'End']);
  });

  test('list items keep their own lists and headings keep their own styles', async () => {
    const numbered = (id: number) =>
      `<w:numPr><w:ilvl w:val="0"/><w:numId w:val="${id}"/></w:numPr>`;
    const list = await after(
      para('Hello world', numbered(1)) + para('Foo bar', numbered(2)),
      deleteBetween('world', 'Foo')
    );
    expect(list.xml.match(/<w:numId w:val="\d"\/>/g)).toEqual([
      '<w:numId w:val="1"/>',
      '<w:numId w:val="2"/>',
    ]);
    const styled = (id: string) => `<w:pStyle w:val="${id}"/>`;
    const headings = await after(
      para('Hello world', styled('Heading1')) + para('Foo bar', styled('Heading2')),
      deleteBetween('Hello', 'Foo')
    );
    expect(headings.xml).not.toContain('Heading1');
    expect(headings.xml).toContain('<w:pStyle w:val="Heading2"/>');
  });

  test('inside a table cell the rule is the same', async () => {
    const cell =
      '<w:tbl><w:tblGrid><w:gridCol w:w="5000"/></w:tblGrid><w:tr><w:tc>' +
      para('Hello world', CENTER) +
      para('Foo bar', RIGHT) +
      '</w:tc></w:tr></w:tbl>' +
      para('End');
    const { shown } = await after(cell, deleteBetween('world', 'Foo'));
    expect(shown.slice(0, 2)).toEqual([
      { text: 'Hello ', alignment: 'Centered' },
      { text: ' bar', alignment: 'Right' },
    ]);
  });

  test('a section mark in a removed paragraph keeps the join, and the break goes with its mark', async () => {
    // Deleting the paragraph mark that holds a section break removes the break, as Delete in
    // front of it does (`sectPr`, ECMA-376 Part 1 §17.6.18).
    const section = '<w:sectPr><w:pgSz w:w="12240" w:h="15840"/></w:sectPr>';
    const { shown, xml } = await after(
      para('Hello world', CENTER + section) + para('Foo bar', RIGHT),
      deleteBetween('Hello', 'Foo')
    );
    expect(shown).toEqual([{ text: ' bar', alignment: 'Centered' }]);
    expect(xml).not.toContain('<w:sectPr');
  });

  test('a range across a table cell boundary still refuses, and nothing commits', async () => {
    const body =
      para('Top') +
      '<w:tbl><w:tblGrid><w:gridCol w:w="5000"/></w:tblGrid><w:tr><w:tc>' +
      para('Hello world') +
      '</w:tc></w:tr></w:tbl>' +
      para('End');
    const runtime = await open(body);
    try {
      const refused = await runtime.run(deleteBetween('Top', 'Hello')).then(
        () => null,
        (error: { code?: string }) => error.code
      );
      expect(refused).not.toBeNull();
      expect((await paragraphs(runtime)).map((item) => item.text)).toEqual([
        'Top',
        'Hello world',
        'End',
      ]);
    } finally {
      runtime.dispose();
    }
  });
});

test('an empty replacement deletes, and its range names the start of the kept paragraph', async () => {
  const runtime = await open(TWO);
  try {
    const written = await runtime.run(async (context) => {
      const body = context.document.body;
      const range = body
        .search('Hello')
        .getFirst()
        .expandTo(body.search('Foo').getFirst())
        .insertText('', 'Replace');
      await context.sync();
      range.insertText('New', 'Start');
      await context.sync();
      const first = body.paragraphs.getFirst();
      first.load('text');
      await context.sync();
      return first.text;
    });
    expect(written).toBe('New bar');
  } finally {
    runtime.dispose();
  }
});

describe('a replacement and a tracked deletion still join', () => {
  test("insertText Replace joins the paragraphs into the first one's properties", async () => {
    const { shown } = await after(TWO, async (context) => {
      const body = context.document.body;
      body
        .search('world')
        .getFirst()
        .expandTo(body.search('Foo').getFirst())
        .insertText('X', 'Replace');
      await context.sync();
    });
    expect(shown[0]).toEqual({ text: 'Hello X bar', alignment: 'Centered' });
    expect(shown).toHaveLength(2);
  });

  test('TrackMineOnly proposes deleting each covered paragraph mark', async () => {
    const { xml } = await after(TWO, async (context) => {
      context.document.changeTrackingMode = 'TrackMineOnly';
      await context.sync();
      await deleteBetween('world', 'Foo')(context);
    });
    expect(xml).toMatch(/<w:pPr><w:jc w:val="center"\/><w:rPr><w:del [^>]*\/><\/w:rPr><\/w:pPr>/);
    expect(xml).toContain('<w:delText>world</w:delText>');
  });

  test('TrackAll refuses, and nothing commits', async () => {
    const runtime = await open(TWO);
    try {
      const refused = await runtime
        .run(async (context) => {
          context.document.changeTrackingMode = 'TrackAll';
          await context.sync();
        })
        .then(
          () => null,
          (error: { code?: string }) => error.code
        );
      expect(refused).not.toBeNull();
      expect((await paragraphs(runtime)).map((item) => item.text)).toEqual([
        'Hello world',
        'Foo bar',
        'End',
      ]);
    } finally {
      runtime.dispose();
    }
  });
});

test('deleting a paragraph with a complete field preserves the following paragraph format', async () => {
  const field = '<w:fldSimple w:instr="REF Target"><w:r><w:t>Title</w:t></w:r></w:fldSimple>';
  const { shown, xml } = await after(
    para('See ', CENTER).replace('</w:p>', field + '</w:p>') + para('Foo bar', RIGHT) + para('End'),
    deleteBetween('See', 'Foo')
  );
  expect(shown[0]).toEqual({ text: ' bar', alignment: 'Right' });
  expect(xml).not.toContain('fldSimple');
});
