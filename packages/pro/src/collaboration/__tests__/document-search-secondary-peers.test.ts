/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// Find stays open on two collaborating editors in a document with a header, a footer, and notes.
//
// The open search keeps the matches of the stories after the body while body edits leave them
// the same, and scans them again when they change. ECMA-376 Part 1: w:body (CT_Body, §17.2.2)
// is in the main document part. Each w:hdr and w:ftr (CT_HdrFtr, §17.10.4, §17.10.3), referenced
// by w:headerReference and w:footerReference (CT_HdrFtrRef, §17.10.5, §17.10.2), is a separate
// part. So are w:footnotes (CT_Footnotes, §17.11.15) and w:endnotes (CT_Endnotes, §17.11.8), with
// one w:footnote or w:endnote (CT_FtnEdn, §17.11.10, §17.11.2) per note. A body edit can still
// remove a note from the search: deleting its w:footnoteReference (CT_FtnEdnRef, §17.11.14)
// deletes the note. In suggesting mode, typed text is w:ins (CT_RunTrackChange, §17.13.5.18) and
// deleted text is w:del (CT_RunTrackChange, §17.13.5.14).
//
// Each check compares the open search on each peer with two independent answers: a plain scan
// of a model of the text (one string per paragraph per story), and one complete walk over every
// story with its sources resolved again from the current package. A stale cached answer from
// before a local or remote change fails both.

import { afterEach, expect, spyOn, test } from 'bun:test';
import {
  createDocumentSearch,
  createDocxEditor,
  SEARCH_DEBOUNCE_MS,
  type DocumentSearch,
} from '@docx-editor.dev/core/editor';
import { collectNoteReferences } from '@docx-editor.dev/core/store';
import * as search from '../../../../core/src/binding/document-search.ts';
import { resolveHeaderFooterResolutionBySection } from '../../../../core/src/store/package/hf-references.ts';
import { resolveNotesPart } from '../../../../core/src/store/package/note-references.ts';
import { reviewModule } from '../../review/review-module.ts';
import { collaborationModule } from '../collaboration-module.ts';
import { createPeerHarness, R, REL, W, zipDocument, type Peer } from './document-peer-support.ts';
import { packageFingerprint } from './document-support.ts';

const harness = createPeerHarness('search-secondary-room', { offlineEditing: true });
type Editor = ReturnType<typeof createDocxEditor>;
const mounted: { editor: Editor; container: HTMLElement }[] = [];
afterEach(() => {
  for (const { editor, container } of mounted.splice(0)) {
    editor.destroy();
    container.remove();
  }
  harness.cleanup();
});

const QUERY = 'clause';
const TYPE = 'application/vnd.openxmlformats-officedocument.wordprocessingml';
const HEADER = 'headerFooter:rH';
const FOOTER = 'headerFooter:rF';
const NOTE_1 = 'note:footnote:1';
const NOTE_3 = 'note:footnote:3';
const END_2 = 'note:endnote:2';

/** The text of each paragraph, per story. A story key is the key that `storyOf` gives a match. */
type Model = Record<string, string[]>;

const p = (text: string) => `<w:p><w:r><w:t xml:space="preserve">${text}</w:t></w:r></w:p>`;
/** A body paragraph that ends with a note reference, so the text offsets come before it. */
const cite = (text: string, kind: 'footnote' | 'endnote', id: number) =>
  `<w:p><w:r><w:t xml:space="preserve">${text}</w:t></w:r>` +
  `<w:r><w:rPr><w:vertAlign w:val="superscript"/></w:rPr><w:${kind}Reference w:id="${id}"/></w:r></w:p>`;
const separators = (tag: string) =>
  `<w:${tag} w:type="separator" w:id="-1"><w:p><w:r><w:separator/></w:r></w:p></w:${tag}>` +
  `<w:${tag} w:type="continuationSeparator" w:id="0"><w:p><w:r><w:continuationSeparator/></w:r></w:p></w:${tag}>`;

function fixture(): { bytes: Uint8Array; model: Model } {
  const model: Model = {
    body: ['Body clause one.', 'Cite', 'Remark', 'Aside', 'Tail gamma Clause.'],
    [HEADER]: ['Header clause'],
    [FOOTER]: ['Footer CLAUSE text'],
    [NOTE_1]: ['Note one clause.'],
    [END_2]: ['End clause.'],
    [NOTE_3]: ['Third note.'],
  };
  const [b0, b1, b2, b3, b4] = model.body as [string, string, string, string, string];
  const body =
    p(b0) +
    cite(b1, 'footnote', 1) +
    cite(b2, 'endnote', 2) +
    cite(b3, 'footnote', 3) +
    p(b4) +
    '<w:sectPr><w:headerReference w:type="default" r:id="rH"/>' +
    '<w:footerReference w:type="default" r:id="rF"/></w:sectPr>';
  const bytes = zipDocument(body, {
    overrides:
      `<Override PartName="/word/header1.xml" ContentType="${TYPE}.header+xml"/>` +
      `<Override PartName="/word/footer1.xml" ContentType="${TYPE}.footer+xml"/>` +
      `<Override PartName="/word/footnotes.xml" ContentType="${TYPE}.footnotes+xml"/>` +
      `<Override PartName="/word/endnotes.xml" ContentType="${TYPE}.endnotes+xml"/>`,
    documentRels:
      `<Relationships xmlns="${REL}">` +
      `<Relationship Id="rH" Type="${R}/header" Target="header1.xml"/>` +
      `<Relationship Id="rF" Type="${R}/footer" Target="footer1.xml"/>` +
      `<Relationship Id="rFn" Type="${R}/footnotes" Target="footnotes.xml"/>` +
      `<Relationship Id="rEn" Type="${R}/endnotes" Target="endnotes.xml"/></Relationships>`,
    extraXml: {
      'word/header1.xml': `<w:hdr xmlns:w="${W}">${p(model[HEADER]![0]!)}</w:hdr>`,
      'word/footer1.xml': `<w:ftr xmlns:w="${W}">${p(model[FOOTER]![0]!)}</w:ftr>`,
      'word/footnotes.xml':
        `<w:footnotes xmlns:w="${W}">${separators('footnote')}` +
        `<w:footnote w:id="1">${p(model[NOTE_1]![0]!)}</w:footnote>` +
        `<w:footnote w:id="3">${p(model[NOTE_3]![0]!)}</w:footnote></w:footnotes>`,
      'word/endnotes.xml':
        `<w:endnotes xmlns:w="${W}">${separators('endnote')}` +
        `<w:endnote w:id="2">${p(model[END_2]![0]!)}</w:endnote></w:endnotes>`,
    },
  });
  return { bytes, model };
}

const clone = (model: Model): Model =>
  Object.fromEntries(Object.entries(model).map(([key, texts]) => [key, [...texts]]));

/** Matches as `story:paragraph:start:text`, from a plain case-insensitive scan of the model. */
function modelKeys(model: Model, stories: 'all' | 'body' = 'all'): string[] {
  const keys: string[] = [];
  for (const [story, texts] of Object.entries(model)) {
    if (stories === 'body' && story !== 'body') continue;
    texts.forEach((text, paragraph) => {
      const lower = text.toLowerCase();
      for (let at = lower.indexOf(QUERY); at >= 0; at = lower.indexOf(QUERY, at + QUERY.length)) {
        keys.push(`${story}:${paragraph}:${at}:${text.slice(at, at + QUERY.length)}`);
      }
    });
  }
  return keys.sort();
}

interface MatchLike {
  readonly blockId: string;
  readonly start: number;
  readonly length: number;
  readonly paragraphIndex: number;
  readonly text: string;
  readonly scope?: { readonly kind: string; readonly rId?: string; readonly id?: string };
}

function storyOf(match: MatchLike): string {
  const scope = match.scope;
  if (!scope) return 'body';
  if (scope.kind === 'headerFooter') return `headerFooter:${scope.rId}`;
  if (scope.kind === 'note') return `note:${scope.id}`;
  return scope.kind;
}

const keyOf = (match: MatchLike) =>
  `${storyOf(match)}:${match.paragraphIndex}:${match.start}:${match.text}`;
/** The key with the engine address, to compare two answers on one peer. */
const addressOf = (match: MatchLike) => `${keyOf(match)}@${match.blockId}+${match.length}`;

interface Side {
  readonly name: string;
  readonly editor: Editor;
  readonly container: HTMLElement;
  readonly search: DocumentSearch;
}

function mount(bytes: Uint8Array, name: string, peer?: Peer): Side {
  peer?.detach();
  const container = document.createElement('div');
  document.body.append(container);
  const editor = createDocxEditor({
    container,
    document: bytes,
    author: name,
    modules: [
      reviewModule(),
      ...(peer ? [collaborationModule({ session: peer.room.session })] : []),
    ],
  });
  mounted.push({ editor, container });
  const search = createDocumentSearch(editor);
  // Find is open before any change arrives, as in a Find pane that stays open.
  search.showHighlights('all');
  search.find(QUERY);
  return { name, editor, container, search };
}

/** Local changes refresh the open search after its debounce; remote changes refresh at once. */
const settle = () => new Promise((resolve) => setTimeout(resolve, SEARCH_DEBOUNCE_MS + 60));

/** One complete walk over every story the current mode reaches, from the current package. */
function freshAnswer(side: Side, stories: 'all' | 'body'): readonly MatchLike[] {
  const session = side.editor.surface!.session;
  const pkg = session.currentPackage();
  const part = session.part();
  if (stories === 'body') return search.collectTextMatches(part, QUERY, {}).matches;
  const referencedNoteIds = { footnote: new Set<number>(), endnote: new Set<number>() };
  for (const hit of collectNoteReferences(part)) referencedNoteIds[hit.noteKind].add(hit.noteId);
  return search.collectTextMatches(
    part,
    QUERY,
    {},
    {
      headerFooterBySection: resolveHeaderFooterResolutionBySection(pkg),
      footnotes: resolveNotesPart(pkg, 'footnote'),
      endnotes: resolveNotesPart(pkg, 'endnote'),
      referencedNoteIds,
    }
  ).matches;
}

/** The indices of the painted search marks, each with a nonzero box. */
function painted(side: Side): number[] {
  const marks = side.container.querySelectorAll<HTMLElement>(
    '[data-highlight-set="search"] .docx-text-highlight'
  );
  for (const mark of marks) expect(Number.parseFloat(mark.style.width)).toBeGreaterThan(0);
  return [...new Set([...marks].map((mark) => Number(mark.dataset.highlightIndex)))].sort(
    (a, b) => a - b
  );
}

/**
 * The open search on `side` equals a fresh complete walk, and the model when one is given. Every
 * painted search mark is a current result.
 */
function check(side: Side, model: Model | null, label: string, stories: 'all' | 'body' = 'all') {
  const tag = `${label} (${side.name})`;
  const open = side.search.getState();
  const fresh = freshAnswer(side, stories);
  expect({ tag, open: open.matches.map(addressOf) }).toEqual({ tag, open: fresh.map(addressOf) });
  if (model) {
    expect({ tag, keys: open.matches.map(keyOf).sort() }).toEqual({
      tag,
      keys: modelKeys(model, stories),
    });
  }
  expect(open.truncated).toBe(false);
  side.editor.surface!.layout();
  const marks = painted(side);
  for (const index of marks)
    expect({ tag, index, ok: index < open.matches.length }).toMatchObject({ ok: true });
  return open.matches.map(keyOf);
}

function bodyId(side: Side, index: number): string {
  return side.editor.surface!.session.paragraphIds()[index]!;
}

/** Leave any header, footer, or note story, then place the selection in body paragraph `index`. */
function selectBody(side: Side, index: number, from: number, to = from): void {
  const surface = side.editor.surface!;
  if (surface.activeScope().kind !== 'body') surface.setActiveScope({ kind: 'body' });
  const id = bodyId(side, index);
  const range = {
    anchor: { paragraphId: id, offset: from },
    head: { paragraphId: id, offset: to },
  };
  expect(side.editor.exec({ type: 'setSelection', range }).ok).toBe(true);
}

function insertBody(side: Side, model: Model | null, index: number, offset: number, text: string) {
  selectBody(side, index, offset);
  expect(side.editor.exec({ type: 'insertText', text }).ok).toBe(true);
  if (!model) return;
  const old = model.body![index]!;
  model.body![index] = old.slice(0, offset) + text + old.slice(offset);
}

/** Open footnote `id` and put the caret at `offset` in its first paragraph. */
function enterFootnote(side: Side, id: number, offset: number): void {
  const scopeId = `footnote:${id}`;
  expect(side.editor.surface!.enterNote(scopeId)).toBe(true);
  const note = side.editor
    .surface!.layout()
    .pages.flatMap((page) => page.footnotes?.notes ?? [])
    .find((candidate) => candidate.scopeId === scopeId);
  const fragment = note?.fragments.find((block) => block.kind === 'paragraph');
  if (!fragment || fragment.kind !== 'paragraph') throw Error(`${scopeId} is missing`);
  const caret = { paragraphId: fragment.paragraphId, offset };
  side.editor.surface!.setSelection({ anchor: caret, head: caret });
}

/**
 * Replace the first `word` of a header, footer, or note through Find. The model text becomes
 * `modelText`, which is `text` unless a tracked deletion keeps `word` in the paragraph.
 */
function replaceIn(
  side: Side,
  model: Model,
  story: string,
  word: string,
  text: string,
  modelText = text
): void {
  const match = side.editor
    .findMatches(word, { matchCase: true })
    .find((hit) => storyOf(hit) === story);
  expect({ story, word, found: Boolean(match) }).toEqual({ story, word, found: true });
  expect(side.editor.exec({ type: 'replaceMatch', match: match!, text }).ok).toBe(true);
  model[story]![0] = model[story]![0]!.replace(word, modelText);
}

test('open Find in headers, footers, and notes follows two connected peers', async () => {
  const { bytes, model } = fixture();
  const peers = await harness.pair(bytes);
  const alice = mount(peers.alice.room.document, 'Alice', peers.alice);
  const bob = mount(peers.bob.room.document, 'Bob', peers.bob);
  const flush = () => {
    peers.alice.room.session.flushPendingJournals();
    peers.bob.room.session.flushPendingJournals();
  };
  const both = async (label: string, expected: Model | null = model) => {
    flush();
    await settle();
    const left = check(alice, expected, label);
    const right = check(bob, expected, label);
    expect({ label, alice: left }).toEqual({ label, alice: right });
  };
  const secondary = spyOn(search, 'collectSecondaryTextMatches');
  try {
    await both('open');
    // Each result is painted, in the body, the header, the footer, and the notes.
    for (const side of [alice, bob]) {
      expect(painted(side)).toEqual(side.search.getState().matches.map((_, index) => index));
    }
    expect(modelKeys(model).filter((key) => !key.startsWith('body')).length).toBe(4);

    // Body typing on Alice keeps the cached answer for the other stories on both peers. A
    // remote change waits for the same debounce as a local one; until then Bob's results are
    // the previous answer, and every painted mark is still one of them.
    secondary.mockClear();
    const previous = bob.search.getState().matches;
    insertBody(alice, model, 4, 0, 'clause ');
    flush();
    expect(bob.search.getState().matches).toBe(previous);
    bob.editor.surface!.layout();
    expect(Math.max(-1, ...painted(bob))).toBeLessThan(previous.length);
    await both('body typing');
    expect(secondary).toHaveBeenCalledTimes(0);

    // Concurrent: Alice types in the body while Bob edits the header. Alice's cached header
    // answer is stale after the remote change and must not survive her next refresh.
    peers.pause();
    insertBody(alice, model, 0, 0, 'Clause ');
    replaceIn(bob, model, HEADER, 'Header', 'Header CLAUSE');
    peers.resume();
    secondary.mockClear();
    await both('body typing beside a header edit');
    expect(secondary.mock.calls.length).toBeGreaterThan(0);

    // Concurrent: Alice types in footnote 1 while Bob types in the body.
    peers.pause();
    enterFootnote(alice, 1, model[NOTE_1]![0]!.length);
    alice.editor.surface!.type(' clause');
    model[NOTE_1]![0] += ' clause';
    insertBody(bob, model, 1, 4, ' clause');
    peers.resume();
    await both('note typing beside body typing');

    // Undo and redo of the note typing on Alice, and of the header edit on Bob.
    const noteBefore = clone(model);
    noteBefore[NOTE_1]![0] = noteBefore[NOTE_1]![0]!.replace(/ clause$/, '');
    expect(alice.editor.exec({ type: 'undo' }).ok).toBe(true);
    await both('note undo', noteBefore);
    expect(alice.editor.exec({ type: 'redo' }).ok).toBe(true);
    await both('note redo');
    // Bob's last edit is body typing; two undo steps reach his header edit.
    const headerBefore = clone(model);
    headerBefore.body![1] = 'Cite';
    headerBefore[HEADER]![0] = 'Header clause';
    expect(bob.editor.exec({ type: 'undo' }).ok).toBe(true);
    expect(bob.editor.exec({ type: 'undo' }).ok).toBe(true);
    await both('header and body undo', headerBefore);
    expect(bob.editor.exec({ type: 'redo' }).ok).toBe(true);
    expect(bob.editor.exec({ type: 'redo' }).ok).toBe(true);
    await both('header and body redo');

    // Viewing mode narrows Alice's search to the body. Bob edits the footer and footnote 3 in
    // that time. Back in editing mode, Alice's search has his edits, not the answer she had.
    expect(alice.editor.exec({ type: 'setEditingMode', mode: 'viewing' }).ok).toBe(true);
    flush();
    check(alice, model, 'viewing', 'body');
    replaceIn(bob, model, FOOTER, 'Footer', 'Footer clause');
    replaceIn(bob, model, NOTE_3, 'Third', 'Third clause');
    flush();
    await settle();
    check(alice, model, 'viewing after remote edits', 'body');
    check(bob, model, 'viewing after remote edits');
    expect(alice.editor.exec({ type: 'setEditingMode', mode: 'editing' }).ok).toBe(true);
    await both('editing again');

    // Bob deletes the reference to footnote 3 while Alice types in that note.
    // Both searches hide the note until Bob restores the reference.
    const beforeTyping = clone(model);
    enterFootnote(alice, 3, 0);
    peers.pause();
    selectBody(bob, 3, model.body![3]!.length, model.body![3]!.length + 1);
    expect(bob.editor.exec({ type: 'deleteText' }).ok).toBe(true);
    alice.editor.surface!.type('Clause ');
    flush();
    peers.resume();
    delete model[NOTE_3];
    await both('reference deletion beside note typing');
    expect(alice.editor.surface!.activeScope()).toEqual({ kind: 'body' });
    // Undo restores the note with the text that Alice typed into it concurrently, on both peers.
    const withNote = clone(beforeTyping);
    withNote[NOTE_3]![0] = `Clause ${withNote[NOTE_3]![0]}`;
    expect(bob.editor.exec({ type: 'undo' }).ok).toBe(true);
    await both('reference deletion undo', withNote);

    // Redo must keep the note searchable until Alice withdraws her typing.
    expect(bob.editor.snapshot().canRedo).toBe(false);
    expect(bob.editor.exec({ type: 'redo' })).toMatchObject({
      ok: false,
      code: 'unsupported',
      reason: 'nothing to redo',
    });
    await both('reference deletion redo blocked', withNote);
    expect(alice.editor.exec({ type: 'undo' }).ok).toBe(true);
    await both('note typing withdrawn', beforeTyping);
    expect(bob.editor.snapshot().canRedo).toBe(true);
    expect(bob.editor.exec({ type: 'redo' }).ok).toBe(true);
    await both('reference deletion redo');

    // Suggesting mode: Bob's typed text is a tracked insertion, and Find reaches it. Then Bob
    // deletes a match as a tracked deletion; both peers agree with a fresh walk.
    expect(bob.editor.exec({ type: 'setEditingMode', mode: 'suggesting' }).ok).toBe(true);
    insertBody(bob, model, 2, 0, 'clause ');
    // A tracked replacement keeps the deleted text in the paragraph, before the insertion, so
    // the match offsets count it.
    replaceIn(bob, model, FOOTER, 'text', 'clause', 'textclause');
    await both('tracked insertions');
    const at = model.body![0]!.toLowerCase().indexOf(QUERY);
    selectBody(bob, 0, at, at + QUERY.length);
    expect(bob.editor.exec({ type: 'deleteText' }).ok).toBe(true);
    await both('tracked deletion', null);
    expect(bob.editor.exec({ type: 'undo' }).ok).toBe(true);
    await both('tracked deletion undo');

    // Both peers hold one package. A saved copy reopens with the same results.
    flush();
    expect(packageFingerprint(bob.editor.surface!.session.currentPackage())).toBe(
      packageFingerprint(alice.editor.surface!.session.currentPackage())
    );
    const reopened = mount(new Uint8Array(await alice.editor.save()), 'Reader');
    check(reopened, model, 'save and reopen');
  } finally {
    secondary.mockRestore();
  }
}, 30_000);
