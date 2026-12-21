// Find keeps the answer of headers, footers and notes after a text edit of a paragraph in a
// table, in a block control or after a text box.
//
// ECMA-376 Part 1: the search reads a w:footnote or w:endnote (CT_FtnEdn, §17.11.10, §17.11.2)
// only while the main document part holds its w:footnoteReference or w:endnoteReference
// (CT_FtnEdnRef, §17.11.14, §17.11.7). The reference scan reaches each w:p (CT_P, §17.3.1.22)
// through w:tbl (CT_Tbl, §17.4.37), w:tc (CT_Tc, §17.4.65) and w:sdt (CT_SdtBlock, §17.5.2.29).
// A w:drawing (CT_Drawing, §17.3.3.9) with a w:txbxContent (CT_TxbxContent, §20.4.2.38) is one
// atom of its paragraph. Each case compares the answers with one complete walk over every story,
// with its sources resolved again from the current package.
import { describe, expect, spyOn, test } from 'bun:test';
import { strToU8, zipSync } from 'fflate';
import { collectNoteReferences } from '@docx-editor.dev/core/store';
import { openTreeSession, type TreeDocxSession } from '../index.ts';
import * as search from '../document-search.ts';
import { collectTextMatches, type DocumentSearchOptions } from '../document-search.ts';
import * as frames from '../document-search-frames.ts';
import * as notes from '../../store/package/note-references.ts';
import { resolveNotesPart } from '../../store/package/note-references.ts';
import { nodeIndexTestRecorder } from '../../store/package/ooxml-edit.ts';
import { resolveHeaderFooterResolutionBySection } from '../../store/package/hf-references.ts';
import { findTextWithoutWalk, UNCHANGED } from '../session-text-search.ts';
import { holdsNoteReference } from '../secondary-search-reuse.ts';
import { bodyStoryRoot, storyParagraphs } from '../../store/package/story-blocks.ts';
import { paragraphModelTextOf } from '../../store/store/paragraph-model-text.ts';
import type { OoxmlNode, OoxmlParagraphNode } from '../../store/package/ooxml-tree.ts';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const WPS = 'http://schemas.microsoft.com/office/word/2010/wordprocessingShape';
const WP = 'http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing';
const A = 'http://schemas.openxmlformats.org/drawingml/2006/main';
const CT = 'http://schemas.openxmlformats.org/package/2006/content-types';
const REL = 'http://schemas.openxmlformats.org/package/2006/relationships';
const TYPE = 'application/vnd.openxmlformats-officedocument.wordprocessingml';

const run = (text: string) => `<w:r><w:t xml:space="preserve">${text}</w:t></w:r>`;
const ref = (kind: 'footnote' | 'endnote', id: number) =>
  `<w:r><w:${kind}Reference w:id="${id}"/></w:r>`;
const p = (text: string, cite = '') => `<w:p>${run(text)}${cite}</w:p>`;
const cell = (content: string) => `<w:tc>${content}</w:tc>`;
const table = (...rows: string[][]) =>
  `<w:tbl>${rows.map((row) => `<w:tr>${row.map(cell).join('')}</w:tr>`).join('')}</w:tbl>`;
const control = (content: string) => `<w:sdt><w:sdtContent>${content}</w:sdtContent></w:sdt>`;
const box = (inner: string) =>
  `<w:p>${run('outer key ')}<w:r><w:drawing><wp:anchor><wp:extent cx="100" cy="100"/>` +
  `<wp:docPr id="5" name="box"/><a:graphic><a:graphicData uri="${WPS}"><wps:wsp><wps:txbx>` +
  `<w:txbxContent>${inner}</w:txbxContent></wps:txbx></wps:wsp></a:graphicData></a:graphic>` +
  '</wp:anchor></w:drawing></w:r></w:p>';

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
 * A generated body with a header and both note kinds. References sit in a table cell, in a
 * nested table, in a block control and in a direct paragraph. Two text boxes come before the
 * first table, one of them with a reference that the scan does not read.
 */
function fixture(count: number, seed: number): Uint8Array {
  const random = rng(seed);
  const words = ['key', 'Key', 'other', 'monkey', 'key key', 'text'];
  const text = () =>
    Array.from({ length: 1 + Math.floor(random() * 3) }, () => pick(random, words));
  const blocks = new Map<number, string>([
    [2, box(p('in box key'))],
    [6, box(p('boxed key', ref('endnote', 4)))],
    [
      Math.floor(count / 4),
      table([p('cell key'), p('cell', ref('footnote', 1))], [p('key'), p('more')]),
    ],
    [
      Math.floor(count / 3),
      table([table([p('deep key', ref('endnote', 2))], [p('deep')]) + p('after')]),
    ],
    [Math.floor(count / 2), control(p('control key', ref('footnote', 3)) + p('control text'))],
    [Math.floor((3 * count) / 4), p('direct ', ref('footnote', 5))],
  ]);
  const body: string[] = [];
  for (let index = 0; index < count; index++) body.push(blocks.get(index) ?? p(text().join(' ')));
  const notesPart = (tag: string, ids: number[]) =>
    `<w:${tag}s xmlns:w="${W}">` +
    ids.map((id) => `<w:${tag} w:id="${id}">${p(`${tag} ${id} key`)}</w:${tag}>`).join('') +
    `</w:${tag}s>`;
  return zipSync({
    '[Content_Types].xml': strToU8(
      `<Types xmlns="${CT}"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>` +
        `<Override PartName="/word/document.xml" ContentType="${TYPE}.document.main+xml"/>` +
        `<Override PartName="/word/header1.xml" ContentType="${TYPE}.header+xml"/>` +
        `<Override PartName="/word/footnotes.xml" ContentType="${TYPE}.footnotes+xml"/>` +
        `<Override PartName="/word/endnotes.xml" ContentType="${TYPE}.endnotes+xml"/></Types>`
    ),
    '_rels/.rels': strToU8(
      `<Relationships xmlns="${REL}"><Relationship Id="rId1" Type="${R}/officeDocument" Target="word/document.xml"/></Relationships>`
    ),
    'word/_rels/document.xml.rels': strToU8(
      `<Relationships xmlns="${REL}">` +
        `<Relationship Id="rH" Type="${R}/header" Target="header1.xml"/>` +
        `<Relationship Id="rFn" Type="${R}/footnotes" Target="footnotes.xml"/>` +
        `<Relationship Id="rEn" Type="${R}/endnotes" Target="endnotes.xml"/></Relationships>`
    ),
    'word/document.xml': strToU8(
      `<w:document xmlns:w="${W}" xmlns:r="${R}" xmlns:wps="${WPS}" xmlns:wp="${WP}" xmlns:a="${A}">` +
        `<w:body>${body.join('')}<w:sectPr><w:headerReference w:type="default" r:id="rH"/></w:sectPr>` +
        '</w:body></w:document>'
    ),
    'word/header1.xml': strToU8(`<w:hdr xmlns:w="${W}">${p('key head')}</w:hdr>`),
    'word/footnotes.xml': strToU8(notesPart('footnote', [1, 3, 5])),
    'word/endnotes.xml': strToU8(notesPart('endnote', [2, 4])),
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
  const referencedNoteIds = { footnote: new Set<number>(), endnote: new Set<number>() };
  for (const hit of collectNoteReferences(part)) referencedNoteIds[hit.noteKind].add(hit.noteId);
  return collectTextMatches(part, query, options, {
    headerFooterBySection: resolveHeaderFooterResolutionBySection(pkg),
    footnotes: resolveNotesPart(pkg, 'footnote'),
    endnotes: resolveNotesPart(pkg, 'endnote'),
    referencedNoteIds,
  });
}

/** Every paragraph of the body story at any depth, text box paragraphs included. */
function allParagraphs(session: TreeDocxSession): OoxmlParagraphNode[] {
  const found: OoxmlParagraphNode[] = [];
  const stack: OoxmlNode[] = [storyBody(session)];
  while (stack.length) {
    const node = stack.pop()!;
    if (node.kind === 'paragraph') found.push(node);
    if (node.kind !== 'textValue') for (const child of node.children) stack.push(child);
  }
  return found;
}

function storyBody(session: TreeDocxSession) {
  const body = bodyStoryRoot(session.part());
  if (!body || body.kind === 'textValue') throw new Error('Expected the generated document body');
  return body;
}

function paragraphs(session: TreeDocxSession): OoxmlParagraphNode[] {
  return storyParagraphs(storyBody(session)).filter(
    (node): node is OoxmlParagraphNode => node.kind === 'paragraph'
  );
}

/** Paragraphs in a table cell or a block control: not direct w:body children. */
function nested(session: TreeDocxSession): OoxmlParagraphNode[] {
  const body = storyBody(session);
  const direct = new Set(body.children);
  return paragraphs(session).filter((node) => !direct.has(node));
}

const insert = (session: TreeDocxSession, paragraphId: string, offset: number, text: string) =>
  session.applyTreeOps([{ op: 'insertText', paragraphId, offset, text }]).committed;

/** Count the reads of the body, the notes and the other stories while `body` runs. */
function reads<T>(body: () => T) {
  const spies = {
    walks: spyOn(frames, 'searchStoryParagraphs'),
    occurrences: spyOn(search, 'paragraphOccurrences'),
    scans: spyOn(search, 'scanSearchParagraph'),
    secondary: spyOn(search, 'collectSecondaryTextMatches'),
    stories: spyOn(search, 'secondarySearchStories'),
    references: spyOn(notes, 'collectNoteReferences'),
  };
  const index = nodeIndexTestRecorder();
  index.reset();
  try {
    const value = body();
    const counts = Object.fromEntries(
      Object.entries(spies).map(([name, spy]) => [name, spy.mock.calls.length])
    ) as Record<keyof typeof spies, number>;
    return { value, ...counts, indexBuilds: index.completeBuilds };
  } finally {
    for (const spy of Object.values(spies)) spy.mockRestore();
  }
}

const QUERIES = ['key', 'Key', 'footnote', 'endnote 2', 'deep', 'boxed'];
const OPTIONS: readonly DocumentSearchOptions[] = [
  { stories: 'all' },
  { matchCase: true, stories: 'all' },
  { wholeWord: true },
  { stories: 'all', limit: 3 },
];

describe('Find keeps the other stories after edits in nested blocks', () => {
  test('generated edits: early and complete answers equal a complete walk', () => {
    const counts = { early: 0, unchanged: 0, kept: 0, scanned: 0 };
    const seeds = Number(process.env.FIND_SEEDS ?? 16);
    for (let seed = 1; seed <= seeds; seed++) {
      const random = rng(seed * 6007);
      const session = open(fixture(30 + Math.floor(random() * 90), seed));
      let query = pick(random, QUERIES);
      let options = pick(random, OPTIONS);
      session.findText(query, options);
      for (let step = 0; step < 40; step++) {
        if (random() < 0.1) {
          query = pick(random, QUERIES);
          options = pick(random, OPTIONS);
          session.findText(query, options);
        }
        const revision = session.revision();
        const kind = pick(random, [
          'nested',
          'nested',
          'direct',
          'box',
          'reference',
          'cited',
          'undo',
          'redo',
        ] as const);
        if (kind === 'nested' || kind === 'direct' || kind === 'box') {
          const pool =
            kind === 'nested'
              ? nested(session)
              : kind === 'box'
                ? allParagraphs(session)
                : paragraphs(session);
          const target = pick(random, pool);
          const offset = Math.floor(random() * (paragraphModelTextOf(target).length + 1));
          insert(session, target.id, offset, pick(random, ['key ', 'z', 'Key', ' ']));
        } else if (kind === 'reference' || kind === 'cited') {
          const hits = collectNoteReferences(session.part());
          if (!hits.length) continue;
          const hit = pick(random, hits);
          // Delete the reference atom, or type next to it in its paragraph.
          if (kind === 'reference')
            session.applyTreeOps([
              {
                op: 'deleteText',
                paragraphId: hit.paragraphId,
                start: hit.atomOffset,
                end: hit.atomOffset + 1,
              },
            ]);
          else insert(session, hit.paragraphId, hit.atomOffset, 'key ');
        } else if (kind === 'undo') session.undo();
        else session.redo();
        const label = `seed ${seed}, step ${step}, ${kind}, ${JSON.stringify([query, options])}`;
        if (random() < 0.6) {
          const early = findTextWithoutWalk(session.findText, query, options);
          if (early === UNCHANGED) counts.unchanged++;
          else if (early) {
            counts.early++;
            expect(early, label).toEqual(complete(session, query, options));
          }
        }
        const refresh = reads(() => session.findText(query, options));
        expect(refresh.value, label).toEqual(complete(session, query, options));
        expect(refresh.indexBuilds, label).toBe(0);
        // A committed edit next to a reference, or of one, scans the references again. A
        // capped body answer is the whole answer and needs no scan.
        const capped = refresh.value.truncated && options.limit !== undefined;
        if (
          (kind === 'reference' || kind === 'cited') &&
          session.revision() !== revision &&
          !capped
        )
          expect(refresh.references, label).toBeGreaterThan(0);
        if (refresh.references) counts.scanned++;
        else counts.kept++;
      }
    }
    expect(counts.early).toBeGreaterThan(seeds);
    expect(counts.unchanged).toBeGreaterThan(seeds / 2);
    expect(counts.kept).toBeGreaterThan(seeds * 8);
    expect(counts.scanned).toBeGreaterThan(seeds);
  }, 120_000);

  test('Find read limits for a change after the first table', () => {
    const session = open(fixture(1000, 3));
    const options: DocumentSearchOptions = { stories: 'all' };
    session.findText('key', options);
    const target = paragraphs(session).at(-1)!;
    expect(insert(session, target.id, 0, 'key ')).toBe(true);
    const siblings = storyBody(session).children;
    const contains = spyOn(Array.prototype, 'includes');
    try {
      const result = reads(() => session.findText('key', options));
      const scans = contains.mock.contexts.filter((array) => array === siblings).length;
      expect(scans, 'reuse the indexed parent to resolve the edited paragraph').toBe(0);
      expect(result).toMatchObject({ references: 0, secondary: 0, indexBuilds: 0 });
    } finally {
      contains.mockRestore();
    }
    expect(session.findText('key', options)).toEqual(complete(session, 'key', options));
  });

  test('Find read limits do not queue every child of a wide paragraph', () => {
    const session = open(fixture(100, 1));
    const first = paragraphs(session)[0]!;
    let visits = 0;
    const children = new Proxy(
      Array.from({ length: 12000 }, () => first.children[0]!),
      {
        get(target, key, receiver) {
          if (typeof key === 'string' && /^\d+$/.test(key)) visits++;
          return Reflect.get(target, key, receiver);
        },
      }
    );
    // The content flags have their own bounded pass. The reference check must
    // decline reuse before pushing every remaining child onto its work list.
    const paragraph = { ...first, children };
    expect(holdsNoteReference(paragraph)).toBe(true);
    expect(visits).toBeLessThanOrEqual(4097);
  });

  test('a text edit in a cell keeps the other stories without a note reference scan', () => {
    const session = open(fixture(400, 1));
    const options: DocumentSearchOptions = { stories: 'all' };
    session.findText('key', options);
    // A cell paragraph next to a cell with a reference, and one after the first table.
    const plain = nested(session).filter((node) => !holdsNoteReference(node));
    for (const target of [plain[0]!, plain.at(-1)!, paragraphs(session).at(-1)!]) {
      expect(insert(session, target.id, 0, 'key ')).toBe(true);
      const refresh = reads(() => session.findText('key', options));
      expect(refresh.value).toEqual(complete(session, 'key', options));
      expect(refresh).toMatchObject({ secondary: 0, stories: 0, references: 0, indexBuilds: 0 });
      expect(refresh.value.matches.some((match) => match.scope?.kind === 'note')).toBe(true);
    }
  });

  for (const size of [8, 1024, 4250]) {
    test(`Find read limits for edits in and after tables across ${size} paragraphs`, () => {
      const session = open(fixture(size, 1));
      const options: DocumentSearchOptions = { stories: 'all' };
      // The header phrase stays below the match limit at all three sizes.
      const others = session.findText('key head', options).matches.filter((match) => match.scope);
      expect(others.length).toBeGreaterThan(0);
      const cells = nested(session).filter((node) => !holdsNoteReference(node));
      expect(cells.length).toBeGreaterThan(0);
      for (const target of [cells[0]!, cells.at(-1)!, paragraphs(session).at(-1)!]) {
        expect(insert(session, target.id, 0, 'key head ')).toBe(true);
        const early = reads(() => findTextWithoutWalk(session.findText, 'key head', options));
        expect(early).toMatchObject({
          occurrences: 1,
          scans: 1,
          walks: 0,
          indexBuilds: 0,
          secondary: 0,
          references: 0,
          stories: 0,
        });
        const fresh = complete(session, 'key head', options);
        expect(early.value, 'refresh the edited paragraph at its story position').toEqual(fresh);
        const refresh = reads(() => session.findText('key head', options));
        expect(refresh.value).toEqual(fresh);
        expect(refresh.value.matches.filter((match) => match.scope)).toEqual(others);
        expect(refresh).toMatchObject({
          occurrences: 0,
          scans: 0,
          walks: 0,
          indexBuilds: 0,
          secondary: 0,
          references: 0,
          stories: 0,
        });
      }
    });
  }

  test('typing after a text box gives early answers with the reused other stories', () => {
    const session = open(fixture(300, 2));
    const options: DocumentSearchOptions = { stories: 'all' };
    session.findText('key', options);
    const target = storyBody(session).children[40];
    if (target?.kind !== 'paragraph') throw new Error('Expected a paragraph after the text box');
    expect(target.kind).toBe('paragraph');
    let answered = 0;
    for (const text of ['key ', 'z', 'Key ', 'key']) {
      const current = paragraphs(session).find((node) => node.id === target.id)!;
      insert(session, current.id, 0, text);
      const early = reads(() => findTextWithoutWalk(session.findText, 'key', options));
      expect(early).toMatchObject({ walks: 0, secondary: 0, stories: 0, references: 0 });
      expect(early.indexBuilds).toBe(0);
      if (!early.value) throw new Error(`expected an early answer after ${JSON.stringify(text)}`);
      if (early.value === UNCHANGED) continue;
      answered++;
      expect(early.value).toEqual(complete(session, 'key', options));
      expect(early.value.matches.some((match) => match.scope?.kind === 'note')).toBe(true);
    }
    expect(answered).toBeGreaterThan(1);
  });

  test('an edit that can change a reference collects the other stories again', () => {
    const session = open(fixture(200, 3));
    const options: DocumentSearchOptions = { stories: 'all' };
    const notesOf = (session: TreeDocxSession) =>
      session.findText('footnote', options).matches.filter((match) => match.scope?.kind === 'note')
        .length;
    expect(notesOf(session)).toBe(3);
    // Delete the reference in a table cell: its note leaves the answer.
    const [inCell] = collectNoteReferences(session.part());
    expect(nested(session).some((node) => node.id === inCell!.paragraphId)).toBe(true);
    session.applyTreeOps([
      {
        op: 'deleteText',
        paragraphId: inCell!.paragraphId,
        start: inCell!.atomOffset,
        end: inCell!.atomOffset + 1,
      },
    ]);
    const after = reads(() => session.findText('footnote', options));
    expect(after.references).toBeGreaterThan(0);
    expect(after.value).toEqual(complete(session, 'footnote', options));
    expect(notesOf(session)).toBe(2);
    // Undo brings the reference and its note back.
    session.undo();
    expect(session.findText('footnote', options)).toEqual(complete(session, 'footnote', options));
    expect(notesOf(session)).toBe(3);
    // A paragraph with a text box that holds a reference refuses, although the scan skips it.
    const boxed = paragraphs(session).find(
      (node) =>
        holdsNoteReference(node) &&
        !collectNoteReferences(session.part()).some((hit) => hit.paragraphId === node.id)
    )!;
    session.findText('key', options);
    insert(session, boxed.id, 0, 'key ');
    const refused = reads(() => session.findText('key', options));
    expect(refused.references).toBeGreaterThan(0);
    expect(refused.value).toEqual(complete(session, 'key', options));
  });
});
