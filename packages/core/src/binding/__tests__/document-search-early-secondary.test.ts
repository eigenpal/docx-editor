// The early Find answer in a document with headers, footers and notes.
//
// ECMA-376 Part 1: w:body (CT_Body, §17.2.2) is in the main document part. Each w:hdr and
// w:ftr (CT_HdrFtr, §17.10.4, §17.10.3), referenced by w:headerReference and
// w:footerReference (CT_HdrFtrRef, §17.10.5, §17.10.2), is a separate part. So are w:footnotes
// (CT_Footnotes, §17.11.15) and w:endnotes (CT_Endnotes, §17.11.8). The search reads a w:footnote
// or w:endnote (CT_FtnEdn, §17.11.10, §17.11.2) only while the body holds its
// w:footnoteReference or w:endnoteReference (CT_FtnEdnRef, §17.11.14, §17.11.7).
//
// The early answer reuses the answer of those stories after a text edit of one w:p (CT_P,
// §17.3.1.22) in w:body, without a walk of the body or of the notes. Each case compares it with
// one complete walk over every story, with its sources resolved again from the current package.
import { describe, expect, spyOn, test } from 'bun:test';
import { strToU8, zipSync } from 'fflate';
import { collectNoteReferences } from '@docx-editor.dev/core/store';
import { openTreeSession, type TreeDocxSession } from '../index.ts';
import * as search from '../document-search.ts';
import {
  collectTextMatches,
  SEARCH_MATCH_LIMIT,
  type DocumentSearchOptions,
  type DocumentSearchResult,
} from '../document-search.ts';
import * as frames from '../document-search-frames.ts';
import * as notes from '../../store/package/note-references.ts';
import * as furniture from '../../store/package/hf-references.ts';
import { findTextWithoutWalk, UNCHANGED } from '../session-text-search.ts';
import { holdsNoteReference } from '../secondary-search-reuse.ts';
import { resolveHeaderFooterResolutionBySection } from '../../store/package/hf-references.ts';
import { resolveNotesPart } from '../../store/package/note-references.ts';
import { isNormalNote, resolvableNotesOf } from '../../store/package/note-nodes.ts';
import { bodyStoryRoot, storyParagraphs, storyRootsOf } from '../../store/package/story-blocks.ts';
import { paragraphModelTextOf } from '../../store/store/paragraph-model-text.ts';
import {
  withFieldResultsMode,
  type FieldResultsMode,
} from '../../store/package/field-result-mode.ts';
import type { OoxmlParagraphNode, OoxmlPart } from '../../store/package/ooxml-tree.ts';
import type { StoryScope } from '../../store/store/tree-package-store.ts';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const CT = 'http://schemas.openxmlformats.org/package/2006/content-types';
const REL = 'http://schemas.openxmlformats.org/package/2006/relationships';
const TYPE = 'application/vnd.openxmlformats-officedocument.wordprocessingml';
const HEADER: StoryScope = { kind: 'headerFooter', rId: 'rH' };
const FOOTNOTES: StoryScope = { kind: 'notesPart', noteKind: 'footnote' };

const run = (text: string) => `<w:r><w:t xml:space="preserve">${text}</w:t></w:r>`;
const p = (text: string) => `<w:p>${run(text)}</w:p>`;
// A MERGEFIELD (§17.16.5.35) in w:fldChar (CT_FldChar, §17.16.18). Its saved result is text
// only in the `editable` field-results mode.
const field = (text: string) =>
  `<w:p>${run('key ')}<w:r><w:fldChar w:fldCharType="begin"/></w:r>` +
  '<w:r><w:instrText xml:space="preserve"> MERGEFIELD Name </w:instrText></w:r>' +
  `<w:r><w:fldChar w:fldCharType="separate"/></w:r>${run(text)}` +
  '<w:r><w:fldChar w:fldCharType="end"/></w:r></w:p>';
const cite = (text: string, kind: 'footnote' | 'endnote', id: number) =>
  `<w:p>${run(text)}<w:r><w:${kind}Reference w:id="${id}"/></w:r></w:p>`;
const separators = (tag: string) =>
  `<w:${tag} w:type="separator" w:id="-1"><w:p><w:r><w:separator/></w:r></w:p></w:${tag}>` +
  `<w:${tag} w:type="continuationSeparator" w:id="0"><w:p><w:r><w:continuationSeparator/></w:r></w:p></w:${tag}>`;

type Random = () => number;

function rng(seed: number): Random {
  let state = seed >>> 0 || 1;
  return () => {
    state ^= state << 13;
    state ^= state >>> 17;
    state ^= state << 5;
    return (state >>> 0) / 0x1_0000_0000;
  };
}

const pick = <T>(random: Random, items: readonly T[]): T =>
  items[Math.floor(random() * items.length)]!;

/**
 * A generated body with a header, a footer and both note kinds. Three body paragraphs cite
 * notes. `table` puts a table before them, so their paragraphs are not direct positions.
 */
function fixture(count: number, seed: number, options: { table?: boolean } = {}): Uint8Array {
  const random = rng(seed);
  const words = ['key', 'Key', 'keys', 'other', 'monkey', 'key key', 'text', 'body'];
  const body: string[] = [];
  const cites = new Map([
    [Math.floor(count / 4), cite('ref key ', 'footnote', 1)],
    [Math.floor(count / 2), cite('ref ', 'endnote', 2)],
    [Math.floor((3 * count) / 4), cite('more ', 'footnote', 3)],
  ]);
  for (let index = 0; index < count; index++) {
    if (options.table && index === Math.floor(count / 8))
      body.push(`<w:tbl><w:tr><w:tc>${p('cell key')}</w:tc></w:tr></w:tbl>`);
    const cited = cites.get(index);
    if (cited) body.push(cited);
    else if (random() < 0.05) body.push(field(pick(random, ['Name key', 'Name'])));
    else
      body.push(
        p(Array.from({ length: 1 + Math.floor(random() * 3) }, () => pick(random, words)).join(' '))
      );
  }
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
      `<w:document xmlns:w="${W}" xmlns:r="${R}"><w:body>${body.join('')}${section}</w:body></w:document>`
    ),
    'word/header1.xml': strToU8(`<w:hdr xmlns:w="${W}">${p('key head')}${p('Key key')}</w:hdr>`),
    'word/footer1.xml': strToU8(`<w:ftr xmlns:w="${W}">${p('foot key')}</w:ftr>`),
    'word/footnotes.xml': strToU8(
      `<w:footnotes xmlns:w="${W}">${separators('footnote')}` +
        `<w:footnote w:id="1">${p('note key key')}</w:footnote>` +
        `<w:footnote w:id="3">${p('third KEY')}</w:footnote></w:footnotes>`
    ),
    'word/endnotes.xml': strToU8(
      `<w:endnotes xmlns:w="${W}">${separators('endnote')}` +
        `<w:endnote w:id="2">${p('end key')}</w:endnote></w:endnotes>`
    ),
  });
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
  if (options.stories === 'body') return collectTextMatches(part, query, options);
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
  return storyParagraphs(bodyStoryRoot(session.part())!).filter(
    (node): node is OoxmlParagraphNode => node.kind === 'paragraph'
  );
}

function storyParagraphsOf(session: TreeDocxSession, name: string): OoxmlParagraphNode[] {
  const part = session.currentPackage().parts.get(name) as OoxmlPart;
  return storyRootsOf(part)
    .flatMap((story) => storyParagraphs(story.root))
    .filter((node): node is OoxmlParagraphNode => node.kind === 'paragraph');
}

function noteParagraphs(session: TreeDocxSession): OoxmlParagraphNode[] {
  const part = session.currentPackage().parts.get('/word/footnotes.xml')!;
  return resolvableNotesOf(part.root)
    .filter(isNormalNote)
    .flatMap((note) => storyParagraphs(note))
    .filter((node): node is OoxmlParagraphNode => node.kind === 'paragraph');
}

function insertAt(
  session: TreeDocxSession,
  paragraph: OoxmlParagraphNode,
  random: Random,
  text: string,
  scope?: StoryScope
): void {
  const offset = Math.floor(random() * (paragraphModelTextOf(paragraph).length + 1));
  const result = session.applyTreeOps(
    [{ op: 'insertText', paragraphId: paragraph.id, offset, text }],
    null,
    null,
    scope
  );
  expect(result.committed).toBe(true);
}

function deleteRange(session: TreeDocxSession, paragraphId: string, start: number, end: number) {
  return session.applyTreeOps([{ op: 'deleteText', paragraphId, start, end }]).committed;
}

const QUERIES = ['key', 'Key', 'key key', 'KEY', 'ref', 'note'];
const OPTIONS: readonly DocumentSearchOptions[] = [
  { stories: 'all' },
  { matchCase: true, stories: 'all' },
  { wholeWord: true, stories: 'all' },
  {},
  { stories: 'body' },
];
const LIMITS = [undefined, undefined, undefined, 1, 3, 30, 2000];

const shape = (result: DocumentSearchResult) => [
  result.truncated,
  result.matches.map((match) => `${match.scope?.kind ?? 'body'}:${match.blockId}`),
];

/** Count the reads of the body, the notes and the other stories while `body` runs. */
function reads<T>(body: () => T) {
  const spies = {
    walks: spyOn(frames, 'searchStoryParagraphs'),
    secondary: spyOn(search, 'collectSecondaryTextMatches'),
    stories: spyOn(search, 'secondarySearchStories'),
    references: spyOn(notes, 'collectNoteReferences'),
    sections: spyOn(furniture, 'resolveHeaderFooterResolutionBySection'),
    occurrences: spyOn(search, 'paragraphOccurrences'),
    scans: spyOn(search, 'scanSearchParagraph'),
  };
  try {
    const value = body();
    const counts = Object.fromEntries(
      Object.entries(spies).map(([name, spy]) => [name, spy.mock.calls.length])
    ) as Record<keyof typeof spies, number>;
    return { value, ...counts };
  } finally {
    for (const spy of Object.values(spies)) spy.mockRestore();
  }
}

describe('early Find answers with headers, footers and notes', () => {
  test('generated edits: each early answer equals a complete walk', () => {
    const counts = { answered: 0, unchanged: 0, refused: 0, secondary: 0, editable: 0 };
    const seeds = Number(process.env.FIND_SEEDS ?? 30);
    for (let seed = 1; seed <= seeds; seed++) {
      const random = rng(seed * 7919);
      const size = seed % 10 === 0 ? 1500 : 40 + Math.floor(random() * 160);
      const bytes = fixture(size, seed, { table: seed % 4 === 0 });
      const session = open(bytes);
      const peer = open(bytes);
      const mode: FieldResultsMode = seed % 3 === 0 ? 'editable' : 'atomic';
      const inMode = <T>(read: () => T) => withFieldResultsMode(mode, read);
      let query = pick(random, QUERIES);
      let options: DocumentSearchOptions = pick(random, OPTIONS);
      let previous = inMode(() => session.findText(query, options));
      let operation = 0;
      for (let step = 0; step < 30; step++) {
        if (random() < 0.15) {
          const limit = pick(random, LIMITS);
          query = pick(random, QUERIES);
          options = { ...pick(random, OPTIONS), ...(limit === undefined ? {} : { limit }) };
          previous = inMode(() => session.findText(query, options));
        }
        for (let edits = 1 + Math.floor(random() * 3); edits > 0; edits--) {
          const kind = pick(random, [
            'body',
            'body',
            'body',
            'body',
            'delete',
            'reference',
            'cited',
            'header',
            'note',
            'undo',
            'redo',
            'remote',
          ] as const);
          const body = bodyParagraphs(session);
          if (kind === 'body') {
            insertAt(session, pick(random, body), random, pick(random, ['key ', 'z', ' ', 'K']));
          } else if (kind === 'delete') {
            const target = pick(random, body);
            const length = paragraphModelTextOf(target).length;
            const start = Math.floor(random() * length);
            if (length) deleteRange(session, target.id, start, start + 1);
          } else if (kind === 'reference' || kind === 'cited') {
            const hits = collectNoteReferences(session.part());
            if (!hits.length) continue;
            const hit = pick(random, hits);
            // Delete the reference atom, or type next to it in its paragraph.
            if (kind === 'reference')
              deleteRange(session, hit.paragraphId, hit.atomOffset, hit.atomOffset + 1);
            else
              session.applyTreeOps([
                { op: 'insertText', paragraphId: hit.paragraphId, offset: 0, text: 'key ' },
              ]);
          } else if (kind === 'header') {
            insertAt(
              session,
              pick(random, storyParagraphsOf(session, '/word/header1.xml')),
              random,
              'key ',
              HEADER
            );
          } else if (kind === 'note') {
            // Deleting the last footnote reference deletes the notes.
            const paragraphs = noteParagraphs(session);
            if (paragraphs.length)
              insertAt(session, pick(random, paragraphs), random, 'key ', FOOTNOTES);
          } else if (kind === 'undo') session.undo();
          else if (kind === 'redo') session.redo();
          else {
            const header = storyParagraphsOf(peer, '/word/header1.xml');
            insertAt(peer, pick(random, header), random, 'key ', HEADER);
            session.collaborationPort('doc').applyRemotePackage(peer.currentPackage(), {
              origin: 'remote',
              actorId: 'peer',
              operationId: `op-${seed}-${operation++}`,
            });
          }
          if (random() < 0.4) continue;
          const label = `seed ${seed}, step ${step}, ${kind}, ${JSON.stringify([query, options])}`;
          const early = reads(() =>
            inMode(() => findTextWithoutWalk(session.findText, query, options))
          );
          expect(early.walks, label).toBe(0);
          expect(early.secondary, label).toBe(0);
          expect(early.stories, label).toBe(0);
          expect(early.references, label).toBe(0);
          const fresh = inMode(() => complete(session, query, options));
          if (early.value === UNCHANGED) {
            counts.unchanged += 1;
            expect(shape(fresh), label).toEqual(shape(previous));
          } else if (early.value) {
            counts.answered += 1;
            if (early.value.matches.some((match) => match.scope)) counts.secondary += 1;
            if (mode === 'editable') counts.editable += 1;
            expect(early.value, label).toEqual(fresh);
            expect(
              inMode(() => session.findText(query, options)),
              label
            ).toBe(early.value);
            previous = early.value;
          } else counts.refused += 1;
        }
        const label = `seed ${seed}, step ${step}, complete`;
        const value = inMode(() => session.findText(query, options));
        expect(value, label).toEqual(inMode(() => complete(session, query, options)));
        previous = value;
      }
    }
    expect(counts.answered).toBeGreaterThan(seeds * 3);
    expect(counts.secondary).toBeGreaterThan(seeds / 2);
    expect(counts.editable).toBeGreaterThan(seeds / 3);
    expect(counts.unchanged).toBeGreaterThan(seeds * 3);
    expect(counts.refused).toBeGreaterThan(seeds);
  }, 120_000);

  // Typing bursts in the body only, as in a Find pane that stays open: early checks after each
  // keystroke. As in the editor, the complete refresh follows a burst whose last check kept
  // the count, and sometimes a burst that ended with an early answer.
  test('typing bursts reuse the other stories without a walk', () => {
    let reused = 0;
    for (let seed = 1; seed <= 8; seed++) {
      const random = rng(seed * 104729);
      const session = open(fixture(seed % 4 === 0 ? 2000 : 150, seed));
      const options: DocumentSearchOptions = pick(random, OPTIONS.slice(0, 4));
      const query = pick(random, ['key', 'Key', 'note', 'head']);
      let shown = session.findText(query, options);
      for (let burst = 0; burst < 20; burst++) {
        const target = pick(random, bodyParagraphs(session));
        if (holdsNoteReference(target)) continue;
        let kept = false;
        let refused = false;
        for (let key = 1 + Math.floor(random() * 3); key > 0; key--) {
          const current = bodyParagraphs(session).find((node) => node.id === target.id)!;
          insertAt(session, current, random, pick(random, ['key ', 'z', 'head ', 'note ']));
          const label = `seed ${seed}, burst ${burst}`;
          const early = reads(() => findTextWithoutWalk(session.findText, query, options));
          expect(early, label).toMatchObject({ walks: 0, secondary: 0, references: 0 });
          // A capped answer refuses an edit after its last match: hidden matches can follow.
          if (!early.value && shown.truncated) {
            refused = true;
            break;
          }
          if (!early.value) throw new Error(`${label}: expected an answer`);
          if (early.value === UNCHANGED) {
            kept = true;
            continue;
          }
          kept = false;
          expect(early.value, label).toEqual(complete(session, query, options));
          if (early.value.matches.some((match) => match.scope)) reused++;
          shown = early.value;
        }
        if (kept || refused || random() < 0.5) {
          const capped = shown.truncated;
          const refresh = reads(() => session.findText(query, options));
          expect(refresh.value).toEqual(complete(session, query, options));
          shown = refresh.value;
          // A capped answer can read the body again to refill, as it does without notes.
          if (!capped)
            expect(refresh).toMatchObject({ walks: 0, secondary: 0, references: 0, stories: 0 });
        }
      }
    }
    expect(reused).toBeGreaterThan(50);
  });

  test('a reference, a cited paragraph and a part change refuse the early answer', () => {
    const session = open(fixture(80, 3));
    const options: DocumentSearchOptions = { stories: 'all' };
    const notesOf = (result: DocumentSearchResult) =>
      result.matches.filter((match) => match.scope?.kind === 'note').length;
    const before = session.findText('key', options);
    expect(notesOf(before)).toBe(4);
    const [first] = collectNoteReferences(session.part());
    // The footnote 1 reference: deleting it removes the two matches of its note.
    expect(deleteRange(session, first!.paragraphId, first!.atomOffset, first!.atomOffset + 1)).toBe(
      true
    );
    expect(findTextWithoutWalk(session.findText, 'key', options)).toBeUndefined();
    const after = session.findText('key', options);
    expect(after).toEqual(complete(session, 'key', options));
    expect(notesOf(after)).toBe(2);
    // Typing in a paragraph that holds a reference refuses: the reference can move or go.
    const [cited] = collectNoteReferences(session.part());
    session.applyTreeOps([
      { op: 'insertText', paragraphId: cited!.paragraphId, offset: 0, text: 'key ' },
    ]);
    expect(findTextWithoutWalk(session.findText, 'key', options)).toBeUndefined();
    session.findText('key', options);
    // A header edit and then a body edit: the run of body edits starts after the header edit.
    const header = storyParagraphsOf(session, '/word/header1.xml')[0]!;
    session.applyTreeOps(
      [{ op: 'insertText', paragraphId: header.id, offset: 0, text: 'key ' }],
      null,
      null,
      HEADER
    );
    const plain = bodyParagraphs(session)[1]!;
    session.applyTreeOps([{ op: 'insertText', paragraphId: plain.id, offset: 0, text: 'key ' }]);
    expect(findTextWithoutWalk(session.findText, 'key', options)).toBeUndefined();
    expect(session.findText('key', options)).toEqual(complete(session, 'key', options));
    // The story ordinal, not the child index, locates a paragraph after a table.
    const table = open(fixture(80, 4, { table: true }));
    table.findText('key', options);
    const late = bodyParagraphs(table).at(-1)!;
    table.applyTreeOps([{ op: 'insertText', paragraphId: late.id, offset: 0, text: 'key ' }]);
    expect(findTextWithoutWalk(table.findText, 'key', options)).toEqual(
      complete(table, 'key', options)
    );
  });

  test('the content flags and a bounded walk find a note reference', () => {
    const session = open(fixture(40, 5));
    const ids = new Set(collectNoteReferences(session.part()).map((hit) => hit.paragraphId));
    for (const paragraph of bodyParagraphs(session))
      expect(holdsNoteReference(paragraph)).toBe(ids.has(paragraph.id));
  });

  test('the early budget counts the reused matches of the other stories', () => {
    const session = open(fixture(80, 6));
    const options: DocumentSearchOptions = { stories: 'all' };
    const before = session.findText('key', options);
    const others = before.matches.filter((match) => match.scope).length;
    expect(others).toBeGreaterThan(0);
    const target = bodyParagraphs(session)[2]!;
    session.applyTreeOps([{ op: 'insertText', paragraphId: target.id, offset: 0, text: 'key ' }]);
    const total = before.matches.length + 1;
    const scans = spyOn(search, 'scanSearchParagraph');
    try {
      expect(findTextWithoutWalk(session.findText, 'key', options, total - 1)).toBeUndefined();
      expect(scans, 'binding.search: a refused answer builds no match').not.toBeCalled();
    } finally {
      scans.mockRestore();
    }
    const early = findTextWithoutWalk(session.findText, 'key', options, total);
    if (!early || early === UNCHANGED) throw new Error('expected an early answer');
    expect(early.matches).toHaveLength(total);
    expect(early).toEqual(complete(session, 'key', options));
  });

  // Small and big generated documents: count the reads of an early answer, of the complete
  // refresh after an early check that kept the count, and of Undo and Redo.
  for (const size of [60, 6000]) {
    test(`Find read limits for early answers with notes (${size} paragraphs)`, () => {
      const session = open(fixture(size, 7));
      const options: DocumentSearchOptions = { stories: 'all' };
      const original = session.findText('key', options);
      const target = bodyParagraphs(session)[1]!;
      expect(holdsNoteReference(target)).toBe(false);
      session.applyTreeOps([{ op: 'insertText', paragraphId: target.id, offset: 0, text: 'key ' }]);
      const early = reads(() => findTextWithoutWalk(session.findText, 'key', options));
      if (!early.value || early.value === UNCHANGED) throw new Error('expected an early answer');
      expect(early.value).toEqual(complete(session, 'key', options));
      expect(early).toMatchObject({
        walks: 0,
        secondary: 0,
        stories: 0,
        references: 0,
        sections: 0,
        // binding.search: the edited paragraph is read once, and the update takes that read.
        occurrences: 1,
        scans: 1,
      });
      const shown = early.value;
      // Typing that keeps the count: the early check reads one paragraph, and the complete
      // refresh reads it again with no story walk and no note reference scan.
      for (const text of ['x', 'y']) {
        session.applyTreeOps([{ op: 'insertText', paragraphId: target.id, offset: 0, text }]);
        const check = reads(() => findTextWithoutWalk(session.findText, 'key', options));
        expect(check).toMatchObject({ value: UNCHANGED, walks: 0, references: 0, occurrences: 1 });
      }
      const refresh = reads(() => session.findText('key', options));
      expect(refresh.value).toEqual(complete(session, 'key', options));
      expect(refresh).toMatchObject({
        walks: 0,
        secondary: 0,
        stories: 0,
        references: 0,
        sections: 0,
      });
      // binding.search: the edited paragraph, and in a capped answer the refill evidence after
      // the last match.
      expect(refresh.scans).toBeLessThanOrEqual(size > 1000 ? 3 : 1);
      // Undo and Redo restore shown answers. The restored body roots keep their answers.
      session.undo();
      session.undo();
      const undone = reads(() => session.findText('key', options));
      expect(undone.value).toEqual(complete(session, 'key', options));
      expect(undone).toMatchObject({ walks: 0, secondary: 0, scans: 0 });
      session.undo();
      expect(session.findText('key', options)).toEqual(original);
      session.redo();
      const redone = reads(() => session.findText('key', options));
      expect(redone.value).toEqual(shown);
      expect(redone).toMatchObject({ walks: 0, secondary: 0, scans: 0 });
    });
  }

  test('a capped answer and a changed field-results mode keep separate evidence', () => {
    const session = open(fixture(200, 8));
    const target = bodyParagraphs(session)[1]!;
    for (const limit of [1, 2, SEARCH_MATCH_LIMIT]) {
      for (const mode of ['atomic', 'editable'] as const) {
        const options: DocumentSearchOptions = { stories: 'all', limit };
        withFieldResultsMode(mode, () => session.findText('key', options));
        session.applyTreeOps([
          { op: 'insertText', paragraphId: target.id, offset: 0, text: 'key ' },
        ]);
        const early = withFieldResultsMode(mode, () =>
          findTextWithoutWalk(session.findText, 'key', options)
        );
        const fresh = withFieldResultsMode(mode, () => complete(session, 'key', options));
        if (early && early !== UNCHANGED) expect(early).toEqual(fresh);
        // The other mode has its own answer: it is never the early answer of this mode.
        const other = mode === 'atomic' ? 'editable' : 'atomic';
        expect(withFieldResultsMode(other, () => session.findText('key', options))).toEqual(
          withFieldResultsMode(other, () => complete(session, 'key', options))
        );
      }
    }
  });

  test('a saved copy reopens with the answer of the early refresh', async () => {
    const session = open(fixture(120, 9));
    const options: DocumentSearchOptions = { stories: 'all' };
    session.findText('key', options);
    const target = bodyParagraphs(session)[5]!;
    session.applyTreeOps([{ op: 'insertText', paragraphId: target.id, offset: 0, text: 'key ' }]);
    const early = findTextWithoutWalk(session.findText, 'key', options);
    if (!early || early === UNCHANGED) throw new Error('expected an early answer');
    const reopened = open(await session.save());
    const fresh = reopened.findText('key', options);
    expect(fresh.matches.map((match) => [match.scope?.kind, match.text, match.start])).toEqual(
      early.matches.map((match) => [match.scope?.kind, match.text, match.start])
    );
  });
});
