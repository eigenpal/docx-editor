// Whether a body paragraph is on a laid-out page, without finishing the layout to find out.
//
// After an edit, layout finishes the pages after the screen in short background tasks
// (`surface-deferred-layout.ts`), and an opening lays the document out in slices. Reading the
// whole layout during that time finishes every page in one task. A refresh update that locates
// its changes asked this for each change, so it laid out every page of a long document in the
// foreground. The block lists that layout paginates answer most paragraphs without that pass
// (`layout/paragraph-placement.ts`); only the rest read the laid-out pages.

import type { OoxmlPart } from '@docx-editor.dev/core/store';
import type { SemanticLayout } from '@docx-editor.dev/core/layout';
import {
  bodyParagraphPlacement,
  type ParagraphPlacementView,
} from '../layout/paragraph-placement.ts';
import type { FieldCodeView } from '../layout/field-code-reach.ts';
import { paragraphFragmentsOf } from '../layout/semantic-record-queries.ts';

export interface ParagraphPlacementHost {
  /** Whether a layout pass is queued, finishing in the background, or opening in slices. */
  layoutPending(): boolean;
  /** The part layout lays out: the body part after host projections. */
  layoutPart(): OoxmlPart;
  /** The view and style inputs the body is laid out with. */
  view(): ParagraphPlacementView;
  /** Run `read` in the field-result mode that layout runs in. */
  inLayoutScope<T>(read: () => T): T;
  /** The finished layout of the current revision. Finishes pending layout first. */
  layout(): SemanticLayout;
}

/** Ids of the paragraphs with a fragment on some page of `layout`, built once per layout. */
const placedIds = new WeakMap<SemanticLayout, ReadonlySet<string>>();

function laidOut(layout: SemanticLayout, paragraphId: string): boolean {
  let ids = placedIds.get(layout);
  if (!ids) {
    ids = new Set(
      layout.pages.flatMap((page) => paragraphFragmentsOf(page).map((p) => p.paragraphId))
    );
    placedIds.set(layout, ids);
  }
  return ids.has(paragraphId);
}

type Placement = (paragraphId: string) => boolean;
// Reuse the placement reader's live host. The public surface does not expose
// the projected part, the revision filter or the field-result mode.
const hosts = new WeakMap<Placement, ParagraphPlacementHost>();

export function fieldCodeViewOf(placed: Placement): FieldCodeView | undefined {
  const host = hosts.get(placed);
  if (!host) return undefined;
  return {
    part: host.layoutPart(),
    view: host.view(),
    inLayoutScope: (read) => host.inLayoutScope(read),
  };
}

/** Answers whether a body paragraph has a fragment on a laid-out page. */
export function createParagraphPlacement(
  host: ParagraphPlacementHost
): (paragraphId: string) => boolean {
  const placed: Placement = (paragraphId) => {
    if (
      host.layoutPending() &&
      host.inLayoutScope(() =>
        bodyParagraphPlacement(host.layoutPart(), paragraphId, host.view())
      ) === true
    )
      return true;
    return laidOut(host.layout(), paragraphId);
  };
  hosts.set(placed, host);
  return placed;
}
