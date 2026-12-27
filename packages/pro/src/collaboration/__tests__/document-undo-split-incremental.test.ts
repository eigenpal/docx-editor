/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// Undo of a paragraph split stays an incremental materializer pass on every replica.
//
// A split adds a paragraph (`w:p`, `CT_P`, ECMA-376 §17.3.1.22) to its parent's child array.
// Its undo takes the paragraph out of that array and keeps the record, so the paragraph has
// no parent. The materializer read every parentless node as a lost concurrent part create,
// and took a full pass over the whole document on the undoing replica and on each receiver.
// In a long document that was one long task on each undo. The fixture puts a continuous
// section break (`w:type`, `CT_SectType`, §17.6.22, `ST_SectionMark` value `continuous`,
// §17.18.77) near the top, as in the reported document.
//
// After each step, both replicas converge, save and reopen the same way, and each shows the
// package that a cold full pass builds from its shared state.

import { afterEach, describe, expect, test } from 'bun:test';
import * as Y from 'yjs';
import { canonicalOoxmlFingerprint, type OoxmlPackage } from '@docx-editor.dev/core/store';
import {
  DocumentRegistry,
  PackageMaterializer,
  materializedNodeReads,
  type BlobBytesStore,
} from '../document/index.ts';
import { materializedPassCounts } from '../document/materialize.ts';
import {
  createPeerHarness,
  nodeText,
  walk,
  zipDocument,
  type Peer,
} from './document-peer-support.ts';
import { packageFingerprint, saveReopenDigest } from './document-support.ts';
import { readRoom } from '../compact/bridge.ts';

/** Owned by `document-session.ts`. Mirrored so the oracle reads the same shared blobs. */
const BLOBS_KEY = 'docx-package-blobs-v1';

const harness = createPeerHarness('document-undo-split-incremental');
afterEach(() => harness.cleanup());

const sectPr = (type?: string) => `<w:sectPr>${type ? `<w:type w:val="${type}"/>` : ''}</w:sectPr>`;

/** Paragraph 5 ends a section; paragraph 15 ends a continuous one. */
function longDocument(paragraphs: number): Uint8Array {
  const mark = (index: number) =>
    index === 5 ? sectPr() : index === 15 ? sectPr('continuous') : '';
  return zipDocument(
    Array.from(
      { length: paragraphs },
      (_, index) =>
        `<w:p>${mark(index) ? `<w:pPr>${mark(index)}</w:pPr>` : ''}` +
        `<w:r><w:t>p${index} text</w:t></w:r></w:p>`
    ).join('') + sectPr()
  );
}

/**
 * Paragraph 5 ends a section; the rest is one continuous section. Each other paragraph has
 * its own properties (`w:pPr`, `CT_PPr`, §17.3.1.26) and run properties (`w:rPr`, `CT_RPr`,
 * §17.3.2.28). A split copies the paragraph properties into the new paragraph, so its undo
 * takes the new paragraph out of the body and its properties out of the new paragraph.
 */
function formattedDocument(paragraphs: number): Uint8Array {
  const pPr = '<w:pPr><w:spacing w:after="120"/><w:jc w:val="both"/></w:pPr>';
  const rPr = '<w:rPr><w:sz w:val="22"/></w:rPr>';
  return zipDocument(
    Array.from({ length: paragraphs }, (_, index) =>
      index === 5
        ? `<w:p><w:pPr>${sectPr()}</w:pPr></w:p>`
        : `<w:p>${pPr}<w:r>${rPr}<w:t>p${index} text</w:t></w:r></w:p>`
    ).join('') + sectPr('continuous')
  );
}

function sharedBlobs(doc: Y.Doc): BlobBytesStore {
  const shared = doc.getMap<Uint8Array>(BLOBS_KEY);
  return {
    get: (digest: string) => shared.get(digest) ?? null,
    put: () => {
      throw new Error('the oracle never writes');
    },
  };
}

/** The package a new materializer with no node cache builds from `source`. */
function coldPackage(source: Y.Doc): OoxmlPackage {
  const fresh = new Y.Doc();
  const registry = new DocumentRegistry(fresh);
  registry.beginBulkLoad();
  Y.applyUpdate(fresh, readRoom(source, Y.encodeStateAsUpdate), 'oracle');
  registry.endBulkLoad();
  const materializer = new PackageMaterializer(registry, sharedBlobs(fresh));
  const result = materializer.rebuild();
  materializer.destroy();
  if (!result.ok) throw new Error(`cold rebuild failed: ${result.code}`);
  return result.package;
}

function expectSettled(alice: Peer, bob: Peer, step: string): void {
  harness.expectConverged(alice, bob);
  for (const peer of [alice, bob]) {
    const live = harness.packageOf(peer);
    const cold = coldPackage(peer.ydoc);
    const main = live.mainDocumentPart;
    expect(canonicalOoxmlFingerprint(live.parts.get(main)!), `${step}: main part`).toBe(
      canonicalOoxmlFingerprint(cold.parts.get(main)!)
    );
    expect(packageFingerprint(live), `${step}: package`).toBe(packageFingerprint(cold));
    expect(JSON.stringify(saveReopenDigest(live)), `${step}: save/reopen`).toBe(
      JSON.stringify(saveReopenDigest(cold))
    );
  }
}

function texts(peer: Peer): string[] {
  const shown: string[] = [];
  walk(peer.store.bodyStore().part.root, (node) => {
    if (node.kind === 'paragraph') shown.push(nodeText(node));
  });
  return shown;
}

/** Ends the open undo step, as a pause between two key presses does. */
function endStep(peer: Peer): void {
  (peer.room.session as unknown as { undoManager: Y.UndoManager }).undoManager.stopCapturing();
}

function enter(peer: Peer, index: number, offset: number): void {
  harness.apply(peer, [
    { op: 'splitParagraph', paragraphId: harness.paragraphIdAt(peer, index), offset },
  ]);
  endStep(peer);
}

/** Full passes and shared records read by both replicas while `step` runs. */
function cost(step: () => void): { readonly full: number; readonly reads: number } {
  const full = materializedPassCounts().full;
  const reads = materializedNodeReads();
  step();
  return { full: materializedPassCounts().full - full, reads: materializedNodeReads() - reads };
}

describe('undo of a paragraph split', () => {
  test('is incremental on both replicas, whatever the document length', async () => {
    const reads: number[] = [];
    for (const paragraphs of [200, 800]) {
      const { alice, bob } = await harness.pair(longDocument(paragraphs));
      const before = texts(alice);
      enter(alice, 2, 2);
      enter(alice, 2, 2);
      expectSettled(alice, bob, 'two splits');
      for (const step of ['first undo', 'second undo'] as const) {
        const spent = cost(() => expect(alice.room.session.undo()).toBe(true));
        expect(spent.full, step).toBe(0);
        reads.push(spent.reads);
        expectSettled(alice, bob, step);
      }
      expect(texts(alice)).toEqual(before);
      expect(texts(bob)).toEqual(before);
      for (const step of ['first redo', 'second redo'] as const) {
        expect(cost(() => expect(alice.room.session.redo()).toBe(true)).full, step).toBe(0);
        expectSettled(alice, bob, step);
      }
      expect(texts(bob)).toEqual(texts(alice));
      expect(texts(alice).length).toBe(before.length + 2);
      harness.cleanup();
    }
    // The records an undo reads do not grow with the document.
    expect(reads.slice(2)).toEqual(reads.slice(0, 2));
    for (const count of reads) expect(count).toBeLessThan(40);
  });

  test('is incremental when each paragraph has its own properties', async () => {
    const reads: number[] = [];
    for (const paragraphs of [200, 800]) {
      const { alice, bob } = await harness.pair(formattedDocument(paragraphs));
      const before = texts(alice);
      enter(alice, 9, 5);
      enter(alice, 10, 0);
      expectSettled(alice, bob, 'two splits');
      for (const step of ['first undo', 'second undo'] as const) {
        const spent = cost(() => expect(alice.room.session.undo()).toBe(true));
        expect(spent.full, step).toBe(0);
        reads.push(spent.reads);
        expectSettled(alice, bob, step);
      }
      expect(texts(alice)).toEqual(before);
      expect(texts(bob)).toEqual(before);
      for (const step of ['first redo', 'second redo'] as const) {
        expect(cost(() => expect(alice.room.session.redo()).toBe(true)).full, step).toBe(0);
        expectSettled(alice, bob, step);
      }
      expect(texts(bob)).toEqual(texts(alice));
      expect(texts(alice).length).toBe(before.length + 2);
      harness.cleanup();
    }
    expect(reads.slice(2)).toEqual(reads.slice(0, 2));
    for (const count of reads) expect(count).toBeLessThan(40);
  });

  test('converges with concurrent typing in the split paragraphs', async () => {
    const { alice, bob } = await harness.pair(longDocument(60));
    enter(alice, 2, 2);
    const original = harness.paragraphIdAt(bob, 2);
    const added = harness.paragraphIdAt(bob, 3);
    expectSettled(alice, bob, 'split');
    // Bob types into both halves while Alice's undo is on the wire.
    harness.apply(bob, [{ op: 'insertText', paragraphId: original, offset: 1, text: 'B' }]);
    harness.apply(bob, [{ op: 'insertText', paragraphId: added, offset: 0, text: 'C' }]);
    expect(alice.room.session.undo()).toBe(true);
    expectSettled(alice, bob, 'undo beside typing');
    const shown = texts(alice).join('|');
    expect(shown).toContain('B');
    expect(shown).toContain('C');
    expect(alice.room.session.redo()).toBe(true);
    expectSettled(alice, bob, 'redo beside typing');
  });

  test('converges when the other replica deletes the paragraph, with the relay paused', async () => {
    const { alice, bob, pause, resume } = await harness.pair(longDocument(60));
    enter(alice, 4, 1);
    expectSettled(alice, bob, 'split');
    const original = harness.paragraphIdAt(bob, 4);
    pause();
    harness.apply(bob, [{ op: 'deleteBlock', blockId: original }]);
    expect(alice.room.session.undo()).toBe(true);
    harness.apply(bob, [
      { op: 'insertText', paragraphId: harness.paragraphIdAt(bob, 0), offset: 0, text: 'Z' },
    ]);
    resume();
    expectSettled(alice, bob, 'reconnect');
    expect(texts(alice)[0]!.startsWith('Z')).toBe(true);
  });

  test('is incremental for two splits in the middle of the document', async () => {
    const { alice, bob } = await harness.pair(longDocument(800));
    const before = texts(alice);
    enter(alice, 400, 3);
    enter(alice, 401, 0);
    expectSettled(alice, bob, 'two splits in the middle');
    for (const step of ['first undo', 'second undo'] as const) {
      const spent = cost(() => expect(alice.room.session.undo()).toBe(true));
      expect(spent.full, step).toBe(0);
      expect(spent.reads, step).toBeLessThan(40);
      expectSettled(alice, bob, step);
    }
    expect(texts(bob)).toEqual(before);
    for (const step of ['first redo', 'second redo'] as const) {
      expect(cost(() => expect(alice.room.session.redo()).toBe(true)).full, step).toBe(0);
      expectSettled(alice, bob, step);
    }
    expect(texts(bob).length).toBe(before.length + 2);
  });

  test('converges when the other replica deletes the new paragraph during the undo', async () => {
    const { alice, bob, pause, resume } = await harness.pair(longDocument(60));
    enter(alice, 4, 1);
    enter(alice, 4, 1);
    expectSettled(alice, bob, 'two splits');
    const added = harness.paragraphIdAt(bob, 5);
    pause();
    harness.apply(bob, [{ op: 'deleteBlock', blockId: added }]);
    expect(alice.room.session.undo()).toBe(true);
    resume();
    expectSettled(alice, bob, 'undo beside a delete');
    expect(alice.room.session.undo()).toBe(true);
    expectSettled(alice, bob, 'second undo');
    expect(alice.room.session.redo()).toBe(true);
    expectSettled(alice, bob, 'redo');
    expect(texts(bob)).toEqual(texts(alice));
  });

  test('is incremental and correct for splits inside table cells', async () => {
    const cell = (text: string) => `<w:tc><w:p><w:r><w:t>${text}</w:t></w:r></w:p></w:tc>`;
    const { alice, bob } = await harness.pair(
      zipDocument(
        '<w:p><w:r><w:t>Before</w:t></w:r></w:p>' +
          `<w:tbl><w:tblPr/><w:tblGrid><w:gridCol w:w="4000"/><w:gridCol w:w="4000"/></w:tblGrid><w:tr>${cell('Left cell')}${cell('Right cell')}</w:tr></w:tbl>` +
          '<w:p><w:r><w:t>After</w:t></w:r></w:p>' +
          sectPr()
      )
    );
    const before = texts(alice);
    enter(alice, 1, 4);
    enter(bob, 2, 5);
    expectSettled(alice, bob, 'splits in both cells');
    expect(cost(() => expect(alice.room.session.undo()).toBe(true)).full).toBe(0);
    expectSettled(alice, bob, 'undo in a cell');
    expect(bob.room.session.undo()).toBe(true);
    expectSettled(alice, bob, 'other replica undo in a cell');
    expect(texts(alice)).toEqual(before);
  });
});
