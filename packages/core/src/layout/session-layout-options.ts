import { fixedMetricsOf } from './fixed-measurer.ts';
import { weakRefOf, type WeakRefOf } from '../store/package/weak-ref.ts';
import { createSessionBreakCache } from './layout-cache.ts';
import { createLayoutSession, type LayoutSession } from './layout-session.ts';
import type { SemanticLayoutOptions } from './semantic-layout-options.ts';
import type { TextMeasurer } from './text-measurer.ts';

const sessionCaches = new WeakMap<
  LayoutSession,
  {
    measurer: WeakRefOf<TextMeasurer>;
    metrics?: string;
    cache: NonNullable<SemanticLayoutOptions['cache']>;
  }
>();

/**
 * A standalone incremental caller can name its measurement producer without supplying
 * a break cache. Give that session the same bounded w:p and w:tbl reuse as a surface
 * (CT_P and CT_Tbl, ECMA-376 Part 1 §§17.3.1.22 and 17.4.37). The producer stays in
 * the key. A different measurer starts a new cache unless both are the same
 * deterministic fixed metrics, including when a headless client reparses a file.
 * A one-shot call or an explicit cache keeps the caller's retention policy.
 */
export function sessionLayoutOptions(options: SemanticLayoutOptions): SemanticLayoutOptions {
  const { session, measurer } = options;
  // The footnote search can lay out the same body several times in one call.
  if (!session && options.notes) return { ...options, session: createLayoutSession() };
  if (!session || options.cache || options.producer === undefined) return options;
  let owner = sessionCaches.get(session);
  const metrics = fixedMetricsOf(measurer);
  if (
    !owner ||
    owner.metrics !== metrics ||
    (metrics === undefined && owner.measurer.deref() !== measurer)
  ) {
    owner = {
      measurer: weakRefOf(measurer),
      metrics,
      cache: createSessionBreakCache('standalone'),
    };
    sessionCaches.set(session, owner);
  }
  return { ...options, cache: owner.cache };
}

/**
 * A measured pass can replace another session's checkpoints. Keep their
 * paragraph key scope together. A speculative pass given the caller's
 * explicit cache has no owner of its own and leaves the caller's in place.
 */
export function adoptSessionBreakCache(target: LayoutSession, source: LayoutSession): void {
  const owner = sessionCaches.get(source);
  if (owner) sessionCaches.set(target, owner);
}
