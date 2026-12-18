import { describe, expect, test } from 'bun:test';
import { readOoxmlPart, WML_NAMESPACE_URI } from '../package/ooxml-tree.ts';
import { serializeOoxmlPart } from '../package/ooxml-serialize.ts';
import { findNode } from '../package/ooxml-edit.ts';
import { TreeDocumentStore, type TreeModelChange } from '../store/tree-store.ts';
import { createBodyFormatDraft } from '../store/body-format-draft.ts';
import { tryPreparedBodyOps } from '../store/prepared-body-ops.ts';
import type { TreeDocOp } from '../store/tree-op-types.ts';

function open() {
  const xml =
    '<w:document xmlns:w="' +
    WML_NAMESPACE_URI +
    '"><w:body>' +
    '<w:p><w:r><w:t>abc</w:t></w:r></w:p>'.repeat(3) +
    '</w:body></w:document>';
  const parsed = readOoxmlPart(xml, { name: '/word/document.xml', contentType: 'application/xml' });
  if (!parsed.ok) throw new Error(parsed.reason);
  const store = new TreeDocumentStore(parsed.part);
  const body = parsed.part.root.children.find((n) => n.kind === 'body')!;
  const [first, second, third] = body.children.map((n) => n.id);
  const ops: TreeDocOp[] = [
    {
      op: 'setRunProperties',
      paragraphId: first!,
      start: 0,
      end: 3,
      properties: [{ localName: 'b' }],
    },
    { op: 'setParagraphMarkProperties', paragraphId: first!, properties: [{ localName: 'b' }] },
    {
      op: 'setParagraphProperties',
      paragraphId: second!,
      properties: [{ localName: 'jc', attributes: { val: 'center' } }],
    },
    { op: 'setListNumbering', paragraphId: third!, numId: '1', level: 0 },
  ];
  return { store, ops, first: first! };
}

describe('a staged body format', () => {
  test('keeps the previous index readable and publishes one validated edit with identical effects', () => {
    const { store, ops, first } = open();
    const before = store.part;
    const node = findNode(before, first);
    const draft = createBodyFormatDraft(store.package, before);
    const changes: TreeModelChange[] = [];
    store.subscribe((change) => changes.push(change));
    expect(draft.apply(ops.slice(0, 2))).toBe(true);
    expect(draft.apply(ops.slice(2))).toBe(true);
    expect(store.part).toBe(before);
    expect(findNode(store.part, first)).toBe(node);
    expect(store.historyDepth).toBe(0);
    expect(changes).toHaveLength(0);
    const result = draft.publish((staged) =>
      store.transact((ctx) => {
        expect(tryPreparedBodyOps(ctx, staged)).toBe(true);
      })
    );
    expect(result.ok).toBe(true);
    expect(changes).toHaveLength(1);
    const { store: direct } = open();
    expect(
      direct.transact((ctx) => {
        for (const op of ops) ctx.apply(op);
      })
    ).toEqual(result);
    expect(serializeOoxmlPart(store.part)).toEqual(serializeOoxmlPart(direct.part));
    store.undo();
    expect(store.part).toBe(before);
    expect(findNode(store.part, first)).toBe(node);
    store.redo();
    expect(store.part).toBe(draft.part());
  });

  test('a rejected slice leaves the entire selection unchanged', () => {
    const { store, ops } = open();
    const before = store.part;
    const draft = createBodyFormatDraft(store.package, before);
    expect(draft.apply(ops)).toBe(true);
    expect(
      draft.apply([{ op: 'setParagraphProperties', paragraphId: 'missing', properties: [] }])
    ).toBe(false);
    expect(() => draft.publish(() => {})).toThrow('incomplete-format');
    expect(store.part).toBe(before);
    expect(store.historyDepth).toBe(0);
  });

  test('only the exact untracked local batch can reuse a draft', () => {
    const { store, ops, first } = open();
    const draft = createBodyFormatDraft(store.package, store.part);
    expect(draft.apply(ops)).toBe(true);
    draft.publish((staged) => {
      store.transact((ctx) => {
        expect(tryPreparedBodyOps(ctx, staged.slice(0, -1))).toBe(false);
        expect(tryPreparedBodyOps(ctx, [...staged.slice(0, -1), { ...staged.at(-1)! }])).toBe(
          false
        );
      });
      store.transact(
        (ctx) => {
          expect(tryPreparedBodyOps(ctx, staged)).toBe(false);
        },
        { actorId: 'participant' }
      );
      store.transact((ctx) => {
        ctx.apply({ op: 'insertText', paragraphId: first, offset: 0, text: '!' });
      });
      store.transact((ctx) => {
        expect(tryPreparedBodyOps(ctx, staged)).toBe(false);
      });
    });
    expect(store.historyDepth).toBe(1);
    expect(serializeOoxmlPart(store.part)).toContain('!abc');
  });
});
