// Count how often each caller reads the lines of one long paragraph after typed text.
// The probe owns the observer. Production has no recorder. README.md describes the scope.
import { expect, spyOn } from 'bun:test';
import {
  docx,
  paragraph,
  putCaret,
} from '../../packages/core/src/editor/__tests__/paginated-surface-fixtures.ts';
import {
  mountPaginatedSurface,
  type PaginatedSurface,
} from '../../packages/core/src/editor/paginated-surface.ts';
import * as lines from '../../packages/core/src/layout/paragraph-lines.ts';
import { checked, editorFrames } from './action-evidence.ts';
import { properTailCalls } from './action-selectors.ts';
import { reads } from './read-registry.ts';

/** One traversal: reads of successive lines by one caller. */
interface LineRun {
  /** The function that reads the lines, and where. */
  reader: string;
  readerAt: string;
  /** The first editor file above it, and where. */
  source: string;
  sourceAt: string;
  reads: number;
  /** The length of the list. */
  lines: number;
}

function site() {
  const limit = Error.stackTraceLimit;
  let stack = '';
  try {
    Error.stackTraceLimit = 24;
    stack = new Error().stack ?? '';
  } finally {
    Error.stackTraceLimit = limit;
  }
  const frames = [
    ...stack.matchAll(/at (?:(\S+) \()?[^\n]*?packages\/core\/src\/(([\w./-]+):\d+)/g),
  ].map(([, name, at, path]) => ({ name: name ?? 'anonymous', at: at!, path: path! }));
  const first = frames[0];
  const editor = frames.find((frame) => frame.path.startsWith('editor/'));
  return {
    reader: first?.name ?? 'unknown reader',
    readerAt: first?.at ?? 'unknown location',
    source: editor?.path ?? 'outside the editor',
    sourceAt: editor?.at ?? 'outside the editor',
  };
}

function observeLineReads(paragraphId: string) {
  let phase: LineRun[] = [];
  const read = lines.paragraphLinesFor;
  // Layout keys caches by the list, so return the same wrapper for the same list.
  const wrappers = new WeakMap<ReturnType<typeof read>, ReturnType<typeof read>>();
  const probe = spyOn(lines, 'paragraphLinesFor').mockImplementation((layout, id) => {
    const placed = read(layout, id);
    if (id !== paragraphId) return placed;
    const known = wrappers.get(placed);
    if (known) return known;
    let run: LineRun | undefined;
    let owner: LineRun[] | undefined;
    let next = 0;
    const wrapper = new Proxy(placed, {
      get(target, key, receiver) {
        const index = typeof key === 'string' && /^\d+$/.test(key) ? Number(key) : target.length;
        if (index < target.length) {
          // Take one stack for each traversal, not for each line. A list that a caller kept
          // from an earlier phase counts in the phase that reads it.
          if (!run || owner !== phase || index !== next) {
            run = { ...site(), reads: 0, lines: target.length };
            owner = phase;
            phase.push(run);
          }
          run.reads++;
          next = index + 1;
        }
        return Reflect.get(target, key, receiver);
      },
    });
    wrappers.set(placed, wrapper);
    return wrapper;
  });
  return {
    /** End the phase and return its reads. */
    take(): LineRun[] {
      const taken = phase;
      phase = [];
      return taken;
    },
    restore: () => probe.mockRestore(),
  };
}

interface Passes {
  /** Over the lines that the paragraph has before the edit. */
  before?: number;
  /** Over the lines that it has after the edit. */
  after?: number;
}
type Limits = Readonly<Record<string, Passes>>;

// The reads that each edit makes now, as complete passes over the line list. This records
// existing work, including repeated passes. It is not a target. Lower a limit in the change
// that removes the work. A pair of source and reader without an entry has a limit of zero.
//
// `caretAt` calls `placeCaret`, which reads all lines to collect their IDs. Then it reads from
// the first line up to the line with the caret, which is the last line here. One call therefore
// makes two passes.
// `surface-pages` calls it for both ends of the selection, although a caret has one position.
const TEXT_SOURCE = properTailCalls ? 'surface-pending-format-ops' : 'surface-range-edit';
const EACH_ACTION: Limits = {
  'editor/surface-pages.ts placeCaret': { before: 8, after: 4 },
  'editor/content-control-at-selection.ts placeCaret': { after: 4 },
  'editor/surface-caret.ts placeCaret': { after: 2 },
  // The caret follower reads through `storyCaretAt`.
  'editor/surface-story-geometry.ts placeCaret': { after: 2 },
  'editor/surface-range-edit.ts paragraphDeletedRanges': { before: 1 },
  // `textOf` returns its call directly. A proper tail call removes its frame.
  [`editor/${TEXT_SOURCE}.ts contiguousParagraphText`]: { before: 1 },
};
/** Later tasks and geometry requests have no work left to do in this fixture. */
const NOTHING: Limits = {};

interface Phase {
  /** The action and the phase, for messages. */
  name: string;
  before: number;
  after: number;
  runs: readonly LineRun[];
  limits: Limits;
}

/** Compare each pair of source and reader with its limit. */
function compareLineReads({ name, before, after, runs, limits }: Phase) {
  const found = new Map<string, LineRun[]>(Object.keys(limits).map((key) => [key, []]));
  for (const run of runs) {
    const key = run.source + ' ' + run.reader;
    const entry = found.get(key);
    if (entry) entry.push(run);
    else found.set(key, [run]);
  }
  const excess: string[] = [];
  const unused: string[] = [];
  for (const [key, entry] of found) {
    const passes = limits[key];
    const limit = (passes?.before ?? 0) * before + (passes?.after ?? 0) * after;
    const count = entry.reduce((sum, run) => sum + run.reads, 0);
    const summary = `${name} (${after} lines): ${key} read ${count} lines, limit ${limit}`;
    if (count < limit) {
      const old = entry.reduce((sum, run) => sum + (run.lines === before ? run.reads : 0), 0);
      // Lists of the same length do not show which one a caller read.
      const now =
        before === after
          ? `before + after: ${Math.ceil(count / after)}`
          : `before: ${Math.ceil(old / before)}, after: ${Math.ceil((count - old) / after)}`;
      unused.push(`[advisory] ${summary}. Current passes ${now}. Lower its limit in EACH_ACTION.`);
    }
    if (count <= limit) continue;
    const sites = new Map<string, number>();
    for (const run of entry) {
      const at = [...new Set([run.sourceAt, run.readerAt])].join(' -> ');
      sites.set(at, (sites.get(at) ?? 0) + run.reads);
    }
    const advice = passes
      ? 'Remove the repeated pass.'
      : limits === EACH_ACTION
        ? 'This reader is new. Reuse an answer that the action already has. If the read is ' +
          'necessary, add it to EACH_ACTION in scripts/bench/action-line-reads.ts and explain it.'
        : 'Nothing may read the lines in this phase. Do the work once, in the edit. ' +
          'If the read must be later, give this phase its own limit and explain it.';
    excess.push(
      `${summary}, at ${[...sites].map(([at, part]) => `${at} (${part})`).join(', ')}. ` +
        `${advice} Owner ${reads['layout.lines'].owner}. ` +
        `Run bun run check:reads -t 'line read limits'.`
    );
  }
  return { excess, unused };
}

/** Check the messages without an editor. */
export function checkLineReadMessages() {
  const run = (sourceAt: string, count: number, length = 10): LineRun => ({
    reader: 'caretAt',
    readerAt: 'layout/semantic-interaction.ts:1',
    source: sourceAt.slice(0, sourceAt.indexOf(':')),
    sourceAt,
    reads: count,
    lines: length,
  });
  const limits: Limits = { 'editor/listed.ts caretAt': { before: 1, after: 2 } };
  const key = { name: 'Key', before: 5, after: 10, limits };
  const compare = (...runs: LineRun[]) => compareLineReads({ ...key, runs });
  // The limit is one pass over 5 lines and two over 10. Calls from two places add up.
  const listed = [run('editor/listed.ts:7', 15), run('editor/listed.ts:9', 10)];
  expect(compare(...listed)).toEqual({ excess: [], unused: [] });
  expect(compare(...listed, run('editor/listed.ts:9', 1)).excess).toEqual([
    expect.stringMatching(
      /^Key \(10 lines\): editor\/listed\.ts caretAt read 26 lines, limit 25, at .*:7 -> .* \(15\), .*:9 -> .* \(11\)\. Remove the repeated pass\./
    ),
  ]);
  expect(compare(...listed, run('editor/other.ts:3', 1)).excess).toEqual([
    expect.stringContaining('editor/other.ts caretAt read 1 lines, limit 0'),
  ]);
  // A phase without work names the read and both ways to resolve it.
  expect(compareLineReads({ ...key, limits: NOTHING, runs: [listed[0]!] }).excess).toEqual([
    expect.stringMatching(
      /listed\.ts caretAt read 15 lines, limit 0, at .* Do the work once, in the edit\. If the read must be later, give this phase its own limit and explain it\./
    ),
  ]);
  // Less work than the limit is good news. It must not fail.
  const less = [run('editor/listed.ts:7', 5, 5), run('editor/listed.ts:9', 10)];
  const advisory = '[advisory] Key (10 lines): editor/listed.ts caretAt read 15 lines, limit ';
  expect(compare(...less)).toEqual({
    excess: [],
    unused: [advisory + '25. Current passes before: 1, after: 1. Lower its limit in EACH_ACTION.'],
  });
  expect(compareLineReads({ ...key, before: 10, runs: [listed[0]!] })).toEqual({
    excess: [],
    unused: [advisory + '30. Current passes before + after: 2. Lower its limit in EACH_ACTION.'],
  });
}

/** Find the lines in the published pages. This does not use the line index or `caretAt`. */
function paragraphLines(surface: PaginatedSurface, paragraphId: string) {
  return surface
    .layout()
    .pages.flatMap((page) =>
      page.fragments.flatMap((fragment) =>
        fragment.kind === 'paragraph' && fragment.paragraphId === paragraphId
          ? fragment.lines.map((line) => ({ line, page: page.index }))
          : []
      )
    );
}

/** The text, line, page, and position of the painted caret, from the DOM and the line records. */
function verifyTypedText(
  surface: PaginatedSurface,
  root: HTMLElement,
  text: string,
  offset: number
) {
  const paragraphId = surface.session.paragraphIds()[0]!;
  const position = { paragraphId, offset };
  expect(surface.session.bodyText()).toBe(text);
  expect(surface.state().selection).toEqual({ anchor: position, head: position });
  const placed = paragraphLines(surface, paragraphId);
  // The lines cover the text once, in order.
  expect(placed.map(({ line }) => line.range.start)).toEqual([
    0,
    ...placed.slice(0, -1).map(({ line }) => line.range.end),
  ]);
  expect(placed.at(-1)!.line.range.end).toBe(text.length);
  expect(placed.flatMap(({ line }) => line.spans.map((span) => span.text)).join('')).toBe(text);
  const hits = placed.filter(({ line }) => line.range.start <= offset && offset < line.range.end);
  expect(hits).toHaveLength(1);
  const { line, page } = hits[0]!;
  const span = line.spans.find(({ range }) => range.start <= offset && offset < range.end)!;
  // Each character has the same width in the test measurer.
  const share = (offset - span.range.start) / (span.range.end - span.range.start);
  const caret = root.querySelector<HTMLElement>('[data-docx-caret]')!;
  const box = root.querySelector(`[data-page-index="${page}"] > .docx-page-content`);
  expect(caret.parentElement).toBe(box as HTMLElement);
  expect(parseFloat(caret.style.left)).toBeCloseTo(span.box.x + span.box.width * share, 3);
  expect(parseFloat(caret.style.top)).toBeCloseTo(line.box.y, 3);
  expect(parseFloat(caret.style.height)).toBeGreaterThan(0);
  // The viewport can leave out other pages. The page with the caret shows all of its text.
  const onPage = placed.filter((entry) => entry.page === page);
  const painted = [...box!.querySelectorAll<HTMLElement>('[data-start]')].filter(
    (part) => part.dataset.paragraphId === paragraphId
  );
  expect(painted.map((part) => part.textContent).join('')).toBe(
    text.slice(onPage[0]!.line.range.start, onPage.at(-1)!.line.range.end)
  );
  const row = box!.querySelector<HTMLElement>(`[data-line-id="${line.id}"]`)!;
  expect(row.textContent).toBe(text.slice(line.range.start, line.range.end));
  const geometry = placed.map((entry) => [
    entry.page,
    entry.line.range.start,
    entry.line.range.end,
    entry.line.box,
    entry.line.baseline,
    entry.line.spans.map((part) => [part.text, part.range.start, part.range.end, part.box]),
  ]);
  return { placed, page, geometry };
}

/** Different words that end in a marker. Repeated words would share one measured width. */
function typedWords(count: number) {
  const words = Array.from({ length: count - 1 }, (_, index) =>
    index.toString(36).padStart(4, 'k')
  );
  return [...words, 'ALPHA'].join(' ');
}

/** Send text through the same handler as browser typing, then land it. */
function typeText(surface: PaginatedSurface, root: HTMLElement, data: string) {
  const event = new InputEvent('beforeinput', {
    bubbles: true,
    cancelable: true,
    inputType: 'insertText',
    data,
  });
  root.dispatchEvent(event);
  expect(event.defaultPrevented).toBe(true);
  surface.flushPendingInput();
}

/** Let the frame callbacks and the timers that are already due run, twice. */
async function laterTasks() {
  for (let turn = 0; turn < 2; turn++)
    await new Promise<void>((resolve) => requestAnimationFrame(() => setTimeout(resolve, 0)));
}

/** Mount in a scroll viewport one page tall, so that the editor knows which pages show. */
function open(bytes: Uint8Array) {
  const viewport = document.createElement('div');
  viewport.className = 'docx-editor__scroll-container';
  Object.defineProperty(viewport, 'clientHeight', { configurable: true, value: 1000 });
  const container = document.createElement('div');
  viewport.append(container);
  document.body.append(viewport);
  const opened = mountPaginatedSurface(container, bytes, { scale: 1 });
  if (!opened.ok) {
    viewport.remove();
    throw new Error(opened.reason);
  }
  const { surface } = opened;
  return {
    surface,
    root: container.querySelector<HTMLElement>('.docx-pages')!,
    close() {
      surface.destroy();
      viewport.remove();
    },
  };
}

// One w:p (CT_P, ECMA-376 Part 1 §17.3.1.22) holds one w:r (CT_R, §17.3.2.25) with one
// w:t (CT_Text, §17.3.3.31). Typed text extends that w:t across many lines and pages.
export async function checkLineReads(words: number) {
  const live = open(docx(paragraph('ending')));
  let probe: ReturnType<typeof observeLineReads> | undefined;
  let copy: ReturnType<typeof open> | undefined;
  try {
    const { surface, root } = live;
    surface.focus();
    putCaret(surface, 0);
    const paragraphId = surface.session.paragraphIds()[0]!;
    const inserted = typedWords(words);
    const text = inserted + 'qending';
    const caret = inserted.length + 1;
    const start = verifyTypedText(surface, root, 'ending', 0);
    const enqueue = surface.enqueueType;
    let frames: readonly string[] = [];
    const typed = spyOn(surface, 'enqueueType').mockImplementation((data) => {
      frames = editorFrames();
      enqueue(data);
    });
    const observer = (probe = observeLineReads(paragraphId));
    const phases: Phase[] = [];

    /** Type, wait, and verify. Each step has its own reads, so none can hide in another. */
    async function measure(action: string, data: string, before: number, offset: number) {
      typeText(surface, root, data);
      const edit = observer.take();
      await laterTasks();
      const later = observer.take();
      const result = verifyTypedText(surface, root, text.slice(0, offset) + 'ending', offset);
      const geometry = observer.take();
      const after = result.placed.length;
      // Placing the caret reads at least one line, however fast it becomes. No reads would
      // mean that the probe misses the editor.
      expect(
        edit.some((run) => run.lines === after),
        'The probe saw no edit reads of the new lines. Check the spy, or update this control.'
      ).toBe(true);
      const phase = (name: string, runs: LineRun[], limits: Limits) =>
        phases.push({ name: `${action}, ${name}`, before, after, runs, limits });
      phase('edit', edit, EACH_ACTION);
      phase('later tasks', later, NOTHING);
      phase('geometry request', geometry, NOTHING);
      return result;
    }

    const first = await measure(
      `Insert ${inserted.length} characters`,
      inserted,
      start.placed.length,
      inserted.length
    );
    typed.mockRestore();
    const next = await measure(
      `Next key after ${inserted.length} characters`,
      'q',
      first.placed.length,
      caret
    );
    // The small text stays on the first page. The large text ends on a later one.
    expect([start.page, first.page > 0, next.page > 0]).toEqual([0, words > 1000, words > 1000]);

    // The probe sees one complete pass over the published lines, from one stable list.
    const listed = lines.paragraphLinesFor(surface.layout(), paragraphId);
    expect(lines.paragraphLinesFor(surface.layout(), paragraphId)).toBe(listed);
    expect(listed.map((entry) => entry.line)).toEqual(next.placed.map((entry) => entry.line));
    expect(observer.take().map((run) => run.reads)).toEqual([next.placed.length]);

    observer.restore();
    probe = undefined;
    // A slow machine can record the next key as a separate typing step.
    let steps = 0;
    while (surface.session.bodyText() !== 'ending' && steps < 2) {
      surface.undo();
      steps++;
    }
    verifyTypedText(surface, root, 'ending', 0);
    for (let step = 0; step < steps; step++) surface.redo();
    expect(verifyTypedText(surface, root, text, caret).geometry).toEqual(next.geometry);

    // A new editor lays out the saved package without the earlier layout.
    copy = open(surface.save());
    copy.surface.focus();
    putCaret(copy.surface, caret);
    expect(verifyTypedText(copy.surface, copy.root, text, caret).geometry).toEqual(next.geometry);

    // Last, so that a failure here means extra work and not a wrong result.
    const results = phases.map(compareLineReads);
    for (const message of results.flatMap((result) => result.unused)) console.warn(message);
    expect(results.flatMap((result) => result.excess)).toEqual([]);
    checked('line-reads-' + words, ['handler:surface-input.ts:createBeforeInputHandler'], frames);
  } finally {
    probe?.restore();
    copy?.close();
    live.close();
    document.getSelection()?.removeAllRanges();
  }
}
