/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// A tracked deletion of whole paragraphs in a collaboration room. One participant proposes
// removing paragraphs while the other edits them. The text the other participant typed is
// never lost: it joins the struck text it was typed into, so reject restores it and accept
// removes it with the paragraphs. Both replicas stay ready and converge through concurrent
// edits in either client order, undo, redo, reconnect, and save and reopen.
import { afterAll, expect, test } from 'bun:test';
import { strFromU8, unzipSync } from 'fflate';
import { GlobalRegistrator } from '@happy-dom/global-registrator';
import { createBrowserAutomationHost, createDocxEditor } from '@docx-editor.dev/core/editor';
import { canonicalOoxmlFingerprint, readOoxmlPackage } from '@docx-editor.dev/core/store';
import { DocxEditor, type Range, type RequestContext } from '@docx-editor.dev/editor-api/browser';
import { collaborationModule, reviewModule } from '../../index';
import { createPeerHarness, zipDocument, type Peer } from './document-peer-support';

const registered = !GlobalRegistrator.isRegistered;
if (registered) GlobalRegistrator.register();
afterAll(() => {
  if (registered) GlobalRegistrator.unregister();
});

const p = (text: string) => `<w:p><w:r><w:t xml:space="preserve">${text}</w:t></w:r></w:p>`;
const THREE = p('First clause') + p('Middle clause') + p('Last clause');
const THREE_WITH_PROPERTIES =
  p('First clause') +
  '<w:p><w:pPr><w:spacing w:after="0"/></w:pPr>' +
  '<w:r><w:t xml:space="preserve">Middle clause</w:t></w:r></w:p>' +
  p('Last clause');
const fixture = (body = THREE) => zipDocument(body);

/** Concurrent inserts at one position order by Yjs client id; tests run both orders. */
const ORDERS = { 'Alice first': { alice: 1, bob: 2 }, 'Bob first': { alice: 2, bob: 1 } };
type Order = keyof typeof ORDERS;

async function room(bytes: Uint8Array, order: Order = 'Alice first') {
  const harness = createPeerHarness(
    'tracked-paragraph-deletion',
    { offlineEditing: true },
    ORDERS[order]
  );
  const pair = await harness.pair(bytes);
  const mount = (peer: Peer, author: string) => {
    peer.detach();
    const container = document.createElement('div');
    document.body.appendChild(container);
    const editor = createDocxEditor({
      container,
      document: peer.room.document,
      modules: [reviewModule(), collaborationModule({ session: peer.room.session })],
    });
    const runtime = DocxEditor.createBrowser(editor, {
      author,
      revisionTextView: 'original',
    });
    return {
      peer,
      editor,
      runtime,
      close() {
        runtime.dispose();
        editor.destroy();
        container.remove();
      },
    };
  };
  const peers = [mount(pair.alice, 'Alice'), mount(pair.bob, 'Bob')];
  return {
    pair,
    harness,
    peers,
    mount,
    sync() {
      for (const { peer } of peers) peer.room.session.flushPendingJournals();
    },
    close() {
      for (const peer of peers) peer.close();
      harness.cleanup();
    },
  };
}
type Room = Awaited<ReturnType<typeof room>>;
type Edit = (c: RequestContext) => Promise<void>;

async function main(editor: { save(): Promise<ArrayBuffer | Uint8Array> }) {
  const loaded = readOoxmlPackage(new Uint8Array(await editor.save()));
  if (!loaded.ok) throw new Error(loaded.reason);
  return loaded.package.parts.get(loaded.package.mainDocumentPart)!;
}

/** Both replicas are ready and hold the same canonical tree. Answers its fingerprint. */
async function converged(r: Room): Promise<string> {
  for (const { peer } of r.peers) expect(peer.room.session.statusSnapshot().status).toBe('ready');
  const [left, right] = await Promise.all(r.peers.map((peer) => main(peer.editor)));
  expect(canonicalOoxmlFingerprint(left!)).toBe(canonicalOoxmlFingerprint(right!));
  return canonicalOoxmlFingerprint(left!);
}

const text = (c: RequestContext) => {
  c.document.body.load('text');
  return c.sync().then(() => c.document.body.text);
};

async function decided(bytes: Uint8Array, action: 'acceptAll' | 'rejectAll') {
  const reopened = await DocxEditor.createServer(bytes);
  try {
    return await reopened.run(async (c) => {
      c.document.body.revisions[action]();
      await c.sync();
      return text(c);
    });
  } finally {
    reopened.dispose();
  }
}

/** Both peers' saved bytes decide to the same texts. */
async function expectDecisions(r: Room, reject: string, accept: string | readonly string[]) {
  for (const { editor } of r.peers) {
    const bytes = new Uint8Array(await editor.save());
    expect(await decided(bytes, 'rejectAll')).toBe(reject);
    const accepted = await decided(bytes, 'acceptAll');
    if (typeof accept === 'string') expect(accepted).toBe(accept);
    else expect(accept).toContain(accepted);
  }
}

const tracked =
  (edit: Edit): Edit =>
  async (c) => {
    c.document.changeTrackingMode = 'TrackMineOnly';
    await edit(c);
  };

const deleteParagraph = (index: number) =>
  tracked(async (c) => {
    const paragraphs = c.document.body.paragraphs;
    paragraphs.load('items');
    await c.sync();
    paragraphs.items[index]!.delete();
    await c.sync();
  });
const deleteMiddleParagraph = deleteParagraph(1);

/**
 * A tracked deletion from (first, start) to (last, end). The public API has no range between
 * two offsets in different paragraphs, so this goes through the editor's automation host.
 */
function deleteSpan(
  editor: Parameters<typeof createBrowserAutomationHost>[0],
  first: number,
  start: number,
  last: number,
  end: number
) {
  const host = createBrowserAutomationHost(editor);
  const handle = (response: { results: readonly unknown[] }) =>
    (response.results[0] as { value: { handle: never } }).value.handle;
  const document = handle(host.execute({ operations: [{ op: 'getDocument' }] }));
  const body = handle(host.execute({ operations: [{ op: 'getBody', document }] }));
  const listed = host.execute({ operations: [{ op: 'getParagraphs', body }] }).results[0];
  const paragraphs = (listed as unknown as { value: { handles: never[] } }).value.handles;
  const response = host.execute({
    operations: [
      { op: 'setChangeTrackingMode', mode: 'TrackMineOnly', author: 'Alice' },
      {
        op: 'replaceSpan',
        span: {
          start: { paragraph: paragraphs[first]!, offset: start },
          end: { paragraph: paragraphs[last]!, offset: end },
        },
        text: '',
      },
    ],
  });
  expect(response.ok).toBe(true);
}

const deleteParagraphsAt = (indexes: readonly number[]) =>
  tracked(async (c) => {
    const paragraphs = c.document.body.paragraphs;
    paragraphs.load('items');
    await c.sync();
    for (const index of indexes) paragraphs.items[index]!.delete();
    await c.sync();
  });

const typeInto =
  (index: number, words: string, where: 'Start' | 'End'): Edit =>
  async (c) => {
    const paragraphs = c.document.body.paragraphs;
    paragraphs.load('items');
    await c.sync();
    paragraphs.items[index]!.insertText(words, where);
    await c.sync();
  };

const onWord =
  (word: string, change: (range: Range) => void): Edit =>
  async (c) => {
    const found = c.document.body.search(word).getFirst();
    await c.sync();
    change(found);
    await c.sync();
  };

/** Alice edits, Bob edits while disconnected, then they reconnect. */
async function concurrently(r: Room, alice: Edit, bob: Edit) {
  r.pair.pause();
  await r.peers[0]!.runtime.run(alice);
  await r.peers[1]!.runtime.run(bob);
  r.sync();
  r.pair.resume();
  r.sync();
}

/** Both peers' saved bytes decide to the same texts, whatever those are. */
async function expectSameDecisions(r: Room) {
  const decisions: string[][] = [];
  for (const { editor } of r.peers) {
    const bytes = new Uint8Array(await editor.save());
    decisions.push([await decided(bytes, 'rejectAll'), await decided(bytes, 'acceptAll')]);
  }
  expect(decisions[0]).toEqual(decisions[1]!);
}

/**
 * Edits that split the same run concurrently keep both splits' text, a known limit of the
 * collaboration model, so those cases check only that the room stays ready and converges.
 */
const CONCURRENT: Record<
  string,
  { bob: Edit; reject?: string; accept?: string | readonly string[] }
> = {
  // Typing the deleting peer never saw stays out of the strike, at the edge of the struck text
  // too, and joins the next paragraph on accept.
  'types at the paragraph start': {
    bob: typeInto(1, 'Note ', 'Start'),
    reject: 'First clause\rNote Middle clause\rLast clause',
    accept: 'First clause\rNote Last clause',
  },
  'types at the paragraph end': {
    bob: typeInto(1, ' note', 'End'),
    reject: 'First clause\rMiddle clause note\rLast clause',
    accept: 'First clause\r noteLast clause',
  },
  'bolds the first word': {
    bob: onWord('Middle', (range) => (range.font.bold = true)),
  },
  'links the first word': {
    bob: onWord('Middle', (range) => (range.hyperlink = 'https://example.com')),
  },
  'proposes deleting the first word': {
    bob: tracked(onWord('Middle ', (range) => range.delete())),
  },
  'inserts a paragraph after it': {
    bob: async (c) => {
      const paragraphs = c.document.body.paragraphs;
      paragraphs.load('items');
      await c.sync();
      paragraphs.items[1]!.insertParagraph('Inserted', 'After');
      await c.sync();
    },
  },
  'centers it': {
    bob: async (c) => {
      const paragraphs = c.document.body.paragraphs;
      paragraphs.load('items');
      await c.sync();
      paragraphs.items[1]!.alignment = 'Centered';
      await c.sync();
    },
    reject: 'First clause\rMiddle clause\rLast clause',
    accept: 'First clause\rLast clause',
  },
  'deletes the same paragraph': {
    bob: deleteMiddleParagraph,
  },
};

for (const properties of [false, true])
  for (const order of Object.keys(ORDERS) as Order[])
    for (const [name, { bob, reject, accept }] of Object.entries(CONCURRENT))
      test(`${order}${properties ? ', paragraph properties' : ''}: a peer that ${name} while another deletes the paragraph stays ready`, async () => {
        const r = await room(fixture(properties ? THREE_WITH_PROPERTIES : THREE), order);
        try {
          await concurrently(r, deleteMiddleParagraph, bob);
          await converged(r);
          if (reject === undefined || accept === undefined) await expectSameDecisions(r);
          else await expectDecisions(r, reject, accept);
        } finally {
          r.close();
        }
      });

const MULTI_RUN: Record<string, string> = {
  'formatting runs':
    '<w:p><w:r><w:t xml:space="preserve">Middle </w:t></w:r>' +
    '<w:r><w:rPr><w:b/></w:rPr><w:t>clause</w:t></w:r></w:p>',
  hyperlink:
    '<w:p><w:r><w:t xml:space="preserve">Middle </w:t></w:r>' +
    '<w:hyperlink w:anchor="target"><w:r><w:t>clause</w:t></w:r></w:hyperlink></w:p>',
  'field result':
    '<w:p><w:r><w:t xml:space="preserve">Middle </w:t></w:r>' +
    '<w:r><w:fldChar w:fldCharType="begin"/></w:r>' +
    '<w:r><w:instrText xml:space="preserve"> QUOTE "x" </w:instrText></w:r>' +
    '<w:r><w:fldChar w:fldCharType="separate"/></w:r>' +
    '<w:r><w:t>clause</w:t></w:r><w:r><w:fldChar w:fldCharType="end"/></w:r></w:p>',
};

for (const order of Object.keys(ORDERS) as Order[])
  for (const [name, middle] of Object.entries(MULTI_RUN)) {
    const bytes = () => fixture(p('First clause') + middle + p('Last clause'));
    test(`${order}: typing in a paragraph of ${name} that another deletes is kept`, async () => {
      const r = await room(bytes(), order);
      try {
        await concurrently(r, deleteMiddleParagraph, typeInto(1, 'Note ', 'Start'));
        await converged(r);
        await expectDecisions(
          r,
          'First clause\rNote Middle clause\rLast clause',
          'First clause\rNote Last clause'
        );
      } finally {
        r.close();
      }
    });
    test(`${order}: a concurrent deletion of one run of ${name} stays deleted after reject`, async () => {
      const r = await room(bytes(), order);
      try {
        await concurrently(
          r,
          deleteMiddleParagraph,
          onWord('Middle ', (range) => range.delete())
        );
        await converged(r);
        await expectDecisions(r, 'First clause\rclause\rLast clause', 'First clause\rLast clause');
      } finally {
        r.close();
      }
    });
  }

for (const order of Object.keys(ORDERS) as Order[])
  test(`${order}: centering a paragraph without properties while a peer bolds its first word stays ready`, async () => {
    const r = await room(fixture(), order);
    try {
      const center: Edit = async (c) => {
        const paragraphs = c.document.body.paragraphs;
        paragraphs.load('items');
        await c.sync();
        paragraphs.items[1]!.alignment = 'Centered';
        await c.sync();
      };
      await concurrently(
        r,
        center,
        onWord('Middle', (range) => (range.font.bold = true))
      );
      const xml = await converged(r);
      expect(xml).toContain('center');
    } finally {
      r.close();
    }
  });

const centerMiddle: Edit = async (c) => {
  const paragraphs = c.document.body.paragraphs;
  paragraphs.load('items');
  await c.sync();
  paragraphs.items[1]!.alignment = 'Centered';
  await c.sync();
};

for (const properties of [false, true])
  for (const order of Object.keys(ORDERS) as Order[])
    test(`${order}${properties ? ', paragraph properties' : ''}: the author rejects a deletion a peer centered concurrently`, async () => {
      const r = await room(fixture(properties ? THREE_WITH_PROPERTIES : THREE), order);
      try {
        await concurrently(r, deleteMiddleParagraph, centerMiddle);
        await converged(r);
        await r.peers[0]!.runtime.run(async (c) => {
          c.document.body.revisions.rejectAll();
          await c.sync();
        });
        r.sync();
        await converged(r);
        for (const { runtime } of r.peers)
          await runtime.run(async (c) => {
            expect(await text(c)).toBe('First clause\rMiddle clause\rLast clause');
          });
      } finally {
        r.close();
      }
    });

for (const properties of [false, true])
  for (const order of Object.keys(ORDERS) as Order[])
    test(`${order}${properties ? ', paragraph properties' : ''}: a peer bolds the whole paragraph another deletes`, async () => {
      const r = await room(fixture(properties ? THREE_WITH_PROPERTIES : THREE), order);
      try {
        const boldWhole: Edit = async (c) => {
          const paragraphs = c.document.body.paragraphs;
          paragraphs.load('items');
          await c.sync();
          paragraphs.items[1]!.font.bold = true;
          await c.sync();
        };
        await concurrently(r, deleteMiddleParagraph, boldWhole);
        await converged(r);
        await expectDecisions(
          r,
          'First clause\rMiddle clause\rLast clause',
          'First clause\rLast clause'
        );
      } finally {
        r.close();
      }
    });

const MARKED =
  p('First clause') +
  '<w:bookmarkStart w:id="1" w:name="b1"/><w:bookmarkEnd w:id="1"/><w:commentRangeEnd w:id="9"/>' +
  p('Middle clause') +
  '<w:permEnd w:id="3"/>' +
  p('Last clause');

const MARKED_EDITS: Record<string, { bob: Edit; reject: string; accept: string }> = {
  'inserts a paragraph after the first': {
    bob: async (c) => {
      const paragraphs = c.document.body.paragraphs;
      paragraphs.load('items');
      await c.sync();
      paragraphs.items[0]!.insertParagraph('Inserted', 'After');
      await c.sync();
    },
    reject: 'First clause\rInserted\rMiddle clause\rLast clause',
    accept: 'Inserted\rLast clause',
  },
  'types at the start of the second': {
    bob: typeInto(1, 'Note ', 'Start'),
    reject: 'First clause\rNote Middle clause\rLast clause',
    accept: 'Note Last clause',
  },
};

for (const order of Object.keys(ORDERS) as Order[])
  for (const [name, { bob, reject, accept }] of Object.entries(MARKED_EDITS))
    test(`${order}: a peer ${name} while another deletes paragraphs across markers`, async () => {
      const r = await room(fixture(MARKED), order);
      try {
        await concurrently(r, deleteParagraphsAt([0, 1]), bob);
        await converged(r);
        // The markers do not split the deletion: one card on each peer.
        expect(r.peers.map((peer) => peer.editor.getReviewItems().length)).toEqual([1, 1]);
        await expectDecisions(r, reject, accept);
        await r.peers[1]!.runtime.run(async (c) => {
          c.document.body.revisions.acceptAll();
          await c.sync();
        });
        r.sync();
        await converged(r);
        const xml = await mainXml(r.peers[0]!.editor);
        for (const marker of [
          '<w:bookmarkStart',
          '<w:bookmarkEnd',
          '<w:commentRangeEnd',
          '<w:permEnd',
        ])
          expect(xml).toContain(marker);
      } finally {
        r.close();
      }
    });

const JOINED =
  p('Alpha one') +
  '<w:bookmarkStart w:id="1" w:name="b1"/><w:commentRangeStart w:id="4"/>' +
  p('Bravo two') +
  '<w:bookmarkEnd w:id="1"/><w:commentRangeEnd w:id="4"/>' +
  p('Charlie three');

/** The markers sit at the join point, after the kept text, and every range keeps its end. */
function expectJoinedMarkers(xml: string) {
  expect(xml).toMatch(
    /Alpha <\/w:t><\/w:r><w:bookmarkStart w:id="1" w:name="b1"\/><w:commentRangeStart w:id="4"\/><w:r>(?:<w:rPr\/>)?<w:t>two<\/w:t><\/w:r><\/w:p><w:bookmarkEnd w:id="1"\/><w:commentRangeEnd w:id="4"\/>/
  );
}

for (const order of Object.keys(ORDERS) as Order[])
  for (const accepter of [0, 1])
    test(`${order}: accepting a partial join on peer ${accepter} keeps every marker at the join`, async () => {
      const r = await room(fixture(JOINED), order);
      try {
        deleteSpan(r.peers[0]!.editor, 0, 6, 1, 6);
        r.sync();
        await converged(r);
        await r.peers[accepter]!.runtime.run(async (c) => {
          c.document.body.revisions.acceptAll();
          await c.sync();
        });
        r.sync();
        await converged(r);
        for (const { editor } of r.peers) expectJoinedMarkers(await mainXml(editor));
        const reopened = await DocxEditor.createServer(
          new Uint8Array(await r.peers[1]!.editor.save())
        );
        try {
          expectJoinedMarkers(strFromU8(unzipSync(await reopened.save())['word/document.xml']!));
        } finally {
          reopened.dispose();
        }
        expect(r.peers[accepter]!.editor.exec({ type: 'undo' }).ok).toBe(true);
        r.sync();
        await converged(r);
        const undone = await mainXml(r.peers[0]!.editor);
        expect(undone).toContain(
          '<w:bookmarkStart w:id="1" w:name="b1"/><w:commentRangeStart w:id="4"/><w:p'
        );
        // On the proposing peer the deletion and the accept can share one undo step, so undo
        // can return to the original document rather than to the pending deletion.
        expect(undone).toContain('<w:bookmarkEnd w:id="1"/><w:commentRangeEnd w:id="4"/>');
        expect(undone).not.toMatch(/Alpha <\/w:t><\/w:r><w:bookmarkStart/);
      } finally {
        r.close();
      }
    });

for (const order of Object.keys(ORDERS) as Order[])
  for (const undoer of [0, 1])
    test(`${order}: both peers accept the same partial join at once, then peer ${undoer} undoes`, async () => {
      const r = await room(fixture(JOINED), order);
      try {
        deleteSpan(r.peers[0]!.editor, 0, 6, 1, 6);
        r.sync();
        await converged(r);
        await concurrently(
          r,
          async (c) => {
            c.document.body.revisions.acceptAll();
            await c.sync();
          },
          async (c) => {
            c.document.body.revisions.acceptAll();
            await c.sync();
          }
        );
        await converged(r);
        // One copy of each start marker, at the join, on both peers and after reopening.
        for (const { editor } of r.peers) {
          const xml = await mainXml(editor);
          expect(xml.match(/<w:bookmarkStart /g)).toHaveLength(1);
          expect(xml.match(/<w:commentRangeStart /g)).toHaveLength(1);
          expectJoinedMarkers(xml);
        }
        const reopened = await DocxEditor.createServer(
          new Uint8Array(await r.peers[1]!.editor.save())
        );
        try {
          expectJoinedMarkers(strFromU8(unzipSync(await reopened.save())['word/document.xml']!));
        } finally {
          reopened.dispose();
        }
        expect(r.peers[undoer]!.editor.exec({ type: 'undo' }).ok).toBe(true);
        r.sync();
        await converged(r);
        const undone = await mainXml(r.peers[0]!.editor);
        expect(undone.match(/<w:bookmarkStart /g)).toHaveLength(1);
        expect(undone.match(/<w:commentRangeStart /g)).toHaveLength(1);
      } finally {
        r.close();
      }
    });

test('typing after a tracked deletion in the same run stays ordinary text', async () => {
  const r = await room(fixture());
  try {
    await concurrently(
      r,
      tracked(onWord('Middle', (range) => range.delete())),
      typeInto(1, ' kept', 'End')
    );
    await converged(r);
    await expectDecisions(
      r,
      'First clause\rMiddle clause kept\rLast clause',
      'First clause\r clause kept\rLast clause'
    );
  } finally {
    r.close();
  }
});

test('typing in a paragraph outside the deletion stays ordinary text', async () => {
  const r = await room(fixture());
  try {
    await concurrently(r, deleteMiddleParagraph, typeInto(2, ' kept', 'End'));
    await converged(r);
    await expectDecisions(
      r,
      'First clause\rMiddle clause\rLast clause kept',
      'First clause\rLast clause kept'
    );
  } finally {
    r.close();
  }
});

test('a whole-story tracked deletion converges with concurrent typing', async () => {
  const r = await room(fixture());
  try {
    const story = tracked(async (c) => {
      const range = c.document.body.getRange('Content');
      await c.sync();
      range.delete();
      await c.sync();
    });
    await concurrently(r, story, typeInto(1, 'User note: ', 'Start'));
    await converged(r);
    await expectDecisions(r, 'First clause\rUser note: Middle clause\rLast clause', 'User note: ');
  } finally {
    r.close();
  }
});

test('undo and redo of a tracked paragraph deletion converge on both peers', async () => {
  const r = await room(fixture());
  try {
    const original = await converged(r);
    await r.peers[0]!.runtime.run(deleteMiddleParagraph);
    r.sync();
    const deleted = await converged(r);
    expect(deleted).not.toBe(original);

    expect(r.peers[0]!.editor.exec({ type: 'undo' }).ok).toBe(true);
    r.sync();
    expect(await converged(r)).toBe(original);

    expect(r.peers[0]!.editor.exec({ type: 'redo' }).ok).toBe(true);
    r.sync();
    expect(await converged(r)).toBe(deleted);
  } finally {
    r.close();
  }
});

async function mainXml(editor: { save(): Promise<ArrayBuffer | Uint8Array> }) {
  const xml = strFromU8(unzipSync(new Uint8Array(await editor.save()))['word/document.xml']!);
  return xml.slice(xml.indexOf('<w:body>'), xml.indexOf('</w:body>'));
}

test('a peer that did not propose the deletion rejects it', async () => {
  const r = await room(fixture());
  try {
    await r.peers[0]!.runtime.run(deleteMiddleParagraph);
    r.sync();
    await r.peers[1]!.runtime.run(async (c) => {
      c.document.body.revisions.rejectAll();
      await c.sync();
    });
    r.sync();
    await converged(r);
    // The text and paragraph come back. The containers the author's replica created keep
    // replica-scoped ids elsewhere, so this replica cannot tell them from source containers
    // and leaves them empty, which reads the same as no properties.
    const xml = await mainXml(r.peers[0]!.editor);
    expect(xml).toContain('<w:pPr><w:rPr/></w:pPr><w:r><w:t>Middle clause</w:t></w:r>');
    expect(xml).not.toContain('<w:del');
    for (const { runtime } of r.peers)
      await runtime.run(async (c) => {
        expect(await text(c)).toBe('First clause\rMiddle clause\rLast clause');
      });
  } finally {
    r.close();
  }
});

test('a peer undoes its edit after a concurrent tracked paragraph deletion', async () => {
  const r = await room(fixture());
  try {
    await concurrently(r, deleteMiddleParagraph, typeInto(1, 'Note ', 'Start'));
    await converged(r);
    expect(r.peers[1]!.editor.exec({ type: 'undo' }).ok).toBe(true);
    r.sync();
    await converged(r);
    await expectDecisions(
      r,
      'First clause\rMiddle clause\rLast clause',
      'First clause\rLast clause'
    );
  } finally {
    r.close();
  }
});

test('a peer that edits offline and reconnects converges with a tracked paragraph deletion', async () => {
  const r = await room(fixture());
  try {
    r.pair.pause();
    await r.peers[0]!.runtime.run(deleteMiddleParagraph);
    await r.peers[1]!.runtime.run(typeInto(1, 'Offline ', 'Start'));
    r.sync();
    // Bob's session closes with his edit still held back, then reconnects on the same replica.
    const bob = r.peers.pop()!;
    bob.close();
    const remounted = await r.harness.remount(bob.peer);
    r.peers.push(r.mount(remounted, 'Bob'));
    r.pair.resume();
    r.sync();
    await converged(r);
    await expectDecisions(
      r,
      'First clause\rOffline Middle clause\rLast clause',
      'First clause\rOffline Last clause'
    );
  } finally {
    r.close();
  }
});

// The middle paragraph holds only an inline content control (`w:sdt`, CT_SdtRun). The deletion
// strikes the control whole, inside one `w:del`, so accept removes the control with its paragraph.
const CONTROL_MIDDLE =
  p('First clause') +
  '<w:p><w:sdt><w:sdtPr/><w:sdtContent><w:r><w:t xml:space="preserve">Middle clause</w:t></w:r>' +
  '</w:sdtContent></w:sdt></w:p>' +
  p('Last clause');
const STRUCK_CONTROL = /<w:del [^>]*>(?:(?!<\/w:del>).)*<w:sdt>/;

for (const order of Object.keys(ORDERS) as Order[]) {
  test(`${order}: deleting a paragraph that holds only a content control converges while a peer types after it`, async () => {
    const r = await room(fixture(CONTROL_MIDDLE), order);
    try {
      await concurrently(r, deleteMiddleParagraph, typeInto(2, ' kept', 'End'));
      await converged(r);
      for (const { editor } of r.peers) expect(await mainXml(editor)).toMatch(STRUCK_CONTROL);
      await expectDecisions(
        r,
        'First clause\rMiddle clause\rLast clause kept',
        'First clause\rLast clause kept'
      );
    } finally {
      r.close();
    }
  });

  test(`${order}: deleting a paragraph that holds only a content control converges while a peer types in the control`, async () => {
    const r = await room(fixture(CONTROL_MIDDLE), order);
    try {
      // "clause" in the middle paragraph, which is the control's content.
      const typeInControl: Edit = async (c) => {
        const paragraphs = c.document.body.paragraphs;
        paragraphs.load('items');
        await c.sync();
        const found = paragraphs.items[1]!.search('clause').getFirst();
        await c.sync();
        found.insertText('new ', 'Before');
        await c.sync();
      };
      r.pair.pause();
      await r.peers[0]!.runtime.run(deleteMiddleParagraph);
      await r.peers[1]!.runtime.run(typeInControl);
      expect(await mainXml(r.peers[1]!.editor)).toMatch(
        /<w:sdtContent>(?:(?!<\/w:sdtContent>).)*new (?:(?!<\/w:sdtContent>).)*<\/w:sdtContent>/
      );
      r.sync();
      r.pair.resume();
      r.sync();
      await converged(r);
      // The concurrent text stays outside the deletion inside one w:sdt (CT_SdtRun,
      // §17.5.2.31). Accepting the paragraph mark deletion joins it to the next paragraph.
      for (const { editor } of r.peers) {
        expect((await mainXml(editor)).match(/<w:sdt(?=[ >])/g)).toHaveLength(1);
      }
      await expectDecisions(
        r,
        'First clause\rMiddle new clause\rLast clause',
        'First clause\rnew Last clause'
      );
    } finally {
      r.close();
    }
  });
}

test('a tracked deletion of a paragraph that holds a content control undoes, redoes, and is accepted by a peer', async () => {
  const r = await room(fixture(CONTROL_MIDDLE));
  try {
    const original = await converged(r);
    await r.peers[0]!.runtime.run(deleteMiddleParagraph);
    r.sync();
    const deleted = await converged(r);
    expect(r.peers[0]!.editor.exec({ type: 'undo' }).ok).toBe(true);
    r.sync();
    expect(await converged(r)).toBe(original);
    expect(r.peers[0]!.editor.exec({ type: 'redo' }).ok).toBe(true);
    r.sync();
    expect(await converged(r)).toBe(deleted);

    await r.peers[1]!.runtime.run(async (c) => {
      c.document.body.revisions.acceptAll();
      await c.sync();
    });
    r.sync();
    await converged(r);
    for (const { editor, runtime } of r.peers) {
      expect(await mainXml(editor)).not.toContain('<w:sdt>');
      await runtime.run(async (c) => {
        expect(await text(c)).toBe('First clause\rLast clause');
      });
    }
  } finally {
    r.close();
  }
});

test('a peer rejects a tracked deletion of a paragraph that holds a content control', async () => {
  const r = await room(fixture(CONTROL_MIDDLE));
  try {
    await r.peers[0]!.runtime.run(deleteMiddleParagraph);
    r.sync();
    await r.peers[1]!.runtime.run(async (c) => {
      c.document.body.revisions.rejectAll();
      await c.sync();
    });
    r.sync();
    await converged(r);
    for (const { editor, runtime } of r.peers) {
      const xml = await mainXml(editor);
      expect(xml.match(/<w:sdt>/g)).toHaveLength(1);
      expect(xml).not.toContain('<w:del ');
      await runtime.run(async (c) => {
        expect(await text(c)).toBe('First clause\rMiddle clause\rLast clause');
      });
    }
    // The restored control survives save and reopen.
    const bytes = new Uint8Array(await r.peers[1]!.editor.save());
    expect(await decided(bytes, 'acceptAll')).toBe('First clause\rMiddle clause\rLast clause');
  } finally {
    r.close();
  }
});

test('collaboration still refuses a tracked replacement across paragraphs', async () => {
  const r = await room(fixture());
  try {
    const before = await converged(r);
    await expect(
      r.peers[0]!.runtime.run(
        tracked(async (c) => {
          const range = c.document.body.getRange('Content');
          await c.sync();
          range.insertText('Replaced', 'Replace');
          await c.sync();
        })
      )
    ).rejects.toMatchObject({ code: 'NotSupported' });
    expect(await converged(r)).toBe(before);
  } finally {
    r.close();
  }
});

/**
 * How much slower the large size is than the small one, as a multiple of how much larger it is.
 *
 * A test shard runs several files at once, so one run's wall clock measures its neighbors as
 * much as this code. Both sizes run in this process, interleaved, and each keeps its fastest
 * of two runs, so shared load cancels out of the ratio. A cost linear in the size answers
 * about 1 or less; a cost that grows with its square answers about the size ratio.
 */
async function growthBeyondLinear(
  [small, large]: readonly [number, number],
  timed: (size: number) => Promise<number>
): Promise<number> {
  const fastest = { [small]: Infinity, [large]: Infinity };
  for (let round = 0; round < 2; round += 1) {
    for (const size of [small, large]) fastest[size] = Math.min(fastest[size]!, await timed(size));
  }
  return fastest[large]! / fastest[small]! / (large / small);
}

test('a tracked deletion of a paragraph with many runs costs time linear in its runs', async () => {
  const deleteRuns = async (count: number) => {
    const runs = Array.from(
      { length: count },
      (_, index) =>
        `<w:r>${index % 2 ? '<w:rPr><w:b/></w:rPr>' : ''}<w:t xml:space="preserve">w${index} </w:t></w:r>`
    ).join('');
    const r = await room(fixture(p('First clause') + `<w:p>${runs}</w:p>` + p('Last clause')));
    try {
      const started = performance.now();
      await r.peers[0]!.runtime.run(deleteMiddleParagraph);
      r.sync();
      const elapsed = performance.now() - started;
      await converged(r);
      return elapsed;
    } finally {
      r.close();
    }
  };
  // A cost that grows with runs times struck text answers about 4 here.
  expect(await growthBeyondLinear([500, 2000], deleteRuns)).toBeLessThan(2.5);
}, 300_000);

test('a tracked deletion of a whole story in a room costs time linear in paragraphs', async () => {
  const deleteParagraphs = async (count: number) => {
    const body = Array.from({ length: count }, (_, index) => p(`Paragraph ${index}`)).join('');
    const r = await room(fixture(body));
    try {
      const started = performance.now();
      await r.peers[0]!.runtime.run(
        tracked(async (c) => {
          const range = c.document.body.getRange('Content');
          await c.sync();
          range.delete();
          await c.sync();
        })
      );
      r.sync();
      const elapsed = performance.now() - started;
      await converged(r);
      const xml = await mainXml(r.peers[1]!.editor);
      expect(xml.match(/<w:rPr><w:del /g)).toHaveLength(count - 1);
      expect(xml.match(/<w:delText>/g)).toHaveLength(count);
      return elapsed;
    } finally {
      r.close();
    }
  };
  // A cost that grows with the square of the paragraphs answers about 4 here.
  expect(await growthBeyondLinear([250, 1000], deleteParagraphs)).toBeLessThan(2.5);
}, 300_000);
