import { expect, spyOn } from 'bun:test';
import { appendFileSync } from 'node:fs';
import { join } from 'node:path';
import { docx } from '../../packages/core/src/editor/__tests__/paginated-surface-fixtures.ts';
import { createDocxEditor } from '../../packages/core/src/editor/docx-editor.ts';
import { storyParagraphOrder } from '../../packages/core/src/editor/surface-scope.ts';
import { documentOrder } from '../../packages/core/src/layout/document-order.ts';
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
  perOtherPage?: number;
  displayIds?: number;
  modelIds?: number;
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
    const sources = new Set<string>();
    let problem = '';
    let other = 0;
    let sampledPage: number | undefined;
    const owner = pageOwner(label) ?? 'editor.selection';
    function site() {
      return new Error().stack?.match(/packages\/core\/src\/[\w./-]+\.ts:\d+/)?.[0] ?? label;
    }
    active = (key, i) => {
      if (key === 'pages' && i !== last) {
        other++;
        // A partial scan can start anywhere. Sample one page to bound stack collection.
        sampledPage ??= i;
        if (i === sampledPage && hits[i]! < 6) sources.add(site());
      }
      const value = key === 'pages' ? (hits[i] = hits[i]! + 1) : ++ids[key];
      const limit =
        (key === 'pages' ? (i === last ? budget.local : budget.perOtherPage) : budget[key]) ?? 0;
      if (value <= limit || problem) return;
      const read =
        key === 'displayIds' ? 'layout.order' : key === 'modelIds' ? 'editor.order' : owner;
      const target = key === 'pages' ? 'page[' + i + ']' : key;
      problem = `${read}.${target} = ${value} (limit ${limit}) from ${site()}. See ${reads[read].owner}.`;
    };
    try {
      const result = run();
      if (problem)
        throw new Error(
          `Unexpected work during ${label} (${pages.length} pages). ${problem} ` +
            'Reproduce with bun run check:reads. See bun run bench:reads --list.'
        );
      return { result, hits, ids, other, sources: [...sources] };
    } finally {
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
  const rows: NonNullable<ReturnType<typeof pageRow>>[] = [];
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
      { local: 1, perOtherPage: 1, displayIds: size, modelIds: size },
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
    const extend = { local: 11, perOtherPage: 1 };
    const edge = { local: 17, perOtherPage: 1 };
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
      perOtherPage: 1,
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
    // The first move indexes paragraph formatting once. Later moves reuse that index.
    action('one selection listener', { local: 17, perOtherPage: 1 }, () => caret(2));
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

    const directory = process.env.ACTION_EVIDENCE_DIR;
    if (directory && process.env.ACTION_WORK === '1')
      appendFileSync(join(directory, 'work'), JSON.stringify(rows) + '\n');
    const shown = publishAdvisories(rows, pageCount).flatMap(
      (advisory) => advisory.match(/actual\/target: (.*?) · /)?.[1]?.split(', ') ?? []
    );
    // A missing action here means that a filter hides its page visits.
    expect(shown.sort()).toEqual(earlierVisits.sort());
    checked('pages-' + pageCount, [...routes]);
  } finally {
    watch.close();
  }
}
