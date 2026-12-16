import { expect, test } from 'bun:test';
import { contentControlsIn } from '../package/content-control-nodes.ts';
import {
  collectNoteReferences,
  createNoteReferenceScanBudget,
} from '../package/note-references.ts';
import { findNode, replaceChildren } from '../package/ooxml-edit.ts';
import { readOoxmlPart, WML_NAMESPACE_URI, type OoxmlPart } from '../package/ooxml-tree.ts';
import { carriedFieldDepth } from '../store/cross-paragraph-field.ts';
import { applyTreeOp, type TreeDocOp } from '../store/tree-ops.ts';

function fixture(name = '/word/document.xml') {
  const text = '<w:r><w:t>ABC</w:t></w:r>';
  const inline =
    '<w:sdt><w:sdtPr><w:id w:val="12"/></w:sdtPr><w:sdtContent>' + text + '</w:sdtContent></w:sdt>';
  const xml =
    '<w:document xmlns:w="' +
    WML_NAMESPACE_URI +
    '"><w:body>' +
    '<w:p>' +
    text +
    '</w:p><w:p>' +
    inline +
    '</w:p>' +
    '<w:p><w:r><w:fldChar w:fldCharType="begin"/></w:r></w:p>' +
    '<w:p>' +
    text +
    '</w:p><w:p><w:r><w:fldChar w:fldCharType="end"/></w:r></w:p>' +
    '<w:p>' +
    text +
    '<w:r><w:footnoteReference w:id="2"/></w:r></w:p>' +
    '</w:body></w:document>';
  const result = readOoxmlPart(xml, { name, contentType: 'application/xml' });
  if (!result.ok) throw new Error(result.reason);
  const part = result.part;
  const body = part.root.children[0];
  if (body?.kind !== 'body') throw new Error('Missing body');
  const [plain, control, start, inside, , cited] = body.children;
  if (
    plain?.kind !== 'paragraph' ||
    control?.kind !== 'paragraph' ||
    start?.kind !== 'paragraph' ||
    inside?.kind !== 'paragraph' ||
    cited?.kind !== 'paragraph'
  )
    throw new Error('Missing paragraphs');
  return { part, plain, control, start, inside, cited };
}

const revision = { author: 'Ada', date: '2026-11-03T12:00:00Z' };
function apply(part: OoxmlPart, op: TreeDocOp): OoxmlPart {
  const edited = applyTreeOp(part, op);
  if (!edited.ok) throw new Error(edited.reason);
  return edited.part;
}

test('body splits retain unrelated controls, field depths and exact note scan budgets', () => {
  const { part, plain, inside } = fixture();
  const entries = contentControlsIn(part.root);
  expect(carriedFieldDepth(part, inside.id)).toBe(1);
  expect(collectNoteReferences(part)).toHaveLength(1);
  const hits = collectNoteReferences(part);
  let edited = part;
  for (const offset of [2, 1, 0, 0]) {
    edited = apply(edited, { op: 'splitParagraph', paragraphId: plain.id, offset });
    expect(contentControlsIn(edited.root)).toBe(entries);
    expect(carriedFieldDepth(edited, inside.id)).toBe(1);
    expect(collectNoteReferences(edited)).toBe(hits);
    for (let limit = 0; limit <= 24; limit++) {
      const budget = createNoteReferenceScanBudget(limit);
      const cold = createNoteReferenceScanBudget(limit);
      expect(collectNoteReferences(edited, { budget })).toEqual(
        collectNoteReferences(structuredClone(edited), { budget: cold })
      );
      expect(budget).toEqual(cold);
    }
  }
});

test('a split before a note scans the new reference owner', () => {
  const { part, cited } = fixture();
  const [original] = collectNoteReferences(part);
  const edited = apply(part, { op: 'splitParagraph', paragraphId: cited.id, offset: 1 });
  const hits = collectNoteReferences(edited);
  expect(hits).toEqual(collectNoteReferences(structuredClone(edited)));
  expect(hits[0]!.paragraphId).not.toBe(cited.id);
  expect(hits[0]!.atomOffset).toBe(original!.atomOffset - 1);
});

test('a split within a field keeps the tail inside the field', () => {
  const { part, inside } = fixture();
  expect(carriedFieldDepth(part, inside.id)).toBe(1);
  const edited = apply(part, { op: 'splitParagraph', paragraphId: inside.id, offset: 1 });
  const body = edited.root.children[0];
  if (body?.kind !== 'body') throw new Error('Missing body');
  const tail = body.children[4]!;
  expect(carriedFieldDepth(edited, tail.id)).toBe(1);
  expect(carriedFieldDepth(edited, tail.id)).toBe(
    carriedFieldDepth(structuredClone(edited), tail.id)
  );
});

test('extending and shortening a tracked insertion preserve unrelated controls and references', () => {
  const { part, plain, inside } = fixture();
  const paragraphId = plain.id;
  const entries = contentControlsIn(part.root);
  expect(entries).toHaveLength(1);
  expect(carriedFieldDepth(part, inside.id)).toBe(1);
  const first = apply(part, { op: 'insertText', paragraphId, offset: 1, text: 'x', revision });
  expect(collectNoteReferences(first)).toHaveLength(1);
  const hits = collectNoteReferences(first);
  const more = apply(first, { op: 'insertText', paragraphId, offset: 2, text: 'y', revision });
  const less = apply(more, { op: 'deleteText', paragraphId, start: 2, end: 3, revision });
  for (const edited of [first, more, less]) {
    expect(contentControlsIn(edited.root)).toBe(entries);
    expect(carriedFieldDepth(edited, inside.id)).toBe(1);
    const budget = createNoteReferenceScanBudget(4);
    const cold = createNoteReferenceScanBudget(4);
    collectNoteReferences(edited, { budget });
    collectNoteReferences(structuredClone(edited), { budget: cold });
    expect(budget).toEqual(cold);
    expect(collectNoteReferences(edited)).toBe(hits);
  }
});

test('a tracked insertion before a note changes its position', () => {
  const { part, cited } = fixture();
  const [original] = collectNoteReferences(part);
  const edited = apply(part, {
    op: 'insertText',
    paragraphId: cited.id,
    offset: 1,
    text: 'xyz',
    revision,
  });
  expect(collectNoteReferences(edited)[0]!.atomOffset).toBe(original!.atomOffset + 3);
});

test('replacing a plain paragraph with a control or a control with plain runs refreshes its entry', () => {
  const { part, plain, control } = fixture();
  const entries = contentControlsIn(part.root);
  const copy = replaceChildren(part, plain.id, fixture('/template.xml').control.children);
  if (!copy.ok) throw new Error(JSON.stringify(copy.issues));
  const copied = contentControlsIn(copy.part.root);
  expect(copied).toHaveLength(2);
  expect(copied[1]).toEqual(entries[0]!);
  expect(copied[0]!.node).toBe(findNode(copy.part, copied[0]!.node.id));
  const remove = replaceChildren(copy.part, control.id, plain.children);
  if (!remove.ok) throw new Error('Cannot replace control');
  expect(contentControlsIn(remove.part.root)).toEqual([copied[0]!]);
});
