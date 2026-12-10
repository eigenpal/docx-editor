// A byte export opens its document without paragraph identity normalization. The editor view
// mints a new `w14:paraId` for a paragraph whose id is missing, malformed, out of range, or a
// duplicate. The export view keeps the authored values and addresses paragraphs by their
// structural ids. So two paragraphs with one authored id must still lay out as two paragraphs,
// each with its own text, on the pages the normalizing view gives.

import { describe, expect, test } from 'bun:test';
import { openDocumentForExport } from '../export-session.ts';
import { openByteExportView, openHeadlessDocument } from '../../store/headless-document-view.ts';
import { paragraphTextFromLayout } from '../../layout/semantic-interaction.ts';
import { paragraphFragmentsOf } from '../../layout/semantic-record-queries.ts';
import type { SemanticLayout } from '../../layout/semantic-records.ts';
import { createFootnoteDocx, SENTENCE } from './footnote-export-docx-fixture.ts';

const IDS = [
  '1A2B3C4D',
  '1A2B3C4D', // duplicate
  '1a2b3c4d', // duplicate in another case
  'XYZ', // malformed
  '00000000', // zero
  '80000000', // out of range
  undefined, // missing
  '0BADF00D',
  '0BADF00D', // duplicate
];

function identityDocx(): { bytes: Uint8Array; texts: string[] } {
  const docx = createFootnoteDocx();
  const texts: string[] = [];
  const body: string[] = [];
  for (let round = 0; round < 6; round += 1) {
    IDS.forEach((id, index) => {
      const text = `Paragraph ${round}-${index}. ${SENTENCE.repeat(1 + (index % 4))}`;
      texts.push(text);
      body.push(
        docx.paragraph(text, {
          ...(id === undefined ? {} : { attributes: ` w14:paraId="${id}"` }),
          ...(index === 3 ? { after: docx.noteReference(2) } : {}),
        })
      );
    });
  }
  return { bytes: docx.bytes(body.join('')), texts };
}

async function layoutOf(source: Parameters<typeof openDocumentForExport>[0]) {
  const opened = openDocumentForExport(source, { reuseAcrossRevisions: false });
  if (!opened.ok) throw new Error(String(opened.reason));
  try {
    return await opened.session.layout();
  } finally {
    opened.session.dispose();
  }
}

function paragraphTexts(layout: SemanticLayout): string[] {
  const ids = new Set<string>();
  for (const page of layout.pages) {
    for (const fragment of paragraphFragmentsOf(page)) ids.add(fragment.paragraphId);
  }
  return [...ids].map((id) => paragraphTextFromLayout(layout, id));
}

describe('a byte export view keeps authored paragraph ids', () => {
  test('duplicate, malformed, and missing ids give the pages of the normalizing view', async () => {
    const { bytes, texts } = identityDocx();
    const byteView = openByteExportView(bytes);
    const normalized = openHeadlessDocument(bytes);
    if (!byteView.ok || !normalized.ok) throw new Error('The document did not open');

    const exported = await layoutOf(byteView.view);
    const reference = await layoutOf(normalized.view);
    expect(exported.pages.length).toBeGreaterThan(2);
    expect(exported.pages.length).toBe(reference.pages.length);
    for (let index = 0; index < reference.pages.length; index += 1) {
      expect(JSON.stringify(exported.pages[index])).toBe(JSON.stringify(reference.pages[index]));
    }

    // Each paragraph shows its own text, one time. A cited paragraph ends in its note mark.
    const laid = paragraphTexts(exported);
    expect(laid).toHaveLength(texts.length);
    for (const text of texts) {
      expect(laid.filter((candidate) => candidate.startsWith(text))).toHaveLength(1);
    }
  });
});
