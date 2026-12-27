// Accepting a tracked deletion that empties a content control keeps every control inside it
// that is locked against removal. `w:lock` `sdtLocked` and `sdtContentLocked` forbid deleting
// the control itself (ECMA-376 Part 1, 17.5.2.23), so the decision's placeholder must not
// replace the content of an outer control that still holds one.

import { expect, test } from 'bun:test';
import { readOoxmlPart, type OoxmlNode, type OoxmlPart } from '../package/ooxml-tree.ts';
import { ADA, apply, paragraphId, part, xml } from './tracked-edit-fixture.ts';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';

/** The first paragraph in the part, at any depth. */
function findParagraph(source: OoxmlPart): string {
  const walk = (node: OoxmlNode): string | undefined => {
    if (node.kind === 'textValue') return undefined;
    if (node.kind === 'paragraph') return node.id;
    for (const child of node.children) {
      const found = walk(child);
      if (found) return found;
    }
    return undefined;
  };
  const found = walk(source.root);
  if (!found) throw new Error('no paragraph');
  return found;
}

const run = (text: string) => `<w:r><w:t xml:space="preserve">${text}</w:t></w:r>`;
const sdt = (inner: string, lock?: string) =>
  `<w:sdt><w:sdtPr>${lock ? `<w:lock w:val="${lock}"/>` : ''}</w:sdtPr>` +
  `<w:sdtContent>${inner}</w:sdtContent></w:sdt>`;
/** "ab" [2,13) "Outer Inner" "cd": an unlocked control that holds a locked one. */
const nested = (lock: string) =>
  `<w:p>${run('ab')}${sdt(run('Outer ') + sdt(run('Inner'), lock))}${run('cd')}</w:p>`;

function strikeAndAccept(body: string, start: number, end: number): string {
  const before = part(body);
  const struck = apply(before, {
    op: 'deleteText',
    paragraphId: paragraphId(before),
    start,
    end,
    revision: ADA,
  });
  const id = /<w:del [^<>]*w:id="(\d+)"/.exec(xml(struck))![1]!;
  return xml(apply(struck, { op: 'acceptRevision', revision: { id, ...ADA } }));
}

test('accepting a strike from inside keeps an sdtLocked control inside the emptied control', () => {
  const accepted = strikeAndAccept(nested('sdtLocked'), 2, 13);
  // Two controls stay: the outer one around the inner one, which shows its placeholder.
  expect(accepted.match(/<w:sdt>/g)).toHaveLength(2);
  expect(accepted).toMatch(
    /<w:sdt><w:sdtPr\/><w:sdtContent><w:sdt><w:sdtPr><w:lock w:val="sdtLocked"\/><w:showingPlcHdr\/><\/w:sdtPr><w:sdtContent><w:r><w:t xml:space="preserve"> {5}<\/w:t><\/w:r><\/w:sdtContent><\/w:sdt><\/w:sdtContent><\/w:sdt>/
  );
  expect(accepted).not.toContain('<w:del');
});

test('accepting a strike from inside keeps a locked control beside other content', () => {
  // Only the outer text is struck; the inner control keeps its own text.
  const accepted = strikeAndAccept(nested('sdtLocked'), 2, 8);
  expect(accepted).toContain('<w:lock w:val="sdtLocked"/>');
  expect(accepted).toContain('<w:t>Inner</w:t>');
  expect(accepted).not.toContain('showingPlcHdr');
});

test('an unlocked control inside an emptied control still goes with the placeholder', () => {
  // Nothing forbids removing the inner control, so the outer one shows its placeholder.
  const accepted = strikeAndAccept(
    `<w:p>${run('ab')}${sdt(run('Outer ') + sdt(run('Inner')))}${run('cd')}</w:p>`,
    2,
    13
  );
  expect(accepted.match(/<w:sdt>/g)).toHaveLength(1);
  expect(accepted).toMatch(/<w:showingPlcHdr\/>.*<w:t xml:space="preserve"> {5}<\/w:t>/);
});

/** The kept locked control, showing the five-space placeholder, inside the outer control. */
const KEPT =
  /<w:sdt><w:sdtPr\/><w:sdtContent><w:sdt><w:sdtPr><w:lock w:val="sdtLocked"\/><w:showingPlcHdr\/><\/w:sdtPr><w:sdtContent><w:r><w:t xml:space="preserve"> {5}<\/w:t><\/w:r><\/w:sdtContent><\/w:sdt><\/w:sdtContent><\/w:sdt>/;

test('rejecting an insertion that empties the control keeps the locked control inside it', () => {
  const inserted =
    `<w:ins w:id="7" w:author="Bo" w:date="2026-01-01T00:00:00Z">` +
    `${run('Outer ')}${sdt(run('Inner'), 'sdtLocked')}</w:ins>`;
  const rejected = xml(
    apply(part(`<w:p>${run('ab')}${sdt(inserted)}${run('cd')}</w:p>`), {
      op: 'rejectRevision',
      revision: { id: '7', author: 'Bo', date: '2026-01-01T00:00:00Z' },
    })
  );
  expect(rejected).toMatch(KEPT);
  expect(rejected).not.toContain('<w:ins');
});

test('accepting a strike in a table cell keeps the locked control', () => {
  const body = `<w:tbl><w:tr><w:tc>${nested('sdtLocked')}</w:tc></w:tr></w:tbl><w:p/>`;
  const before = part(body);
  const struck = apply(before, {
    op: 'deleteText',
    paragraphId: findParagraph(before),
    start: 2,
    end: 13,
    revision: ADA,
  });
  const id = /<w:del [^<>]*w:id="(\d+)"/.exec(xml(struck))![1]!;
  expect(xml(apply(struck, { op: 'acceptRevision', revision: { id, ...ADA } }))).toMatch(KEPT);
});

test('accepting a strike in a header keeps the locked control', () => {
  const read = readOoxmlPart(`<w:hdr xmlns:w="${W}">${nested('sdtLocked')}</w:hdr>`, {
    name: '/word/header1.xml',
    contentType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.header+xml',
  });
  if (!read.ok) throw new Error(read.reason);
  const struck = apply(read.part, {
    op: 'deleteText',
    paragraphId: findParagraph(read.part),
    start: 2,
    end: 13,
    revision: ADA,
  });
  const id = /<w:del [^<>]*w:id="(\d+)"/.exec(xml(struck))![1]!;
  expect(xml(apply(struck, { op: 'acceptRevision', revision: { id, ...ADA } }))).toMatch(KEPT);
});

test('an untracked deletion that empties the control keeps the locked control with its prompt', () => {
  // The same lock binds a direct edit: the inner control stays and shows its prompt, so the
  // caret can still reach it.
  const before = part(nested('sdtLocked'));
  const deleted = xml(
    apply(before, { op: 'deleteText', paragraphId: paragraphId(before), start: 2, end: 13 })
  );
  expect(deleted).toMatch(KEPT);
});

test('accepting a strike beside an empty locked control gives the locked control the placeholder', () => {
  // The locked control is empty in the source and the deletion does not reach it, so only the
  // outer text goes. The locked control, not the outer one, shows the placeholder.
  const body = `<w:p>${run('ab')}${sdt(run('Outer') + sdt('', 'sdtLocked'))}${run('cd')}</w:p>`;
  const accepted = strikeAndAccept(body, 2, 7);
  expect(accepted).toMatch(KEPT);
  // A direct deletion of the same text gives the same shape.
  const before = part(body);
  const deleted = xml(
    apply(before, { op: 'deleteText', paragraphId: paragraphId(before), start: 2, end: 7 })
  );
  expect(deleted).toMatch(KEPT);
});
