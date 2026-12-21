// Runs the review-path benchmark CLI on a small generated fixture in `--json` mode and checks
// its reads against values that this test computes on its own from the package XML and from the
// generator's report. It asserts counts of work and reference reuse, never times: a benchmark
// that measures a missing API, drops revisions, serves a stale queue, re-derives the whole queue
// per keystroke or rebuilds an unchanged projection fails here.
import { afterAll, beforeAll, expect, spyOn, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { strFromU8, unzipSync } from 'fflate';
import { blankDocumentBytes } from '../../packages/core/src/store/package/blank-document.ts';
import * as order from '../../packages/core/src/store/store/review-paragraph-order.ts';
import { openTreeSession } from '../../packages/core/src/binding/index.ts';
import { reviewModule } from '../../packages/pro/src/index.ts';

interface StageResult {
  stage: string;
  ms?: number;
  note?: string;
  values?: Record<string, number>;
  skipped?: string;
  info?: true;
}

const root = resolve(import.meta.dir, '..', '..');
const bench = 'scripts/bench/review-bench.ts';
let dir = '';
let fixture = '';
let generatorReport = '';
let stages: StageResult[] = [];

function spawn(args: string[]) {
  return spawnSync(process.execPath, args, { cwd: root, encoding: 'utf8', timeout: 120_000 });
}

function run(args: string[]) {
  const result = spawn(args);
  if (result.status !== 0) {
    throw new Error(`${args.join(' ')} failed:\n${result.stderr}${result.stdout}`);
  }
  return result.stdout;
}

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), 'review-bench-'));
  fixture = join(dir, 'review-1x.docx');
  generatorReport = run(['scripts/create-review-20x-fixture.mjs', '1', fixture]);
  // The path follows the flag, to check that the CLI does not read only the first argument.
  stages = JSON.parse(run([bench, '--json', fixture]));
});

afterAll(() => {
  if (dir) rmSync(dir, { recursive: true, force: true });
});

function stageNamed(name: string): StageResult {
  const found = stages.find((entry) => entry.stage === name);
  if (!found) throw new Error(`missing stage: ${name}`);
  return found;
}

function valuesOf(name: string): Record<string, number> {
  const found = stageNamed(name);
  if (!found.values) throw new Error(`stage has no values: ${name}`);
  return found.values;
}

/** The distinct `w:id` values of the elements that `pattern` matches, from the raw XML. */
function idsIn(xml: string, pattern: RegExp): Set<string> {
  const ids = new Set<string>();
  for (const match of xml.matchAll(pattern)) ids.add(match[1]!);
  return ids;
}

test('every stage runs and reports a finite time', () => {
  for (const name of [
    'openTreeSession',
    'reviewItems (cold, document open)',
    'reviewItems (cached)',
    'hasReviewContent',
    'tracked-change predicate (cold)',
    'tracked-change predicate (cached)',
    'reviewItems after keystroke (plain ¶)',
    'reviewItems after keystroke (revision ¶)',
    'tracked-change predicate (after keystroke)',
    'tracked-change predicate (after keystroke, cached)',
    'collectReviewItems (fresh root)',
    'collectReviewItems (repeat, unchanged tree)',
    'revisionItemsOf',
    'locateSites',
    'commentAnchorsOfStory',
    'paragraphOrderOfPart',
    'commentsOfPart',
    'layoutSemanticDocument (cold)',
    'layout (no-change, warm)',
    'layout with predicate (new layout session)',
    'layout with predicate (no-change, warm)',
  ]) {
    const entry = stageNamed(name);
    expect(entry.skipped).toBeUndefined();
    expect(Number.isFinite(entry.ms)).toBe(true);
    expect(entry.ms).toBeGreaterThanOrEqual(0);
  }
  for (const entry of stages) {
    // Only description entries have no time. A skip has a reason and no time.
    if (entry.info) expect(entry.ms).toBeUndefined();
    else expect(entry.skipped ?? entry.ms).toBeDefined();
  }
  expect(stageNamed('fixture').note).not.toContain(dir);
});

test('the queue holds each comment and revision of the package XML exactly once', () => {
  const parts = unzipSync(new Uint8Array(readFileSync(fixture)));
  const documentXml = strFromU8(parts['word/document.xml']!);
  const commentsXml = strFromU8(parts['word/comments.xml']!);
  const xmlCommentIds = idsIn(commentsXml, /<w:comment\s[^>]*?w:id="([^"]+)"/g);
  const xmlRevisionIds = idsIn(documentXml, /<w:(?:ins|del)\s[^>]*?w:id="([^"]+)"/g);

  // The generator reports its own totals. Check them against the XML first, so a generator
  // change cannot shrink both sides of the comparison below.
  const reported = /(\d+) comments, (\d+) tracked-change sites/.exec(generatorReport);
  expect(reported).not.toBeNull();
  expect(xmlCommentIds.size).toBe(Number(reported![1]));
  expect(xmlRevisionIds.size).toBe(Number(reported![2]));

  const counts = valuesOf('reviewItems (cold, document open)');
  expect(counts.comments).toBe(xmlCommentIds.size);
  // Each `w:ins` and `w:del` has its own id and is one queue item in this fixture.
  expect(counts.revisions).toBe(xmlRevisionIds.size);
  expect(counts.items).toBe(xmlCommentIds.size + xmlRevisionIds.size);
  // Opening derives the queue once. The second read reuses it.
  expect(counts.fullDerivations).toBe(1);
  expect(valuesOf('reviewItems (cached)')).toEqual({
    sameQueue: 1,
    fullDerivations: 0,
    paragraphDerivations: 0,
  });
});

test('the predicate covers each revision once and then reads from the cache', () => {
  const revisions = valuesOf('reviewItems (cold, document open)').revisions!;
  // The bench predicate hides exactly one revision: the first in the queue.
  expect(valuesOf('tracked-change predicate (cold)')).toEqual({
    calls: revisions,
    revisions,
    visibleRevisions: revisions - 1,
    filtered: 1,
    sameQueue: 0,
    sameFilter: 0,
    sameVisible: 0,
  });
  // A repeated read of the unchanged queue makes no call and returns the same references.
  expect(valuesOf('tracked-change predicate (cached)')).toEqual({
    calls: 0,
    revisions,
    visibleRevisions: revisions - 1,
    filtered: 1,
    sameQueue: 1,
    sameFilter: 1,
    sameVisible: 1,
  });
});

test('a keystroke patches at most its own paragraph and never derives the whole queue', () => {
  // An edit in a paragraph without review content carries the queue over.
  expect(valuesOf('reviewItems after keystroke (plain ¶)')).toEqual({
    keystrokes: 10,
    fullDerivations: 0,
    paragraphDerivations: 0,
  });
  // An edit in a revision's paragraph derives only that paragraph's revisions.
  const revisionEdit = valuesOf('reviewItems after keystroke (revision ¶)');
  expect(revisionEdit.keystrokes).toBe(10);
  expect(revisionEdit.fullDerivations).toBe(0);
  // The first insertion moves the revision. The remaining insertions extend the plain run.
  expect(revisionEdit.paragraphDerivations).toBe(1);
});

test('typing with a review queue reuses the paragraph order', () => {
  const opened = openTreeSession(new Uint8Array(readFileSync(fixture)), {
    reviewModel: reviewModule().review!,
  });
  if (!opened.ok) throw new Error(opened.reason);
  const { session } = opened;
  const read = spyOn(order, 'paragraphOrderOfPart');
  try {
    const queue = session.reviewItems();
    const revision = queue.find((item) => item.kind === 'revision' && item.ranges.length);
    if (revision?.kind !== 'revision') throw new Error('expected a revision with a range');
    const paragraphId = revision.ranges[0]!.start.paragraphId;
    expect(read).toHaveBeenCalled();
    read.mockClear();
    for (let i = 0; i < 10; i++) {
      const edit = session.applyTreeOps([{ op: 'insertText', paragraphId, offset: 0, text: 'X' }]);
      expect(edit.committed).toBe(true);
      expect(session.reviewItems()).toHaveLength(queue.length);
      expect(
        read,
        'paragraphOrderOfPart during review keystroke ' + (i + 1)
      ).not.toHaveBeenCalled();
    }
  } finally {
    read.mockRestore();
  }
});

test('without a revision, the benchmark skips the post-edit predicate checks', () => {
  const file = join(dir, 'blank.docx');
  writeFileSync(file, blankDocumentBytes());
  const report: StageResult[] = JSON.parse(run([bench, '--json', file]));
  for (const name of [
    'reviewItems after keystroke (revision ¶)',
    'tracked-change predicate (after keystroke)',
    'tracked-change predicate (after keystroke, cached)',
  ]) {
    const row = report.find((entry) => entry.stage === name);
    expect(row?.skipped, name).toBeTruthy();
    expect(row?.ms).toBeUndefined();
  }
});

test('the predicate follows the edited queue after keystrokes', () => {
  const revisions = valuesOf('reviewItems (cold, document open)').revisions!;
  // Untracked keystrokes add no revision. The edited paragraph holds one revision, and its item
  // is new, so the projection decides that one again. A stale projection makes no call, and a
  // projection without a decision cache makes one call for each revision.
  expect(valuesOf('tracked-change predicate (after keystroke)')).toEqual({
    calls: 1,
    revisions,
    visibleRevisions: revisions - 1,
    filtered: 1,
    sameQueue: 0,
    sameFilter: 1,
    sameVisible: 0,
  });
  expect(valuesOf('tracked-change predicate (after keystroke, cached)')).toEqual({
    calls: 0,
    revisions,
    visibleRevisions: revisions - 1,
    filtered: 1,
    sameQueue: 1,
    sameFilter: 1,
    sameVisible: 1,
  });
});

test('the CLI rejects bad arguments with a message and no stack trace', () => {
  const unknown = spawn([bench, '--jsn']);
  expect(unknown.status).toBe(2);
  expect(unknown.stderr).toContain('Unknown option: --jsn');
  expect(unknown.stderr).not.toContain('    at ');

  const missing = spawn([bench, join(dir, 'missing.docx'), '--json']);
  expect(missing.status).toBe(1);
  expect(missing.stderr).toContain('Fixture not found');
  expect(missing.stderr).not.toContain('    at ');

  const help = spawn([bench, '--help']);
  expect(help.status).toBe(0);
  expect(help.stdout).toContain('create-review-20x-fixture.mjs');
});
