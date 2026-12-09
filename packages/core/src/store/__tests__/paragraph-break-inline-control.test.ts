// A paragraph break never divides an inline content control.
//
// An inline `w:sdt` (CT_SdtRun, ECMA-376 Part 1, 17.5.2.31) lives inside one paragraph. A split
// inside it made two controls with the same `w:id`, which must be unique (CT_SdtPr, Part 1,
// 17.5.2.18), so the store refuses the split. A break at an edge of the control is beside it.

import { describe, expect, test } from 'bun:test';
import { readOoxmlPart, serializeOoxmlPart, type OoxmlPart } from '../index.ts';
import { applyTreeOp } from '../store/tree-op-apply.ts';
import type { TreeDocOp } from '../store/tree-op-types.ts';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const run = (text: string) => `<w:r><w:t xml:space="preserve">${text}</w:t></w:r>`;
const control = (text: string, properties = '') =>
  `<w:sdt><w:sdtPr><w:id w:val="5"/>${properties}</w:sdtPr><w:sdtContent>${run(text)}</w:sdtContent></w:sdt>`;

function parse(body: string): OoxmlPart {
  const result = readOoxmlPart(`<w:document xmlns:w="${W}"><w:body>${body}</w:body></w:document>`, {
    name: '/word/document.xml',
    contentType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml',
  });
  if (!result.ok) throw new Error(result.reason);
  return result.part;
}

/** The id of the `index`th paragraph in document order, at any depth. */
function paragraphId(part: OoxmlPart, index = 0): string {
  const found: string[] = [];
  const visit = (node: OoxmlPart['root']): void => {
    if (node.kind === 'paragraph') found.push(node.id);
    if (node.kind !== 'textValue') node.children.forEach(visit);
  };
  visit(part.root);
  return found[index]!;
}

const controlCount = (part: OoxmlPart) => serializeOoxmlPart(part).split('<w:sdt>').length - 1;

// `X ` + control(`abcdefgh`) + ` tail`: the control covers offsets 2 to 10.
const PARAGRAPH = `<w:p>${run('X ')}${control('abcdefgh')}${run(' tail')}</w:p>`;

describe('a paragraph break inside an inline content control', () => {
  for (const properties of ['', '<w:text/>', '<w:text w:multiLine="1"/>', '<w:showingPlcHdr/>']) {
    test(`refuses splitParagraph and splitParagraphMany (${properties || 'rich text'})`, () => {
      const part = parse(
        `<w:p>${run('X ')}${control('abcdefgh', properties)}${run(' tail')}</w:p>`
      );
      const id = paragraphId(part);
      for (const op of [
        { op: 'splitParagraph', paragraphId: id, offset: 4 },
        { op: 'splitParagraphMany', paragraphId: id, offsets: [4] },
        { op: 'splitParagraphMany', paragraphId: id, offsets: [1, 4] },
      ] as TreeDocOp[]) {
        expect(applyTreeOp(part, op)).toMatchObject({ ok: false, reason: 'indivisible-content' });
      }
    });
  }

  test('refuses a tracked splitParagraphMany', () => {
    const part = parse(PARAGRAPH);
    const op: TreeDocOp = {
      op: 'splitParagraphMany',
      paragraphId: paragraphId(part),
      offsets: [4],
      revision: { author: 'Ada', date: '2026-01-01T00:00:00Z' },
    };
    expect(applyTreeOp(part, op)).toMatchObject({ ok: false, reason: 'indivisible-content' });
  });

  test('refuses a control nested in a hyperlink and in another control', () => {
    for (const body of [
      `<w:p><w:hyperlink w:anchor="a">${control('abcdefgh')}</w:hyperlink></w:p>`,
      `<w:p><w:sdt><w:sdtPr><w:id w:val="9"/></w:sdtPr><w:sdtContent>${run('XY')}${control('abcdefgh')}</w:sdtContent></w:sdt></w:p>`,
    ]) {
      const part = parse(body);
      expect(
        applyTreeOp(part, { op: 'splitParagraph', paragraphId: paragraphId(part), offset: 4 })
      ).toMatchObject({ ok: false, reason: 'indivisible-content' });
    }
  });

  test('refuses inside a control in a table cell', () => {
    const part = parse(`<w:tbl><w:tr><w:tc>${PARAGRAPH}</w:tc></w:tr></w:tbl><w:p/>`);
    expect(
      applyTreeOp(part, { op: 'splitParagraph', paragraphId: paragraphId(part), offset: 4 })
    ).toMatchObject({ ok: false, reason: 'indivisible-content' });
  });

  test('splits beside the control at either edge and keeps one control', () => {
    for (const offset of [2, 10, 0, 15]) {
      const part = parse(PARAGRAPH);
      const split = applyTreeOp(part, {
        op: 'splitParagraph',
        paragraphId: paragraphId(part),
        offset,
      });
      expect(split.ok).toBe(true);
      if (!split.ok) continue;
      expect(controlCount(split.part)).toBe(1);
      expect(serializeOoxmlPart(split.part)).toContain('<w:t>abcdefgh</w:t>');
    }
  });

  test('splits a block-level control around the paragraph', () => {
    const part = parse(
      `<w:sdt><w:sdtPr><w:id w:val="5"/></w:sdtPr><w:sdtContent><w:p>${run('abcdefgh')}</w:p></w:sdtContent></w:sdt>`
    );
    const split = applyTreeOp(part, {
      op: 'splitParagraph',
      paragraphId: paragraphId(part),
      offset: 4,
    });
    expect(split.ok).toBe(true);
    if (split.ok) expect(controlCount(split.part)).toBe(1);
  });
});
