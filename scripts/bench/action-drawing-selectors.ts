// Drawing controls in React and Vue: the packaged chart type and shape fill
// parts and the picture properties button with its dialog. Real caret moves
// select each drawing. All instrumentation stays in tests. A source line
// earns evidence only after its own selector ran within its limit.
import { expect, spyOn } from 'bun:test';
import type { DocxEditorInstance } from '../../packages/core/src/editor/docx-editor.ts';
import { callerSite, checked, editorFrameLocations, recordCaller } from './action-evidence.ts';
import {
  traceSelectors,
  UNATTRIBUTED,
  type HookInstance,
  type Selector,
  type SelectorHost,
} from './action-selectors.ts';
import { drawingFixture, drawingText, shapeWidth } from './action-drawing-selectors-fixture.ts';

type Adapter = 'react' | 'vue';
type Move = (fn: () => void) => Promise<void>;
type Read = 'chartData' | 'chartFormat' | 'can';
const sources = [
  'charts/useSelectedChart',
  'shapes/useSelectedShape',
  'objects/object-controls',
  'images/ImageProperties',
] as const;
type Source = (typeof sources)[number];
// Runs per move at each site, in line order. Mounted: one chart type part,
// one shape fill part with its own slot, and one picture button. The two
// object slots share one line. The dialog sits before the button.
function limits(adapter: Adapter, dialog: boolean): Record<Source, number[]> {
  const react = adapter === 'react';
  return {
    'charts/useSelectedChart': [1, 1, 1],
    'shapes/useSelectedShape': [1, 1],
    'objects/object-controls': [2],
    // React mounts the dialog only while it is open. Vue keeps the closed
    // dialog mounted, and its selector returns the same image reference.
    'images/ImageProperties': dialog || !react ? [1, 1] : [1],
  };
}

// Engine reads per move with the controls mounted, and without them. In
// React, the hyperlink popup of the root checks one command on every move.
// The duplicate React shape selector repeats three shape checks.
function reads(
  adapter: Adapter,
  selected: string,
  mounted: boolean,
  shapeRuns: number
): Partial<Record<Read, number>> {
  const base = adapter === 'react' ? 1 : 0;
  const withBase = (can: number) => (can + base ? { can: can + base } : {});
  if (!mounted) return withBase(0);
  if (selected === 'chart') return { chartData: 1, chartFormat: 1, ...withBase(1) };
  if (selected === 'shape') return withBase(4 + 3 * shapeRuns);
  if (selected === 'picture') return withBase(1);
  return withBase(0);
}

export function watchDrawingSelectors(
  adapter: Adapter,
  state: SelectorHost,
  instance: HookInstance,
  map: (site: string) => string | undefined = (site) => site
) {
  const prefix = 'packages/' + adapter + '/src/editor/';
  const sourceOf = (site: string) => sources.find((name) => site.startsWith(prefix + name + '.ts'));
  const identify = (stack: string | undefined) => {
    const raw = callerSite(stack);
    if (!raw) return UNATTRIBUTED;
    if (!sourceOf(raw)) return '';
    return map(raw) ?? UNATTRIBUTED;
  };
  const runs = new Map<string, Map<object, Selector[]>>();
  const work: { type: Read; stack: string }[] = [];
  let measuring = false;
  const hook = traceSelectors(state, identify, instance, (site, owner, selector) => {
    if (!measuring || !site) return;
    const instances = runs.get(site) ?? new Map<object, Selector[]>();
    const calls = instances.get(owner) ?? [];
    calls.push(selector);
    instances.set(owner, calls);
    runs.set(site, instances);
  });
  const restore: (() => void)[] = [];
  // Count every chart read and permission check during a move. Vue reads
  // the chart in a computed whose frame the engine drops, so the counts are
  // totals. Removing the controls gives the baseline.
  function measure(editor: DocxEditorInstance) {
    const query = editor.query.bind(editor);
    const can = editor.can.bind(editor);
    const q = spyOn(editor, 'query').mockImplementation((arg) => {
      if (measuring && (arg.type === 'chartData' || arg.type === 'chartFormat'))
        work.push({ type: arg.type, stack: new Error().stack ?? '' });
      return query(arg);
    });
    const c = spyOn(editor, 'can').mockImplementation((command) => {
      if (measuring) work.push({ type: 'can', stack: new Error().stack ?? '' });
      return can(command);
    });
    restore.push(() => {
      q.mockRestore();
      c.mockRestore();
    });
  }
  // The React shape hook can run twice when its selector changes on
  // re-render. Require the same count throughout. Never credit that site
  // for coverage while it repeats the three permission checks.
  let shapeRuns: number | undefined;
  function verifySelectors(action: string, mounted: boolean, dialog: boolean) {
    expect(runs.has(UNATTRIBUTED), adapter + ' ' + action + ' unmapped selector').toBe(false);
    for (const [source, expected] of Object.entries(limits(adapter, dialog))) {
      const matching = [...runs]
        .filter(([site]) => sourceOf(site) === source)
        .sort(([a], [b]) => Number(a.split(':')[1]) - Number(b.split(':')[1]));
      const label = [adapter, action, source, ...matching.map(([site]) => site)].join(' ');
      expect(
        matching.map(([, hooks]) => hooks.size),
        label
      ).toEqual(mounted ? expected : []);
      for (const [i, [site, hooks]] of matching.entries()) {
        const firstShape = source === 'shapes/useSelectedShape' && i === 0;
        if (firstShape && adapter === 'react' && shapeRuns === undefined) {
          shapeRuns = new Set([...hooks.values()][0]).size === 2 ? 2 : 1;
        }
        const count = firstShape ? (shapeRuns ?? 1) : 1;
        for (const calls of hooks.values()) {
          expect(calls.length, label).toBe(count);
          if (count === 2) expect(calls[0], label).not.toBe(calls[1]);
        }
        if (count === 1) recordCaller(site, 'selector:useEditorState');
      }
    }
  }
  function verifyWork(action: string, expected: Partial<Record<Read, number>>) {
    const observed: Partial<Record<Read, number>> = {};
    for (const { type } of work) observed[type] = (observed[type] ?? 0) + 1;
    const callers = work.flatMap((read) => editorFrameLocations(read.stack));
    expect(observed, [adapter, action, 'engine reads', ...callers].join(' ')).toEqual(expected);
  }
  return {
    bytes: drawingFixture(),
    async run(
      editor: DocxEditorInstance,
      container: HTMLElement,
      update: Move,
      hide: () => void,
      click: (element: Element) => Promise<void>
    ) {
      measure(editor);
      const ids = editor.surface!.session.paragraphIds();
      expect(ids).toHaveLength(drawingText.length);
      const element = (selector: string) => container.querySelector(selector);
      const button = () =>
        element('button[data-slot="image.properties"]') as HTMLButtonElement | null;
      const view = () => {
        const type = element('[data-slot="chart.type"] select') as HTMLSelectElement | null;
        const fill = element('[data-slot="shape.fill"]');
        const width = element('#image-prop-width') as HTMLInputElement | null;
        return {
          chart: type ? (type.disabled ? null : type.value) : undefined,
          fill: fill
            ? fill.hasAttribute('data-disabled')
              ? null
              : (fill.querySelector('.docx-shape-pane__summary')?.textContent ?? '')
            : undefined,
          picture: button() ? !button()!.disabled : undefined,
          dialog: width ? Number(width.value) : null,
        };
      };
      const kinds = ['text', 'chart', 'picture', 'shape'] as const;
      let dialog = false;
      const move = async (index: number, mounted = true) => {
        const kind = kinds[index]!;
        const label = (mounted ? '' : 'removed ') + kind + (dialog ? ' with dialog' : '');
        runs.clear();
        work.length = 0;
        measuring = true;
        const at = { blockId: ids[index]!, offset: 0 };
        try {
          await update(() => {
            expect(editor.exec({ type: 'setSelection', range: { anchor: at, head: at } }).ok).toBe(
              true
            );
          });
        } finally {
          measuring = false;
        }
        // A caret before an inline drawing selects it. A selected drawing
        // has no text range.
        expect(editor.surface!.state().selection.head).toMatchObject({
          paragraphId: ids[index],
          offset: 0,
        });
        const snapshot = editor.snapshot();
        expect(snapshot.chart !== null, label).toBe(kind === 'chart');
        expect(snapshot.image !== null, label).toBe(kind !== 'text');
        if (kind === 'text') expect(editor.getSelectionRange()).not.toBeNull();
        else expect(editor.getSelectionRange()).toBeNull();
        verifySelectors(label, mounted, dialog);
        verifyWork(label, reads(adapter, kind, mounted, shapeRuns ?? 1));
      };
      const shown = (chart: string | null, fill: boolean, picture: boolean) => {
        const now = view();
        expect(now).toMatchObject({ chart, picture });
        expect(now.fill, 'shape fill summary').toBe(fill ? 'Dark Red' : null);
      };
      shown(null, false, false);
      await move(1);
      shown('columnClustered', false, true);
      await move(3);
      shown(null, true, true);
      await move(0);
      shown(null, false, false);
      await move(2);
      shown(null, false, true);
      expect(view().dialog).toBeNull();
      // Open the dialog with the real button. It shows the picture, then
      // follows the caret to the wider shape. Escape closes it.
      await click(button()!);
      expect(view().dialog).toBe(72);
      dialog = true;
      await move(3);
      shown(null, true, true);
      expect(view().dialog).toBe(shapeWidth);
      await update(() => {
        element('[role="dialog"]')!.dispatchEvent(
          new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })
        );
      });
      dialog = false;
      expect(view().dialog).toBeNull();
      await move(1);
      shown('columnClustered', false, true);
      await update(hide);
      expect(view()).toEqual({
        chart: undefined,
        fill: undefined,
        picture: undefined,
        dialog: null,
      });
      for (const index of [3, 2, 0, 1]) await move(index, false);
      expect(container.textContent).toContain(drawingText[3]);
      checked('drawing-selectors-' + adapter, ['command:setSelection', 'read:getSelectionRange']);
    },
    restore() {
      for (const off of restore) off();
      hook.mockRestore();
    },
  };
}
