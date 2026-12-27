// Find reads a match in a header without a node index. The first jump to that match builds one.
// Measure the query, the first jump, a repeated jump, and the edit after it as separate actions,
// so that work cannot move from one to another unseen.
import { expect, spyOn } from 'bun:test';
import { createDocumentSearch } from '../../packages/core/src/editor/document-search.ts';
import type { createDocxEditor } from '../../packages/core/src/editor/docx-editor.ts';
import * as edit from '../../packages/core/src/store/package/ooxml-edit.ts';
import { enclosingContentControls } from '../../packages/core/src/store/store/tree-op-content-controls.ts';
import { partIndexes } from '../../packages/core/src/store/package/ooxml-index-storage.ts';
import type { OoxmlNode } from '../../packages/core/src/store/package/ooxml-tree.ts';
import type { WorkGroup } from './action-attribution.ts';
import { checked } from './action-evidence.ts';
import { jumpDocument, jumpMatchStart, jumpWork } from './action-shapes.ts';
import { fixture } from './read-scenarios.ts';

type Counter =
  | 'searchCalls'
  | 'searchBuilds'
  | 'searchVisits'
  | 'storyWalks'
  | 'walkedParagraphs'
  | 'orderBuilds'
  | 'paragraphIds'
  | 'paragraphIdsIn'
  | 'containerFlowBuilds'
  | 'indexBuilds'
  | 'indexVisits';
type Budget = Partial<Record<Counter, number>>;
interface Observer {
  mount(container: HTMLElement, bytes: Uint8Array): ReturnType<typeof createDocxEditor>;
  action(label: string, budget: Budget, run: () => unknown): Record<Counter, number>;
  negative(label: string, budget: Budget, run: () => unknown): unknown;
  watchScans(): () => void;
  groups(): WorkGroup[];
}

// The jump puts the line 24 CSS pixels below the top of the view.
const PADDING = 24;
const FAR = 5_000;
const scope = { kind: 'headerFooter', rId: 'header' } as const;

export function verifyStoryJump(size: number, runs: number, observer: Observer) {
  const { mount, action, negative, watchScans, groups } = observer;
  // State the view metrics, because happy-dom does not calculate CSS layout.
  const scroller = document.body.appendChild(document.createElement('div'));
  scroller.className = 'docx-editor__scroll-container';
  Object.defineProperty(scroller, 'clientHeight', { value: 600 });
  Object.defineProperty(scroller, 'scrollHeight', { value: 100_000 });
  scroller.scrollTo = ((options: ScrollToOptions) => {
    scroller.scrollTop = options.top ?? 0;
  }) as HTMLElement['scrollTo'];
  const host = scroller.appendChild(document.createElement('div'));
  const editor = mount(host, jumpDocument(size, runs));
  const stop = watchScans();
  try {
    const surface = editor.surface!;
    const search = createDocumentSearch(editor);
    const header = () => surface.session.partFor(scope)!;
    // Read the id from the tree. A session list would warm the order that the jump reads.
    const target = () => header().root.children[size / 2]!.id;
    const start = jumpMatchStart(runs);
    // Each change of story lists its paragraphs again. That work is separate from the index.
    const enter = { orderBuilds: 1, paragraphIdsIn: size };
    const leave = { orderBuilds: 1, paragraphIds: 1 };
    const { walk, ...work } = jumpWork(size, runs);
    const jump = { ...enter, indexBuilds: 1, indexVisits: work.jump };
    // Count the parsed nodes again, so that a fixture change cannot loosen the limit.
    const count = (node: OoxmlNode): number =>
      node.kind === 'textValue' ? 1 : node.children.reduce((sum, n) => sum + count(n), 1);
    expect(count(header().root)).toBe(walk);

    // The painted line is independent of the geometry that the jump reads.
    const line = () => {
      const story = host.querySelector(
        '.docx-page[data-page-index="0"] [data-docx-hf="header"][data-docx-hf-active]'
      );
      expect(story?.getAttribute('data-docx-r-id')).toBe(scope.rId);
      return story!.querySelector<HTMLElement>(`[data-paragraph-id="${target()}"] .docx-line`)!;
    };
    const shown = () => {
      expect(editor.getActiveScope()).toEqual(scope);
      const paragraphId = target();
      expect(surface.state().selection).toEqual({
        anchor: { paragraphId, offset: start },
        head: { paragraphId, offset: start + 'needle'.length },
      });
      const painted = line();
      expect(painted.textContent!.slice(start)).toBe('needle');
      let top = 0;
      for (let at: HTMLElement | null = painted; at && at !== host; at = at.parentElement) {
        top += Number.parseFloat(at.style.top) || 0;
        if (at.classList.contains('docx-page')) break;
      }
      expect(scroller.scrollTop).toBeCloseTo(top - PADDING, 3);
    };
    const go = (index: number, from = FAR) => {
      scroller.scrollTop = from;
      expect(search.goTo(index)).toBe(true);
    };

    scroller.scrollTop = FAR;
    const selection = surface.state().selection;
    action(
      'header Find',
      {
        searchCalls: 1,
        searchBuilds: 1,
        storyWalks: 2,
        walkedParagraphs: size + 1,
        searchVisits: 2 * (size + 1),
      },
      () => {
        const matches = search.find('needle');
        expect(matches).toHaveLength(2);
        expect(matches[0]!.scope).toBeUndefined();
        expect(matches[1]).toMatchObject({
          scope,
          blockId: target(),
          start,
          length: 'needle'.length,
          text: 'needle',
        });
      }
    );
    // The query neither jumped nor prepared the jump.
    expect(partIndexes.has(header().root)).toBe(false);
    expect(editor.getActiveScope()).toEqual({ kind: 'body' });
    expect(surface.state().selection).toEqual(selection);
    expect(scroller.scrollTop).toBe(FAR);

    const first = action('first header jump', jump, () => go(1));
    shown();
    expect(first.indexBuilds).toBe(1);
    const found = groups().filter((g) => g.read === 'store.node');
    expect(found).toHaveLength(1);
    const group = found[0];
    expect(group!.owner).toBe('store/package/ooxml-edit.ts#findNode');
    expect(Object.keys(group!.callers).join()).toMatch(
      /packages\/core\/src\/editor\/[\w-]+\.ts:\d+/
    );

    action('return to the body', leave, () => go(0));
    expect(editor.getActiveScope()).toEqual({ kind: 'body' });
    action('repeated header jump', enter, () => go(1));
    shown();

    if (runs === 1 && size === 8) {
      // Return to the state before the first jump, then plant one defect in each jump.
      const cold = () => {
        go(0);
        partIndexes.delete(header().root);
      };
      const { root } = header();
      const id = search.getState().matches[1]!.blockId;
      cold();
      expect(action('uncached header jump', jump, () => go(1)).indexVisits).toBe(first.indexVisits);
      shown();
      cold();
      expect(() =>
        negative('one more visit', { ...jump, indexVisits: first.indexVisits - 1 }, () => go(1))
      ).toThrow(/store\.node\.indexVisits = \d+ \(limit \d+\) from packages\/core\/src\/editor\//);
      cold();
      expect(() =>
        negative('extra index walk', jump, () => {
          go(1);
          edit.findNode({ ...header(), root: { ...root } }, id);
        })
      ).toThrow('store.node.indexVisits = ' + (first.indexVisits + walk));
      cold();
      expect(() =>
        negative('duplicate index build', jump, () => {
          go(1);
          partIndexes.delete(root);
          edit.findNode(header(), id);
        })
      ).toThrow('store.node.indexBuilds = 2 (limit 1)');
      cold();
      expect(() => negative('jump during the query', enter, () => go(1))).toThrow(
        'store.node.indexBuilds = 1 (limit 0)'
      );
      go(0);
      expect(shown).toThrow();
      const select = spyOn(editor, 'selectMatch').mockReturnValue({ ok: true, changed: false });
      try {
        go(1);
        expect(shown).toThrow();
      } finally {
        select.mockRestore();
      }
      go(1);
      shown();
      scroller.scrollTop = FAR;
      expect(shown).toThrow();
      go(1);
    }

    // The first edit replaces every header paragraph. The block list carries at most eight changed
    // paragraphs, with two flow reads for each one. Above that, one read lays out the whole list.
    const flows = size <= 8 ? 2 * size : 1;
    const next = { containerFlowBuilds: flows, indexVisits: work.edit };
    action('edit after header jump', next, () => {
      const result = editor.exec({ type: 'insertText', text: 'found' });
      expect(result).toEqual({ ok: true, changed: true });
    });
    expect(line().textContent!.slice(start)).toBe('found');
    expect(search.find('needle')).toHaveLength(1);
    expect(search.goTo(1)).toBe(false);
    checked(`header-jump-${size}-${runs}`, ['read:findMatches']);
  } finally {
    stop();
    editor.destroy();
    scroller.remove();
    document.getSelection()?.removeAllRanges();
  }
}

// An index can leave nodes for later lookups. Such a visit has no build, but it still needs a
// limit, a caller, and a command. A complete index never makes one, so add three to the counter.
export function verifyLookupWithoutBuild(observe: (title: string) => Observer) {
  const title = 'header jump read limits name a lookup that builds no index';
  const recorder = edit.nodeIndexTestRecorder();
  let extra = 0;
  const counter = spyOn(edit, 'nodeIndexTestRecorder').mockReturnValue(
    Object.create(recorder, { completeVisits: { get: () => recorder.completeVisits + extra } })
  );
  let stop = () => {};
  try {
    const { action, negative, watchScans, groups } = observe(title);
    const part = fixture(0, 1);
    const id = part.root.children[0]!.id;
    edit.findNode(part, id);
    const late = {
      ...part,
      get root() {
        extra ||= 3;
        return part.root;
      },
    };
    const read = () => enclosingContentControls(late, id);
    // Without the lookup recorder, the rows would hide the visits. The count alone must fail.
    expect(() => negative('edit after header jump', { indexVisits: 3 }, read)).toThrow(
      `edit after header jump recorded 0 of 3 store.node.visits. See store/package/ooxml-edit.ts#findNode. Run bun run check:reads -t '${title}'.`
    );
    stop = watchScans();
    extra = 0;
    let message = '';
    try {
      negative('repeated header jump', {}, read);
    } catch (error) {
      message = String(error);
    }
    expect(message).toMatch(
      /store\.node\.indexVisits = 3 \(limit 0\) from packages\/core\/src\/store\/store\/tree-op-content-controls\.ts:\d+/
    );
    expect(message).not.toContain('store.node.indexBuilds');
    expect(message).toContain(`Reproduce with bun run check:reads -t '${title}'.`);
    extra = 0;
    action('lookup without a build', { indexVisits: 3 }, read);
    const found = groups().filter((group) => group.read === 'store.node');
    expect(found.map(({ builds, visits }) => [builds, visits])).toEqual([[0, 3]]);
    checked('header-jump-lookup', ['read:findMatches']);
  } finally {
    stop();
    counter.mockRestore();
  }
}
