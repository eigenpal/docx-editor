// Independent faults for the selector recorder. Each case drives a fake hook
// host, so a recorder that passes everything cannot pass these tests.
import { afterEach, beforeEach, expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, existsSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { EditorSnapshot } from '../../packages/core/src/contracts/editor.ts';
import {
  properTailCalls,
  UNATTRIBUTED,
  selectorLimits,
  selectorSite,
  watchSelectors,
  type Selector,
} from './action-selectors.ts';

const snapshot = {} as EditorSnapshot;
const A = 'packages/react/src/editor/useA.ts';
const B = 'packages/react/src/editor/useB.ts';
const T = 'packages/react/test/controls.test.tsx';
let site = '';
let hook: object = {};
let directory: string;
const previous = process.env.ACTION_EVIDENCE_DIR;

beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), 'selector-faults-'));
  process.env.ACTION_EVIDENCE_DIR = directory;
});
afterEach(() => {
  rmSync(directory, { recursive: true, force: true });
  if (previous === undefined) delete process.env.ACTION_EVIDENCE_DIR;
  else process.env.ACTION_EVIDENCE_DIR = previous;
});

// A hook host whose useEditorState returns the selector it subscribed.
// `owner` names the hook instance, as React useRef or a Vue setup call does.
function setup(identify: boolean = true) {
  const host = { useEditorState: (select: Selector) => select as unknown };
  const recorder = watchSelectors('react', host, () => hook, identify ? () => site : undefined);
  const subscribe = (at: string, select: Selector, owner: object = {}) => {
    site = at;
    hook = owner;
    return host.useEditorState(select) as Selector;
  };
  return { host, recorder, subscribe };
}
const callers = () =>
  existsSync(join(directory, 'callers')) ? readFileSync(join(directory, 'callers'), 'utf8') : '';
const run = (select: Selector) => select(snapshot);
const limits = { 'src/editor/useA.ts': [1, 2], 'src/editor/useB.ts': [1] };

test('selector read limits pass exact instances and record evidence only at the end', () => {
  const { recorder, subscribe } = setup();
  const shared: Selector = () => 2;
  const first = subscribe(A + ':3', () => 1);
  // Two hook instances share one module-level selector: not a duplicate.
  const second = subscribe(A + ':9', shared);
  const third = subscribe(A + ':9', shared);
  const fourth = subscribe(B + ':4', () => 4);
  const tail = subscribe(T + ':20', () => 5);
  recorder.reset();
  [first, second, third, fourth, tail].forEach(run);
  recorder.verify('move', { ...limits, 'test/controls.test.tsx': [1] });
  expect(callers()).toBe('');
  recorder.reset();
  recorder.verify('unmounted move', selectorLimits([limits, 0]));
  recorder.record();
  // Only adapter source sites are caller evidence.
  expect(callers().trim().split('\n').sort()).toEqual([
    A + ':3:selector:useEditorState',
    A + ':9:selector:useEditorState',
    B + ':4:selector:useEditorState',
  ]);
  recorder.restore();
});

test('selector read limits fail on a second run of one hook instance', () => {
  const { recorder, subscribe } = setup();
  const select = subscribe(A + ':3', () => 1);
  recorder.reset();
  run(select);
  run(select);
  expect(() => recorder.verify('move', { 'src/editor/useA.ts': [1] })).toThrow(
    /duplicate selection read at .*useA\.ts:3: one hook instance ran its selector 2 times/
  );
  expect(() => recorder.record()).toThrow(/Do not record/);
  expect(callers()).toBe('');
  recorder.restore();
});

test('selector read limits fail on an unstable selector that hides a missing instance', () => {
  const { recorder, subscribe } = setup();
  const owner = {};
  // One instance renders twice with a new selector identity. The second
  // instance never subscribes. Two selector identities still ran.
  const before = subscribe(A + ':3', () => 1, owner);
  const after = subscribe(A + ':3', () => 1, owner);
  expect(after).not.toBe(before);
  recorder.reset();
  [before, after].forEach(run);
  let message = '';
  try {
    recorder.verify('move', { 'src/editor/useA.ts': [2] });
  } catch (error) {
    message = String(error);
  }
  expect(message).toMatch(/useA\.ts is missing selector work: hook instances \[1\].*limit \[2\]/);
  expect(message).toMatch(/unstable selector at .*useA\.ts:3: one hook instance ran 2 selector/);
  recorder.restore();
});

test('selector read limits fail on a missing site', () => {
  const { recorder, subscribe } = setup();
  const select = subscribe(A + ':3', () => 1);
  subscribe(A + ':5', () => 2);
  const other = subscribe(B + ':4', () => 3);
  recorder.reset();
  [select, other].forEach(run);
  expect(() => recorder.verify('move', limits)).toThrow(
    /useA\.ts is missing selector work: hook instances \[1\].*limit \[1,2\]\. A hook stopped subscribing/
  );
  recorder.restore();
});

test('selector read limits fail on an extra instance, an extra site, or an unlisted file', () => {
  const { recorder, subscribe } = setup();
  const one = subscribe(A + ':3', () => 1);
  const two = subscribe(A + ':3', () => 2);
  const other = subscribe(A + ':8', () => 3);
  const unlisted = subscribe(B + ':4', () => 4);
  const only = { 'src/editor/useA.ts': [1] };
  recorder.reset();
  [one, two].forEach(run);
  expect(() => recorder.verify('move', only)).toThrow(/instances \[2\] .*limit \[1\]\. Remove/);
  recorder.reset();
  [one, other].forEach(run);
  expect(() => recorder.verify('move', only)).toThrow(/instances \[1,1\] .*limit \[1\]\. Remove/);
  recorder.reset();
  [one, unlisted].forEach(run);
  expect(() => recorder.verify('move', only)).toThrow(/unlisted .*useB\.ts: .*useB\.ts:4/);
  recorder.restore();
});

test('selector read limits fail when an unmounted consumer still runs', () => {
  const { recorder, subscribe } = setup();
  const select = subscribe(A + ':3', () => 1);
  recorder.reset();
  run(select);
  expect(() => recorder.verify('unmounted move', selectorLimits([limits, 0]))).toThrow(
    /useA\.ts still runs after the controls unmount: .*Remove the subscription in the effect cleanup/
  );
  recorder.restore();
});

test('selector read limits check exact runs for a measured defect', () => {
  const { recorder, subscribe } = setup();
  const select = subscribe(A + ':3', () => 1);
  const only = { 'src/editor/useA.ts': [1] };
  const twice = { 'src/editor/useA.ts': [2] };
  for (const [count, pattern] of [
    [1, /ran its selector 1 times, limit 2\. Lower the limit/],
    [2, null],
    [3, /ran its selector 3 times, limit 2/],
  ] as const) {
    recorder.reset();
    for (let i = 0; i < count; i++) run(select);
    if (pattern) expect(() => recorder.verify('mode', only, twice)).toThrow(pattern);
    else recorder.verify('mode', only, twice);
  }
  recorder.reset();
  expect(() => recorder.verify('mode', {}, twice)).toThrow(/runs for unlisted .*useA\.ts/);
  recorder.restore();
});

test('selector read limits use the active tail call setting', () => {
  expect(properTailCalls).toBe(process.env.BUN_JSC_useTailCalls !== '0');
});

test('selector read limits attribute every selector site by default', () => {
  const root = '/checkout/';
  const stack = (...frames: string[]) =>
    ['Error', ...frames.map((frame) => `    at fn (${root}${frame}:7)`)].join('\n');
  expect(selectorSite('react', stack('scripts/bench/x.ts:1', A + ':3', T + ':9'))).toBe(A + ':3');
  // A tail call leaves the caller as the first adapter frame.
  expect(selectorSite('react', stack('packages/core/src/a.ts:1', T + ':9'))).toBe(T + ':9');
  expect(selectorSite('vue', stack(A + ':3'))).toBe(UNATTRIBUTED);
  expect(selectorSite('react', undefined)).toBe(UNATTRIBUTED);

  // This file is outside the adapter, so its direct calls are unattributed.
  const { host, recorder } = setup(false);
  const select = host.useEditorState(() => 1) as Selector;
  recorder.reset();
  run(select);
  expect(() => recorder.verify('move', {})).toThrow(
    /move: hook instances \[1\] at unattributed, limit \[\]\. A selector ran with no adapter frame/
  );
  recorder.restore();
});

test('selector read limits keep one wrapper per hook instance and selector', () => {
  const { host, recorder, subscribe } = setup();
  const select: Selector = () => 1;
  const owner = {};
  const wrapped = subscribe(A + ':3', select, owner);
  expect(wrapped).not.toBe(select);
  expect(subscribe(A + ':3', select, owner)).toBe(wrapped);
  expect(subscribe(A + ':3', select, {})).not.toBe(wrapped);
  expect(subscribe(A + ':3', () => 1, owner)).not.toBe(wrapped);
  recorder.restore();
  expect(host.useEditorState(select)).toBe(select);
});

test('selector read limits sum and scale limit tables', () => {
  expect(selectorLimits([limits, 2], [{ 'src/editor/useB.ts': [3] }, 1])).toEqual({
    'src/editor/useA.ts': [2, 4],
    'src/editor/useB.ts': [5],
  });
  expect(selectorLimits([limits, 0])).toEqual({
    'src/editor/useA.ts': [0, 0],
    'src/editor/useB.ts': [0],
  });
  expect(() => selectorLimits([limits, 1], [{ 'src/editor/useA.ts': [1] }, 1])).toThrow(
    /disagree on src\/editor\/useA\.ts/
  );
});
