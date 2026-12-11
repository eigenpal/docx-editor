// The continuation notice footnote (`w:footnote w:type="continuationNotice"`, CT_FtnEdn with
// ST_FtnEdn; ECMA-376 Part 1, 17.11.10 and 17.18.33): the story a footnote area shows below
// its notes on a page where a note continues.
//
// Two rules decide whether an area takes the height of that story:
//
// - The settings list. A special footnote that `w:footnotePr/w:footnote` in settings.xml does
//   not name is not loaded (CT_FtnEdnSepRef; Part 1, 17.11.9), so it takes no room and paints
//   nothing, in every compatibility mode. Only the notice has this check here: the separator
//   and continuation separator stories (`findSeparatorNote`) do not read the list.
// - The compatibility mode. In the legacy modes every footnote area keeps the height of the
//   notice below its last note, whether a note continues or not (`noteAreaKeepsNoticeRoom`).
//   The notice paints in that room on a page where a note continues. From mode 15 on, only an
//   area with a continuing note takes the height.
//
// The height is the flow height of the whole story: every paragraph with its line height, its
// space before, and its space after. A paragraph at the end of the story that shows nothing
// and has a hidden mark (`w:vanish` in `w:pPr/w:rPr`; Part 1, 17.3.1.29 and 17.3.2.41) has
// no height (`withoutTrailingHiddenMarkParagraphs`), so a story of hidden marks alone is no
// notice.

import { noteIdOf } from '../store/package/note-nodes.ts';
import { hasCompatibilityRule } from './compatibility/compatibility-rules.ts';
import {
  findSpecialNote,
  layoutNoteCached,
  type LayoutNoteStoryOptions,
  type NoteLayoutFallbackReason,
  type NoteStoryLayout,
  type NoteStoryLayoutCache,
} from './note-layout.ts';
import type { NotePaginationFallbackReason, NotesLayoutInput } from './note-pagination.ts';
import { MIN_FOOTNOTE_BODY_BAND_PT } from './note-reserves.ts';
import type { NoteAreaRecord, NoteStoryRecord } from './semantic-records.ts';

/** The inputs that say whether a document has a continuation notice in use. */
export type ContinuationNoticeSource = Pick<
  NotesLayoutInput,
  'footnotesPart' | 'listedSpecialFootnoteIds'
>;

/**
 * The continuation notice in use, laid out at `width`, including the flow height of empty
 * paragraphs. Undefined when the document has none, when the settings list does not name it,
 * or when it is too tall to place.
 */
export function footnoteContinuationNotice(
  source: ContinuationNoticeSource,
  width: number,
  contentHeight: number,
  opts: LayoutNoteStoryOptions,
  cache?: NoteStoryLayoutCache,
  reasons?: { push(reason: NoteLayoutFallbackReason): unknown }
): NoteStoryLayout | undefined {
  const part = source.footnotesPart;
  if (!part) return undefined;
  const node = findSpecialNote(part, 'continuationNotice');
  const id = node ? noteIdOf(node) : null;
  if (id === null) return undefined;
  // A hand-built input without the list keeps the notice of the footnotes part.
  const listed = source.listedSpecialFootnoteIds;
  if (listed !== undefined && !listed.includes(id)) return undefined;
  const laid = layoutNoteCached(part, id, width, opts, cache);
  if (!laid || laid.flowHeight <= 0) return undefined;
  // An unplaceable notice must not consume every overflow sheet without note progress.
  if (laid.fallbackReason || laid.flowHeight >= contentHeight - MIN_FOOTNOTE_BODY_BAND_PT) {
    reasons?.push('note-continuation-notice-height-cap');
    return undefined;
  }
  return laid;
}

/** Whether every footnote area keeps the notice height, or only one with a continuing note. */
export function noteAreaKeepsNoticeRoom(compatibilityMode: number | undefined): boolean {
  return hasCompatibilityRule(compatibilityMode, 'noteAreaKeepsNoticeRoom');
}

/**
 * The height (points) that every footnote area of this document keeps below its notes: the
 * notice height in the legacy modes, zero from mode 15 on and without a notice in use.
 *
 * Reserve estimates outside the area builder add this to the separator height, so that they
 * price an area as the builder does.
 */
export function keptNoticeRoomPt(
  source: ContinuationNoticeSource & Pick<NotesLayoutInput, 'compatibilityMode'>,
  width: number,
  contentHeight: number,
  opts: LayoutNoteStoryOptions,
  cache?: NoteStoryLayoutCache
): number {
  if (!noteAreaKeepsNoticeRoom(source.compatibilityMode)) return 0;
  return footnoteContinuationNotice(source, width, contentHeight, opts, cache)?.flowHeight ?? 0;
}

/** The outcome of {@link buildWithContinuationNotice}. */
export interface NoticeBuild<Built> {
  /** The area built with the notice; undefined without a notice in use. */
  readonly built?: Built;
  /** The height of the notice in use; zero without one. */
  readonly noticeHeight: number;
  /** `built` places a note, or leaves no note waiting. */
  readonly progressed: boolean;
  /** The notice is too tall to place, or `built` made no progress. */
  readonly refused: boolean;
}

/**
 * Build a footnote area again with the notice height taken out of its budgets.
 *
 * The notice must not turn a progressing continuation into an empty drain page. An area that
 * places no note while a note still waits made no progress, and the caller decides whether
 * the build without the notice does better. Each refusal adds its reason to `reasons`; a
 * caller that reports a refusal later passes an array of its own.
 */
export function buildWithContinuationNotice<
  Built extends {
    readonly area: NoteAreaRecord | undefined;
    readonly nextCarry: ReadonlyMap<string, unknown>;
  },
>(
  source: ContinuationNoticeSource,
  width: number,
  contentHeight: number,
  opts: LayoutNoteStoryOptions,
  cache: NoteStoryLayoutCache | undefined,
  reasons: { push(reason: NoteLayoutFallbackReason): unknown; readonly length: number },
  build: (notice: NoteStoryLayout) => Built
): NoticeBuild<Built> {
  const reasonCount = reasons.length;
  const notice = footnoteContinuationNotice(source, width, contentHeight, opts, cache, reasons);
  if (!notice) {
    return { noticeHeight: 0, progressed: false, refused: reasons.length > reasonCount };
  }
  const built = build(notice);
  const noticeHeight = notice.flowHeight;
  if ((built.area?.notes.length ?? 0) > 0 || built.nextCarry.size === 0) {
    return { built, noticeHeight, progressed: true, refused: false };
  }
  reasons.push('note-continuation-notice-height-cap');
  return { built, noticeHeight, progressed: false, refused: true };
}

/** Deferred notes without a fragment on this page do not acquire a notice here. */
export function hasContinuingNote(
  notes: readonly NoteStoryRecord[],
  carry: ReadonlyMap<string, unknown>
): boolean {
  return notes.some((note) => carry.has(note.scopeId));
}

export function placeContinuationNotice(
  notice: NoteStoryLayout | undefined,
  x: number,
  y: number,
  width: number
): Pick<NoteAreaRecord, 'continuationNotice'> {
  return notice
    ? {
        continuationNotice: {
          kind: 'continuationNotice',
          box: { x, y, width, height: notice.flowHeight },
          fragments: notice.fragments,
          synthetic: false,
        },
      }
    : {};
}

/**
 * Report the reasons of an adopted build with the notice, and return that build.
 *
 * The build without the notice ran first when `reasons` grew past `reasonsAtEntry`, and the
 * two builds refuse the same notes for the same reasons. Each reason that build already
 * reported is skipped once, so a reason that holds twice on a page is still reported twice.
 */
export function adoptNoticeBuildReasons<Built>(
  built: Built,
  reasons: NotePaginationFallbackReason[],
  reasonsAtEntry: number,
  noticeBuildReasons: readonly NotePaginationFallbackReason[]
): Built {
  const reported = reasons.slice(reasonsAtEntry);
  for (const reason of noticeBuildReasons) {
    const at = reported.indexOf(reason);
    if (at >= 0) reported.splice(at, 1);
    else reasons.push(reason);
  }
  return built;
}

/**
 * Keep the separator refusal of a build with the notice that is not used.
 *
 * A cached separator reports `note-separator-height-cap` only when it is first laid out. When
 * that happens in the unused build, the build that replaces it reads the cache and would
 * report nothing.
 */
export function keepSeparatorReason(
  reasons: NotePaginationFallbackReason[],
  noticeBuildReasons: readonly NotePaginationFallbackReason[]
): void {
  if (noticeBuildReasons.includes('note-separator-height-cap')) {
    reasons.push('note-separator-height-cap');
  }
}
