/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// Text typed after a table command that adds cells, between two collaborating editors.
//
// The command puts the caret in a new cell (`w:tc`, `CT_Tc`, ECMA-376 Part 1 17.4.65) of a new
// row (`w:tr`, `CT_Row`, 17.4.78) or column. The session renames the new cells when it installs
// shared state, so the caret must follow that rename: typed text lands in the new cell on both
// participants, in either client order, in the body and in a header, through concurrent edits,
// undo and redo, reconnect, a late joiner, and save and reopen. Typing at a caret whose paragraph
// is gone is refused with a reason, never answered with a success that changed nothing.
import { afterEach, expect, test } from 'bun:test';
import { strToU8, zipSync } from 'fflate';
import { applyAwarenessUpdate, encodeAwarenessUpdate } from 'y-protocols/awareness';
import { createDocxEditor } from '@docx-editor.dev/core/editor';
import { writeOoxmlPackage, type OoxmlNode, type OoxmlPackage } from '@docx-editor.dev/core/store';
import { createKeyDownHandler } from '../../../../core/src/editor/surface-input.ts';
import { collaborationModule } from '../collaboration-module.ts';
import {
  CT,
  OD,
  R,
  REL,
  W,
  createPeerHarness,
  nodeText,
  zipDocument,
} from './document-peer-support.ts';
import { packageFingerprint, saveReopenDigest } from './document-support.ts';

const harness = createPeerHarness('table-insert-caret-room', { offlineEditing: true });
type Editor = ReturnType<typeof createDocxEditor>;
const editors: Editor[] = [];
afterEach(() => {
  for (const editor of editors.splice(0)) editor.destroy();
  harness.cleanup();
});

const paragraph = (text: string) => `<w:p><w:r><w:t xml:space="preserve">${text}</w:t></w:r></w:p>`;
const cell = (text: string) =>
  `<w:tc><w:tcPr><w:tcW w:w="2000" w:type="dxa"/></w:tcPr>${paragraph(text)}</w:tc>`;
/** A 2x2 table A1 B1 / A2 B2. Paragraph indexes: A1 0, B1 1, A2 2, B2 3. */
const TABLE =
  '<w:tbl><w:tblGrid><w:gridCol w:w="2000"/><w:gridCol w:w="2000"/></w:tblGrid>' +
  `<w:tr>${cell('A1')}${cell('B1')}</w:tr><w:tr>${cell('A2')}${cell('B2')}</w:tr></w:tbl>`;
const HEADER_R_ID = 'rId7';

function headerDocument(): Uint8Array {
  return zipSync({
    '[Content_Types].xml': strToU8(
      `<Types xmlns="${CT}">` +
        '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
        '<Default Extension="xml" ContentType="application/xml"/>' +
        '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>' +
        '<Override PartName="/word/header1.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.header+xml"/>' +
        '</Types>'
    ),
    '_rels/.rels': strToU8(
      `<Relationships xmlns="${REL}"><Relationship Id="rId1" Type="${OD}" Target="word/document.xml"/></Relationships>`
    ),
    'word/_rels/document.xml.rels': strToU8(
      `<Relationships xmlns="${REL}"><Relationship Id="${HEADER_R_ID}" Type="${R}/header" Target="header1.xml"/></Relationships>`
    ),
    'word/document.xml': strToU8(
      `<w:document xmlns:w="${W}" xmlns:r="${R}"><w:body>${paragraph('Body')}` +
        `<w:sectPr><w:headerReference w:type="default" r:id="${HEADER_R_ID}"/></w:sectPr></w:body></w:document>`
    ),
    'word/header1.xml': strToU8(`<w:hdr xmlns:w="${W}">${TABLE}${paragraph('')}</w:hdr>`),
  });
}

async function room(bytes: Uint8Array = zipDocument(`${TABLE}${paragraph('End')}<w:sectPr/>`)) {
  const peers = await harness.pair(bytes);
  const [alice, bob] = [peers.alice, peers.bob].map((peer) => {
    peer.detach();
    const editor = createDocxEditor({
      container: document.createElement('div'),
      document: peer.room.document,
      modules: [collaborationModule({ session: peer.room.session })],
    });
    editors.push(editor);
    return editor;
  }) as [Editor, Editor];
  const flush = () => {
    peers.alice.room.session.flushPendingJournals();
    peers.bob.room.session.flushPendingJournals();
  };
  /** Both participants hold the same package, and it reopens to the same document. */
  const converge = () => {
    flush();
    const left = alice.surface!.session.currentPackage();
    const right = bob.surface!.session.currentPackage();
    expect(packageFingerprint(right)).toBe(packageFingerprint(left));
    expect(saveReopenDigest(right)).toEqual(saveReopenDigest(left));
  };
  return { peers, alice, bob, flush, converge };
}

/** Put a collapsed caret in the story paragraph at `index`. */
function caret(editor: Editor, index: number, offset: number) {
  const paragraphId = [...editor.surface!.session.paragraphIds()][index]!;
  editor.surface!.setSelection({ anchor: { paragraphId, offset }, head: { paragraphId, offset } });
}

function children(node: OoxmlNode): readonly OoxmlNode[] {
  return node.kind === 'textValue' ? [] : node.children;
}

/** The cell texts of the first table in a part, row by row. */
function grid(pkg: OoxmlPackage, partName = '/word/document.xml'): string[][] {
  const rows: string[][] = [];
  const visit = (node: OoxmlNode): boolean => {
    if (node.kind === 'table') {
      for (const row of children(node).filter((child) => child.kind === 'tableRow')) {
        rows.push(
          children(row)
            .filter((c) => c.kind === 'tableCell')
            .map(nodeText)
        );
      }
      return true;
    }
    return children(node).some(visit);
  };
  visit(pkg.parts.get(partName)!.root);
  return rows;
}

const gridOf = (editor: Editor, partName?: string) =>
  grid(editor.surface!.session.currentPackage(), partName);

function tab(editor: Editor) {
  createKeyDownHandler(editor.surface!)({
    key: 'Tab',
    preventDefault: () => {},
    shiftKey: false,
    ctrlKey: false,
    metaKey: false,
    altKey: false,
  } as KeyboardEvent);
}

interface Case {
  readonly name: string;
  /** Run the command from a caret in A1 (paragraph 0) or B2 (paragraph 3). */
  readonly run: (editor: Editor) => void;
  readonly expected: string[][];
}

const CASES: readonly Case[] = [
  {
    name: 'insert row below',
    run: (editor) => {
      caret(editor, 0, 1);
      expect(editor.exec({ type: 'insertRow', where: 'below' })).toEqual({
        ok: true,
        changed: true,
      });
    },
    expected: [
      ['A1', 'B1'],
      ['New!', ''],
      ['A2', 'B2'],
    ],
  },
  {
    name: 'insert row above',
    run: (editor) => {
      caret(editor, 3, 1);
      expect(editor.exec({ type: 'insertRow', where: 'above' }).ok).toBe(true);
    },
    expected: [
      ['A1', 'B1'],
      ['New!', ''],
      ['A2', 'B2'],
    ],
  },
  {
    name: 'insert column right',
    run: (editor) => {
      caret(editor, 0, 1);
      expect(editor.exec({ type: 'insertColumn', where: 'right' }).ok).toBe(true);
    },
    expected: [
      ['A1', 'New!', 'B1'],
      ['A2', '', 'B2'],
    ],
  },
  {
    // The caret goes to the new column's first cell, whichever row the command ran from.
    name: 'insert column left',
    run: (editor) => {
      caret(editor, 3, 1);
      expect(editor.exec({ type: 'insertColumn', where: 'left' }).ok).toBe(true);
    },
    expected: [
      ['A1', 'New!', 'B1'],
      ['A2', '', 'B2'],
    ],
  },
  {
    name: 'Tab in the last cell',
    run: (editor) => {
      caret(editor, 3, 2);
      tab(editor);
    },
    expected: [
      ['A1', 'B1'],
      ['A2', 'B2'],
      ['New!', ''],
    ],
  },
];

for (const actor of ['alice', 'bob'] as const) {
  for (const testCase of CASES) {
    test(`${testCase.name} by ${actor}: typed text lands in the new cell on both participants`, async () => {
      const r = await room();
      const editor = r[actor];
      testCase.run(editor);
      // The command answer and the typed text agree: the edit lands, it is never dropped.
      expect(editor.exec({ type: 'insertText', text: 'New' })).toEqual({ ok: true, changed: true });
      editor.surface!.type('!');
      r.converge();
      expect(gridOf(r.alice)).toEqual(testCase.expected);
      expect(gridOf(r.bob)).toEqual(testCase.expected);
    });
  }
}

test('a table inserted in a session takes the typed text in its first cell', async () => {
  const r = await room(zipDocument(`${paragraph('Intro')}<w:sectPr/>`));
  caret(r.bob, 0, 5);
  expect(r.bob.exec({ type: 'insertTable', rows: 2, cols: 2 }).ok).toBe(true);
  expect(r.bob.exec({ type: 'insertText', text: 'First' })).toEqual({ ok: true, changed: true });
  r.converge();
  expect(gridOf(r.alice)).toEqual([
    ['First', ''],
    ['', ''],
  ]);
});

test('a header table row takes the typed text on both participants', async () => {
  const r = await room(headerDocument());
  expect(r.alice.surface!.enterHeaderFooter({ rId: HEADER_R_ID })).toBe(true);
  const a1 = r.alice.findMatches('A1').find((match) => match.scope?.kind === 'headerFooter')!;
  r.alice.surface!.setSelection({
    anchor: { paragraphId: a1.blockId, offset: 1 },
    head: { paragraphId: a1.blockId, offset: 1 },
  });
  expect(r.alice.exec({ type: 'insertRow', where: 'below' }).ok).toBe(true);
  expect(r.alice.exec({ type: 'insertText', text: 'Head' })).toEqual({ ok: true, changed: true });
  r.converge();
  const expected = [
    ['A1', 'B1'],
    ['Head', ''],
    ['A2', 'B2'],
  ];
  expect(gridOf(r.alice, '/word/header1.xml')).toEqual(expected);
  expect(gridOf(r.bob, '/word/header1.xml')).toEqual(expected);
});

test('text typed after a pasted table lands after it on both participants', async () => {
  const r = await room(zipDocument(`${paragraph('Intro')}<w:sectPr/>`));
  caret(r.alice, 0, 5);
  r.alice.surface!.pasteRich('a\tb', '<table><tr><td>a</td><td>b</td></tr></table>');
  expect(r.alice.exec({ type: 'insertText', text: 'X' })).toEqual({ ok: true, changed: true });
  r.converge();
  // The caret ends after the pasted content: the paragraph after the table.
  expect(r.bob.surface!.session.bodyText()).toBe('Intro\na\nb\nX');
  expect(gridOf(r.alice)).toEqual([['a', 'b']]);
});

test('a new row converges through concurrent typing, history, reconnect, and a late joiner', async () => {
  const r = await room();
  // Apart: Alice adds a row and types in it while Bob types in A1.
  r.peers.pause();
  caret(r.alice, 0, 2);
  expect(r.alice.exec({ type: 'insertRow', where: 'below' }).ok).toBe(true);
  r.alice.surface!.type('Alice');
  caret(r.bob, 0, 2);
  r.bob.surface!.type(' Bob');
  r.flush();
  r.peers.resume();
  r.converge();
  const together = [
    ['A1 Bob', 'B1'],
    ['Alice', ''],
    ['A2', 'B2'],
  ];
  expect(gridOf(r.bob)).toEqual(together);

  // Undo removes the typed text, then the row; redo puts both back, on both participants.
  expect(r.alice.exec({ type: 'undo' }).ok).toBe(true);
  r.converge();
  expect(gridOf(r.bob)).toEqual([
    ['A1 Bob', 'B1'],
    ['', ''],
    ['A2', 'B2'],
  ]);
  expect(r.alice.exec({ type: 'undo' }).ok).toBe(true);
  r.converge();
  expect(gridOf(r.bob)).toEqual([
    ['A1 Bob', 'B1'],
    ['A2', 'B2'],
  ]);
  expect(r.alice.exec({ type: 'redo' }).ok).toBe(true);
  expect(r.alice.exec({ type: 'redo' }).ok).toBe(true);
  r.converge();
  expect(gridOf(r.bob)).toEqual(together);

  // Typing after the redo goes where the redo left the caret: the end of the restored text.
  r.alice.surface!.type('Z');
  r.converge();
  expect(gridOf(r.bob)[1]![0]).toBe('AliceZ');
  // Bob sees Alice's caret in the new row's first cell.
  applyAwarenessUpdate(
    r.peers.bob.awareness,
    encodeAwarenessUpdate(r.peers.alice.awareness, [r.peers.alice.ydoc.clientID]),
    'test'
  );
  const remote = r.peers.bob.room.session.remoteSelections()[0]!;
  const aliceCell = r.bob.findMatches('AliceZ')[0]!;
  expect(remote.head).toMatchObject({ nodeId: aliceCell.blockId, offset: 6 });
  together[1]![0] = 'AliceZ';

  const late = await harness.join(r.peers.alice, 'late-peer');
  expect(grid(late.store.currentPackage())).toEqual(together);
  expect(saveReopenDigest(late.store.currentPackage())).toEqual(
    saveReopenDigest(r.alice.surface!.session.currentPackage())
  );
  const reopened = createDocxEditor({
    container: document.createElement('div'),
    document: writeOoxmlPackage(r.bob.surface!.session.currentPackage()),
  });
  editors.push(reopened);
  expect(gridOf(reopened)).toEqual(together);
});

test('a row one participant deletes while the other types in it converges', async () => {
  const r = await room();
  caret(r.bob, 0, 2);
  expect(r.bob.exec({ type: 'insertRow', where: 'below' }).ok).toBe(true);
  r.converge();
  r.peers.pause();
  r.bob.surface!.type('Typed');
  caret(r.alice, 2, 0);
  expect(r.alice.exec({ type: 'deleteRow' }).ok).toBe(true);
  r.flush();
  r.peers.resume();
  r.converge();
  // Both participants show the same rows; the deletion and the typing merge the same way.
  expect(gridOf(r.alice)).toEqual(gridOf(r.bob));
  // The next row Bob adds still takes his typing.
  caret(r.bob, 0, 2);
  expect(r.bob.exec({ type: 'insertRow', where: 'below' }).ok).toBe(true);
  expect(r.bob.exec({ type: 'insertText', text: 'Again' })).toEqual({ ok: true, changed: true });
  r.converge();
  expect(gridOf(r.alice)[1]![0]).toBe('Again');
});

test('typing at a caret whose paragraph is gone is refused with a reason', async () => {
  const r = await room();
  const stale = '/word/document.xml#new:99';
  r.alice.surface!.setSelection({
    anchor: { paragraphId: stale, offset: 0 },
    head: { paragraphId: stale, offset: 0 },
  });
  const before = packageFingerprint(r.alice.surface!.session.currentPackage());
  const result = r.alice.exec({ type: 'insertText', text: 'Lost' });
  expect(result.ok).toBe(false);
  if (!result.ok) {
    expect(result.code).toBe('notFound');
    expect(result.reason).toContain('caret');
  }
  expect(r.alice.surface!.state().lastRejection).toBe(result.ok ? null : result.reason);
  expect(packageFingerprint(r.alice.surface!.session.currentPackage())).toBe(before);
});
