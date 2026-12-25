import { expect, spyOn } from 'bun:test';
import { appendFileSync } from 'node:fs';
import { join } from 'node:path';
import { docx } from '../../packages/core/src/editor/__tests__/paginated-surface-fixtures.ts';
import { createDocxEditor } from '../../packages/core/src/editor/docx-editor.ts';
import { storyParagraphOrder } from '../../packages/core/src/editor/surface-scope.ts';
import { documentOrder } from '../../packages/core/src/layout/document-order.ts';
import {
  moveToDocumentEdge,
  moveVerticalCaret,
} from '../../packages/core/src/layout/semantic-caret-navigation.ts';
import { checked } from './action-evidence.ts';
import { pageAdvisories, pageOwner, pageRow } from './action-report.ts';
import { reads } from './read-registry.ts';

// ECMA-376 Part 1: w:p (CT_P, §17.3.1.22), w:pageBreakBefore (CT_OnOff,
// §17.3.1.23), w:r (CT_R, §17.3.2.25), w:t (CT_Text, §17.3.3.31).
// The programmatic caret must not select a w:drawing (CT_Drawing,
// §17.3.3.9). None of these paragraphs contains one.
function fixture(size: number) {
  return docx(
    Array.from(
      { length: size },
      (_, i) =>
        '<w:p>' +
        (i && i % 8 === 0 ? '<w:pPr><w:pageBreakBefore/></w:pPr>' : '') +
        '<w:r><w:t>abcdefgh</w:t></w:r></w:p>'
    ).join('')
  );
}

type Watched = 'pages' | 'displayIds' | 'modelIds';

interface Budget {
  local?: number;
  /** For an action between the last two pages: reads of the page before the last one. */
  previous?: number;
  perOtherPage?: number;
  displayIds?: number;
  modelIds?: number;
}

/** The lines in core on the stack, nearest to the read first. */
const coreFrames = (trace: Error) =>
  trace.stack?.match(/packages\/core\/src\/[\w./-]+\.ts:\d+/g) ?? [];

/**
 * Group reads by call path, and count each group. Several features can share one reader, so the
 * line of the read alone does not show who asked for it. List the outer callers that every path
 * has one time, because one of them can be the new caller.
 */
function callPaths(traces: readonly Error[]) {
  const groups = new Map<string, { frames: string[]; count: number }>();
  for (const trace of traces) {
    const frames = coreFrames(trace).map((frame) => frame.slice('packages/core/src/'.length));
    const group = groups.get(frames.join());
    if (group) group.count++;
    else groups.set(frames.join(), { frames, count: 1 });
  }
  const paths = [...groups.values()];
  const { frames: first } = paths[0]!;
  const isShared = (outer: number) =>
    paths.length > 1 &&
    paths.every(({ frames }) => frames.length > outer && frames.at(-outer) === first.at(-outer));
  let shared = 0;
  while (isShared(shared + 1)) shared++;
  // Name a file one time when it calls itself.
  const file = (frame?: string) => frame?.split(':')[0];
  const print = (frames: string[]) =>
    frames
      .map((frame, i) =>
        file(frame) === file(frames[i - 1]) ? frame.slice(file(frame)!.length) : frame
      )
      .join(' < ');
  const lines = paths.map(
    ({ frames, count }) =>
      `  ${count}x ${print(frames.slice(0, frames.length - shared)) || 'outside core'}`
  );
  if (shared) lines.push(`  Then, for every path: ${print(first.slice(-shared))}`);
  return lines;
}

// Keep identity for the layout and order caches. Instrument existing numeric
// slots on these generated arrays only. Restore them before editor disposal.
function monitor(pages: readonly unknown[], display: readonly string[], model: readonly string[]) {
  const last = pages.length - 1;
  const restore: (() => void)[] = [];
  let active: ((key: Watched, i: number) => void) | undefined;
  function watch(key: Watched, array: readonly unknown[]) {
    const descriptors = array.map((_, i) => Object.getOwnPropertyDescriptor(array, i)!);
    restore.push(() => descriptors.forEach((d, i) => Object.defineProperty(array, i, d)));
    descriptors.forEach((d, i) => {
      Object.defineProperty(array, i, {
        configurable: true,
        enumerable: d.enumerable,
        get() {
          active?.(key, i);
          return d.value;
        },
      });
    });
  }
  const close = () => restore.reverse().forEach((undo) => undo());
  try {
    watch('pages', pages);
    watch('displayIds', display);
    watch('modelIds', model);
  } catch (error) {
    close();
    throw error;
  }

  function measure<T>(label: string, budget: Budget, run: () => T) {
    const hits = Array<number>(pages.length).fill(0);
    const ids = { displayIds: 0, modelIds: 0 };
    // Keep the reads of each page and order up to the first one above its limit. When the existing
    // reads fit the limit, at least one of these reads is new. A limit of Infinity cannot fail, so
    // it keeps none. An Error formats its stack only on demand, so a check that passes formats the
    // reads of one page at most.
    const pageTraces = Array.from({ length: pages.length }, (): Error[] => []);
    const orderTraces = { displayIds: [] as Error[], modelIds: [] as Error[] };
    let problem = '';
    let listReads = () => '';
    let other = 0;
    let sampledPage: number | undefined;
    const owner = pageOwner(label) ?? 'editor.selection';
    // The start and target pages are local. `otherPageVisits` must not include them.
    const firstLocal = budget.previous === undefined ? last : last - 1;
    const pageLimit = (i: number) =>
      i === last ? budget.local : i < firstLocal ? budget.perOtherPage : budget.previous;
    const site = (trace: Error) => coreFrames(trace)[0] ?? label;
    active = (key, i) => {
      if (key === 'pages' && i < firstLocal) {
        other++;
        // A partial scan can start anywhere. Its first page supplies the callers.
        sampledPage ??= i;
      }
      const value = key === 'pages' ? (hits[i] = hits[i]! + 1) : ++ids[key];
      const limit = (key === 'pages' ? pageLimit(i) : budget[key]) ?? 0;
      const traces = key === 'pages' ? pageTraces[i]! : orderTraces[key];
      if (limit < Infinity && value <= limit + 1) traces.push(new Error());
      if (value <= limit || problem) return;
      const read =
        key === 'displayIds' ? 'layout.order' : key === 'modelIds' ? 'editor.order' : owner;
      const target = key === 'pages' ? 'page[' + i + ']' : key;
      const from = `${target} = ${value} (limit ${limit}) from ${site(traces.at(-1)!)}.`;
      // Many features read the start and target pages of a page key, so no owner fits every read.
      problem =
        key === 'pages' && budget.previous !== undefined
          ? from
          : `${read}.${from} See ${reads[read].owner}.`;
      // The read above the limit can belong to existing work, so list the callers of every read.
      // Later reads change the total, so make the list after the action.
      listReads = () =>
        `\nThe first ${traces.length} of ${key === 'pages' ? hits[i] : ids[key]} reads of ${target}, ` +
        `by call path in packages/core/src:\n${callPaths(traces).join('\n')}`;
    };
    const stackLimit = Error.stackTraceLimit;
    try {
      // The default limit can cut off the caller that the change added.
      Error.stackTraceLimit = 64;
      const result = run();
      if (problem)
        throw new Error(
          `Unexpected work during ${label} (${pages.length} pages). ${problem} ` +
            `Reproduce with BUN_JSC_useTailCalls=0 bun run check:reads -t 'keyboard read limits with ${pages.length} pages'. ` +
            `See bun run bench:reads --list.${listReads()}`
        );
      const sources =
        sampledPage === undefined ? [] : [...new Set(pageTraces[sampledPage]!.map(site))];
      return { result, hits, ids, other, sources };
    } finally {
      Error.stackTraceLimit = stackLimit;
      active = undefined;
    }
  }
  return { measure, close };
}

export function verifyPageReads(pageCount: number) {
  const size = pageCount * 8;
  const container = document.body.appendChild(document.createElement('div'));
  const editor = createDocxEditor({ container, document: fixture(size), fonts: [] });
  try {
    checkSelection(editor, container, pageCount, size);
    checkPageKeys(editor, container, pageCount);
  } finally {
    editor.destroy();
    container.remove();
  }
}

// Send the advisories to the console and return the text of each one. Only the
// 128-page run of check:reads shows them. Other runs mute the same calls, so
// every run can check which actions reach the console.
function publishAdvisories(rows: Parameters<typeof pageAdvisories>[0], pageCount: number) {
  const output = spyOn(console, 'warn');
  if (pageCount !== 128 || process.env.npm_lifecycle_event !== 'check:reads')
    output.mockImplementation(() => {});
  try {
    for (const advisory of pageAdvisories(rows, pageCount)) console.warn(advisory);
    return output.mock.calls.map(([advisory]) => String(advisory));
  } finally {
    output.mockRestore();
  }
}

type PageRows = NonNullable<ReturnType<typeof pageRow>>[];

// Add the rows to the work report and publish their advisories. `aboveTarget` comes from the
// measurements, so an action that is missing here means that a filter hides its page visits.
function reportRows(rows: PageRows, pageCount: number, aboveTarget: string[]) {
  const directory = process.env.ACTION_EVIDENCE_DIR;
  if (directory && process.env.ACTION_WORK === '1')
    appendFileSync(join(directory, 'work'), JSON.stringify(rows) + '\n');
  const shown = publishAdvisories(rows, pageCount).flatMap(
    (advisory) => advisory.match(/actual\/target: (.*?) · /)?.[1]?.split(', ') ?? []
  );
  expect(shown.sort()).toEqual(aboveTarget.sort());
}

function checkSelection(
  editor: ReturnType<typeof createDocxEditor>,
  container: HTMLElement,
  pageCount: number,
  size: number
) {
  const surface = editor.surface!;
  const layout = surface.layout();
  const order = documentOrder(layout);
  const model = storyParagraphOrder(surface.session, { kind: 'body' });
  const ids = [...order];
  const n = size - 2;
  const at = (row: number, offset: number) => ({ paragraphId: ids[n + row]!, offset });
  const caret = (offset: number) =>
    surface.setSelection({ anchor: at(0, offset), head: at(0, offset) });
  const range = (a: number, x: number, b = a, y = x) => ({
    anchor: { blockId: ids[n + a]!, offset: x },
    head: { blockId: ids[n + b]!, offset: y },
    scope: { kind: 'body' as const },
  });
  const pages = layout.pages;
  const watch = monitor(pages, order, model);
  const rows: PageRows = [];
  const earlierVisits: string[] = [];
  function action<T>(label: string, budget: Budget, fn: () => T) {
    const { result, other, sources } = watch.measure(label, budget, fn);
    // A replacement array would silently bypass its counter.
    expect(surface.layout()).toBe(layout);
    expect(layout.pages).toBe(pages);
    expect(documentOrder(layout)).toBe(order);
    expect(storyParagraphOrder(surface.session, { kind: 'body' })).toBe(model);
    const row = pageRow(label, size, other, sources);
    if (row) rows.push(row);
    // Record the measurement here, before any code selects or formats rows.
    // Page geometry must return a box for every page. Every other target is zero.
    if (other && label !== 'page geometry') earlierVisits.push(`${label} ${other}/0`);
    return result;
  }

  try {
    expect(pages).toHaveLength(pageCount);
    expect(ids).toHaveLength(size);
    expect([...model]).toEqual(ids);
    expect(model).not.toBe(order);
    const control = watch.measure(
      'control',
      { local: 1, perOtherPage: 1, displayIds: Infinity, modelIds: Infinity },
      () => [Array.from(pages), Array.from(order), Array.from(model)]
    );
    if (pageCount > 2) {
      const partial = watch.measure('partial scan', { perOtherPage: 1 }, () => pages[1]);
      expect(partial.sources).toHaveLength(1);
    }
    expect(control.hits).toEqual(Array<number>(pageCount).fill(1));
    expect(control.ids).toEqual({ displayIds: size, modelIds: size });
    expect(() => watch.measure('extra display walk', {}, () => order.indexOf(ids[n]!))).toThrow(
      /layout.order.displayIds = 1 .*document-order.ts.*bun run check:reads/
    );
    expect(() => watch.measure('extra model walk', {}, () => model.slice())).toThrow(
      /editor.order.modelIds = 1 .*surface-scope.ts.*bun run check:reads/
    );

    caret(1);
    const onePass = { local: 1, perOtherPage: 1 };
    const read = () => editor.getSelectionRange();
    expect(() =>
      watch.measure('page geometry', onePass, () => {
        editor.getPageGeometry();
        editor.getPageGeometry();
      })
    ).toThrow(/page\[0\] = 2 .*packages\/core\/src.*zoomFacadeMembers.*bun run check:reads/);
    expect(action('programmatic caret', { local: 1 }, read)).toEqual(range(0, 1));
    expect(action('repeated caret read', {}, read)).toEqual(range(0, 1));
    expect(action('total pages', {}, () => editor.getTotalPages())).toBe(pageCount);
    expect(action('current page', { local: 1 }, () => editor.getCurrentPage('caret'))).toBe(
      pageCount
    );
    expect(action('paragraph text', {}, () => editor.getParagraphText(ids[n]!))).toMatchObject({
      blockId: ids[n]!,
      text: 'abcdefgh',
      acceptedText: 'abcdefgh',
    });
    const pixels = ({ x, y, width, height }: (typeof pages)[number]['box']) => {
      const scale = 96 / 72;
      return { x: x * scale, y: y * scale, width: width * scale, height: height * scale };
    };
    expect(action('page geometry', onePass, () => editor.getPageGeometry())).toEqual(
      pages.map((p) => ({ index: p.index, box: pixels(p.box), contentBox: pixels(p.contentBox) }))
    );
    // A move between the last two pages must not count either one as another page.
    const local = watch.measure('move', { ...onePass, previous: 1 }, () => Array.from(pages));
    expect(local.other).toBe(pageCount - 2);
    expect(local.sources).toHaveLength(Math.min(1, pageCount - 2));
    // One line in core reads the last entry of the list that it gets. Two other functions in core
    // call it here, and the failure must tell them apart. The test supplies the lists, so less work
    // in an editor action cannot break this control.
    const lists: [string, readonly unknown[]][] = [
      [`page[${pageCount - 1}]`, pages],
      ['displayIds', order],
      ['modelIds', model],
    ];
    for (const [target, list] of lists) {
      const noStops = { stops: [], index: new Map() };
      const readLast = () => {
        moveToDocumentEdge(1, list as readonly string[], () => noStops);
        return noStops;
      };
      let failure = '';
      try {
        watch.measure('shared reader', { local: 1, displayIds: 1, modelIds: 1 }, () => {
          moveToDocumentEdge(1, ['paragraph'], readLast);
          moveVerticalCaret(at(0, 1), 1, null, [], 0, readLast);
        });
      } catch (error) {
        failure = String(error);
      }
      expect(failure).toContain(`${target} = 2 (limit 1) from packages/core/src/`);
      expect(failure).toContain(`The first 2 of 2 reads of ${target}, by call path`);
      const paths = failure.match(/^ {2}1x \S+\.ts:\d+ < .+$/gm) ?? [];
      expect(new Set(paths).size, failure).toBe(2);
      expect(new Set(paths.map((path) => path.split(' < ')[0])).size, failure).toBe(1);
    }
    editor.focus();
    const rect = action('caret rectangle', { local: 2 }, () => editor.getCaretRect());
    const painted = container.querySelector<HTMLElement>('[data-docx-caret]')!;
    expect(rect!.left).toBeCloseTo(parseFloat(painted.style.left), 5);
    expect(rect!.top).toBeCloseTo(parseFloat(painted.style.top), 5);
    expect(rect!.height).toBeCloseTo(parseFloat(painted.style.height), 5);
    expect(rect?.width).toBe(0);
    expect(rect!.height).toBeGreaterThan(0);
    expect(rect!.bottom).toBeCloseTo(rect!.top + rect!.height, 5);
    expect(rect!.x).toBe(rect!.left);
    expect(rect!.y).toBe(rect!.top);

    const root = container.querySelector('.docx-pages')!;
    const routes = new Set([
      'read:getSelectionRange',
      'read:getTotalPages',
      'read:getCurrentPage',
      'read:getParagraphText',
      'read:getPageGeometry',
      'read:getCaretRect',
    ]);
    function move(
      key: string,
      direction: string,
      shift: boolean,
      expected: ReturnType<typeof range>,
      budget: Budget
    ) {
      const label = (shift ? 'Shift ' : '') + key;
      const event = new KeyboardEvent('keydown', {
        key,
        bubbles: true,
        cancelable: true,
        shiftKey: shift,
      });
      expect(action(label, budget, () => root.dispatchEvent(event))).toBe(false);
      const position = ({ blockId, offset }: typeof expected.head) => ({
        paragraphId: blockId,
        offset,
      });
      expect(surface.state().selection).toMatchObject({
        anchor: position(expected.anchor),
        head: position(expected.head),
      });
      expect(action('range after ' + label, {}, read)).toEqual(expected);
      routes.add(
        'key:edit:' +
          (shift ? 'Shift+' : '') +
          key +
          ':navigate' +
          JSON.stringify([direction, shift])
      );
    }
    const vertical = { local: 17, displayIds: 2 };
    const extend = { local: 11 };
    const edge = { local: 17 };
    move('ArrowRight', 'right', false, range(0, 2), { local: 19 });
    move('ArrowLeft', 'left', true, range(0, 2, 0, 1), extend);
    move('ArrowDown', 'down', false, range(1, 1), { local: 28, perOtherPage: 4, displayIds: 2 });
    move('End', 'lineEnd', false, range(1, 8), { local: 14 });
    move('Home', 'lineStart', false, range(1, 0), { local: 14 });
    move('ArrowUp', 'up', false, range(0, 0), vertical);
    move('ArrowRight', 'right', true, range(0, 0, 0, 1), extend);
    move('ArrowRight', 'right', false, range(0, 1), { local: 12 });
    move('ArrowLeft', 'left', false, range(0, 0), { local: 10 });
    move('ArrowDown', 'down', true, range(0, 0, 1, 0), {
      local: 18,
      displayIds: 2,
    });
    move('End', 'lineEnd', true, range(0, 0, 1, 8), edge);
    move('Home', 'lineStart', true, range(0, 0, 1, 0), edge);
    move('ArrowUp', 'up', true, range(0, 0), vertical);

    const subscribe = () => {
      const seen: ReturnType<typeof read>[] = [];
      const stop = editor.on('selectionChange', () => {
        seen.push(read());
      });
      return { seen, stop };
    };
    const first = subscribe();
    // Formatting starts at the caret's page. The line read shows that no earlier page names the
    // paragraph.
    action('one selection listener', { local: 17 }, () => caret(2));
    expect(first.seen).toEqual([range(0, 2)]);
    const second = subscribe();
    action('two selection listeners', { local: 17 }, () => caret(3));
    expect(first.seen).toEqual([range(0, 2), range(0, 3)]);
    expect(second.seen).toEqual([range(0, 3)]);
    first.stop();
    second.stop();
    action('after removing listeners', { local: 10 }, () => caret(4));
    expect(surface.state().selection.head).toMatchObject(at(0, 4));
    expect(first.seen).toHaveLength(2);
    expect(second.seen).toHaveLength(1);

    reportRows(rows, pageCount, earlierVisits);
    checked('pages-' + pageCount, [...routes]);
  } finally {
    watch.close();
  }
}

// PageUp and PageDown move the caret by one page and keep its place on the page. The caret starts
// in the seventh paragraph of the last page. In a new layout, the first key to a page looks up each
// paragraph (w:p) of the target page whose lines are not known. In this fixture, each of these
// lookups needs a search of every page. The fixture stays below 32 lookups, so it does not cover the
// index of all pages. That work grows with the page count, so its limits record existing work and
// not a target. A repeated key must read no page except its start and its target.
function checkPageKeys(
  editor: ReturnType<typeof createDocxEditor>,
  container: HTMLElement,
  pageCount: number
) {
  const surface = editor.surface!;
  const { session } = surface;
  const root = container.querySelector('.docx-pages')!;
  const last = pageCount - 1;
  const text = session.bodyText();
  const warm = surface.layout();
  const ids = [...documentOrder(warm)];
  const caret = (page: number) => {
    const at = { paragraphId: ids[page * 8 + 6]!, offset: 4 };
    return { anchor: at, head: at };
  };
  // The earlier checks filled the line lookups of their layout, which hides the searches. An edit
  // and Undo publish a layout of the same pages without those lookups.
  surface.type('x');
  surface.flushPendingInput();
  expect(editor.exec({ type: 'undo' }).ok).toBe(true);
  surface.setSelection(caret(last));
  const layout = surface.layout();
  const { pages } = layout;
  expect(layout).not.toBe(warm);
  expect(pages).toHaveLength(pageCount);
  expect(session.bodyText()).toBe(text);
  const revision = session.revisionFor({ kind: 'body' });
  const order = documentOrder(layout);
  const model = storyParagraphOrder(session, { kind: 'body' });
  const routes = new Set<string>();
  const rows: PageRows = [];
  const aboveTarget: string[] = [];
  const watch = monitor(pages, order, model);
  const navigate = spyOn(surface, 'navigate');
  try {
    expect(surface.state().selection).toEqual(caret(last));
    for (const [key, target, budget] of [
      ['PageUp', last - 1, { local: 18, previous: 90, perOtherPage: 8 }],
      ['PageDown', last, { local: 89, previous: 17, perOtherPage: 7 }],
      ['PageUp', last - 1, { local: 1, previous: 82 }],
      ['PageDown', last, { local: 82, previous: 1 }],
    ] as const) {
      const label = (routes.size < 2 ? 'first ' : 'repeated ') + key;
      const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true });
      navigate.mockClear();
      const { hits, other, sources } = watch.measure(label, budget, () =>
        root.dispatchEvent(event)
      );
      expect(event.defaultPrevented, label).toBe(true);
      expect(surface.state().selection, label).toEqual(caret(target));
      expect(editor.getCurrentPage('caret'), label).toBe(target + 1);
      // A replacement layout, page list, or order would bypass its counter.
      expect(surface.layout()).toBe(layout);
      expect(layout.pages).toBe(pages);
      expect(documentOrder(layout)).toBe(order);
      expect(storyParagraphOrder(session, { kind: 'body' })).toBe(model);
      expect(session.revisionFor({ kind: 'body' }), label).toBe(revision);
      // Take the route from the call that the key made.
      expect(navigate, label).toHaveBeenCalledTimes(1);
      routes.add(`key:edit:${key}:navigate${JSON.stringify(navigate.mock.calls[0])}`);
      // Add the pages before the start and target pages again, apart from the counter in the row.
      const outside = hits.slice(0, -2).reduce((sum, count) => sum + count, 0);
      expect(other, label).toBe(outside);
      if (outside) aboveTarget.push(`${label} ${outside}/0`);
      const row = pageRow(label, pageCount * 8, other, sources);
      if (row) rows.push(row);
    }
    expect(session.bodyText()).toBe(text);
    reportRows(rows, pageCount, aboveTarget);
    checked('page-keys-' + pageCount, [...routes]);
  } finally {
    navigate.mockRestore();
    watch.close();
  }
}
