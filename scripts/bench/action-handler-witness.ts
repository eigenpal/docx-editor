import { expect } from 'bun:test';
import { readFileSync } from 'node:fs';
import { editorFrames } from './action-evidence.ts';
import { handlerAttribution } from './action-handler-frames.ts';
import handlers from './action-handlers.json';

export const editorSource = (name: string) =>
  readFileSync('packages/core/src/editor/' + name, 'utf8');

const attribution = handlerAttribution(handlers, editorSource);

/** Show the caller of a helper that reads a page or paragraph order. */
export function readHandler(frames: readonly string[]): string | undefined {
  for (const frame of frames) {
    if (attribution.witnessedHandlers([frame]).size) return frame.replace(/:\d+$/, '');
  }
  return undefined;
}

// Take an editorFrames() capture wherever a handler calls a captured method.
// A capture witnesses only its innermost registered handler: the first stack
// frame, from the top, that the coverage classifier matches to a handler. An
// outer handler that only calls an inner one gets no credit from the inner
// handler's captures. Each step must witness exactly its expected handlers: a
// missing or an extra handler fails. A route earns credit only through one
// frozen capture from a step that expected it. The context, such as the mode,
// starts each step label.
export function handlerWitness(context = '') {
  const { witnessedHandlers, witnessedRoutes } = attribution;
  // A returned callback and its registered factory share one frame. Both are innermost.
  const innermost = (frames: readonly string[]) => {
    for (const frame of frames) {
      const set = witnessedHandlers([frame]);
      if (set.size) return set;
    }
    return new Set<string>();
  };
  let pending: (readonly string[])[] = [];
  const proofs = new Map<string, readonly string[]>();
  const assigned = new Set<readonly string[]>();
  const restore: (() => void)[] = [];
  function capture<T extends object>(target: T, method: keyof T & string) {
    const own = Object.getOwnPropertyDescriptor(target, method);
    const original = target[method] as (...args: unknown[]) => unknown;
    Object.defineProperty(target, method, {
      configurable: true,
      writable: true,
      value(this: unknown, ...args: unknown[]) {
        pending.push(editorFrames());
        return original.apply(this, args);
      },
    });
    restore.push(() => {
      if (own) Object.defineProperty(target, method, own);
      else delete (target as Record<string, unknown>)[method];
    });
  }
  return {
    capture,
    expect(label: string, expected: readonly string[]) {
      const steps = pending;
      pending = [];
      const routes = steps.map(innermost);
      const seen = new Set(routes.flatMap((set) => [...set]));
      expect([...seen].sort(), (context ? context + ' ' : '') + label).toEqual(
        [...expected].sort()
      );
      for (const route of expected) {
        if (proofs.has(route)) continue;
        // One capture proves one route. A frame that two handlers share
        // cannot give credit to both.
        const index = routes.findIndex((set, i) => set.has(route) && !assigned.has(steps[i]!));
        if (index < 0) continue;
        assigned.add(steps[index]!);
        proofs.set(route, steps[index]!);
      }
    },
    // The frames for checked(). They come from a verified step, and the
    // coverage classifier must keep the route for them.
    proof(route: string) {
      const frames = proofs.get(route);
      if (!frames) throw new Error('No verified step has a separate capture for ' + route);
      proofs.delete(route);
      expect(witnessedRoutes([route], frames)).toEqual([route]);
      return frames;
    },
    // Every capture must belong to an asserted step.
    done() {
      expect(pending, (context ? context + ' ' : '') + 'unchecked handler steps').toEqual([]);
    },
    restore() {
      pending = [];
      restore
        .splice(0)
        .reverse()
        .forEach((undo) => undo());
    },
  };
}
