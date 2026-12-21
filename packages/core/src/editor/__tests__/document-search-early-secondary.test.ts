// The early refresh of an active search in a document with a header, a footer and notes.
//
// ECMA-376 Part 1: the edits change text in w:t (CT_Text, §17.3.3.31) of one w:p (CT_P,
// §17.3.1.22) in w:body (CT_Body, §17.2.2). The w:hdr and w:ftr (CT_HdrFtr, §17.10.4,
// §17.10.3) and the notes (CT_Footnotes, §17.11.15; CT_Endnotes, §17.11.8) are separate
// parts. A note is in the search only while the body holds its w:footnoteReference or
// w:endnoteReference (CT_FtnEdnRef, §17.11.14, §17.11.7).
import { afterEach, describe, expect, spyOn, test } from 'bun:test';
import { strToU8, zipSync } from 'fflate';
import { collectNoteReferences } from '@docx-editor.dev/core/store';
import * as frames from '../../binding/document-search-frames.ts';
import * as search from '../../binding/document-search.ts';
import * as notes from '../../store/package/note-references.ts';
import { resolveHeaderFooterResolutionBySection } from '../../store/package/hf-references.ts';
import { mountAnchorEditor } from './scroll-to-anchor-fixture.ts';
import { createDocumentSearch, SEARCH_DEBOUNCE_MS } from '../document-search.ts';
import type { Editor } from '../../contracts/editor.ts';

const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const cleanup of cleanups.splice(0).reverse()) cleanup();
});

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const CT = 'http://schemas.openxmlformats.org/package/2006/content-types';
const REL = 'http://schemas.openxmlformats.org/package/2006/relationships';
const TYPE = 'application/vnd.openxmlformats-officedocument.wordprocessingml';
const EARLY_MS = 20;
const SETTLED_MS = SEARCH_DEBOUNCE_MS + 40;
const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

const run = (text: string) => `<w:r><w:t xml:space="preserve">${text}</w:t></w:r>`;
const p = (text: string) => `<w:p>${run(text)}</w:p>`;
const separators = (tag: string) =>
  `<w:${tag} w:type="separator" w:id="-1"><w:p><w:r><w:separator/></w:r></w:p></w:${tag}>` +
  `<w:${tag} w:type="continuationSeparator" w:id="0"><w:p><w:r><w:continuationSeparator/></w:r></w:p></w:${tag}>`;

/** 600 body paragraphs, 12 with a match. Paragraph 10 cites footnote 1 and paragraph 20 endnote 2. */
function withNotes(): Uint8Array {
  const body = Array.from({ length: 600 }, (_, i) => {
    if (i === 10) return `<w:p>${run('cite ')}<w:r><w:footnoteReference w:id="1"/></w:r></w:p>`;
    if (i === 20) return `<w:p>${run('end ')}<w:r><w:endnoteReference w:id="2"/></w:r></w:p>`;
    return p(i % 50 ? `other ${i}` : 'key text');
  }).join('');
  const section =
    '<w:sectPr><w:headerReference w:type="default" r:id="rH"/>' +
    '<w:footerReference w:type="default" r:id="rF"/></w:sectPr>';
  return zipSync({
    '[Content_Types].xml': strToU8(
      `<Types xmlns="${CT}"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>` +
        `<Override PartName="/word/document.xml" ContentType="${TYPE}.document.main+xml"/>` +
        `<Override PartName="/word/header1.xml" ContentType="${TYPE}.header+xml"/>` +
        `<Override PartName="/word/footer1.xml" ContentType="${TYPE}.footer+xml"/>` +
        `<Override PartName="/word/footnotes.xml" ContentType="${TYPE}.footnotes+xml"/>` +
        `<Override PartName="/word/endnotes.xml" ContentType="${TYPE}.endnotes+xml"/></Types>`
    ),
    '_rels/.rels': strToU8(
      `<Relationships xmlns="${REL}"><Relationship Id="rId1" Type="${R}/officeDocument" Target="word/document.xml"/></Relationships>`
    ),
    'word/_rels/document.xml.rels': strToU8(
      `<Relationships xmlns="${REL}">` +
        `<Relationship Id="rH" Type="${R}/header" Target="header1.xml"/>` +
        `<Relationship Id="rF" Type="${R}/footer" Target="footer1.xml"/>` +
        `<Relationship Id="rFn" Type="${R}/footnotes" Target="footnotes.xml"/>` +
        `<Relationship Id="rEn" Type="${R}/endnotes" Target="endnotes.xml"/></Relationships>`
    ),
    'word/document.xml': strToU8(
      `<w:document xmlns:w="${W}" xmlns:r="${R}"><w:body>${body}${section}</w:body></w:document>`
    ),
    'word/header1.xml': strToU8(`<w:hdr xmlns:w="${W}">${p('key head')}</w:hdr>`),
    'word/footer1.xml': strToU8(`<w:ftr xmlns:w="${W}">${p('foot key')}</w:ftr>`),
    'word/footnotes.xml': strToU8(
      `<w:footnotes xmlns:w="${W}">${separators('footnote')}` +
        `<w:footnote w:id="1">${p('note key')}</w:footnote></w:footnotes>`
    ),
    'word/endnotes.xml': strToU8(
      `<w:endnotes xmlns:w="${W}">${separators('endnote')}` +
        `<w:endnote w:id="2">${p('end key')}</w:endnote></w:endnotes>`
    ),
  });
}

function mount() {
  const mounted = mountAnchorEditor(withNotes());
  cleanups.push(mounted.destroy);
  const { editor } = mounted;
  const session = editor.surface!.session;
  const ids = () => session.paragraphIds();
  const select = (index: number, start: number, end = start) => {
    const paragraphId = ids()[index]!;
    editor.exec({
      type: 'setSelection',
      range: { anchor: { paragraphId, offset: start }, head: { paragraphId, offset: end } },
    });
  };
  const type = (index: number, text: string, offset = 0) => {
    select(index, offset);
    expect(editor.exec({ type: 'insertText', text }).ok).toBe(true);
  };
  const remove = (index: number, start: number, end: number) => {
    select(index, start, end);
    expect(editor.exec({ type: 'deleteText' }).ok).toBe(true);
  };
  // One complete walk over every story, with its sources resolved from the current package.
  const fresh = (query: string) => {
    const pkg = session.currentPackage();
    const part = session.part();
    const referencedNoteIds = { footnote: new Set<number>(), endnote: new Set<number>() };
    for (const hit of collectNoteReferences(part)) referencedNoteIds[hit.noteKind].add(hit.noteId);
    return search
      .collectTextMatches(
        part,
        query,
        {},
        {
          headerFooterBySection: resolveHeaderFooterResolutionBySection(pkg),
          footnotes: notes.resolveNotesPart(pkg, 'footnote'),
          endnotes: notes.resolveNotesPart(pkg, 'endnote'),
          referencedNoteIds,
        }
      )
      .matches.map((match) => [match.scope?.kind ?? 'body', match.blockId, match.start]);
  };
  return { editor, type, remove, fresh };
}

const addresses = (editor: Editor) =>
  createDocumentSearch(editor)
    .getState()
    .matches.map((match) => [match.scope?.kind ?? 'body', match.blockId, match.start]);

function readSpies() {
  // Layout reads the note references for each layout. Count only the reads of Find.
  const collect = notes.collectNoteReferences;
  let references = 0;
  const scan = spyOn(notes, 'collectNoteReferences').mockImplementation((...args) => {
    if (new Error().stack?.includes('session-text-search')) references++;
    return collect(...args);
  });
  const spies = {
    walks: spyOn(frames, 'searchStoryParagraphs'),
    secondary: spyOn(search, 'collectSecondaryTextMatches'),
    stories: spyOn(search, 'secondarySearchStories'),
  };
  return {
    counts: () => ({
      walks: spies.walks.mock.calls.length,
      secondary: spies.secondary.mock.calls.length,
      stories: spies.stories.mock.calls.length,
      references,
    }),
    clear: () => {
      for (const spy of Object.values(spies)) spy.mockClear();
      references = 0;
    },
    restore: () => {
      for (const spy of Object.values(spies)) spy.mockRestore();
      scan.mockRestore();
    },
  };
}

const NONE = { walks: 0, secondary: 0, stories: 0, references: 0 };

describe('early refresh with a header, a footer and notes', () => {
  test('an added and a removed match show before the debounce, without a walk', async () => {
    const { editor, type, remove, fresh } = mount();
    const search = createDocumentSearch(editor);
    const stop = search.showHighlights('all');
    search.find('key');
    // 12 body matches, then the header, the footer, the footnote and the endnote.
    expect(search.getState().matches).toHaveLength(16);
    const painted = spyOn(editor, 'setHighlights');
    const reads = readSpies();
    let now = 1_000_000;
    const clock = spyOn(performance, 'now').mockImplementation(() => now);
    try {
      type(301, 'key ');
      await wait(EARLY_MS);
      expect(reads.counts(), 'binding.search: an early refresh reads no other story').toEqual(NONE);
      expect(search.getState().matches).toHaveLength(17);
      expect(addresses(editor)).toEqual(fresh('key'));
      expect(painted.mock.calls.at(-1)?.[1]).toBe(search.getState().matches);
      // The complete refresh has nothing new to show.
      const before = search.getState().matches;
      reads.clear();
      await wait(SETTLED_MS);
      expect(search.getState().matches).toBe(before);
      expect(reads.counts()).toEqual(NONE);
      now += 1_000;
      remove(301, 0, 4);
      await wait(EARLY_MS);
      expect(reads.counts()).toEqual(NONE);
      expect(search.getState().matches).toHaveLength(16);
      expect(addresses(editor)).toEqual(fresh('key'));
    } finally {
      clock.mockRestore();
      reads.restore();
      painted.mockRestore();
      stop();
    }
  });

  test('an edit of a cited paragraph waits for the debounce', async () => {
    const { editor, type, remove, fresh } = mount();
    const search = createDocumentSearch(editor);
    search.find('key');
    const before = search.getState().matches;
    type(10, 'key ');
    await wait(EARLY_MS);
    expect(search.getState().matches).toBe(before);
    await wait(SETTLED_MS);
    expect(search.getState().matches).toHaveLength(17);
    expect(addresses(editor)).toEqual(fresh('key'));
    // Deleting the footnote reference, after `key cite `, removes the note match. The
    // complete refresh scans the note references again.
    const reads = readSpies();
    try {
      remove(10, 9, 10);
      await wait(EARLY_MS);
      expect(search.getState().matches).toHaveLength(17);
      await wait(SETTLED_MS);
      expect(reads.counts().references).toBeGreaterThan(0);
    } finally {
      reads.restore();
    }
    expect(search.getState().matches).toHaveLength(16);
    expect(addresses(editor)).toEqual(fresh('key'));
    expect(search.getState().matches.some((match) => match.blockId.includes('footnotes'))).toBe(
      false
    );
    // Undo restores the reference and the note match.
    expect(editor.exec({ type: 'undo' }).ok).toBe(true);
    await wait(SETTLED_MS);
    expect(addresses(editor)).toEqual(fresh('key'));
    expect(search.getState().matches).toHaveLength(17);
  });

  test('Undo and Redo after an early answer follow the document', async () => {
    const { editor, type, fresh } = mount();
    const search = createDocumentSearch(editor);
    search.find('key');
    type(301, 'key ');
    await wait(EARLY_MS);
    expect(search.getState().matches).toHaveLength(17);
    const reads = readSpies();
    try {
      expect(editor.exec({ type: 'undo' }).ok).toBe(true);
      await wait(SETTLED_MS);
      expect(search.getState().matches).toHaveLength(16);
      expect(addresses(editor)).toEqual(fresh('key'));
      expect(editor.exec({ type: 'redo' }).ok).toBe(true);
      await wait(SETTLED_MS);
      expect(search.getState().matches).toHaveLength(17);
      expect(addresses(editor)).toEqual(fresh('key'));
      // binding.search: the stories after the body keep their answer through Undo and Redo.
      expect(reads.counts().secondary).toBe(0);
    } finally {
      reads.restore();
    }
  });

  test('a saved copy reopens with the early answer', async () => {
    const { editor, type } = mount();
    const search = createDocumentSearch(editor);
    search.find('key');
    type(301, 'key ');
    await wait(EARLY_MS);
    const early = search.getState().matches.map((match) => [match.scope?.kind, match.text]);
    const reopened = mountAnchorEditor(new Uint8Array(await editor.save()));
    cleanups.push(reopened.destroy);
    const again = createDocumentSearch(reopened.editor);
    again.find('key');
    expect(again.getState().matches.map((match) => [match.scope?.kind, match.text])).toEqual(early);
  });
});
