import { GlobalRegistrator } from '@happy-dom/global-registrator';
if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();

import { expect, test } from 'bun:test';
import type { OoxmlNode } from '@docx-editor.dev/core/store';
import type { ReviewDisplayMode } from '../../layout/revision-projection.ts';
import { mountPaginatedSurface } from '../paginated-surface.ts';
import { completeProgressiveOpen, progressiveOpenPending } from '../surface-progressive-open.ts';
import { docx, paragraph } from './paginated-surface-fixtures.ts';

// ECMA-376 Part 1: a complex field runs from w:fldChar (CT_FldChar, §17.16.18)
// begin to end. Its field codes are w:instrText (CT_Text, §17.16.23) up to
// separate. A SEQ field (§17.16.5.56) shows only its result. A paragraph whose
// start and end are inside the field codes shows nothing. A w:bookmarkStart
// (CT_Bookmark, §17.13.6.2) there has no visible destination. A jump during
// opening must give the same answer as a jump after layout, and the next key
// must never change the hidden instruction.

const begin = '<w:r><w:fldChar w:fldCharType="begin"/></w:r>';
const separate = '<w:r><w:fldChar w:fldCharType="separate"/></w:r>';
const end = '<w:r><w:fldChar w:fldCharType="end"/></w:r>';
const instr = (text: string) =>
  '<w:r><w:instrText xml:space="preserve">' + text + '</w:instrText></w:r>';
const br = (kind: string) => '<w:r><w:br w:type="' + kind + '"/></w:r>';
const mark = '<w:bookmarkStart w:id="1" w:name="T"/>';
const markEnd = '<w:bookmarkEnd w:id="1"/>';
const text = (value: string) => '<w:r><w:t xml:space="preserve">' + value + '</w:t></w:r>';

// P-1 holds begin, P holds only field codes and the bookmark, and P+1 holds
// separate, the visible result, and end.
const result = separate + text('1') + end + text(' Caption');
const cases: readonly (readonly [string, string, string, string])[] = [
  ['instruction', text('Figure ') + begin, mark + instr(' SEQ Figure ') + markEnd, result],
  [
    'instruction and page break',
    text('Figure ') + begin,
    mark + br('page') + instr(' SEQ Figure ') + markEnd,
    result,
  ],
  [
    'instruction and column break',
    text('Figure ') + begin,
    mark + instr(' SEQ Figure ') + br('column') + markEnd,
    result,
  ],
  [
    'split instruction',
    text('Figure ') + begin + instr(' SEQ '),
    mark + instr('Figure ') + markEnd,
    result,
  ],
  ['bookmark only', text('Figure ') + begin + instr(' SEQ Figure '), mark + markEnd, result],
  [
    'bookmark and break',
    text('Figure ') + begin + instr(' SEQ Figure '),
    mark + br('page') + markEnd,
    result,
  ],
  // The paragraph that holds begin and the paragraph where the field codes
  // end lay out as one line.
  ['field start', mark + text('Figure ') + markEnd + begin, instr(' SEQ Figure '), result],
  [
    'field code end',
    text('Figure ') + begin,
    instr(' SEQ '),
    mark + instr('Figure ') + markEnd + result,
  ],
];

function body(before: number, [, previous, target, next]: (typeof cases)[number]) {
  return (
    paragraph('before').repeat(before) +
    '<w:p>' +
    previous +
    '</w:p><w:p>' +
    target +
    '</w:p><w:p>' +
    next +
    '</w:p>' +
    paragraph('after').repeat(70)
  );
}

function instructions(node: OoxmlNode): string {
  if (node.kind === 'textValue') return '';
  if (node.kind === 'instrText')
    return node.children.map((child) => (child.kind === 'textValue' ? child.value : '')).join('');
  return node.children.map(instructions).join('');
}

function jump(
  bytes: Uint8Array,
  early: boolean,
  revisionDisplayMode: ReviewDisplayMode = 'all-markup'
) {
  const scroller = document.createElement('div');
  scroller.className = 'docx-editor__scroll-container';
  const mounted = mountPaginatedSurface(
    scroller.appendChild(document.createElement('div')),
    bytes,
    {
      progressiveOpen: true,
      revisionDisplayMode,
    } as Parameters<typeof mountPaginatedSurface>[2]
  );
  if (!mounted.ok) throw new Error(mounted.reason);
  const surface = mounted.surface;
  try {
    if (!early) completeProgressiveOpen(surface);
    expect(progressiveOpenPending(surface)).toBe(early);
    const codes = instructions(surface.session.part().root);
    const moved = surface.navigation.goToBookmark('T');
    const pending = progressiveOpenPending(surface);
    const head = surface.state().selection.head;
    surface.type('Z');
    completeProgressiveOpen(surface);
    // The instruction text stays the same in both routes.
    expect(instructions(surface.session.part().root)).toBe(codes);
    return { moved, pending, head, text: surface.session.storyText({ kind: 'body' }) };
  } finally {
    surface.destroy();
  }
}

for (const entry of cases) {
  for (const before of [3, 67]) {
    test(`bookmark in field codes (${entry[0]}) after ${before} paragraphs`, () => {
      const bytes = docx(body(before, entry));
      const late = jump(bytes, false);
      // A joined line is a destination. A paragraph inside field codes is not.
      expect(late.moved).toBe(entry[0].startsWith('field '));
      const early = jump(bytes, true);
      expect({ ...early, pending: false }).toEqual(late);
      // Layout's block list proves a paragraph inside field codes. The jump is
      // refused without the remaining pages.
      if (!late.moved) expect(early.pending).toBe(true);
    });
  }
}

// A caption with its whole SEQ field in one paragraph stays a direct
// destination. The jump accepts input without the complete layout.
for (const [label, xml] of [
  ['complex', text('Figure ') + begin + instr(' SEQ Figure ') + separate + text('1') + end],
  [
    'split',
    text('Figure ') + begin + instr(' SEQ ') + instr('Figure ') + separate + text('1') + end,
  ],
  [
    'simple',
    text('Figure ') + '<w:fldSimple w:instr=" SEQ Figure "><w:r><w:t>1</w:t></w:r></w:fldSimple>',
  ],
] as const) {
  test(`${label} caption with a visible result accepts input during opening`, () => {
    const bytes = docx(
      paragraph('before').repeat(67) +
        '<w:p>' +
        mark +
        xml +
        markEnd +
        '</w:p>' +
        paragraph('after').repeat(70)
    );
    const scroller = document.createElement('div');
    scroller.className = 'docx-editor__scroll-container';
    const mounted = mountPaginatedSurface(
      scroller.appendChild(document.createElement('div')),
      bytes,
      { progressiveOpen: true } as Parameters<typeof mountPaginatedSurface>[2]
    );
    if (!mounted.ok) throw new Error(mounted.reason);
    const surface = mounted.surface;
    try {
      expect(surface.navigation.goToBookmark('T')).toBe(true);
      expect(progressiveOpenPending(surface)).toBe(true);
      expect(surface.state().selection.head).toEqual({
        paragraphId: surface.session.paragraphIds()[67]!,
        offset: 0,
      });
      surface.type('Z');
      completeProgressiveOpen(surface);
      expect(surface.session.storyText({ kind: 'body' })).toContain('ZFigure ');
    } finally {
      surface.destroy();
    }
  });
}

// A w:tc (CT_Tc, §17.4.65) holds its own flow of paragraphs.
test('bookmark in field codes in a table cell', () => {
  const cell = (xml: string) => '<w:tc><w:tcPr/>' + xml + '</w:tc>';
  const bytes = docx(
    paragraph('before').repeat(67) +
      '<w:tbl><w:tblGrid><w:gridCol w:w="4000"/></w:tblGrid><w:tr>' +
      cell(
        '<w:p>' +
          text('Figure ') +
          begin +
          '</w:p><w:p>' +
          mark +
          instr(' SEQ Figure ') +
          markEnd +
          '</w:p><w:p>' +
          result +
          '</w:p>'
      ) +
      '</w:tr></w:tbl>' +
      paragraph('after').repeat(70)
  );
  const late = jump(bytes, false);
  expect(late.moved).toBe(false);
  const early = jump(bytes, true);
  expect({ ...early, pending: false }).toEqual(late);
  // The cell's own block list proves the refusal without the remaining pages.
  expect(early.pending).toBe(true);
});

// A closed field before the target, or a result that spans paragraphs, does
// not hide the target. Such a jump needs no complete layout.
for (const [label, previous, next] of [
  [
    'after a closed split field',
    '<w:p>' +
      text('Figure ') +
      begin +
      '</w:p><w:p>' +
      instr(' SEQ Figure ') +
      '</w:p><w:p>' +
      result +
      '</w:p>',
    '',
  ],
  [
    'inside a field result',
    '<w:p>' + begin + instr(' TOC \\o "1-3" ') + separate + text('Entry') + '</w:p>',
    '<w:p>' + end + '</w:p>',
  ],
] as const) {
  test(`ordinary target ${label} accepts input during opening`, () => {
    const bytes = docx(
      paragraph('before').repeat(60) +
        previous +
        paragraph('between').repeat(4) +
        '<w:p>' +
        mark +
        text('Target') +
        markEnd +
        '</w:p>' +
        next +
        paragraph('after').repeat(70)
    );
    const late = jump(bytes, false);
    const early = jump(bytes, true);
    // The jump moves the caret before the remaining pages lay out.
    expect(early.pending).toBe(true);
    expect({ ...early, pending: false }).toEqual(late);
    expect(late.moved).toBe(true);
    // Both routes keep this TOC result (§17.16.5.68) unchanged.
    if (next === '') expect(late.text).toContain('ZTarget');
  });
}

// Layout counts a field character in w:ins or w:del (CT_RunTrackChange,
// §§17.13.5.18, 17.13.5.14) in every review view. A complete tracked field
// before an ordinary target needs no complete layout.
const ins = (xml: string) =>
  '<w:ins w:id="9" w:author="A" w:date="2026-01-01T00:00:00Z">' + xml + '</w:ins>';
const pageField = begin + instr(' PAGE ') + separate + text('1') + end;
for (const [label, field] of [
  ['complete field in w:ins', text('Page ') + ins(pageField)],
  [
    'tracked separate',
    text('Figure ') + begin + instr(' SEQ Figure ') + ins(separate) + text('1') + end,
  ],
  [
    'complete field in an inserted paragraph',
    '<w:pPr><w:rPr><w:ins w:id="8" w:author="A" w:date="2026-01-01T00:00:00Z"/></w:rPr></w:pPr>' +
      ins(text('Page ') + pageField),
  ],
] as const) {
  for (const view of ['all-markup', 'proposed', 'original'] as const) {
    test(`${label} before an ordinary target accepts input during opening (${view})`, () => {
      const bytes = docx(
        '<w:p>' +
          field +
          '</w:p>' +
          paragraph('before').repeat(200) +
          '<w:p>' +
          mark +
          text('Target') +
          markEnd +
          '</w:p>' +
          paragraph('after').repeat(70)
      );
      const late = jump(bytes, false, view);
      const early = jump(bytes, true, view);
      expect(early.pending).toBe(true);
      expect({ ...early, pending: false }).toEqual(late);
      expect(late.moved).toBe(true);
    });
  }
}

// A view leaves out a paragraph whose mark w:ins (CT_TrackChange, §17.13.5.20)
// inserted when nothing visible is left in it. Original leaves out its tracked
// separate too, so the field codes run on to the target and hide it.
test('a field character in a paragraph that a view leaves out gives the exact answer', () => {
  const insertedMark =
    '<w:pPr><w:rPr><w:ins w:id="8" w:author="A" w:date="2026-01-01T00:00:00Z"/></w:rPr></w:pPr>';
  const bytes = docx(
    paragraph('before').repeat(67) +
      '<w:p>' +
      text('Figure ') +
      begin +
      instr(' SEQ Figure ') +
      '</w:p><w:p>' +
      insertedMark +
      ins(separate) +
      '</w:p><w:tbl><w:tblGrid><w:gridCol w:w="4000"/></w:tblGrid><w:tr><w:tc><w:p>' +
      text('cell') +
      '</w:p></w:tc></w:tr></w:tbl><w:p>' +
      mark +
      instr(' x ') +
      markEnd +
      '</w:p><w:p>' +
      end +
      text('tail') +
      '</w:p>' +
      paragraph('after').repeat(70)
  );
  for (const view of ['all-markup', 'original'] as const) {
    const late = jump(bytes, false, view);
    expect(late.moved).toBe(view === 'all-markup');
    const early = jump(bytes, true, view);
    expect({ ...early, pending: false }).toEqual(late);
    // The block list of the surface's own view proves the hidden target.
    if (!late.moved) expect(early.pending).toBe(true);
  }
});

// A block-level w:customXml (CT_CustomXmlBlock, §17.5.1.6) in a w:tc is
// transparent, so the paragraph inside it is in the field codes of the cell.
test('bookmark in field codes inside custom XML in a table cell', () => {
  const bytes = docx(
    paragraph('before').repeat(67) +
      '<w:tbl><w:tblGrid><w:gridCol w:w="4000"/></w:tblGrid><w:tr><w:tc><w:tcPr/><w:p>' +
      text('Figure ') +
      begin +
      '</w:p><w:customXml w:element="x"><w:p>' +
      mark +
      instr(' SEQ Figure ') +
      markEnd +
      '</w:p></w:customXml><w:p>' +
      result +
      '</w:p></w:tc></w:tr></w:tbl>' +
      paragraph('after').repeat(70)
  );
  const late = jump(bytes, false);
  expect(late.moved).toBe(false);
  const early = jump(bytes, true);
  expect({ ...early, pending: false }).toEqual(late);
  // The cell's own block list proves the refusal without the remaining pages.
  expect(early.pending).toBe(true);
});

// An unclosed field generates no field (§17.16.18), so layout removes and joins
// nothing for it. Its field codes before an ordinary target need no complete
// layout. A field with an end after the target can hide or join the target, so
// that jump still waits for the complete layout.
const nested = begin + instr(' IF ') + begin + instr(' PAGE ') + separate + text('1') + end;
for (const [label, previous, next, exact] of [
  ['unclosed field codes', begin + instr(' SEQ Figure '), '', false],
  ['unclosed field with separate', begin + instr(' SEQ ') + separate + text('1'), '', false],
  ['unclosed field around a closed nested field', nested, '', false],
  ['field codes that end after the target', begin + instr(' SEQ Figure '), result, true],
  ['nested field codes that end after the target', nested, end, true],
] as const) {
  test(`${label} before a target: the jump matches the complete layout`, () => {
    const bytes = docx(
      paragraph('first') +
        '<w:p>' +
        previous +
        '</w:p>' +
        paragraph('before').repeat(200) +
        '<w:p>' +
        mark +
        text('Target') +
        markEnd +
        '</w:p>' +
        (next ? '<w:p>' + next + '</w:p>' : '') +
        paragraph('after').repeat(70)
    );
    const late = jump(bytes, false);
    const early = jump(bytes, true);
    // A jump that needs no complete layout leaves the opening pending.
    expect(early.pending).toBe(!exact);
    expect({ ...early, pending: false }).toEqual(late);
    if (!exact) expect(late.moved).toBe(true);
  });
}
