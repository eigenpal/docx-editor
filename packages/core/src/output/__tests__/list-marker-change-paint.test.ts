// The two numbers of a list marker that tracked changes move, as paint shows them.
//
// In All Markup a list item after a deleted one (`w:del` on its mark, CT_TrackChange, ECMA-376
// Part 1 §17.13.5.15) shows its Original number struck, then its Proposed number underlined.
// A number from the paragraph's own mark revision takes that revision's author. A number that
// moved only because other paragraphs did has no author: colored by author, it keeps its own
// color, and colored by kind, it takes the kind's color.

import { GlobalRegistrator } from '@happy-dom/global-registrator';
if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();

import { describe, expect, test } from 'bun:test';
import { readOoxmlPart, type OoxmlPart } from '@docx-editor.dev/core/store';
import {
  buildNumberingIndex,
  createFixedMeasurer,
  layoutSemanticDocument,
} from '@docx-editor.dev/core/layout';
import { resolveRevisionMarkup } from '../../contracts/revision-markup.ts';
import { paintSemanticLayout, paintSemanticLayoutWithAuthorSlots } from '../semantic-paint.ts';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const STAMP = 'w:author="Reviewer" w:date="2026-12-16T10:00:00Z"';

function part(xml: string, name: string): OoxmlPart {
  const parsed = readOoxmlPart(xml, { name, contentType: 'app/xml' });
  if (!parsed.ok) throw new Error(parsed.reason);
  return parsed.part;
}

const numberingIndex = buildNumberingIndex(
  part(
    `<w:numbering xmlns:w="${W}"><w:abstractNum w:abstractNumId="0"><w:lvl w:ilvl="0">` +
      '<w:start w:val="1"/><w:numFmt w:val="lowerLetter"/><w:lvlText w:val="%1."/>' +
      '<w:pPr><w:ind w:left="720" w:hanging="360"/></w:pPr></w:lvl></w:abstractNum>' +
      '<w:num w:numId="1"><w:abstractNumId w:val="0"/></w:num></w:numbering>',
    '/word/numbering.xml'
  ).root
);

function list(rtl = false) {
  const pPr = `${rtl ? '<w:bidi/>' : ''}<w:numPr><w:ilvl w:val="0"/><w:numId w:val="1"/></w:numPr>`;
  const body =
    `<w:p><w:pPr>${pPr}<w:rPr><w:del w:id="1" ${STAMP}/></w:rPr></w:pPr>` +
    `<w:del w:id="2" ${STAMP}><w:r><w:delText>Deleted</w:delText></w:r></w:del></w:p>` +
    `<w:p><w:pPr>${pPr}</w:pPr><w:r><w:t>Kept</w:t></w:r></w:p>`;
  return layoutSemanticDocument(
    part(`<w:document xmlns:w="${W}"><w:body>${body}</w:body></w:document>`, '/word/document.xml'),
    1,
    { measurer: createFixedMeasurer(6, 14), numberingIndex }
  );
}

/** A kept item, then a deleted item long enough to run onto a second page. */
function spanning() {
  const pPr = '<w:numPr><w:ilvl w:val="0"/><w:numId w:val="1"/></w:numPr>';
  const long = 'deleted words '.repeat(200);
  const body =
    `<w:p><w:pPr>${pPr}</w:pPr><w:r><w:t>Kept</w:t></w:r></w:p>` +
    `<w:p><w:pPr>${pPr}<w:rPr><w:del w:id="1" ${STAMP}/></w:rPr></w:pPr>` +
    `<w:del w:id="2" ${STAMP}><w:r><w:delText>${long}</w:delText></w:r></w:del></w:p>`;
  return layoutSemanticDocument(
    part(`<w:document xmlns:w="${W}"><w:body>${body}</w:body></w:document>`, '/word/document.xml'),
    1,
    {
      measurer: createFixedMeasurer(6, 14),
      numberingIndex,
      geometry: { width: 400, height: 300, margin: { top: 0, right: 0, bottom: 0, left: 0 } },
    }
  );
}

function markers(root: HTMLElement): HTMLElement[] {
  return [...root.querySelectorAll<HTMLElement>('.docx-list-marker')];
}

function sides(marker: HTMLElement): HTMLElement[] {
  return [...marker.querySelectorAll<HTMLElement>('[data-docx-marker-change]')];
}

describe('a changed list number in paint', () => {
  test('shows the Original number struck and the Proposed number underlined', () => {
    const root = document.createElement('div');
    paintSemanticLayout(root, list(), { scale: 1 });
    const [deleted, kept] = markers(root);
    expect(kept!.textContent).toBe('b.a.');
    const [removed, added] = sides(kept!);
    expect(removed!.dataset.docxMarkerChange).toBe('removed');
    expect(removed!.textContent).toBe('b.');
    expect(removed!.style.textDecorationLine).toBe('line-through');
    expect(removed!.style.color).toBe('currentcolor');
    expect(added!.dataset.docxMarkerChange).toBe('added');
    expect(added!.textContent).toBe('a.');
    expect(added!.style.textDecorationLine).toBe('underline');
    expect(added!.style.color).toBe('currentcolor');
    expect(added!.style.textDecorationStyle).toBe('var(--doc-revision-insertion-decoration-style)');
    // The deleted paragraph's own number takes the author of its mark's deletion.
    const [own] = sides(deleted!);
    expect(sides(deleted!)).toHaveLength(1);
    expect(own!.textContent).toBe('a.');
    expect(own!.style.textDecorationLine).toBe('line-through');
    expect(own!.style.color).toBe('var(--doc-review-author-0)');
    // The numbers are furniture: a review card or a balloon never anchors on them.
    expect(root.querySelectorAll('.docx-list-marker [data-revision-id]')).toHaveLength(0);
  });

  test('a deleted item that spans pages strikes its number in the author color', () => {
    // The marker is on the first page and the mark's revisions belong to the last fragment.
    const laid = spanning();
    expect(laid.pages.length).toBeGreaterThan(1);
    const root = document.createElement('div');
    paintSemanticLayout(root, laid, { scale: 1 });
    const [own] = sides(markers(root)[1]!);
    expect(own!.textContent).toBe('b.');
    expect(own!.style.textDecorationLine).toBe('line-through');
    expect(own!.style.color).toBe('var(--doc-review-author-0)');
  });

  test('colored by kind, a number that only moved takes the kind colors', () => {
    const root = document.createElement('div');
    paintSemanticLayout(root, list(), { scale: 1, revisionStyles: 'kind' });
    const [removed, added] = sides(markers(root)[1]!);
    expect(removed!.style.color).toBe('var(--doc-revision-deletion)');
    expect(added!.style.color).toBe('var(--doc-revision-insertion)');
  });

  test('the editing surface paints each number as an attribute', () => {
    const root = document.createElement('div');
    paintSemanticLayoutWithAuthorSlots(root, list(), { scale: 1 });
    const kept = markers(root)[1]!;
    expect(kept.textContent).toBe('');
    expect(sides(kept).map((side) => side.dataset.docxMarkerText)).toEqual(['b.', 'a.']);
  });

  test('a configured revision mark styles both numbers', () => {
    const revisionMarkup = resolveRevisionMarkup({
      insertions: { mark: 'italic' },
      deletions: { mark: 'bold' },
    });
    const root = document.createElement('div');
    paintSemanticLayout(root, list(), { scale: 1, revisionMarkup });
    const [removed, added] = sides(markers(root)[1]!);
    expect(removed!.style.fontWeight).toBe('bold');
    expect(removed!.style.color).toBe('currentcolor');
    expect(removed!.style.textDecorationLine).not.toBe('line-through');
    expect(added!.style.fontStyle).toBe('italic');
  });

  test('a right-to-left paragraph orders the numbers from the right', () => {
    const root = document.createElement('div');
    paintSemanticLayout(root, list(true), { scale: 1 });
    const kept = markers(root)[1]!;
    const removed = sides(kept)[0]!;
    // The sides stay in logical order, and the host runs right to left.
    expect(removed.dataset.docxMarkerChange).toBe('removed');
    expect(removed.parentElement!.dir).toBe('rtl');
    expect(sides(kept).map((side) => side.dir)).toEqual(['rtl', 'rtl']);
  });
});
