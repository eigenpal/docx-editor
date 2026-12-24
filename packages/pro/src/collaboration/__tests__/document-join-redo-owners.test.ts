/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
import { expect, setSystemTime, test } from 'bun:test';
import * as Y from 'yjs';
import { asLogicalId } from '../document/identity.ts';
import { isOutOfDocument } from '../document/paragraph-inline-index.ts';
import { DocumentRegistry } from '../document/registry.ts';
import {
  ORDERS,
  type Order,
  type Room,
  caret,
  lines,
  paragraphs,
  registerEditorDOM,
  room,
  savedXml,
  typeAt,
} from './document-empty-join-support';
import { createPeerHarness, nodeText, walk, zipDocument } from './document-peer-support';

registerEditorDOM();

// Backspace removes a paragraph break (w:p, CT_P, ECMA-376 Part 1 §17.3.1.22).
// Selecting the first blank paragraph instead can delete that paragraph deliberately.
function join(editor: Room['alice'], index = 1) {
  caret(editor, index, 0);
  editor.surface!.deleteBackward();
}

async function check(r: Room, expected: string[], deliver = true) {
  r.sync();
  if (deliver) {
    r.deliverCarol();
    r.sync();
  }
  const others = [r.bob, await r.late()];
  if (deliver) others.push(r.carol!);
  expect(lines(r.alice)).toEqual(expected);
  const saved = await savedXml(r.alice);
  for (const editor of others) {
    expect(lines(editor)).toEqual(expected);
    expect(await savedXml(editor)).toBe(saved);
  }
}

for (const order of Object.keys(ORDERS) as Order[]) {
  for (const first of ['A', '']) {
    for (const late of [false, true]) {
      const title = [order, first || 'blank', late ? 'after Redo' : 'before Undo'].join(', ');
      test(`${title} when both writers remove the same break`, async () => {
        const r = await room(order, [first, '', 'D'], true);
        const { alice, bob } = r;
        try {
          typeAt(r.carol!, 1, 0, 'XY');
          r.concurrently(
            () => join(alice),
            () => join(bob)
          );
          const text = late ? '' : 'XY';
          await check(r, [first + text, 'D'], !late);
          expect(alice.exec({ type: 'undo' }).ok).toBe(true);
          await check(r, [first + text, 'D'], !late);
          expect(bob.exec({ type: 'undo' }).ok).toBe(true);
          await check(r, [first, text, 'D'], !late);
          expect(alice.exec({ type: 'redo' }).ok).toBe(true);
          await check(r, [first + 'XY', 'D']);
          expect(bob.exec({ type: 'redo' }).ok).toBe(true);
          await check(r, [first + 'XY', 'D']);
          expect(bob.exec({ type: 'undo' }).ok).toBe(true);
          await check(r, [first + 'XY', 'D']);
          expect(alice.exec({ type: 'undo' }).ok).toBe(true);
          await check(r, [first, 'XY', 'D']);
          expect(alice.exec({ type: 'redo' }).ok).toBe(true);
          typeAt(bob, 0, first.length + 1, '!');
          await check(r, [first + 'X!Y', 'D']);
        } finally {
          r.close();
        }
      });
    }
  }

  for (const middle of ['B', '']) {
    test(`${order}: Redo requires a live destination after moving ${middle || 'a blank paragraph'}`, async () => {
      const r = await room(order, ['A', middle, '', 'D'], true);
      const { alice, bob } = r;
      try {
        typeAt(r.carol!, 2, 0, 'XY');
        r.concurrently(
          () => join(alice, 2),
          () => join(bob, 2)
        );
        await check(r, ['A', middle + 'XY', 'D']);
        expect(alice.exec({ type: 'undo' }).ok).toBe(true);
        r.sync();
        expect(bob.exec({ type: 'undo' }).ok).toBe(true);
        await check(r, ['A', middle, 'XY', 'D']);
        join(r.carol!);
        await check(r, ['A' + middle, 'XY', 'D']);
        const session = bob.surface!.session;
        const blockId = session.paragraphIds()[0]!;
        expect(session.applyTreeOps([{ op: 'deleteBlock', blockId }]).committed).toBe(true);
        await check(r, ['XY', 'D']);
        const before = Y.encodeStateAsUpdate(r.aliceDoc);
        expect(alice.snapshot().canRedo).toBe(false);
        expect(alice.exec({ type: 'redo' }).ok).toBe(false);
        expect(Y.encodeStateAsUpdate(r.aliceDoc)).toEqual(before);
        await check(r, ['XY', 'D']);
        expect(bob.exec({ type: 'undo' }).ok).toBe(true);
        await check(r, ['A' + middle, 'XY', 'D']);
        expect(alice.snapshot().canRedo).toBe(true);
        expect(alice.exec({ type: 'redo' }).ok).toBe(true);
        await check(r, ['A' + middle + 'XY', 'D']);
        expect(alice.exec({ type: 'undo' }).ok).toBe(true);
        await check(r, ['A' + middle, 'XY', 'D']);
      } finally {
        r.close();
      }
    });
  }

  test(`${order}: Redo follows the replacement of the last letter before the break`, async () => {
    const r = await room(order, ['AB', '', 'D'], true);
    try {
      typeAt(r.carol!, 1, 0, 'XY');
      r.concurrently(
        () => join(r.alice),
        () => join(r.bob)
      );
      await check(r, ['ABXY', 'D']);
      expect(r.alice.exec({ type: 'undo' }).ok).toBe(true);
      r.sync();
      expect(r.bob.exec({ type: 'undo' }).ok).toBe(true);
      await check(r, ['AB', 'XY', 'D']);
      const paragraphId = r.carol!.surface!.session.paragraphIds()[0]!;
      r.carol!.surface!.setSelection({
        anchor: { paragraphId, offset: 0 },
        head: { paragraphId, offset: 2 },
      });
      expect(r.carol!.exec({ type: 'insertText', text: 'C' }).ok).toBe(true);
      await check(r, ['C', 'XY', 'D']);
      expect(r.alice.exec({ type: 'redo' }).ok).toBe(true);
      await check(r, ['CXY', 'D']);
      expect(r.alice.exec({ type: 'undo' }).ok).toBe(true);
      await check(r, ['C', 'XY', 'D']);
    } finally {
      r.close();
    }
  });
}

for (const removeTable of [false, true]) {
  test(`a missing destination keeps the whole Redo group available, table=${removeTable}`, async () => {
    const h = createPeerHarness('redo-join', { offlineEditing: true }, ORDERS['Alice first']);
    try {
      // A table can disappear while the paragraph still has a parent cell
      // (w:tbl, CT_Tbl, ECMA-376 Part 1 §17.4.37 and w:tc, CT_Tc, §17.4.65).
      const body = removeTable
        ? '<w:tbl><w:tblGrid><w:gridCol w:w="3200"/></w:tblGrid><w:tr><w:tc>' +
          paragraphs(['A', '']) +
          '</w:tc></w:tr></w:tbl>' +
          paragraphs(['D'])
        : paragraphs(['A', '', 'D']);
      const { alice, bob, pause, resume } = await h.pair(zipDocument(body));
      const session = alice.room.session;
      const verify = async (expected: string[]) => {
        const late = await h.joinDetached(alice, 'carol');
        h.expectConverged(alice, bob);
        h.expectConverged(alice, late);
        const text: string[] = [];
        walk(late.store.bodyStore().part.root, (node) => {
          if (node.kind === 'paragraph') text.push(nodeText(node));
        });
        expect(text).toEqual(expected);
      };
      pause();
      const group = session.beginUndoGroup();
      try {
        h.apply(alice, [
          { op: 'insertText', paragraphId: h.paragraphIdAt(alice, 2), offset: 0, text: '!' },
        ]);
        h.apply(alice, [
          {
            op: 'joinParagraphs',
            firstId: h.paragraphIdAt(alice, 0),
            secondId: h.paragraphIdAt(alice, 1),
          },
        ]);
      } finally {
        group.end();
      }
      h.apply(bob, [
        { op: 'insertText', paragraphId: h.paragraphIdAt(bob, 1), offset: 0, text: 'XY' },
      ]);
      resume();
      await verify(['AXY', '!D']);
      expect(session.undo()).toBe(true);
      await verify(['A', 'XY', 'D']);
      // Bob must undo just the removal, even when both edits share a capture window.
      const removal = bob.room.session.beginUndoGroup();
      try {
        let blockId = h.paragraphIdAt(bob, 0);
        if (removeTable) {
          walk(bob.store.bodyStore().part.root, (node) => {
            if (node.kind === 'table') blockId = node.id;
          });
        }
        h.apply(bob, [{ op: 'deleteBlock', blockId }]);
      } finally {
        removal.end();
      }
      await verify(removeTable ? ['D'] : ['XY', 'D']);
      const before = Y.encodeStateAsUpdate(alice.ydoc);
      expect(session.canRedo()).toBe(false);
      expect(session.redo()).toBe(false);
      expect(Y.encodeStateAsUpdate(alice.ydoc)).toEqual(before);
      await verify(removeTable ? ['D'] : ['XY', 'D']);
      expect(bob.room.session.undo()).toBe(true);
      await verify(['A', 'XY', 'D']);
      expect(session.canRedo()).toBe(true);
      expect(session.redo()).toBe(true);
      await verify(['AXY', '!D']);
      expect(session.undo()).toBe(true);
      await verify(['A', 'XY', 'D']);
    } finally {
      h.cleanup();
    }
  });
}

for (const direction of ['undo', 'redo'] as const) {
  test(`a superseded margin edit cannot skip a join during ${direction}`, async () => {
    // Use an existing w:pgMar (CT_PageMar, ECMA-376 Part 1 §17.6.11) in
    // w:sectPr (CT_SectPr, §17.6.17). The second edit replaces the first.
    const body =
      paragraphs(['A', '', 'D']) +
      '<w:sectPr><w:pgMar w:top="720" w:right="720" w:bottom="720" w:left="720"/></w:sectPr>';
    const r = await room('Alice first', [], false, body);
    const { alice, bob } = r;
    let now = Date.now();
    const tick = () => setSystemTime(new Date((now += 60_000)));
    const margin = (editor: Room['alice'], marginTopTwips: number) => {
      tick();
      const result = editor.surface!.session.applyTreeOps([
        { op: 'setSectionProperties', marginTopTwips },
      ]);
      expect(result.committed).toBe(true);
      r.sync();
    };
    try {
      if (direction === 'redo') margin(alice, 1200);
      tick();
      r.concurrently(
        () => join(alice),
        () => typeAt(bob, 1, 0, 'XY')
      );
      await check(r, ['AXY', 'D'], false);
      if (direction === 'undo') {
        margin(alice, 1200);
        margin(bob, 1800);
        expect(alice.exec({ type: 'undo' }).ok).toBe(true);
        await check(r, ['AXY', 'D'], false);
      }
      expect(alice.exec({ type: 'undo' }).ok).toBe(true);
      await check(r, ['A', 'XY', 'D'], false);
      if (direction === 'redo') {
        expect(alice.exec({ type: 'undo' }).ok).toBe(true);
        margin(bob, 1800);
      }
      tick();
      const session = bob.surface!.session;
      const blockId = session.paragraphIds()[0]!;
      expect(session.applyTreeOps([{ op: 'deleteBlock', blockId }]).committed).toBe(true);
      await check(r, ['XY', 'D'], false);
      const before = Y.encodeStateAsUpdate(r.aliceDoc);
      if (direction === 'redo') expect(alice.exec({ type: 'redo' }).ok).toBe(true);
      expect(alice.snapshot().canRedo).toBe(false);
      expect(alice.exec({ type: 'redo' }).ok).toBe(false);
      expect(Y.encodeStateAsUpdate(r.aliceDoc)).toEqual(before);
      await check(r, ['XY', 'D'], false);
      expect(bob.exec({ type: 'undo' }).ok).toBe(true);
      await check(r, ['A', 'XY', 'D'], false);
      expect(alice.exec({ type: 'redo' }).ok).toBe(true);
      await check(r, ['AXY', 'D'], false);
    } finally {
      setSystemTime();
      r.close();
    }
  });
}

test('check the current part root without sorting the directory for each Redo check', () => {
  const doc = new Y.Doc();
  const registry = new DocumentRegistry(doc);
  try {
    // A parsed main part starts at w:document (CT_Document, ECMA-376 Part 1 §17.2.3).
    const name = '/word/document.xml';
    const root = asLogicalId(name + '#0');
    const part = { name, id: 'part:' + name, rootLogicalId: root, contentType: 'application/xml' };
    registry.putXmlPart(part);
    let scans = 0;
    const placement = {
      schema: registry.schema,
      limits: registry.limits,
      isTombstoned: () => false,
      parentOf: () => null,
      partEntries: () => {
        scans += 1;
        return registry.partEntries();
      },
    };
    for (let i = 0; i < 16; i++) expect(isOutOfDocument(placement, root)).toBe(false);
    expect(scans).toBe(0);
    // A matching path cannot make a different root visible. A moved root is still live.
    registry.putXmlPart({ ...part, rootLogicalId: asLogicalId('replacement') });
    expect(isOutOfDocument(placement, root)).toBe(true);
    registry.putXmlPart({ ...part, name: '/word/renamed.xml' });
    expect(isOutOfDocument(placement, root)).toBe(false);
  } finally {
    registry.destroy();
    doc.destroy();
  }
});
