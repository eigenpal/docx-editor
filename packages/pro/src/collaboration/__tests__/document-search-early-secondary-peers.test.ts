/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// The early Find refresh on two collaborating editors in a document with a header and notes.
//
// ECMA-376 Part 1: w:body (CT_Body, §17.2.2) is in the main document part. The w:hdr
// (CT_HdrFtr, §17.10.4) and the w:footnotes part (CT_Footnotes, §17.11.15) are separate parts.
// A note is in the search only while the body holds its w:footnoteReference (CT_FtnEdnRef,
// §17.11.14). A local body edit shows early on its own peer and reuses the answer of the other
// stories. A remote change refreshes at once, so a concurrent header edit never leaves a stale
// header match.

import { afterEach, expect, spyOn, test } from 'bun:test';
import {
  createDocumentSearch,
  createDocxEditor,
  SEARCH_DEBOUNCE_MS,
  type DocumentSearch,
} from '@docx-editor.dev/core/editor';
import { collectNoteReferences } from '@docx-editor.dev/core/store';
import * as search from '../../../../core/src/binding/document-search.ts';
import * as frames from '../../../../core/src/binding/document-search-frames.ts';
import { resolveHeaderFooterResolutionBySection } from '../../../../core/src/store/package/hf-references.ts';
import { resolveNotesPart } from '../../../../core/src/store/package/note-references.ts';
import { reviewModule } from '../../review/review-module.ts';
import { collaborationModule } from '../collaboration-module.ts';
import { createPeerHarness, R, REL, W, zipDocument, type Peer } from './document-peer-support.ts';

const harness = createPeerHarness('search-early-secondary-room', { offlineEditing: true });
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
const EARLY_MS = 20;
const settle = () => new Promise((resolve) => setTimeout(resolve, SEARCH_DEBOUNCE_MS + 60));
const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const p = (text: string) => `<w:p><w:r><w:t xml:space="preserve">${text}</w:t></w:r></w:p>`;

const CITE =
  '<w:p><w:r><w:t xml:space="preserve">Cite</w:t></w:r><w:r><w:footnoteReference w:id="1"/></w:r></w:p>';

/**
 * 80 body paragraphs, 8 with a match. Paragraph 3 cites footnote 1. With `table`, a w:tbl
 * (CT_Tbl, §17.4.37) at paragraph 3 holds the reference in a w:tc (CT_Tc, §17.4.65) instead.
 */
function fixture(table = false): Uint8Array {
  const body = Array.from({ length: 80 }, (_, i) =>
    i === 3
      ? table
        ? `<w:tbl><w:tr><w:tc>${p('Cell clause')}</w:tc><w:tc>${CITE}</w:tc></w:tr></w:tbl>`
        : CITE
      : p(i % 10 ? `Other ${i}` : 'Body clause')
  ).join('');
  const separators =
    '<w:footnote w:type="separator" w:id="-1"><w:p><w:r><w:separator/></w:r></w:p></w:footnote>' +
    '<w:footnote w:type="continuationSeparator" w:id="0"><w:p><w:r><w:continuationSeparator/></w:r></w:p></w:footnote>';
  return zipDocument(
    `${body}<w:sectPr><w:headerReference w:type="default" r:id="rH"/></w:sectPr>`,
    {
      overrides:
        `<Override PartName="/word/header1.xml" ContentType="${TYPE}.header+xml"/>` +
        `<Override PartName="/word/footnotes.xml" ContentType="${TYPE}.footnotes+xml"/>`,
      documentRels:
        `<Relationships xmlns="${REL}">` +
        `<Relationship Id="rH" Type="${R}/header" Target="header1.xml"/>` +
        `<Relationship Id="rFn" Type="${R}/footnotes" Target="footnotes.xml"/></Relationships>`,
      extraXml: {
        'word/header1.xml': `<w:hdr xmlns:w="${W}">${p('Header clause')}</w:hdr>`,
        'word/footnotes.xml':
          `<w:footnotes xmlns:w="${W}">${separators}` +
          `<w:footnote w:id="1">${p('Note clause.')}</w:footnote></w:footnotes>`,
      },
    }
  );
}

interface Side {
  readonly editor: Editor;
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
  search.find(QUERY);
  return { editor, search };
}

/** One complete walk over every story, with its sources resolved from the current package. */
function fresh(side: Side): string[] {
  const session = side.editor.surface!.session;
  const pkg = session.currentPackage();
  const part = session.part();
  const referencedNoteIds = { footnote: new Set<number>(), endnote: new Set<number>() };
  for (const hit of collectNoteReferences(part)) referencedNoteIds[hit.noteKind].add(hit.noteId);
  return search
    .collectTextMatches(
      part,
      QUERY,
      {},
      {
        headerFooterBySection: resolveHeaderFooterResolutionBySection(pkg),
        footnotes: resolveNotesPart(pkg, 'footnote'),
        endnotes: resolveNotesPart(pkg, 'endnote'),
        referencedNoteIds,
      }
    )
    .matches.map(addressOf);
}

const addressOf = (match: search.DocumentSearchMatch | { blockId: string; start: number }) =>
  `${match.blockId}@${match.start}`;
const shown = (side: Side) => side.search.getState().matches.map(addressOf);

function typeBody(side: Side, index: number, offset: number, text: string): void {
  const surface = side.editor.surface!;
  if (surface.activeScope().kind !== 'body') surface.setActiveScope({ kind: 'body' });
  const paragraphId = surface.session.paragraphIds()[index]!;
  const caret = { paragraphId, offset };
  expect(side.editor.exec({ type: 'setSelection', range: { anchor: caret, head: caret } }).ok).toBe(
    true
  );
  expect(side.editor.exec({ type: 'insertText', text }).ok).toBe(true);
}

test('early Find on two peers with a header and notes', async () => {
  const peers = await harness.pair(fixture());
  const alice = mount(peers.alice.room.document, 'Alice', peers.alice);
  const bob = mount(peers.bob.room.document, 'Bob', peers.bob);
  const flush = () => {
    peers.alice.room.session.flushPendingJournals();
    peers.bob.room.session.flushPendingJournals();
  };
  const both = async (label: string) => {
    flush();
    await settle();
    for (const side of [alice, bob])
      expect({ label, shown: shown(side) }).toEqual({
        label,
        shown: fresh(side),
      });
    expect(shown(alice)).toEqual(shown(bob));
  };
  await both('open');
  // 8 body matches, the header and the note.
  expect(shown(alice)).toHaveLength(10);

  // Alice types a match in the body. Her search shows it early, with no story walk. Her
  // journal waits, so Bob has not received the change yet.
  const walks = spyOn(frames, 'searchStoryParagraphs');
  const secondary = spyOn(search, 'collectSecondaryTextMatches');
  try {
    typeBody(alice, 15, 0, 'clause ');
    await wait(EARLY_MS);
    expect(walks, 'binding.search: an early refresh must not walk the story').not.toBeCalled();
    expect(secondary).not.toBeCalled();
    expect(shown(alice)).toHaveLength(11);
    expect(shown(alice)).toEqual(fresh(alice));
    await both('early body typing');
    expect(secondary).not.toBeCalled();
  } finally {
    walks.mockRestore();
    secondary.mockRestore();
  }

  // Concurrent: Alice types in the body while Bob edits the header. The remote change ends
  // Alice's run of body edits, so her early check refuses: she keeps her last results until
  // the debounced refresh, which shows both edits. No early answer holds a stale header match.
  peers.pause();
  let before = shown(alice);
  typeBody(alice, 25, 0, 'clause ');
  const header = bob.editor
    .findMatches('Header', { matchCase: true })
    .find((match) => match.scope?.kind === 'headerFooter');
  expect(header).toBeDefined();
  expect(bob.editor.exec({ type: 'replaceMatch', match: header!, text: 'Clause' }).ok).toBe(true);
  flush();
  peers.resume();
  await wait(EARLY_MS);
  expect(shown(alice)).toEqual(before);
  await both('body typing beside a header edit');
  expect(shown(alice)).toHaveLength(13);

  // Undo of Alice's typing on Alice, then redo, converge on both peers.
  expect(alice.editor.exec({ type: 'undo' }).ok).toBe(true);
  await both('undo');
  expect(alice.editor.exec({ type: 'redo' }).ok).toBe(true);
  await both('redo');

  // Bob deletes the note reference while Alice types a match early. Both peers drop the note.
  peers.pause();
  before = shown(alice);
  typeBody(alice, 35, 0, 'clause ');
  const cite = bob.editor.surface!.session.paragraphIds()[3]!;
  expect(
    bob.editor.exec({
      type: 'setSelection',
      range: { anchor: { paragraphId: cite, offset: 4 }, head: { paragraphId: cite, offset: 5 } },
    }).ok
  ).toBe(true);
  expect(bob.editor.exec({ type: 'deleteText' }).ok).toBe(true);
  flush();
  peers.resume();
  await wait(EARLY_MS);
  expect(shown(alice)).toEqual(before);
  await both('reference deletion beside body typing');
  expect(shown(alice).some((address) => address.includes('footnotes'))).toBe(false);

  // A saved copy reopens with the same results.
  const reopened = mount(new Uint8Array(await alice.editor.save()), 'Reader');
  expect(shown(reopened)).toEqual(shown(alice));
}, 30_000);

// A table holds the note reference. Text edits in and after the table keep the answer of the
// header and the note, and a concurrent deletion of the reference in the cell drops the note.
test('Find on two peers with a note reference in a table cell', async () => {
  const peers = await harness.pair(fixture(true));
  const alice = mount(peers.alice.room.document, 'Alice', peers.alice);
  const bob = mount(peers.bob.room.document, 'Bob', peers.bob);
  const both = async (label: string) => {
    peers.alice.room.session.flushPendingJournals();
    peers.bob.room.session.flushPendingJournals();
    await settle();
    for (const side of [alice, bob])
      expect({ label, shown: shown(side) }).toEqual({ label, shown: fresh(side) });
    expect(shown(alice)).toEqual(shown(bob));
  };
  await both('open');
  // 8 body matches, the cell, the header and the note.
  expect(shown(alice)).toHaveLength(11);
  const reference = () => collectNoteReferences(bob.editor.surface!.session.part())[0];
  const ids = () => alice.editor.surface!.session.paragraphIds();
  const cell = ids()[3]!;
  expect(reference()?.paragraphId).not.toBe(cell);
  // Alice types after the table and in the cell next to the cited cell.
  const earlyMatch = async (position: number, expected: number, label: string) => {
    const walks = spyOn(frames, 'searchStoryParagraphs');
    try {
      typeBody(alice, position, 0, 'clause ');
      await wait(EARLY_MS);
      expect(walks, label).not.toBeCalled();
      expect(shown(alice), label).toHaveLength(expected);
      expect(shown(alice), label).toEqual(fresh(alice));
    } finally {
      walks.mockRestore();
    }
    await both(label);
    expect(shown(alice), label).toHaveLength(expected);
  };
  await earlyMatch(40, 12, 'typing after the table');
  await earlyMatch(ids().indexOf(cell), 13, 'typing in a cell');

  // Bob deletes the reference in the cell while Alice types after the table.
  peers.pause();
  typeBody(alice, 50, 0, 'clause ');
  const hit = reference()!;
  const range = {
    anchor: { paragraphId: hit.paragraphId, offset: hit.atomOffset },
    head: { paragraphId: hit.paragraphId, offset: hit.atomOffset + 1 },
  };
  expect(bob.editor.exec({ type: 'setSelection', range }).ok).toBe(true);
  expect(bob.editor.exec({ type: 'deleteText' }).ok).toBe(true);
  peers.resume();
  await both('reference deletion in a cell beside body typing');
  expect(shown(alice).some((address) => address.includes('footnotes'))).toBe(false);

  // Undo and redo of Bob's deletion converge on both peers.
  expect(bob.editor.exec({ type: 'undo' }).ok).toBe(true);
  await both('undo');
  expect(shown(alice).some((address) => address.includes('footnotes'))).toBe(true);
  expect(bob.editor.exec({ type: 'redo' }).ok).toBe(true);
  await both('redo');
  expect(shown(alice).some((address) => address.includes('footnotes'))).toBe(false);
}, 30_000);
