// Only a suggested break that changes how the next section starts leaves a record there:
// `w:sectPrChange` (CT_SectPrChange, ECMA-376 Part 1 §17.13.5.32). A document without a record needs
// no search for suggested breaks. The search reads the whole body.
//
// Each step runs on a new document, and on one that already keeps the result of the search. Equal
// reads show that the step adds no search. They do not show a list of the sections that both runs
// repeat, so each step also has an exact number of lists of the document that it starts from.
// That number is for one store operation. An editor command can run other steps that list them.

import { expect, spyOn, test } from 'bun:test';
import {
  applyTreeOp,
  readOoxmlPart,
  reviewItemKey,
  revisionItemsOf,
  type OoxmlElement,
  type OoxmlPart,
} from '../index.ts';
import * as references from '../package/hf-references.ts';
import { planRevisionBatch } from '../store/revision-batch.ts';
import { anyOtherSectionChange, suggestedBreakStarts } from '../store/suggested-section-break.ts';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const run = (text: string) => `<w:r><w:t>${text}</w:t></w:r>`;
const section = (type: string) => `<w:sectPr><w:type w:val="${type}"/></w:sectPr>`;
// Three sections, and one tracked insertion (`w:ins`, §17.13.5.18) that belongs to none of them.
const BODY =
  `<w:p>${run('One')}<w:ins w:id="1" w:author="Ada">${run('New')}</w:ins></w:p>` +
  `<w:p><w:pPr>${section('oddPage')}</w:pPr>${run('Two')}</w:p>` +
  `<w:p>${run('Watched')}</w:p>` +
  `<w:p><w:pPr>${section('continuous')}</w:pPr>${run('Three')}</w:p>` +
  `<w:p>${run('Four')}</w:p>${section('nextPage')}`;
const WATCHED = 2;

const childrenOf = (part: OoxmlPart) => (part.root.children[0] as OoxmlElement).children;
const sectionCount = (part: OoxmlPart) => references.collectSectionPropertyNodes(part.root).length;

/**
 * Reads of one paragraph from the children of `w:body` while `step` runs, and the number of times
 * the step lists the sections of `part`, the document before it.
 */
function reads<Input, Result>(
  known: boolean,
  prepare: (part: OoxmlPart) => Input,
  step: (part: OoxmlPart, input: Input) => Result
) {
  const read = readOoxmlPart(`<w:document xmlns:w="${W}"><w:body>${BODY}</w:body></w:document>`, {
    name: '/word/document.xml',
    contentType: 'app/xml',
  });
  if (!read.ok) throw new Error(read.reason);
  const body = read.part.root.children[0] as OoxmlElement;
  let count = 0;
  const children = [...body.children];
  const watched = children[WATCHED]!;
  Object.defineProperty(children, WATCHED, { enumerable: true, get: () => (count++, watched) });
  const part = {
    ...read.part,
    root: { ...read.part.root, children: [{ ...body, children }] } as OoxmlElement,
  };
  const input = prepare(part);
  if (known) suggestedBreakStarts(part.root);
  const list = spyOn(references, 'collectSectionPropertyNodes');
  try {
    count = 0;
    const result = step(part, input);
    const lists = list.mock.calls.filter(([root]) => root === part.root).length;
    return { count, lists, result };
  } finally {
    list.mockRestore();
  }
}

/** Run `step` both ways, with `lists` lists each time. Returns the result from the new document. */
function withoutSearch<Input, Result>(
  lists: number,
  prepare: (part: OoxmlPart) => Input,
  step: (part: OoxmlPart, input: Input) => Result
): Result {
  const first = reads(false, prepare, step);
  const second = reads(true, prepare, step);
  expect(first.count).toBe(second.count);
  expect([first.lists, second.lists]).toEqual([lists, lists]);
  return first.result;
}
const nothing = () => undefined;
// Listed before the count: the list of changes reuses the one of the document before it.
const keysOf = (part: OoxmlPart) => revisionItemsOf(part).map(reviewItemKey);

test('the count sees one search, and none after its result is kept', () => {
  const search = (part: OoxmlPart) => suggestedBreakStarts(part.root);
  const first = reads(false, nothing, search);
  expect(first.count).toBeGreaterThan(0);
  expect(first.lists).toBe(1);
  expect(reads(true, nothing, search)).toMatchObject({ count: 0, lists: 0 });
});

for (const action of ['accept', 'reject'] as const) {
  const plan = (part: OoxmlPart, keys = keysOf(part)) =>
    planRevisionBatch(part, action, keys, undefined, { explicit: true, countRemaining: false });

  test(`planning to ${action} an insertion does not search for suggested breaks`, () => {
    const { ops, result } = withoutSearch(0, keysOf, plan);
    expect(ops).toHaveLength(1);
    expect(result.resolved).toHaveLength(1);
    expect(result.skipped).toEqual([]);
  });

  test(`the ${action} operation lists the earlier sections once`, () => {
    const applied = withoutSearch(
      1,
      (part) => plan(part),
      (part, { ops }) => applyTreeOp(part, ops[0]!)
    );
    if (!applied.ok) throw new Error(applied.reason);
    expect(revisionItemsOf(applied.part)).toEqual([]);
    expect(sectionCount(applied.part)).toBe(3);
  });
}

test('the operation that removes a section break lists the earlier sections once', () => {
  const removed = withoutSearch(
    1,
    (part) => childrenOf(part).map((child) => child.id),
    (part, ids) => applyTreeOp(part, { op: 'joinParagraphs', firstId: ids[3]!, secondId: ids[4]! })
  );
  if (!removed.ok) throw new Error(removed.reason);
  expect(sectionCount(removed.part)).toBe(2);
});

test('the check for another pending section change lists the sections once', () => {
  expect(withoutSearch(1, nothing, anyOtherSectionChange)).toBe(false);
});
