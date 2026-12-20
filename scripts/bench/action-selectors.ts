// Wrap real adapter selectors in tests only. A registration alone cannot
// prove that the callback ran, or that unmount removed the subscription.
// Production code keeps its own useEditorState: the spy exists only while a
// test holds the recorder.
import { spyOn } from 'bun:test';
import { recordCaller } from './action-evidence.ts';
import type { EditorSnapshot } from '../../packages/core/src/contracts/editor.ts';

// JavaScriptCore runs a strict `return f()` as a proper tail call and drops
// the caller frame. Then a helper's own line never appears in a stack.
function tailFrame() {
  return new Error().stack ?? '';
}
function tailProbe() {
  return tailFrame();
}
export const properTailCalls = !tailProbe().includes('tailProbe');

export type Selector = (snapshot: EditorSnapshot) => unknown;
export type SelectorHost = { useEditorState: (selector: Selector, ...rest: never[]) => unknown };
export type Adapter = 'react' | 'vue';
/**
 * Hook instances that run their selector in one action, per call site in
 * source order, keyed by path under `packages/<adapter>/`.
 */
export type SelectorLimits = Readonly<Record<string, readonly number[]>>;
/** Return one stable object per hook instance: React `useRef`, a Vue setup call. */
export type HookInstance = () => object;
type Identify = (stack: string | undefined) => string;

// No adapter frame: the hook ended in a tail call from code outside the
// adapter, or a caller outside the adapter subscribed directly.
export const UNATTRIBUTED = 'unattributed';

// The first adapter frame, in source or in the adapter's tests. JavaScriptCore
// drops the frame of a hook that ends in `return useEditorState(...)`, so the
// site of such a hook is the line that calls it.
export function selectorSite(adapter: Adapter, stack: string | undefined) {
  const frames = stack?.match(/packages\/(?:react|vue)\/(?:src|test)\/[\w./-]+\.tsx?:\d+/g);
  return frames?.find((frame) => frame.startsWith('packages/' + adapter + '/')) ?? UNATTRIBUTED;
}

const sourceOf = (site: string) =>
  site === UNATTRIBUTED ? site : site.slice(0, site.lastIndexOf(':'));
const lineOf = (site: string) => Number(site.slice(site.lastIndexOf(':') + 1)) || 0;

export function traceSelectors(
  state: SelectorHost,
  identify: Identify,
  instance: HookInstance,
  observe: (site: string, hook: object, selector: Selector) => void
) {
  const original = state.useEditorState;
  // One wrapper per hook instance and selector. A stable selector keeps a
  // stable wrapper, so memoization and subscriptions behave as in production.
  // A selector that changes identity also changes its wrapper.
  const wrappers = new WeakMap<object, { select: Selector; wrapped: Selector }>();
  return spyOn(state, 'useEditorState').mockImplementation((select, ...rest) => {
    // Call the instance hook first and on every render, to keep hook order.
    const hook = instance();
    const site = identify(new Error().stack);
    let entry = wrappers.get(hook);
    if (entry?.select !== select) {
      entry = {
        select,
        wrapped: (snapshot) => {
          const value = select(snapshot);
          observe(site, hook, select);
          return value;
        },
      };
      wrappers.set(hook, entry);
    }
    return original(entry.wrapped, ...rest);
  });
}

// Sum limit tables. Scale each table by its number of mounted copies.
// Zero copies keep the sites, so a run there reads as a leak.
export function selectorLimits(
  ...parts: readonly (readonly [SelectorLimits, number])[]
): SelectorLimits {
  const total: Record<string, number[]> = {};
  for (const [limits, copies] of parts) {
    for (const [path, counts] of Object.entries(limits)) {
      const sum = (total[path] ??= counts.map(() => 0));
      if (sum.length !== counts.length) throw new Error('Limit tables disagree on ' + path);
      counts.forEach((count, index) => (sum[index]! += count * copies));
    }
  }
  return total;
}

type Run = { selectors: Set<Selector>; count: number };

export function watchSelectors(
  adapter: Adapter,
  state: SelectorHost,
  instance: HookInstance,
  identify: Identify = (stack) => selectorSite(adapter, stack)
) {
  const prefix = 'packages/' + adapter + '/';
  // Each hook instance at each site, with the selectors it ran.
  const calls = new Map<string, Map<object, Run>>();
  const verified = new Set<string>();
  let measuring = false;
  let failed = false;
  const hook = traceSelectors(state, identify, instance, (site, owner, select) => {
    if (!measuring) return;
    const runs = calls.get(site) ?? new Map<object, Run>();
    const run = runs.get(owner) ?? { selectors: new Set(), count: 0 };
    run.selectors.add(select);
    run.count++;
    runs.set(owner, run);
    calls.set(site, runs);
  });
  return {
    reset() {
      calls.clear();
      measuring = true;
    },
    // Compare every site exactly. A missing site, an extra site, a changed
    // instance count, a second run of one instance, and an instance whose
    // selector changed identity all fail. A site listed with zero instances
    // belongs to unmounted controls, so a run there is a leak.
    // `runs` lists sites whose instances run their selector more than once,
    // as exact runs per instance in source order. Use it only for a measured
    // defect, so that a fix or a regression changes the result.
    verify(action: string, limits: SelectorLimits, runs: SelectorLimits = {}) {
      measuring = false;
      const errors: string[] = [];
      const expected = new Map(
        Object.entries(limits).map(([key, counts]) => [prefix + key, counts])
      );
      const sources = new Set([...expected.keys(), ...[...calls.keys()].map(sourceOf)]);
      for (const path of sources) {
        const matches = [...calls]
          .filter(([site]) => sourceOf(site) === path)
          .sort(([a], [b]) => lineOf(a) - lineOf(b));
        // A table for unmounted controls lists its sites with zero instances.
        const listed = expected.get(path) ?? [];
        const want = listed.some(Boolean) ? listed : [];
        const got = matches.map(([, runs]) => runs.size);
        if (JSON.stringify(got) === JSON.stringify(want)) continue;
        const sites = matches.map(([site]) => site).join(', ') || 'none';
        const counts = `hook instances ${JSON.stringify(got)} at ${sites}, limit ${JSON.stringify(want)}`;
        if (path === UNATTRIBUTED)
          errors.push(
            `${action}: ${counts}. A selector ran with no adapter frame. Call the hook from a component in packages/${adapter}/, or keep a statement after the useEditorState call.`
          );
        else if (!expected.has(path))
          errors.push(
            `${action}: unlisted ${path}: ${counts}. Add the site to the limits if the controls must read there; otherwise remove the subscription. A hook that ends in a tail call reports the line that calls it.`
          );
        else if (listed.length && !want.length)
          errors.push(
            `${action}: ${path} still runs after the controls unmount: ${counts}. Remove the subscription in the effect cleanup or the scope dispose.`
          );
        else if (got.length < want.length || got.some((count, index) => count < want[index]!))
          errors.push(
            `${action}: ${path} is missing selector work: ${counts}. A hook stopped subscribing, or a hook now ends in a tail call and its caller reports the site.`
          );
        else errors.push(`${action}: ${path} ${counts}. Remove the extra subscription.`);
      }
      const allowed = new Map(Object.entries(runs).map(([key, counts]) => [prefix + key, counts]));
      for (const path of allowed.keys())
        if (!expected.has(path)) errors.push(`${action}: runs for unlisted ${path}`);
      for (const [path] of expected) {
        const sites = [...calls.keys()]
          .filter((site) => sourceOf(site) === path)
          .sort((a, b) => lineOf(a) - lineOf(b));
        const want = allowed.get(path);
        sites.forEach((site, index) => {
          const limit = want?.[index] ?? 1;
          for (const run of calls.get(site)!.values()) {
            if (run.selectors.size > 1)
              errors.push(
                `${action}: unstable selector at ${site}: one hook instance ran ${run.selectors.size} selector identities. Keep the selector stable across renders.`
              );
            else if (run.count !== limit)
              errors.push(
                run.count > limit
                  ? `${action}: duplicate selection read at ${site}: one hook instance ran its selector ${run.count} times, limit ${limit}. Run it once per snapshot; check memo inputs such as an inline isEqual.`
                  : `${action}: ${site} ran its selector ${run.count} times, limit ${limit}. Lower the limit for the fixed defect.`
              );
          }
        });
      }
      for (const [site, owners] of calls)
        if (!expected.has(sourceOf(site)))
          for (const run of owners.values())
            if (run.selectors.size > 1 || run.count > 1)
              errors.push(`${action}: ${site} ran ${run.count} times in one hook instance`);
      if (errors.length) {
        failed = true;
        const repeats = new Map<string, number>();
        for (const error of errors) repeats.set(error, (repeats.get(error) ?? 0) + 1);
        throw new Error(
          [...repeats]
            .map(([error, count]) => (count > 1 ? `${error} (${count} instances)` : error))
            .join('\n')
        );
      }
      for (const site of calls.keys()) if (site.startsWith(prefix + 'src/')) verified.add(site);
    },
    // Record caller evidence only after every step of the check passed.
    record() {
      if (failed) throw new Error('A selector check failed. Do not record its evidence.');
      for (const site of verified) recordCaller(site, 'selector:useEditorState');
    },
    restore: () => hook.mockRestore(),
  };
}
