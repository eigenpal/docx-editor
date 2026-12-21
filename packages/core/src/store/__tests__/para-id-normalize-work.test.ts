// Opening a part does no repeated identity work.
//
// `normalizeParagraphIdentity` (para-id.ts) mints w14:paraId on w:p (CT_P, ECMA-376
// Part 1 §17.3.1.22). On a part that an XML reader built, it validates only the root and the
// rebuilt spine as a delta. It walks the whole part again only for a part that no reader
// built. A second call for the same reader part reuses the first result.
//
// The counters are spies on the module namespace. Each test restores them, so no other test
// file in the same process sees a wrapped validator.
import { afterEach, beforeEach, expect, spyOn, test } from 'bun:test';
import { readOoxmlPart } from '../package/ooxml-tree.ts';
import { createNodeIdAllocator } from '../package/ooxml-edit.ts';
import * as validation from '../package/ooxml-validate.ts';
import { normalizeParagraphIdentity } from '../package/para-id.ts';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';

let full: ReturnType<typeof spyOn<typeof validation, 'validateOoxmlPart'>>;
let delta: ReturnType<typeof spyOn<typeof validation, 'validateOoxmlPartDelta'>>;
beforeEach(() => {
  full = spyOn(validation, 'validateOoxmlPart');
  delta = spyOn(validation, 'validateOoxmlPartDelta');
});
afterEach(() => {
  full.mockRestore();
  delta.mockRestore();
});

function parse(body: string) {
  const result = readOoxmlPart(`<w:document xmlns:w="${W}"><w:body>${body}</w:body></w:document>`, {
    name: '/word/document.xml',
    contentType: 'application/xml',
  });
  if (!result.ok) throw new Error(result.reason);
  return result.part;
}

test('a parsed part validates as a delta, and a second call reuses the result', () => {
  const part = parse('<w:p/><w:p/>'.repeat(50));
  const normalized = normalizeParagraphIdentity(part);
  expect(normalized).not.toBe(part);
  expect(full).toHaveBeenCalledTimes(0);
  expect(delta).toHaveBeenCalledTimes(1);
  expect(normalizeParagraphIdentity(part)).toBe(normalized);
  expect(normalizeParagraphIdentity(normalized)).toBe(normalized);
  expect(full).toHaveBeenCalledTimes(0);
  expect(delta).toHaveBeenCalledTimes(1);
});

test('a copied root that no reader built gets the full validation each time', () => {
  const parsed = parse('<w:p/>');
  const part = Object.freeze({ ...parsed, root: Object.freeze({ ...parsed.root }) });
  const normalized = normalizeParagraphIdentity(part);
  expect(normalized).not.toBe(part);
  expect(full).toHaveBeenCalledTimes(1);
  expect(delta).toHaveBeenCalledTimes(0);
  // Its tree is not known to be frozen to the last node, so nothing is reused.
  normalizeParagraphIdentity(part);
  expect(full).toHaveBeenCalledTimes(2);
});

test('normalization keeps node ids reserved on the input after the first read', () => {
  const part = parse('<w:p/>');
  const first = normalizeParagraphIdentity(part);
  // A separate read can start allocating on the original part. Reuse must
  // preserve its reservations without overwriting the first result's state.
  const allocate = createNodeIdAllocator(part);
  const reserved = allocate();
  const next = normalizeParagraphIdentity(part);
  expect(createNodeIdAllocator(next)()).not.toBe(reserved);
  expect(normalizeParagraphIdentity(part)).toBe(next);
  expect(normalizeParagraphIdentity(first)).toBe(first);
});

test('independent allocations on the reader part and an earlier result stay separate', () => {
  const part = parse('<w:p/>');
  const first = normalizeParagraphIdentity(part);
  const reserveFirst = createNodeIdAllocator(first);
  const taken = [reserveFirst(), reserveFirst(), reserveFirst()];
  const allocatedOnInput = createNodeIdAllocator(part)();
  const next = normalizeParagraphIdentity(part);
  expect(createNodeIdAllocator(next)()).not.toBe(allocatedOnInput);
  expect(taken).not.toContain(createNodeIdAllocator(first)());
});
