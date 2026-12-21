import { GlobalRegistrator } from '@happy-dom/global-registrator';
if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();

import { expect, spyOn, test } from 'bun:test';
import * as stories from '../../layout/story-roots.ts';
import type { ReviewDisplayMode } from '../../layout/revision-projection.ts';
import { mountPaginatedSurface } from '../paginated-surface.ts';
import {
  completeProgressiveOpen,
  progressiveOpenPending,
  progressiveOpenStepCount,
} from '../surface-progressive-open.ts';
import { docx, paragraph } from './paginated-surface-fixtures.ts';

// ECMA-376 Part 1: a complex field runs from w:fldChar (CT_FldChar, §17.16.18)
// begin to end. Its field codes are w:instrText (CT_Text, §17.16.23) up to
// separate. A w:bookmarkStart (CT_Bookmark, §17.13.6.2) in a paragraph wholly
// inside the field codes has no visible destination. In a long body, or in a
// block-level w:customXml (CT_CustomXmlBlock, §17.5.1.6) in a w:tc (CT_Tc,
// §17.4.65), the jump is refused from layout's own block list. It lays out no
// further page, and the next key goes to the caret that the jump kept.

const COUNT = 8000;
const fldChar = (type: string) => `<w:r><w:fldChar w:fldCharType="${type}"/></w:r>`;
const instr = '<w:r><w:instrText xml:space="preserve"> SEQ Figure </w:instrText></w:r>';
const bookmark = (id: number, name: string, xml: string) =>
  `<w:bookmarkStart w:id="${id}" w:name="${name}"/>${xml}<w:bookmarkEnd w:id="${id}"/>`;

function bytesFor(kind: 'body' | 'cell'): Uint8Array {
  const middle = '<w:p>' + bookmark(1, 'hidden', instr) + '</w:p>';
  const field =
    '<w:p><w:r><w:t>Figure </w:t></w:r>' +
    fldChar('begin') +
    '</w:p>' +
    (kind === 'cell' ? '<w:customXml w:element="caption">' + middle + '</w:customXml>' : middle) +
    '<w:p>' +
    fldChar('separate') +
    '<w:r><w:t>1</w:t></w:r>' +
    fldChar('end') +
    '<w:r><w:t> Caption</w:t></w:r></w:p>';
  const block =
    kind === 'cell'
      ? '<w:tbl><w:tblGrid><w:gridCol w:w="4000"/></w:tblGrid><w:tr><w:tc><w:tcPr/>' +
        field +
        '</w:tc></w:tr></w:tbl>'
      : field;
  return docx(
    paragraph('Start') +
      paragraph('Filler').repeat(COUNT) +
      block +
      '<w:p>' +
      bookmark(2, 'visible', '<w:r><w:t>After</w:t></w:r>') +
      '</w:p>' +
      paragraph('After').repeat(127)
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

for (const kind of ['body', 'cell'] as const) {
  const bytes = bytesFor(kind);
  for (const view of ['original', 'all-markup'] as const) {
    test(`hidden ${kind} target after ${COUNT} paragraphs is refused during opening (${view})`, () => {
      const surface = mount(bytes, view);
      try {
        expect(progressiveOpenPending(surface)).toBe(true);
        const start = surface.state().selection.head;
        const steps = progressiveOpenStepCount();
        const pages = surface.layout().pages.length;
        expect(surface.navigation.goToBookmark('hidden')).toBe(false);
        // No opening step and no further page: the refusal reads block lists only.
        expect(progressiveOpenPending(surface)).toBe(true);
        expect(progressiveOpenStepCount()).toBe(steps);
        expect(surface.layout().pages.length).toBe(pages);
        expect(surface.state().selection.head).toEqual(start);
        // A repeated jump reads the cached block lists. It builds no flow again.
        const flows = spyOn(stories, 'mergedFlowBlocks');
        try {
          expect(surface.navigation.goToBookmark('hidden')).toBe(false);
          expect(flows.mock.calls.length).toBe(0);
        } finally {
          flows.mockRestore();
        }
        expect(progressiveOpenPending(surface)).toBe(true);
        // A visible target after the field still accepts input during opening.
        expect(surface.navigation.goToBookmark('visible')).toBe(true);
        expect(progressiveOpenPending(surface)).toBe(true);
        expect(surface.state().selection.head.paragraphId).not.toBe(start.paragraphId);
        surface.navigation.goToPosition(start);
        expect(surface.navigation.goToBookmark('hidden')).toBe(false);
        surface.type('k');
        expect(progressiveOpenPending(surface)).toBe(true);
        // One complete layout per shape keeps the memory of this file small.
        if (view !== 'original') return;
        completeProgressiveOpen(surface);
        const text = surface.session.storyText({ kind: 'body' });
        if (text === null) throw new Error('Expected the generated body');
        expect(text.startsWith('kStart')).toBe(true);
        // The field instruction stays unchanged.
        expect(text).not.toContain('k SEQ');
        // The complete layout gives the same answer.
        expect(surface.navigation.goToBookmark('hidden')).toBe(false);
        expect(surface.state().selection.head).toEqual({ ...start, offset: 1 });
      } finally {
        surface.destroy();
      }
    });
  }
}
