/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// Find stays open on two collaborating editors while the document changes under it.
//
// The search session refreshes its results after each local or remote change, and the body
// refresh can reuse the previous result instead of a full scan. This test keeps an independent
// model of the text: one string per body paragraph (`w:p`, CT_P, ECMA-376 Part 1 §17.3.1.22)
// and one for the header paragraph (`w:hdr`, CT_HdrFtr, §17.10.4, referenced by
// `w:headerReference`, CT_HdrFtrRef, §17.10.5). Find reads the literal text of the runs
// (`w:r`, CT_R, §17.3.2.25; `w:t`, CT_Text, §17.3.3.31), so each match must sit where a plain
// case-insensitive scan of the model strings finds the query. Every painted search mark must
// be a current result. The steps cover concurrent edits, undo and redo, a deletion beside
// typing, a reconnect, a remote selection of a match, a late joiner, and save and reopen.
//
// A body-only document takes the incremental body refresh. A document with a header takes the
// full scan of every story, so both forms run for generated seeds.

import { afterEach, expect, test } from 'bun:test';
import { GlobalRegistrator } from '@happy-dom/global-registrator';
import { applyAwarenessUpdate, encodeAwarenessUpdate } from 'y-protocols/awareness';
import {
  createDocumentSearch,
  createDocxEditor,
  SEARCH_DEBOUNCE_MS,
  type DocumentSearch,
} from '@docx-editor.dev/core/editor';
import { collaborationModule } from '../collaboration-module.ts';
import { createPeerHarness, R, REL, W, zipDocument, type Peer } from './document-peer-support.ts';
import { packageFingerprint } from './document-support.ts';

if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();
const harness = createPeerHarness('search-active-room', { offlineEditing: true });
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
const FILLER = ['alpha', 'beta', 'gamma', 'delta', 'omega', 'sigma', 'kappa', 'theta'];

/** A small deterministic generator, so each seed gives the same document every run. */
function random(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

interface Model {
  body: string[];
  /** The header paragraph's text, or `null` for a document without a header. */
  header: string | null;
}

/** Generated paragraphs: filler words with the query in mixed case, split over several runs. */
function generate(seed: number, withHeader: boolean): { bytes: Uint8Array; model: Model } {
  const next = random(seed);
  const pick = <T>(items: readonly T[]) => items[Math.floor(next() * items.length)]!;
  const body: string[] = [];
  for (let index = 0; index < 6; index += 1) {
    const words: string[] = [];
    const count = 3 + Math.floor(next() * 4);
    for (let word = 0; word < count; word += 1) {
      words.push(next() < 0.3 ? pick(['Clause', 'clause', 'CLAUSE']) : pick(FILLER));
    }
    body.push(`${words.join(' ')}.`);
  }
  const header = `Header ${pick(['Clause', 'clause'])} ${pick(FILLER)}`;
  // Each paragraph is cut at a random point into two runs, so matches can cross run edges.
  const runs = (text: string) => {
    const cut = 1 + Math.floor(next() * (text.length - 1));
    return [text.slice(0, cut), text.slice(cut)]
      .map((part) => `<w:r><w:t xml:space="preserve">${part}</w:t></w:r>`)
      .join('');
  };
  const paragraphs = body.map((text) => `<w:p>${runs(text)}</w:p>`).join('');
  if (!withHeader) {
    return { bytes: zipDocument(`${paragraphs}<w:sectPr/>`), model: { body, header: null } };
  }
  const xml =
    paragraphs + '<w:sectPr><w:headerReference w:type="default" r:id="rHeader"/></w:sectPr>';
  const bytes = zipDocument(xml, {
    overrides:
      '<Override PartName="/word/header1.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.header+xml"/>',
    documentRels:
      `<Relationships xmlns="${REL}">` +
      `<Relationship Id="rHeader" Type="${R}/header" Target="header1.xml"/></Relationships>`,
    extraXml: {
      'word/header1.xml': `<w:hdr xmlns:w="${W}"><w:p>${runs(header)}</w:p></w:hdr>`,
    },
  });
  return { bytes, model: { body, header } };
}

/** Matches as `story:paragraph:start:text`, from a plain scan of the model strings. */
function expectedKeys(model: Model): string[] {
  const keys: string[] = [];
  const scan = (story: string, paragraph: number, text: string) => {
    const lower = text.toLowerCase();
    for (let at = lower.indexOf(QUERY); at >= 0; at = lower.indexOf(QUERY, at + QUERY.length)) {
      keys.push(`${story}:${paragraph}:${at}:${text.slice(at, at + QUERY.length)}`);
    }
  };
  model.body.forEach((text, index) => scan('body', index, text));
  if (model.header !== null) scan('header', 0, model.header);
  return keys.sort();
}

interface Side {
  readonly editor: Editor;
  readonly container: HTMLElement;
  readonly search: DocumentSearch;
}

function mount(bytes: Uint8Array, peer?: Peer): Side {
  const container = document.createElement('div');
  document.body.append(container);
  const editor = createDocxEditor({
    container,
    document: bytes,
    modules: peer ? [collaborationModule({ session: peer.room.session })] : [],
  });
  mounted.push({ editor, container });
  const search = createDocumentSearch(editor);
  // Find is open before any remote change arrives, as in a Find pane that stays open.
  search.showHighlights('all');
  search.find(QUERY);
  return { editor, container, search };
}

/** Local changes refresh the open search after its debounce; remote changes refresh at once. */
const settle = () => new Promise((resolve) => setTimeout(resolve, SEARCH_DEBOUNCE_MS + 60));

function resultKeys(side: Side): string[] {
  return side.search
    .getState()
    .matches.map(
      (match) =>
        `${match.scope?.kind === 'headerFooter' ? 'header' : 'body'}:${match.paragraphIndex}:` +
        `${match.start}:${match.text}`
    )
    .sort();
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

/** The open search on `side` agrees with the model, and paints each current result. */
function check(side: Side, model: Model, label: string): void {
  side.editor.surface!.layout();
  const expected = expectedKeys(model);
  expect({ label, keys: resultKeys(side) }).toEqual({ label, keys: expected });
  expect(side.search.getState().truncated).toBe(false);
  expect({ label, painted: painted(side) }).toEqual({
    label,
    painted: expected.map((_, index) => index),
  });
}

function bodyId(side: Side, index: number): string {
  return side.editor.surface!.session.paragraphIds()[index]!;
}

function select(side: Side, paragraph: number, from: number, to = from): void {
  const id = bodyId(side, paragraph);
  const range = {
    anchor: { paragraphId: id, offset: from },
    head: { paragraphId: id, offset: to },
  };
  expect(side.editor.exec({ type: 'setSelection', range }).ok).toBe(true);
}

function insert(side: Side, model: Model, paragraph: number, offset: number, text: string): void {
  select(side, paragraph, offset);
  expect(side.editor.exec({ type: 'insertText', text }).ok).toBe(true);
  const old = model.body[paragraph]!;
  model.body[paragraph] = old.slice(0, offset) + text + old.slice(offset);
}

function remove(side: Side, model: Model, paragraph: number, from: number, to: number): void {
  select(side, paragraph, from, to);
  expect(side.editor.exec({ type: 'deleteText' }).ok).toBe(true);
  const old = model.body[paragraph]!;
  model.body[paragraph] = old.slice(0, from) + old.slice(to);
}

function relayPresence(from: Peer, to: Peer): void {
  const clients = [...from.awareness.getStates().keys()];
  applyAwarenessUpdate(to.awareness, encodeAwarenessUpdate(from.awareness, clients), 'relay');
}

const clone = (model: Model): Model => ({ body: [...model.body], header: model.header });

const CASES = [
  { seed: 11, withHeader: false },
  { seed: 29, withHeader: false },
  { seed: 47, withHeader: true },
  { seed: 83, withHeader: true },
];

for (const { seed, withHeader } of CASES) {
  const story = withHeader ? 'body and header' : 'body only';
  test(`open Find follows peers, history, reconnect, and reopen (${story}, seed ${seed})`, async () => {
    const generated = generate(seed, withHeader);
    const model = generated.model;
    const peers = await harness.pair(generated.bytes);
    peers.alice.detach();
    peers.bob.detach();
    const alice = mount(peers.alice.room.document, peers.alice);
    const bob = mount(peers.bob.room.document, peers.bob);
    const flush = () => {
      peers.alice.room.session.flushPendingJournals();
      peers.bob.room.session.flushPendingJournals();
    };
    const both = async (label: string, expected = model) => {
      flush();
      await settle();
      check(alice, expected, `${label} (alice)`);
      check(bob, expected, `${label} (bob)`);
    };
    const choose = random(seed * 7 + 1);
    const any = (count: number) => Math.floor(choose() * count);
    await both('open');

    // Concurrent edits in two paragraphs while the relay is held.
    const [first, second] = [any(3), 3 + any(3)];
    peers.pause();
    insert(alice, model, first, model.body[first]!.length - 1, ' Clause');
    insert(bob, model, second, 0, 'clause ');
    peers.resume();
    await both('concurrent inserts');

    // Alice's undo and redo travel to Bob's open search.
    const beforeUndo = clone(model);
    beforeUndo.body[first] = beforeUndo.body[first]!.replace(/ Clause\.$/, '.');
    expect(alice.editor.exec({ type: 'undo' }).ok).toBe(true);
    await both('undo', beforeUndo);
    expect(alice.editor.exec({ type: 'redo' }).ok).toBe(true);
    await both('redo');

    // Bob deletes the first match of a paragraph while Alice types at its end.
    const target = model.body.findIndex((text) => text.toLowerCase().includes(QUERY));
    const at = model.body[target]!.toLowerCase().indexOf(QUERY);
    peers.pause();
    insert(alice, model, target, model.body[target]!.length, ' CLAUSE');
    remove(bob, model, target, at, at + QUERY.length);
    peers.resume();
    await both('delete beside typing');

    // A reconnect: each side edits offline and its open search follows its own text.
    const offline = clone(model);
    peers.pause();
    insert(alice, model, 1, 0, 'Clause ');
    insert(bob, offline, 4, 0, 'kappa ');
    await settle();
    check(alice, model, 'offline (alice)');
    check(bob, offline, 'offline (bob)');
    peers.resume();
    model.body[4] = `kappa ${model.body[4]}`;
    await both('reconnect');

    // Alice moves to a match from the open search; Bob sees her selection on that text.
    const state = alice.search.getState();
    const index = state.matches.findIndex((match) => match.scope === undefined);
    expect(alice.search.goTo(index)).toBe(true);
    const match = alice.search.getState().activeMatch!;
    flush();
    relayPresence(peers.alice, peers.bob);
    expect(peers.bob.room.session.remoteSelections()).toMatchObject([
      {
        anchor: { nodeId: match.blockId, offset: match.start },
        head: { nodeId: match.blockId, offset: match.start + match.length },
      },
    ]);
    bob.editor.surface!.layout();
    expect(bob.container.querySelectorAll('.docx-remote-selection-rect').length).toBeGreaterThan(0);
    alice.editor.surface!.layout();
    const active = alice.container.querySelectorAll<HTMLElement>(
      '[data-highlight-set="search"] .docx-text-highlight--active'
    );
    expect([...new Set([...active].map((mark) => Number(mark.dataset.highlightIndex)))]).toEqual([
      index,
    ]);
    const bobText = bob.editor.surface!.session.paragraphIds().indexOf(match.blockId);
    expect(model.body[bobText]!.slice(match.start, match.start + match.length).toLowerCase()).toBe(
      QUERY
    );

    // A header edit made from the body reaches both open searches.
    if (model.header !== null) {
      const headerMatch = bob.editor.findMatches('Header')[0]!;
      expect(headerMatch.scope?.kind).toBe('headerFooter');
      expect(
        bob.editor.exec({ type: 'replaceMatch', match: headerMatch, text: 'Header clause' }).ok
      ).toBe(true);
      model.header = model.header.replace('Header', 'Header clause');
      await both('header edit');
    }

    // A late joiner and a saved copy reopen with the same results.
    const late = await harness.join(peers.alice, 'late-peer');
    late.detach();
    const joined = mount(late.room.document, late);
    check(joined, model, 'late joiner');
    flush();
    expect(packageFingerprint(bob.editor.surface!.session.currentPackage())).toBe(
      packageFingerprint(alice.editor.surface!.session.currentPackage())
    );
    const reopened = mount(new Uint8Array(await bob.editor.save()));
    check(reopened, model, 'save and reopen');
  });
}

// A local edit that adds or removes a match shows in the open search before the typing pause.
// The peer's search follows the remote change, and concurrent edits still converge.
for (const seed of [11, 29]) {
  test(`open Find shows a local match early beside peer edits (body only, seed ${seed})`, async () => {
    const generated = generate(seed, false);
    const model = generated.model;
    const peers = await harness.pair(generated.bytes);
    peers.alice.detach();
    peers.bob.detach();
    const alice = mount(peers.alice.room.document, peers.alice);
    const bob = mount(peers.bob.room.document, peers.bob);
    const flush = () => {
      peers.alice.room.session.flushPendingJournals();
      peers.bob.room.session.flushPendingJournals();
    };
    const early = () => new Promise((resolve) => setTimeout(resolve, 20));
    await settle();

    insert(alice, model, 2, 0, 'Clause ');
    await early();
    check(alice, model, 'early local insert (alice)');
    flush();
    await early();
    check(bob, model, 'early remote insert (bob)');

    // Concurrent edits of one paragraph: Bob's early result shows his own text first. The
    // remote insert used Bob's early turn, so wait one maximum refresh wait (1000 ms).
    await new Promise((resolve) => setTimeout(resolve, 1_050));
    const target = model.body.findIndex((text) => text.toLowerCase().includes(QUERY));
    const at = model.body[target]!.toLowerCase().indexOf(QUERY);
    const bobView = clone(model);
    peers.pause();
    insert(alice, model, target, model.body[target]!.length, ' clause');
    remove(bob, bobView, target, at, at + QUERY.length);
    await early();
    check(bob, bobView, 'early local delete (bob)');
    peers.resume();
    model.body[target] =
      model.body[target]!.slice(0, at) + model.body[target]!.slice(at + QUERY.length);
    flush();
    await settle();
    check(alice, model, 'converged (alice)');
    check(bob, model, 'converged (bob)');
    expect(packageFingerprint(bob.editor.surface!.session.currentPackage())).toBe(
      packageFingerprint(alice.editor.surface!.session.currentPackage())
    );
  });
}
