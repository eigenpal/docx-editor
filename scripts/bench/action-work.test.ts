// Fast feedback for an agent changing an input or its consumers. Measure a real
// synchronous editor action. Browser scheduling and adapter renders are separate.
import { expect, spyOn, test } from 'bun:test';
import * as tree from '../../packages/core/src/binding/tree-session.ts';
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
    active = {};
    try {
      const result = run();
      if (result && typeof result === 'object' && 'then' in result)
        throw new Error('The synchronous read check cannot measure deferred work');
      return {
        paragraphIds: active.paragraphIds ?? 0,
        paragraphIdsIn: active.paragraphIdsIn ?? 0,
        storyParts: active.storyParts ?? 0,
        lists: active.lists ?? 0,
        indexBuilds: index.completeBuilds - completeBuilds,
        indexVisits: index.completeVisits - completeVisits,
      } satisfies Record<Counter, number>;
    } finally {
      active = undefined;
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
  return { mount, action, measure, count, callers };
}

for (const size of [8, 1024]) {
  test(`selection and bookmark read limits with ${size} paragraphs`, () => {
    const { mount, action, count, measure, callers } = observe(size);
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
      const summary = { lists: 1, storyParts: 2 };
      // Existing debt. A bookmark in another paragraph makes holdsSelection
      // copy the entire model order. The target after migration is zero copies.
      const outside = { ...summary, paragraphIdsIn: size };
      // The first cross-paragraph query also asks for the selection's model order.
      const first = action('forward range', { ...summary, paragraphIdsIn: 2 * size }, () =>
        move(0, 2)
      );
      const sources = callers.get('paragraphIdsIn');
      const repeated = action('reverse range', outside, () => move(2, 0));
      action('selection inside bookmark', summary, () => move(1));
      const offSecond = subscribe();
      const both = action(
        'selection with two subscribers',
        { lists: 2, storyParts: 4, paragraphIdsIn: 2 * size },
        () => move(3)
      );
      offSecond();
      off();
      expect(results).toEqual([false, false, true, false, false]);
      action('selection after unsubscribe', {}, () => move(0));
      const missing = action('can go to missing bookmark', outside, () => {
        expect(editor.can({ type: 'goToBookmark', name: 'Absent' })).toMatchObject({
          ok: false,
          code: 'notFound',
        });
      });
      const jump = action(
        'go to bookmark',
        { lists: 2, storyParts: 5, paragraphIdsIn: 2 * size },
        () => {
          expect(editor.exec({ type: 'goToBookmark', name: 'Mark' }).ok).toBe(true);
          expect(surface.state().selection).toMatchObject({
            anchor: { paragraphId: ids[1], offset: 0 },
            head: { paragraphId: ids[1], offset: 3 },
          });
        }
      );
      if (process.env.npm_lifecycle_event === 'check:reads') {
        const warm = [repeated, both, missing, jump].map((step) => step.paragraphIdsIn);
        if (first.paragraphIdsIn > size || warm.some(Boolean)) {
          console.warn(
            `[advisory] editor.order · ${size} paragraphs · first range copied ${first.paragraphIdsIn} IDs via ${sources?.join(', ') ?? 'no copies'}.\n` +
              `Warm copies (reverse, two subscribers, missing name, Go To) = ${warm.join(', ')}. Target 0. See ${reads['editor.order'].owner}.`
          );
        }
        if (missing.lists || jump.lists)
          console.warn(
            `[advisory] editor.bookmarks · lists for one name (missing, Go To) = ${missing.lists}, ${jump.lists}. Target 0. See ${reads['editor.bookmarks'].owner}.`
          );
      }
      // A detached recorder looks like a perfect result. Exercise each method directly.
      const part = freshPart(0, 0);
      const control = measure(() => {
        findNode(part, part.root.id);
        session.paragraphIds();
        session.paragraphIdsIn();
        session.storyParts();
      });
      expect(control).toMatchObject({
        paragraphIds: size,
        paragraphIdsIn: size,
        storyParts: 1,
        indexBuilds: 1,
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
