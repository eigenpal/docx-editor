/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// Two participants suggest the deletion of table rows (`w:del` in `w:trPr`, CT_TrackChange,
// ECMA-376 Part 1, 17.13.5.12): all rows but one, and then that row too. Each row takes one mark,
// and accepting the marks on every row removes the table.

import { afterEach, expect, setSystemTime, test } from 'bun:test';
import { strFromU8, unzipSync } from 'fflate';
import {
  planRevisionBatch,
  validateTreeOp,
  writeOoxmlPackage,
  type TreeDocOp,
} from '@docx-editor.dev/core/store';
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
  { name: 'the last row is left', last: 0, kept: 4 },
  { name: 'the first row is left', last: 4, kept: 0 },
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
    // Bob types in a row that Alice deletes and in the row that is left, and deletes another row.
    harness.apply(bob, [typing(bob, 'r2'), typing(bob, `r${kept}`), deletion(bob, 3, 'Bob')]);
    resume();
    const both = { 1: 'Alice', 2: 'Alice', 3: 'Bob' };
    expectSaved(both);

    later();
    harness.apply(alice, [deletion(alice, last, 'Alice')]);
    const all = { ...both, [last]: 'Alice' };
    expectSaved(all);

    // Nobody can delete a row again.
    for (const peer of [alice, bob])
      expect(() => harness.apply(peer, [deletion(peer, 3, 'Bob')])).toThrow('unsupported-revision');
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
    // The reopened file saves the same text and marks, so the same rows can go.
    const reopened = loadPackage(file);
    expect(saved(writeOoxmlPackage(reopened))).toEqual(saved(file));
    const part = mainPart(reopened);
    const found: string[] = [];
    walk(part.root, (node) => {
      if (node.kind === 'table' || node.kind === 'tableRow') found.push(node.id);
    });
    const [tableId, ...rowIds] = found;
    const revision = { author: 'Carol' };
    const again = (row: number) =>
      validateTreeOp(part, {
        op: 'deleteTableRow',
        tableId: tableId!,
        rowId: rowIds[row]!,
        revision,
      });
    expect(again(kept)).toBeNull();
    expect(again(last)).toBe('unsupported-revision');
  });
}

for (const action of ['accept', 'reject'] as const)
  test(`row deletions that together cover the table: ${action}`, async () => {
    const { alice, bob, pause, resume } = await harness.pair(DOCUMENT);
    const rows = [0, 1, 2, 3, 4];
    later();
    pause();
    harness.apply(
      alice,
      rows.slice(0, 3).map((row) => deletion(alice, row, 'Alice'))
    );
    harness.apply(bob, [typing(bob, 'r1')]);
    harness.apply(
      bob,
      rows.slice(3).map((row) => deletion(bob, row, 'Bob'))
    );
    resume();
    harness.expectConverged(alice, bob);
    const file = () => saved(writeOoxmlPackage(alice.store.currentPackage()));
    const suggested = [
      'Before',
      'r0 deleted by Alice',
      'r1! deleted by Alice',
      'r2 deleted by Alice',
      'r3 deleted by Bob',
      'r4 deleted by Bob',
      'After',
    ];
    expect(file()).toEqual(suggested);

    later();
    const plan = planRevisionBatch(bob.store.bodyStore().part, action);
    expect(plan.result.skipped).toEqual([]);
    harness.apply(bob, plan.ops);
    harness.expectConverged(alice, bob);
    const decided = action === 'accept' ? 'BeforeAfter' : 'Beforer0r1!r2r3r4After';
    expect(file().join('')).toBe(decided);
    expect(ids(alice, 'table')).toHaveLength(action === 'accept' ? 0 : 1);

    expect(bob.room.session.undo()).toBe(true);
    harness.expectConverged(alice, bob);
    expect(file()).toEqual(suggested);
    expect(bob.room.session.redo()).toBe(true);
    harness.expectConverged(alice, bob);
    expect(file().join('')).toBe(decided);
  });

// `CT_Tc` (§17.4.65) can hold a table, and its rows share the deletion of the row around it.
test('a suggested deletion of a row with an inner table keeps concurrent work in both', async () => {
  const table = (rows: string) =>
    `<w:tbl><w:tblPr/><w:tblGrid><w:gridCol w:w="2000"/></w:tblGrid>${rows}</w:tbl>`;
  const tr = (content: string) => `<w:tr><w:tc>${content}</w:tc></w:tr>`;
  const innermost = table(tr(p('x0')));
  const inner = table(tr(p('i0')) + tr(innermost + p('i1')));
  const { alice, bob, pause, resume } = await harness.pair(
    zipDocument(p('Before') + table(tr(inner + p('r0')) + tr(p('r1'))) + p('After') + '<w:sectPr/>')
  );
  const deleted = (peer: Peer) => {
    const xml = strFromU8(
      unzipSync(writeOoxmlPackage(peer.store.currentPackage()))['word/document.xml']!
    );
    return xml.match(/<w:trPr><w:del /g)?.length ?? 0;
  };
  const texts = (peer: Peer) =>
    ids(peer, 'paragraph')
      .map((id) => {
        let text = '';
        walk(peer.store.bodyStore().part.root, (node) => {
          if (node.id === id) text = nodeText(node);
        });
        return text;
      })
      .filter((text) => text !== '');

  later();
  pause();
  harness.apply(alice, [deletion(alice, 0, 'Alice')]);
  harness.apply(bob, [typing(bob, 'r0'), typing(bob, 'i0'), typing(bob, 'x0'), typing(bob, 'r1')]);
  resume();
  harness.expectConverged(alice, bob);
  for (const peer of [alice, bob]) {
    expect(texts(peer).sort()).toEqual(['After', 'Before', 'i0!', 'i1', 'r0!', 'r1!', 'x0!']);
    // The outer row, two inner rows, and the row inside one of them.
    expect(deleted(peer)).toBe(4);
  }

  // Alice's undo takes back every mark and leaves the text that Bob typed.
  expect(alice.room.session.undo()).toBe(true);
  harness.expectConverged(alice, bob);
  expect(deleted(bob)).toBe(0);
  expect(texts(bob)).toContain('x0!');
  expect(alice.room.session.redo()).toBe(true);
  harness.expectConverged(alice, bob);
  expect(deleted(bob)).toBe(4);

  const plan = planRevisionBatch(bob.store.bodyStore().part, 'accept');
  expect(plan.result.skipped).toEqual([]);
  harness.apply(bob, [...plan.ops]);
  harness.expectConverged(alice, bob);
  expect(ids(alice, 'tableRow')).toHaveLength(1);
  expect(texts(alice)).toEqual(['Before', 'r1!', 'After']);
});
