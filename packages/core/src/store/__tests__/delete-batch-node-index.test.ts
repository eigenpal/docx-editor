// A transaction that removes many blocks, as a whole-document delete does.
//
// Each op moves the part's lookup index to its result. Two reads asked the PREVIOUS part after
// the op had run: the removed node read for the collaboration journal, and the section-break
// gate. Each such read walked the whole part again, so a delete of n blocks cost n walks of the
// document, which froze a long document for seconds. These tests pin that no op walks again.

import { describe, expect, test } from 'bun:test';
import { strToU8, zipSync } from 'fflate';
import { observeCanonicalPrimitiveJournal } from '../../collaboration/primitive-journal.ts';
import { findNode, nodeIndexTestRecorder } from '../package/ooxml-edit.ts';
import { readOoxmlPackage } from '../package/ooxml-package.ts';
import type { OoxmlNode } from '../package/ooxml-tree.ts';
import type { TreeDocOp } from '../store/tree-ops.ts';
import { TreePackageStore } from '../store/tree-package-store.ts';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const REL = 'http://schemas.openxmlformats.org/package/2006/relationships';
const CT = 'http://schemas.openxmlformats.org/package/2006/content-types';
const PARAGRAPHS = 60;
const REMOVED = 30;

function packageStore(): TreePackageStore {
  const paragraph = (index: number) =>
    `<w:p><w:r><w:rPr><w:b/></w:rPr><w:t xml:space="preserve">Line ${index} text</w:t></w:r></w:p>`;
  // A section break in the middle keeps the section gate on its slow path if it ever asks.
  const body =
    Array.from({ length: PARAGRAPHS / 2 }, (_, index) => paragraph(index)).join('') +
    '<w:p><w:pPr><w:sectPr><w:type w:val="continuous"/></w:sectPr></w:pPr></w:p>' +
    Array.from({ length: PARAGRAPHS / 2 }, (_, index) => paragraph(index + PARAGRAPHS)).join('');
  const bytes = zipSync({
    '[Content_Types].xml': strToU8(
      `<Types xmlns="${CT}">` +
        '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
        '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>' +
        '</Types>'
    ),
    '_rels/.rels': strToU8(
      `<Relationships xmlns="${REL}"><Relationship Id="rId1" Type="${R}/officeDocument" Target="word/document.xml"/></Relationships>`
    ),
    'word/document.xml': strToU8(
      `<w:document xmlns:w="${W}"><w:body>${body}<w:sectPr/></w:body></w:document>`
    ),
  });
  const loaded = readOoxmlPackage(bytes);
  if (!loaded.ok) throw new Error(loaded.reason);
  return new TreePackageStore(
    loaded.package,
    loaded.package.parts.get(loaded.package.mainDocumentPart)!
  );
}

/** Paragraphs that hold text, so none of them carries the section break. */
function textParagraphIds(store: TreePackageStore): string[] {
  const ids: string[] = [];
  const visit = (node: OoxmlNode): void => {
    if (node.kind === 'textValue') return;
    if (node.kind === 'paragraph' && node.children.some((child) => child.kind === 'run'))
      ids.push(node.id);
    for (const child of node.children) visit(child);
  };
  visit(store.bodyStore().part.root);
  return ids;
}

function deleteBlocks(store: TreePackageStore, ids: readonly string[]): void {
  const result = store.transact({ kind: 'body' }, (ctx) => {
    for (const blockId of ids) {
      expect(ctx.apply({ op: 'deleteBlock', blockId } as TreeDocOp)).toBe(true);
    }
  });
  expect(result.ok).toBe(true);
}

describe('a transaction that removes many blocks', () => {
  test('does not walk the part again for each removed block', () => {
    const store = packageStore();
    const ids = textParagraphIds(store).slice(0, REMOVED);
    findNode(store.bodyStore().part, ids[0]!);
    const index = nodeIndexTestRecorder();
    index.reset();

    deleteBlocks(store, ids);

    expect(index.completeBuilds).toBe(0);
    expect(textParagraphIds(store)).toHaveLength(PARAGRAPHS - REMOVED);
  });

  test('with a collaboration observer, does not walk the part again for each removed block', () => {
    const store = packageStore();
    const journals: unknown[] = [];
    const stop = observeCanonicalPrimitiveJournal(store, (journal) => journals.push(journal));
    try {
      const ids = textParagraphIds(store).slice(0, REMOVED);
      findNode(store.bodyStore().part, ids[0]!);
      const index = nodeIndexTestRecorder();
      index.reset();

      deleteBlocks(store, ids);

      expect(index.completeBuilds).toBe(0);
      expect(journals).toHaveLength(1);
      expect(textParagraphIds(store)).toHaveLength(PARAGRAPHS - REMOVED);
    } finally {
      stop();
    }
  });
});
