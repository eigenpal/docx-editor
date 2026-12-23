/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// Two participants suggest the deletion of all table rows but one (`w:del` in `w:trPr`,
// CT_TrackChange, ECMA-376 Part 1, 17.13.5.12). The one row that stays is at the other end of the
// table from the last deletion, so that deletion must look past the marks of both participants.

import { afterEach, expect, setSystemTime, test } from 'bun:test';
import { strFromU8, unzipSync } from 'fflate';
import { validateTreeOp, writeOoxmlPackage, type TreeDocOp } from '@docx-editor.dev/core/store';
import {
  createPeerHarness,
  nodeText,
  walk,
  zipDocument,
  type Peer,
} from './document-peer-support.ts';
import { loadPackage, mainPart } from './document-support.ts';

const harness = createPeerHarness('tracked-row-deletes', { offlineEditing: true });
afterEach(() => {
  harness.cleanup();
  setSystemTime();
});

let now = 1_800_000_000_000;
/** Move past the shared undo manager's capture window, so the next edit is its own step. */
function later(): void {
  now += 2_000;
  setSystemTime(new Date(now));
}

const p = (text: string) => `<w:p><w:r><w:t>${text}</w:t></w:r></w:p>`;
const DOCUMENT = zipDocument(
  p('Before') +
    '<w:tbl><w:tblPr/><w:tblGrid><w:gridCol w:w="2000"/></w:tblGrid>' +
    [0, 1, 2, 3, 4].map((row) => `<w:tr><w:tc>${p(`r${row}`)}</w:tc></w:tr>`).join('') +
    `</w:tbl>${p('After')}<w:sectPr/>`
);

function ids(peer: Peer, kind: 'table' | 'tableRow' | 'paragraph', text?: string): string[] {
  const found: string[] = [];
  walk(peer.store.bodyStore().part.root, (node) => {
    if (node.kind === kind && (text === undefined || nodeText(node) === text)) found.push(node.id);
  });
  return found;
}

const deletion = (peer: Peer, row: number, author: string): TreeDocOp => ({
  op: 'deleteTableRow',
  tableId: ids(peer, 'table')[0]!,
  rowId: ids(peer, 'tableRow')[row]!,
  revision: { author, date: '2026-10-01T00:00:00Z' },
});

const typing = (peer: Peer, text: string): TreeDocOp => ({
  op: 'insertText',
  paragraphId: ids(peer, 'paragraph', text)[0]!,
  offset: text.length,
  text: '!',
});

/** The `w:id` of a row's deletion in the open document. A save can write a different ID. */
function liveId(peer: Peer, row: number): string | undefined {
  const rowId = ids(peer, 'tableRow')[row];
  let id: string | undefined;
  walk(peer.store.bodyStore().part.root, (tableRow) => {
    if (tableRow.id !== rowId) return;
    walk(tableRow, (node) => {
      if (node.kind !== 'textValue' && node.localName === 'del')
        id = node.attributes.find(({ localName }) => localName === 'id')?.value;
    });
  });
  return id;
}

/** The saved body, read from the XML text: the paragraph text, and who deleted each row. */
function saved(bytes: Uint8Array): string[] {
  const xml = strFromU8(unzipSync(bytes)['word/document.xml']!);
  return xml
    .slice(xml.indexOf('<w:body>'), xml.indexOf('<w:sectPr'))
    .split(/(?=<w:tr>)|<\/w:tr>/)
    .map((piece) => {
      const text = [...piece.matchAll(/<w:t(?: [^>]*)?>([^<]*)</g)].map((match) => match[1]);
      const author = /<w:trPr>.*<w:del [^>]*w:author="(\w+)".*<\/w:trPr>/.exec(piece)?.[1];
      return text.join('') + (author ? ` deleted by ${author}` : '');
    })
    .filter((line) => line !== '');
}

for (const { name, last, kept } of [
  { name: 'the last row stays', last: 0, kept: 4 },
  { name: 'the first row stays', last: 4, kept: 0 },
]) {
  test(`suggested row deletions by two participants: ${name}`, async () => {
    const { alice, bob, pause, resume } = await harness.pair(DOCUMENT);
    const rows = ids(alice, 'tableRow');
    expect(new Set(rows).size).toBe(5);
    const bytes = (peer: Peer) => writeOoxmlPackage(peer.store.currentPackage());
    const expectSaved = (deleted: Record<number, string>) => {
      harness.expectConverged(alice, bob);
      for (const peer of [alice, bob]) {
        expect(ids(peer, 'tableRow')).toEqual(rows);
        expect(saved(bytes(peer))).toEqual([
          'Before',
          ...rows.map((_, row) => {
            const text = row === 2 || row === kept ? `r${row}!` : `r${row}`;
            return deleted[row] ? `${text} deleted by ${deleted[row]}` : text;
          }),
          'After',
        ]);
      }
    };

    later();
    pause();
    harness.apply(alice, [deletion(alice, 1, 'Alice'), deletion(alice, 2, 'Alice')]);
    // Bob types in a row that Alice deletes and in the row that stays, and deletes another row.
    harness.apply(bob, [typing(bob, 'r2'), typing(bob, `r${kept}`), deletion(bob, 3, 'Bob')]);
    resume();
    const both = { 1: 'Alice', 2: 'Alice', 3: 'Bob' };
    expectSaved(both);

    later();
    harness.apply(alice, [deletion(alice, last, 'Alice')]);
    const all = { ...both, [last]: 'Alice' };
    expectSaved(all);

    // Nobody can delete the row that stays, or delete a row again.
    for (const peer of [alice, bob]) {
      expect(() => harness.apply(peer, [deletion(peer, kept, 'Bob')])).toThrow('block-required');
      expect(() => harness.apply(peer, [deletion(peer, 3, 'Bob')])).toThrow('unsupported-revision');
    }
    expectSaved(all);

    expect(alice.room.session.undo()).toBe(true);
    expectSaved(both);
    expect(alice.room.session.undo()).toBe(true);
    expectSaved({ 3: 'Bob' });
    expect(alice.room.session.redo()).toBe(true);
    expectSaved(both);
    expect(alice.room.session.redo()).toBe(true);
    expectSaved(all);

    // These edits name no actor, so both participants used one revision ID offline.
    // The saved file gives each row its own ID.
    expect(liveId(bob, 1)).toBeDefined();
    expect(liveId(bob, 3)).toBe(liveId(bob, 1));
    const file = bytes(bob);
    const marks = strFromU8(unzipSync(file)['word/document.xml']!).matchAll(
      /<w:trPr><w:del [^>]*w:id="(\d+)"/g
    );
    expect(new Set([...marks].map((match) => match[1])).size).toBe(4);
    // The reopened file saves the same text and marks, so the same row must stay.
    const reopened = loadPackage(file);
    expect(saved(writeOoxmlPackage(reopened))).toEqual(saved(file));
    const part = mainPart(reopened);
    const found: string[] = [];
    walk(part.root, (node) => {
      if (node.kind === 'table' || node.kind === 'tableRow') found.push(node.id);
    });
    const [tableId, ...rowIds] = found;
    const revision = { author: 'Carol' };
    expect(
      validateTreeOp(part, {
        op: 'deleteTableRow',
        tableId: tableId!,
        rowId: rowIds[kept]!,
        revision,
      })
    ).toBe('block-required');
  });
}
