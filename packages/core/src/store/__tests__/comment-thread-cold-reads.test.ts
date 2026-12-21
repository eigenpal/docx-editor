// Cold reads of large comment threads: one read of each attribute list, one thread-state lookup
// per comment, and a linear reply walk when a thread answers a tracked change.
//
// A w:comment (CT_Comment, ECMA-376 Part 1, 17.13.4.2) carries @w:id, @w:author, @w:initials
// and @w:date. Thread links and resolved state come from w15:commentEx and @w16cid:parentId,
// outside Part 1. The results must stay the same as the reads before this change, for flat,
// nested, cyclic, spread and malformed threads.

import { describe, expect, test } from 'bun:test';
import { readOoxmlPart, type OoxmlNode, type OoxmlPart } from '../package/ooxml-tree.ts';
import {
  commentsOfPart,
  threadStateOfPart,
  type CommentThreadState,
} from '../store/comment-reads.ts';
import {
  commentItemsOf,
  linkRevisionReplies,
  type LinkableReviewItem,
} from '../store/review-reads.ts';
import {
  referenceCommentItemsOf,
  referenceCommentsOfPart,
  referenceRevisionThreads,
  referenceThreadStateOfPart,
} from './comment-thread-cold-reads-reference.ts';

const NS =
  'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" ' +
  'xmlns:w14="http://schemas.microsoft.com/office/word/2010/wordml" ' +
  'xmlns:w15="http://schemas.microsoft.com/office/word/2012/wordml" ' +
  'xmlns:w16cid="http://schemas.microsoft.com/office/word/2016/wordml/cid"';

function random(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 2 ** 32;
  };
}

function part(xml: string, name: string): OoxmlPart {
  const read = readOoxmlPart(xml, { name, contentType: 'application/xml' });
  if (!read.ok) throw new Error(read.reason);
  return read.part;
}

const paraIdOf = (index: number) => (0x1000 + index).toString(16).padStart(8, '0');

type Shape = 'flat' | 'chain' | 'ring' | 'spread' | 'random';

/** Parent index of comment `index` for one thread shape, or null for a head. */
function parentIndex(shape: Shape, index: number, size: number, next: () => number) {
  if (shape === 'flat') return index === 0 ? null : 0;
  if (shape === 'chain') return index === 0 ? null : index - 1;
  if (shape === 'ring') return (index + size - 1) % size;
  if (shape === 'spread') return index === 0 ? null : Math.floor((index - 1) / 4);
  return next() < 0.25 ? null : Math.floor(next() * (size + 2));
}

interface Fixture {
  readonly comments: OoxmlPart;
  readonly extended: OoxmlPart;
  readonly anchors: Parameters<typeof commentItemsOf>[1];
}

/** A generated thread, with malformed keys, missing records and coincident ranges mixed in. */
function fixture(shape: Shape, size: number, seed: number): Fixture {
  const next = random(seed);
  let comments = '';
  let records = '';
  const anchors: Parameters<typeof commentItemsOf>[1][number][] = [];
  for (let index = 0; index < size; index += 1) {
    const roll = next();
    // Mixed-case paraIds: the record key and the stated parent upper-case both sides.
    const own = roll < 0.3 ? paraIdOf(index).toUpperCase() : paraIdOf(index);
    const optional =
      (roll < 0.8 ? ` w:initials="I${index % 3}"` : '') +
      (roll > 0.2 ? ` w:date="2026-01-0${(index % 9) + 1}T10:00:00Z"` : '') +
      (roll > 0.1 ? ` w:author="A${index % 4}"` : '');
    const parent = parentIndex(shape, index, size, next);
    const named =
      next() < 0.2
        ? ` w16cid:parentId="${next() < 0.1 ? index : Math.floor(next() * (size + 2))}"`
        : '';
    // A comment with no w:id is not listed.
    const id = roll > 0.97 ? '' : ` w:id="${index}"`;
    const body =
      roll < 0.05
        ? '<w:tbl><w:tr><w:tc><w:p><w:r><w:t>t</w:t></w:r></w:p></w:tc></w:tr></w:tbl>'
        : `<w:p w14:paraId="${paraIdOf(index + size)}"/><w:p w14:paraId="${own}"><w:r><w:t>c${index}</w:t></w:r></w:p>` +
          (roll > 0.9 ? '<w:tbl><w:tr><w:tc><w:p/></w:tc></w:tr></w:tbl>' : '');
    comments += `<w:comment${id}${named}${optional}>${body}</w:comment>`;
    if (next() < 0.85) {
      const parentAttribute =
        parent === null
          ? ''
          : ` w15:paraIdParent="${next() < 0.5 ? paraIdOf(parent) : paraIdOf(parent).toUpperCase()}"`;
      const done = ['1', '0', 'true', 'on', 'off', 'TRUE', ''][Math.floor(next() * 7)];
      records += `<w15:commentEx w15:paraId="${own}"${parentAttribute}${
        done === '' ? '' : ` w15:done="${done}"`
      }/>`;
    }
    if (next() < 0.7) {
      const paragraph = `p${Math.floor(next() * 4)}`;
      const start = Math.floor(next() * 3);
      const end = next() < 0.2 ? start : start + 1 + Math.floor(next() * 2);
      anchors.push({
        commentId: String(index),
        partName: '/word/document.xml',
        start: { paragraphId: paragraph, offset: start },
        end: { paragraphId: paragraph, offset: end },
        orphaned: next() < 0.1,
      });
    }
  }
  // A second anchor for one id: the later one wins.
  if (anchors.length > 1) anchors.push({ ...anchors[0]!, end: { paragraphId: 'p9', offset: 9 } });
  return {
    comments: part(`<w:comments ${NS}>${comments}</w:comments>`, '/word/comments.xml'),
    extended: part(`<w15:commentsEx ${NS}>${records}</w15:commentsEx>`, '/word/x.xml'),
    anchors,
  };
}

/** Values and key order both, so a record keeps the shape its readers saw. */
function shapeOf(value: unknown): string {
  return JSON.stringify(value, (_key, inner: unknown) => {
    if (inner instanceof Map) return [...inner.entries()];
    if (inner && typeof inner === 'object' && 'kind' in inner && 'children' in inner) {
      return (inner as unknown as { id: string }).id;
    }
    if (inner && typeof inner === 'object' && !Array.isArray(inner)) {
      return Object.entries(inner);
    }
    return inner;
  });
}

const SHAPES: readonly Shape[] = ['flat', 'chain', 'ring', 'spread', 'random'];

describe('comment thread cold reads', () => {
  test('give the same records, states and cards as before, for every thread shape', () => {
    for (const shape of SHAPES) {
      for (let seed = 1; seed <= 60; seed += 1) {
        const size = 1 + (seed % 23);
        const { comments, extended, anchors } = fixture(shape, size, seed);
        const records = commentsOfPart(comments);
        expect(shapeOf(records)).toBe(shapeOf(referenceCommentsOfPart(comments)));
        const states = threadStateOfPart(extended);
        expect(shapeOf(states)).toBe(shapeOf(referenceThreadStateOfPart(extended)));
        const items = commentItemsOf(records, anchors, states);
        expect(shapeOf(items)).toBe(shapeOf(referenceCommentItemsOf(records, anchors, states)));
      }
    }
  });

  test('read each comment attribute list once, where the earlier reads scanned it per name', () => {
    const { comments, extended } = fixture('spread', 400, 7);
    const counted = (target: OoxmlPart) => {
      let reads = 0;
      let entries = 0;
      const wrap = (node: OoxmlNode): OoxmlNode => {
        if (node.kind === 'textValue') return node;
        const listed = node.kind === 'comment' || node.localName === 'commentEx';
        if (listed) entries += node.attributes.length;
        const attributes = listed
          ? new Proxy(node.attributes, {
              get(list, key, receiver) {
                if (typeof key === 'string' && /^\d+$/.test(key)) reads += 1;
                return Reflect.get(list, key, receiver);
              },
            })
          : node.attributes;
        return { ...node, attributes, children: node.children.map(wrap) } as OoxmlNode;
      };
      return {
        part: { ...target, root: wrap(target.root) } as OoxmlPart,
        reads: () => reads,
        entries,
      };
    };
    for (const [target, read, reference] of [
      [comments, commentsOfPart, referenceCommentsOfPart],
      [extended, threadStateOfPart, referenceThreadStateOfPart],
    ] as const) {
      const now = counted(target);
      (read as (part: OoxmlPart) => unknown)(now.part);
      // Gain: each entry is read once.
      expect(now.reads()).toBe(now.entries);
      // Control: the same counter sees the per-name scans of the earlier reads.
      const before = counted(target);
      (reference as (part: OoxmlPart) => unknown)(before.part);
      expect(before.reads()).toBeGreaterThan(2 * before.entries);
    }
  });

  test('look up the thread state of each comment once', () => {
    const { comments, extended, anchors } = fixture('chain', 500, 3);
    const records = commentsOfPart(comments);
    let lookups = 0;
    class CountedStates extends Map<string, CommentThreadState> {
      override get(key: string) {
        lookups += 1;
        return super.get(key);
      }
    }
    const states = new CountedStates(threadStateOfPart(extended));
    const keyed = records.filter((record) => record.paraId !== undefined).length;
    commentItemsOf(records, anchors, states);
    expect(lookups).toBe(keyed);
    lookups = 0;
    referenceCommentItemsOf(records, anchors, states);
    expect(lookups).toBe(2 * keyed);
  });
});

describe('linkRevisionReplies on a thread that answers a tracked change', () => {
  const range = (paragraphId: string, start: number, end: number) => ({
    partName: '/word/document.xml',
    start: { paragraphId, offset: start },
    end: { paragraphId, offset: end },
  });

  function threadItems(shape: Shape, size: number, seed: number): LinkableReviewItem[] {
    const next = random(seed);
    const span = range('p', 0, 4);
    const items: LinkableReviewItem[] = [
      { kind: 'revision', id: 'r-outer', ranges: [span], replyIds: [], nesting: 0 },
      { kind: 'revision', id: 'r-inner', ranges: [span], replyIds: [], nesting: 1 },
      { kind: 'revision', id: 'r-other', ranges: [range('q', 0, 2)], replyIds: [] },
    ];
    const repliesOf = new Map<number, string[]>();
    const parents: (number | null)[] = [];
    for (let index = 0; index < size; index += 1) {
      const parent = parentIndex(shape, index, size, next);
      parents.push(parent === index ? null : parent);
      if (parent !== null && parent !== index) {
        const bucket = repliesOf.get(parent) ?? [];
        bucket.push(`c${index}`);
        repliesOf.set(parent, bucket);
      }
    }
    for (let index = 0; index < size; index += 1) {
      const parent = parents[index];
      // Some heads sit on another span or have no range; a dropped comment leaves a stale id.
      if (next() < 0.05 && index > 0) continue;
      items.push({
        kind: 'comment',
        id: `c${index}`,
        ...(parent === null || parent === undefined ? {} : { parentId: `c${parent}` }),
        range: next() < 0.1 ? null : next() < 0.2 ? range('q', 0, 2) : span,
        replyIds: repliesOf.get(index) ?? [],
        orphaned: next() < 0.05,
      });
    }
    return items;
  }

  const threadsOf = (items: readonly LinkableReviewItem[]) => {
    const threads = new Map<string, string[]>();
    for (const item of items) {
      if (item.kind === 'revision' && item.replyIds && item.replyIds.length > 0) {
        threads.set(item.id, [...item.replyIds]);
      }
    }
    return threads;
  };

  test('moves the same conversation, in the same order, for every thread shape', () => {
    for (const shape of SHAPES) {
      for (let seed = 1; seed <= 80; seed += 1) {
        const items = threadItems(shape, 1 + (seed % 31), seed);
        const linked = linkRevisionReplies(items);
        const expected = referenceRevisionThreads(items);
        expect([...threadsOf(linked)].sort()).toEqual([...expected].sort());
        // Check every normalized link as well as the ordered revision threads.
        const retained = new Set(
          items.filter((entry) => entry.kind === 'comment').map((entry) => entry.id)
        );
        const owners = new Map<string, string>();
        for (const [revision, thread] of expected)
          for (const id of thread) owners.set(id, revision);
        const allItems = items.map((entry) => {
          if (entry.kind === 'revision')
            return { ...entry, replyIds: expected.get(entry.id) ?? [] };
          const { parentId, ...item } = entry;
          return {
            ...item,
            ...(parentId !== undefined && retained.has(parentId) ? { parentId } : {}),
            replyIds: (item.replyIds ?? []).filter((id) => retained.has(id)),
            ...(owners.has(entry.id) ? { parentRevisionId: owners.get(entry.id) } : {}),
          };
        });
        expect(linked).toStrictEqual(allItems);
        for (const [revision, thread] of expected) {
          for (const id of thread) {
            const item = linked.find((entry) => entry.id === id) as {
              parentRevisionId?: string;
            };
            expect(item.parentRevisionId).toBe(revision);
          }
        }
        // Idempotent: a second pass keeps every item.
        const again = linkRevisionReplies(linked);
        again.forEach((item, index) => expect(item).toBe(linked[index]!));
      }
    }
  });

  test('walks a large flat thread without shifting or passing all replies as arguments', () => {
    const size = 30_000;
    const items = threadItems('flat', size, 11).map((item) =>
      item.kind === 'comment' ? { ...item, range: range('p', 0, 4), orphaned: false } : item
    );
    // First give the revision a shorter conversation. Appending a second
    // thread to the same revision used to spread every reply into push.
    items.splice(3, 0, {
      kind: 'comment',
      id: 'first',
      range: range('p', 0, 4),
      replyIds: [],
      orphaned: false,
    });
    // A spread into push can exhaust the argument limit on engines with a
    // lower limit than the test runner. Measure argument count independently.
    const counts = (run: () => void) => {
      const { shift, push } = Array.prototype;
      let shifts = 0;
      let widest = 0;
      Array.prototype.shift = function counted(this: unknown[]) {
        shifts += 1;
        return shift.call(this);
      };
      Array.prototype.push = function measured(this: unknown[], ...values: unknown[]) {
        widest = Math.max(widest, values.length);
        return push.apply(this, values);
      };
      try {
        run();
        return { shifts, widest };
      } finally {
        Array.prototype.shift = shift;
        Array.prototype.push = push;
      }
    };
    let linked: LinkableReviewItem[] = [];
    const result = counts(() => {
      linked = linkRevisionReplies(items);
    });
    expect(result.shifts).toBe(0);
    expect(result.widest).toBeLessThanOrEqual(2);
    const inner = linked.find((item) => item.id === 'r-inner')!;
    // A flat thread has one head. The retained children follow in source order.
    expect(inner.replyIds).toEqual(
      items.filter((item) => item.kind === 'comment').map((item) => item.id)
    );
    // Keep the control small enough to run the old spread on engines with a low argument limit.
    const controlSize = 1_000;
    const control = items.slice(0, controlSize);
    const previous = counts(() => referenceRevisionThreads(control));
    expect(previous.shifts).toBeGreaterThanOrEqual(controlSize / 2);
    expect(previous.widest).toBeGreaterThanOrEqual(controlSize / 2);
  });
});
