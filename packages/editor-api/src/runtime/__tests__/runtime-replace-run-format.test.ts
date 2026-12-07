/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/editor-api/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// `Range.insertText(text, 'Replace')` across a paragraph mark gives the new text the run
// properties (`rPr`, ECMA-376 Part 1 §17.3.2.28, `CT_RPr`) of the first replaced character,
// as a replacement inside one paragraph does.

import { describe, expect, test } from 'bun:test';
import { strFromU8, unzipSync } from 'fflate';
import { DocxEditor, type RequestContext } from '../../index.ts';
import { docx } from './support/docx.ts';

const run = (text: string, rPr = '') =>
  `<w:r>${rPr ? `<w:rPr>${rPr}</w:rPr>` : ''}<w:t xml:space="preserve">${text}</w:t></w:r>`;
const BIG = '<w:rFonts w:ascii="Georgia" w:hAnsi="Georgia"/><w:b/><w:sz w:val="32"/>';
const ITALIC = '<w:i/>';
const BODY =
  `<w:p>${run('Bold title', BIG)}${run(' plain')}</w:p>` +
  `<w:p>${run('Second line', ITALIC)}</w:p>` +
  `<w:p>${run('End')}</w:p>`;

async function replaced(
  edit: (context: RequestContext) => void | Promise<void>,
  body = BODY
): Promise<string> {
  const runtime = await DocxEditor.createServer(docx(body), { author: 'Agent' });
  try {
    await runtime.run(async (context) => {
      await edit(context);
      await context.sync();
    });
    return strFromU8(unzipSync(await runtime.save())['word/document.xml']!);
  } finally {
    runtime.dispose();
  }
}

/** The `w:rPr` of the run that holds `text`, or '' for a run without one. */
function runPropertiesOf(xml: string, text: string): string | null {
  const match = new RegExp(
    `<w:r>(?:<w:rPr>((?:(?!</w:rPr>|<w:r>).)*)</w:rPr>)?<w:t(?: xml:space="preserve")?>${text}</w:t></w:r>`
  ).exec(xml);
  return match ? (match[1] ?? '') : null;
}

describe('Replace across paragraphs keeps run formatting', () => {
  test('whole paragraphs: the text takes the first run of the first paragraph', async () => {
    const xml = await replaced(async (context) => {
      const paragraphs = context.document.body.paragraphs;
      paragraphs.load('items');
      await context.sync();
      const [first, second] = paragraphs.items;
      first!
        .getRange('Whole')
        .expandTo(second!.getRange('Whole'))
        .insertText('New text', 'Replace');
    });
    expect(runPropertiesOf(xml, 'New text')).toBe(BIG);
    expect(xml).not.toContain('Second line');
    expect(xml).toContain('End');
  });

  test('from inside a formatted run: the text takes that run', async () => {
    const xml = await replaced((context) => {
      const body = context.document.body;
      body
        .search('title')
        .getFirst()
        .expandTo(body.search('Second').getFirst())
        .insertText('Swap', 'Replace');
    });
    expect(runPropertiesOf(xml, 'Bold Swap')).toBe(BIG);
    expect(runPropertiesOf(xml, ' line')).toBe(ITALIC);
  });

  test('from the start of an unformatted run: the text takes that run, not the one before', async () => {
    const xml = await replaced((context) => {
      const body = context.document.body;
      body
        .search(' plain')
        .getFirst()
        .expandTo(body.search('Second').getFirst())
        .insertText('-', 'Replace');
    });
    expect(runPropertiesOf(xml, 'Bold title')).toBe(BIG);
    expect(runPropertiesOf(xml, '-')).toBe('');
  });

  // The tracked path already wrote the text after the struck run. This guards it.
  test('a tracked replacement keeps taking the first replaced character', async () => {
    const xml = await replaced(async (context) => {
      context.document.changeTrackingMode = 'TrackMineOnly';
      const body = context.document.body;
      body
        .search('Bold title')
        .getFirst()
        .expandTo(body.search('Second line').getFirst())
        .insertText('Heading', 'Replace');
    });
    expect(xml).toContain('<w:ins ');
    expect(runPropertiesOf(xml, 'Heading')).toBe(BIG);
  });

  test('a range that starts at a placeholder prompt still replaces it', async () => {
    const prompt =
      '<w:p><w:sdt><w:sdtPr><w:showingPlcHdr/></w:sdtPr><w:sdtContent>' +
      run('Click here', '<w:rStyle w:val="PlaceholderText"/>') +
      `</w:sdtContent></w:sdt></w:p><w:p>${run('Second line', ITALIC)}</w:p>`;
    const xml = await replaced(async (context) => {
      const paragraphs = context.document.body.paragraphs;
      paragraphs.load('items');
      await context.sync();
      const second = context.document.body.search('Second').getFirst();
      paragraphs.items[0]!.getRange('Whole').expandTo(second).insertText('NEW', 'Replace');
    }, prompt);
    expect(xml).toContain('NEW');
    expect(xml).toContain(' line');
    expect(xml).not.toContain('Click here');
  });

  test('a hyperlink the range covers keeps the new text, as in one paragraph', async () => {
    const linked =
      `<w:p>${run('Head ')}<w:hyperlink w:anchor="x">${run('Link', '<w:u w:val="single"/>')}</w:hyperlink></w:p>` +
      `<w:p>${run('Second line', ITALIC)}</w:p>`;
    const xml = await replaced(async (context) => {
      const body = context.document.body;
      const link = body.search('Link');
      const second = body.search('Second');
      link.load('items');
      second.load('items');
      await context.sync();
      link.items[0]!.expandTo(second.items[0]!).insertText('NEW', 'Replace');
    }, linked);
    expect(xml).toMatch(
      /<w:hyperlink w:anchor="x"><w:r><w:rPr><w:u w:val="single"\/><\/w:rPr><w:t>NEW<\/w:t>/
    );
  });
});
