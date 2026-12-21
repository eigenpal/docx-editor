// The Find panel after typing in the body of a document with a header, a footer
// and notes.
//
// ECMA-376 Part 1: each w:hdr and w:ftr (CT_HdrFtr, §17.10.4, §17.10.3) and each
// notes part (CT_Footnotes, §17.11.15) is separate from w:body (CT_Body, §17.2.2).
// A typing burst in one body w:p (CT_P, §17.3.1.22) must not walk those stories
// again, and the panel must show the matches of one complete search.

import { afterEach, describe, expect, spyOn, test } from 'bun:test';
import { strToU8, zipSync } from 'fflate';
import { collectNoteReferences } from '@docx-editor.dev/core/store';
import * as frames from '../../binding/document-search-frames.ts';
import * as search from '../../binding/document-search.ts';
import { collectTextMatches } from '../../binding/document-search.ts';
import { resolveHeaderFooterResolutionBySection } from '../../store/package/hf-references.ts';
import { resolveNotesPart } from '../../store/package/note-references.ts';
import { mountAnchorEditor } from './scroll-to-anchor-fixture.ts';
import { createDocumentSearch, SEARCH_DEBOUNCE_MS } from '../document-search.ts';
import type { TreeDocxSessionView } from '../../binding/tree-session-contract.ts';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const TYPE = 'application/vnd.openxmlformats-officedocument.wordprocessingml';

const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const cleanup of cleanups.splice(0).reverse()) cleanup();
});

const p = (text: string) => `<w:p><w:r><w:t xml:space="preserve">${text}</w:t></w:r></w:p>`;
const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

function fixture(): Uint8Array {
  const body = Array.from({ length: 900 }, (_, i) =>
    i === 450
      ? '<w:p><w:r><w:t xml:space="preserve">cited </w:t></w:r><w:r><w:footnoteReference w:id="1"/></w:r></w:p>'
      : p(i % 40 ? `other ${i}` : 'Key text key')
  );
  const separators =
    '<w:footnote w:type="separator" w:id="-1"><w:p><w:r><w:separator/></w:r></w:p></w:footnote>' +
    '<w:footnote w:type="continuationSeparator" w:id="0"><w:p><w:r><w:continuationSeparator/></w:r></w:p></w:footnote>';
  return zipSync({
    '[Content_Types].xml': strToU8(
      '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
        '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
        `<Override PartName="/word/document.xml" ContentType="${TYPE}.document.main+xml"/>` +
        `<Override PartName="/word/header1.xml" ContentType="${TYPE}.header+xml"/>` +
        `<Override PartName="/word/footer1.xml" ContentType="${TYPE}.footer+xml"/>` +
        `<Override PartName="/word/footnotes.xml" ContentType="${TYPE}.footnotes+xml"/></Types>`
    ),
    '_rels/.rels': strToU8(
      '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
        `<Relationship Id="rId1" Type="${R}/officeDocument" Target="word/document.xml"/></Relationships>`
    ),
    'word/_rels/document.xml.rels': strToU8(
      '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
        `<Relationship Id="rH" Type="${R}/header" Target="header1.xml"/>` +
        `<Relationship Id="rF" Type="${R}/footer" Target="footer1.xml"/>` +
        `<Relationship Id="rN" Type="${R}/footnotes" Target="footnotes.xml"/></Relationships>`
    ),
    'word/document.xml': strToU8(
      `<w:document xmlns:w="${W}" xmlns:r="${R}"><w:body>${body.join('')}` +
        '<w:sectPr><w:headerReference w:type="default" r:id="rH"/>' +
        '<w:footerReference w:type="default" r:id="rF"/></w:sectPr></w:body></w:document>'
    ),
    'word/header1.xml': strToU8(`<w:hdr xmlns:w="${W}">${p('key header Key')}</w:hdr>`),
    'word/footer1.xml': strToU8(`<w:ftr xmlns:w="${W}">${p('footer key')}</w:ftr>`),
    'word/footnotes.xml': strToU8(
      `<w:footnotes xmlns:w="${W}">${separators}<w:footnote w:id="1">${p('a key note')}</w:footnote></w:footnotes>`
    ),
  });
}

/** One complete walk over all stories, with sources read again from the package. */
function complete(
  session: TreeDocxSessionView,
  query: string,
  matchCase: boolean,
  wholeWord: boolean
) {
  const pkg = session.currentPackage();
  const part = session.part();
  const referencedNoteIds = { footnote: new Set<number>(), endnote: new Set<number>() };
  for (const hit of collectNoteReferences(part)) referencedNoteIds[hit.noteKind].add(hit.noteId);
  return collectTextMatches(
    part,
    query,
    { matchCase, wholeWord, stories: 'all' },
    {
      headerFooterBySection: resolveHeaderFooterResolutionBySection(pkg),
      footnotes: resolveNotesPart(pkg, 'footnote'),
      endnotes: resolveNotesPart(pkg, 'endnote'),
      referencedNoteIds,
    }
  ).matches.map((match) => [match.scope ?? null, match.blockId, match.start, match.length]);
}

describe('Find panel with headers, footers and notes', () => {
  test('Find read limits for typing bursts in the body', async () => {
    const mounted = mountAnchorEditor(fixture());
    cleanups.push(mounted.destroy);
    const { editor } = mounted;
    const session = editor.surface!.session;
    const panel = createDocumentSearch(editor);
    panel.find('key');
    const type = (index: number, keys: number) => {
      const caret = { paragraphId: session.paragraphIds()[index]!, offset: 0 };
      editor.exec({ type: 'setSelection', range: { anchor: caret, head: caret } });
      for (let key = 0; key < keys; key++)
        expect(editor.exec({ type: 'insertText', text: 'key ' }).ok).toBe(true);
    };
    const walks = spyOn(frames, 'searchStoryParagraphs');
    const secondary = spyOn(search, 'collectSecondaryTextMatches');
    try {
      const flags: [boolean, boolean][] = [
        [false, false],
        [true, false],
        [false, true],
        [true, true],
      ];
      for (const [matchCase, wholeWord] of flags) {
        panel.setMatchCase(matchCase);
        panel.setWholeWord(wholeWord);
        for (const [index, keys] of [
          [300, 1],
          [300, 3],
          [899, 2],
          [0, 4],
        ] as const) {
          walks.mockClear();
          secondary.mockClear();
          type(index, keys);
          await wait(SEARCH_DEBOUNCE_MS + 30);
          const state = panel.getState();
          const reads = [walks.mock.calls.length, secondary.mock.calls.length];
          expect(state.isPending).toBe(false);
          expect(
            state.matches.map((match) => [
              match.scope ?? null,
              match.blockId,
              match.start,
              match.length,
            ])
          ).toEqual(complete(session, 'key', matchCase, wholeWord));
          expect(state.matches.some((match) => match.scope?.kind === 'headerFooter')).toBe(true);
          expect(state.matches.some((match) => match.scope?.kind === 'note')).toBe(true);
          expect(reads, 'binding.search: a body typing burst must not walk another story').toEqual([
            0, 0,
          ]);
        }
      }
    } finally {
      walks.mockRestore();
      secondary.mockRestore();
    }
  }, 60_000);
});
