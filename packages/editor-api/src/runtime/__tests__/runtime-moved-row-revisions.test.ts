/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/editor-api/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// A tracked table row move in the form other DOCX applications write: moved paragraph marks
// (`w:pPr/w:rPr/w:moveFrom|w:moveTo`, `CT_TrackChange`, 17.13.5.21 and 17.13.5.26) and moved run
// content (`CT_RunTrackChange`, 17.13.5.22 and 17.13.5.25) in one named container
// (`CT_MoveBookmark`, 17.13.5.24 and 17.13.5.28). The collection lists the move as two
// revisions, `MovedTo` and `MovedFrom`, and a decision on either one decides the whole move.
import { expect, test } from 'bun:test';
import { strFromU8, unzipSync } from 'fflate';
import { DocxEditor, type DocxEditorServerRuntime } from '../../index.ts';
import { docx, p } from './support/docx.ts';

let nextId = 1;
const stamp = () => `w:id="${nextId++}" w:author="Ada" w:date="2026-10-01T10:00:00Z"`;
const tc = (body: string) =>
  `<w:tc><w:tcPr><w:tcW w:w="3000" w:type="dxa"/></w:tcPr>${body}</w:tc>`;
const run = (text: string) => `<w:r><w:t>${text}</w:t></w:r>`;
const plainRow = (a: string, b: string) =>
  `<w:tr>${tc(`<w:p>${run(a)}</w:p>`)}${tc(`<w:p>${run(b)}</w:p>`)}</w:tr>`;
function movedRow(half: 'moveFrom' | 'moveTo'): string {
  const range = nextId++;
  const start = `<w:${half}RangeStart w:id="${range}" w:author="Ada" w:date="2026-10-01T10:00:00Z" w:name="move1"/>`;
  const cell = (text: string, marker: string) =>
    tc(
      `<w:p><w:pPr><w:rPr><w:${half} ${stamp()}/></w:rPr></w:pPr>${marker}<w:${half} ${stamp()}>${run(text)}</w:${half}></w:p>`
    );
  return `<w:tr>${cell('R2a', start)}${cell('R2b', '')}</w:tr><w:${half}RangeEnd w:id="${range}"/>`;
}
const BYTES = docx(
  '<w:tbl><w:tblPr><w:tblW w:w="6000" w:type="dxa"/></w:tblPr><w:tblGrid><w:gridCol w:w="3000"/><w:gridCol w:w="3000"/></w:tblGrid>' +
    movedRow('moveTo') +
    plainRow('R1a', 'R1b') +
    movedRow('moveFrom') +
    '</w:tbl>' +
    p('After')
);

const open = () => DocxEditor.createServer(BYTES, { author: 'Agent' });

async function rows(r: DocxEditorServerRuntime): Promise<string[]> {
  const xml = strFromU8(unzipSync(await r.save())['word/document.xml']!);
  return [...xml.matchAll(/<w:tr[ >].*?<\/w:tr>/g)].map((row) =>
    [...row[0].matchAll(/<w:t>([^<]*)<\/w:t>/g)].map((m) => m[1]).join(',')
  );
}

test('the collection lists a row move as MovedTo and MovedFrom', async () => {
  const r = await open();
  try {
    const listed = await r.run(async (c) => {
      const revisions = c.document.body.revisions;
      revisions.load('items/type');
      await c.sync();
      return revisions.items.map((revision) => revision.type);
    });
    expect(listed).toEqual(['MovedTo', 'MovedFrom']);
  } finally {
    r.dispose();
  }
});

for (const [index, decision, expected] of [
  [0, 'accept', ['R2a,R2b', 'R1a,R1b']],
  [1, 'accept', ['R2a,R2b', 'R1a,R1b']],
  [0, 'reject', ['R1a,R1b', 'R2a,R2b']],
  [1, 'reject', ['R1a,R1b', 'R2a,R2b']],
] as const)
  test(`${decision} on revision ${index} decides the whole row move`, async () => {
    const r = await open();
    try {
      const left = await r.run(async (c) => {
        const revisions = c.document.body.revisions;
        revisions.load('items');
        await c.sync();
        const revision = revisions.items[index]!;
        if (decision === 'accept') revision.accept();
        else revision.reject();
        await c.sync();
        const after = c.document.body.revisions;
        after.load('items');
        await c.sync();
        return after.items.length;
      });
      expect(left).toBe(0);
      expect(await rows(r)).toEqual([...expected]);
    } finally {
      r.dispose();
    }
  });
