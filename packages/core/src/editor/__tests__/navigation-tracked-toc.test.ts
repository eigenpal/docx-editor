import { GlobalRegistrator } from '@happy-dom/global-registrator';
if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();

import { expect, test } from 'bun:test';
import type { ReviewDisplayMode } from '../../layout/revision-projection.ts';
import { mountPaginatedSurface } from '../paginated-surface.ts';
import { completeProgressiveOpen, progressiveOpenPending } from '../surface-progressive-open.ts';
import { docx, paragraph } from './paginated-surface-fixtures.ts';

// ECMA-376 Part 1: a TOC field (§17.16.5.68) is a complex field. Its w:fldChar
// (CT_FldChar, §17.16.18) begin and separate are in the first paragraph, and its
// end is in the last one. Under review, its runs are in w:ins or w:del
// (CT_RunTrackChange, §§17.13.5.18, 17.13.5.14), and its paragraph marks carry
// w:ins or w:del (CT_TrackChange, §§17.13.5.20, 17.13.5.15). A view can leave
// such a paragraph out. A jump during opening reads layout's block list for the
// surface's own view, so it needs no complete layout and gives the same answer.

const fldChar = (type: string) => `<w:r><w:fldChar w:fldCharType="${type}"/></w:r>`;
const tocInstr = '<w:r><w:instrText xml:space="preserve"> TOC \\o "1-3" </w:instrText></w:r>';
const text = (value: string) => `<w:r><w:t xml:space="preserve">${value}</w:t></w:r>`;
let revisionId = 10;
const tracked = (name: string, xml: string) =>
  `<w:${name} w:id="${revisionId++}" w:author="A" w:date="2026-01-01T00:00:00Z">${xml}</w:${name}>`;
const markTracked = (name: string) =>
  `<w:pPr><w:rPr><w:${name} w:id="${revisionId++}" w:author="A" w:date="2026-01-01T00:00:00Z"/></w:rPr></w:pPr>`;
const plain = (xml: string) => xml;

function toc(markName: string | null, wrap: (xml: string) => string): string {
  const entry = (xml: string) =>
    '<w:p>' + (markName ? markTracked(markName) : '') + wrap(xml) + '</w:p>';
  return (
    entry(fldChar('begin') + tocInstr + fldChar('separate') + text('Heading 1')) +
    entry(text('Heading 2')) +
    entry(text('Heading 3') + fldChar('end'))
  );
}

const shapes = [
  ['inserted', toc('ins', (xml) => tracked('ins', xml))],
  [
    'deleted and inserted',
    toc('del', (xml) => tracked('del', xml)) + toc('ins', (xml) => tracked('ins', xml)),
  ],
  ['tracked marks only', toc('ins', plain)],
] as const;

function target(name: string, id: number, value: string): string {
  return (
    `<w:p><w:bookmarkStart w:id="${id}" w:name="${name}"/>` +
    text(value) +
    `<w:bookmarkEnd w:id="${id}"/></w:p>`
  );
}

function bytesFor(tocXml: string): Uint8Array {
  return docx(
    tocXml +
      paragraph('before').repeat(200) +
      target('T', 1, 'Target') +
      paragraph('between').repeat(20) +
      target('U', 2, 'Second') +
      paragraph('after').repeat(70)
  );
}

function mount(bytes: Uint8Array, revisionDisplayMode: ReviewDisplayMode) {
  const scroller = document.createElement('div');
  scroller.className = 'docx-editor__scroll-container';
  const mounted = mountPaginatedSurface(
    scroller.appendChild(document.createElement('div')),
    bytes,
    { progressiveOpen: true, revisionDisplayMode } as Parameters<typeof mountPaginatedSurface>[2]
  );
  if (!mounted.ok) throw new Error(mounted.reason);
  return mounted.surface;
}

type Surface = ReturnType<typeof mount>;

function jumpTo(surface: Surface, name: string) {
  const moved = surface.navigation.goToBookmark(name);
  return { moved, pending: progressiveOpenPending(surface), head: surface.state().selection.head };
}

function typed(surface: Surface): string {
  surface.type('Z');
  completeProgressiveOpen(surface);
  const text = surface.session.storyText({ kind: 'body' });
  if (text === null) throw new Error('Expected the generated body');
  return text;
}

/** The jump after complete layout, the reference answer. */
function late(bytes: Uint8Array, mode: ReviewDisplayMode, name: string) {
  const surface = mount(bytes, mode);
  try {
    completeProgressiveOpen(surface);
    return { ...jumpTo(surface, name), text: typed(surface) };
  } finally {
    surface.destroy();
  }
}

for (const [label, xml] of shapes) {
  for (const mode of ['all-markup', 'proposed', 'original'] as const) {
    test(`${label} TOC: jumps during opening need no complete layout (${mode})`, () => {
      const bytes = bytesFor(xml);
      const first = late(bytes, mode, 'T');
      const second = late(bytes, mode, 'U');
      expect(first.moved).toBe(true);
      expect(first.text).toContain('ZTarget');
      const surface = mount(bytes, mode);
      try {
        expect(progressiveOpenPending(surface)).toBe(true);
        expect(jumpTo(surface, 'T')).toEqual({ moved: true, pending: true, head: first.head });
        // The second jump reads on from the cached cursor.
        expect(jumpTo(surface, 'U')).toEqual({ moved: true, pending: true, head: second.head });
        expect(typed(surface)).toBe(second.text);
      } finally {
        surface.destroy();
      }
    });
  }
}

// A view change during opening uses the cursor of the new view, not the one an
// earlier jump in the old view left.
test('a view change during opening gives the answer of the new view', () => {
  // Original leaves out the inserted paragraph with its separate, so the field
  // codes run on to the target and hide it. All Markup shows both. Plain text
  // in the field codes would keep the paragraphs, so none comes before the end.
  const insertedSeparate =
    '<w:p>' +
    text('Figure ') +
    fldChar('begin') +
    '<w:r><w:instrText xml:space="preserve"> SEQ Figure </w:instrText></w:r></w:p>' +
    '<w:p>' +
    markTracked('ins') +
    tracked('ins', fldChar('separate')) +
    '</w:p><w:tbl><w:tblGrid><w:gridCol w:w="4000"/></w:tblGrid><w:tr><w:tc><w:p>' +
    text('cell') +
    '</w:p></w:tc></w:tr></w:tbl>';
  const bytes = docx(
    paragraph('before').repeat(80) +
      target('U', 2, 'Before') +
      insertedSeparate +
      '<w:p><w:bookmarkStart w:id="1" w:name="T"/>' +
      '<w:r><w:instrText xml:space="preserve"> x </w:instrText></w:r>' +
      '<w:bookmarkEnd w:id="1"/></w:p><w:p>' +
      fldChar('end') +
      text('tail') +
      '</w:p>' +
      paragraph('after').repeat(70)
  );
  const markup = late(bytes, 'all-markup', 'T');
  const original = late(bytes, 'original', 'T');
  expect(markup.moved).toBe(true);
  expect(original.moved).toBe(false);
  const surface = mount(bytes, 'all-markup');
  try {
    const early = jumpTo(surface, 'T');
    expect(early).toEqual({ moved: true, pending: true, head: markup.head });
    surface.setRevisionDisplayMode('original');
    // A jump before the target in the new view still needs no complete layout.
    const before = jumpTo(surface, 'U');
    expect(before.pending).toBe(true);
    // The target is in field codes in Original. Layout's block list for the new
    // view proves it, so the jump is refused without the remaining pages, and the
    // caret stays at U.
    expect(jumpTo(surface, 'T')).toEqual({ moved: false, pending: true, head: before.head });
    expect(typed(surface)).toContain('ZBefore');
  } finally {
    surface.destroy();
  }
});
