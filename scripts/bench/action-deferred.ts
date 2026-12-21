// Test builds supply this wrapper at the surface's existing layout boundary.
// Keep the initiating input on the pass, even when a later input calls finish().
import {
  createDeferredLayout,
  type DeferredLayout,
  type DeferredLayoutHost,
} from '../../packages/core/src/editor/surface-deferred-layout.ts';
import type { LayoutSteps } from '../../packages/core/src/layout/layout-steps.ts';
import type { SemanticLayout } from '../../packages/core/src/layout/semantic-records.ts';

type Outcome = 'pending' | 'synchronous' | 'published' | 'superseded' | 'cancelled' | 'stale';
interface Pass {
  sequence: number;
  start: number;
  beginMs: number;
  returnMs: number;
  endMs: number;
  preview: boolean;
  foregroundSteps: number;
  deferredSteps: number;
  outcome: Outcome;
}

export function layoutTrace(clock = () => performance.now(), limit = 16) {
  if (!Number.isSafeInteger(limit) || limit < 1) throw new Error('Invalid pass limit');
  let sequence = 0;
  let start = 0;
  const passes: Pass[] = [];
  let incomplete = false;
  let disposed = false;

  function input(timestamp: number) {
    if (disposed || !Number.isFinite(timestamp) || timestamp < start || timestamp > clock())
      throw new Error('Invalid layout input');
    start = timestamp;
    sequence++;
  }

  function observe(host: DeferredLayoutHost): DeferredLayout {
    // Each surface has at most one paused pass. A revision alone cannot
    // distinguish two passes over the same document, or two editors.
    let pending: { pass: Pass; revision: number } | undefined;
    const finished = new WeakMap<SemanticLayout, Pass>();
    function end(pass: Pass, outcome: Outcome) {
      if (disposed || incomplete) return;
      pass.endMs = clock() - pass.start;
      pass.outcome = outcome;
      if (pending?.pass === pass) pending = undefined;
    }
    const layout = createDeferredLayout({
      ...host,
      revision() {
        const revision = host.revision();
        // The engine compares revisions just before publishing a deferred result.
        if (pending && revision !== pending.revision) end(pending.pass, 'stale');
        return revision;
      },
      publish(result) {
        const pass = finished.get(result);
        if (!disposed && !incomplete && (pass || pending)) {
          if (!pass || pending?.pass !== pass || pending.revision !== host.revision())
            throw new Error('Unexpected deferred publication');
          finished.delete(result);
          end(pass, 'published');
        }
        host.publish(result);
      },
    });

    return {
      pending: layout.pending,
      finish: layout.finish,
      abandon() {
        const previous = pending;
        layout.abandon();
        // A non-restorable pass can publish while abandon() runs.
        if (previous && pending === previous) end(previous.pass, 'superseded');
      },
      cancel() {
        layout.cancel();
        if (pending) end(pending.pass, 'cancelled');
      },
      run(steps, revision, ...args) {
        if (passes.length >= limit && !disposed) incomplete = true;
        if (disposed || !sequence || incomplete) return layout.run(steps, revision, ...args);
        if (pending) throw new Error('Layout replaced without a terminal event');
        const pass: Pass = {
          sequence,
          start,
          beginMs: clock() - start,
          returnMs: 0,
          endMs: 0,
          preview: false,
          foregroundSteps: 0,
          deferredSteps: 0,
          outcome: 'pending',
        };
        passes.push(pass);
        function* count(): LayoutSteps<SemanticLayout> {
          for (;;) {
            if (!disposed && !incomplete) {
              if (pass.preview) pass.deferredSteps++;
              else pass.foregroundSteps++;
            }
            const next = steps.next();
            if (next.done) {
              if (pass.preview && !disposed && !incomplete) finished.set(next.value, pass);
              return next.value;
            }
            yield next.value;
          }
        }
        const result = layout.run(count(), revision, ...args);
        pass.returnMs = clock() - pass.start;
        if (layout.pending()) {
          pass.preview = true;
          pending = { pass, revision };
        } else end(pass, 'synchronous');
        return result;
      },
    };
  }

  function dispose() {
    disposed = true;
    passes.length = 0;
  }

  function finish() {
    try {
      if (
        disposed ||
        incomplete ||
        !passes.length ||
        passes.some(
          (pass) =>
            pass.outcome === 'pending' ||
            ![pass.beginMs, pass.returnMs, pass.endMs].every(Number.isFinite) ||
            pass.beginMs < 0 ||
            pass.returnMs < pass.beginMs ||
            pass.endMs < pass.returnMs
        )
      )
        throw new Error('Incomplete layout measurement');
      // Export only phase timings, counts, and approved labels.
      return passes.map((pass) => ({
        sequence: pass.sequence,
        beginMs: pass.beginMs,
        returnMs: pass.returnMs,
        endMs: pass.endMs,
        preview: pass.preview,
        foregroundSteps: pass.foregroundSteps,
        deferredSteps: pass.deferredSteps,
        outcome: pass.outcome,
      }));
    } finally {
      dispose();
    }
  }

  return { input, observe, finish, dispose };
}
