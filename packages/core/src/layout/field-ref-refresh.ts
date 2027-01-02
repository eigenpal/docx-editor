// Save-time REF result refresh: plan the `refreshFieldResults` ops that make the saved
// bytes carry what the pages paint.
//
// Painted REF values are a layout projection; the file keeps the cached result runs, so
// an export after a renumbering edit is stale until fields are refreshed. The plans reuse
// the layout's own resolution (`resolveStoryRefFields` — grammar, bookmark index, number
// composition AND the per-field calibration verdict, all shared, so save and paint cannot
// drift) and pair it with the store's result locator, then keep only the fields whose
// plain-run cached text differs from the LIVE value. `liveValueOf` answers null for a field
// that failed calibration, so a field painting its cache keeps that cache on save too —
// rewriting it would export the very value the calibration gate exists to suppress. A fresh
// document plans NOTHING: the caller sees null (body) or no plans (notes), runs no
// transaction, bumps no revision, and the save is byte-identical to one without the refresh.
//
// Scope: the BODY story plus the footnote/endnote stories. Note plans carry the note kind
// so the caller can commit each one against its own notes-part scope — the store keeps one
// transaction lane per part, and a plan is pure reading (never `partFor`, which durably
// opens a notes store). The field INSTRUCTION is never modified, and any result the locator
// calls non-rewritable (revision markup, nested fields, locks, anything but plain runs)
// keeps its cache untouched.

import type { OoxmlElement, OoxmlPart } from '@docx-editor.dev/core/store';
import { fieldOnOffAttribute } from '../store/package/field-nodes.ts';
import { resolveNotesPart } from '../store/package/note-references.ts';
import { findNode } from '../store/package/ooxml-edit.ts';
import type { NoteKind } from '../store/package/note-nodes.ts';
import type { OoxmlPackage } from '../store/package/ooxml-package.ts';
import {
  fieldResultUpdateRefusal,
  MAX_FIELD_RESULT_TEXT_CHARS,
  MAX_FIELD_RESULT_UPDATES,
  type RefreshFieldResultsOp,
} from '../store/store/tree-op-field-results.ts';
import { locatePlainFields } from '../store/store/tree-op-field-locate.ts';
import { collectBodyFieldUpdates } from './field-body-update.ts';
import { noteRefNumberingForPart } from './field-noteref.ts';
import { bookmarkInOneParagraph } from './field-ref-bookmark-span.ts';
import {
  buildPageRefTargetIndex,
  formatPageNumber,
  formatPageRef,
  paintedPageRefKey,
  paintedPageRefVerdicts,
  pageRefCalibrationVerdict,
  pageRefHost,
  type PageRefHostRecord,
} from './field-page-furniture.ts';
import { paragraphStartPages } from './paragraph-start-page.ts';
import type { SemanticLayout } from './semantic-records.ts';
import {
  noteStoriesOfPart,
  parseRefInstruction,
  refFieldComputedValue,
  resolveRefFieldsForUpdate,
  resolveStoryRefFieldsWithNoteNumbers,
  type PageRefFieldProjection,
  type RefFieldContext,
  type RefNoteParts,
} from './field-ref.ts';
import { needsManualReferenceScan, MAX_MANUAL_FIELD_RESULTS } from './field-reference-budget.ts';
import { pageRefFormat } from './field-ref-format.ts';
import { restoredPageRefResult } from './field-pageref-restore.ts';
import { refSpecModifiersOf } from './field-ref-parse.ts';
import { MAX_REF_TEXT_CHARS } from '../store/package/field-ref-text.ts';
import { walkStoryParagraphs, withResolvedListItems } from './list-resolve.ts';
import { numberingFlowBlocks } from './hidden-paragraph-mark.ts';
import type { NumberingIndex } from './numbering-index.ts';
import { DEFAULT_REVISION_DISPLAY_MODE } from './revision-projection.ts';
import type { RevisionDisplayMode } from './revision-projection.ts';
import { storyBlocks, textboxStoryBlocks } from './story-roots.ts';
import { textboxStoriesInPart } from '../store/package/textbox-stories.ts';
import type { StyleCascadeTable } from './style-cascade.ts';

export interface RefFieldRefreshOptions {
  /**
   * The package the part belongs to, for the note-part half of the resolution context —
   * the same context paint uses, so a body REF that targets a footnote bookmark computes
   * the same value both places. Absent narrows resolution to body-declared bookmarks.
   */
  readonly package?: OoxmlPackage;
  readonly styleCascade?: StyleCascadeTable;
  readonly numberingIndex?: NumberingIndex;
  /** The mode the surface painted under, so the saved values match the painted ones. */
  readonly displayMode?: RevisionDisplayMode;
  /**
   * The DISPLAYED page number of one paragraph in the current finalized layout, or null when
   * it is not placed. PAGEREF results ride the plan through this: the value is pagination's,
   * so only a caller holding the laid-out pages can answer, and a plan without it keeps every
   * PAGEREF result as loaded. Use pageRefPageNumbersFromLayout for explicit formats.
   * A custom string callback cannot supply the underlying number for these switches.
   */
  readonly pageRefPageNumberOf?: (targetParagraphId: string) => string | null;
}

/**
 * A {@link RefFieldRefreshOptions.pageRefPageNumberOf} source over one finalized layout.
 *
 * Builds the target → host-page index once, on first demand, and answers every field from
 * it — the same walk finalize substitution takes, so the saved number is the painted one.
 */
export function pageRefPageNumbersFromLayout(
  layout: SemanticLayout
): (targetParagraphId: string) => string | null {
  return lazyPageRefNumbers(() => layout);
}

// Preserve the public string lookup. A custom string alone cannot tell us the
// underlying number of a Roman or alphabetic section. Never guess from its text.
type PageLookup = (id: string) => string | null;
type HostLookup = (id: string) => PageRefHostRecord | undefined;
const hostLookups = new WeakMap<PageLookup, HostLookup>();

function pageNumbersFromHosts(lookup: HostLookup): PageLookup {
  const numbers = (id: string) => {
    const host = lookup(id);
    return host ? formatPageNumber(host.pageNumber, host.format) : null;
  };
  hostLookups.set(numbers, lookup);
  return numbers;
}

export function lazyPageRefNumbers(layout: () => SemanticLayout): PageLookup {
  let hosts: ReadonlyMap<string, PageRefHostRecord> | null | undefined;
  let starts: ReturnType<typeof paragraphStartPages> | undefined;
  return pageNumbersFromHosts((id) => {
    if (hosts === undefined) hosts = buildPageRefTargetIndex(layout().pages)?.hosts ?? null;
    const indexed = hosts?.get(id);
    if (indexed) return indexed;
    // A PAGEREF (ECMA-376 Part 1, 17.16.5.45) in a body text box (txbxContent,
    // CT_TxbxContent, Part 1, 20.4.2.38) has no body marker to index. Read the other starts once,
    // with the same leading-break and section rules as the painted references.
    const page = (starts ??= paragraphStartPages(layout().pages)).get(id);
    return page && pageRefHost(page);
  });
}

export const provisionalPageRefNumbers = pageNumbersFromHosts(() => ({ pageNumber: 1 }));

function pageResult(lookup: PageLookup, ref: PageRefFieldProjection): string | null {
  if (pageRefFormat(ref) === undefined) return lookup(ref.targetParagraphId);
  const host = hostLookups.get(lookup)?.(ref.targetParagraphId);
  return host ? formatPageRef(host, ref) : null;
}

/**
 * Whether the pages painted one PAGEREF field's computed number (true) or its cache (false),
 * or undefined when no page painted it. When it answers, it replaces the calibration verdict,
 * so the save carries exactly what the pages show.
 */
export type PageRefPaintedLive = (pageRef: PageRefFieldProjection) => boolean | undefined;

/** A {@link PageRefPaintedLive} source over one finalized layout; the walk runs on first demand. */
export function pageRefPaintedLiveFromLayout(layout: SemanticLayout): PageRefPaintedLive {
  let verdicts: ReadonlyMap<string, boolean> | undefined;
  return (pageRef) => {
    verdicts ??= paintedPageRefVerdicts(layout.pages);
    return verdicts.get(paintedPageRefKey(pageRef));
  };
}

/** One notes part's refresh, tagged with the story scope its transaction must target. */
export interface NoteRefFieldRefreshPlan {
  readonly noteKind: NoteKind;
  readonly op: RefreshFieldResultsOp;
}

interface RefRefreshResolution {
  readonly blocks: readonly OoxmlElement[];
  readonly notes: RefNoteParts | undefined;
  readonly context: RefFieldContext | null;
  readonly listItems: ReturnType<typeof withResolvedListItems>['listItems'];
  readonly noteNumbering: ReturnType<typeof noteRefNumberingForPart> | undefined;
}

/**
 * The shared resolution both planners read: body blocks, the note parts joined to the scan,
 * and ONE context. Every input is the memoized identity paint resolves through
 * (`storyBlocks`, `withResolvedListItems`, `resolveStoryRefFields`), so the body and note
 * plans of one save read the same context object and the same calibration verdicts.
 */
function resolveRefreshContext(
  part: OoxmlPart,
  options: RefFieldRefreshOptions
): RefRefreshResolution {
  const blocks = storyBlocks(part, options.displayMode ?? DEFAULT_REVISION_DISPLAY_MODE);
  const listItems = withResolvedListItems(
    { numberingIndex: options.numberingIndex, styleCascade: options.styleCascade },
    blocks
  ).listItems;
  const notes: RefNoteParts | undefined = options.package
    ? {
        footnotesPart: resolveNotesPart(options.package, 'footnote'),
        endnotesPart: resolveNotesPart(options.package, 'endnote'),
      }
    : undefined;
  // NOTEREF results ride the same plan: the numbering input rebuilds from the package the
  // way the surface builds its notes input, so a refreshed result carries the painted value.
  const noteNumbering = options.package
    ? noteRefNumberingForPart(options.package, part, blocks)
    : undefined;
  const context = resolveStoryRefFieldsWithNoteNumbers(
    blocks,
    listItems,
    notes,
    noteNumbering,
    options.displayMode ?? DEFAULT_REVISION_DISPLAY_MODE
  );
  return { blocks, notes, context, listItems, noteNumbering };
}

/**
 * Collect the stale-but-calibrated fields of one story walk into `updates`, up to the op's
 * cap. Every skip is conservative and per-field: an unrecognized instruction or switch, a
 * missing bookmark, an unnumbered target under a number switch, a non-plain result, a
 * locked field and a field whose calibration verdict is "keeps the cache" all keep their
 * cached runs exactly as loaded.
 */
function collectStaleResultUpdates(
  owningPart: OoxmlPart,
  paragraphs: Iterable<OoxmlElement>,
  context: RefFieldContext,
  updates: { paragraphId: string; fieldNodeId: string; text: string }[],
  pageRefPageNumberOf?: (targetParagraphId: string) => string | null,
  pageRefPaintedLive?: PageRefPaintedLive,
  forced?: FieldUpdateSelection
): void {
  for (const paragraph of paragraphs) {
    if (forced?.overLimit || (!forced && updates.length >= MAX_FIELD_RESULT_UPDATES)) return;
    if (forced && !forced.paragraph(paragraph.id)) continue;
    // The context already scanned every paragraph; only the ones holding recognized REF
    // specs are worth the locate walk.
    if (context.tokenForParagraph(paragraph.id) === '') continue;
    // Validation rejects the WHOLE op for a bound or content-locked paragraph, so the plan
    // must exclude it here — one locked field must not starve every other stale field in
    // the part. The same predicate validation applies, asked against the owning RAW part.
    const locked = fieldResultUpdateRefusal(owningPart, paragraph.id) !== null;
    if (locked && !forced) continue;
    for (const located of locatePlainFields(paragraph, false, false, !!forced)) {
      if (forced?.overLimit || (!forced && updates.length >= MAX_FIELD_RESULT_UPDATES)) return;
      const spec = parseRefInstruction(located.instruction);
      if (spec === null) continue;
      if (forced) {
        if (!forced.field(paragraph.id, located.fieldNodeId)) continue;
        const value = forcedValue(context, located.fieldNodeId, spec, pageRefPageNumberOf, forced);
        forced.found += 1;
        if (forced.found > MAX_MANUAL_FIELD_RESULTS) {
          forced.overLimit = true;
          return;
        }
        if (locked) forced.locked += 1;
        else if (fieldLocked(owningPart, located.fieldNodeId)) forced.fieldLocked += 1;
        else if (
          value === null ||
          !located.rewritable ||
          value.length > MAX_FIELD_RESULT_TEXT_CHARS
        ) {
          forced.uncomputable += 1;
          if (value === null && forced.bookmarkWhole?.(spec.bookmark) === undefined)
            forced.missingBookmarks = (forced.missingBookmarks ?? 0) + 1;
        } else if (value !== located.cachedText && !value.includes('\r'))
          updates.push({
            paragraphId: paragraph.id,
            fieldNodeId: located.fieldNodeId,
            text: value,
          });
        continue;
      }
      if (!located.rewritable) continue;
      // The locator's field id IS the calibration anchor (begin fldChar / fldSimple node),
      // so this read returns exactly what the pages paint — or null for a field painting
      // its cache, which then saves as loaded. A PAGEREF answers through the deferred
      // projection instead: the caller supplies the target's displayed page number, and the
      // same sticky verdict paint's finalize took gates the rewrite.
      let value = context.liveValueOf(located.fieldNodeId, spec);
      if (value === null && pageRefPageNumberOf && context.pageRefProjectionOf) {
        const pageRef = context.pageRefProjectionOf(located.fieldNodeId, spec);
        if (pageRef) {
          const computed = pageResult(pageRefPageNumberOf, pageRef);
          if (
            computed !== null &&
            computed.length > 0 &&
            // The pages' own verdict first; without one, the calibration rule. NaN revision:
            // a save-time check can neither collide with nor revoke a layout pass's
            // provisional latch (NaN never equals any revision).
            (pageRefPaintedLive?.(pageRef) ??
              pageRefCalibrationVerdict(
                pageRef.calibration,
                pageRef.cached,
                computed,
                Number.NaN,
                restoredPageRefResult(pageRef)
              ))
          ) {
            value = computed;
          }
        }
      }
      if (value === null || value === located.cachedText) continue;
      // The op's own bounds, applied per field so one outlier cannot refuse the whole plan:
      // length-capped, and no carriage return (a rewrite writes tabs and line breaks only).
      if (value.length > MAX_FIELD_RESULT_TEXT_CHARS) continue;
      if (value.includes('\r')) continue;
      updates.push({ paragraphId: paragraph.id, fieldNodeId: located.fieldNodeId, text: value });
    }
  }
}

/**
 * Plan the refresh for one body part, or null when every supported REF result is already
 * fresh (the no-op save path — no transaction, no revision bump, no undo entry).
 */
export function planRefFieldResultRefresh(
  part: OoxmlPart,
  options: RefFieldRefreshOptions
): RefreshFieldResultsOp | null {
  return planRefFieldResultRefreshAsPainted(part, options, undefined);
}

/**
 * {@link planRefFieldResultRefresh} with the PAGEREF verdicts the pages painted. The editor's
 * save passes them, so a resolution that minted new calibration cells cannot disagree with
 * the pages.
 */
export function planRefFieldResultRefreshAsPainted(
  part: OoxmlPart,
  options: RefFieldRefreshOptions,
  pageRefPaintedLive: PageRefPaintedLive | undefined
): RefreshFieldResultsOp | null {
  const { blocks, context } = resolveRefreshContext(part, options);
  if (context === null) return null;
  const updates: { paragraphId: string; fieldNodeId: string; text: string }[] = [];
  // PAGEREF refresh is BODY-only on purpose: note-story PAGEREF fields paint their cache
  // (notes have no substitute pass), and a save must carry what the pages paint.
  collectStaleResultUpdates(
    part,
    walkStoryParagraphs(numberingFlowBlocks(blocks)),
    context,
    updates,
    options.pageRefPageNumberOf,
    pageRefPaintedLive
  );
  if (updates.length === 0) return null;
  return { op: 'refreshFieldResults', updates };
}

/**
 * Plan the refresh for the footnote and endnote parts, empty when every note result is
 * fresh — the same no-op contract as the body plan, per part: a part with no stale field
 * gets no plan, so its store is never opened and its bytes save exactly as loaded.
 *
 * `part` is the BODY part: the context resolves against body bookmarks and numbering, the
 * targets a citing note overwhelmingly names. The note stories walked here are the SAME
 * arrays the context scanned (`noteStoriesOfPart`), so a located field's anchor id reads
 * its own calibration verdict.
 */
export function planNoteRefFieldResultRefreshes(
  part: OoxmlPart,
  options: RefFieldRefreshOptions
): readonly NoteRefFieldRefreshPlan[] {
  const { notes, context } = resolveRefreshContext(part, options);
  if (context === null || notes === undefined) return [];
  const plans: NoteRefFieldRefreshPlan[] = [];
  const noteParts: readonly { noteKind: NoteKind; notesPart: OoxmlPart | null }[] = [
    { noteKind: 'footnote', notesPart: notes.footnotesPart },
    { noteKind: 'endnote', notesPart: notes.endnotesPart },
  ];
  for (const { noteKind, notesPart } of noteParts) {
    if (!notesPart) continue;
    const updates: { paragraphId: string; fieldNodeId: string; text: string }[] = [];
    for (const story of noteStoriesOfPart(
      notesPart,
      options.displayMode ?? DEFAULT_REVISION_DISPLAY_MODE
    )) {
      if (updates.length >= MAX_FIELD_RESULT_UPDATES) break;
      collectStaleResultUpdates(
        notesPart,
        walkStoryParagraphs(numberingFlowBlocks(story)),
        context,
        updates
      );
    }
    if (updates.length > 0) plans.push({ noteKind, op: { op: 'refreshFieldResults', updates } });
  }
  return plans;
}

/**
 * Which fields an explicit update covers, and what it found. `found` counts the supported
 * fields in scope; `uncomputable` counts the ones whose value the engine cannot compute.
 */
export interface FieldUpdateSelection {
  readonly date?: Date;
  overLimit?: boolean;
  paragraph(paragraphId: string): boolean;
  field(paragraphId: string, fieldNodeId: string): boolean;
  found: number;
  uncomputable: number;
  /** Fields in a locked or data-bound content control, or in protected content. */
  locked: number;
  /** Fields whose `w:fldLock` (ECMA-376 Part 1, §17.16.18, §17.16.19) forbids an update. */
  fieldLocked: number;
  /** Whether a bookmark starts and ends in one paragraph. Set by `planFieldUpdates`. */
  bookmarkWhole?: (name: string) => boolean | undefined;
  /** References for which no bookmarkStart (CT_Bookmark §17.13.6.2) was found. */
  missingBookmarks?: number;
}

/** Whether a field's begin `w:fldChar` or `w:fldSimple` carries `w:fldLock`. */
function fieldLocked(part: OoxmlPart, fieldNodeId: string): boolean {
  const anchor = findNode(part, fieldNodeId);
  return !!anchor && fieldOnOffAttribute(anchor, 'fldLock') === true;
}

/**
 * The value an explicit update writes: the computed value, also over a cache it did not
 * reproduce, for a plain REF (ECMA-376 Part 1, §17.16.5.51), a NOTEREF (§17.16.5.40), and a
 * PAGEREF (§17.16.5.45). A REF with a number switch (`\n`, `\r`, `\w`) writes only a value
 * that calibrated, because its composition is not proven for every numbering scheme.
 */
function forcedValue(
  context: RefFieldContext,
  fieldNodeId: string,
  spec: ReturnType<typeof parseRefInstruction> & object,
  pageRefPageNumberOf: ((targetParagraphId: string) => string | null) | undefined,
  selection: FieldUpdateSelection
): string | null {
  const live = context.liveValueOf(fieldNodeId, spec);
  if (live !== null) return live;
  const pageRef = context.pageRefProjectionOf?.(fieldNodeId, spec);
  if (pageRef) {
    const page = pageRefPageNumberOf ? pageResult(pageRefPageNumberOf, pageRef) : null;
    return page !== null && page.length > 0 ? page : null;
  }
  if (spec.numberSwitch !== null) return null;
  // A NOTEREF reads a note number. A REF reads the text of its bookmark's start paragraph,
  // which is the whole result only when the bookmark ends there and the text is not capped.
  const computed = refFieldComputedValue(context, fieldNodeId, spec);
  if (computed === null || refSpecModifiersOf(spec).noteRef) return computed;
  if (computed.length >= MAX_REF_TEXT_CHARS) return null;
  return selection.bookmarkWhole?.(spec.bookmark) ? computed : null;
}

/** An explicit update may require multiple bounded operations in one undo group. */
export interface FieldUpdatePlan {
  readonly body: readonly RefreshFieldResultsOp[];
  readonly notes: readonly NoteRefFieldRefreshPlan[];
}

/**
 * Plan an explicit update of the body SEQ fields and the REF, NOTEREF, and PAGEREF fields `selection` covers in the
 * body, note, and text-box stories. The text-box stories (`w:txbxContent`, `CT_TxbxContent`,
 * ECMA-376 Part 1, §20.4.2.38) of the body part write through the body op. PAGEREF fields in
 * notes keep their cache: notes have no page pass.
 */
export function planFieldUpdates(
  part: OoxmlPart,
  options: RefFieldRefreshOptions,
  selection: FieldUpdateSelection,
  layout?: SemanticLayout
): FieldUpdatePlan {
  const {
    blocks,
    notes,
    context: live,
    listItems,
    noteNumbering,
  } = resolveRefreshContext(part, options);
  const displayMode = options.displayMode ?? DEFAULT_REVISION_DISPLAY_MODE;
  const boxes = textboxUpdateStories(part, displayMode, selection);
  const context =
    live && needsManualReferenceScan(live)
      ? resolveRefFieldsForUpdate(
          blocks,
          listItems,
          notes,
          noteNumbering,
          displayMode,
          [],
          selection
        )
      : live;

  selection.bookmarkWhole = bookmarkInOneParagraph(function* () {
    yield* walkStoryParagraphs(numberingFlowBlocks(blocks));
    for (const notesPart of [notes?.footnotesPart, notes?.endnotesPart])
      if (notesPart)
        for (const story of noteStoriesOfPart(notesPart, displayMode))
          yield* walkStoryParagraphs(numberingFlowBlocks(story));
    for (const story of boxes) yield* walkStoryParagraphs(story);
  });
  const updates: { paragraphId: string; fieldNodeId: string; text: string }[] = [];
  if (context !== null)
    collectStaleResultUpdates(
      part,
      walkStoryParagraphs(numberingFlowBlocks(blocks)),
      context,
      updates,
      options.pageRefPageNumberOf,
      undefined,
      selection
    );
  collectBodyFieldUpdates(
    part,
    () => walkStoryParagraphs(numberingFlowBlocks(blocks)),
    selection,
    updates,
    options.styleCascade,
    options.pageRefPageNumberOf === provisionalPageRefNumbers ? 'probe' : layout,
    options.package,
    listItems,
    displayMode
  );
  // Paint gives text-box stories no context, so they paint their cache. An update resolves
  // them against a context of their own that also scans the body and the notes. Body and note
  // fields keep the paint context and its calibration verdicts.
  const boxContext =
    boxes.length === 0
      ? null
      : resolveRefFieldsForUpdate(
          blocks,
          listItems,
          notes,
          noteNumbering,
          displayMode,
          boxes,
          selection
        );
  if (boxContext !== null)
    for (const story of boxes)
      collectStaleResultUpdates(
        part,
        walkStoryParagraphs(story),
        boxContext,
        updates,
        options.pageRefPageNumberOf,
        undefined,
        selection
      );
  if (context === null) return { body: resultOps(updates), notes: [] };
  const noteGroups: NoteRefFieldRefreshPlan[] = [];
  for (const [noteKind, notesPart] of [
    ['footnote', notes?.footnotesPart],
    ['endnote', notes?.endnotesPart],
  ] as const) {
    if (!notesPart) continue;
    const noteUpdates: { paragraphId: string; fieldNodeId: string; text: string }[] = [];
    for (const story of noteStoriesOfPart(
      notesPart,
      options.displayMode ?? DEFAULT_REVISION_DISPLAY_MODE
    ))
      collectStaleResultUpdates(
        notesPart,
        walkStoryParagraphs(numberingFlowBlocks(story)),
        context,
        noteUpdates,
        undefined,
        undefined,
        selection
      );
    for (const op of resultOps(noteUpdates)) noteGroups.push({ noteKind, op });
  }
  return { body: resultOps(updates), notes: noteGroups };
}

function resultOps(updates: RefreshFieldResultsOp['updates']): RefreshFieldResultsOp[] {
  const ops: RefreshFieldResultsOp[] = [];
  for (let i = 0; i < updates.length; i += MAX_FIELD_RESULT_UPDATES) {
    ops.push({
      op: 'refreshFieldResults',
      updates: updates.slice(i, i + MAX_FIELD_RESULT_UPDATES),
    });
  }
  return ops;
}

/**
 * The blocks of each laid-out text-box story of `part` that holds a paragraph `selection`
 * covers. A story of a hidden group member, or of a group that paints a placeholder, is left
 * out: the user cannot reach it.
 */
function textboxUpdateStories(
  part: OoxmlPart,
  displayMode: RevisionDisplayMode,
  selection: FieldUpdateSelection
): readonly (readonly OoxmlElement[])[] {
  const stories: (readonly OoxmlElement[])[] = [];
  for (const box of textboxStoriesInPart(part)) {
    const blocks = textboxStoryBlocks(box.root, displayMode);
    if (walkStoryParagraphs(blocks).some((paragraph) => selection.paragraph(paragraph.id)))
      stories.push(blocks);
  }
  return stories;
}
