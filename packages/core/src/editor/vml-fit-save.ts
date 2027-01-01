// The bytes a save writes: the session's package, with each VML text box that fits its text
// (`v:textbox`, ECMA-376 Part 4, 19.1.2.22) set to the height the pages show it at.
// `store/package/vml-fit-height-export.ts` holds the package rule; this reads the layout.

import type { SemanticLayout } from '../layout/semantic-records.ts';
import { fullLayoutOf, type SurfacePageRead } from './surface-page-view.ts';
import { forEachSemanticDrawing } from '../layout/semantic-record-queries.ts';
import { writeOoxmlPackageSteps } from '../store/package/ooxml-package.ts';
import {
  withFittedVmlTextboxHeights,
  type LaidOutVmlTextboxHeight,
} from '../store/package/vml-fit-height-export.ts';
import type { PaginatedSurface } from './paginated-surface-contract.ts';
import { partOfNodeId } from './surface-scope.ts';

/**
 * Whether each surface's layout uses its final text measurement. A save while fonts still load
 * would write a height measured with fallback metrics, so the authored height stays until then.
 * A surface with no entry, such as one mounted with a host measurer, is final.
 */
const finalLayout = new WeakMap<PaginatedSurface, () => boolean>();

/** Report whether `surface`'s layout is measured with its final fonts (see {@link finalLayout}). */
export function registerFinalLayout(surface: PaginatedSurface, isFinal: () => boolean): void {
  finalLayout.set(surface, isFinal);
}

/** Each laid-out text box that took its text's height, with the part that holds it. */
function laidOutTextboxHeights(
  surface: PaginatedSurface,
  layout: SemanticLayout
): LaidOutVmlTextboxHeight[] {
  const heights: LaidOutVmlTextboxHeight[] = [];
  const seen = new Set<string>();
  forEachSemanticDrawing(layout, ({ drawing }) => {
    // `extentHeight` is set only when the box fitted its height to its text.
    const heightPt = drawing.textboxStory?.extentHeight;
    if (heightPt === undefined || seen.has(drawing.drawingNodeId)) return;
    seen.add(drawing.drawingNodeId);
    const part = partOfNodeId(surface.session, drawing.drawingNodeId);
    if (part) heights.push({ partName: part.name, pictId: drawing.drawingNodeId, heightPt });
  });
  return heights;
}

/**
 * {@link TreeDocxSessionView.saveSteps} with fitted VML text box heights. The live document
 * does not change. A document whose boxes already say their laid-out height saves through the
 * session's own writer, which reuses the bytes of an unchanged package. So does a save before
 * the layout is final: the authored heights stay.
 */
export function surfaceSaveSteps(
  surface: PaginatedSurface & SurfacePageRead
): Generator<void, Uint8Array> {
  const pkg = surface.session.currentPackage();
  if (!(finalLayout.get(surface)?.() ?? true)) return surface.session.saveSteps();
  // v:textbox (CT_Textbox, Part 4 §19.1.2.22) inside v:rect (CT_Rect, §19.1.2.16)
  // needs its printed height. Reflow the document for print only if it has fitted boxes.
  let heights = laidOutTextboxHeights(surface, fullLayoutOf(surface));
  if (heights.length > 0 && surface.printedPages) {
    heights = laidOutTextboxHeights(surface, surface.printedPages());
  }
  const fitted = withFittedVmlTextboxHeights(pkg, heights);
  return fitted === pkg ? surface.session.saveSteps() : writeOoxmlPackageSteps(fitted);
}

/** {@link surfaceSaveSteps}, run to the end. */
export function surfaceSave(surface: PaginatedSurface): Uint8Array {
  const steps = surfaceSaveSteps(surface);
  for (;;) {
    const next = steps.next();
    if (next.done) return next.value;
  }
}
