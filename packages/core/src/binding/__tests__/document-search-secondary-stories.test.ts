// Find reuse for the stories after the body.
//
// ECMA-376 Part 1: w:body (CT_Body, §17.2.2) is in the main document part. Each
// w:hdr and w:ftr (CT_HdrFtr, §17.10.4, §17.10.3) and each notes part (CT_Footnotes,
// §17.11.15; CT_Endnotes, §17.11.8) is a separate part. A body edit leaves those
// parts as they were, but can remove a w:footnoteReference or w:endnoteReference
// (CT_FtnEdnRef, §17.11.14, §17.11.7) and so remove a note from the search.
//
// Each case compares the session's answer with one complete walk over every story,
// with sources resolved again from the current package.

import { describe, expect, spyOn, test } from 'bun:test';
import { strToU8, zipSync } from 'fflate';
import { collectNoteReferences } from '@docx-editor.dev/core/store';
import { openTreeSession, type TreeDocxSession } from '../index.ts';
import * as search from '../document-search.ts';
import { collectTextMatches, type DocumentSearchOptions } from '../document-search.ts';
import * as frames from '../document-search-frames.ts';
import * as incremental from '../incremental-search.ts';
import { resolveHeaderFooterResolutionBySection } from '../../store/package/hf-references.ts';
import { resolveNotesPart } from '../../store/package/note-references.ts';
import { isNormalNote, resolvableNotesOf } from '../../store/package/note-nodes.ts';
import { bodyStoryRoot, storyParagraphs, storyRootsOf } from '../../store/package/story-blocks.ts';
import { paragraphModelTextOf } from '../../store/store/paragraph-model-text.ts';
import type { OoxmlParagraphNode, OoxmlPart } from '../../store/package/ooxml-tree.ts';
import type { StoryScope } from '../../store/store/tree-package-store.ts';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const CT = 'http://schemas.openxmlformats.org/package/2006/content-types';
const REL = 'http://schemas.openxmlformats.org/package/2006/relationships';
const TYPE = 'application/vnd.openxmlformats-officedocument.wordprocessingml';

const p = (text: string) => `<w:p><w:r><w:t xml:space="preserve">${text}</w:t></w:r></w:p>`;
const HEADER: StoryScope = { kind: 'headerFooter', rId: 'rH' };
const FOOTNOTES: StoryScope = { kind: 'notesPart', noteKind: 'footnote' };

/** A generated body with a header, a footer, both note kinds and empty separators. */
function fixture(count: number, seed: number, sparse = false): Uint8Array {
  const random = rng(seed);
  const words = ['key', 'Key', 'keys', 'other', 'monkey', 'key key', 'text'];
  const rare = ['other', 'text', 'more', 'body', 'other text'];
  const body: string[] = [];
  for (let index = 0; index < count; index++) {
    if (index === Math.floor(count / 2)) {
      body.push(
        '<w:p><w:r><w:t xml:space="preserve">ref </w:t></w:r>' +
          '<w:r><w:footnoteReference w:id="1"/></w:r>' +
          '<w:r><w:endnoteReference w:id="2"/></w:r></w:p>'
      );
      continue;
    }
    // A sparse body holds a few matches, so a small limit reaches the other stories.
    const vocabulary = sparse && random() > 0.03 ? rare : words;
    const parts = Array.from({ length: 1 + Math.floor(random() * 3) }, () =>
      pick(random, vocabulary)
    );
    body.push(p(parts.join(' ')));
  }
  const section =
    '<w:sectPr><w:headerReference w:type="default" r:id="rH"/>' +
    '<w:footerReference w:type="default" r:id="rF"/></w:sectPr>';
  const separators = (tag: string) =>
    `<w:${tag} w:type="separator" w:id="-1"><w:p><w:r><w:separator/></w:r></w:p></w:${tag}>` +
    `<w:${tag} w:type="continuationSeparator" w:id="0"><w:p><w:r><w:continuationSeparator/></w:r></w:p></w:${tag}>`;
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
      `<w:document xmlns:w="${W}" xmlns:r="${R}"><w:body>${body.join('')}${section}</w:body></w:document>`
    ),
    'word/header1.xml': strToU8(`<w:hdr xmlns:w="${W}">${p('key head')}${p('Key key')}</w:hdr>`),
    'word/footer1.xml': strToU8(`<w:ftr xmlns:w="${W}">${p('foot key')}</w:ftr>`),
    'word/footnotes.xml': strToU8(
      `<w:footnotes xmlns:w="${W}">${separators('footnote')}` +
        `<w:footnote w:id="1">${p('note key key')}</w:footnote></w:footnotes>`
    ),
    'word/endnotes.xml': strToU8(
      `<w:endnotes xmlns:w="${W}">${separators('endnote')}` +
        `<w:endnote w:id="2">${p('end KEY')}</w:endnote></w:endnotes>`
    ),
  });
}

function rng(seed: number): () => number {
  let state = seed >>> 0 || 1;
  return () => {
    state ^= state << 13;
    state ^= state >>> 17;
    state ^= state << 5;
    return (state >>> 0) / 0x1_0000_0000;
  };
}

function pick<T>(random: () => number, items: readonly T[]): T {
  return items[Math.floor(random() * items.length)]!;
}

function open(bytes: Uint8Array): TreeDocxSession {
  const result = openTreeSession(bytes);
  if (!result.ok) throw new Error(`${result.reason}: ${result.detail ?? ''}`);
  return result.session;
}

/** One walk over every story, with every source read again from the current package. */
function complete(session: TreeDocxSession, query: string, options: DocumentSearchOptions) {
  const pkg = session.currentPackage();
  const part = session.part();
  const referencedNoteIds = { footnote: new Set<number>(), endnote: new Set<number>() };
  for (const hit of collectNoteReferences(part)) referencedNoteIds[hit.noteKind].add(hit.noteId);
  return collectTextMatches(part, query, options, {
    headerFooterBySection: resolveHeaderFooterResolutionBySection(pkg),
    footnotes: resolveNotesPart(pkg, 'footnote'),
    endnotes: resolveNotesPart(pkg, 'endnote'),
    referencedNoteIds,
  });
}

function bodyParagraphs(session: TreeDocxSession): OoxmlParagraphNode[] {
  const root = bodyStoryRoot(session.part());
  if (!root) throw new Error('body missing');
  return storyParagraphs(root).filter(
    (node): node is OoxmlParagraphNode => node.kind === 'paragraph'
  );
}

function storyParagraphsOf(session: TreeDocxSession, name: string): OoxmlParagraphNode[] {
  const part = session.currentPackage().parts.get(name) as OoxmlPart | undefined;
  if (!part) throw new Error(`${name} missing`);
  return storyRootsOf(part)
    .flatMap((story) => storyParagraphs(story.root))
    .filter((node): node is OoxmlParagraphNode => node.kind === 'paragraph');
}

function insertAt(
  session: TreeDocxSession,
  paragraph: OoxmlParagraphNode,
  random: () => number,
  text: string,
  scope?: StoryScope
): void {
  const length = paragraphModelTextOf(paragraph).length;
  const offset = Math.floor(random() * (length + 1));
  const result = session.applyTreeOps(
    [{ op: 'insertText', paragraphId: paragraph.id, offset, text }],
    null,
    null,
    scope
  );
  expect(result.committed).toBe(true);
}

function deleteOne(session: TreeDocxSession, paragraph: OoxmlParagraphNode, random: () => number) {
  const length = paragraphModelTextOf(paragraph).length;
  if (length === 0) return;
  const start = Math.floor(random() * length);
  const result = session.applyTreeOps([
    { op: 'deleteText', paragraphId: paragraph.id, start, end: start + 1 },
  ]);
  expect(result.committed).toBe(true);
}

/** Count story walks, secondary scans and body reuses while `body` runs. */
function reads<T>(body: () => T) {
  const walks = spyOn(frames, 'searchStoryParagraphs');
  const secondary = spyOn(search, 'collectSecondaryTextMatches');
  const updates = spyOn(incremental, 'updateBodySearch');
  try {
    const value = body();
    return {
      value,
      walks: walks.mock.calls.length,
      secondary: secondary.mock.calls.length,
      reused: updates.mock.results.filter((result) => result.value).length,
    };
  } finally {
    walks.mockRestore();
    secondary.mockRestore();
    updates.mockRestore();
  }
}

function expectFrozen(result: search.DocumentSearchResult) {
  expect(Object.isFrozen(result)).toBe(true);
  expect(Object.isFrozen(result.matches)).toBe(true);
  for (const match of result.matches) {
    expect(Object.isFrozen(match)).toBe(true);
    if (match.scope) expect(Object.isFrozen(match.scope)).toBe(true);
  }
}

// The options the Find panel passes in editing mode, with each flag combination.
const PANEL_OPTIONS: readonly DocumentSearchOptions[] = [
  { stories: 'all' },
  { matchCase: true, stories: 'all' },
  { wholeWord: true, stories: 'all' },
  { matchCase: true, wholeWord: true, stories: 'all' },
];

describe('Find after typing in the body of a document with other stories', () => {
  test('a typing burst scans no header, footer or note again', () => {
    for (const seed of [1, 2, 3, 4, 5, 6]) {
      const session = open(fixture(400, seed));
      const random = rng(seed * 7919);
      for (const options of PANEL_OPTIONS) {
        for (const query of ['key', 'Key']) {
          const first = session.findText(query, options);
          expect(first).toEqual(complete(session, query, options));
          expect(first.matches.some((match) => match.scope?.kind === 'headerFooter')).toBe(true);
          for (let refresh = 0; refresh < 4; refresh++) {
            const paragraphs = bodyParagraphs(session);
            const target = pick(random, paragraphs);
            const burst = 1 + Math.floor(random() * 4);
            for (let key = 0; key < burst; key++) {
              const current = bodyParagraphs(session).find((node) => node.id === target.id)!;
              insertAt(session, current, random, pick(random, ['z', ' ', 'key', 'K', 'ey']));
            }
            const observed = reads(() => session.findText(query, options));
            expect(observed.value).toEqual(complete(session, query, options));
            expect(observed).toMatchObject({ walks: 0, secondary: 0, reused: 1 });
            expectFrozen(observed.value);
          }
        }
      }
    }
  });

  test('a body-only document with empty note separators reuses the body answer', () => {
    const session = open(fixture(200, 11));
    const options: DocumentSearchOptions = { stories: 'all' };
    // Remove both references: the notes parts hold only separators for the search.
    const holder = bodyParagraphs(session).find((node) =>
      paragraphModelTextOf(node).startsWith('ref ')
    )!;
    const length = paragraphModelTextOf(holder).length;
    expect(
      session.applyTreeOps([{ op: 'deleteText', paragraphId: holder.id, start: 4, end: length }])
        .committed
    ).toBe(true);
    session.findText('key', options);
    const random = rng(5);
    for (let refresh = 0; refresh < 5; refresh++) {
      insertAt(session, pick(random, bodyParagraphs(session)), random, 'key ');
      const observed = reads(() => session.findText('key', options));
      expect(observed.value).toEqual(complete(session, 'key', options));
      expect(observed.value.matches.some((match) => match.scope?.kind === 'note')).toBe(false);
      expect(observed).toMatchObject({ walks: 0, secondary: 0, reused: 1 });
    }
  });

  test('removing a note reference removes the note matches', () => {
    const session = open(fixture(120, 21));
    const options: DocumentSearchOptions = { stories: 'all' };
    const footnote = (match: search.DocumentSearchMatch) =>
      match.scope?.kind === 'note' && match.scope.id === 'footnote:1';
    const before = session.findText('key', options);
    expect(before.matches.some(footnote)).toBe(true);
    const holder = bodyParagraphs(session).find((node) =>
      paragraphModelTextOf(node).startsWith('ref ')
    )!;
    // The footnote reference is one atom after "ref ".
    expect(
      session.applyTreeOps([{ op: 'deleteText', paragraphId: holder.id, start: 4, end: 5 }])
        .committed
    ).toBe(true);
    const after = reads(() => session.findText('key', options));
    expect(after.value).toEqual(complete(session, 'key', options));
    expect(after.value.matches.some(footnote)).toBe(false);
    // The endnote keeps its reference and its match.
    expect(after.value.matches.some((match) => match.scope?.kind === 'note')).toBe(true);
    expect(after.secondary).toBe(1);
  });
});

describe('generated edits keep Find answers exact', () => {
  test('body, header, note, undo, mixed and remote edits under each limit', () => {
    let reuses = 0;
    let refreshes = 0;
    // Answers that end in another story, complete or cut by the limit.
    let whole = 0;
    let cut = 0;
    const limits = [undefined, 1, 2, 3, 5, 8, 13, 2000];
    for (let seed = 1; seed <= 24; seed++) {
      const random = rng(seed * 104729);
      const bytes = fixture(60 + Math.floor(random() * 120), seed, seed % 2 === 0);
      const session = open(bytes);
      const peer = open(bytes);
      let operation = 0;
      for (let step = 0; step < 30; step++) {
        const limit = pick(random, limits);
        const options: DocumentSearchOptions = {
          ...pick(random, PANEL_OPTIONS),
          ...(limit === undefined ? {} : { limit }),
        };
        const query = pick(random, ['key', 'Key', 'key key', 'KEY']);
        const limited = session.findText(query, options);
        if (limited.matches.some((match) => match.scope) && !limited.truncated) whole++;
        if (limited.matches.some((match) => match.scope) && limited.truncated) cut++;
        const kind = pick(random, [
          'body',
          'body',
          'body',
          'late',
          'delete',
          'header',
          'note',
          'mixed',
          'undo',
          'remote',
        ] as const);
        const body = bodyParagraphs(session);
        if (kind === 'body' || kind === 'late') {
          const target = kind === 'late' ? body.at(-1)! : pick(random, body);
          const burst = 1 + Math.floor(random() * 3);
          for (let key = 0; key < burst; key++) {
            const current = bodyParagraphs(session).find((node) => node.id === target.id)!;
            insertAt(session, current, random, pick(random, ['key', 'z', ' ']));
          }
        } else if (kind === 'delete') {
          deleteOne(session, pick(random, body), random);
        } else if (kind === 'header') {
          const header = storyParagraphsOf(session, '/word/header1.xml');
          insertAt(session, pick(random, header), random, 'key ', HEADER);
        } else if (kind === 'note') {
          const part = session.currentPackage().parts.get('/word/footnotes.xml')!;
          const notes = resolvableNotesOf(part.root)
            .filter(isNormalNote)
            .flatMap((note) => storyParagraphs(note))
            .filter((node): node is OoxmlParagraphNode => node.kind === 'paragraph');
          insertAt(session, pick(random, notes), random, 'key ', FOOTNOTES);
        } else if (kind === 'mixed') {
          insertAt(session, pick(random, body), random, 'key');
          const header = storyParagraphsOf(session, '/word/header1.xml');
          insertAt(session, pick(random, header), random, ' key', HEADER);
        } else if (kind === 'undo') {
          session.undo();
        } else {
          const header = storyParagraphsOf(peer, '/word/header1.xml');
          insertAt(peer, pick(random, header), random, 'key ', HEADER);
          session.collaborationPort('doc').applyRemotePackage(peer.currentPackage(), {
            origin: 'remote',
            actorId: 'peer',
            operationId: `op-${seed}-${operation++}`,
          });
        }
        const observed = reads(() => session.findText(query, options));
        expect(observed.value).toEqual(complete(session, query, options));
        expectFrozen(observed.value);
        refreshes++;
        if (observed.secondary === 0 && observed.reused) reuses++;
      }
    }
    expect(refreshes).toBe(24 * 30);
    // Body edits are most of the generated steps. Most of those must reuse.
    expect(reuses).toBeGreaterThan(refreshes / 5);
    expect(whole).toBeGreaterThan(20);
    expect(cut).toBeGreaterThan(20);
  }, 120_000);
});
