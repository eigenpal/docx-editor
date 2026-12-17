import type { OoxmlPart } from '../store/package/ooxml-tree.ts';
import { pageRefLatched } from './field-pageref-calibration.ts';
import { cachedPageRefsOf, type RefFieldContext } from './field-ref.ts';
import { createLayoutSession, type LayoutSession } from './layout-session.ts';
import type { LayoutSteps } from './layout-steps.ts';
import { paragraphFragmentsOf } from './semantic-record-queries.ts';
import type { SemanticLayoutOptions } from './semantic-layout-options.ts';

type Layout = typeof import('./semantic-layout.ts').layoutSemanticDocumentSteps;

// A PAGEREF (ECMA-376 Part 1 §17.16.5.45, w:instrText, CT_Text, §17.16.23)
// follows edits only if its cached w:t (CT_Text, §17.3.3.31) agreed with
// the original pagination. An early edit can move a bookmark before the
// opening layout reaches it. Keep the original text, never its fonts.
interface OpeningSource {
  readonly part: OoxmlPart;
  readonly revision: number;
  readonly refs: NonNullable<ReturnType<typeof cachedPageRefsOf>>;
  needsCheck?: boolean;
}
const originals = new WeakMap<LayoutSession, OpeningSource>();

function needsOriginalPages(source: OpeningSource, session: LayoutSession): boolean {
  const targets = new Set<string>();
  for (const { projection } of source.refs.values()) {
    if (!projection.cached) continue;
    if (!pageRefLatched(projection.calibration)) return true;
    targets.add(projection.targetParagraphId);
  }
  // The next paragraph can still move a heading off the last partial page.
  const last = session.previous?.pages.at(-1);
  return !last || paragraphFragmentsOf(last).some((p) => targets.has(p.paragraphId));
}

export function forgetOpeningPageRefs(session: LayoutSession): void {
  originals.delete(session);
}

export function checkOpeningRefs(
  part: OoxmlPart,
  revision: number,
  options: SemanticLayoutOptions,
  fields: RefFieldContext | null,
  layout: Layout
): LayoutSteps<void> | undefined {
  const { session } = options;
  if (!session) return;
  const source = originals.get(session);
  if (!source) {
    if (options.bodyBlockLimit === undefined || !fields) return;
    const refs = cachedPageRefsOf(fields);
    if (refs) originals.set(session, { part, revision, refs });
    return;
  }
  if (revision === source.revision) return;
  // Decide once, before the first edited prefix can change the verdicts.
  source.needsCheck ??= needsOriginalPages(source, session);
  if (!source.needsCheck || options.bodyBlockLimit !== undefined) return;
  if (!fields || !cachedPageRefsOf(fields)) return;
  // Wait for the full pass: earlier slices have only requested the fonts
  // of their own blocks. An interrupted pass restarts with the active fonts.
  const original = layout(source.part, source.revision, {
    ...options,
    session: createLayoutSession(),
  });
  return checkOriginal(original);
}

function* checkOriginal(original: ReturnType<Layout>): LayoutSteps<void> {
  // Share the field verdicts but never publish the old pages to the host.
  while (!original.next().done) yield;
}
