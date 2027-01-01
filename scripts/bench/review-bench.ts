// Review-path benchmark: what the comment / tracked-change derivations cost at scale.
//
// Runs against the review-heavy fixture built by scripts/create-review-20x-fixture.mjs
// (~1080 comments + ~800 tracked-change sites at 20x) and measures the paths a review
// document actually exercises: session open, the full queue derivation, predicate projection,
// the per-keystroke cached / locally-patched reads, the store-lane sub-derivations, and layout
// with both full and predicate-filtered markup.
//
// The review-model hooks come from the pro review module, exactly as `createDocxEditor`
// receives them. Pro's `@docx-editor.dev/core/*` imports resolve to core SRC through its
// tsconfig `paths` when bun runs this from the workspace, so the whole bench is one engine
// copy (consumer installs resolve the same specifiers to dist through the export maps).
//
// Each time is ONE sample with no warm-up: use it to profile, not to gate. The `values` field
// holds deterministic counts (queue sizes, predicate calls, review derivations per keystroke and
// reference reuse) that scripts/__tests__/review-bench.test.ts asserts.
//
// Usage: bun scripts/bench/review-bench.ts [fixturePath] [--json]

import { existsSync, readFileSync } from 'node:fs';
import { cpus } from 'node:os';
import { basename, isAbsolute, relative, resolve } from 'node:path';
import {
  collectReviewItems,
  commentAnchorsOfStory,
  locateSites,
  paragraphOrderOfPart,
  revisionItemsOf,
  type OoxmlNode,
  type OoxmlParagraphNode,
  type ReviewItem,
} from '../../packages/core/src/store/index.ts';
import type { ReviewModuleContribution } from '../../packages/core/src/contracts/modules.ts';
import { reviewModule } from '../../packages/pro/src/index.ts';
import { commentsOfPart } from '../../packages/core/src/store/store/comment-reads.ts';
import { openTreeSession } from '../../packages/core/src/binding/index.ts';
import { createRevisionAuthorVisibility } from '../../packages/core/src/editor/revision-author-visibility.ts';
import { createReviewViewState } from '../../packages/core/src/editor/surface-review-view.ts';
import { surfaceRevisionFilter } from '../../packages/core/src/editor/surface-unlisted-filter.ts';
import {
  createFixedMeasurer,
  createLayoutSession,
  layoutSemanticDocument,
} from '../../packages/core/src/layout/index.ts';

const DEFAULT_FIXTURE = 'examples/vite/public/sample-review-20x.docx';
const USAGE = `Usage: bun scripts/bench/review-bench.ts [fixturePath] [--json]

  fixturePath  DOCX to measure (default: ${DEFAULT_FIXTURE})
  --json       print the stages as JSON
  --help       print this help

Build the default fixture with: node scripts/create-review-20x-fixture.mjs
Times are single samples with no warm-up. Use them to profile, not to gate.`;

function fail(message: string, code: number): never {
  console.error(message);
  process.exit(code);
}

let fixtureArg: string | undefined;
let asJson = false;
for (const arg of process.argv.slice(2)) {
  if (arg === '--help' || arg === '-h') {
    process.stdout.write(`${USAGE}\n`);
    process.exit(0);
  } else if (arg === '--json') asJson = true;
  else if (arg.startsWith('-')) fail(`Unknown option: ${arg}\n\n${USAGE}`, 2);
  else if (fixtureArg === undefined) fixtureArg = arg;
  else fail(`Unexpected argument: ${arg}\n\n${USAGE}`, 2);
}
const fixture = resolve(fixtureArg ?? DEFAULT_FIXTURE);
if (!existsSync(fixture)) {
  fail(
    fixtureArg === undefined
      ? `Fixture not found: ${DEFAULT_FIXTURE}\nBuild it with: node scripts/create-review-20x-fixture.mjs`
      : `Fixture not found: ${fixtureArg}`,
    1
  );
}
/**
 * The fixture path as the report shows it: relative to the working directory when inside it,
 * else the file name only, so a saved report carries no local directory names.
 */
function displayPath(path: string): string {
  const fromCwd = relative(process.cwd(), path);
  return fromCwd && !fromCwd.startsWith('..') && !isAbsolute(fromCwd) ? fromCwd : basename(path);
}

/**
 * One report entry. A measured stage has `ms`. A stage that could not run has `skipped` and no
 * `ms`, so a JSON reader never mistakes a skip for a 0 ms result. An `info` entry describes the
 * run and has no `ms`.
 */
interface StageResult {
  stage: string;
  ms?: number;
  note?: string;
  /** Deterministic counts behind the note, for `--json` consumers and the bench test. */
  values?: Record<string, number>;
  skipped?: string;
  info?: true;
}
const results: StageResult[] = [];
function skip(name: string, reason: string): void {
  results.push({ stage: name, skipped: reason });
}
function stage<T>(name: string, fn: () => T, note?: (value: T) => string): T {
  const t0 = performance.now();
  const value = fn();
  const ms = performance.now() - t0;
  results.push({ stage: name, ms, ...(note ? { note: note(value) } : {}) });
  return value;
}

const bytes = new Uint8Array(readFileSync(fixture));
results.push({
  stage: 'fixture',
  info: true,
  note: `${displayPath(fixture)} (${(bytes.length / 1024) | 0} KB)`,
});
results.push({
  stage: 'environment',
  info: true,
  note: `bun ${Bun.version}, ${process.platform}-${process.arch}, ${cpus().length} CPUs; single samples, no warm-up`,
});

// The pro review module's hooks, as `createDocxEditor` receives them, with a call counter on
// the two derivations the session can run per edit: the full queue derivation and the one-
// paragraph patch. The counters live in this script only, so the engine carries no
// instrumentation. An increment per call does not move the reported times.
const derivations = { full: 0, paragraph: 0 };
const baseReviewModel = reviewModule().review!;
const reviewModel: ReviewModuleContribution = {
  ...baseReviewModel,
  collectReviewItems: (input) => {
    derivations.full += 1;
    return baseReviewModel.collectReviewItems(input);
  },
  revisionItemsOfParagraph: (storyPart, paragraphId) => {
    derivations.paragraph += 1;
    return baseReviewModel.revisionItemsOfParagraph(storyPart, paragraphId);
  },
};
function derivationsSince(before: typeof derivations): Record<string, number> {
  return {
    fullDerivations: derivations.full - before.full,
    paragraphDerivations: derivations.paragraph - before.paragraph,
  };
}

// ── session open (parse + identity + store) ──
const opened = stage('openTreeSession', () => openTreeSession(bytes, { reviewModel }));
if (!opened.ok) fail(`open failed: ${opened.reason}`, 1);
const session = opened.session;

// ── the review queue ──
const beforeColdQueue = { ...derivations };
const items = stage(
  'reviewItems (cold, document open)',
  () => session.reviewItems(),
  (list) => {
    const comments = list.filter((item) => item.kind === 'comment').length;
    const revisions = list.filter((item) => item.kind === 'revision').length;
    return `${list.length} items (${comments} comments, ${revisions} revisions)`;
  }
);
results[results.length - 1]!.values = {
  items: items.length,
  comments: items.filter((item) => item.kind === 'comment').length,
  revisions: items.filter((item) => item.kind === 'revision').length,
  ...derivationsSince(beforeColdQueue),
};
const beforeCachedQueue = { ...derivations };
const cachedItems = stage('reviewItems (cached)', () => session.reviewItems());
results[results.length - 1]!.values = {
  sameQueue: cachedItems === items ? 1 : 0,
  ...derivationsSince(beforeCachedQueue),
};
stage('hasReviewContent', () => session.hasReviewContent());

// ── predicate projection ──
// The editor asks for this projection from several render paths. The first read may scan the
// review queue, but every later read of the unchanged queue must be an identity hit: a predicate
// cannot become a per-page or per-paint full-document walk on revision-heavy files.
// `setPredicate` is what `setTrackedChangesFilter` calls. The layout filter is the surface's own
// `surfaceRevisionFilter` over a review view in its default display mode, and
// `filterItems(session.reviewItems())` is the visible review queue. The bench does not mount a
// surface, so it measures these reads, not the paint or the review rail.
const predicateVisibility = createRevisionAuthorVisibility();
const reviewView = createReviewViewState(
  undefined,
  true,
  () => {},
  { hideContentChanges: false, hideFormattingChanges: false },
  session
);
const layoutFilter = () => surfaceRevisionFilter(reviewView, predicateVisibility, session);
const firstRevisionId = items.find((item) => item.kind === 'revision')?.id;
let predicateCalls = 0;
if (
  !predicateVisibility.setPredicate((revision) => {
    predicateCalls += 1;
    return revision.id !== firstRevisionId;
  }, 'accept')
) {
  throw new Error('setPredicate did not install the tracked-change predicate');
}
function revisionCount(list: readonly ReviewItem[]): number {
  return list.filter((item) => item.kind === 'revision').length;
}
/** The previous predicate read, to report which references the next read reuses. */
let previousRead:
  { queue: readonly ReviewItem[]; filter: unknown; visible: readonly ReviewItem[] } | undefined;
function predicateStage(name: string): void {
  const before = predicateCalls;
  const queue = session.reviewItems();
  const t0 = performance.now();
  const filter = layoutFilter();
  const visible = predicateVisibility.filterItems(queue);
  const ms = performance.now() - t0;
  const calls = predicateCalls - before;
  const revisions = revisionCount(queue);
  const visibleRevisions = revisionCount(visible);
  const same = (a: unknown, b: unknown) => (previousRead && a === b ? 1 : 0);
  results.push({
    stage: name,
    ms,
    note: `${calls} predicate calls, ${visibleRevisions}/${revisions} revisions visible`,
    values: {
      calls,
      revisions,
      visibleRevisions,
      filtered: filter ? 1 : 0,
      sameQueue: same(queue, previousRead?.queue),
      sameFilter: same(filter, previousRead?.filter),
      sameVisible: same(visible, previousRead?.visible),
    },
  });
  previousRead = { queue, filter, visible };
}
predicateStage('tracked-change predicate (cold)');
predicateStage('tracked-change predicate (cached)');

// ── keystroke paths ──
const paragraphs = (() => {
  const found: OoxmlParagraphNode[] = [];
  const walk = (node: OoxmlNode): void => {
    if (node.kind === 'textValue') return;
    if (node.kind === 'paragraph') {
      found.push(node);
      return;
    }
    for (const child of node.children) walk(child);
  };
  walk(session.part().root);
  return found;
})();

const reviewedParagraphIds = new Set<string>();
for (const item of items) {
  if (item.kind === 'comment' && item.range) reviewedParagraphIds.add(item.range.start.paragraphId);
  if (item.kind === 'revision') {
    for (const range of item.ranges) reviewedParagraphIds.add(range.start.paragraphId);
  }
}
const plainParagraph = paragraphs.find((paragraph) => !reviewedParagraphIds.has(paragraph.id));
const revisionParagraphId = items.find(
  (item): item is Extract<ReviewItem, { kind: 'revision' }> =>
    item.kind === 'revision' && item.ranges.length > 0
)?.ranges[0]?.start.paragraphId;
const revisionParagraph = paragraphs.find((paragraph) => paragraph.id === revisionParagraphId);

// Each round is one untracked keystroke and one queue read. `values` counts the review
// derivations those rounds ran in total (the edit and the read), so a regression that derives
// the whole queue per keystroke shows as a count, whatever the machine's speed.
function keystrokeRound(
  name: string,
  paragraph: OoxmlParagraphNode | undefined,
  rounds: number
): boolean {
  if (!paragraph) {
    skip(name, 'no target paragraph found');
    return false;
  }
  const timings: number[] = [];
  const before = { ...derivations };
  for (let i = 0; i < rounds; i++) {
    const applied = session.applyTreeOps([
      { op: 'insertText', paragraphId: paragraph.id, offset: 0, text: 'X' },
    ]);
    if (!applied.committed) {
      skip(name, 'apply refused');
      return false;
    }
    const t0 = performance.now();
    session.reviewItems();
    timings.push(performance.now() - t0);
  }
  timings.sort((a, b) => a - b);
  const work = derivationsSince(before);
  results.push({
    stage: name,
    ms: timings[timings.length >> 1]!,
    note: `median of ${rounds} keystrokes (min ${timings[0]!.toFixed(1)}, max ${timings[timings.length - 1]!.toFixed(1)}); ${work.fullDerivations} full, ${work.paragraphDerivations} paragraph derivations`,
    values: { keystrokes: rounds, ...work },
  });
  return true;
}

keystrokeRound('reviewItems after keystroke (plain ¶)', plainParagraph, 10);
const edited = keystrokeRound('reviewItems after keystroke (revision ¶)', revisionParagraph, 10);
// This projection follows the revision edit. A plain edit alone can keep the original queue.
for (const name of [
  'tracked-change predicate (after keystroke)',
  'tracked-change predicate (after keystroke, cached)',
]) {
  if (edited) predicateStage(name);
  else skip(name, 'no completed edit in a revision paragraph');
}

// ── store-lane sub-derivations, on the current part ──
const part = session.part();
const pkg = session.currentPackage();
const commentsPart = [...pkg.parts.values()].find((candidate) =>
  candidate.name.endsWith('comments.xml')
);

// The keystroke rounds above local-patched without a full derivation, so the root-level
// memos are cold for the CURRENT tree: this is the re-derive an accept, reject, comment
// write or undo pays.
stage('collectReviewItems (fresh root)', () =>
  collectReviewItems({ storyPart: part, commentsPart })
);
// And this is what any second reader of the same revision pays.
{
  const timings: number[] = [];
  for (let i = 0; i < 5; i++) {
    const t0 = performance.now();
    collectReviewItems({ storyPart: part, commentsPart });
    timings.push(performance.now() - t0);
  }
  timings.sort((a, b) => a - b);
  results.push({
    stage: 'collectReviewItems (repeat, unchanged tree)',
    ms: timings[2]!,
    note: 'median of 5 repeats',
  });
}
stage(
  'revisionItemsOf',
  () => revisionItemsOf(part),
  (list) => `${list.length} cards`
);
stage(
  'locateSites',
  () => locateSites(part),
  (map) => `${map.size} sites`
);
stage(
  'commentAnchorsOfStory',
  () => commentAnchorsOfStory(part),
  (list) => `${list.length} anchors`
);
stage(
  'paragraphOrderOfPart',
  () => paragraphOrderOfPart(part),
  (map) => `${map.size} paragraphs`
);
if (commentsPart) {
  stage(
    'commentsOfPart',
    () => commentsOfPart(commentsPart),
    (list) => `${list.length} records`
  );
} else {
  skip('commentsOfPart', 'no comments part');
}

// ── layout with markup (the painted view of a reviewed document) ──
const measurer = createFixedMeasurer(6, 14);
const layoutSession = createLayoutSession();
const layout = stage(
  'layoutSemanticDocument (cold)',
  () => layoutSemanticDocument(part, 1, { measurer, session: layoutSession, producer: 'bench' }),
  (l) => `${l.pages.length} pages`
);
stage('layout (no-change, warm)', () =>
  layoutSemanticDocument(part, 2, { measurer, session: layoutSession, producer: 'bench' })
);
// The filter for the CURRENT queue, read the way the surface reads it before layout.
const predicateFilter = layoutFilter();
// A new layout session, but the module-level layout caches are already warm from the layouts
// above, so this is not a cold layout of the document.
const PREDICATE_LAYOUT = 'layout with predicate (new layout session)';
const PREDICATE_LAYOUT_WARM = 'layout with predicate (no-change, warm)';
if (predicateFilter) {
  const predicateLayoutSession = createLayoutSession();
  stage(
    PREDICATE_LAYOUT,
    () =>
      layoutSemanticDocument(part, 1, {
        measurer,
        session: predicateLayoutSession,
        producer: 'bench-predicate',
        revisionAuthorFilter: predicateFilter,
      }),
    (value) => `${value.pages.length} pages`
  );
  stage(PREDICATE_LAYOUT_WARM, () =>
    layoutSemanticDocument(part, 2, {
      measurer,
      session: predicateLayoutSession,
      producer: 'bench-predicate',
      revisionAuthorFilter: predicateFilter,
    })
  );
} else {
  // An undefined filter lays out exactly as the unfiltered stages above, so there is nothing new
  // to measure.
  const reason = 'the layout filter is undefined, so the unfiltered layout stages apply';
  skip(PREDICATE_LAYOUT, reason);
  skip(PREDICATE_LAYOUT_WARM, reason);
}

if (asJson) {
  console.log(JSON.stringify(results, null, 2));
} else {
  for (const r of results) {
    const time =
      r.ms !== undefined
        ? `${r.ms.toFixed(1).padStart(9)} ms`
        : r.info
          ? ''.padEnd(12)
          : '  skipped'.padEnd(12);
    console.log(`${r.stage.padEnd(52)} ${time}  ${r.skipped ?? r.note ?? ''}`);
  }
  console.log(`pages: ${layout.pages.length}`);
}
