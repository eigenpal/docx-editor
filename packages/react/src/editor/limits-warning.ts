// Development warning for a `limits` prop that changes after the editor exists.
//
// The editor reads `limits` when an instance is created: at mount, and for a new `document`
// value. The comparison is by value, not identity,
// so an inline object literal re-created on every render does not warn. A changed value is
// ignored, and this says so once, never in a production build.

import type { OoxmlPackageLimits } from '@docx-editor.dev/core/editor';
import { isDevelopment } from '../lib/is-development';

let printed = false;

/** The budgets of `limits` as one comparable string, in a fixed field order. */
function limitsKey(limits: OoxmlPackageLimits | undefined): string {
  if (!limits) return '';
  const { zip, xml } = limits;
  return [
    limits.maxXmlParts,
    limits.maxRelationships,
    zip?.maxEntries,
    zip?.maxTotalBytes,
    zip?.maxRatio,
    xml?.maxBytes,
    xml?.maxElements,
  ].join(',');
}

/** Warn once when `limits` differs in value from the limits the editor was created with. */
export function warnLimitsChanged(
  created: OoxmlPackageLimits | undefined,
  current: OoxmlPackageLimits | undefined
): void {
  if (limitsKey(created) === limitsKey(current) || printed || !isDevelopment()) return;
  printed = true;
  console.warn(
    '[docx-editor] limits changed after the editor was created, so the change is ignored. ' +
      'The editor reads limits when it creates an instance, for example for a new document.'
  );
}
