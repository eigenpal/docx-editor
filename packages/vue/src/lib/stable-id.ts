// Vue 3.3 and 3.4 lack useId. A named import prevents the adapter from loading.
// Count per application so matching server and client trees produce the same ids.
// Vue 3.5 hosts can set a distinct app.config.idPrefix for each app on one page.

import { getCurrentInstance } from 'vue';

const appCounters = new WeakMap<object, number>();

/** Stable, hydration-safe id prefix for chrome controls. */
export function useStableDocxId(suffix: string): string {
  const instance = getCurrentInstance();
  if (!instance) {
    throw new Error('useStableDocxId must run during component setup');
  }
  const appContext = instance.appContext;
  const sequence = appCounters.get(appContext) ?? 0;
  appCounters.set(appContext, sequence + 1);
  // `idPrefix` is optional and absent before Vue 3.5; an unset prefix keeps the plain form.
  const prefix = (appContext.config as { idPrefix?: string }).idPrefix;
  return prefix ? `${prefix}-docx-${sequence}-${suffix}` : `docx-${sequence}-${suffix}`;
}
