// The footnote search keeps its last body layout for the next edit.
// Its page counter used to capture the whole layout pass, including the
// prepared blocks, flow checkpoints and table memos. Measure the extra
// objects retained by an export session while the final pages stay live.
//
// w:footnoteReference (CT_FtnEdnRef, ECMA-376 Part 1, 17.11.14) cites
// w:footnote (CT_FtnEdn, 17.11.10). w:sectPr (CT_SectPr, 17.6.18)
// controls the section layout.

import { heapStats } from 'bun:jsc';
import { expect, test } from 'bun:test';
import { openDocumentForExport } from '../export-session.ts';
import { openHeadlessDocument } from '../../store/index.ts';
import { createFootnoteDocx, SENTENCE, sectPr, seeded } from './footnote-export-docx-fixture.ts';

function footnoteDocument(notes: number, sectionEvery?: number): Uint8Array {
  const doc = createFootnoteDocx();
  const random = seeded(7);
  let body = '';
  for (let note = 0; note < notes; note += 1) {
    for (let filler = 0; filler < 2; filler += 1) {
      body += doc.paragraph(SENTENCE.repeat(1 + Math.floor(random() * 5)));
    }
    const breaks = sectionEvery && (note + 1) % sectionEvery === 0 && note + 1 < notes;
    body += doc.paragraph(SENTENCE.repeat(1 + Math.floor(random() * 3)), {
      ...(breaks ? { pPr: sectPr() } : {}),
      after: doc.noteReference(),
    });
  }
  return doc.bytes(body);
}

function liveObjects(): number {
  Bun.gc(true);
  return heapStats().objectTypeCounts.Object ?? 0;
}

/** Objects the open session holds beyond its published layout, per page. */
async function sessionObjectsPerPage(bytes: Uint8Array): Promise<number> {
  const opened = openHeadlessDocument(bytes);
  if (!opened.ok) throw new Error('open failed');
  const session = openDocumentForExport(opened.view);
  if (!session.ok) throw new Error('session failed');
  const layout = await session.session.layout();
  // WeakRef targets and finished jobs stay alive for the current job. Cross that boundary.
  await new Promise((resolve) => setTimeout(resolve, 0));
  const open = liveObjects();
  session.session.dispose();
  await new Promise((resolve) => setTimeout(resolve, 0));
  const disposed = liveObjects();
  expect(layout.pages.length).toBeGreaterThan(10);
  return (open - disposed) / layout.pages.length;
}

test('an open footnote session keeps no body pass alive', async () => {
  expect(await sessionObjectsPerPage(footnoteDocument(60))).toBeLessThan(2000);
});

test('multiple sections stay within the same object limit per page', async () => {
  expect(await sessionObjectsPerPage(footnoteDocument(60, 20))).toBeLessThan(2000);
});
