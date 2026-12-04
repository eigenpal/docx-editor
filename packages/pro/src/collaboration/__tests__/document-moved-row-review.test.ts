/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// A tracked table row move in the form other DOCX applications write (moved paragraph marks,
// `CT_TrackChange`, 17.13.5.21 and 17.13.5.26, and move containers, 17.13.5.24 and 17.13.5.28),
// decided in a collaboration room. Accepting removes the source row and rejecting removes the
// destination row, or the destination table at a table edge. Both replicas converge through
// concurrent edits in the affected rows in either client order, single and bulk decisions,
// undo, redo, and save and reopen.
import { afterAll, expect, test } from 'bun:test';
import { GlobalRegistrator } from '@happy-dom/global-registrator';
import { createDocxEditor, type DocxEditorInstance } from '@docx-editor.dev/core/editor';
import { canonicalOoxmlFingerprint, readOoxmlPackage } from '@docx-editor.dev/core/store';
import { collaborationModule, reviewModule } from '../../index';
import { createPeerHarness, zipDocument, type Peer } from './document-peer-support';

const registered = !GlobalRegistrator.isRegistered;
if (registered) GlobalRegistrator.register();
afterAll(() => {
  if (registered) GlobalRegistrator.unregister();
});

let nextId = 1;
const stamp = () => `w:id="${nextId++}" w:author="Ada" w:date="2026-03-01T10:00:00Z"`;
const run = (text: string) => `<w:r><w:t xml:space="preserve">${text}</w:t></w:r>`;
const tc = (body: string) =>
  `<w:tc><w:tcPr><w:tcW w:w="3000" w:type="dxa"/></w:tcPr>${body}</w:tc>`;
const plainRow = (a: string, b: string) =>
  `<w:tr>${tc(`<w:p>${run(a)}</w:p>`)}${tc(`<w:p>${run(b)}</w:p>`)}</w:tr>`;
const movedRow = (half: 'moveFrom' | 'moveTo', a: string, b: string) => {
  const range = nextId++;
  const cell = (text: string, start: string) =>
    tc(
      `<w:p><w:pPr><w:rPr><w:${half} ${stamp()}/></w:rPr></w:pPr>${start}<w:${half} ${stamp()}>${run(text)}</w:${half}></w:p>`
    );
  const start = `<w:${half}RangeStart w:id="${range}" w:author="Ada" w:date="2026-03-01T10:00:00Z" w:name="move1"/>`;
  return `<w:tr>${cell(a, start)}${cell(b, '')}</w:tr><w:${half}RangeEnd w:id="${range}"/>`;
};
const table = (rows: string) =>
  `<w:tbl><w:tblPr><w:tblW w:w="6000" w:type="dxa"/></w:tblPr><w:tblGrid><w:gridCol w:w="3000"/><w:gridCol w:w="3000"/></w:tblGrid>${rows}</w:tbl>`;
// R2 moved above R1, inside the table.
const INSIDE =
  `<w:p>${run('Before')}</w:p>` +
  table(
    movedRow('moveTo', 'R2a', 'R2b') +
      plainRow('R1a', 'R1b') +
      movedRow('moveFrom', 'R2a', 'R2b') +
      plainRow('R3a', 'R3b')
  ) +
  `<w:p>${run('After')}</w:p>`;
// R1 moved up out of the table as a table of its own.
const EDGE =
  table(movedRow('moveTo', 'R1a', 'R1b')) +
  `<w:p>${run('Between')}</w:p>` +
  table(movedRow('moveFrom', 'R1a', 'R1b') + plainRow('R2a', 'R2b')) +
  `<w:p>${run('After')}</w:p>`;

const ORDERS = { 'Alice first': { alice: 1, bob: 2 }, 'Bob first': { alice: 2, bob: 1 } };
type Order = keyof typeof ORDERS;

const queue = (editor: DocxEditorInstance) =>
  editor
    .getReviewItems({ pairReplacements: false, placement: false })
    .filter((entry) => entry.item.kind !== 'comment');

async function room(order: Order, body: string) {
  const harness = createPeerHarness('moved-row-review', { offlineEditing: true }, ORDERS[order]);
  const pair = await harness.pair(zipDocument(body));
  const mount = (peer: Peer, author: string) => {
    peer.detach();
    const container = document.createElement('div');
    document.body.appendChild(container);
    const editor = createDocxEditor({
      container,
      author,
      document: peer.room.document,
      modules: [reviewModule(), collaborationModule({ session: peer.room.session })],
    });
    return {
      peer,
      editor,
      close() {
        editor.destroy();
        container.remove();
      },
    };
  };
  const peers = [mount(pair.alice, 'Alice'), mount(pair.bob, 'Bob')] as const;
  const sync = () => {
    for (const { peer } of peers) peer.room.session.flushPendingJournals();
  };
  return {
    peers,
    sync,
    concurrently(alice: () => void, bob: () => void) {
      pair.pause();
      alice();
      bob();
      sync();
      pair.resume();
      sync();
    },
    close() {
      for (const peer of peers) peer.close();
      harness.cleanup();
    },
  };
}
type Room = Awaited<ReturnType<typeof room>>;

async function savedXml(editor: DocxEditorInstance): Promise<string> {
  const loaded = readOoxmlPackage(new Uint8Array(await editor.save()));
  if (!loaded.ok) throw new Error(loaded.reason);
  return canonicalOoxmlFingerprint(loaded.package.parts.get(loaded.package.mainDocumentPart)!);
}

/** The saved body as blocks: `P:text` or `T[row|row]`, cell texts joined by `,`. */
async function shapeOf(editor: DocxEditorInstance): Promise<string[]> {
  const loaded = readOoxmlPackage(new Uint8Array(await editor.save()));
  if (!loaded.ok) throw new Error(loaded.reason);
  const { serializeOoxmlPart } = await import('@docx-editor.dev/core/store');
  const xml = serializeOoxmlPart(loaded.package.parts.get(loaded.package.mainDocumentPart)!);
  const text = (s: string) =>
    [...s.matchAll(/<w:t[^>]*>([^<]*)<\/w:t>/g)].map((m) => m[1]).join('');
  const body = xml.slice(xml.indexOf('<w:body>'), xml.lastIndexOf('<w:sectPr'));
  return [...body.matchAll(/<w:tbl>.*?<\/w:tbl>|<w:p[ >].*?<\/w:p>|<w:p\/>/g)].map((block) =>
    block[0].startsWith('<w:tbl>')
      ? `T[${[...block[0].matchAll(/<w:tr[ >].*?<\/w:tr>/g)]
          .map((row) => [...row[0].matchAll(/<w:tc>.*?<\/w:tc>/g)].map((c) => text(c[0])).join(','))
          .join('|')}]`
      : `P:${text(block[0])}`
  );
}

/** Both replicas hold one tree and list one queue. Answers the saved shape. */
async function converged(r: Room): Promise<string[]> {
  const [alice, bob] = r.peers;
  for (const { peer } of r.peers) expect(peer.room.session.statusSnapshot().status).toBe('ready');
  expect(await savedXml(alice.editor)).toBe(await savedXml(bob.editor));
  expect(queue(alice.editor).map((entry) => entry.key)).toEqual(
    queue(bob.editor).map((entry) => entry.key)
  );
  return shapeOf(alice.editor);
}

/** What a fresh editor shows for `editor`'s saved bytes: its shape and its pending changes. */
async function reopened(editor: DocxEditorInstance): Promise<[string[], number]> {
  const container = document.createElement('div');
  document.body.appendChild(container);
  const fresh = createDocxEditor({
    container,
    document: new Uint8Array(await editor.save()),
    modules: [reviewModule()],
  });
  try {
    return [await shapeOf(fresh), queue(fresh).length];
  } finally {
    fresh.destroy();
    container.remove();
  }
}

/** Type at the start of the paragraph at `index` in document order. */
const typeAt = (editor: DocxEditorInstance, index: number, typed: string) => {
  const paragraphId = editor.surface!.session.paragraphIds()[index]!;
  const at = { paragraphId, offset: 0 };
  editor.surface!.setSelection({ anchor: at, head: at });
  expect(editor.exec({ type: 'insertText', text: typed }).ok).toBe(true);
};
// Paragraph indexes. INSIDE: Before, R2a and R2b (destination), R1a, R1b, R2a and R2b (source),
// R3a, R3b, After. EDGE: R1a and R1b (destination), Between, R1a and R1b (source), R2a, R2b, After.
const INSIDE_R3A = 7;
const INSIDE_DESTINATION_R2A = 1;
const EDGE_R2A = 5;
const firstKey = (editor: DocxEditorInstance) => queue(editor)[0]!.key;

const ACCEPTED = ['P:Before', 'T[R2a,R2b|R1a,R1b|R3a,R3b]', 'P:After'];
const REJECTED = ['P:Before', 'T[R1a,R1b|R2a,R2b|R3a,R3b]', 'P:After'];

for (const order of Object.keys(ORDERS) as Order[]) {
  test(`${order}: both replicas list the move, and one decision removes the source row`, async () => {
    const r = await room(order, INSIDE);
    try {
      const [alice, bob] = r.peers;
      expect(queue(alice.editor).length).toBe(2);
      r.concurrently(
        () => expect(alice.editor.acceptReviewItem(firstKey(alice.editor)).ok).toBe(true),
        () => typeAt(bob.editor, INSIDE_R3A, 'x')
      );
      expect(await converged(r)).toEqual(['P:Before', 'T[R2a,R2b|R1a,R1b|xR3a,R3b]', 'P:After']);
      expect(queue(alice.editor)).toEqual([]);
      expect(await reopened(bob.editor)).toEqual([
        ['P:Before', 'T[R2a,R2b|R1a,R1b|xR3a,R3b]', 'P:After'],
        0,
      ]);
    } finally {
      r.close();
    }
  });

  test(`${order}: rejecting the move while the other edits the destination row converges`, async () => {
    const r = await room(order, INSIDE);
    try {
      const [alice, bob] = r.peers;
      r.concurrently(
        () => expect(alice.editor.rejectReviewItem(firstKey(alice.editor)).ok).toBe(true),
        () => typeAt(bob.editor, INSIDE_DESTINATION_R2A, 'y')
      );
      // The removal of the destination row wins over the edit inside it, in either order, and
      // no empty row stays behind.
      expect(await converged(r)).toEqual(REJECTED);
      expect(await reopened(alice.editor)).toEqual([REJECTED, 0]);
    } finally {
      r.close();
    }
  });

  test(`${order}: accept all and reject all with undo and redo on both replicas`, async () => {
    const r = await room(order, INSIDE);
    try {
      const [alice, bob] = r.peers;
      expect(alice.editor.exec({ type: 'resolveAllReviewChanges', action: 'accept' }).ok).toBe(
        true
      );
      r.sync();
      expect(await converged(r)).toEqual(ACCEPTED);
      expect(alice.editor.exec({ type: 'undo' }).ok).toBe(true);
      r.sync();
      expect(queue(bob.editor).length).toBe(2);
      expect(alice.editor.exec({ type: 'redo' }).ok).toBe(true);
      r.sync();
      expect(await converged(r)).toEqual(ACCEPTED);
      expect(alice.editor.exec({ type: 'undo' }).ok).toBe(true);
      r.sync();
      expect(bob.editor.exec({ type: 'resolveAllReviewChanges', action: 'reject' }).ok).toBe(true);
      r.sync();
      expect(await converged(r)).toEqual(REJECTED);
      expect(await reopened(alice.editor)).toEqual([REJECTED, 0]);
    } finally {
      r.close();
    }
  });

  test(`${order}: rejecting a move out of the table edge removes the new table`, async () => {
    const r = await room(order, EDGE);
    try {
      const [alice, bob] = r.peers;
      r.concurrently(
        () => expect(alice.editor.rejectReviewItem(firstKey(alice.editor)).ok).toBe(true),
        () => typeAt(bob.editor, EDGE_R2A, 'z')
      );
      expect(await converged(r)).toEqual(['P:Between', 'T[R1a,R1b|zR2a,R2b]', 'P:After']);
      expect(await reopened(bob.editor)).toEqual([
        ['P:Between', 'T[R1a,R1b|zR2a,R2b]', 'P:After'],
        0,
      ]);
    } finally {
      r.close();
    }
  });
}

// R2 moved above R1; the first cell of R2 holds a nested table whose text is untracked.
const nestedMovedRow = (half: 'moveFrom' | 'moveTo') => {
  const range = nextId++;
  const start = `<w:${half}RangeStart w:id="${range}" w:author="Ada" w:date="2026-03-01T10:00:00Z" w:name="move2"/>`;
  const moved = (text: string, marker = '') =>
    `<w:p><w:pPr><w:rPr><w:${half} ${stamp()}/></w:rPr></w:pPr>${marker}${text ? `<w:${half} ${stamp()}>${run(text)}</w:${half}>` : ''}</w:p>`;
  const nested = `<w:tbl><w:tblPr><w:tblW w:w="2000" w:type="dxa"/></w:tblPr><w:tblGrid><w:gridCol w:w="2000"/></w:tblGrid><w:tr>${tc(`<w:p>${run('N1')}</w:p>`)}</w:tr></w:tbl>`;
  return `<w:tr>${tc(moved('R2a', start) + nested + moved(''))}${tc(moved('R2b'))}</w:tr><w:${half}RangeEnd w:id="${range}"/>`;
};
const NESTED =
  `<w:p>${run('Before')}</w:p>` +
  table(nestedMovedRow('moveTo') + plainRow('R1a', 'R1b') + nestedMovedRow('moveFrom')) +
  `<w:p>${run('After')}</w:p>`;
// Paragraph indexes in NESTED: Before, R2a, N1, (empty), R2b (destination), R1a, R1b, R2a, N1,
// (empty), R2b (source), After.
const NESTED_SOURCE_N1 = 8;
const NESTED_DESTINATION_N1 = 2;

for (const order of Object.keys(ORDERS) as Order[])
  for (const action of ['accept', 'reject'] as const)
    test(`${order}: ${action} on a moved row with a nested table while the other types in it`, async () => {
      const r = await room(order, NESTED);
      try {
        const [alice, bob] = r.peers;
        expect(queue(alice.editor).length).toBe(2);
        expect(queue(bob.editor).length).toBe(2);
        r.concurrently(
          () => {
            const key = queue(alice.editor).at(-1)!.key;
            const decided =
              action === 'accept'
                ? alice.editor.acceptReviewItem(key)
                : alice.editor.rejectReviewItem(key);
            expect(decided.ok).toBe(true);
          },
          () =>
            typeAt(bob.editor, action === 'accept' ? NESTED_SOURCE_N1 : NESTED_DESTINATION_N1, 'x')
        );
        await converged(r);
        const xml = await savedXml(alice.editor);
        expect(xml).not.toMatch(/moveFrom|moveTo/);
        // The removed row takes its nested table and the concurrent typing with it.
        expect(xml.match(/N1/g)).toHaveLength(1);
        expect(xml).not.toContain('xN1');
        expect(queue(bob.editor)).toEqual([]);
        expect((await reopened(bob.editor))[1]).toBe(0);
        expect(alice.editor.exec({ type: 'undo' }).ok).toBe(true);
        r.sync();
        expect(queue(bob.editor).length).toBe(2);
      } finally {
        r.close();
      }
    });
