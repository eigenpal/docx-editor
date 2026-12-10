// An export derives the review items of its package one time.
//
// Layout asks which property changes have no review item, and the projection after layout
// lists the review items. Both read one derivation of the package.
import { expect, mock, test } from 'bun:test';
import { strToU8, zipSync } from 'fflate';
import * as derivation from '../../store/store/review-export-derivation.ts';

const original = { ...derivation };
let scopes = 0;
mock.module('../../store/store/review-export-derivation.ts', () => ({
  ...original,
  createExportReviewDerivationScope: () => {
    scopes += 1;
    return original.createExportReviewDerivationScope();
  },
}));

const { openDocumentForExport } = await import('../export-session.ts');

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const CT = 'http://schemas.openxmlformats.org/package/2006/content-types';
const REL = 'http://schemas.openxmlformats.org/package/2006/relationships';

function docx(body: string): Uint8Array {
  return zipSync({
    '[Content_Types].xml': strToU8(
      `<Types xmlns="${CT}"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>` +
        '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>'
    ),
    '_rels/.rels': strToU8(
      `<Relationships xmlns="${REL}"><Relationship Id="rDoc" Type="${R}/officeDocument" Target="word/document.xml"/></Relationships>`
    ),
    'word/document.xml': strToU8(
      `<w:document xmlns:w="${W}"><w:body>${body}</w:body></w:document>`
    ),
  });
}

/** A paragraph whose alignment change is tracked (`w:pPrChange`, CT_PPrChange). */
const changed = (text: string): string =>
  `<w:p><w:pPr><w:jc w:val="center"/><w:pPrChange w:id="${text.length}" w:author="Ada" w:date="2026-03-01T10:00:00Z"><w:pPr/></w:pPrChange></w:pPr><w:r><w:t>${text}</w:t></w:r></w:p>`;

test('layout and review projection share one derivation of the package', async () => {
  const opened = openDocumentForExport(docx(changed('One') + changed('Three')));
  expect(opened.ok).toBe(true);
  if (!opened.ok) return;
  try {
    scopes = 0;
    const layout = await opened.session.layout();
    expect(layout.reviewArtifacts?.some((item) => item.kind === 'tracked-change')).toBe(true);
    expect(scopes).toBe(1);
  } finally {
    opened.session.dispose();
  }
});
