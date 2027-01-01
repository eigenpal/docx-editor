import { describe, expect, test } from 'bun:test';
import { readOoxmlPart, WML_NAMESPACE_URI, type OoxmlPart } from '../package/ooxml-tree.ts';
import { serializeOoxmlPart } from '../package/ooxml-serialize.ts';
import { createNodeIdAllocator, findNode, nodeIndexTestRecorder } from '../package/ooxml-edit.ts';
import { clearedRunChildren } from '../store/tree-op-nodes.ts';
import { segmentsOf } from '../store/tree-op-segments.ts';
import { applyTreeOp } from '../store/tree-ops.ts';
import { TreeDocumentStore } from '../store/tree-store.ts';
import { tryBodyRemoval } from '../store/prepared-body-ops.ts';
import {
  interiorOpCount,
  preparedBodyRemoval,
  removeBodyInterior,
  wholeBodyBlockRemoval,
  wholeBodyRemoval,
  wholeBodyReplacement,
} from '../store/whole-body-removal.ts';

function part(xml: string, name = '/word/document.xml'): OoxmlPart {
  const result = readOoxmlPart(xml, { name, contentType: 'application/xml' });
  if (!result.ok) throw new Error(result.reason);
  return result.part;
}
const tail = '<w:p><w:pPr><w:jc w:val="center"/></w:pPr></w:p>';
function documentPart(content: string, last = tail) {
  return part(
    `<w:document xmlns:w="${WML_NAMESPACE_URI}"><w:body>${content}${last}<w:sectPr><w:pgSz w:w="12240" w:h="15840"/></w:sectPr></w:body></w:document>`
  );
}
const text = '<w:r><w:t>content</w:t></w:r>';
const start = '<w:bookmarkStart w:id="1" w:name="target"/>';
const end = '<w:bookmarkEnd w:id="1"/>';
const table =
  '<w:tbl><w:tblGrid><w:gridCol w:w="3000"/></w:tblGrid><w:tr><w:tc><w:tcPr/><w:p>' +
  text +
  '</w:p><w:p/></w:tc></w:tr></w:tbl>';
const content = `<w:p>${start}${text}</w:p>${end}${table}<w:p>${text}</w:p>`;
function planOf(source: OoxmlPart) {
  const plan = wholeBodyRemoval(source);
  if (!plan) throw new Error('Expected complete body removal');
  return plan;
}

describe('whole body removal', () => {
  for (const [body, last] of [
    [content, tail],
    [`<w:p>${start}${text}</w:p><w:p>${text}${end}</w:p>${table}`, tail],
    [`<w:p>${text}</w:p>${table}`, tail],
    [
      content,
      tail.replace('</w:p>', text + '<w:r><w:rPr><w:b/></w:rPr><w:t>尾😀</w:t></w:r></w:p>'),
    ],
  ] as const) {
    test('matches the individual operations, including the selection and table paragraphs', () => {
      const sequential = new TreeDocumentStore(documentPart(body, last));
      const ops = planOf(sequential.part).ops;
      const expected = sequential.transact((tx) => {
        for (const op of ops) expect(tx.apply(op)).toBe(true);
      });
      expect(expected.ok).toBe(true);
      if (!expected.ok) return;
      const store = new TreeDocumentStore(documentPart(body, last));
      const original = store.part;
      const plan = planOf(original);
      expect(plan.ops).toEqual(ops);
      const recorder = nodeIndexTestRecorder();
      recorder.reset();
      const actual = store.transact((tx) => {
        expect(tryBodyRemoval(tx, plan.ops)).toBe(true);
      });
      expect(actual.ok).toBe(true);
      if (!actual.ok) return;
      const change = (value: typeof actual) => ({ ...value.change, commitId: undefined });
      expect(change(actual)).toEqual(change(expected));
      expect(serializeOoxmlPart(store.part)).toEqual(serializeOoxmlPart(sequential.part));
      expect(serializeOoxmlPart(store.part)).toContain('center');
      expect(serializeOoxmlPart(store.part)).toContain('12240');
      store.undo();
      expect(store.part).toBe(original);
      expect(findNode(store.part, plan.first.id)).toBe(plan.first);
      expect(recorder.completeBuilds).toBe(0);
      store.redo();
      expect(store.part.root).toBe(plan.remaining.root);
    });
  }

  test('replace a body with bookmarks and tables in one undoable transaction', () => {
    const body = content.replace('<w:p>', '<w:p><w:pPr><w:jc w:val="right"/></w:pPr>');
    const last = tail.replace('</w:p>', text + '</w:p>');
    const store = new TreeDocumentStore(documentPart(body, last));
    const before = store.part;
    const removal = planOf(before);
    const anchor = { paragraphId: removal.first.id, offset: 0 };
    const plan = wholeBodyReplacement(before, { anchor: removal.end, head: anchor });
    if (!plan) throw new Error('Expected whole replacement');
    expect(plan.collapseTo).toEqual(anchor);
    const insert = { op: 'insertText', ...anchor, text: 'new' } as const;
    const ops = [...plan.ops, insert];
    const sequential = new TreeDocumentStore(documentPart(body, last));
    const expected = sequential.transact((tx) => {
      for (const op of ops) expect(tx.apply(op)).toBe(true);
    });
    const result = store.transact((tx) => {
      expect(tryBodyRemoval(tx, ops)).toBe(true);
    });
    expect(expected.ok && result.ok).toBe(true);
    if (!expected.ok || !result.ok) return;
    expect({ ...result.change, commitId: '' }).toEqual({ ...expected.change, commitId: '' });
    const xml = serializeOoxmlPart(store.part);
    expect(xml).toEqual(serializeOoxmlPart(sequential.part));
    expect(xml).toContain('right');
    expect(xml).toContain('new');
    expect(xml).not.toContain('center');
    expect(xml).not.toContain('bookmark');
    store.undo();
    expect(store.part).toBe(before);
    store.redo();
    expect(serializeOoxmlPart(store.part)).toEqual(xml);
  });

  test('an invalid insertion after the removal rejects the entire replacement', () => {
    const store = new TreeDocumentStore(documentPart(content));
    const before = store.part;
    const removal = planOf(before);
    const anchor = { paragraphId: removal.first.id, offset: 0 };
    const plan = wholeBodyReplacement(before, { anchor, head: removal.end })!;
    const result = store.transact((tx) => {
      expect(
        tryBodyRemoval(tx, [...plan.ops, { op: 'insertText', ...anchor, offset: 99, text: 'bad' }])
      ).toBe(true);
    });
    expect(result.ok).toBe(false);
    expect(store.part).toBe(before);
    expect(store.canUndo).toBe(false);
  });

  test('both selection directions must include the complete last run', () => {
    const source = documentPart(content, `<w:p>${text}</w:p>`);
    const plan = planOf(source);
    const anchor = { paragraphId: plan.first.id, offset: 0 };
    const head = { paragraphId: plan.collapseTo.paragraphId, offset: 7 };
    expect(wholeBodyRemoval(source, { anchor, head })).toBe(plan);
    expect(wholeBodyRemoval(source, { anchor: head, head: anchor })).toBe(plan);
    expect(wholeBodyRemoval(source, { anchor, head: { ...head, offset: 6 } })).toBeNull();
    expect(wholeBodyRemoval(source, { anchor: { ...head, offset: 0 }, head: anchor })).toBeNull();
    expect(serializeOoxmlPart(plan.remaining)).not.toContain('content');
  });

  test('a preview of the retained paragraph keeps the original node id allocator', () => {
    const store = new TreeDocumentStore(documentPart(content));
    const reserved = createNodeIdAllocator(store.part)();
    const plan = planOf(store.part);
    expect(findNode(plan.remaining, plan.collapseTo.paragraphId)).toBeDefined();
    const result = store.transact((tx) => {
      expect(tryBodyRemoval(tx, plan.ops)).toBe(true);
    });
    expect(result.ok).toBe(true);
    expect(createNodeIdAllocator(store.part)()).not.toBe(reserved);
  });

  test('requires an exact selection and a complete unchanged operation list for this root', () => {
    const store = new TreeDocumentStore(documentPart(content));
    const plan = planOf(store.part);
    const anchor = { paragraphId: plan.first.id, offset: 0 };
    const head = plan.collapseTo;
    expect(wholeBodyRemoval(store.part, { anchor, head })).toBe(plan);
    expect(wholeBodyRemoval(store.part, { anchor: { ...anchor, offset: 1 }, head })).toBeNull();
    expect(wholeBodyRemoval(store.part, { anchor, head: anchor })).toBeNull();
    store.transact((tx) => {
      expect(tryBodyRemoval(tx, plan.ops.slice(1))).toBe(false);
      expect(
        tryBodyRemoval(
          tx,
          plan.ops.map((op) => ({ ...op }))
        )
      ).toBe(false);
      expect(tryBodyRemoval(tx, planOf(documentPart(content)).ops)).toBe(false);
    });
    expect(store.canUndo).toBe(false);
  });

  test('keeps the normal validation path for protected or actor-attributed edits', () => {
    const settings = part(
      `<w:settings xmlns:w="${WML_NAMESPACE_URI}"><w:documentProtection w:edit="readOnly" w:enforcement="1"/></w:settings>`,
      '/word/settings.xml'
    );
    const store = new TreeDocumentStore(documentPart(content), { settingsPart: () => settings });
    const plan = planOf(store.part);
    store.transact((tx) => {
      expect(tryBodyRemoval(tx, plan.ops)).toBe(false);
    });
    const shared = new TreeDocumentStore(documentPart(content));
    const remote = planOf(shared.part);
    shared.transact(
      (tx) => {
        expect(tryBodyRemoval(tx, remote.ops)).toBe(false);
      },
      { actorId: 'alice' }
    );
    expect(store.canUndo).toBe(false);
    expect(shared.canUndo).toBe(false);
  });

  test('whole block deletion accepts interior breaks without using them as text offsets', () => {
    for (const type of ['page', 'column', 'textWrapping']) {
      const br = `<w:r><w:br w:type="${type}"/></w:r>`;
      const body = `${content}<w:p>${text}${br}${text}</w:p>`;
      const source = documentPart(body);
      const scope = wholeBodyBlockRemoval(source)!;
      expect(scope).toBeTruthy();
      const store = new TreeDocumentStore(source);
      const result = store.transact((tx) => {
        expect(tryBodyRemoval(tx, scope.ops)).toBe(true);
      });
      expect(result.ok).toBe(true);
      expect(store.part.root).toBe(scope.remaining.root);
      const sequential = new TreeDocumentStore(source);
      expect(
        sequential.transact((tx) => {
          for (const op of scope.ops) expect(tx.apply(op)).toBe(true);
        }).ok
      ).toBe(true);
      expect(serializeOoxmlPart(sequential.part)).toBe(serializeOoxmlPart(scope.remaining));
      expect(serializeOoxmlPart(scope.remaining)).toBe(serializeOoxmlPart(documentPart('')));
      const first = source.root.children.find((n) => n.kind === 'body')!.children[0]!;
      const anchor = { paragraphId: first.id, offset: 0 };
      const head = scope.end;
      expect(wholeBodyBlockRemoval(source, { anchor: head, head: anchor })).toBe(scope);
      expect(wholeBodyBlockRemoval(source, { anchor: { ...anchor, offset: 1 }, head })).toBeNull();
      expect(wholeBodyRemoval(source)).toBeNull();
      expect(wholeBodyReplacement(source, { anchor, head })).toBeNull();
      const leading = documentPart(`<w:p>${br}</w:p>${body}`);
      expect(wholeBodyBlockRemoval(leading)).toBeTruthy();
      expect(wholeBodyRemoval(leading)).toBeNull();
      const point = '<w:bookmarkStart w:id="33" w:name="Edge"/><w:bookmarkEnd w:id="33"/>';
      expect(wholeBodyBlockRemoval(documentPart(`<w:p>${point}${text}</w:p>${body}`))).toBeNull();
      expect(wholeBodyBlockRemoval(documentPart(body, `<w:p>${br}</w:p>`))).toBeNull();
      expect(wholeBodyBlockRemoval(documentPart(body + `<w:p>${start}</w:p>`))).toBeNull();
      expect(
        wholeBodyBlockRemoval(documentPart(body + '<w:p><w:pPr><w:sectPr/></w:pPr></w:p>'))
      ).toBeNull();
    }
  });

  test('leaves other stories, unmatched markers, sections and non-text content to their usual planners', () => {
    for (const other of [
      `<w:p>${start}${text}</w:p>`,
      `<w:p>${text}</w:p>${end}`,
      '<w:p><w:pPr><w:sectPr/></w:pPr></w:p>',
      '<w:p><w:r><w:fldChar w:fldCharType="begin"/></w:r></w:p>',
      '<w:p><w:r><w:footnoteReference w:id="1"/></w:r></w:p>',
      '<w:p><w:commentRangeStart w:id="1"/></w:p>',
      '<w:p><w:sdt><w:sdtPr><w:lock w:val="contentLocked"/></w:sdtPr><w:sdtContent/></w:sdt></w:p>',
      '<w:p><w:r><w:drawing/></w:r></w:p>',
      '<w:p><w:ins w:id="1" w:author="other">' + text + '</w:ins></w:p>',
      '<w:p/>' + table.replace(text, '<w:r><w:endnoteReference w:id="1"/></w:r>'),
    ])
      expect(wholeBodyRemoval(documentPart(other))).toBeNull();
    expect(
      wholeBodyRemoval(
        documentPart(content, '<w:p><w:r><w:rPr><w:vanish/></w:rPr><w:t>Hidden</w:t></w:r></w:p>')
      )
    ).toBeNull();
    expect(
      wholeBodyRemoval(
        part(`<w:hdr xmlns:w="${WML_NAMESPACE_URI}"><w:p/><w:p/></w:hdr>`, '/word/header1.xml')
      )
    ).toBeNull();
  });
});

test('the large-range shortcut requires every original block deletion in order and the original source', () => {
  const block = `<w:p>${text}</w:p>`;
  const source = documentPart(block.repeat(4100), block);
  const whole = planOf(source);
  const middle = removeBodyInterior(
    source,
    { paragraphId: whole.first.id, offset: 2 },
    { ...whole.end, offset: 3 },
    () => 7
  );
  if (!middle) throw new Error('Expected interior plan');
  expect(interiorOpCount(middle.ops)).toBe(middle.ops.length);
  const changed = [...middle.ops];
  changed[1] = { ...changed[1]! };
  expect(interiorOpCount(changed)).toBe(0);
  expect(preparedBodyRemoval(source, null, changed)).toBeNull();
  expect(preparedBodyRemoval(source, null, middle.ops.slice(0, -1))).toBeNull();
  expect(preparedBodyRemoval(middle.remaining, null, middle.ops)).toBeNull();
  expect(preparedBodyRemoval(source, null, middle.ops)?.ok).toBe(true);
  const store = new TreeDocumentStore(source);
  const invalid = store.transact((tx) => {
    expect(tryBodyRemoval(tx, [...middle.ops, { op: 'deleteBlock', blockId: 'absent' }])).toBe(
      true
    );
  });
  expect(invalid.ok).toBe(false);
  expect(store.part === source).toBe(true);
});

test('clearing text on both sides of saved page breaks preserves their original runs and properties', () => {
  const marked =
    '<w:r><w:rPr><w:i/></w:rPr><w:t>abc</w:t><w:lastRenderedPageBreak/><w:t>def</w:t></w:r>';
  const before = documentPart(`<w:p><w:pPr/>${text}${marked}${marked}${text}</w:p>`);
  const first = planOf(before).first;
  const op = { op: 'deleteText', paragraphId: first.id, start: 0, end: 26 } as const;
  const expected = applyTreeOp(before, op);
  const actual = applyTreeOp(before, op, { deferValidation: true });
  if (!actual.ok || !expected.ok) throw new Error('Expected to clear the text');
  expect(actual.part.root).toEqual(expected.part.root);
  expect(serializeOoxmlPart(actual.part)).toContain(
    '<w:p><w:pPr/>' +
      '<w:r><w:rPr><w:i/></w:rPr><w:lastRenderedPageBreak/></w:r>'.repeat(2) +
      '</w:p>'
  );
});

test('the whole paragraph shortcut retains untouched empty runs in one pass', () => {
  const empty = '<w:r w:rsidR="00112233"><w:rPr><w:b/></w:rPr></w:r>';
  for (const prefix of [
    empty + text,
    '<w:ins w:id="7" w:author="Reader">' + empty + text + '</w:ins>',
  ]) {
    const before = documentPart('<w:p>' + prefix + text.repeat(63) + empty + '</w:p>');
    const body = before.root.children[0];
    const p = body?.kind === 'body' ? body.children[0] : null;
    if (p?.kind !== 'paragraph') throw new Error('Expected first paragraph');
    expect(findNode(before, p.id)).toBe(p);
    const segments = segmentsOf(p);
    const length = segments.at(-1)!.end;
    const kept = clearedRunChildren(before, p, segments, length, true);
    expect(kept).toHaveLength(2);
    const first = p.children[0];
    expect(kept?.[0]).toBe(first?.kind === 'revisionInsert' ? first.children[0] : first);
    expect(kept?.[1]).toBe(p.children.at(-1));
    expect(clearedRunChildren(before, p, segments, length)).toBeNull();
    const actual = applyTreeOp(
      before,
      { op: 'deleteText', paragraphId: p.id, start: 0, end: length },
      { deferValidation: true }
    );
    if (!actual.ok) throw new Error(actual.reason);
    expect(serializeOoxmlPart(actual.part)).toContain('<w:p>' + empty + empty + '</w:p>');
  }
});
