/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// Range markers stay paired in a compare result. Each `w:bookmarkStart` (ECMA-376 Part 1
// 17.13.6.2) has its `w:bookmarkEnd` (17.13.6.1), each `w:commentRangeStart` (17.13.4.4) its
// `w:commentRangeEnd` (17.13.4.3), and each comment in the comments part its
// `w:commentReference` (17.13.4.5). Two inputs gave unpaired markers: an input's own deletion
// that holds a marker, and a comment range end between two blocks of the revised document.
import { expect, test } from 'bun:test';
import { strFromU8, unzipSync } from 'fflate';
import { buildDocx, type DocSpec } from '../../../../../scripts/compare-corpus/docx-builder.ts';
import { compareDocuments } from '../index.ts';
import { redlineNormalForm } from './support/redline-normal-form.ts';
import { viewFingerprint } from './support/redline-score.ts';

const DATE = new Date('2026-01-10T12:00:00Z');
const DEL = 'w:id="90" w:author="Reviewer" w:date="2026-01-01T00:00:00Z"';
const run = (text: string) => `<w:r><w:t xml:space="preserve">${text}</w:t></w:r>`;
const deleted = (text: string) => `<w:r><w:delText xml:space="preserve">${text}</w:delText></w:r>`;
const reference = (id: number) => `<w:r><w:commentReference w:id="${id}"/></w:r>`;
const table = (cell: string) =>
  `<w:tbl><w:tblPr/><w:tblGrid><w:gridCol w:w="5000"/></w:tblGrid><w:tr><w:tc><w:p>${cell}</w:p></w:tc></w:tr></w:tbl>`;

function compared(base: DocSpec, revised: DocSpec) {
  const baseBytes = buildDocx(base);
  const revisedBytes = buildDocx(revised);
  const result = compareDocuments(baseBytes, revisedBytes, { authorName: 'Test', date: DATE });
  if (!result.ok) throw new Error(`${result.code}: ${result.message}`);
  // The result reproduces both documents, each in its accepted state.
  const ours = redlineNormalForm(result.bytes);
  expect(viewFingerprint(ours, 'accept')).toBe(
    viewFingerprint(redlineNormalForm(revisedBytes), 'accept')
  );
  expect(viewFingerprint(ours, 'reject')).toBe(
    viewFingerprint(redlineNormalForm(baseBytes), 'accept')
  );
  const files = unzipSync(result.bytes);
  const text = (name: string) => (files[name] ? strFromU8(files[name]) : '');
  return { document: text('word/document.xml'), comments: text('word/comments.xml') };
}

const ids = (xml: string, kind: string) =>
  [...xml.matchAll(new RegExp(`<w:${kind}\\b[^>]*\\bw:id="([^"]+)"`, 'g'))]
    .map((match) => match[1]!)
    .sort();

/** Every range start has one end, and every comment has one reference. */
function expectPaired(document: string, comments: string) {
  expect(ids(document, 'bookmarkEnd')).toEqual(ids(document, 'bookmarkStart'));
  expect(ids(document, 'commentRangeEnd')).toEqual(ids(document, 'commentRangeStart'));
  expect(ids(document, 'commentReference')).toEqual(ids(comments, 'comment'));
}

test('a comment range that starts inside a deletion of the original keeps its start', () => {
  const { document, comments } = compared(
    {
      body:
        `<w:p><w:del ${DEL}>${deleted('Old words ')}<w:commentRangeStart w:id="1"/>` +
        `${deleted('more old words')}</w:del></w:p>` +
        `<w:p>${run('Kept text')}<w:commentRangeEnd w:id="1"/>${reference(1)}</w:p>`,
      comments: [{ id: 1, author: 'Reviewer', text: 'A remark.' }],
    },
    { body: `<w:p>${run('Other text')}</w:p>` }
  );
  expect(ids(document, 'commentRangeStart')).toEqual(['1']);
  expectPaired(document, comments);
});

test('a comment whose end and reference sit inside a deletion of the original keeps them', () => {
  const { document, comments } = compared(
    {
      body:
        `<w:p><w:commentRangeStart w:id="2"/>${run('Kept text')}</w:p>` +
        `<w:p><w:del ${DEL}>${deleted('Old words')}<w:commentRangeEnd w:id="2"/>` +
        `${reference(2)}</w:del>${run('Heading')}</w:p>`,
      comments: [{ id: 2, author: 'Reviewer', text: 'A remark.' }],
    },
    { body: `<w:p>${run('Kept text')}</w:p><w:p>${run('Heading')}</w:p>` }
  );
  expect(ids(document, 'commentReference')).toEqual(['2']);
  expectPaired(document, comments);
});

test('a bookmark that ends inside a deletion of the original keeps its end', () => {
  const { document, comments } = compared(
    {
      body:
        `<w:p><w:bookmarkStart w:id="5" w:name="target"/><w:del ${DEL}>` +
        `${deleted('Old heading')}<w:bookmarkEnd w:id="5"/></w:del>${run('Title')}</w:p>`,
    },
    { body: `<w:p>${run('New title')}</w:p>` }
  );
  expect(ids(document, 'bookmarkStart')).toEqual(['5']);
  expectPaired(document, comments);
});

test('a comment range end between two blocks of the revised document stays', () => {
  const { document, comments } = compared(
    { body: `<w:p>${run('Opening')}</w:p>` },
    {
      body:
        table(`<w:commentRangeStart w:id="0"/>${run('Cell text')}`) +
        `<w:commentRangeEnd w:id="0"/><w:p>${reference(0)}${run('After')}</w:p>`,
      comments: [{ id: 0, author: 'Reviewer', text: 'A question.' }],
    }
  );
  expect(ids(document, 'commentRangeEnd')).toEqual(['0']);
  expectPaired(document, comments);
});

test('block-level comment range ends of both documents with the same id stay apart', () => {
  const body = (text: string) =>
    table(`<w:commentRangeStart w:id="0"/>${run(text)}`) +
    `<w:commentRangeEnd w:id="0"/><w:p>${reference(0)}${run('After')}</w:p>`;
  const { document, comments } = compared(
    { body: body('Cell text'), comments: [{ id: 0, author: 'Reviewer', text: 'First.' }] },
    { body: body('Cell words'), comments: [{ id: 0, author: 'Reviewer', text: 'Second.' }] }
  );
  expect(ids(comments, 'comment')).toEqual(['0', '1']);
  expectPaired(document, comments);
});

// A row whose `w:trPr` holds `w:del` (17.13.5.12) goes whole when the original is accepted.
const DELETED_ROW = `<w:trPr><w:del ${DEL}/></w:trPr>`;
const rows = (...items: string[]) =>
  `<w:tbl><w:tblPr/><w:tblGrid><w:gridCol w:w="5000"/></w:tblGrid>${items.join('')}</w:tbl>`;
const row = (cell: string, before = '', properties = '') =>
  `<w:tr>${properties}${before}<w:tc><w:p>${cell}</w:p></w:tc></w:tr>`;

test('a comment whose end and reference sit in a deleted row of the original keeps them', () => {
  const { document, comments } = compared(
    {
      body:
        `<w:p><w:commentRangeStart w:id="1"/>${run('Opening')}</w:p>` +
        rows(
          row(run('Kept row')),
          row(`${run('Gone row')}<w:commentRangeEnd w:id="1"/>${reference(1)}`, '', DELETED_ROW)
        ) +
        `<w:p>${run('After')}</w:p>`,
      comments: [{ id: 1, author: 'Reviewer', text: 'A remark.' }],
    },
    {
      body: `<w:p>${run('Opening')}</w:p>${rows(row(run('Kept words')))}<w:p>${run('After')}</w:p>`,
    }
  );
  expect(ids(document, 'commentRangeEnd')).toEqual(['1']);
  expect(ids(document, 'commentReference')).toEqual(['1']);
  expectPaired(document, comments);
});

test('a comment start between the cells of a deleted row of the original stays', () => {
  const { document, comments } = compared(
    {
      body:
        rows(
          row(run('Kept row')),
          row(run('Gone row'), '<w:commentRangeStart w:id="3"/>', DELETED_ROW)
        ) + `<w:p>${run('After')}<w:commentRangeEnd w:id="3"/>${reference(3)}</w:p>`,
      comments: [{ id: 3, author: 'Reviewer', text: 'A remark.' }],
    },
    { body: `${rows(row(run('Kept row')))}<w:p>${run('After words')}</w:p>` }
  );
  expect(ids(document, 'commentRangeStart')).toEqual(['3']);
  expectPaired(document, comments);
});

test('a bookmark that a deleted row of the original holds whole goes with the row', () => {
  const { document, comments } = compared(
    {
      body: rows(
        row(run('Kept row')),
        row(
          `<w:bookmarkStart w:id="4" w:name="gone"/>${run('Gone row')}<w:bookmarkEnd w:id="4"/>`,
          '',
          DELETED_ROW
        )
      ),
    },
    { body: rows(row(run('Kept words'))) }
  );
  expect(ids(document, 'bookmarkStart')).toEqual([]);
  expectPaired(document, comments);
});

test('the markers of a table whose rows are all deleted in the original move out of it', () => {
  const { document, comments } = compared(
    {
      body:
        `<w:p><w:commentRangeStart w:id="5"/>${run('Opening')}</w:p>` +
        rows(
          row(`${run('Gone row')}<w:commentRangeEnd w:id="5"/>${reference(5)}`, '', DELETED_ROW)
        ) +
        `<w:p>${run('After')}</w:p>`,
      comments: [{ id: 5, author: 'Reviewer', text: 'A remark.' }],
    },
    { body: `<w:p>${run('Opening words')}</w:p><w:p>${run('After')}</w:p>` }
  );
  expect(ids(document, 'commentReference')).toEqual(['5']);
  expectPaired(document, comments);
});
