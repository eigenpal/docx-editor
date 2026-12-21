// Differential checks for Find results that survive adjacent body edits.
//
// Each step compares the session's single-query Find with a complete recomputation over
// the current part, and the capped answer with an uncapped one. ECMA-376 Part 1: text in
// w:t (CT_Text, §17.3.3.31) and w:delText (CT_Text, §17.3.3.7) inside w:r (CT_R,
// §17.3.2.25), tracked w:ins (CT_RunTrackChange, §17.13.5.18) and w:del
// (CT_RunTrackChange, §17.13.5.14), hidden runs with w:vanish (CT_OnOff, §17.3.2.41),
// table cells w:tc (CT_Tc, §17.4.65) and block controls w:sdt (CT_SdtBlock, §17.5.2.29).

import { describe, expect, spyOn, test } from 'bun:test';
import { strToU8, zipSync } from 'fflate';
import { openTreeSession, type TreeDocxSession } from '../index.ts';
import { collectTextMatches, SEARCH_MATCH_LIMIT } from '../document-search.ts';
import type { DocumentSearchOptions, DocumentSearchResult } from '../document-search.ts';
import * as incremental from '../incremental-search.ts';
import * as search from '../document-search.ts';
import * as frames from '../document-search-frames.ts';
import { findTextWithoutWalk, UNCHANGED } from '../session-text-search.ts';
import { bodyStoryRoot, storyParagraphs } from '../../store/package/story-blocks.ts';
import {
  withFieldResultsMode,
  type FieldResultsMode,
} from '../../store/package/field-result-mode.ts';
import { paragraphModelTextOf } from '../../store/store/paragraph-model-text.ts';
import type { OoxmlParagraphNode } from '../../store/package/ooxml-tree.ts';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const CT_NS = 'http://schemas.openxmlformats.org/package/2006/content-types';
const REL_NS = 'http://schemas.openxmlformats.org/package/2006/relationships';
const OFFICE_DOC =
  'http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument';

function docx(body: string): Uint8Array {
  return zipSync({
    '[Content_Types].xml': strToU8(
      `<Types xmlns="${CT_NS}">` +
        '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
        '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>' +
        '</Types>'
    ),
    '_rels/.rels': strToU8(
      `<Relationships xmlns="${REL_NS}">` +
        `<Relationship Id="rId1" Type="${OFFICE_DOC}" Target="word/document.xml"/>` +
        '</Relationships>'
    ),
    'word/document.xml': strToU8(
      `<w:document xmlns:w="${W}"><w:body>${body}</w:body></w:document>`
    ),
  });
}

const RELS = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';

/** A body with one default w:hdr part (CT_HdrFtr, §17.10.4). */
function withHeader(body: string): Uint8Array {
  const type = 'application/vnd.openxmlformats-officedocument.wordprocessingml';
  return zipSync({
    '[Content_Types].xml': strToU8(
      `<Types xmlns="${CT_NS}">` +
        '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
        `<Override PartName="/word/document.xml" ContentType="${type}.document.main+xml"/>` +
        `<Override PartName="/word/header1.xml" ContentType="${type}.header+xml"/>` +
        '</Types>'
    ),
    '_rels/.rels': strToU8(
      `<Relationships xmlns="${REL_NS}">` +
        `<Relationship Id="rId1" Type="${OFFICE_DOC}" Target="word/document.xml"/>` +
        '</Relationships>'
    ),
    'word/_rels/document.xml.rels': strToU8(
      `<Relationships xmlns="${REL_NS}">` +
        `<Relationship Id="rH" Type="${RELS}/header" Target="header1.xml"/>` +
        '</Relationships>'
    ),
    'word/document.xml': strToU8(
      `<w:document xmlns:w="${W}" xmlns:r="${RELS}"><w:body>${body}` +
        '<w:sectPr><w:headerReference w:type="default" r:id="rH"/></w:sectPr></w:body></w:document>'
    ),
    'word/header1.xml': strToU8(`<w:hdr xmlns:w="${W}"><w:p>${plain('aa')}</w:p></w:hdr>`),
  });
}

function open(bytes: Uint8Array): TreeDocxSession {
  const result = openTreeSession(bytes);
  if (!result.ok) throw new Error(`${result.reason}: ${result.detail ?? ''}`);
  return result.session;
}

/** Deterministic generator, so a failure names a reproducible seed. */
function random(seed: number) {
  let state = seed >>> 0;
  const next = () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  return {
    int: (max: number) => Math.floor(next() * max),
    pick: <T>(items: readonly T[]) => items[Math.floor(next() * items.length)]!,
    chance: (p: number) => next() < p,
  };
}

type Random = ReturnType<typeof random>;

// Overlapping repeats, case pairs, a surrogate pair, a combining mark and word boundaries.
const PIECES = ['a', 'aa', 'A', 'aA', ' ', 'é', 'É', 'e\u0301', '😀', 'ß', 'b', '-'];
const QUERIES = ['a', 'aa', 'A', 'aaa', 'é', 'É', '😀', 'a a', 'ß', 'aé', 'a '];
const OPTIONS: readonly DocumentSearchOptions[] = [
  {},
  { limit: 1 },
  { limit: 2 },
  { limit: 3, matchCase: true },
  { limit: 5, wholeWord: true },
  { matchCase: true, wholeWord: true },
  { limit: 4, stories: 'body' },
  // Invalid caps fall back to the default; an explicit false flag equals an omitted one.
  { limit: 0, matchCase: false },
  { limit: 2.5, wholeWord: false },
];

const text = (rng: Random) => {
  let out = '';
  for (let index = 1 + rng.int(5); index > 0; index--) out += rng.pick(PIECES);
  return out;
};
const plain = (value: string) => `<w:r><w:t xml:space="preserve">${value}</w:t></w:r>`;
const attribution = 'w:author="Tester" w:date="2026-01-01T00:00:00Z"';

// A complex field (w:fldChar, CT_FldChar, §17.16.18) whose saved result is text only in the
// `editable` mode: MERGEFIELD (§17.16.5.35) shows its saved result.
const complexField = (value: string) =>
  '<w:r><w:fldChar w:fldCharType="begin"/></w:r>' +
  '<w:r><w:instrText xml:space="preserve"> MERGEFIELD Name </w:instrText></w:r>' +
  '<w:r><w:fldChar w:fldCharType="separate"/></w:r>' +
  plain(value) +
  '<w:r><w:fldChar w:fldCharType="end"/></w:r>';

function runs(rng: Random, id: { next: number }, fields = false): string {
  let out = '';
  for (let index = 1 + rng.int(3); index > 0; index--) {
    const value = text(rng);
    const kind = rng.int(fields ? 8 : 7);
    if (kind === 0)
      out += `<w:r><w:rPr><w:vanish/></w:rPr><w:t xml:space="preserve">${value}</w:t></w:r>`;
    else if (kind === 1) out += `<w:ins w:id="${id.next++}" ${attribution}>${plain(value)}</w:ins>`;
    else if (kind === 2)
      out +=
        `<w:del w:id="${id.next++}" ${attribution}>` +
        `<w:r><w:delText xml:space="preserve">${value}</w:delText></w:r></w:del>`;
    // w:fldSimple (CT_SimpleField, §17.16.19) shows its result in both field modes.
    else if (kind === 3) out += `<w:fldSimple w:instr=" DATE ">${plain(value)}</w:fldSimple>`;
    else if (kind === 7) out += complexField(value);
    else out += plain(value);
  }
  return out;
}

/** A body of direct paragraphs with an optional table or block control at a random place. */
function body(rng: Random, fields = false): string {
  const id = { next: 1 };
  const paragraph = () => `<w:p>${runs(rng, id, fields)}</w:p>`;
  const blocks: string[] = [];
  for (let index = 4 + rng.int(6); index > 0; index--) blocks.push(paragraph());
  const container = rng.int(3);
  if (container) {
    const inner =
      container === 1
        ? `<w:tbl><w:tr><w:tc>${paragraph()}${paragraph()}</w:tc><w:tc>${paragraph()}</w:tc></w:tr></w:tbl>`
        : `<w:sdt><w:sdtPr/><w:sdtContent>${paragraph()}${paragraph()}</w:sdtContent></w:sdt>`;
    blocks.splice(rng.int(blocks.length + 1), 0, inner);
  }
  return blocks.join('') + '<w:sectPr/>';
}

function paragraphs(session: TreeDocxSession): OoxmlParagraphNode[] {
  const root = bodyStoryRoot(session.part());
  if (!root) throw new Error('body missing');
  return storyParagraphs(root).filter(
    (node): node is OoxmlParagraphNode => node.kind === 'paragraph'
  );
}

function edit(session: TreeDocxSession, rng: Random): void {
  const choice = rng.int(16);
  if (choice === 0) {
    session.undo();
    return;
  }
  if (choice === 1) {
    session.redo();
    return;
  }
  const all = paragraphs(session);
  const at = rng.int(all.length);
  const target = all[at]!;
  const length = paragraphModelTextOf(target).length;
  const revision = rng.chance(0.3) ? { revision: { author: 'Tester' } } : {};
  // Structural edits change w:body children (CT_Body, §17.2.2) and must take the full path.
  if (choice === 2) {
    session.applyTreeOps([
      { op: 'splitParagraph', paragraphId: target.id, offset: rng.int(length + 1) },
    ]);
    return;
  }
  if (choice === 3 && at + 1 < all.length) {
    session.applyTreeOps([{ op: 'joinParagraphs', firstId: target.id, secondId: all[at + 1]!.id }]);
    return;
  }
  if (choice === 4 && all.length > 2) {
    session.applyTreeOps([{ op: 'deleteBlock', blockId: target.id }]);
    return;
  }
  if (choice === 5 && length > 0) {
    // w:vanish (CT_OnOff, §17.3.2.41) or w:b (§17.3.2.1) on part of one paragraph.
    const start = rng.int(length);
    session.applyTreeOps([
      {
        op: 'setRunProperties',
        paragraphId: target.id,
        start,
        end: start + 1 + rng.int(length - start),
        properties: [{ localName: rng.pick(['vanish', 'b']) }],
        ...revision,
      },
    ]);
    return;
  }
  if (choice < 11 || length === 0) {
    session.applyTreeOps([
      {
        op: 'insertText',
        paragraphId: target.id,
        offset: rng.int(length + 1),
        text: text(rng),
        ...revision,
      },
    ]);
    return;
  }
  const start = rng.int(length);
  session.applyTreeOps([
    {
      op: 'deleteText',
      paragraphId: target.id,
      start,
      end: start + 1 + rng.int(Math.min(4, length - start)),
      ...revision,
    },
  ]);
}

function check(
  session: TreeDocxSession,
  query: string,
  options: DocumentSearchOptions,
  seed: number,
  mode: FieldResultsMode = 'atomic'
) {
  withFieldResultsMode(mode, () => compare(session, query, options, `${seed} (${mode})`));
}

function compare(
  session: TreeDocxSession,
  query: string,
  options: DocumentSearchOptions,
  seed: string
) {
  const label = `seed ${seed}, query ${JSON.stringify(query)}, options ${JSON.stringify(options)}`;
  const answer = session.findText(query, options);
  const part = session.part();
  expect(answer, label).toEqual(collectTextMatches(part, query, options));
  // The cap must keep a prefix of the uncapped answer and report hidden matches honestly.
  const all = collectTextMatches(part, query, { ...options, limit: undefined });
  const cap = options.limit;
  const limit =
    cap !== undefined && Number.isInteger(cap) && cap > 0
      ? Math.min(cap, SEARCH_MATCH_LIMIT)
      : SEARCH_MATCH_LIMIT;
  expect(answer.matches, label).toEqual(all.matches.slice(0, limit));
  if (!all.truncated) expect(answer.truncated, label).toBe(all.matches.length > limit);
}

describe('incremental Find against a complete recomputation', () => {
  test('agrees after random edits, tracked edits, Undo and Redo', () => {
    const update = spyOn(incremental, 'updateBodySearch');
    let reused = 0;
    try {
      for (let seed = 1; seed <= Number(process.env.FIND_SEEDS ?? 60); seed++) {
        const rng = random(seed);
        const session = open(docx(body(rng)));
        let query = rng.pick(QUERIES);
        let options = rng.pick(OPTIONS);
        check(session, query, options, seed);
        for (let step = 0; step < 30; step++) {
          if (rng.chance(0.1)) {
            query = rng.pick(QUERIES);
            options = rng.pick(OPTIONS);
          }
          const calls = update.mock.results.length;
          edit(session, rng);
          // Another query on the same revision can leave a shorter body-position prefix.
          if (rng.chance(0.3)) session.findText(rng.pick(QUERIES), rng.pick(OPTIONS));
          check(session, query, options, seed, rng.chance(0.2) ? 'editable' : 'atomic');
          for (const result of update.mock.results.slice(calls)) {
            if (result.type === 'return' && result.value) reused += 1;
          }
        }
      }
    } finally {
      update.mockRestore();
    }
    // The fixtures must exercise the adjacent-edit path, not only the complete one.
    expect(reused).toBeGreaterThan(100);
  });

  // The early Find refresh asks for an answer only when no story walk is necessary. Each
  // answer it takes must equal the complete one, and a refusal must leave the session as
  // the complete search expects it.
  // Every third seed searches in the `editable` field-results mode, where the saved result
  // of a complex field is text with its own offsets. The edits use the default mode.
  test('answers without a walk only when the answer is complete', () => {
    const walks = spyOn(frames, 'searchStoryParagraphs');
    const counts = { answered: 0, unchanged: 0, refused: 0, editable: 0 };
    const shape = (result: DocumentSearchResult) => [
      result.truncated,
      result.matches.map((match) => match.blockId),
    ];
    try {
      for (let seed = 1; seed <= Number(process.env.FIND_SEEDS ?? 60); seed++) {
        const rng = random(seed);
        const mode: FieldResultsMode = seed % 3 === 0 ? 'editable' : 'atomic';
        const inMode = <T>(run: () => T) => withFieldResultsMode(mode, run);
        const session = open(docx(body(rng, true)));
        let query = rng.pick(QUERIES);
        let options = rng.pick(OPTIONS);
        check(session, query, options, seed, mode);
        let previous = inMode(() => session.findText(query, options));
        for (let step = 0; step < 30; step++) {
          if (rng.chance(0.1)) {
            query = rng.pick(QUERIES);
            options = rng.pick(OPTIONS);
            previous = inMode(() => session.findText(query, options));
          }
          // Several edits can fold into one refresh, with early answers between them.
          for (let edits = 1 + rng.int(3); edits > 0; edits--) {
            edit(session, rng);
            if (!rng.chance(0.6)) continue;
            const label = `seed ${seed}, step ${step}, query ${JSON.stringify(query)}`;
            walks.mockClear();
            const early = inMode(() => findTextWithoutWalk(session.findText, query, options));
            expect(walks, label).toHaveBeenCalledTimes(0);
            const complete = inMode(() => collectTextMatches(session.part(), query, options));
            if (early === UNCHANGED) {
              counts.unchanged += 1;
              // Every match of the last answer stays in its paragraph.
              expect(shape(complete), label).toEqual(shape(previous));
            } else if (early) {
              counts.answered += 1;
              if (mode === 'editable') counts.editable += 1;
              expect(early, label).toEqual(complete);
              // The complete search at the same revision gives the same answer object.
              expect(
                inMode(() => session.findText(query, options)),
                label
              ).toBe(early);
              previous = early;
            } else counts.refused += 1;
          }
          // Sometimes check the other mode too: the modes keep separate answers.
          const other = mode === 'editable' ? 'atomic' : 'editable';
          check(session, query, options, seed, rng.chance(0.2) ? other : mode);
          previous = inMode(() => session.findText(query, options));
        }
      }
    } finally {
      walks.mockRestore();
    }
    expect(counts.editable).toBeGreaterThan(10);
    expect(counts.answered).toBeGreaterThan(50);
    expect(counts.unchanged).toBeGreaterThan(50);
    expect(counts.refused).toBeGreaterThan(20);
  });

  test('reuses a header story, and refuses a query without an answer and another findText', () => {
    const session = open(docx(`<w:p>${plain('aa')}</w:p><w:sectPr/>`));
    session.findText('aa');
    expect(findTextWithoutWalk(session.findText, 'aa')).toBe(session.findText('aa'));
    const custom = ((query: string) => session.findText(query)) as typeof session.findText;
    expect(findTextWithoutWalk(custom, 'aa')).toBeUndefined();
    expect(findTextWithoutWalk(session.findText, 'bb')).toBeUndefined();
    // A w:headerReference (CT_HdrFtrRef, §17.10.5) adds a story in its own part. A text
    // edit of one body paragraph keeps its answer, so the early answer reuses it.
    const header = open(withHeader(`<w:p>${plain('aa')}</w:p>`));
    const [first] = paragraphs(header);
    header.findText('aa');
    header.applyTreeOps([{ op: 'insertText', paragraphId: first!.id, offset: 0, text: 'aa ' }]);
    const walks = spyOn(frames, 'searchStoryParagraphs');
    try {
      const early = findTextWithoutWalk(header.findText, 'aa');
      expect(walks).toHaveBeenCalledTimes(0);
      if (!early || early === UNCHANGED) throw new Error('expected an early answer');
      expect(early.matches).toHaveLength(3);
      expect(early.matches.at(-1)?.scope).toEqual({ kind: 'headerFooter', rId: 'rH' });
      // A body-only search has its own answer, and none yet.
      expect(findTextWithoutWalk(header.findText, 'aa', { stories: 'body' })).toBeUndefined();
      expect(header.findText('aa')).toBe(early);
    } finally {
      walks.mockRestore();
    }
  });

  // Undo and Redo find the w:body roots (CT_Body, §17.2.2) of shown answers. In the editor
  // an early answer cancels the debounced refresh, so no complete search takes it. The
  // early answer joins the roots itself, so Undo and Redo scan nothing in both flows.
  for (const taken of [false, true]) {
    test(`Find read limits for Undo after an early answer (taken=${taken})`, () => {
      const body = Array.from(
        { length: 16 },
        (_, i) => `<w:p>${plain(i % 4 ? 'other' : 'key')}</w:p>`
      );
      const session = open(docx(body.join('')));
      const ids = session.paragraphIds();
      const original = session.findText('key');
      session.applyTreeOps([{ op: 'insertText', paragraphId: ids[5]!, offset: 0, text: 'key ' }]);
      const answer = findTextWithoutWalk(session.findText, 'key');
      if (!answer || answer === UNCHANGED) throw new Error('expected an early answer');
      const early = answer;
      expect(early.matches).toHaveLength(5);
      if (taken) expect(session.findText('key')).toBe(early);
      const scans = spyOn(search, 'scanSearchParagraph');
      const walks = spyOn(frames, 'searchStoryParagraphs');
      try {
        session.undo();
        expect(session.findText('key')).toEqual(original);
        expect(scans, 'binding.search: Undo restores the original answer').not.toBeCalled();
        session.redo();
        expect(session.findText('key')).toEqual(early);
        expect(walks, 'binding.search: Redo walks no story').not.toBeCalled();
        expect(scans, 'binding.search: Redo restores the early answer').not.toBeCalled();
      } finally {
        scans.mockRestore();
        walks.mockRestore();
      }
    });
  }

  // An edit that keeps the match count of its w:p (CT_P, §17.3.1.22) costs the early
  // refresh one count of that paragraph. The complete refresh then does its usual work.
  for (const capped of [false, true]) {
    test(`Find read limits for an early answer that keeps the count (capped=${capped})`, () => {
      const body = Array.from(
        { length: 512 },
        (_, i) => `<w:p>${plain(i % 8 ? 'other' : 'key')}</w:p>`
      );
      const session = open(docx(body.join('')));
      const ids = session.paragraphIds();
      const options = capped ? { limit: 8 } : {};
      session.findText('key', options);
      const scans = spyOn(search, 'scanSearchParagraph');
      const counts = spyOn(search, 'paragraphOccurrences');
      const walks = spyOn(frames, 'searchStoryParagraphs');
      try {
        for (const offset of [0, 1, 2]) {
          session.applyTreeOps([{ op: 'insertText', paragraphId: ids[16]!, offset, text: 'x' }]);
          expect(findTextWithoutWalk(session.findText, 'key', options)).toBe(UNCHANGED);
        }
        // Two matches come before paragraph 16. The read takes the budget that they leave.
        const budget = (capped ? 8 : SEARCH_MATCH_LIMIT) - 2;
        expect(counts.mock.calls.map((call) => call[2])).toEqual([budget, budget, budget]);
        expect(scans, 'binding.search: an early check builds no match').not.toBeCalled();
        // The complete refresh ends the run. Past the last match of a capped answer, a
        // hidden match can change the result.
        session.findText('key', options);
        session.applyTreeOps([{ op: 'insertText', paragraphId: ids[100]!, offset: 0, text: 'x' }]);
        const late = findTextWithoutWalk(session.findText, 'key', options);
        expect(late === UNCHANGED).toBe(!capped);
        expect(walks).not.toBeCalled();
      } finally {
        scans.mockRestore();
        counts.mockRestore();
        walks.mockRestore();
      }
      check(session, 'key', options, 0);
    });
  }

  // An edit that changes the match count of its w:p (CT_P, §17.3.1.22) reads the paragraph
  // text once: the count read gives its occurrences to the update. A paste of many matches
  // and a capped answer take the same single read.
  for (const [label, text, options] of [
    ['one match', 'key ', {}],
    ['a paste of many matches', 'key '.repeat(40), {}],
    ['a capped answer', 'key '.repeat(40), { limit: 8 }],
  ] as const) {
    test(`Find read limits for an early answer that changes the count (${label})`, () => {
      const body = Array.from(
        { length: 64 },
        (_, i) => `<w:p>${plain(i % 8 ? 'other' : 'key')}</w:p>`
      );
      const session = open(docx(body.join('')));
      const ids = session.paragraphIds();
      session.findText('key', options);
      session.applyTreeOps([{ op: 'insertText', paragraphId: ids[9]!, offset: 0, text }]);
      const edited = paragraphs(session)[9]!;
      // Build the projection first, so that only occurrence reads are counted.
      search.paragraphOccurrences(edited, 'key', 1, {});
      const projected = search.searchableTextEntry(edited)!;
      const reads = spyOn(projected, 'findOccurrences');
      const walks = spyOn(frames, 'searchStoryParagraphs');
      try {
        const early = findTextWithoutWalk(session.findText, 'key', options);
        if (!early || early === UNCHANGED) throw new Error('expected an early answer');
        expect(reads, 'binding.search: one read of the edited paragraph').toHaveBeenCalledTimes(1);
        expect(walks).not.toBeCalled();
        expect(early).toEqual(collectTextMatches(session.part(), 'key', options));
      } finally {
        reads.mockRestore();
        walks.mockRestore();
      }
    });
  }

  // The early refresh gives a budget. A longer new answer is refused before any match is
  // built, and the session keeps its state for the complete search.
  test('Find read limits for an early answer over its budget', () => {
    const body = Array.from(
      { length: 64 },
      (_, i) => `<w:p>${plain(i % 8 ? 'other' : 'key')}</w:p>`
    );
    const session = open(docx(body.join('')));
    const ids = session.paragraphIds();
    session.findText('key');
    session.applyTreeOps([
      { op: 'insertText', paragraphId: ids[9]!, offset: 0, text: 'key '.repeat(40) },
    ]);
    const scans = spyOn(search, 'scanSearchParagraph');
    try {
      expect(findTextWithoutWalk(session.findText, 'key', {}, 47)).toBeUndefined();
      expect(scans, 'binding.search: a refused answer builds no match').not.toBeCalled();
      const early = findTextWithoutWalk(session.findText, 'key', {}, 48);
      if (!early || early === UNCHANGED) throw new Error('expected an early answer');
      expect(early.matches).toHaveLength(48);
    } finally {
      scans.mockRestore();
    }
    check(session, 'key', {}, 0);
  });

  test('refills a capped answer from table cells and block controls after the boundary', () => {
    const cases = [
      `<w:tbl><w:tr><w:tc><w:p>${plain('a')}</w:p></w:tc><w:tc><w:p>${plain('a a')}</w:p></w:tc></w:tr></w:tbl>`,
      `<w:sdt><w:sdtPr/><w:sdtContent><w:p>${plain('a')}</w:p><w:p>${plain('a')}</w:p></w:sdtContent></w:sdt>`,
    ];
    for (const container of cases) {
      for (const limit of [1, 2, 3]) {
        const session = open(
          docx(
            `<w:p>${plain('a a')}</w:p><w:p>${plain('a')}</w:p>${container}<w:p>${plain('a')}</w:p><w:sectPr/>`
          )
        );
        const options = { limit };
        const [first] = paragraphs(session);
        check(session, 'a', options, limit);
        session.applyTreeOps([{ op: 'deleteText', paragraphId: first!.id, start: 0, end: 3 }]);
        check(session, 'a', options, limit);
        session.undo();
        check(session, 'a', options, limit);
        session.redo();
        check(session, 'a', options, limit);
      }
    }
  });

  test('does not trust a shorter body-position prefix from another query', () => {
    // The table shifts later ordinals away from w:body child indexes (CT_Body, §17.2.2).
    const container = `<w:tbl><w:tr><w:tc><w:p>${plain('key')}</w:p><w:p>${plain('key')}</w:p></w:tc></w:tr></w:tbl>`;
    for (const limit of [3, 4, 5]) {
      const session = open(
        docx(
          `<w:p>${plain('a a key')}</w:p>${container}<w:p>${plain('key')}</w:p><w:p>${plain('key')}</w:p><w:p>${plain('key')}</w:p><w:sectPr/>`
        )
      );
      const [first] = paragraphs(session);
      // A capped probe records the first paragraph's position only.
      expect(session.findText('a', { limit: 1 }).truncated).toBe(true);
      check(session, 'key', { limit }, limit);
      session.applyTreeOps([{ op: 'insertText', paragraphId: first!.id, offset: 0, text: 'X' }]);
      check(session, 'key', { limit }, limit);
    }
  });

  test('keeps an earlier answer intact when a later revision reuses its matches', () => {
    const session = open(docx(`<w:p>${plain('aa aa')}</w:p><w:p>${plain('aa')}</w:p><w:sectPr/>`));
    const first = session.findText('aa');
    const snapshot = structuredClone(first);
    const [, second] = paragraphs(session);
    session.applyTreeOps([{ op: 'insertText', paragraphId: second!.id, offset: 0, text: 'aa ' }]);
    const after = session.findText('aa');
    expect(after.matches).toHaveLength(4);
    expect(first).toEqual(snapshot);
    expect(Object.isFrozen(after.matches)).toBe(true);
    session.undo();
    expect(session.findText('aa')).toEqual(snapshot);
  });
});

// w:p (CT_P, ECMA-376 Part 1 §17.3.1.22) positions near the end stay
// the same distance apart as the unrelated prefix grows.
for (const size of [16, 512]) {
  for (const capped of [false, true]) {
    test(`Find read limits after editing one of ${size} paragraphs (capped=${capped})`, () => {
      const changed = size - 8;
      const boundary = size - 4;
      const tail = size - 1;
      const body = Array.from({ length: size }, (_, i) => {
        const word =
          i === boundary ? 'needle needle' : i === changed || i === tail ? 'needle' : 'other';
        return `<w:p>${plain(word + ' text')}</w:p>`;
      });
      const session = open(docx(body.join('')));
      const ids = session.paragraphIds();
      const options = capped ? { limit: 2 } : {};
      const read = () => session.findText('needle', options);
      const paragraphs = spyOn(frames, 'searchStoryParagraphs');
      const scans = spyOn(search, 'scanSearchParagraph');
      try {
        const original = read();
        expect(original.truncated).toBe(capped);
        expect(original.matches.map((m) => m.paragraphIndex)).toEqual(
          capped ? [changed, boundary] : [changed, boundary, boundary, tail]
        );
        // Prove both probes are connected to the active read.
        expect(paragraphs).toHaveBeenCalledTimes(1);
        expect(scans).toHaveBeenCalledTimes(capped ? boundary + 1 : size);
        scans.mockClear();
        paragraphs.mockClear();
        expect(
          session.applyTreeOps([{ op: 'deleteText', paragraphId: ids[changed]!, start: 0, end: 6 }])
            .committed
        ).toBe(true);
        expect(scans).toHaveBeenCalledTimes(0);
        const updated = read();
        expect(updated.truncated).toBe(capped);
        expect(updated.matches.map((m) => [m.paragraphIndex, m.start])).toEqual(
          capped
            ? [
                [boundary, 0],
                [boundary, 7],
              ]
            : [
                [boundary, 0],
                [boundary, 7],
                [tail, 0],
              ]
        );
        expect(read()).toEqual(updated);
        // After a capped read, the last result paragraph can have more matches.
        // Scan from there until the next match proves truncation. Never repeat the prefix.
        const visited = capped ? [changed, boundary, boundary + 1, boundary + 2, tail] : [changed];
        expect(
          scans.mock.calls.map((call) => call[1]),
          'binding.search: updateBodySearch must skip unaffected paragraphs'
        ).toEqual(visited);
        scans.mockClear();
        session.undo();
        expect(read()).toEqual(original);
        session.redo();
        expect(read()).toEqual(updated);
        expect(
          scans,
          'binding.search: history should restore recent matches'
        ).toHaveBeenCalledTimes(0);
        expect(
          paragraphs,
          'binding.search: a local edit must not walk the story'
        ).toHaveBeenCalledTimes(0);
      } finally {
        scans.mockRestore();
        paragraphs.mockRestore();
      }
    });
  }
}
