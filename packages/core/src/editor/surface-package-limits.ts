// The host's package-reader budgets per mounted surface.
//
// A document that replaces or refreshes the open one is read with the same budgets as the load
// that opened it, so a host limit applies to every read of host-supplied bytes, not only the
// first.

import type { OoxmlPackageLimits } from '../store/package/ooxml-package.ts';

const limitsBySurface = new WeakMap<object, OoxmlPackageLimits>();

/** Keep `limits` for `surface`. Absent, reads for the surface use the engine defaults. */
export function registerSurfacePackageLimits(
  surface: object,
  limits: OoxmlPackageLimits | undefined
): void {
  if (limits) limitsBySurface.set(surface, limits);
}

/** The budgets `surface` was opened with, or the engine defaults (`{}`). */
export function surfacePackageLimits(surface: object | null | undefined): OoxmlPackageLimits {
  return (surface && limitsBySurface.get(surface)) || {};
}
