/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// Conservative local review patch after one-paragraph text-local and list edits.

import { describe, expect, test } from 'bun:test';
import { zipSync, strToU8 } from 'fflate';
import { openTreeSession, treeSchema, type TreeDocxSession } from '@docx-editor.dev/core/binding';
import type { ReviewItem, ReviewRevisionItem } from '@docx-editor.dev/core/layout';
import {
  commentPartNameOf,
  commentsExtendedPartNameOf,
  type OoxmlPart,
} from '@docx-editor.dev/core/store';
import { collectReviewItems, revisionItemsOfParagraph } from '../review/review-model.ts';
import { reviewModule } from '../review/review-module.ts';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const W14 = 'http://schemas.microsoft.com/office/word/2010/wordml';
const CT_NS = 'http://schemas.openxmlformats.org/package/2006/content-types';
const REL_NS = 'http://schemas.openxmlformats.org/package/2006/relationships';
const OFFICE_DOC =
  'http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument';
const COMMENTS_REL = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/comments';

const run = (text: string) => `<w:r><w:t xml:space="preserve">${text}</w:t></w:r>`;
const ins = (id: string, inner: string) =>
  `<w:ins w:id="${id}" w:author="Ada" w:date="2026-01-01T00:00:00Z">${inner}</w:ins>`;
const delRun = (text: string) => `<w:r><w:delText xml:space="preserve">${text}</w:delText></w:r>`;
const del = (id: string, inner: string) =>
  `<w:del w:id="${id}" w:author="QA" w:date="2026-01-01T00:00:00Z">${inner}</w:del>`;
const cStart = (id: string) => `<w:commentRangeStart w:id="${id}"/>`;
const cEnd = (id: string) =>
  `<w:commentRangeEnd w:id="${id}"/><w:r><w:commentReference w:id="${id}"/></w:r>`;

const OFFICE_HEADER = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/header';
const NUMBERING_REL =
  'http://schemas.openxmlformats.org/officeDocument/2006/relationships/numbering';
/** One bullet definition, so a new list adds only a `w:num` to an existing part. */
const BULLET_NUMBERING =
  '<w:abstractNum w:abstractNumId="0"><w:lvl w:ilvl="0"><w:numFmt w:val="bullet"/>' +
  '<w:lvlText w:val="-"/></w:lvl></w:abstractNum>' +
  '<w:num w:numId="1"><w:abstractNumId w:val="0"/></w:num>';

function isRevision(item: ReviewItem): item is ReviewRevisionItem {
  return item.kind === 'revision';
}

function docx(body: string, comments?: string, header?: string, numbering?: string): Uint8Array {
  const files: Record<string, Uint8Array> = {
    '[Content_Types].xml': strToU8(
      `<Types xmlns="${CT_NS}">` +
        '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
        '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>' +
        (comments
          ? '<Override PartName="/word/comments.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.comments+xml"/>'
          : '') +
        (header
          ? '<Override PartName="/word/header1.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.header+xml"/>'
          : '') +
        (numbering
          ? '<Override PartName="/word/numbering.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.numbering+xml"/>'
          : '') +
        '</Types>'
    ),
    '_rels/.rels': strToU8(
      `<Relationships xmlns="${REL_NS}">` +
        `<Relationship Id="rId1" Type="${OFFICE_DOC}" Target="word/document.xml"/>` +
        '</Relationships>'
    ),
    'word/document.xml': strToU8(
      `<?xml version="1.0"?><w:document xmlns:w="${W}" xmlns:w14="${W14}" xmlns:r="${REL_NS}"><w:body>${body}` +
        (header ? `<w:sectPr><w:headerReference w:type="default" r:id="rIdH"/></w:sectPr>` : '') +
        `</w:body></w:document>`
    ),
  };
  const documentRels: string[] = [];
  if (comments) {
    documentRels.push(`<Relationship Id="rIdC" Type="${COMMENTS_REL}" Target="comments.xml"/>`);
    files['word/comments.xml'] = strToU8(
      `<w:comments xmlns:w="${W}" xmlns:w14="${W14}">${comments}</w:comments>`
    );
  }
  if (header) {
    documentRels.push(`<Relationship Id="rIdH" Type="${OFFICE_HEADER}" Target="header1.xml"/>`);
    files['word/header1.xml'] = strToU8(`<w:hdr xmlns:w="${W}">${header}</w:hdr>`);
  }
  if (numbering) {
    documentRels.push(`<Relationship Id="rIdN" Type="${NUMBERING_REL}" Target="numbering.xml"/>`);
    files['word/numbering.xml'] = strToU8(`<w:numbering xmlns:w="${W}">${numbering}</w:numbering>`);
  }
  if (documentRels.length > 0) {
    files['word/_rels/document.xml.rels'] = strToU8(
      `<Relationships xmlns="${REL_NS}">${documentRels.join('')}</Relationships>`
    );
  }
  return zipSync(files);
}

/**
 * Full derivations so far. A re-derived queue keeps the objects of unchanged cards, so card
 * identity cannot tell a patch from a fallback; this count can.
 */
let derivations = 0;

function open(bytes: Uint8Array): TreeDocxSession {
  const review = reviewModule().review!;
  const counted = {
    ...review,
    collectReviewItems: (...args: Parameters<typeof review.collectReviewItems>) => {
      derivations += 1;
      return review.collectReviewItems(...args);
    },
  };
  const result = openTreeSession(bytes, { reviewModel: counted });
  if (!result.ok) throw new Error(`${result.reason}: ${result.detail ?? ''}`);
  return result.session;
}

function furniturePartsOf(session: TreeDocxSession): OoxmlPart[] {
  const parts: OoxmlPart[] = [];
  const seen = new Set<OoxmlPart>();
  for (const section of session.headerFooterPartsBySection()) {
    for (const slots of [section.headers, section.footers]) {
      for (const part of slots.values()) {
        if (seen.has(part)) continue;
        seen.add(part);
        parts.push(part);
      }
    }
  }
  return parts;
}

function oracle(session: TreeDocxSession) {
  const pkg = session.currentPackage();
  const part = session.part();
  return collectReviewItems({
    storyPart: part,
    furnitureParts: furniturePartsOf(session),
    commentsPart: pkg.parts.get(commentPartNameOf(pkg, part.name)),
    commentsExtendedPart: pkg.parts.get(commentsExtendedPartNameOf(pkg, part.name)),
  });
}

/** Edit one paragraph's text through the projection, keeping non-text inline nodes. */
function retype(session: TreeDocxSession, index: number, text: string) {
  const doc = session.projectDoc();
  const paragraphs: ReturnType<typeof treeSchema.node>[] = [];
  doc.forEach((paragraph, _offset, i) => {
    if (i !== index) {
      paragraphs.push(paragraph);
      return;
    }
    const inline: ReturnType<typeof treeSchema.text>[] = [];
    let replaced = false;
    paragraph.forEach((child) => {
      if (child.isText && !replaced) {
        inline.push(treeSchema.text(text, child.marks));
        replaced = true;
        return;
      }
      if (child.isText) return;
      inline.push(child as never);
    });
    paragraphs.push(treeSchema.node('paragraph', paragraph.attrs, inline as never));
  });
  return session.applyPmDoc(treeSchema.node('doc', null, paragraphs));
}

const TWO_PARAGRAPH_TRACKED =
  `<w:p>${run('first ')}${ins('1', run('added'))}</w:p>` +
  `<w:p>${run('second ')}${ins('2', run('kept'))}</w:p>`;

const THREE_PARAGRAPH_TRACKED =
  `<w:p>${run('first ')}${ins('1', run('alpha'))}</w:p>` +
  `<w:p>${run('middle plain')}</w:p>` +
  `<w:p>${run('third ')}${ins('2', run('omega'))}</w:p>`;

const tblPrIns = (id: string, author: string, date: string) =>
  `<w:ins w:id="${id}" w:author="${author}" w:date="${date}"/>`;

const BODY_TABLE_STRUCTURAL =
  `<w:tbl><w:tblPr>${tblPrIns('99', 'Bob', '2026-01-02T00:00:00Z')}</w:tblPr>` +
  `<w:tr><w:tc><w:p>${run('cell')}</w:p></w:tc></w:tr></w:tbl>`;

const TRACKED_WITH_UNRELATED_RANGELESS_STRUCTURAL = TWO_PARAGRAPH_TRACKED + BODY_TABLE_STRUCTURAL;

const NESTED_TBLPR_COLLISION =
  `<w:p>${ins(
    '1',
    `<w:tbl><w:tblPr>${tblPrIns('99', 'Bob', '2026-01-02T00:00:00Z')}</w:tblPr>` +
      `<w:tr><w:tc><w:p>${run('cell')}</w:p></w:tc></w:tr></w:tbl>`
  )}</w:p>` +
  `<w:p>${run('second ')}${ins('2', run('kept'))}</w:p>` +
  BODY_TABLE_STRUCTURAL;

/**
 * A tracked ROW: `w:trPr/w:ins` plus a `w:cellIns` per cell, all under one address.
 *
 * None of those markers lives inside a paragraph — they anchor to the row's first one — which
 * is the case the local patch has to leave alone.
 */
const TRACKED_ROW_TABLE =
  `<w:tbl><w:tblPr/>` +
  `<w:tr><w:tc><w:tcPr/><w:p>${run('kept cell')}</w:p></w:tc></w:tr>` +
  `<w:tr><w:trPr>${tblPrIns('50', 'Ada', '2026-01-03T00:00:00Z')}</w:trPr>` +
  `<w:tc><w:tcPr><w:cellIns w:id="50" w:author="Ada" w:date="2026-01-03T00:00:00Z"/></w:tcPr>` +
  `<w:p>${run('typed here')}</w:p></w:tc>` +
  `<w:tc><w:tcPr><w:cellIns w:id="50" w:author="Ada" w:date="2026-01-03T00:00:00Z"/></w:tcPr>` +
  `<w:p>${run('other cell')}</w:p></w:tc></w:tr></w:tbl>`;

const MIXED_LOCAL_REVISION_ORDER =
  `<w:p>` +
  `<w:pPr><w:rPr><w:ins w:id="6" w:author="QA" w:date="2026-01-01T00:00:00Z"/></w:rPr></w:pPr>` +
  `${del('1', delRun('del'))}` +
  `<w:r><w:rPr><w:b/><w:rPrChange w:id="5" w:author="QA" w:date="2026-01-01T00:00:00Z">` +
  `<w:rPr/></w:rPrChange></w:rPr><w:t>${'x'.repeat(100)}</w:t></w:r>` +
  `</w:p>` +
  `<w:p>${run('second ')}${ins('2', run('kept'))}</w:p>`;

describe('local review patch after one-paragraph text-local edits', () => {
  for (const direction of ['ins', 'del'] as const) {
    test(`new text edits join the preceding ${direction} paragraph mark before reload`, () => {
      const session = open(
        docx(
          `<w:p><w:pPr><w:rPr><w:${direction} w:id="1" w:author="Ada"/></w:rPr></w:pPr></w:p>` +
            `<w:p>${direction === 'del' ? run('Hello') : ''}</w:p>`
        )
      );
      const before = session.reviewItems();
      expect(before).toHaveLength(1);
      const paragraphId = session.paragraphIds()[1]!;
      const revision = { author: 'Ada', date: '2026-01-01T00:00:00Z' };
      const result = session.applyTreeOps([
        direction === 'ins'
          ? { op: 'insertText', paragraphId, offset: 0, text: 'Hello', revision }
          : { op: 'deleteText', paragraphId, start: 0, end: 5, revision },
      ]);
      expect(result.committed).toBe(true);
      expect(session.reviewItems()).toEqual(oracle(session));
      expect(session.reviewItems()).toHaveLength(1);
      const grouped = session.reviewItems()[0]!;
      expect(grouped.kind === 'revision' && grouped.text).toBe('\nHello');

      session.undo();
      expect(session.reviewItems()).toEqual(oracle(session));
      expect(session.reviewItems()).toEqual(before);
      session.redo();
      expect(session.reviewItems()).toEqual(oracle(session));
      expect(session.reviewItems()).toHaveLength(1);
    });
  }

  const deletedMark = (id: string) =>
    `<w:pPr><w:rPr><w:del w:id="${id}" w:author="QA"/></w:rPr></w:pPr>`;

  for (const tracked of [false, true]) {
    test(`typing between deleted paragraph marks keeps grouped ranges (tracked=${tracked})`, () => {
      const session = open(
        docx(
          `<w:p>${deletedMark('1')}${run('before')}</w:p>` +
            `<w:p>${deletedMark('2')}</w:p>` +
            `<w:p>${deletedMark('3')}${del('4', delRun('after'))}</w:p>`
        )
      );
      const paragraphId = session.paragraphIds()[1]!;
      const revision = tracked ? { author: 'Ada', date: '2026-01-01T00:00:00Z' } : undefined;
      const initial = session.reviewItems();
      const type = (offset: number, text: string) => {
        expect(
          session.applyTreeOps([
            {
              op: 'insertText',
              paragraphId,
              offset,
              text,
              ...(revision ? { revision } : {}),
            },
          ]).committed
        ).toBe(true);
        const items = session.reviewItems();
        expect(items).toEqual(oracle(session));
        return items;
      };
      // The first character separates the marks. Later characters move the second one.
      const first = type(0, 'a');
      expect(first.length).toBeGreaterThan(initial.length);
      const full = derivations;
      type(1, 'b');
      type(2, '𐍈');
      const last = type(4, 'c');
      expect(derivations).toBe(full);
      expect(
        last.some(
          (item) =>
            isRevision(item) &&
            item.ranges.length > 1 &&
            item.ranges.some((r) => r.start.paragraphId === paragraphId && r.start.offset === 5)
        )
      ).toBe(true);
      expect(
        session.applyTreeOps([{ op: 'deleteText', paragraphId, start: 2, end: 4 }]).committed
      ).toBe(true);
      expect(session.reviewItems()).toEqual(oracle(session));
      session.undo();
      expect(session.reviewItems()).toEqual(oracle(session));
      session.redo();
      expect(session.reviewItems()).toEqual(oracle(session));
    });
  }

  for (const cell of [false, true]) {
    test(`editing a run with both kinds of formatting history keeps both ranges (cell=${cell})`, () => {
      const paragraphs =
        `<w:p>${deletedMark('1')}</w:p>` +
        '<w:p><w:pPr><w:pPrChange w:id="2" w:author="QA"><w:pPr/></w:pPrChange></w:pPr>' +
        '<w:r><w:rPr><w:i/><w:rPrChange w:id="3" w:author="Ada"><w:rPr/></w:rPrChange></w:rPr>' +
        '<w:t>ab</w:t></w:r></w:p>';
      const session = open(
        docx(cell ? `<w:tbl><w:tr><w:tc>${paragraphs}</w:tc></w:tr></w:tbl>` : paragraphs)
      );
      const paragraphId = session.paragraphIds()[1]!;
      const initial = session.reviewItems();
      expect(
        initial.filter((item) => isRevision(item) && item.revisionKind === 'format')
      ).toHaveLength(2);
      const full = derivations;
      expect(
        session.applyTreeOps([{ op: 'insertText', paragraphId, offset: 1, text: '𐍈' }]).committed
      ).toBe(true);
      expect(session.reviewItems()).toEqual(oracle(session));
      expect(derivations).toBe(full);
      session.undo();
      expect(session.reviewItems()).toEqual(initial);
      session.redo();
      expect(session.reviewItems()).toEqual(oracle(session));
    });
  }

  for (const tracked of [false, true]) {
    test(`typing in the second tracked row updates the entire preview (tracked=${tracked})`, () => {
      const row = (id: string, inner: string) =>
        `<w:tr><w:trPr><w:ins w:id="${id}" w:author="QA"/></w:trPr>` +
        `<w:tc><w:p>${inner}</w:p></w:tc><w:tc><w:p>${run('ab')}</w:p></w:tc></w:tr>`;
      const first = row('1', '<w:r><w:t>a</w:t><w:br/><w:t>b</w:t></w:r>');
      const second = row('2', tracked ? ins('3', run('ab')) : run('ab'));
      const session = open(docx(`<w:tbl>${first}${second}</w:tbl>`));
      const paragraphId = session.paragraphIds()[2]!;
      const revision = { author: 'Ada', date: '2026-01-01T00:00:00Z' };
      expect(session.reviewItems()).toHaveLength(1);
      const full = derivations;
      for (let i = 0; i < 3; i++) {
        expect(
          session.applyTreeOps([
            {
              op: 'insertText',
              paragraphId,
              offset: 1 + i,
              text: 'x',
              ...(tracked ? { revision } : {}),
            },
          ]).committed
        ).toBe(true);
        expect(session.reviewItems()).toEqual(oracle(session));
      }
      expect(session.reviewItems()[0]).toMatchObject({ text: 'a\nb\nab\naxxxb\nab' });
      expect(derivations).toBe(full);
      session.undo();
      expect(session.reviewItems()).toEqual(oracle(session));
      session.redo();
      expect(session.reviewItems()).toEqual(oracle(session));
    });
  }

  test('a continued insertion grouped with a paragraph mark updates its whole preview', () => {
    const session = open(
      docx(
        '<w:p><w:pPr><w:rPr><w:ins w:id="1" w:author="Ada"/></w:rPr></w:pPr></w:p>' +
          `<w:p>${ins('2', run('a'))}</w:p>`
      )
    );
    expect(session.reviewItems()).toHaveLength(1);
    const paragraphId = session.paragraphIds()[1]!;
    expect(
      session.applyTreeOps([
        {
          op: 'insertText',
          paragraphId,
          offset: 1,
          text: 'b',
          revision: { author: 'Ada', date: '2026-01-01T00:00:00Z' },
        },
      ]).committed
    ).toBe(true);
    expect(session.reviewItems()).toEqual(oracle(session));
    expect(session.reviewItems()[0]).toMatchObject({ text: '\nab' });
  });

  test('comments on an edited paragraph move with a grouped mark', () => {
    const session = open(
      docx(
        `<w:p>${deletedMark('1')}</w:p><w:p>${deletedMark('2')}${cStart('1')}${run('xy')}${cEnd('1')}</w:p>`,
        '<w:comment w:id="1" w:author="QA"><w:p><w:r><w:t>note</w:t></w:r></w:p></w:comment>'
      )
    );
    session.reviewItems();
    const paragraphId = session.paragraphIds()[1]!;
    expect(
      session.applyTreeOps([{ op: 'insertText', paragraphId, offset: 1, text: 'abc' }]).committed
    ).toBe(true);
    const items = session.reviewItems();
    expect(items).toEqual(oracle(session));
    expect(items.find((item) => item.kind === 'comment')?.range?.end.offset).toBe(5);
  });

  test('paragraph-local revisions splice in document order, not site order', () => {
    const session = open(docx(MIXED_LOCAL_REVISION_ORDER));
    const part = session.part();
    const paragraphId = session.paragraphIds()[0]!;
    const localKinds = revisionItemsOfParagraph(part, paragraphId).map((item) => item.revisionKind);
    expect(localKinds).toEqual(['paragraphMark', 'delete', 'format']);
    const documentOrderKinds = collectReviewItems({ storyPart: part })
      .filter(
        (item): item is ReviewRevisionItem =>
          isRevision(item) &&
          item.ranges.length > 0 &&
          item.ranges[0]!.start.paragraphId === paragraphId
      )
      .map((item) => item.revisionKind);
    expect(documentOrderKinds).toEqual(['delete', 'format', 'paragraphMark']);
    expect(localKinds).not.toEqual(documentOrderKinds);

    session.reviewItems();
    const neighbor = session
      .reviewItems()
      .find((item): item is ReviewRevisionItem => isRevision(item) && item.text === 'kept')!;

    const result = session.applyTreeOps([
      {
        op: 'insertText',
        paragraphId,
        offset: 3,
        text: '!',
        revision: { author: 'QA', date: '2026-01-01T00:00:00Z' },
      },
    ]);
    expect(result.committed).toBe(true);

    const after = session.reviewItems();
    expect(after).toEqual(oracle(session));
    expect(after.find((item) => item === neighbor)).toBe(neighbor);
    const expectedDirty = oracle(session).filter(
      (item): item is ReviewRevisionItem =>
        isRevision(item) &&
        item.ranges.length > 0 &&
        item.ranges[0]!.start.paragraphId === paragraphId
    );
    const actualDirty = after.filter(
      (item): item is ReviewRevisionItem =>
        isRevision(item) &&
        item.ranges.length > 0 &&
        item.ranges[0]!.start.paragraphId === paragraphId
    );
    expect(actualDirty.map((item) => item.revisionKind)).toEqual(
      expectedDirty.map((item) => item.revisionKind)
    );
  });

  test('unrelated range-less structural revisions preserve references on local patch', () => {
    const session = open(docx(TRACKED_WITH_UNRELATED_RANGELESS_STRUCTURAL));
    const before = session.reviewItems();
    const structural = before.find(
      (item): item is ReviewRevisionItem => isRevision(item) && item.revisionKind === 'structural'
    )!;
    expect(structural.ranges).toHaveLength(0);
    const neighbor = before.find(
      (item): item is ReviewRevisionItem =>
        isRevision(item) && item.revisionKind === 'insert' && item.text === 'kept'
    )!;
    const paragraphId = session.paragraphIds()[0]!;

    const result = session.applyTreeOps([
      {
        op: 'insertText',
        paragraphId,
        offset: 11,
        text: '!',
        revision: { author: 'Ada', date: '2026-01-01T00:00:00Z' },
      },
    ]);
    expect(result.committed).toBe(true);

    const after = session.reviewItems();
    expect(after).toEqual(oracle(session));
    expect(after.find((item) => item === structural)).toBe(structural);
    expect(after.find((item) => item === neighbor)).toBe(neighbor);
  });

  test('typing in a tracked row keeps the row card', () => {
    const session = open(docx(TRACKED_ROW_TABLE));
    const rowCardOf = (items: readonly ReviewItem[]) =>
      items.find(
        (item): item is ReviewRevisionItem => isRevision(item) && item.revisionKind === 'structural'
      );
    const before = rowCardOf(session.reviewItems())!;
    expect(before.readOnly).toBe(false);
    // The row's markers anchor to the FIRST cell's paragraph — the one being typed in.
    const paragraphId = session.paragraphIds()[1]!;
    expect(before.ranges[0]!.start.paragraphId).toBe(paragraphId);

    const result = session.applyTreeOps([
      {
        op: 'insertText',
        paragraphId,
        offset: 0,
        text: 'X',
        revision: { author: 'Ada', date: '2026-01-03T00:00:00Z' },
      },
    ]);
    expect(result.committed).toBe(true);

    const after = session.reviewItems();
    expect(after).toEqual(oracle(session));
    // The row is still painted as a proposal, so its decision has to still be in the queue.
    expect(rowCardOf(after)).toBeDefined();
    expect(rowCardOf(after)!.readOnly).toBe(false);
  });

  test('range-less local ambiguity falls back instead of patching', () => {
    const session = open(docx(NESTED_TBLPR_COLLISION));
    session.reviewItems();
    const structuralBefore = session
      .reviewItems()
      .find(
        (item): item is ReviewRevisionItem =>
          isRevision(item) && item.revisionKind === 'structural' && item.ranges.length === 0
      )!;
    expect(structuralBefore).toBeDefined();
    const paragraphId = session.paragraphIds()[0]!;
    const derivedBefore = derivations;

    const result = session.applyTreeOps([
      {
        op: 'insertText',
        paragraphId,
        offset: 0,
        text: 'X',
        revision: { author: 'Ada', date: '2026-01-01T00:00:00Z' },
      },
    ]);
    expect(result.committed).toBe(true);

    const after = session.reviewItems();
    expect(after).toEqual(oracle(session));
    expect(derivations).toBe(derivedBefore + 1);
  });

  test('replacing existing local revisions preserves neighbors and matches oracle', () => {
    const session = open(docx(TWO_PARAGRAPH_TRACKED));
    const before = session.reviewItems();
    const neighbor = before[1]!;
    const oldLocal = before[0]!;
    const paragraphId = session.paragraphIds()[0]!;

    const result = session.applyTreeOps([
      {
        op: 'insertText',
        paragraphId,
        offset: 11,
        text: '!',
        revision: { author: 'Ada', date: '2026-01-01T00:00:00Z' },
      },
    ]);
    expect(result.committed).toBe(true);

    const after = session.reviewItems();
    expect(after).toEqual(oracle(session));
    expect(after[1]).toBe(neighbor);
    expect(after[0]).not.toBe(oldLocal);
    expect(isRevision(after[0]!)).toBe(true);
    if (isRevision(after[0]!)) expect(after[0]!.text).toBe('added!');
  });

  test('first tracked revision on a middle paragraph inserts between neighbors', () => {
    const session = open(docx(THREE_PARAGRAPH_TRACKED));
    const before = session.reviewItems();
    expect(before).toHaveLength(2);
    const earlier = before[0]!;
    const later = before[1]!;
    const middleId = session.paragraphIds()[1]!;

    const result = session.applyTreeOps([
      {
        op: 'insertText',
        paragraphId: middleId,
        offset: 'middle plain'.length,
        text: ' tracked',
        revision: { author: 'Ada', date: '2026-01-01T00:00:00Z' },
      },
    ]);
    expect(result.committed).toBe(true);

    const after = session.reviewItems();
    expect(after).toEqual(oracle(session));
    expect(after).toHaveLength(3);
    expect(after[0]).toBe(earlier);
    expect(after[2]).toBe(later);
    expect(isRevision(after[1]!)).toBe(true);
  });

  test('tracked/plain edits deep-equal collectReviewItems and preserve other paragraphs', () => {
    const session = open(docx(TWO_PARAGRAPH_TRACKED));
    const before = session.reviewItems();
    expect(before).toHaveLength(2);
    const untouched = before[1]!;

    const result = retype(session, 0, 'FIRST ');
    expect(result.committed).toBe(true);

    const after = session.reviewItems();
    expect(after).toEqual(oracle(session));
    expect(after[1]).toBe(untouched);
  });

  test('comments on an untouched paragraph preserve references', () => {
    const body =
      `<w:p>${cStart('c1')}${run('first')}${cEnd('c1')}</w:p>` +
      `<w:p>${run('second ')}${ins('1', run('tracked'))}</w:p>`;
    const comments = `<w:comment w:id="c1" w:author="QA" w:date="D"><w:p>${run('note')}</w:p></w:comment>`;
    const session = open(docx(body, comments));
    const before = session.reviewItems();
    const commentItem = before.find((item) => item.kind === 'comment')!;

    retype(session, 1, 'SECOND ');
    const after = session.reviewItems();
    expect(after).toEqual(oracle(session));
    expect(after.find((item) => item.kind === 'comment')).toBe(commentItem);
  });

  test('a comment on the dirty paragraph is kept, at the offsets its markers hold', () => {
    const body =
      `<w:p>${cStart('c1')}${run('first ')}${ins('1', run('tracked'))}${cEnd('c1')}</w:p>` +
      `<w:p>${run('second')}</w:p>`;
    const comments = `<w:comment w:id="c1" w:author="QA" w:date="D"><w:p>${run('note')}</w:p></w:comment>`;
    const session = open(docx(body, comments));
    session.reviewItems();
    const commentBefore = session.reviewItems().find((item) => item.kind === 'comment')!;
    const derivedBefore = derivations;

    // The same length: the comment's ends do not move, so its card is the same object.
    retype(session, 0, 'FIRST ');
    const after = session.reviewItems();
    expect(after).toEqual(oracle(session));
    expect(after.find((item) => item.kind === 'comment')).toBe(commentBefore);
    expect(derivations).toBe(derivedBefore);
  });

  test('a cross-paragraph revision falls back instead of patching', () => {
    const body =
      `<w:p>${run('start ')}${ins('1', run('span'))}</w:p>` +
      `<w:p>${ins('1', run(' tail'))}${run(' end')}</w:p>`;
    const session = open(docx(body));
    const before = session.reviewItems();
    const revisionBefore = before.find((item): item is ReviewRevisionItem => isRevision(item))!;
    expect(revisionBefore.ranges).toHaveLength(2);
    const derivedBefore = derivations;

    retype(session, 0, 'START ');
    const after = session.reviewItems();
    expect(after).toEqual(oracle(session));
    expect(derivations).toBe(derivedBefore + 1);
  });

  test('header furniture change between cache and body edit forces full derivation', () => {
    const header = `<w:p>${run('Confidential ')}${ins('7', run('draft'))}</w:p>`;
    const session = open(docx(TWO_PARAGRAPH_TRACKED, undefined, header));
    const cached = session.reviewItems();
    const headerBefore = cached.find(
      (item): item is ReviewRevisionItem => isRevision(item) && item.text === 'draft'
    )!;
    expect(headerBefore).toBeDefined();
    const derivedBefore = derivations;

    const headerParagraphId = session.paragraphIdsIn({ kind: 'headerFooter', rId: 'rIdH' })[0]!;
    const headerEdit = session.applyTreeOps(
      [
        {
          op: 'insertText',
          paragraphId: headerParagraphId,
          offset: 'Confidential draft'.length,
          text: ' v2',
          revision: { author: 'Margaret Hamilton', date: '2026-03-04T05:06:07Z' },
        },
      ],
      undefined,
      undefined,
      { kind: 'headerFooter', rId: 'rIdH' }
    );
    expect(headerEdit.committed).toBe(true);

    const bodyParagraphId = session.paragraphIds()[0]!;
    const bodyEdit = session.applyTreeOps([
      {
        op: 'insertText',
        paragraphId: bodyParagraphId,
        offset: 11,
        text: '!',
        revision: { author: 'Ada', date: '2026-01-01T00:00:00Z' },
      },
    ]);
    expect(bodyEdit.committed).toBe(true);

    const after = session.reviewItems();
    expect(after).toEqual(oracle(session));
    expect(derivations).toBe(derivedBefore + 1);
    expect(
      after.some(
        (item) =>
          isRevision(item) && item.author === 'Margaret Hamilton' && item.text?.includes('v2')
      )
    ).toBe(true);
  });

  test('a list toggle that writes its list definition patches the queue', () => {
    const body = TWO_PARAGRAPH_TRACKED + `<w:p>${run('plain item')}</w:p>`;
    const session = open(docx(body, undefined, undefined, BULLET_NUMBERING));
    const before = session.reviewItems();
    expect(before).toHaveLength(2);

    const numId = session.ensureListDefinition('bullet');
    expect(numId).not.toBeNull();
    const edit = session.applyTreeOps([
      { op: 'setListNumbering', paragraphId: session.paragraphIds()[2]!, numId },
    ]);
    expect(edit.committed).toBe(true);

    const after = session.reviewItems();
    expect(after).toEqual(oracle(session));
    // Patched, not derived again: every card keeps its identity.
    expect(after[0]).toBe(before[0]);
    expect(after[1]).toBe(before[1]);
  });

  test('a tracked list toggle falls back and still matches the oracle', () => {
    const body = TWO_PARAGRAPH_TRACKED + `<w:p>${run('plain item')}</w:p>`;
    const session = open(docx(body, undefined, undefined, BULLET_NUMBERING));
    const before = session.reviewItems();
    const derivedBefore = derivations;

    const numId = session.ensureListDefinition('bullet');
    session.applyTreeOps([
      {
        op: 'setListNumbering',
        paragraphId: session.paragraphIds()[2]!,
        numId,
        revision: { author: 'Ada', date: '2026-01-01T00:00:00Z' },
      },
    ]);

    const after = session.reviewItems();
    expect(after).toEqual(oracle(session));
    expect(after.length).toBeGreaterThan(before.length);
    expect(derivations).toBe(derivedBefore + 1);
  });

  test('a list toggle in a table cell falls back and still matches the oracle', () => {
    const body =
      TWO_PARAGRAPH_TRACKED +
      `<w:tbl><w:tblPr/><w:tr><w:tc><w:p>${run('cell item')}</w:p></w:tc></w:tr></w:tbl>`;
    const session = open(docx(body, undefined, undefined, BULLET_NUMBERING));
    session.reviewItems();
    const derivedBefore = derivations;

    const numId = session.ensureListDefinition('bullet');
    session.applyTreeOps([
      { op: 'setListNumbering', paragraphId: session.paragraphIds()[2]!, numId },
    ]);

    const after = session.reviewItems();
    expect(after).toEqual(oracle(session));
    expect(derivations).toBe(derivedBefore + 1);
  });

  test('a header change beside a list toggle forces full derivation', () => {
    const header = `<w:p>${run('Confidential ')}${ins('7', run('draft'))}</w:p>`;
    const body = TWO_PARAGRAPH_TRACKED + `<w:p>${run('plain item')}</w:p>`;
    const session = open(docx(body, undefined, header, BULLET_NUMBERING));
    session.reviewItems();
    const derivedBefore = derivations;

    const headerParagraphId = session.paragraphIdsIn({ kind: 'headerFooter', rId: 'rIdH' })[0]!;
    session.applyTreeOps(
      [
        {
          op: 'insertText',
          paragraphId: headerParagraphId,
          offset: 'Confidential draft'.length,
          text: ' v2',
          revision: { author: 'Margaret Hamilton', date: '2026-03-04T05:06:07Z' },
        },
      ],
      undefined,
      undefined,
      { kind: 'headerFooter', rId: 'rIdH' }
    );
    const numId = session.ensureListDefinition('bullet');
    session.applyTreeOps([
      { op: 'setListNumbering', paragraphId: session.paragraphIds()[2]!, numId },
    ]);

    const after = session.reviewItems();
    expect(after).toEqual(oracle(session));
    expect(after.some((item) => isRevision(item) && item.text?.includes('v2'))).toBe(true);
    expect(derivations).toBe(derivedBefore + 1);
  });

  describe('a split or join that moves no review markup keeps the queue', () => {
    const body =
      TWO_PARAGRAPH_TRACKED + `<w:p>${run('plain words here')}</w:p>` + `<w:p>${run('more')}</w:p>`;
    const split = (session: TreeDocxSession, index: number, offset: number, tracked = false) => {
      const paragraphId = session.paragraphIds()[index]!;
      const revision = { author: 'Ada', date: '2026-01-01T00:00:00Z' };
      return session.applyTreeOps([
        { op: 'splitParagraph', paragraphId, offset },
        ...(tracked
          ? [
              {
                op: 'setParagraphMarkRevision' as const,
                paragraphId,
                kind: 'ins' as const,
                revision,
              },
            ]
          : []),
      ]);
    };

    test('Enter and a join in plain paragraphs keep every card', () => {
      const session = open(docx(body));
      const before = session.reviewItems();
      expect(split(session, 2, 5).committed).toBe(true);
      expect(session.reviewItems()).toBe(before);
      expect(session.reviewItems()).toEqual(oracle(session));
      const ids = session.paragraphIds();
      session.applyTreeOps([{ op: 'joinParagraphs', firstId: ids[3]!, secondId: ids[4]! }]);
      expect(session.reviewItems()).toBe(before);
      expect(session.reviewItems()).toEqual(oracle(session));
      // A later patch reads the paragraph order the carried queue left unread.
      retype(session, 1, 'SECOND ');
      expect(session.reviewItems()).toEqual(oracle(session));
    });

    test('a split inside a tracked paragraph derives the queue again', () => {
      const session = open(docx(body));
      const before = session.reviewItems();
      split(session, 0, 3);
      const after = session.reviewItems();
      expect(after).toEqual(oracle(session));
      expect(after).not.toBe(before);
    });

    test('a tracked split derives the queue again', () => {
      const session = open(docx(body));
      const before = session.reviewItems();
      split(session, 2, 5, true);
      const after = session.reviewItems();
      expect(after).toEqual(oracle(session));
      expect(after).not.toBe(before);
    });

    test('a split where a comment ends derives the queue again', () => {
      const commented =
        TWO_PARAGRAPH_TRACKED + `<w:p>${cStart('c1')}${run('noted words')}${cEnd('c1')}</w:p>`;
      const comments = `<w:comment w:id="c1" w:author="QA" w:date="D"><w:p>${run('note')}</w:p></w:comment>`;
      const session = open(docx(commented, comments));
      const before = session.reviewItems();
      split(session, 2, 3);
      const after = session.reviewItems();
      expect(after).toEqual(oracle(session));
      expect(after).not.toBe(before);
    });
  });

  test('structural edits fall back and still match the oracle', () => {
    const session = open(docx(TWO_PARAGRAPH_TRACKED));
    session.reviewItems();
    const derivedBefore = derivations;

    const paragraphId = session.paragraphIds()[0]!;
    session.applyTreeOps([
      {
        op: 'splitParagraph',
        paragraphId,
        offset: 5,
      },
    ]);

    const after = session.reviewItems();
    expect(after).toEqual(oracle(session));
    expect(derivations).toBe(derivedBefore + 1);
  });
});
