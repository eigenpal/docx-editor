/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/

import { getCurrentInstance } from 'vue';

const appCounters = new WeakMap<object, number>();

/** Stable, hydration-safe id for review chrome controls (Vue 3.3+). */
export function useReviewStableId(suffix: string): string {
  const instance = getCurrentInstance();
  if (!instance) {
    throw new Error('useReviewStableId must run during component setup');
  }
  const appContext = instance.appContext;
  const sequence = appCounters.get(appContext) ?? 0;
  appCounters.set(appContext, sequence + 1);
  // Vue 3.5 apps can use a distinct prefix for each editor host on the same page.
  const prefix = (appContext.config as { idPrefix?: string }).idPrefix;
  const id = `docx-review-${sequence}-${suffix}`;
  return prefix ? `${prefix}-${id}` : id;
}
