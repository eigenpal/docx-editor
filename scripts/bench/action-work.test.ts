// Fast feedback for an agent changing an input or its consumers. Measure a real
// synchronous editor action. Browser scheduling and adapter renders are separate.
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
import {
  findNode,
  nodeIndexTestRecorder,
} from '../../packages/core/src/store/package/ooxml-edit.ts';
import { checkCaretReads } from './action-caret.ts';
import { reads } from './read-registry.ts';
import { checkSelectionFields } from './action-selection-fields.ts';
import { observeStoryOrder } from './action-story-order.ts';
import { storyParagraphOrder } from '../../packages/core/src/editor/surface-scope.ts';
import { fixture as freshPart } from './read-scenarios.ts';
import { checkPictureRange } from './action-picture-range.ts';

// ECMA-376 Part 1: w:p (CT_P, §17.3.1.22), w:bookmarkStart (CT_Bookmark,
// §17.13.6.2) and w:bookmarkEnd (CT_MarkupRange, §17.13.6.1).
function fixture(size: number) {
  const text = '<w:r><w:t>abc</w:t></w:r>';
  const plain = `<w:p>${text}</w:p>`;
  const marked = `<w:p><w:bookmarkStart w:id="1" w:name="Mark"/>${text}<w:bookmarkEnd w:id="1"/></w:p>`;
  return docx(plain + marked + plain.repeat(size - 2));
}

for (const words of [51, 2000]) {
  test('native caret read limits after pasting ' + words + ' words', () => checkCaretReads(words));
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

function observe(size: number) {
  const index = nodeIndexTestRecorder();
  let active: Limits | undefined;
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
    const source = new Error().stack?.match(/packages\/core\/src\/[\w./-]+\.ts:\d+/)?.[0];
    sites.push(source ?? key);
    callers.set(key, sites);
  }

  // The surface copies session methods into its write gate at mount. Spying
  // on surface.session afterwards misses reads through that copy.
  function mount(container: HTMLElement) {
    const open = tree.openTreeSessionView;
    const intercept = spyOn(tree, 'openTreeSessionView').mockImplementation((...args) => {
      const result = open(...args);
      if (!result.ok) return result;
      const session = result.session;
      const { paragraphIds, paragraphIdsIn, storyParts } = session;
      session.paragraphIds = () => {
        const ids = paragraphIds();
        count('paragraphIds', ids.length);
        return ids;
      };
      session.paragraphIdsIn = (scope) => {
        const ids = paragraphIdsIn(scope);
        count('paragraphIdsIn', ids.length);
        return ids;
      };
      session.storyParts = () => {
        count('storyParts');
        return storyParts();
      };
      return result;
    });
    try {
      return createDocxEditor({ container, document: fixture(size) });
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
    try {
      const result = run();
      if (result && typeof result === 'object' && 'then' in result)
        throw new Error('The synchronous read check cannot measure deferred work');
      return {
        warmOrderReads: active.warmOrderReads ?? 0,
        paragraphIds: active.paragraphIds ?? 0,
        paragraphIdsIn: active.paragraphIdsIn ?? 0,
        storyParts: active.storyParts ?? 0,
        lists: active.lists ?? 0,
        containerFlowBuilds: build.mock.calls.length,
        indexBuilds: index.completeBuilds - completeBuilds,
        indexVisits: index.completeVisits - completeVisits,
      } satisfies Record<Counter, number>;
    } finally {
      active = undefined;
      build.mockRestore();
    }
  }
  function action(label: string, budget: Limits, run: () => unknown) {
    const work = measure(run, budget);
    const problems: string[] = [];
    for (const { id, counter, owner } of owners) {
      const value = work[counter];
      const limit = budget[counter] ?? 0;
      if (Number.isSafeInteger(value) && value >= 0 && value <= limit) continue;
      const sites = [...new Set(callers.get(counter))].join(', ') || label;
      problems.push(`${id}.${counter} = ${value} (limit ${limit}) from ${sites}. See ${owner}.`);
    }
    if (problems.length) {
      throw new Error(
        [
          `Unexpected work during ${label} (${size} paragraphs)`,
          ...problems,
          'Reproduce with bun run check:reads. See bun run bench:reads --list.',
        ].join('\n')
      );
    }
    return work;
  }
  return { mount, action, measure, count };
}

for (const size of [8, 1024]) {
  test(`selection and bookmark read limits with ${size} paragraphs`, () => {
    const { mount, action, count, measure } = observe(size);
    const container = document.body.appendChild(document.createElement('div'));
    const editor = mount(container);
    try {
      const surface = editor.surface!;
      const { session, bookmarkEditing } = surface;
      const ids = session.paragraphIds();
      const list = bookmarkEditing.list;
      bookmarkEditing.list = () => {
        count('lists');
        return list();
      };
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
      action('forward range', { ...summary, paragraphIdsIn: size }, () => move(0, 2));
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
      // A detached recorder looks like a perfect result. Exercise each method directly.
      const part = freshPart(0, 0);
      const control = measure(() => {
        findNode(part, part.root.id);
        stories.mergedFlowBlocks(part.root.children, 'original');
        session.paragraphIds();
        session.paragraphIdsIn();
        session.storyParts();
      });
      expect(control).toMatchObject({
        paragraphIds: size,
        paragraphIdsIn: size,
        storyParts: 1,
        indexBuilds: 1,
        containerFlowBuilds: 1,
      });
      expect(control.indexVisits).toBeGreaterThan(0);
      expect(() => measure(() => Promise.resolve())).toThrow('deferred work');
      expect(() =>
        action('unrequested list', {}, () => editor.query({ type: 'bookmarks' }))
      ).toThrow('editor.bookmarks.lists = 1 (limit 0)');
    } finally {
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
    } finally {
      surface.destroy();
    }
  });
}
