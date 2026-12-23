import { afterEach, expect, spyOn, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  docx,
  HEADING,
  CURRENT_TOC_CONTENT,
} from '../../packages/core/src/editor/__tests__/toc-refresh-fixtures.ts';
import { createDocxEditor } from '../../packages/core/src/editor/docx-editor.ts';
import { missingResults, runCases } from './action-coverage.ts';
import { checked, editorFrames, editorFrameLocations } from './action-evidence.ts';
import { handlerAttribution } from './action-handler-frames.ts';
import handlers from './action-handlers.json';

const editorSource = (name: string) =>
  readFileSync(join(import.meta.dir, '../../packages/core/src/editor', name), 'utf8');
const frame = (name: string, line: number) =>
  'packages/core/src/editor/' + name + ':' + line + ':3';
const previous = process.env.ACTION_EVIDENCE_DIR;
afterEach(() => {
  if (previous === undefined) delete process.env.ACTION_EVIDENCE_DIR;
  else process.env.ACTION_EVIDENCE_DIR = previous;
});

// Line numbers are the point of this fixture. Keep one declaration per line.
const gesture = [
  'function onDown(event) {', // 1
  '  helper(event);', // 2
  '  const onMove = () => {', // 3
  '    helper(event);', // 4
  '  };', // 5
  '  return onMove;', // 6
  '}', // 7
  'function onUp(event) {', // 8
  '  helper(event);', // 9
  '}', // 10
  'function helper(event) {', // 11
  '  return event;', // 12
  '}', // 13
].join('\n');
const registered = { 'gesture.ts': ['onDown', 'onMove', 'onUp'] };
const gestureSource = () => gesture;
const { witnessedHandlers, witnessedRoutes } = handlerAttribution(registered, gestureSource);

test('a handler route needs a frame from that handler, not from a neighbor or a helper', () => {
  const routes = ['handler:gesture.ts:onUp', 'command:undo'];
  // The handler name alone, a helper frame, or another file keep no handler route.
  expect(witnessedRoutes(routes, [])).toEqual(['command:undo']);
  expect(witnessedRoutes(routes, [frame('gesture.ts', 12)])).toEqual(['command:undo']);
  expect(witnessedRoutes(routes, [frame('other.ts', 9)])).toEqual(['command:undo']);
  // A frame from the pointer-down handler cannot lend evidence to pointer-up.
  expect(witnessedRoutes(routes, [frame('gesture.ts', 2)])).toEqual(['command:undo']);
  expect(witnessedRoutes(routes, [frame('gesture.ts', 9)])).toEqual(routes);
});

test('a nested handler frame witnesses only the innermost registered handler', () => {
  // onMove is declared inside onDown. A stored onMove can run after onDown returns.
  expect([...witnessedHandlers([frame('gesture.ts', 4)])]).toEqual(['handler:gesture.ts:onMove']);
  expect([...witnessedHandlers([frame('gesture.ts', 2)])]).toEqual(['handler:gesture.ts:onDown']);
  // An unregistered symbol keeps no route, even inside its own range.
  expect([
    ...handlerAttribution({ 'gesture.ts': ['onDown'] }, gestureSource).witnessedHandlers([
      frame('gesture.ts', 9),
    ]),
  ]).toEqual([]);
});

test('each check records only its own frames', () => {
  const directory = mkdtempSync(join(tmpdir(), 'action-evidence-'));
  try {
    process.env.ACTION_EVIDENCE_DIR = directory;
    const trace = editorFrames();
    expect(Object.isFrozen(trace)).toBe(true);
    checked('first', ['handler:gesture.ts:onUp'], trace);
    expect(() => checked('again', [], trace)).toThrow('fresh editorFrames()');
    expect(() => checked('invented', [], [frame('gesture.ts', 9)])).toThrow('fresh editorFrames()');
    checked('second', ['handler:gesture.ts:onUp']);
    const lines = readFileSync(join(directory, 'results'), 'utf8').trim().split('\n');
    expect(lines.map((line) => JSON.parse(line))).toEqual([
      { action: 'first', routes: ['handler:gesture.ts:onUp'], frames: [] },
      { action: 'second', routes: ['handler:gesture.ts:onUp'], frames: [] },
    ]);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

// A generated TOC (ECMA-376 Part 1 §17.16.5.68) without a link uses the row handler.
// One mounted editor receives a key and a modified click. Each records its own frames.
test('real key and click stacks witness their own handlers and nothing else', () => {
  const container = document.body.appendChild(document.createElement('div'));
  const bytes = docx(CURRENT_TOC_CONTENT.replace(' \\h ', ' ') + HEADING);
  const editor = createDocxEditor({ container, fonts: [], document: bytes });
  const surface = editor.surface!;
  const stacks: (readonly string[])[] = [];
  const record = () => {
    stacks.push(editorFrames());
  };
  const move = surface.navigate;
  const navigate = spyOn(surface, 'navigate').mockImplementation((...args) => {
    record();
    return move.apply(surface, args);
  });
  const jump = surface.navigation.goToPosition;
  const go = spyOn(surface.navigation, 'goToPosition').mockImplementation((...args) => {
    record();
    return jump.apply(surface.navigation, args);
  });
  try {
    editor.focus();
    const root = container.querySelector('.docx-pages')!;
    root.dispatchEvent(
      new KeyboardEvent('keydown', {
        key: 'ArrowRight',
        code: 'ArrowRight',
        bubbles: true,
        cancelable: true,
      })
    );
    expect(stacks).toHaveLength(1);
    const row = container.querySelector<HTMLElement>('[data-paragraph-id][data-docx-read-only]')!;
    surface.setSelection({
      anchor: { paragraphId: row.dataset.paragraphId!, offset: 0 },
      head: { paragraphId: row.dataset.paragraphId!, offset: 0 },
    });
    row.dispatchEvent(
      new MouseEvent('click', {
        button: 0,
        detail: 1,
        bubbles: true,
        cancelable: true,
        ctrlKey: true,
      })
    );
    expect(stacks).toHaveLength(2);
    const attribution = handlerAttribution(handlers, editorSource);
    const key = attribution.witnessedHandlers(stacks[0]!);
    const click = attribution.witnessedHandlers(stacks[1]!);
    expect([...key].sort()).toEqual([
      'handler:paginated-surface.ts:dispatchKeyDown',
      'handler:paginated-surface.ts:onKeyDown',
      'handler:surface-input.ts:createKeyDownHandler',
    ]);
    expect([...click]).toEqual(['handler:paginated-surface.ts:onTocRowClick']);
    // Mutation control: the click stack keeps the click route and drops
    // the key, IME, and pointer routes that the same check claims.
    const claimed = [
      'handler:paginated-surface.ts:onTocRowClick',
      'handler:surface-input.ts:createKeyDownHandler',
      'handler:paginated-surface.ts:onCompositionStart',
      'handler:surface-pointer.ts:onPointerDown',
    ];
    expect(attribution.witnessedRoutes(claimed, stacks[1]!)).toEqual([
      'handler:paginated-surface.ts:onTocRowClick',
    ]);
  } finally {
    go.mockRestore();
    navigate.mockRestore();
    editor.destroy();
    container.remove();
  }
});

test('two handlers on the same line cannot share evidence', () => {
  const oneLine = 'const onDown = () => down(); const onUp = () => up();';
  const check = handlerAttribution(registered, () => oneLine);
  const prefix = 'packages/core/src/editor/gesture.ts:1:';
  expect([...check.witnessedHandlers([prefix + (oneLine.indexOf('up()') + 1)])]).toEqual([
    'handler:gesture.ts:onUp',
  ]);
  expect([...check.witnessedHandlers([prefix + 0, prefix + 999, prefix + 30])]).toEqual([]);
});

test('the coverage runner filters local claims and identifies the missing frame', () => {
  const dir = mkdtempSync(join(tmpdir(), 'handler-run-'));
  const route = 'handler:paginated-surface.ts:onTocRowClick';
  const routes = [route, 'command:undo'];
  try {
    const source = editorSource('paginated-surface.ts');
    const click = source.indexOf('function onTocRowClick');
    expect(click).toBeGreaterThan(0);
    const line = source.slice(0, source.indexOf('if (', click)).split('\n').length;
    const rows = [
      { action: 'unseen', routes },
      { action: 'seen', routes, frames: [frame('paginated-surface.ts', line)] },
    ];
    const { results, claimed, missing } = runCases(
      dir,
      ['reads', 'format', 'typing', 'selection'],
      (name, output) => {
        const extra =
          name === 'typing'
            ? [
                {
                  action: 'typing',
                  routes: ['handler:surface-input.ts:createBeforeInputHandler', route],
                },
              ]
            : name === 'selection'
              ? [{ action: 'drag', routes: ['handler:surface-pointer.ts:onPointerMove', route] }]
              : [];
        writeFileSync(
          join(output, 'results'),
          [...rows, ...extra].map((row) => JSON.stringify(row)).join('\n')
        );
      }
    );
    for (const name of ['reads', 'format', 'selection', 'typing']) {
      expect([...results.get(name)!.get('unseen')!]).toEqual(['command:undo']);
      expect([...results.get(name)!.get('seen')!]).toEqual(routes);
      expect(missing).toContain(
        'No frame for ' +
          route +
          ' in ' +
          name +
          ' check unseen. Pass editorFrames() from a spy reached by this handler to checked().'
      );
    }
    expect(missing).toHaveLength(6);
    // The missing frame above already names this check. Report only the deleted one again.
    const item = { runner: 'reads', fixture: 'one', expected: 'one', limits: 'one', routes };
    const cases = { row: { ...item, checks: ['seen', 'unseen'] } };
    expect(missingResults(cases, results)).toEqual([
      'Missing result check: row ' + route + '. No evidence from unseen',
    ]);
    expect(missingResults(cases, claimed)).toEqual([]);
    expect(missingResults({ row: { ...item, checks: ['seen', 'deleted'] } }, claimed)).toEqual(
      routes.map((lost) => 'Missing result check: row ' + lost + '. No evidence from deleted')
    );
    expect([...results.get('typing')!.get('typing')!]).toEqual([
      'handler:surface-input.ts:createBeforeInputHandler',
    ]);
    expect([...results.get('selection')!.get('drag')!]).toEqual([
      'handler:surface-pointer.ts:onPointerMove',
    ]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('reject a frame from another checkout even when the file suffix matches', () => {
  const relative = frame('gesture.ts', 2);
  const local = join(import.meta.dir, '../..', relative);
  expect(
    editorFrameLocations(
      'at relative (' + relative + ')\nat x (/external/' + relative + ')\nat y (' + local + ')'
    )
  ).toEqual([relative]);
});

test('factory setup and reassigned bindings give no credit for returned handlers', () => {
  for (const [file, factory, binding] of [
    ['surface-before-input.ts', 'createSurfaceBeforeInput', 'onBeforeInput'],
    ['surface-input.ts', 'createKeyDownHandler', 'dispatchKeyDown'],
    ['surface-composition-page-break.ts', 'afterCompositionEnd', 'onCompositionEndThenBreak'],
  ] as const) {
    const read = (next: string) =>
      handlerAttribution(handlers, (name) =>
        name === file
          ? 'function ' + factory + '() {\n  setup();\n  return () => {\n  called();\n  };\n}'
          : 'const ' + binding + ' = ' + next + '();'
      );
    const route = 'handler:paginated-surface.ts:' + binding;
    expect(read(factory).witnessedRoutes([route], [frame(file, 2)])).toEqual([]);
    expect(read(factory).witnessedRoutes([route], [frame(file, 4)])).toEqual([route]);
    expect(read('other').witnessedRoutes([route], [frame(file, 4)])).toEqual([]);
  }
});

test('only a callback returned to a caller witnesses a factory', () => {
  const source = [
    'function createClipboardHandlers() {',
    '  setup();',
    '  const hidden = () => other();',
    '  const onCopy = () => {',
    '  copy();',
    '  };',
    '  return { onCopy };',
    '}',
  ].join('\n');
  const name = 'surface-input.ts';
  const read = handlerAttribution(handlers, () => source);
  const routes = ['handler:surface-input.ts:createClipboardHandlers'];
  expect(read.witnessedRoutes(routes, [frame(name, 2), frame(name, 3)])).toEqual([]);
  expect(read.witnessedRoutes(routes, [frame(name, 5)])).toEqual(routes);
});

test('two checks cannot report a result under the same name', () => {
  const dir = mkdtempSync(join(tmpdir(), 'handler-run-'));
  try {
    const row = JSON.stringify({ action: 'duplicate', routes: ['command:undo'] });
    const run = runCases(dir, ['reads'], (_, output) => {
      writeFileSync(join(output, 'results'), row + '\n' + row);
    });
    expect(run.missing).toEqual([
      'Duplicate result for reads check duplicate. Use a distinct check name.',
    ]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
