// The field-code scan runs over every story block list on a full layout pass, and on each
// keystroke inside multi-paragraph field codes. It stays linear in paragraphs and markers:
// each field marks its range once, and a field nested past `MAX_FIELD_NESTING` is skipped.
//
// A complex field runs from a `w:fldChar` (CT_FldChar, §17.16.18) of `ST_FldCharType`
// `begin` to its `end` (§17.18.29), and complex fields can nest (§17.16.18). Its field codes are
// `w:instrText` runs (CT_Text, §17.16.23).
//
// These tests count the scan's work instead of timing it, so a busy machine cannot fail them.
// They count four measures during one scan, and fail with the actual count and its limit:
// - paragraph reads: reads of an entry in the block list. The scan reads each block once to
//   follow its markers and once to collect the result.
// - paragraph cache reads: marker and content flag queries, even on a copy of the block list.
// - range work: reads and writes of an entry in the scan's `Int32Array` difference arrays. Each
//   closed field adds 1 where its range starts and subtracts 1 past its end, and the collect
//   pass reads each entry once.
// - marks: `Set.prototype.add` calls. Each paragraph enters each result set at most once.
// A rescan of each field's paragraphs adds paragraph reads, and a loop over each field's range
// adds range work or marks. If the scan changes its data structures, adapt the counters.
// Use a benchmark to measure elapsed time.

import { describe, expect, test } from 'bun:test';
import { readOoxmlPart, type OoxmlElement } from '@docx-editor.dev/core/store';
import { MAX_FIELD_NESTING } from '../../store/package/field-nodes.ts';
import { scanFieldInstructionParagraphs } from '../field-instruction-paragraphs.ts';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const begin =
  '<w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText>IF "</w:instrText></w:r>';
const end =
  '<w:r><w:fldChar w:fldCharType="separate"/></w:r><w:r><w:fldChar w:fldCharType="end"/></w:r>';
const SCAN = 'scanFieldInstructionParagraphs';

function blocksOf(paragraphs: readonly string[]): OoxmlElement[] {
  const result = readOoxmlPart(
    `<w:document xmlns:w="${W}"><w:body>${paragraphs.map((p) => `<w:p>${p}</w:p>`).join('')}</w:body></w:document>`,
    { name: '/word/document.xml', contentType: 'application/xml' }
  );
  if (!result.ok) throw new Error(result.reason);
  const body = result.part.root.children.find((child) => child.kind !== 'textValue')!;
  return (body as OoxmlElement).children as OoxmlElement[];
}

interface ScanWork {
  paragraphReads: number;
  paragraphCacheReads: number;
  rangeWork: number;
  marks: number;
}

const isIndex = (key: string | symbol): boolean => typeof key === 'string' && /^\d+$/.test(key);

/** Runs one scan and counts its paragraph reads, range work, and marks. */
function measuredScan(blocks: readonly OoxmlElement[]): {
  result: ReturnType<typeof scanFieldInstructionParagraphs>;
  work: ScanWork;
} {
  const work: ScanWork = { paragraphReads: 0, paragraphCacheReads: 0, rangeWork: 0, marks: 0 };
  const countedBlocks = new Proxy(blocks, {
    get(target, key, receiver) {
      if (isIndex(key)) work.paragraphReads += 1;
      return Reflect.get(target, key, receiver);
    },
  });
  const NativeInt32Array = globalThis.Int32Array;
  const nativeAdd = Set.prototype.add;
  const paragraphs = new WeakSet<object>(blocks);
  const nativeGet = WeakMap.prototype.get;
  const countedInt32Array = function (length: number) {
    return new Proxy(new NativeInt32Array(length), {
      get(target, key) {
        if (isIndex(key)) work.rangeWork += 1;
        const value: unknown = Reflect.get(target, key);
        return typeof value === 'function' ? value.bind(target) : value;
      },
      set(target, key, value) {
        if (isIndex(key)) work.rangeWork += 1;
        return Reflect.set(target, key, value);
      },
    });
  };
  // The scan is synchronous, so the counters see only its own work.
  try {
    WeakMap.prototype.get = function <K extends object, V>(this: WeakMap<K, V>, key: K) {
      if (paragraphs.has(key)) work.paragraphCacheReads += 1;
      return nativeGet.call(this, key) as V | undefined;
    };
    globalThis.Int32Array = countedInt32Array as unknown as Int32ArrayConstructor;
    Set.prototype.add = function <T>(this: Set<T>, value: T) {
      work.marks += 1;
      return nativeAdd.call(this, value);
    };
    return { result: scanFieldInstructionParagraphs(countedBlocks), work };
  } finally {
    WeakMap.prototype.get = nativeGet;
    globalThis.Int32Array = NativeInt32Array;
    Set.prototype.add = nativeAdd;
  }
}

/**
 * Each field in these fixtures spans at least one paragraph. It contributes one join
 * and four read-modify-write operations in the difference arrays.
 */
function expectLinearWork(
  label: string,
  blocks: readonly OoxmlElement[],
  expectedJoins: number
): ReturnType<typeof scanFieldInstructionParagraphs> {
  const { result, work } = measuredScan(blocks);
  expect(result.joins).toHaveLength(expectedJoins);
  const fields = result.joins.length;
  const limits: ScanWork = {
    paragraphReads: 2 * blocks.length,
    paragraphCacheReads: 2 * blocks.length,
    rangeWork: 2 * blocks.length + 8 * fields,
    marks: result.inside.size + result.spanned.size,
  };
  const over = (Object.keys(limits) as (keyof ScanWork)[])
    .filter((measure) => work[measure] > limits[measure])
    .map((measure) => `${measure} ${work[measure]} > limit ${limits[measure]}`);
  if (over.length > 0) {
    throw new Error(
      `${SCAN} did too much work for ${label} (${blocks.length} blocks, ${fields} fields): ${over.join('; ')}`
    );
  }
  return result;
}

/** `count` fields, each nested in the one before, every character in its own paragraph. */
const nested = (count: number) =>
  blocksOf([
    ...Array.from({ length: count }, () => begin),
    ...Array.from({ length: count }, () => end),
  ]);

/** Three overlapping fields that each span the whole story of `count` field-code paragraphs. */
const story = (count: number) =>
  blocksOf([
    begin + begin + begin,
    ...Array.from({ length: count }, () => '<w:r><w:instrText>x</w:instrText></w:r>'),
    end + end + end,
  ]);

describe('the field-code scan cost', () => {
  test('deep nesting keeps the fields within the cap and stays linear', () => {
    for (const count of [1000, 4000]) {
      // The four outer fields stay; the outermost one spans every paragraph between its ends.
      const result = expectLinearWork(`${count} nested fields`, nested(count), MAX_FIELD_NESTING);
      expect(result.inside.size).toBe(2 * count - 2);
      expect(result.joins).toHaveLength(4);
    }
  });

  test('fields that each span the whole story mark it once', () => {
    for (const count of [5000, 20_000]) {
      const result = expectLinearWork(`3 fields over ${count} paragraphs`, story(count), 3);
      expect(result.inside.size).toBe(count);
      expect(result.spanned.size).toBe(count);
    }
  });

  test('separate fields do not repeat work on earlier paragraphs', () => {
    const count = 2000;
    const blocks = blocksOf(
      Array.from({ length: count }, () => [
        begin,
        '<w:r><w:instrText>x</w:instrText></w:r>',
        end,
      ]).flat()
    );
    const result = expectLinearWork('fields in sequence', blocks, count);
    const inside = Array.from({ length: count }, (_, i) => 3 * i + 1);
    expect([...result.inside]).toEqual(inside);
    expect([...result.spanned]).toEqual(inside);
    expect(result.joins).toEqual(inside.map((i) => ({ first: i - 1, last: i + 1 })));
  });

  test('the work counters see the scan', () => {
    // Guards the counters themselves: a scan that they cannot see would pass every limit.
    const { work } = measuredScan(story(10));
    expect(work.paragraphReads).toBeGreaterThan(0);
    expect(work.paragraphCacheReads).toBeGreaterThan(0);
    expect(work.rangeWork).toBeGreaterThan(0);
    expect(work.marks).toBeGreaterThan(0);
  });
});
