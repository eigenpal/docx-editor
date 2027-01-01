// Fast feedback for an agent changing an input or its consumers. Measure a real
// synchronous editor action. Browser scheduling and adapter renders are separate.
import { actionAttribution, duplicates, type WorkGroup } from './action-attribution.ts';
import * as edit from '../../packages/core/src/store/package/ooxml-edit.ts';
import * as blocks from '../../packages/core/src/store/package/story-blocks.ts';
import * as incremental from '../../packages/core/src/binding/incremental-search.ts';
import * as search from '../../packages/core/src/binding/document-search.ts';
import * as frames from '../../packages/core/src/binding/document-search-frames.ts';
import { currentFieldResultsMode } from '../../packages/core/src/store/package/field-result-mode.ts';
import { appendFileSync } from 'node:fs';
import { join } from 'node:path';
import { jumpSizes, jumpTitle, scanDocument, scanShapes, scanSize } from './action-shapes.ts';
import type { TextMatch } from '../../packages/core/src/contracts/editor.ts';
import { searchResultTruncated } from '../../packages/core/src/editor/document-search-result.ts';
import { checkAttribution, workRows } from './action-report.ts';
import {
  captureProblems,
  checkedProblem,
  recordProblem,
  sourceLocations,
} from './action-triage.ts';
import { checked } from './action-evidence.ts';
import { expect, spyOn, test } from 'bun:test';
import * as tree from '../../packages/core/src/binding/tree-session.ts';
import * as stories from '../../packages/core/src/layout/story-roots.ts';
import { mountPaginatedSurface } from '../../packages/core/src/editor/paginated-surface.ts';
import type { PaginatedSurfaceRuntimeOptions } from '../../packages/core/src/editor/surface-runtime-options.ts';
import { progressiveOpenPending } from '../../packages/core/src/editor/surface-progressive-open.ts';
import { docx } from '../../packages/core/src/editor/__tests__/paginated-surface-fixtures.ts';
import { CHROME_GROUPS, chromeSlotId } from '../../packages/core/src/editor/chrome-controls.ts';
import { createDocxEditor } from '../../packages/core/src/editor/docx-editor.ts';
import { toolbarCommandState } from '../../packages/core/src/editor/toolbar-commands.ts';
import type { OoxmlNode } from '../../packages/core/src/store/package/ooxml-tree.ts';
import { checkCaretReads } from './action-caret.ts';
import { checkLineReadMessages, checkLineReads } from './action-line-reads.ts';
import { reads } from './read-registry.ts';
import { checkSelectionFields } from './action-selection-fields.ts';
import { observeStoryOrder } from './action-story-order.ts';
import { storyParagraphOrder } from '../../packages/core/src/editor/surface-scope.ts';
import { fixture as freshPart } from './read-scenarios.ts';
import { checkPictureRange } from './action-picture-range.ts';
import { verifyPageReads } from './action-pages.ts';
import { verifyHighlightReads, verifySearchSelectionReads } from './action-highlight-pages.ts';
import { verifyLookupWithoutBuild, verifyStoryJump } from './action-story-jump.ts';
import { checkTextboxOpening } from './action-textbox-opening.ts';

// ECMA-376 Part 1: w:p (CT_P, §17.3.1.22), w:bookmarkStart (CT_Bookmark,
// §17.13.6.2) and w:bookmarkEnd (CT_MarkupRange, §17.13.6.1).
function fixture(size: number, runs?: number) {
  // Keep the text constant when varying the number of w:r (CT_R,
  // §17.3.2.25) and w:t (CT_Text, §17.3.3.31) elements.
  const text = '<w:r><w:t>abc</w:t></w:r>';
  const content = runs ? `<w:r><w:t>${'x'.repeat(32 / runs)}</w:t></w:r>`.repeat(runs) : text;
  const plain = `<w:p>${content}</w:p>`;
  const marked = `<w:p><w:bookmarkStart w:id="1" w:name="Mark"/>${text}<w:bookmarkEnd w:id="1"/></w:p>`;
  return docx(plain + marked + plain.repeat(size - 2));
}

for (const words of [51, 2000]) {
  test('native caret read limits after pasting ' + words + ' words', () => checkCaretReads(words));
}

test('line read limits report extra work and accept less work', checkLineReadMessages);

// This test counts reads. The longer timeout keeps a busy machine from failing it.
for (const words of [51, 2000]) {
  test('line read limits after typing ' + words + ' words', () => checkLineReads(words), 60_000);
}

const slots = CHROME_GROUPS.flatMap((group) =>
  group.controls.map((control) => chromeSlotId(group, control))
);

const owners = Object.entries(reads).flatMap(([id, read]) =>
  'actionCounters' in read
    ? read.actionCounters.map((counter) => ({ id, counter, owner: read.owner }))
    : []
);
type Counter = (typeof owners)[number]['counter'];
type Limits = Partial<Record<Counter, number>>;

function observe(size: number, runs?: number, title?: string) {
  const command = 'bun run check:reads' + (title ? ` -t '${title}'` : '');
  const index = edit.nodeIndexTestRecorder();
  let active: Limits | undefined;
  let listBuilds = 0;
  let storyBuilds = 0;
  let trace: ReturnType<typeof actionAttribution> | undefined;
  let groups: WorkGroup[] = [];
  const advisories = new Map<string, string[]>();
  // These owners return immutable lists or fresh copies. Only a new
  // result identity counts as a materialization. Weak keys cannot pin history.
  const outputs = new WeakSet<object>();
  function produced(array: readonly unknown[]) {
    if (outputs.has(array)) return false;
    outputs.add(array);
    return true;
  }
  let limits: Limits = {};
  const callers = new Map<Counter, string[]>();
  function count(key: Counter, units = 1) {
    if (!active) return;
    const previous = active[key] ?? 0;
    const total = previous + units;
    active[key] = total;
    // Sample the first two sites and the call that crosses the limit. A third
    // consumer must not leave the two existing callers looking responsible.
    // Keep only local source locations. Never export stacks or document data.
    const sites = callers.get(key) ?? [];
    const limit = limits[key] ?? 0;
    if (sites.length >= 2 && !(previous <= limit && total > limit)) return;
    const source = sourceLocations([new Error().stack ?? ''])
      .slice(0, 3)
      .join(' via ');
    sites.push(source || key);
    callers.set(key, sites);
  }

  // Count each array element the engine actually consumes. Both frame
  // discovery and matching walk the same cached paragraph array.
  function watchScans() {
    const find = edit.findNode;
    const lookup = spyOn(edit, 'findNode').mockImplementation((part, id) => {
      const before = index.completeBuilds;
      const previous = index.completeVisits;
      const result = find(part, id);
      const built = before !== index.completeBuilds;
      const visits = index.completeVisits - previous;
      // A lookup can also read nodes that an earlier build left out.
      if (trace && (built || visits)) {
        if (built) count('indexBuilds');
        count('indexVisits', visits);
        trace.record('store.node', [part.root], { built, visits });
      }
      return result;
    });
    const enumerate = blocks.storyParagraphs;
    const walks = spyOn(blocks, 'storyParagraphs').mockImplementation((root) => {
      const nodes = enumerate(root);
      if (trace) {
        count('storyWalks');
        count('walkedParagraphs', nodes.length);
        trace.record('store.paragraphs', [root], { built: true, visits: nodes.length });
      }
      return nodes;
    });
    const build = search.collectTextMatchesForQueries;
    const update = incremental.updateBodySearch;
    const scan = search.scanSearchParagraph;
    // The local path reads the changed paragraph directly. Count it and
    // each refill step, including work that precedes a conservative fallback.
    let updating = false;
    const local = spyOn(incremental, 'updateBodySearch').mockImplementation((...args) => {
      updating = true;
      try {
        const result = update(...args);
        if (result) count('searchBuilds');
        return result;
      } finally {
        updating = false;
      }
    });
    const direct = spyOn(search, 'scanSearchParagraph').mockImplementation((...args) => {
      if (updating) count('searchVisits');
      return scan(...args);
    });
    const paragraphs = frames.searchStoryParagraphs;
    const builds = spyOn(search, 'collectTextMatchesForQueries').mockImplementation((...args) => {
      count('searchBuilds');
      return build(...args);
    });
    const visits = spyOn(frames, 'searchStoryParagraphs').mockImplementation((root) => {
      const nodes = paragraphs(root);
      if (!active) return nodes;
      return new Proxy(nodes, {
        get(target, key, receiver) {
          if (typeof key === 'string' && /^\d+$/.test(key)) count('searchVisits');
          return Reflect.get(target, key, receiver);
        },
      });
    });
    return () => {
      lookup.mockRestore();
      visits.mockRestore();
      local.mockRestore();
      direct.mockRestore();
      builds.mockRestore();
      walks.mockRestore();
    };
  }

  // The surface copies session methods into its write gate at mount. Spying
  // on surface.session afterwards misses reads through that copy.
  function mount(container: HTMLElement, bytes = fixture(size, runs)) {
    const open = tree.openTreeSessionView;
    const intercept = spyOn(tree, 'openTreeSessionView').mockImplementation((...args) => {
      const result = open(...args);
      if (!result.ok) return result;
      const session = result.session;
      const { paragraphIds, paragraphIdsIn, storyParts, findText } = session;
      session.findText = ((
        query: string | readonly string[],
        options?: search.DocumentSearchOptions
      ) => {
        count('searchCalls');
        const before = active?.searchBuilds ?? 0;
        const visits = active?.searchVisits ?? 0;
        // Narrow before calling the single and batch overloads.
        const result =
          typeof query === 'string' ? findText(query, options) : findText(query, options);
        if (trace) {
          const many = typeof query !== 'string';
          trace.record(
            'binding.search',
            [
              session,
              session.packageRevision(),
              currentFieldResultsMode(),
              options?.stories ?? 'all',
              options?.limit,
              !!options?.matchCase,
              !!options?.wholeWord,
              many,
              ...(many ? query : [query]),
            ],
            {
              built: (active?.searchBuilds ?? 0) > before,
              visits: (active?.searchVisits ?? 0) - visits,
            }
          );
        }
        return result;
      }) as typeof findText;
      session.paragraphIds = () => {
        const ids = paragraphIds();
        const built = produced(ids);
        count('paragraphIds', built ? ids.length : 0);
        if (built) count('orderBuilds');
        trace?.record('editor.order', [session.part().root], {
          built,
          copied: built ? ids.length : 0,
        });
        return ids;
      };
      session.paragraphIdsIn = (scope) => {
        const ids = paragraphIdsIn(scope);
        const built = produced(ids);
        count('paragraphIdsIn', built ? ids.length : 0);
        if (built) count('orderBuilds');
        if (trace) {
          const part = !scope || scope.kind === 'body' ? session.part() : session.partFor(scope);
          if (part)
            trace.record('editor.order', [part.root], { built, copied: built ? ids.length : 0 });
        }
        return ids;
      };
      session.storyParts = () => {
        count('storyParts');
        const parts = storyParts();
        const built = produced(parts);
        if (active && built) storyBuilds++;
        trace?.record('binding.stories', [session, session.packageRevision()], {
          built,
          copied: built ? parts.length : 0,
        });
        return parts;
      };
      return result;
    });
    try {
      return createDocxEditor({ container, document: bytes });
    } finally {
      intercept.mockRestore();
    }
  }

  function measure(run: () => unknown, budget: Limits = {}) {
    if (active) throw new Error('Measure all callers within one action');
    callers.clear();
    const { completeVisits, completeBuilds } = index;
    limits = budget;
    const build = spyOn(stories, 'mergedFlowBlocks');
    active = {};
    listBuilds = storyBuilds = 0;
    trace = actionAttribution();
    try {
      const result = run();
      if (result && typeof result === 'object' && 'then' in result)
        throw new Error('The synchronous read check cannot measure deferred work');
      groups = trace.finish();
      return {
        warmOrderReads: active.warmOrderReads ?? 0,
        storyWalks: active.storyWalks ?? 0,
        walkedParagraphs: active.walkedParagraphs ?? 0,
        searchCalls: active.searchCalls ?? 0,
        searchBuilds: active.searchBuilds ?? 0,
        searchVisits: active.searchVisits ?? 0,
        orderBuilds: active.orderBuilds ?? 0,
        paragraphIds: active.paragraphIds ?? 0,
        paragraphIdsIn: active.paragraphIdsIn ?? 0,
        storyParts: active.storyParts ?? 0,
        lists: active.lists ?? 0,
        containerFlowBuilds: build.mock.calls.length,
        indexBuilds: index.completeBuilds - completeBuilds,
        indexVisits: index.completeVisits - completeVisits,
      } satisfies Record<Counter, number>;
    } finally {
      trace.cancel();
      trace = undefined;
      active = undefined;
      build.mockRestore();
    }
  }
  function action(label: string, budget: Limits, run: () => unknown, emit = recordProblem) {
    const work = measure(run, budget);
    const problems: string[] = [];
    const recorder = captureProblems(emit);
    for (const group of groups) {
      if (group.builds > 1)
        recorder.add({
          kind: 'duplicate',
          action: label,
          size,
          unit: 'paragraphs',
          runs: runs ?? 1,
          read: group.read,
          owner: group.owner,
          counter: 'builds',
          observed: group.builds,
          limit: 1,
          callers: Object.keys(group.callers),
        });
    }
    for (const warning of duplicates(groups)) {
      const labels = advisories.get(warning) ?? [];
      labels.push(label);
      advisories.set(warning, labels);
    }
    for (const { id, counter, owner } of owners) {
      const value = work[counter];
      const limit = budget[counter] ?? 0;
      if (Number.isSafeInteger(value) && value >= 0 && value <= limit) continue;
      // Keep the call that exceeded the limit when the earlier stacks fill the sample.
      const sources = [...new Set(callers.get(counter))].reverse();
      recorder.add({
        kind: 'limit',
        action: label,
        size,
        unit: 'paragraphs',
        runs: runs ?? 1,
        read: id,
        owner,
        counter,
        observed: value,
        limit,
        callers: sources,
      });
      const sites = sources.join(', ') || label;
      problems.push(`${id}.${counter} = ${value} (limit ${limit}) from ${sites}. See ${owner}.`);
    }
    recorder.finish(problems);
    if (problems.length) {
      throw new Error(
        [
          `Unexpected work during ${label} (${size} paragraphs)`,
          ...problems,
          `Reproduce with ${command}. See bun run bench:reads --list.`,
        ].join('\n')
      );
    }
    checkAttribution(label, groups, { ...work, listBuilds, storyBuilds }, command);
    const directory = process.env.ACTION_EVIDENCE_DIR;
    if (directory && process.env.ACTION_WORK === '1') {
      const rows = workRows(label, size, runs, groups);
      if (rows.length) appendFileSync(join(directory, 'work'), JSON.stringify(rows) + '\n');
    }
    return work;
  }
  function report() {
    if (process.env.npm_lifecycle_event !== 'check:reads' || size !== 1024) return;
    for (const [warning, labels] of advisories)
      console.warn(
        '[advisory] ' +
          labels.join(', ') +
          ' · ' +
          size +
          ' paragraphs · ' +
          warning +
          ' · bun run check:reads'
      );
  }
  return {
    mount,
    action,
    // These deliberate violations verify the detector itself.
    negative: (label: string, budget: Limits, run: () => unknown) =>
      action(label, budget, run, () => {}),
    measure,
    count,
    watchScans,
    report,
    groups: () => groups,
    watchLists(surface: NonNullable<ReturnType<typeof createDocxEditor>['surface']>) {
      const list = surface.bookmarkEditing.list;
      surface.bookmarkEditing.list = () => {
        count('lists');
        const rows = list();
        const built = produced(rows);
        if (active && built) listBuilds++;
        trace?.record(
          'editor.bookmarks',
          [surface.session.packageRevision(), surface.state().selection, currentFieldResultsMode()],
          { built, copied: built ? rows.length : 0 }
        );
        return rows;
      };
    },
  };
}

for (const pages of [2, 128]) {
  test('selection and keyboard read limits with ' + pages + ' pages', () => verifyPageReads(pages));
  test('paragraph highlight read limits with ' + pages + ' pages', () =>
    verifyHighlightReads(pages)
  );
}

for (const size of [8, 1024]) {
  test(`Find and highlight selection read limits with ${size} paragraphs`, () =>
    verifySearchSelectionReads(size, observe(size, 1)));
  test(`selection and bookmark read limits with ${size} paragraphs`, () => {
    const { mount, action, negative, count, watchLists, measure, watchScans, report, groups } =
      observe(size);
    const container = document.body.appendChild(document.createElement('div'));
    const editor = mount(container);
    const stop = watchScans();
    try {
      const surface = editor.surface!;
      const { session } = surface;
      const ids = session.paragraphIds();
      watchLists(surface);
      expect(ids).toHaveLength(size);
      const move = (from: number, to = from) => {
        const anchor = { paragraphId: ids[from]!, offset: 1 };
        const head = { paragraphId: ids[to]!, offset: 1 };
        surface.setSelection({ anchor, head });
        expect(surface.state().selection).toMatchObject({ anchor, head });
      };
      action('range without a bookmark consumer', {}, () => move(0, 2));
      action('selection without a bookmark consumer', {}, () => move(1));
      action('snapshot after selection', {}, () => {
        expect(editor.snapshot()).toMatchObject({ editable: true, selectionCollapsed: true });
      });
      for (const slot of slots) {
        // Only image insertion indexes a small temporary paragraph for the dry run.
        const first = slot === 'image.insert' ? { indexBuilds: 1, indexVisits: 8 } : {};
        let state: ReturnType<typeof toolbarCommandState>;
        action('toolbar ' + slot, first, () => {
          state = toolbarCommandState(editor, slot);
          expect(state.id).toBe(slot);
          if (slot === 'image.insert' || slot === 'text.bold') expect(state.enabled).toBe(true);
        });
        action('repeat toolbar ' + slot, {}, () => {
          expect(toolbarCommandState(editor, slot)).toEqual(state);
        });
      }

      const results: boolean[] = [];
      const subscribe = () =>
        editor.on('selectionChange', () => {
          const rows = editor.query({ type: 'bookmarks' });
          expect(rows).toHaveLength(1);
          results.push(rows[0]!.atSelection);
        });
      const off = subscribe();
      const summary = { lists: 1, storyParts: 1 };
      // At most one cold body order for the selection and all bookmark consumers.
      action('forward range', { ...summary, paragraphIdsIn: size, orderBuilds: 1 }, () =>
        move(0, 2)
      );
      const order = storyParagraphOrder(session, { kind: 'body' });
      expect(order).toHaveLength(size);
      observeStoryOrder(
        order,
        () => count('warmOrderReads'),
        () => {
          expect(measure(() => order.slice()).warmOrderReads).toBe(size);
          action('reverse range', { ...summary, warmOrderReads: 0 }, () => move(2, 0));
          action('selection inside bookmark', summary, () => move(1));
          const offSecond = subscribe();
          action('selection with two subscribers', { lists: 2, storyParts: 2 }, () => move(3));
          expect(duplicates(groups())).toEqual([]);
          offSecond();
          off();
          expect(results).toEqual([false, false, true, false, false]);
          action('selection after unsubscribe', {}, () => move(0));
          action('can go to missing bookmark', { storyParts: 1 }, () => {
            expect(editor.can({ type: 'goToBookmark', name: 'Absent' })).toMatchObject({
              ok: false,
              code: 'notFound',
            });
          });
          action('go to bookmark', { storyParts: 3 }, () => {
            expect(editor.exec({ type: 'goToBookmark', name: 'mArK' }).ok).toBe(true);
            expect(surface.state().selection).toMatchObject({
              anchor: { paragraphId: ids[1], offset: 0 },
              head: { paragraphId: ids[1], offset: 3 },
            });
          });
        }
      );
      report();
      checked('bookmarks-' + size, ['query:bookmarks', 'command:goToBookmark', 'read:snapshot']);
      // A detached recorder looks like a perfect result. Exercise each method directly.
      const part = freshPart(0, 0);
      const control = measure(() => {
        // The parser gave no facts to a copy of the root, so this lookup builds an index.
        edit.findNode({ ...part, root: { ...part.root } }, part.root.id);
        stories.mergedFlowBlocks(part.root.children, 'original');
        session.paragraphIds();
        session.paragraphIdsIn();
        session.storyParts();
      });
      expect(control).toMatchObject({
        orderBuilds: 2,
        paragraphIds: size,
        paragraphIdsIn: size,
        storyParts: 1,
        indexBuilds: 1,
        containerFlowBuilds: 1,
      });
      expect(groups().find((group) => group.read === 'store.node')).toMatchObject({
        builds: 1,
        visits: control.indexVisits,
      });
      expect(duplicates(groups()).join(' ')).toContain('editor.order');
      expect(control.indexVisits).toBeGreaterThan(0);
      expect(() => measure(() => Promise.resolve())).toThrow('deferred work');
      expect(() =>
        negative('unrequested list', {}, () => editor.query({ type: 'bookmarks' }))
      ).toThrow('editor.bookmarks.lists = 1 (limit 0)');
      // A malformed generated label must not replace the real work failure.
      expect(() =>
        action(
          'unrequested list (probe)',
          {},
          () => editor.query({ type: 'bookmarks' }),
          checkedProblem
        )
      ).toThrow(/editor\.bookmarks\.lists = 1 \(limit 0\)[\s\S]*Could not record/);
    } finally {
      stop();
      editor.destroy();
      container.remove();
    }
  });
}

// ECMA-376 Part 1 w:p (CT_P, §17.3.1.22), w:r (CT_R, §17.3.2.25),
// and w:t (CT_Text, §17.3.3.31). Keep the number of matches fixed.
for (const [size, runs] of [
  [8, 1],
  [1024, 1],
  [8, 32],
] as const) {
  test(`Find read limits (paragraphs = ${size}, runs per plain paragraph = ${runs})`, () => {
    const { mount, action, negative, watchScans, groups } = observe(size, runs);
    const container = document.body.appendChild(document.createElement('div'));
    const editor = mount(container);
    const stop = watchScans();
    try {
      const surface = editor.surface!;
      const paragraphId = surface.session.paragraphIds()[0]!;
      const caret = { paragraphId, offset: 0 };
      surface.setSelection({ anchor: caret, head: caret });
      const scan = {
        searchCalls: 2,
        searchBuilds: 1,
        searchVisits: 2 * size,
        storyWalks: 1,
        walkedParagraphs: size,
      };
      const read = (label: string, present: boolean) => {
        const measured = action(label, scan, () => {
          for (let consumer = 0; consumer < 2; ++consumer) {
            const matches = editor.findMatches('needle');
            expect(matches).toHaveLength(present ? 1 : 0);
            if (present)
              expect(matches[0]).toMatchObject({
                blockId: paragraphId,
                start: 0,
                length: 6,
                text: 'needle',
              });
          }
        });
        expect(groups().filter((g) => g.read === 'binding.search')).toMatchObject([
          {
            read: 'binding.search',
            calls: 2,
            builds: measured.searchBuilds,
            visits: measured.searchVisits,
          },
        ]);
        expect(duplicates(groups())).toEqual([]);
        return measured;
      };
      const cold = read('cold Find', false);
      // A detached probe must fail even if the empty answer is right.
      expect(cold.searchBuilds).toBe(1);
      expect(cold.storyWalks).toBe(1);
      expect(cold.walkedParagraphs).toBe(size);
      expect(cold.searchVisits).toBeGreaterThanOrEqual(size);
      if (
        size === 1024 &&
        cold.searchVisits > size &&
        process.env.npm_lifecycle_event === 'check:reads'
      )
        console.warn(
          `[advisory] cold Find · binding.search · ${cold.searchVisits} paragraph visits (target ${size}). Check frame discovery and matching in ${reads['binding.search'].owner}. Run bun run check:reads.`
        );
      action('warm Find', { searchCalls: 1 }, () =>
        expect(editor.findMatches('needle')).toEqual([])
      );
      action('batch Find', { ...scan, searchCalls: 1, storyWalks: 0, walkedParagraphs: 0 }, () => {
        expect(editor.findMatches(['missing', 'other'])).toEqual([[], []]);
      });
      // The write completes before each measured read. No history state is shared by the tests.
      for (const command of [
        { type: 'insertText', text: 'needle' },
        { type: 'undo' },
        { type: 'redo' },
      ] as const) {
        expect(editor.exec(command)).toMatchObject({ ok: true, changed: true });
        const after = read('Find after ' + command.type, command.type !== 'undo');
        expect(after.searchVisits).toBe(command.type === 'insertText' ? 1 : 0);
        expect(after.searchBuilds).toBe(command.type === 'insertText' ? 1 : 0);
      }
      expect(() =>
        negative('unrequested story walk', {}, () =>
          blocks.storyParagraphs(blocks.bodyStoryRoot(surface.session.part())!)
        )
      ).toThrow('store.paragraphs.walkedParagraphs');
      if (size === 8 && runs === 1) {
        // Fill the 32-entry session cache with other generated queries.
        // Each read is a separate action. The original answer must be rebuilt once.
        for (let i = 0; i < 32; ++i) expect(editor.findMatches('evict-' + i)).toEqual([]);
        expect(read('Find after eviction', true).searchBuilds).toBe(1);
      }
      checked('find-' + size + '-' + runs, ['read:findMatches']);
      expect(() => negative('hidden Find', {}, () => editor.findMatches('hidden'))).toThrow(
        'binding.search.searchVisits'
      );
      expect(() =>
        negative(
          'one extra visit',
          { ...scan, searchCalls: 1, searchVisits: cold.searchVisits - 1 },
          () => editor.findMatches('extra')
        )
      ).toThrow('binding.search.searchVisits');
    } finally {
      stop();
      editor.destroy();
      container.remove();
    }
  });
}

for (const size of [40, 1024]) {
  test('picture replacement read limits with ' + size + ' paragraphs', () =>
    checkPictureRange(size)
  );
  test('bookmarked picture replacement read limits with ' + size + ' paragraphs', () =>
    checkPictureRange(size, true)
  );
  test('formatted picture replacement read limits with ' + size + ' paragraphs', () =>
    checkPictureRange(size, false, true)
  );
  test('formatted bookmarked picture replacement read limits with ' + size + ' paragraphs', () =>
    checkPictureRange(size, true, true)
  );
}

// Run the large case with the suite. Keep the edit watcher on the two smaller sizes.
test('picture replacement after opening 4250 formatted and bookmarked paragraphs', () => {
  checkPictureRange(4250, true, true);
}, 60_000);

for (const size of [8, 1024]) {
  test('field selection read limits with ' + size + ' paragraphs', () =>
    checkSelectionFields(size)
  );
}

// A scan can visit each paragraph once for frame discovery and once for matching.
// Vary only the unrelated structure. A second consumer must reuse the answer.
for (const shape of scanShapes) {
  test('Find read limits with generated ' + shape, () => {
    const { mount, action, watchScans, groups } = observe(scanSize);
    const container = document.body.appendChild(document.createElement('div'));
    const editor = mount(container, scanDocument(shape));
    const stop = watchScans();
    try {
      const surface = editor.surface!;
      // Verify that the parser kept each generated feature before we count the reads.
      const elements = new Map<string, number>();
      function visit(node: OoxmlNode) {
        if (node.kind === 'textValue') return;
        if (node.localName === 'tbl') expect(node.kind).toBe('table');
        if (node.localName === 'tr') expect(node.kind).toBe('tableRow');
        if (node.localName === 'tc') expect(node.kind).toBe('tableCell');
        elements.set(node.localName, (elements.get(node.localName) ?? 0) + 1);
        for (const child of node.children) visit(child);
      }
      visit(surface.session.part().root);
      for (const [tag, variant] of [
        ['tr', 'rows'],
        ['fldSimple', 'fields'],
        ['ins', 'revisions'],
        ['pageBreakBefore', 'pages'],
      ] as const)
        expect(elements.get(tag) ?? 0).toBe(variant === shape ? scanSize - 2 : 0);
      expect(elements.get('tbl') ?? 0).toBe(shape === 'rows' ? 1 : 0);
      expect(elements.get('tc') ?? 0).toBe(shape === 'rows' ? scanSize - 2 : 0);
      expect(elements.get('sdt') ?? 0).toBe(shape === 'nesting' ? 6 : 0);
      const body = surface.session.paragraphIds();
      const header = shape === 'stories';
      expect(body.length).toBe(scanSize - Number(header));
      if (shape === 'pages') expect(surface.layout().pages.length).toBeGreaterThan(10);
      const paragraphId = header
        ? surface.session.paragraphIdsIn({ kind: 'headerFooter', rId: 'header' })[0]!
        : body.at(-1)!;
      const read = () => {
        const matches = editor.findMatches('needle');
        expect(matches).toHaveLength(1);
        expect(searchResultTruncated(matches)).toBe(false);
        expect(matches[0]).toMatchObject({
          blockId: paragraphId,
          start: 0,
          length: 6,
          runOffset: 0,
          runIndex: 0,
          paragraphIndex: header ? 0 : scanSize - 1,
          text: 'needle',
        });
        expect(matches[0]!.scope).toEqual(
          header ? { kind: 'headerFooter', rId: 'header' } : undefined
        );
      };
      action('inactive Find in ' + shape, {}, () => {
        const point = { paragraphId: body[0]!, offset: 1 };
        surface.setSelection({ anchor: point, head: point });
        expect(surface.state().selection.head).toEqual(point);
      });
      const roots = header ? 2 : 1;
      const cold = action(
        'cold Find ' + shape,
        {
          searchCalls: 2,
          searchBuilds: 1,
          storyWalks: roots,
          walkedParagraphs: scanSize,
          searchVisits: 2 * scanSize,
          // Nothing indexed the header part. The highlight owner reads the
          // matched paragraph by its path, so a search must not index it.
          indexBuilds: 0,
          indexVisits: 0,
        },
        () => {
          read();
          read();
        }
      );
      expect(cold.storyWalks).toBe(roots);
      expect(cold.walkedParagraphs).toBe(scanSize);
      expect(cold.searchVisits).toBeGreaterThanOrEqual(scanSize);
      expect(cold.searchBuilds).toBe(1);
      expect(duplicates(groups())).toEqual([]);
      action('warm Find ' + shape, { searchCalls: 1 }, read);
      // Each filler must still contribute the same searchable text.
      expect(editor.findMatches(shape === 'scripts' ? '漢字سЯ' : 'abcd')).toHaveLength(
        scanSize - 2
      );
      checked('find-shape-' + shape, ['read:findMatches']);
    } finally {
      stop();
      editor.destroy();
      container.remove();
    }
  });
}

for (const [size, runs] of jumpSizes) {
  const title = jumpTitle(size, runs);
  test(title, () => verifyStoryJump(size, runs, observe(size, runs, title)));
}
test('header jump read limits name a lookup that builds no index', () =>
  verifyLookupWithoutBuild((title) => observe(8, 1, title)));

// A full result needs one more match to prove truncation. Do not visit
// unrelated paragraphs after that proof. A second query may still need them.
test('Find read limits at and around the result limit', () => {
  const size = 16;
  const limit = search.SEARCH_MATCH_LIMIT;
  for (const delta of [-1, 0, 1]) {
    const p = (s: string) => '<w:p><w:r><w:t>' + s + '</w:t></w:r></w:p>';
    const bytes = docx(
      p('z'.repeat(limit + Math.min(0, delta))) +
        p(delta > 0 ? 'z' : 'x') +
        p('x').repeat(size - 3) +
        p('needle')
    );
    const { mount, action, watchScans } = observe(size);
    const container = document.body.appendChild(document.createElement('div'));
    const editor = mount(container, bytes);
    const stop = watchScans();
    try {
      const body = editor.surface!.session.paragraphIds();
      const check = (matches: readonly TextMatch[]) => {
        expect(matches).toHaveLength(Math.min(limit, limit + delta));
        expect(matches.at(-1)).toMatchObject({
          blockId: body[0],
          start: matches.length - 1,
          length: 1,
          text: 'z',
        });
        expect(searchResultTruncated(matches)).toBe(delta > 0);
      };
      action(
        'truncation ' + delta,
        {
          searchCalls: 1,
          searchBuilds: 1,
          storyWalks: 1,
          walkedParagraphs: size,
          searchVisits: size + (delta > 0 ? 2 : size),
        },
        () => check(editor.findMatches('z'))
      );
      action(
        'late batched match ' + delta,
        { searchCalls: 1, searchBuilds: 1, searchVisits: 2 * size },
        () => {
          const [first, second] = editor.findMatches(['z', 'needle']);
          check(first!);
          expect(second).toHaveLength(1);
          expect(second![0]).toMatchObject({ blockId: body.at(-1), start: 0, length: 6 });
          expect(searchResultTruncated(second!)).toBe(false);
        }
      );
    } finally {
      stop();
      editor.destroy();
      container.remove();
    }
  }
  checked('find-cap', ['read:findMatches']);
});

// Each w:ins on a paragraph mark (CT_TrackChange, §17.13.5.20) can change
// the flow in a w:tc (CT_Tc, §17.4.65). Only one pass may resolve the
// w:fldChar boundaries (CT_FldChar, §17.16.18) for this cell and view.
for (const pairs of [8, 64]) {
  test(`bookmark read limits in a cell with ${pairs} tracked fields`, () => {
    const fld = (type: string) => `<w:r><w:fldChar w:fldCharType="${type}"/></w:r>`;
    let id = 2;
    const insert = () => `<w:ins w:id="${id++}" w:author="Writer" w:date="2026-01-01T00:00:00Z"`;
    const entry = (xml: string) =>
      '<w:p><w:pPr><w:rPr>' +
      insert() +
      '/></w:rPr></w:pPr>' +
      insert() +
      '>' +
      xml +
      '</w:ins><w:r><w:t>item</w:t></w:r></w:p>';
    const rows = Array.from(
      { length: pairs },
      () =>
        entry(fld('begin') + '<w:r><w:instrText> SEQ Item </w:instrText></w:r>') +
        entry(fld('separate') + '<w:r><w:t>1</w:t></w:r>' + fld('end'))
    ).join('');
    const plain = '<w:p><w:r><w:t>Body</w:t></w:r></w:p>';
    const bytes = docx(
      plain.repeat(200) +
        '<w:tbl><w:tblGrid><w:gridCol w:w="5000"/></w:tblGrid><w:tr><w:tc>' +
        rows +
        '<w:p><w:bookmarkStart w:id="1" w:name="End"/><w:r><w:t>Cell</w:t></w:r><w:bookmarkEnd w:id="1"/></w:p>' +
        '</w:tc></w:tr></w:tbl>' +
        plain.repeat(50)
    );
    const host = document.createElement('div');
    host.className = 'docx-editor__scroll-container';
    const options: PaginatedSurfaceRuntimeOptions = {
      progressiveOpen: true,
      revisionDisplayMode: 'original',
    };
    const mounted = mountPaginatedSurface(
      host.appendChild(document.createElement('div')),
      bytes,
      options
    );
    if (!mounted.ok) throw Error(mounted.reason);
    const surface = mounted.surface;
    const { action } = observe(pairs * 2);
    try {
      expect(progressiveOpenPending(surface)).toBe(true);
      for (const limit of [1, 0]) {
        const work = action(
          'bookmark in a cell with tracked fields',
          { containerFlowBuilds: limit },
          () => {
            expect(surface.navigation.goToBookmark('End')).toBe(true);
            expect(progressiveOpenPending(surface)).toBe(true);
          }
        );
        expect(work.containerFlowBuilds).toBe(limit);
      }
      const target = 200 + 2 * pairs;
      const cell = { paragraphId: surface.session.paragraphIds()[target]!, offset: 0 };
      expect(surface.state().selection).toEqual({ anchor: cell, head: cell });
      // The measured jump bypasses the command. Run the public command on the same
      // document, fully open and in the default revision view. It has no limit here.
      const container = document.createElement('div');
      const editor = createDocxEditor({ container, document: bytes });
      try {
        expect(progressiveOpenPending(editor.surface!)).toBe(false);
        expect(editor.exec({ type: 'goToBookmark', name: 'End' })).toEqual({
          ok: true,
          changed: false,
        });
        const paragraphId = editor.surface!.session.paragraphIds()[target]!;
        expect(editor.surface!.state().selection).toEqual({
          anchor: { paragraphId, offset: 0 },
          head: { paragraphId, offset: 'Cell'.length },
        });
      } finally {
        editor.destroy();
      }
      checked('bookmark-cell-' + pairs, ['command:goToBookmark']);
    } finally {
      surface.destroy();
    }
  });
}

for (const size of [40, 160]) {
  test(`text box read limits during opening with ${size} later paragraphs`, () =>
    checkTextboxOpening(size));
}
