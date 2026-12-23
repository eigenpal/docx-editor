// A number per drawing provider, for memos that a published layout can keep.
//
// The provider reads each w:drawing (CT_Drawing, ECMA-376 Part 1 §17.3.3.9) through callbacks
// that reach the editor. A reader can keep a page list after the editor is destroyed. The wrap
// zone caches in `exclusion-layout-steps.ts` and `continued-page-zones.ts` compare this number,
// so these two caches do not hold the provider.

import type { InlineDrawingLayoutContext } from './drawing-layout.ts';

const ids = new WeakMap<InlineDrawingLayoutContext, number>();
let nextId = 1;

/** Never used again for another provider. 0 means no provider. */
export function drawingLayoutId(provider: InlineDrawingLayoutContext | undefined): number {
  if (!provider) return 0;
  let id = ids.get(provider);
  if (id === undefined) ids.set(provider, (id = nextId++));
  return id;
}
