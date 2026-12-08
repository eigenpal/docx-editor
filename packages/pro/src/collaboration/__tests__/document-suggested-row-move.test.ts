/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// A table row move proposed in suggesting mode, in a collaboration room. The move writes the
// moved-paragraph form: `w:moveTo` marks and wrappers where the rows arrive, a `w:moveFrom`
// copy at the source (`CT_TrackChange`, 17.13.5.21 and 17.13.5.26; `CT_RunTrackChange`,
// 17.13.5.22 and 17.13.5.25), and one named range per half (`CT_MoveBookmark`, 17.13.5.24 and
// 17.13.5.28). Both replicas converge through concurrent edits in either client order, list
// the move as two changes, decide it on either peer, undo and redo it, reconnect, and save.
import { afterAll, expect, test } from 'bun:test';
import { GlobalRegistrator } from '@happy-dom/global-registrator';
import { createDocxEditor, type DocxEditorInstance } from '@docx-editor.dev/core/editor';
import {
  canonicalOoxmlFingerprint,
  readOoxmlPackage,
  serializeOoxmlPart,
} from '@docx-editor.dev/core/store';
import { collaborationModule, reviewModule } from '../../index';
import { createPeerHarness, zipDocument, type Peer } from './document-peer-support';

const registered = !GlobalRegistrator.isRegistered;
if (registered) GlobalRegistrator.register();
afterAll(() => {
  if (registered) GlobalRegistrator.unregister();
});

const run = (text: string) => `<w:r><w:t xml:space="preserve">${text}</w:t></w:r>`;
const tc = (text: string, merge = '') =>
  `<w:tc><w:tcPr><w:tcW w:w="3000" w:type="dxa"/>${merge}</w:tcPr><w:p>${text ? run(text) : ''}</w:p></w:tc>`;
const row = (a: string, b: string) => `<w:tr>${tc(a)}${tc(b)}</w:tr>`;
const table = (rows: string) =>
  `<w:tbl><w:tblPr><w:tblW w:w="6000" w:type="dxa"/></w:tblPr><w:tblGrid><w:gridCol w:w="3000"/><w:gridCol w:w="3000"/></w:tblGrid>${rows}</w:tbl>`;
const DOC =
  `<w:p>${run('Before')}</w:p>` +
  table(row('R1a', 'R1b') + row('R2a', 'R2b') + row('R3a', 'R3b')) +
  `<w:p>${run('After')}</w:p>`;
// Paragraph indexes in DOC: Before, R1a, R1b, R2a, R2b, R3a, R3b, After.
const R1A = 1;
const R2A = 3;
const R3A = 5;

const ORDERS = { 'Alice first': { alice: 1, bob: 2 }, 'Bob first': { alice: 2, bob: 1 } };
type Order = keyof typeof ORDERS;

const queue = (editor: DocxEditorInstance) =>
  editor
    .getReviewItems({ pairReplacements: false, placement: false })
    .filter((entry) => entry.item.kind !== 'comment');

async function room(order: Order, body = DOC) {
  const harness = createPeerHarness('suggested-row-move', { offlineEditing: true }, ORDERS[order]);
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
    harness,
    pair,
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

async function mainXml(editor: DocxEditorInstance): Promise<string> {
  const loaded = readOoxmlPackage(new Uint8Array(await editor.save()));
  if (!loaded.ok) throw new Error(loaded.reason);
  return serializeOoxmlPart(loaded.package.parts.get(loaded.package.mainDocumentPart)!);
}

function readOoxmlPackageOrThrow(bytes: Uint8Array) {
  const loaded = readOoxmlPackage(bytes);
  if (!loaded.ok) throw new Error(loaded.reason);
  return loaded.package.parts.get(loaded.package.mainDocumentPart)!;
}

/** The table rows of the saved body, cell texts joined by `,`. */
async function rowsOf(editor: DocxEditorInstance): Promise<string[]> {
  const xml = await mainXml(editor);
  const text = (s: string) =>
    [...s.matchAll(/<w:t[^>]*>([^<]*)<\/w:t>/g)].map((m) => m[1]).join('');
  return [...xml.matchAll(/<w:tr[ >].*?<\/w:tr>/g)].map((r) =>
    [...r[0].matchAll(/<w:tc>.*?<\/w:tc>/g)].map((c) => text(c[0])).join(',')
  );
}

/** Both replicas hold one tree and list one queue. Answers the saved rows. */
async function converged(r: Room): Promise<string[]> {
  const [alice, bob] = r.peers;
  for (const { peer } of r.peers) expect(peer.room.session.statusSnapshot().status).toBe('ready');
  const fingerprint = async (editor: DocxEditorInstance) => {
    const loaded = readOoxmlPackage(new Uint8Array(await editor.save()));
    if (!loaded.ok) throw new Error(loaded.reason);
    return canonicalOoxmlFingerprint(loaded.package.parts.get(loaded.package.mainDocumentPart)!);
  };
  expect(await fingerprint(alice.editor)).toBe(await fingerprint(bob.editor));
  expect(queue(alice.editor).map((entry) => entry.key)).toEqual(
    queue(bob.editor).map((entry) => entry.key)
  );
  return rowsOf(alice.editor);
}

const caretAt = (editor: DocxEditorInstance, index: number) => {
  const paragraphId = editor.surface!.session.paragraphIds()[index]!;
  const at = { paragraphId, offset: 0 };
  editor.surface!.setSelection({ anchor: at, head: at });
};
const typeAt = (editor: DocxEditorInstance, index: number, typed: string) => {
  caretAt(editor, index);
  expect(editor.exec({ type: 'insertText', text: typed }).ok).toBe(true);
};
/** Propose moving the row that holds paragraph `index` one step `direction`. */
const suggestMove = (editor: DocxEditorInstance, index: number, direction: 'up' | 'down') => {
  editor.surface!.setEditingMode('suggest');
  caretAt(editor, index);
  expect(editor.exec({ type: 'moveRow', direction }).ok).toBe(true);
};

const PROPOSED = ['R1a,R1b', 'R3a,R3b', 'R2a,R2b', 'R3a,R3b'];
const ORIGINAL = ['R1a,R1b', 'R2a,R2b', 'R3a,R3b'];
const MOVED = ['R1a,R1b', 'R3a,R3b', 'R2a,R2b'];

for (const order of Object.keys(ORDERS) as Order[]) {
  test(`${order}: a suggested move while the other types in a row it passes converges in the moved form`, async () => {
    const r = await room(order);
    try {
      const [alice, bob] = r.peers;
      r.concurrently(
        () => suggestMove(alice.editor, R3A, 'up'),
        () => typeAt(bob.editor, R2A, 'y')
      );
      expect(await converged(r)).toEqual(['R1a,R1b', 'R3a,R3b', 'yR2a,R2b', 'R3a,R3b']);
      const xml = await mainXml(bob.editor);
      expect(xml).not.toMatch(/<w:trPr>|<w:ins |<w:del /);
      expect(xml.match(/<w:moveTo w:author="Alice"[^>]*\/>/g)).toHaveLength(2);
      expect(xml.match(/<w:moveFrom w:author="Alice"[^>]*\/>/g)).toHaveLength(2);
      expect(
        queue(bob.editor).map((entry) => entry.item.kind === 'revision' && entry.item.revisionKind)
      ).toEqual(['moveTo', 'moveFrom']);
      // Bob accepts on his replica; Alice sees the source row go.
      expect(bob.editor.acceptReviewItem(queue(bob.editor)[1]!.key).ok).toBe(true);
      r.sync();
      expect(await converged(r)).toEqual(['R1a,R1b', 'R3a,R3b', 'yR2a,R2b']);
      expect(queue(alice.editor)).toEqual([]);
      // Bob takes the decision back; Alice rejects instead.
      expect(bob.editor.exec({ type: 'undo' }).ok).toBe(true);
      r.sync();
      expect(queue(alice.editor)).toHaveLength(2);
      expect(alice.editor.rejectReviewItem(queue(alice.editor)[0]!.key).ok).toBe(true);
      r.sync();
      expect(await converged(r)).toEqual(['R1a,R1b', 'yR2a,R2b', 'R3a,R3b']);
      expect(await mainXml(alice.editor)).not.toMatch(/moveFrom|moveTo/);
    } finally {
      r.close();
    }
  });

  test(`${order}: typing in the moved row while it moves stays with the arrived row`, async () => {
    const r = await room(order);
    try {
      const [alice, bob] = r.peers;
      r.concurrently(
        () => suggestMove(alice.editor, R3A, 'up'),
        () => typeAt(bob.editor, R3A, 'x')
      );
      expect(await converged(r)).toEqual(['R1a,R1b', 'xR3a,R3b', 'R2a,R2b', 'R3a,R3b']);
      expect(alice.editor.acceptReviewItem(queue(alice.editor)[0]!.key).ok).toBe(true);
      r.sync();
      expect(await converged(r)).toEqual(['R1a,R1b', 'xR3a,R3b', 'R2a,R2b']);
    } finally {
      r.close();
    }
  });

  test(`${order}: two suggested moves made offline converge on reconnect as two moves`, async () => {
    const r = await room(order);
    try {
      const [alice, bob] = r.peers;
      r.concurrently(
        () => suggestMove(alice.editor, R3A, 'up'),
        () => suggestMove(bob.editor, R1A, 'down')
      );
      const rows = await converged(r);
      expect(rows).toHaveLength(5);
      const xml = await mainXml(alice.editor);
      const names = [...xml.matchAll(/w:name="([^"]+)"/g)].map((m) => m[1]);
      expect(names).toHaveLength(4);
      expect(new Set(names).size).toBe(2);
      expect(queue(bob.editor)).toHaveLength(4);
      // Each decision decides only its own move.
      const first = queue(alice.editor)[0]!;
      expect(alice.editor.rejectReviewItem(first.key).ok).toBe(true);
      r.sync();
      await converged(r);
      expect(queue(bob.editor)).toHaveLength(2);
    } finally {
      r.close();
    }
  });
}

test('undo and redo of the suggested move replicate, and a late joiner and a reopened copy list it', async () => {
  const r = await room('Alice first');
  try {
    const [alice, bob] = r.peers;
    suggestMove(alice.editor, R3A, 'up');
    r.sync();
    expect(await converged(r)).toEqual(PROPOSED);
    expect(alice.editor.exec({ type: 'undo' }).ok).toBe(true);
    r.sync();
    expect(await converged(r)).toEqual(ORIGINAL);
    expect(queue(bob.editor)).toEqual([]);
    expect(alice.editor.exec({ type: 'redo' }).ok).toBe(true);
    r.sync();
    expect(await converged(r)).toEqual(PROPOSED);
    expect(queue(bob.editor)).toHaveLength(2);

    const late = await r.harness.join(r.pair.alice, 'late');
    const latePackage = r.harness.packageOf(late);
    const lateXml = serializeOoxmlPart(latePackage.parts.get(latePackage.mainDocumentPart)!);
    expect(lateXml.match(/<w:moveTo w:author="Alice"[^>]*\/>/g)).toHaveLength(2);

    const container = document.createElement('div');
    document.body.appendChild(container);
    const reopened = createDocxEditor({
      container,
      document: new Uint8Array(await bob.editor.save()),
      modules: [reviewModule()],
    });
    try {
      expect(queue(reopened)).toHaveLength(2);
      expect(reopened.acceptReviewItem(queue(reopened)[0]!.key).ok).toBe(true);
      expect(await rowsOf(reopened)).toEqual(MOVED);
    } finally {
      reopened.destroy();
      container.remove();
    }
  } finally {
    r.close();
  }
});

test('a vertically merged group moves in the moved form and rejects on the other peer', async () => {
  const merged =
    `<w:p>${run('Before')}</w:p>` +
    table(
      row('R1a', 'R1b') +
        `<w:tr>${tc('G1a', '<w:vMerge w:val="restart"/>')}${tc('G1b')}</w:tr>` +
        `<w:tr>${tc('', '<w:vMerge/>')}${tc('G2b')}</w:tr>`
    ) +
    `<w:p>${run('After')}</w:p>`;
  const r = await room('Bob first', merged);
  try {
    const [alice, bob] = r.peers;
    alice.editor.surface!.setEditingMode('suggest');
    // Select both rows of the group, then move them up.
    const ids = alice.editor.surface!.session.paragraphIds();
    alice.editor.surface!.setSelection({
      anchor: { paragraphId: ids[3]!, offset: 0 },
      head: { paragraphId: ids[6]!, offset: 0 },
    });
    expect(alice.editor.exec({ type: 'moveRow', direction: 'up' }).ok).toBe(true);
    r.sync();
    expect(await converged(r)).toEqual(['G1a,G1b', ',G2b', 'R1a,R1b', 'G1a,G1b', ',G2b']);
    const xml = await mainXml(bob.editor);
    // The empty continuation cell carries only its moved mark.
    expect(xml).toMatch(
      /<w:vMerge\/><\/w:tcPr><w:p[^>]*><w:pPr><w:rPr><w:moveTo [^>]*\/><\/w:rPr><\/w:pPr><\/w:p>/
    );
    expect(bob.editor.rejectReviewItem(queue(bob.editor)[0]!.key).ok).toBe(true);
    r.sync();
    expect(await converged(r)).toEqual(['R1a,R1b', 'G1a,G1b', ',G2b']);
    const after = await mainXml(alice.editor);
    expect(after.match(/<w:vMerge w:val="restart"\/>/g)).toHaveLength(1);
    expect(after.match(/<w:vMerge\/>/g)).toHaveLength(1);
  } finally {
    r.close();
  }
});

const INSERTED = DOC.replace(
  `${tc('R2a')}`,
  `<w:tc><w:tcPr><w:tcW w:w="3000" w:type="dxa"/></w:tcPr><w:p>${run('R2a')}<w:ins w:id="90" w:author="Carol" w:date="2025-01-01T00:00:00Z">${run('X')}</w:ins></w:p></w:tc>`
);
const CONTROL = DOC.replace(
  `${tc('R2a')}`,
  `<w:tc><w:tcPr><w:tcW w:w="3000" w:type="dxa"/></w:tcPr><w:sdt><w:sdtPr><w:alias w:val="Box"/><w:id w:val="4242"/></w:sdtPr><w:sdtContent><w:p>${run('R2a')}</w:p></w:sdtContent></w:sdt></w:tc>`
);
const kinds = (editor: DocxEditorInstance) =>
  queue(editor).map((entry) => entry.item.kind === 'revision' && entry.item.revisionKind);

for (const order of Object.keys(ORDERS) as Order[]) {
  test(`${order}: a row with another author's insertion moves while the other peer decides the insertion`, async () => {
    const r = await room(order, INSERTED);
    try {
      const [alice, bob] = r.peers;
      expect(kinds(bob.editor)).toEqual(['insert']);
      const insertion = queue(bob.editor)[0]!.key;
      r.concurrently(
        () => suggestMove(alice.editor, R2A, 'up'),
        () => expect(bob.editor.rejectReviewItem(insertion).ok).toBe(true)
      );
      const rows = await converged(r);
      // The arrived row follows the decision. The source copy is the row as the move saw it, so
      // its insertion stays pending, as concurrent typing in a moved row stays out of the copy.
      expect(rows).toEqual(['R2a,R2b', 'R1a,R1b', 'R2aX,R2b', 'R3a,R3b']);
      expect(kinds(alice.editor)).toEqual(['moveTo', 'moveFrom', 'insert']);
      expect(alice.editor.acceptReviewItem(queue(alice.editor)[0]!.key).ok).toBe(true);
      r.sync();
      expect(await converged(r)).toEqual(['R2a,R2b', 'R1a,R1b', 'R3a,R3b']);
    } finally {
      r.close();
    }
  });

  test(`${order}: a row with a block content control moves while the other peer types in the control`, async () => {
    const r = await room(order, CONTROL);
    try {
      const [alice, bob] = r.peers;
      r.concurrently(
        () => suggestMove(alice.editor, R2A, 'up'),
        () => typeAt(bob.editor, R2A, 'z')
      );
      expect(await converged(r)).toEqual(['zR2a,R2b', 'R1a,R1b', 'R2a,R2b', 'R3a,R3b']);
      expect(kinds(bob.editor)).toEqual(['moveTo', 'moveFrom']);
      const xml = await mainXml(bob.editor);
      expect(xml.match(/<w:sdt>/g)).toHaveLength(2);
      expect(xml.match(/w:val="4242"/g)).toHaveLength(1);
      expect(bob.editor.rejectReviewItem(queue(bob.editor)[1]!.key).ok).toBe(true);
      r.sync();
      expect(await converged(r)).toEqual(['R1a,R1b', 'R2a,R2b', 'R3a,R3b']);
      const after = await mainXml(alice.editor);
      expect(after.match(/<w:sdt>/g)).toHaveLength(1);
      expect(after).not.toMatch(/moveFrom|moveTo|MoveFrom|MoveTo/);
    } finally {
      r.close();
    }
  });
}

test("undo and redo of a move that keeps another author's insertion replicate, and a reopened copy decides it", async () => {
  const r = await room('Alice first', INSERTED);
  try {
    const [alice, bob] = r.peers;
    suggestMove(alice.editor, R2A, 'up');
    r.sync();
    const proposed = ['R2aX,R2b', 'R1a,R1b', 'R2aX,R2b', 'R3a,R3b'];
    expect(await converged(r)).toEqual(proposed);
    expect(kinds(bob.editor)).toEqual(['moveTo', 'moveFrom', 'insert']);
    expect(alice.editor.exec({ type: 'undo' }).ok).toBe(true);
    r.sync();
    expect(await converged(r)).toEqual(['R1a,R1b', 'R2aX,R2b', 'R3a,R3b']);
    expect(kinds(bob.editor)).toEqual(['insert']);
    expect(alice.editor.exec({ type: 'redo' }).ok).toBe(true);
    r.sync();
    expect(await converged(r)).toEqual(proposed);

    const container = document.createElement('div');
    document.body.appendChild(container);
    const reopened = createDocxEditor({
      container,
      document: new Uint8Array(await bob.editor.save()),
      modules: [reviewModule()],
    });
    try {
      expect(kinds(reopened)).toEqual(['moveTo', 'moveFrom', 'insert']);
      // Rejecting the move restores the row and accepts the insertion in it.
      expect(reopened.rejectReviewItem(queue(reopened)[0]!.key).ok).toBe(true);
      expect(await rowsOf(reopened)).toEqual(['R1a,R1b', 'R2aX,R2b', 'R3a,R3b']);
      expect(kinds(reopened)).toEqual([]);
    } finally {
      reopened.destroy();
      container.remove();
    }
  } finally {
    r.close();
  }
});

const carol = (id: number) => `w:id="${id}" w:author="Carol" w:date="2025-01-01T00:00:00Z"`;
const cellOf = (body: string) =>
  `<w:tc><w:tcPr><w:tcW w:w="3000" w:type="dxa"/></w:tcPr>${body}</w:tc>`;
const LOCKED = DOC.replace(
  `${tc('R2a')}`,
  cellOf(
    `<w:sdt><w:sdtPr><w:alias w:val="Box"/><w:id w:val="4242"/><w:lock w:val="contentLocked"/></w:sdtPr><w:sdtContent><w:p>${run('R2a')}</w:p></w:sdtContent></w:sdt>`
  )
);
const ROW_INSERTED = DOC.replace(
  `<w:tr>${tc('R2a')}${tc('R2b')}</w:tr>`,
  `<w:tr><w:trPr><w:ins ${carol(91)}/></w:trPr>` +
    cellOf(
      `<w:p><w:pPr><w:rPr><w:ins ${carol(92)}/></w:rPr></w:pPr><w:ins ${carol(93)}>${run('R2a')}</w:ins></w:p>`
    ) +
    cellOf(
      `<w:p><w:pPr><w:rPr><w:ins ${carol(94)}/></w:rPr></w:pPr><w:ins ${carol(95)}>${run('R2b')}</w:ins></w:p>`
    ) +
    '</w:tr>'
);
const OWN = DOC.replace(
  `${tc('R2a')}`,
  cellOf(
    `<w:p>${run('R2a')}<w:ins w:id="96" w:author="Alice" w:date="2025-01-01T00:00:00Z">${run('X')}</w:ins></w:p>`
  )
);
const DELETED = DOC.replace(
  `${tc('R2a')}`,
  cellOf(`<w:p>${run('R2a')}<w:del ${carol(97)}><w:r><w:delText>X</w:delText></w:r></w:del></w:p>`)
);

for (const order of Object.keys(ORDERS) as Order[]) {
  test(`${order}: rejecting the move on the other peer accepts the insertion in the moved-away row`, async () => {
    const r = await room(order, INSERTED);
    try {
      const [alice, bob] = r.peers;
      r.concurrently(
        () => suggestMove(alice.editor, R2A, 'up'),
        () => typeAt(bob.editor, R1A, 'q')
      );
      expect(await converged(r)).toEqual(['R2aX,R2b', 'qR1a,R1b', 'R2aX,R2b', 'R3a,R3b']);
      expect(bob.editor.rejectReviewItem(queue(bob.editor)[0]!.key).ok).toBe(true);
      r.sync();
      expect(await converged(r)).toEqual(['qR1a,R1b', 'R2aX,R2b', 'R3a,R3b']);
      expect(kinds(alice.editor)).toEqual([]);
      // Undo of the decision replicates and brings the pending changes back.
      expect(bob.editor.exec({ type: 'undo' }).ok).toBe(true);
      r.sync();
      expect(await converged(r)).toEqual(['R2aX,R2b', 'qR1a,R1b', 'R2aX,R2b', 'R3a,R3b']);
      expect(kinds(alice.editor)).toEqual(['moveTo', 'moveFrom', 'insert']);
    } finally {
      r.close();
    }
  });

  test(`${order}: a content-locked row moves in the locked form while the other peer types, and decides as one move`, async () => {
    const r = await room(order, LOCKED);
    try {
      const [alice, bob] = r.peers;
      r.concurrently(
        () => suggestMove(alice.editor, R2A, 'up'),
        () => typeAt(bob.editor, R3A, 'w')
      );
      // The moved-away row's text is deleted text, which `rowsOf` does not list.
      expect(await converged(r)).toEqual(['R2a,R2b', 'R1a,R1b', ',', 'wR3a,R3b']);
      expect(kinds(bob.editor)).toEqual(['moveTo', 'moveFrom', 'structural']);
      const xml = await mainXml(bob.editor);
      expect(xml).not.toMatch(/<w:moveTo |<w:moveFrom /);
      expect(xml.match(/<w:trPr><w:del /g)).toHaveLength(1);
      // The arrived control (paragraph 1, after Before) still refuses typing in its text.
      const inside = { paragraphId: bob.editor.surface!.session.paragraphIds()[1]!, offset: 1 };
      bob.editor.surface!.setSelection({ anchor: inside, head: inside });
      expect(bob.editor.exec({ type: 'insertText', text: 'z' })).toMatchObject({
        ok: false,
        code: 'locked',
      });
      expect(bob.editor.rejectReviewItem(queue(bob.editor)[0]!.key).ok).toBe(true);
      r.sync();
      expect(await converged(r)).toEqual(['R1a,R1b', 'R2a,R2b', 'wR3a,R3b']);
      const after = await mainXml(alice.editor);
      expect(after.match(/<w:sdt>/g)).toHaveLength(1);
      expect(after).not.toMatch(/moveFrom|moveTo|customXml|<w:del /);
    } finally {
      r.close();
    }
  });

  test(`${order}: rejecting another author's row insertion in the moved-away row on the other peer leaves the mover's insertion`, async () => {
    const r = await room(order, ROW_INSERTED);
    try {
      const [alice, bob] = r.peers;
      suggestMove(alice.editor, R2A, 'up');
      r.sync();
      expect(await converged(r)).toEqual(['R2a,R2b', 'R1a,R1b', 'R2a,R2b', 'R3a,R3b']);
      const rowInsertion = queue(bob.editor).find(
        (entry) => entry.item.kind === 'revision' && entry.item.author === 'Carol'
      )!;
      expect(bob.editor.rejectReviewItem(rowInsertion.key).ok).toBe(true);
      r.sync();
      // The insertion's marks are new nodes, and an insertion's review key names its node, which
      // each replica names in its own id space: compare the documents and the cards' contents.
      const fingerprint = async (editor: DocxEditorInstance) =>
        canonicalOoxmlFingerprint(readOoxmlPackageOrThrow(new Uint8Array(await editor.save())));
      expect(await fingerprint(alice.editor)).toBe(await fingerprint(bob.editor));
      const cards = (editor: DocxEditorInstance) =>
        queue(editor).map(
          (entry) => entry.item.kind === 'revision' && [entry.item.revisionKind, entry.item.author]
        );
      expect(cards(alice.editor)).toEqual(cards(bob.editor));
      expect(await rowsOf(alice.editor)).toEqual(['R2a,R2b', 'R1a,R1b', 'R3a,R3b']);
      const xml = await mainXml(alice.editor);
      expect(xml).not.toMatch(/moveFrom|moveTo|Carol/);
      expect(xml.match(/<w:ins [^>]*w:author="Alice"/g)?.length).toBeGreaterThan(0);
    } finally {
      r.close();
    }
  });

  test(`${order}: accepting the moved-away half on the other peer removes it with another author's row insertion`, async () => {
    const r = await room(order, ROW_INSERTED);
    try {
      const [alice, bob] = r.peers;
      r.concurrently(
        () => suggestMove(alice.editor, R2A, 'up'),
        () => typeAt(bob.editor, R3A, 'w')
      );
      expect(await converged(r)).toEqual(['R2a,R2b', 'R1a,R1b', 'R2a,R2b', 'wR3a,R3b']);
      const movedAway = queue(bob.editor).find(
        (entry) => entry.item.kind === 'revision' && entry.item.revisionKind === 'moveFrom'
      )!;
      expect(bob.editor.acceptReviewItem(movedAway.key).ok).toBe(true);
      r.sync();
      expect(await converged(r)).toEqual(['R2a,R2b', 'R1a,R1b', 'wR3a,R3b']);
      expect(await mainXml(alice.editor)).not.toMatch(/moveFrom|moveTo|Carol/);
      expect(bob.editor.exec({ type: 'undo' }).ok).toBe(true);
      r.sync();
      expect(await converged(r)).toEqual(['R2a,R2b', 'R1a,R1b', 'R2a,R2b', 'wR3a,R3b']);
      expect(kinds(alice.editor)).toEqual(['moveTo', 'structural', 'moveFrom']);
    } finally {
      r.close();
    }
  });
}

test("the mover's own insertion moves as inserted and deleted rows; a deletion moves as text", async () => {
  for (const [body, proposed, accepted] of [
    [OWN, ['R2aX,R2b', 'R1a,R1b', 'R2a,R2b', 'R3a,R3b'], ['R2aX,R2b', 'R1a,R1b', 'R3a,R3b']],
    [DELETED, ['R2aX,R2b', 'R1a,R1b', 'R2aX,R2b', 'R3a,R3b'], ['R2aX,R2b', 'R1a,R1b', 'R3a,R3b']],
  ] as const) {
    const r = await room('Alice first', body);
    try {
      const [alice, bob] = r.peers;
      suggestMove(alice.editor, R2A, 'up');
      r.sync();
      // Saved rows list deleted text too.
      const xml = await mainXml(bob.editor);
      const visible = await converged(r);
      expect(visible.length).toBe(4);
      if (body === OWN) {
        expect(xml.match(/<w:trPr><w:ins /g)).toHaveLength(1);
        expect(xml.match(/<w:trPr><w:del /g)).toHaveLength(1);
        expect(kinds(bob.editor)).toEqual(['structural', 'structural']);
      } else {
        expect(visible).toEqual([...proposed]);
        expect(xml).not.toMatch(/<w:del /);
        expect(kinds(bob.editor)).toEqual(['moveTo', 'moveFrom']);
      }
      expect(bob.editor.exec({ type: 'acceptAllRevisions' } as never).ok).toBe(true);
      r.sync();
      expect(await converged(r)).toEqual([...accepted]);
    } finally {
      r.close();
    }
  }
});

// A row that leaves its table down into a table with a header row (`w:tblHeader`,
// `CT_OnOff`, 17.4.49) is proposed below that header row, in one edit of two moves.
const headerRow = (a: string, b: string) =>
  `<w:tr><w:trPr><w:tblHeader/></w:trPr>${tc(a)}${tc(b)}</w:tr>`;
const HEADED =
  `<w:p>${run('Before')}</w:p>` +
  table(row('R1a', 'R1b') + row('R2a', 'R2b')) +
  `<w:p>${run('Mid')}</w:p>` +
  table(headerRow('Ha', 'Hb') + row('R3a', 'R3b')) +
  `<w:p>${run('After')}</w:p>`;
// Paragraph indexes in HEADED: Before, R1a, R1b, R2a, R2b, Mid, Ha, Hb, R3a, R3b, After.
const HEADED_R2A = 3;
const HEADED_HA = 6;

for (const order of Object.keys(ORDERS) as Order[]) {
  test(`${order}: a suggested move into a table with a header row lands below it and converges`, async () => {
    const r = await room(order, HEADED);
    try {
      const [alice, bob] = r.peers;
      r.concurrently(
        () => suggestMove(alice.editor, HEADED_R2A, 'down'),
        () => typeAt(bob.editor, HEADED_HA, 'x')
      );
      expect(await converged(r)).toEqual(['R1a,R1b', 'R2a,R2b', 'xHa,Hb', 'R2a,R2b', 'R3a,R3b']);
      expect(
        queue(bob.editor).map((entry) => entry.item.kind === 'revision' && entry.item.revisionKind)
      ).toEqual(['moveFrom', 'moveTo']);
      expect(bob.editor.rejectReviewItem(queue(bob.editor)[0]!.key).ok).toBe(true);
      r.sync();
      expect(await converged(r)).toEqual(['R1a,R1b', 'R2a,R2b', 'xHa,Hb', 'R3a,R3b']);
    } finally {
      r.close();
    }
  });
}

// Paragraph indexes in HEADED after nothing moved: R3a is the first body row of the second
// table, right below its header row.
const HEADED_R3A = 8;

for (const order of Object.keys(ORDERS) as Order[]) {
  test(`${order}: a suggested move up past a header row converges while the other types`, async () => {
    const r = await room(order, HEADED);
    try {
      const [alice, bob] = r.peers;
      r.concurrently(
        () => suggestMove(alice.editor, HEADED_R3A, 'up'),
        () => typeAt(bob.editor, HEADED_HA, 'x')
      );
      expect(await converged(r)).toEqual(['R1a,R1b', 'R2a,R2b', 'R3a,R3b', 'xHa,Hb', 'R3a,R3b']);
      expect(bob.editor.rejectReviewItem(queue(bob.editor)[0]!.key).ok).toBe(true);
      r.sync();
      expect(await converged(r)).toEqual(['R1a,R1b', 'R2a,R2b', 'xHa,Hb', 'R3a,R3b']);
    } finally {
      r.close();
    }
  });
}
