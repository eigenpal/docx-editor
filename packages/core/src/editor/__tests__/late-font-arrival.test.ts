// Bookkeeping for faces that arrive after the first paint.
//
// - pending holds from the promise until the installation finishes, not until the download
// - a host promise that rejects, or a stalled one, ends the wait instead of holding it forever
// - a late installation keeps the full composition's first-wins choice
// - an answer already installed is recognized, so it lays nothing out twice

import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import type { FontSource } from '../../contracts/editor.ts';
import { sha256FontBytes } from '../../layout/index.ts';
import { MAX_DEFERRED_STEPS } from '../../layout/font-deferred.ts';
import type { FontConfigurationFragment } from '../font-composition.ts';
import { composeFontOrigins } from '../font-resolver.ts';
import {
  answerFontRequest,
  createLateFontArrival,
  EDIT_PAUSE_MS,
  lateFacesInstalled,
  lateFontOrigins,
  whenEditsPause,
  type LateFontBatch,
} from '../late-font-arrival.ts';

const tick = () => new Promise((resolve) => setTimeout(resolve, 0));
const toFace = (family: string) => ({ family, weight: 400, style: 'normal' as const });
/** A late answer that brings something: one substitution. */
const someFaces: FontConfigurationFragment = {
  substitutions: [{ from: toFace('Late'), to: toFace('Early') }],
};

function arrivalFor(waitMs?: number) {
  const delivered: LateFontBatch[] = [];
  const reported: unknown[] = [];
  let changes = 0;
  const arrival = createLateFontArrival({
    deliver: (_generation, delivery) => delivered.push(delivery),
    changed: () => changes++,
    report: (cause) => reported.push(cause),
    ...(waitMs !== undefined ? { waitMs } : {}),
  });
  return { arrival, delivered, reported, changes: () => changes };
}

test('pending holds until the delivered faces install', async () => {
  const { arrival, delivered, changes } = arrivalFor();
  arrival.track(Promise.resolve(someFaces), undefined, 1, () => true);
  await tick();
  expect(delivered).toHaveLength(1);
  // Downloaded but not installed: `resolving` must still read true.
  expect(arrival.pending()).toBe(true);
  // Settled just before the install, quietly: the install announces the change once.
  arrival.settle(delivered[0]);
  expect(arrival.pending()).toBe(false);
  expect(changes()).toBe(0);
});

test('a chain of deferred font batches stops at the export limit', async () => {
  const { arrival, delivered, reported } = arrivalFor();
  const batch = Promise.resolve(someFaces);
  arrival.track(batch, undefined, 1, () => true, MAX_DEFERRED_STEPS - 1);
  await tick();
  expect(delivered).toHaveLength(1);
  const last = delivered[0]!;
  arrival.settle(last);
  arrival.track(batch, undefined, 1, () => true, last[0]!.step);
  await tick();
  expect(delivered).toHaveLength(1);
  expect(arrival.pending()).toBe(false);
  expect(reported).toHaveLength(1);
  expect(reported[0]).toBeInstanceOf(RangeError);
});

test('a late answer that is not an object ends the wait without an error', async () => {
  const { arrival, delivered, reported, changes } = arrivalFor();
  arrival.track(Promise.resolve(true as never), undefined, 1, () => true);
  await tick();
  expect(delivered).toEqual([]);
  expect(reported).toEqual([]);
  expect(arrival.pending()).toBe(false);
  expect(changes()).toBe(1);
});

test('a rejected host promise ends the wait', async () => {
  const { arrival, changes } = arrivalFor();
  arrival.track(Promise.reject(new Error('host bug')), undefined, 1, () => true);
  expect(arrival.pending()).toBe(true);
  await tick();
  expect(arrival.pending()).toBe(false);
  expect(changes()).toBe(1);
});

test('faces for a load that moved on are never delivered', async () => {
  const { arrival, delivered } = arrivalFor();
  arrival.track(Promise.resolve(someFaces), undefined, 1, () => false);
  await tick();
  expect(delivered).toEqual([]);
  expect(arrival.pending()).toBe(false);
});

test('an arrival with nothing in it installs nothing', async () => {
  const { arrival, delivered } = arrivalFor();
  arrival.track(Promise.resolve({ sources: [], substitutions: [] }), undefined, 1, () => true);
  await tick();
  expect(delivered).toEqual([]);
  expect(arrival.pending()).toBe(false);
});

test("a raw resolver's late faces install with its immediate answer and settings", async () => {
  const { arrival, delivered } = arrivalFor();
  const installed = {
    defaultFont: { family: 'Early', sizeHalfPoints: 24 },
    substitutions: [{ from: toFace('Body'), to: toFace('Early') }],
  };
  arrival.track(Promise.resolve(someFaces), installed, 1, () => true);
  await tick();
  const full = delivered[0]![0]!.full as typeof installed;
  expect(full.defaultFont).toEqual(installed.defaultFont);
  expect(full.substitutions.map((entry) => entry.from.family)).toEqual(['Late', 'Body']);
});

test("a raw late answer's failures are reported", async () => {
  const { arrival, reported } = arrivalFor();
  const late = { sources: [], failures: ['offline'] } as FontConfigurationFragment;
  arrival.track(Promise.resolve(late), undefined, 1, () => true);
  await tick();
  expect(reported).toEqual(['offline']);
});

test('a stalled download stops holding the wait, and still installs if it lands', async () => {
  const { arrival, delivered } = arrivalFor(5);
  let release!: (value: FontConfigurationFragment) => void;
  arrival.track(new Promise((resolve) => (release = resolve)), undefined, 1, () => true);
  await new Promise((resolve) => setTimeout(resolve, 20));
  expect(arrival.pending()).toBe(false);
  release(someFaces);
  await tick();
  expect(delivered).toHaveLength(1);
});

test('a late installation keeps the first-wins choice of the full composition', async () => {
  const bytes = new Uint8Array(
    readFileSync(new URL('../../layout/__tests__/fixtures/fonts/DejaVuSans.ttf', import.meta.url))
  );
  const face = (family: string): FontSource => ({
    request: toFace(family),
    id: family,
    bytes,
    hash: sha256FontBytes(bytes),
    faceIndex: 0,
  });
  // The earlier origin answered SimSun late (SC); the later one answered it at once (JP).
  const installed: FontConfigurationFragment = {
    sources: [face('JP')],
    substitutions: [{ from: toFace('SimSun'), to: toFace('JP') }],
  };
  const full: FontConfigurationFragment = {
    sources: [face('SC'), face('JP')],
    substitutions: [{ from: toFace('SimSun'), to: toFace('SC') }],
  };
  const composed = await composeFontOrigins(lateFontOrigins(full, installed), {
    families: ['SimSun'],
    defaultFamily: 'Calibri',
  });
  expect(composed?.substitutions?.map((entry) => entry.to.family)).toEqual(['SC']);
});

test('a late installation does not report the immediate answer failures again', () => {
  const installed = { sources: [], failures: [new Error('reported once')] };
  const origins = lateFontOrigins(someFaces, installed as FontConfigurationFragment);
  expect(origins.some((origin) => 'failures' in origin)).toBe(false);
});

test('a late answer already installed is recognized, so it lays nothing out again', () => {
  expect(lateFacesInstalled(someFaces, someFaces)).toBe(true);
  expect(lateFacesInstalled(someFaces, { substitutions: [] })).toBe(false);
  expect(lateFacesInstalled(someFaces, undefined)).toBe(false);
});

test('a malformed late answer is reported and ends the wait', async () => {
  const { arrival, delivered, reported } = arrivalFor();
  const malformed = { sources: { length: 1 } } as unknown as FontConfigurationFragment;
  arrival.track(Promise.resolve(malformed), { sources: [] }, 1, () => true);
  await tick();
  expect(delivered).toEqual([]);
  expect(reported).toHaveLength(1);
  expect(arrival.pending()).toBe(false);
});

test('late faces wait for a pause in editing, so an install never interrupts typing', async () => {
  const delivered: LateFontBatch[] = [];
  let editedAt = performance.now();
  const arrival = createLateFontArrival({
    deliver: (_generation, delivery) => delivered.push(delivery),
    changed: () => {},
    report: () => {},
    editedAt: () => editedAt,
  });
  arrival.track(Promise.resolve(someFaces), undefined, 1, () => true);
  await tick();
  // An edit a moment ago: the faces wait.
  expect(delivered).toHaveLength(0);
  editedAt = performance.now() - EDIT_PAUSE_MS;
  await new Promise((resolve) => setTimeout(resolve, EDIT_PAUSE_MS + 50));
  expect(delivered).toHaveLength(1);
});

test('whenEditsPause resolves at once when nothing was edited', async () => {
  let resolved = false;
  void whenEditsPause(() => -Infinity).then(() => (resolved = true));
  await tick();
  expect(resolved).toBe(true);
});

test('late faces install after the longest wait, even while editing goes on', async () => {
  let resolved = false;
  // An edit "now", on every check: editing never pauses.
  void whenEditsPause(() => performance.now(), 1000, 50).then(() => (resolved = true));
  await new Promise((resolve) => setTimeout(resolve, 120));
  expect(resolved).toBe(true);
});

test('one typing pause releases one ordered batch and ignores stale or rejected downloads', async () => {
  const batches: LateFontBatch[] = [];
  let editing = true;
  let valid = true;
  const fonts = createLateFontArrival({
    deliver: (_generation, batch) => batches.push(batch),
    changed: () => {},
    report: () => {},
    editedAt: () => (editing ? performance.now() : -Infinity),
  });
  const put = (step: number, current = () => true) =>
    fonts.track(Promise.resolve(someFaces), undefined, 1, current, step);
  put(0);
  await tick();
  put(1, () => valid);
  put(2);
  fonts.track(Promise.reject(new Error('offline')), undefined, 1, () => true);
  await tick();
  expect(batches).toHaveLength(0);
  valid = false;
  editing = false;
  await new Promise((resolve) => setTimeout(resolve, EDIT_PAUSE_MS + 50));
  expect(batches.map((batch) => batch.map((item) => item.step))).toEqual([[1, 3]]);
  expect(fonts.pending()).toBe(true);
  fonts.settle(batches[0]);
  expect(fonts.pending()).toBe(false);
});

test('clearing the editor discards a pending batch before the next load', async () => {
  const generations: number[] = [];
  let editing = true;
  const fonts = createLateFontArrival({
    deliver: (generation, batch) => {
      generations.push(generation);
      fonts.settle(batch);
    },
    changed: () => {},
    report: () => {},
    editedAt: () => (editing ? performance.now() : -Infinity),
  });
  fonts.track(Promise.resolve(someFaces), undefined, 1, () => true);
  await tick();
  fonts.clear();
  editing = false;
  fonts.track(Promise.resolve(someFaces), undefined, 2, () => true);
  await new Promise((resolve) => setTimeout(resolve, EDIT_PAUSE_MS + 50));
  expect(generations).toEqual([2]);
  expect(fonts.pending()).toBe(false);
});

test('grouped font answers keep their precedence, failures, and independent deferred steps', async () => {
  const bytes = new Uint8Array(
    readFileSync(new URL('../../layout/__tests__/fixtures/fonts/DejaVuSans.ttf', import.meta.url))
  );
  const hash = sha256FontBytes(bytes);
  const face = (family: string): FontSource => ({
    request: toFace(family),
    id: family,
    bytes,
    hash,
    faceIndex: 0,
  });
  const route = (family: string) => ({ from: toFace('Body'), to: toFace(family) });
  const later = Promise.resolve({ sources: [face('Final')] });
  const first = { sources: [face('One')], substitutions: [route('One')], deferred: later };
  const second = { sources: [face('Two')], substitutions: [route('Two')], deferred: later };
  const batch = [first, first, { sources: [face('Bad')], maxFontBytes: 16 }, second].map(
    (full, index) => ({ full, step: index + 1, token: {} })
  );
  const continued: number[] = [];
  const failures: unknown[] = [];
  const result = await answerFontRequest(
    undefined,
    { sources: [face('Original')] },
    batch,
    { families: ['Body'], defaultFamily: 'Body' },
    ({ cause }) => failures.push(cause),
    (_later, _now, step) => continued.push(step),
    () => Promise.resolve()
  );
  expect(result?.sources?.map((source) => source.id)).toEqual(['Two', 'One', 'Original']);
  expect(result?.substitutions?.map((entry) => entry.to.family)).toEqual(['Two']);
  expect(continued).toEqual([1, 2, 4]);
  expect(failures).toHaveLength(1);
});

test('an aborted load stops the rest of a pending font batch', async () => {
  const controller = new AbortController();
  const steps: number[] = [];
  const answer = await answerFontRequest(
    undefined,
    someFaces,
    [1, 2].map((step) => ({
      full: { ...someFaces, deferred: Promise.resolve(someFaces) },
      step,
      token: {},
    })),
    { families: ['Body'], defaultFamily: 'Body', signal: controller.signal },
    () => {},
    (_later, _now, step) => {
      steps.push(step);
      controller.abort();
    },
    () => Promise.resolve()
  );
  expect(steps).toEqual([1]);
  expect(answer).toBeUndefined();
});

test('installed answers skip the loading state and follow each remaining deferred chain', async () => {
  const { arrival, delivered } = arrivalFor();
  const batch = [2, 6].map((step) => ({
    full: { ...someFaces, deferred: Promise.resolve(someFaces) },
    step,
    token: {},
  }));
  expect(arrival.skipInstalled(batch, undefined, 1, () => true)).toBe(false);
  expect(arrival.pending()).toBe(false);
  expect(arrival.skipInstalled(batch, someFaces, 1, () => true)).toBe(true);
  await tick();
  expect(delivered.flatMap((group) => group.map((item) => item.step))).toEqual([3, 7]);
  for (const group of delivered) arrival.settle(group);
  expect(arrival.pending()).toBe(false);
});
