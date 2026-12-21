// Update body fields and the saved results of REF, NOTEREF, PAGEREF, and SEQ
// (ECMA-376 Part 1, 17.16.5.51, 17.16.5.40, 17.16.5.45, and 17.16.5.56).
// Write runs and text (w:r CT_R, w:t CT_Text, Part 1, 17.3.2.25 and 17.3.3.31)
// after fldChar separate or inside fldSimple (CT_FldChar and CT_SimpleField,
// Part 1, 17.16.18 and 17.16.19). Parse only supported instrText (CT_Text, Part 1, 17.16.23).
//
// Paint already shows a computed value when it reproduces the saved one. A saved result that
// the computed value does not reproduce stays on the page until the user asks for an update:
// this module is that request. A REF with a number switch writes only a value that
// calibrated, because its composition is not proven for every numbering scheme.
//
// A document can ask for an update on open: `w:updateFields` in the settings part
// (`CT_OnOff`, §17.15.1.90), or `w:dirty` on a field (§17.16.18, §17.16.19). The editor never
// updates on its own; it reports the request, and the user decides.
//
// A table of contents (TOC field, §17.16.5.68) counts too: converters write the field with no
// result and mark it `w:dirty`, so the application builds it. A document update rebuilds every
// body table of contents through the refresh command, then writes the other fields, so a
// PAGEREF reads the pagination after the new rows. A TOC with `w:fldLock` keeps its rows.
//
// A selection or document update writes the body, notes, and body text boxes
// (`w:txbxContent`, `CT_TxbxContent`, §20.4.2.38). Text boxes paint the cached result.
// Header and footer text boxes keep their saved values.
//
// The header and footer parts (§11.3.9, §11.3.6) can serve many pages (`w:hdr` and `w:ftr`,
// `CT_HdrFtr`, §17.10.4, §17.10.3). Each page paints PAGE (§17.16.5.44), NUMPAGES
// (§17.16.5.42), and SECTIONPAGES (§17.16.5.55) from its layout. Updating one of these
// live fields keeps the caret on the clicked page and adds no undo step.
//
// An update that writes field results uses one surface commit. The selection stays
// where the user had it, the repaint writes that selection back into the pages, and undo
// returns it. The caret does not move into another story. It moves only from the rows of a
// table of contents that the update rebuilds, to the first new row.

import { paragraphIndexIn } from '../layout/document-order.ts';
import type { TreeApplyResult, TreeDocxSessionView } from '@docx-editor.dev/core/binding';
import type { SemanticLayout } from '@docx-editor.dev/core/layout';
import type { SelectionMark, StoryScope, TreeDocOp } from '@docx-editor.dev/core/store';
import {
  updateFieldsInParagraph as fieldsInParagraph,
  updateFieldsOfParagraph,
} from '../automation/fields.ts';
import { STYLE_INSTRUCTION } from '../layout/field-style-update.ts';
import { EXPRESSION_INSTRUCTION } from '../layout/field-expressions.ts';
import {
  pageRefPageNumbersFromLayout,
  planFieldUpdates,
  provisionalPageRefNumbers,
  type FieldUpdateSelection,
  type RefFieldRefreshOptions,
} from '../layout/field-ref-refresh.ts';
import { PROPERTY_INSTRUCTION } from '../layout/field-property-update.ts';
import { isBodyUpdateCode } from '../layout/field-body-update.ts';
import { parseRefInstruction } from '../layout/field-ref-parse.ts';
import { matchAllowlistedPageField } from '../layout/field-instruction.ts';
import { readWithoutDirtyFields } from '../store/package/ooxml-read-metadata.ts';
import { fieldOnOffAttribute } from '../store/package/field-nodes.ts';
import { storyParagraphs, storyRootsOf } from '../store/package/story-blocks.ts';
import { textboxStoriesInPart } from '../store/package/textbox-stories.ts';
import { readStoryPart, storyParagraphOrder } from './surface-scope.ts';
import { resolveNotesPart } from '../store/package/note-references.ts';
import { FIELD, paragraphContentFlags } from '../store/package/paragraph-content-flags.ts';
import { findNode, parentNodeOf } from '../store/package/ooxml-edit.ts';
import type { OoxmlNode, OoxmlPart } from '../store/package/ooxml-tree.ts';
import { readOnOffChild } from '../store/package/ooxml-shared.ts';
import { detectBodyTocs, inBodyToc, type DetectedToc } from '../store/package/toc-detect.ts';
import { resolveTocSources } from '../store/package/toc-sources.ts';
import { TOC_NOT_REFRESHABLE } from './surface-toc-commands.ts';

/** Which fields an update covers: the ones the selection touches, or every one. */
export type FieldUpdateScope = 'selection' | 'document';

/** Why an update would not run. */
export interface FieldUpdateRefusal {
  readonly code: 'notFound' | 'unsupported' | 'locked' | 'invalidArgs';
  readonly reason: string;
}

/** What chrome shows about field updates. */
export interface FieldUpdateState {
  /**
   * The selection touches a field with update actions, including a live page number.
   */
  readonly atSelection: boolean;
  /**
   * The document asks for a field update on open (also through a dirty table of contents),
   * and the user has not run one.
   */
  readonly requested: boolean;
}

export const NO_FIELD_AT_SELECTION = 'there is no field to update at the selection';
export const NO_FIELD_IN_DOCUMENT = 'the document has no field to update';
export const FIELD_NOT_COMPUTABLE = 'the editor cannot compute the result of this field';
const FIELD_BOOKMARK_MISSING = 'the editor cannot find the bookmark for this field';
export const FIELD_PROTECTED = 'the field is in protected content';
export const FIELD_LOCKED = 'the field is locked against updates';
export const FIELD_UPDATE_SUGGESTING =
  'fields cannot be updated while suggesting; turn off suggesting to update them';

/** Validate the `updateFields` command's arguments. */
/** Why `scope` is not a valid `updateFields` scope, or null. */
function invalidScope(scope: unknown): FieldUpdateRefusal | null {
  return scope === 'selection' || scope === 'document'
    ? null
    : { code: 'invalidArgs', reason: "updateFields scope must be 'selection' or 'document'" };
}

/** The field update operations of the paginated surface. */
export interface SurfaceFieldUpdateOps {
  /**
   * Update the fields of `scope` as one undo step. True when it changed the package, also when
   * a part was refused (`lastRejection` then gives the reason). False, with a refusal, when it
   * changed nothing.
   */
  updateFields(scope: FieldUpdateScope): boolean;
  /** Why `updateFields(scope)` would refuse, or null. Reads no layout. */
  fieldUpdateRefusal(scope: FieldUpdateScope): FieldUpdateRefusal | null;
  /** What chrome shows: whether the selection touches a field, and whether an update is asked. */
  fieldUpdateState(): FieldUpdateState;
}

export interface FieldUpdateDeps {
  readonly fieldDate: Date | undefined;
  readonly notice: { handled: boolean };
  readonly session: TreeDocxSessionView;
  /** Land typing that waits in the buffer, so the update reads the selection after it. */
  readonly flushPendingInput: () => void;
  readonly layout: () => SemanticLayout;
  readonly completeOpen: () => void;
  readonly refreshOptions: () => Omit<RefFieldRefreshOptions, 'pageRefPageNumberOf'>;
  readonly editingMode: () => 'edit' | 'suggest' | 'view';
  readonly storyScope: () => StoryScope;
  /** The selection in reading order. */
  readonly range: () => {
    readonly start: { readonly paragraphId: string; readonly offset: number };
    readonly end: { readonly paragraphId: string; readonly offset: number };
  };
  readonly writeRefusal: (ops: readonly TreeDocOp[]) => string | null;
  /** The selection before the update, as undo restores it. */
  readonly selectionMark: () => SelectionMark | null;
  readonly apply: (
    ops: readonly TreeDocOp[],
    scope: StoryScope,
    before: SelectionMark | null
  ) => TreeApplyResult;
  /**
   * Run the whole update as one surface commit: one undo step, the selection kept, and the
   * repaint writes the model selection into the pages instead of reading the stale one back.
   */
  readonly commit: (run: () => boolean) => boolean;
  readonly refuse: (reason: string) => void;
  /** The table of contents refresh: whether it can run for a TOC, and a full refresh. */
  readonly tocs?: {
    readonly canRefresh: (tocId: string) => boolean;
    readonly refresh: (tocId: string, before: SelectionMark | null) => boolean;
  };
}

const BODY: StoryScope = { kind: 'body' };
const STATE_NONE: FieldUpdateState = Object.freeze({ atSelection: false, requested: false });
const STATE_AT: FieldUpdateState = Object.freeze({ atSelection: true, requested: false });

/** Whether a field instruction is one this update supports. */
function supported(code: string, body: boolean): boolean {
  return parseRefInstruction(code) !== null || (body && isBodyUpdateCode(code));
}

/** Recognize an update action by its first token. Check its arguments separately. */
function isUpdateInstruction(code: string) {
  return (
    /^\s*(?:REF|NOTEREF|PAGEREF|SEQ)(?:\s|$)/i.test(code) ||
    PROPERTY_INSTRUCTION.test(code) ||
    EXPRESSION_INSTRUCTION.test(code) ||
    STYLE_INSTRUCTION.test(code)
  );
}

interface FieldsInRange {
  /** The supported, unlocked fields by paragraph. */
  readonly fields: ReadonlyMap<string, ReadonlySet<string>>;
  /** Supported fields with `w:fldLock`, which an update never writes. */
  readonly locked: number;
  /** Fields whose switches or story prevent an update. */
  readonly unsupported: number;
  /**
   * Page-number fields of a header or footer that paint their value live on each page. An
   * update has nothing to write for them, and it succeeds.
   */
  readonly live: number;
}
const NO_FIELDS: FieldsInRange = { fields: new Map(), locked: 0, unsupported: 0, live: 0 };

/** Whether the begin field character (or simple field) of a TOC has `attribute` on. */
function tocFieldFlag(part: OoxmlPart, toc: DetectedToc, attribute: 'dirty' | 'fldLock'): boolean {
  const begin = findNode(part, toc.beginNodeId);
  return !!begin && fieldOnOffAttribute(begin, attribute) === true;
}

// A body w:p (CT_P, ECMA-376 Part 1 §17.3.1.22) without a w:fldChar
// (CT_FldChar, §17.16.18) or w:fldSimple (CT_SimpleField, §17.16.19)
// cannot supply an update. A generated TOC (§17.16.5.68) is excluded too.
// Remember one continuous interval of such paragraphs per immutable part.
// Only canonical body order uses these indices. Keep no ids or field values.
interface FieldGap {
  first: number;
  last: number;
}
const bodyGaps = new WeakMap<OoxmlPart, FieldGap>();

function includeGap(gap: FieldGap | undefined, first: number, last: number) {
  if (first > last) return gap;
  if (!gap) return { first, last };
  if (first > gap.last + 1 || last < gap.first - 1) {
    return { first, last };
  }
  gap.first = Math.min(gap.first, first);
  gap.last = Math.max(gap.last, last);
  return gap;
}

/** The reference and sequence fields of the paragraphs a selection covers. */
function fieldsInRange(deps: FieldUpdateDeps, firstOnly = false): FieldsInRange {
  const scope = deps.storyScope();
  const part = readStoryPart(deps.session, scope);
  if (!part) return NO_FIELDS;
  // Only the body and the notes have a computed value; another story's fields are refused.
  const computable = scope.kind === 'body' || scope.kind === 'notesPart';
  const { start, end } = deps.range();
  const single = start.paragraphId === end.paragraphId;
  const box = single ? null : textboxStoryParagraphIds(part, start.paragraphId);
  const bodyRange = !single && !box && scope.kind === 'body';
  const ids = single
    ? [start.paragraphId]
    : (box ??
      (scope.kind === 'body'
        ? storyParagraphOrder(deps.session, scope)
        : storyRootsOf(part).flatMap(({ root }) => storyParagraphs(root).map(({ id }) => id))));
  const from = paragraphIndexIn(ids, start.paragraphId);
  const to = paragraphIndexIn(ids, end.paragraphId);
  if (from < 0 || to < from) return NO_FIELDS;
  let gap = bodyRange ? bodyGaps.get(part) : undefined;
  if (gap && from >= gap.first && to <= gap.last) return NO_FIELDS;
  let gapStart = from;
  const found = new Map<string, Set<string>>();
  let body: boolean | undefined;
  let locked = 0;
  let unsupported = 0;
  let live = 0;
  for (let i = from; i <= to; i++) {
    if (gap && i >= gap.first && i <= gap.last) {
      i = gap.last;
      continue;
    }
    const paragraphId = ids[i]!;
    const paragraph = findNode(part, paragraphId);
    if (paragraph?.kind !== 'paragraph' || !(paragraphContentFlags(paragraph) & FIELD)) continue;
    if (scope.kind === 'body' && inBodyToc(part, paragraphId)) continue;
    if (bodyRange) {
      // A field outside the selected offsets can enter the next selection.
      // End the gap before inspecting offsets, lock state or instructions.
      gap = includeGap(gap, gapStart, i - 1);
      gapStart = i + 1;
    }
    for (const field of updateFieldsOfParagraph(part, paragraph)) {
      // A caret inside a field or at one of its edges names it; a range names what it overlaps.
      if (paragraphId === start.paragraphId && field.end < start.offset) continue;
      if (paragraphId === end.paragraphId && field.start > end.offset) continue;
      if (!isUpdateInstruction(field.code)) {
        if (scope.kind === 'headerFooter' && matchAllowlistedPageField(field.code)) {
          if (field.locked) locked += 1;
          else live += 1;
        }
        continue;
      }
      if (
        !computable ||
        (!parseRefInstruction(field.code) &&
          !(
            isBodyUpdateCode(field.code) &&
            (body ??= scope.kind === 'body' && !textboxStoryParagraphIds(part, start.paragraphId))
          ))
      )
        unsupported += 1;
      else if (field.locked) locked += 1;
      else {
        let set = found.get(paragraphId);
        if (!set) found.set(paragraphId, (set = new Set()));
        set.add(field.fieldNodeId);
      }
    }
    // The toolbar only needs to know whether a field occurs in the selection
    // (w:fldChar, CT_FldChar, ECMA-376 §17.16.18). An update still reads all fields.
    if (firstOnly && (found.size || locked || unsupported || live)) {
      gapStart = to + 1; // The suffix has not been inspected.
      break;
    }
  }
  if (bodyRange) {
    gap = includeGap(gap, gapStart, to);
    if (gap) bodyGaps.set(part, gap);
  }
  return { fields: found, locked, unsupported, live };
}

/** What the body and note stories hold, memoized per story revisions. */
interface DocumentFields {
  /** A field with update actions, including one with unsupported switches. */
  readonly any: boolean;
  /** A field this update supports. */
  readonly supported: boolean;
  readonly unlocked: boolean;
}
/** Body, footnote, and endnote revisions: a key that changes when any of the three changes. */
function storiesKey(session: TreeDocxSessionView): string {
  const footnotes = session.revisionFor({ kind: 'notesPart', noteKind: 'footnote' });
  const endnotes = session.revisionFor({ kind: 'notesPart', noteKind: 'endnote' });
  return `${session.revision()}:${footnotes ?? ''}:${endnotes ?? ''}`;
}

/** Why a plan writes nothing although it found fields, or null when it writes or is fresh. */
function planRefusal(selection: FieldUpdateSelection): FieldUpdateRefusal | null {
  if (selection.overLimit) return { code: 'unsupported', reason: FIELD_NOT_COMPUTABLE };
  const { found, locked, fieldLocked, uncomputable } = selection;
  if (found === 0) return null;
  if (selection.missingBookmarks === found)
    return { code: 'unsupported', reason: FIELD_BOOKMARK_MISSING };
  if (locked === found) return { code: 'locked', reason: FIELD_PROTECTED };
  if (fieldLocked === found) return { code: 'locked', reason: FIELD_LOCKED };
  return uncomputable + locked + fieldLocked === found
    ? { code: 'unsupported', reason: FIELD_NOT_COMPUTABLE }
    : null;
}

export function createFieldUpdates(deps: FieldUpdateDeps): SurfaceFieldUpdateOps {
  const { session } = deps;
  let requested: boolean | undefined;
  // Per loaded document, not shared: a reload of another asking document then moves the
  // snapshot, so chrome that keys on the document sees the new one.
  const STATE_REQUESTED: FieldUpdateState = Object.freeze({ atSelection: false, requested: true });
  const STATE_BOTH: FieldUpdateState = Object.freeze({ atSelection: true, requested: true });

  let documentFields: { key: string; fields: DocumentFields } | null = null;
  function documentFieldsOf(): DocumentFields {
    const key = storiesKey(session);
    if (documentFields?.key === key) return documentFields.fields;
    const part = session.part();
    const pkg = session.currentPackage();
    const stories: [OoxmlPart, readonly string[], boolean][] = [
      [part, session.paragraphIds(), true],
      [part, textboxParagraphIds(part), false],
    ];
    for (const kind of ['footnote', 'endnote'] as const) {
      const notesPart = resolveNotesPart(pkg, kind);
      if (notesPart) stories.push([notesPart, paragraphIdsOf(notesPart), false]);
    }
    let any = false;
    let isSupported = false;
    let unlocked = false;
    for (const [story, ids, skipToc] of stories) {
      for (const paragraphId of ids) {
        if (skipToc && inBodyToc(story, paragraphId)) continue;
        for (const field of fieldsInParagraph(story, paragraphId)) {
          if (!isUpdateInstruction(field.code)) continue;
          any = true;
          if (!supported(field.code, skipToc)) continue;
          isSupported = true;
          if (!field.locked) unlocked = true;
        }
        if (unlocked) break;
      }
      if (unlocked) break;
    }
    const found = Object.freeze({ any, supported: isSupported, unlocked });
    documentFields = { key, fields: found };
    return found;
  }

  /** Whether the document asks for an update: read once, from the document as opened. */
  function requestedOnOpen(): boolean {
    if (requested !== undefined) return requested;
    const settings = session.settingsRoot();
    // Only a table of contents an update can rebuild asks: a locked one, or one whose entry
    // sources the editor cannot read, would leave a request that every update refuses.
    const part = session.part();
    // w:updateFields (CT_OnOff, ECMA-376 Part 1 §17.15.1.90) asks
    // independently of w:dirty on w:fldChar and w:fldSimple (CT_FldChar,
    // §17.16.18 and CT_SimpleField, §17.16.19). Notes have their own flags.
    const all = !!settings && readOnOffChild(settings, 'updateFields');
    const clean = !all && readWithoutDirtyFields(part.root);
    if (
      !clean &&
      detectBodyTocs(part).some(
        (toc) =>
          (all || tocFieldFlag(part, toc, 'dirty')) &&
          !tocFieldFlag(part, toc, 'fldLock') &&
          resolveTocSources(part, session.documentOutline(), toc.instruction) !== null
      )
    )
      return (requested = true);
    if (all) return (requested = documentFieldsOf().unlocked);
    const pkg = session.currentPackage();
    const stories: [OoxmlPart, readonly string[], boolean][] = [];
    if (!clean)
      stories.push([part, session.paragraphIds(), true], [part, textboxParagraphIds(part), false]);
    for (const kind of ['footnote', 'endnote'] as const) {
      const notesPart = resolveNotesPart(pkg, kind);
      if (notesPart && !readWithoutDirtyFields(notesPart.root))
        stories.push([notesPart, paragraphIdsOf(notesPart), false]);
    }
    requested = stories.some(([story, ids, body]) =>
      ids.some((paragraphId) =>
        fieldsInParagraph(story, paragraphId).some((field) => {
          if (field.locked || !supported(field.code, body)) return false;
          const anchor = findNode(story, field.fieldNodeId);
          return !!anchor && fieldOnOffAttribute(anchor, 'dirty') === true;
        })
      )
    );
    return requested;
  }

  function fieldUpdateRefusal(scope: FieldUpdateScope): FieldUpdateRefusal | null {
    const invalid = invalidScope(scope);
    if (invalid) return invalid;
    if (deps.editingMode() === 'suggest')
      return { code: 'unsupported', reason: FIELD_UPDATE_SUGGESTING };
    const write = deps.writeRefusal([]);
    if (write) return { code: 'locked', reason: write };
    if (scope === 'selection') {
      const inRange = fieldsInRange(deps);
      if (inRange.fields.size === 0) {
        // Only live page-number fields: each page already shows its value.
        if (inRange.live > 0) return null;
        if (inRange.unsupported > 0) return { code: 'unsupported', reason: FIELD_NOT_COMPUTABLE };
        if (inRange.locked > 0) return { code: 'locked', reason: FIELD_LOCKED };
        return { code: 'notFound', reason: NO_FIELD_AT_SELECTION };
      }
    } else {
      const fields = documentFieldsOf();
      const tocs = documentTocs();
      if (!fields.any && tocs.all === 0) return { code: 'notFound', reason: NO_FIELD_IN_DOCUMENT };
      // A table of contents to rebuild is enough: fields that cannot be written keep theirs.
      if (tocs.refreshable.length > 0) return null;
      if (!fields.supported && !fields.any)
        return tocs.locked > 0
          ? { code: 'locked', reason: FIELD_LOCKED }
          : { code: 'unsupported', reason: TOC_NOT_REFRESHABLE };
      if (!fields.supported) return { code: 'unsupported', reason: FIELD_NOT_COMPUTABLE };
    }
    return plannedRefusal(scope);
  }

  /** The body tables of contents a document update rebuilds, memoized per revision and mode. */
  let tocCache: {
    key: string;
    tocs: { all: number; locked: number; refreshable: readonly string[] };
  } | null = null;
  function documentTocs(): { all: number; locked: number; refreshable: readonly string[] } {
    // The outline the sources read is keyed on the body revision too (the styles are fixed).
    const key = `${session.revision()}\u0000${deps.editingMode()}\u0000${session.editable}`;
    if (tocCache?.key === key) return tocCache.tocs;
    const part = session.part();
    const tocs = detectBodyTocs(part);
    const unlocked = tocs.filter((toc) => !tocFieldFlag(part, toc, 'fldLock'));
    const refreshable = deps.tocs
      ? unlocked.filter((toc) => deps.tocs!.canRefresh(toc.id)).map((toc) => toc.id)
      : [];
    tocCache = {
      key,
      tocs: { all: tocs.length, locked: tocs.length - unlocked.length, refreshable },
    };
    return tocCache.tocs;
  }

  /** The plan's own refusal, memoized per revision, scope, and selection. Reads no layout. */
  let planned: { key: string; refusal: FieldUpdateRefusal | null } | null = null;
  function plannedRefusal(scope: FieldUpdateScope): FieldUpdateRefusal | null {
    const { start, end } = deps.range();
    const key =
      `${storiesKey(session)}\u0000${deps.refreshOptions().displayMode ?? ''}\u0000` +
      `${scope}\u0000${JSON.stringify(deps.storyScope())}\u0000` +
      (scope === 'document'
        ? ''
        : `${start.paragraphId}:${start.offset}:${end.paragraphId}:${end.offset}`);
    if (planned?.key === key) return planned.refusal;
    const selection = selectionFor(scope);
    // Any page number: a PAGEREF whose target exists is computable once pagination is complete.
    planFieldUpdates(
      session.part(),
      { ...deps.refreshOptions(), pageRefPageNumberOf: provisionalPageRefNumbers },
      selection
    );
    planned = { key, refusal: planRefusal(selection) };
    return planned.refusal;
  }

  function selectionFor(scope: FieldUpdateScope): FieldUpdateSelection {
    const inRange = scope === 'selection' ? fieldsInRange(deps).fields : null;
    const part = session.part();
    return {
      paragraph: (paragraphId) =>
        inRange ? inRange.has(paragraphId) : !inBodyToc(part, paragraphId),
      field: (paragraphId, fieldNodeId) => !inRange || !!inRange.get(paragraphId)?.has(fieldNodeId),
      // One clock sample for the whole command, including nested DATE/TIME operands
      // (ECMA-376 Part 1, §§17.16.5.13 and 17.16.5.65). Only result text replicates.
      date: deps.fieldDate ?? new Date(),
      found: 0,
      uncomputable: 0,
      locked: 0,
      fieldLocked: 0,
    };
  }

  function updateFields(scope: FieldUpdateScope): boolean {
    deps.flushPendingInput();
    const refusal = fieldUpdateRefusal(scope);
    if (refusal) {
      deps.refuse(refusal.reason);
      return false;
    }
    // Only live page-number fields of a header or footer: nothing to write, no undo step, and
    // no repaint, so the caret stays on the page where the user opened the footer.
    if (scope === 'selection' && fieldsInRange(deps).fields.size === 0) return true;
    deps.completeOpen(); // PAGEREF results read the whole pagination.
    const tocIds = scope === 'document' && deps.tocs ? documentTocs().refreshable : [];
    // Undo returns the selection the user had, for every write of the update.
    const before = deps.selectionMark();
    const update = () => {
      if (tocIds.length === 0) return writeFieldResults(scope, false, before);
      // One undo step: each table of contents refresh joins this group, and so do the fields.
      // A refresh that a write guard refuses is skipped, as a field the update cannot compute
      // is, so the update never reports a failure after it has written.
      let refreshed = 0;
      for (const tocId of tocIds) if (deps.tocs!.refresh(tocId, before)) refreshed += 1;
      // Every refresh refused and no field to write: the refusal of the refresh stands.
      if (refreshed === 0 && !documentFieldsOf().supported) return false;
      const fields = writeFieldResults(scope, refreshed > 0, before);
      return refreshed > 0 || fields;
    };
    return deps.commit(() => {
      const revision = session.packageRevision();
      const done = update();
      // Record the answer before the history group closes, including partial success.
      if (scope === 'document' && (done || session.packageRevision() !== revision))
        deps.notice.handled = true;
      return done;
    });
  }

  /**
   * Write the planned field results. After a table of contents refresh, a plan with nothing
   * to write is no refusal: the update already did its work.
   */
  function writeFieldResults(
    scope: FieldUpdateScope,
    tocsRefreshed: boolean,
    before: SelectionMark | null
  ): boolean {
    const selection = selectionFor(scope);
    const layout = deps.layout();
    const plan = planFieldUpdates(
      session.part(),
      {
        ...deps.refreshOptions(),
        pageRefPageNumberOf: pageRefPageNumbersFromLayout(layout),
      },
      selection,
      layout
    );
    const groups: { scope: StoryScope; ops: readonly TreeDocOp[] }[] = [];
    if (selection.overLimit) {
      deps.refuse(FIELD_NOT_COMPUTABLE);
      return false;
    }
    if (plan.body.length) groups.push({ scope: BODY, ops: plan.body });
    for (const note of plan.notes)
      groups.push({ scope: { kind: 'notesPart', noteKind: note.noteKind }, ops: [note.op] });
    if (groups.length === 0) {
      // Nothing to write: every field is fresh, or none can be written. Say which.
      const nothing = tocsRefreshed ? null : planRefusal(selection);
      if (nothing) {
        deps.refuse(nothing.reason);
        return false;
      }
      return true;
    }
    // One undo step for every story the update writes: `deps.commit` holds the group.
    for (const group of groups) {
      const result = deps.apply(group.ops, group.scope, before);
      if (!result.committed) {
        deps.refuse(result.reason ?? FIELD_PROTECTED);
        return false;
      }
    }
    return true;
  }

  function fieldUpdateState(): FieldUpdateState {
    const inRange = fieldsInRange(deps, true);
    const at =
      inRange.fields.size > 0 || inRange.locked > 0 || inRange.unsupported > 0 || inRange.live > 0;
    const asks = !deps.notice.handled && requestedOnOpen();
    return at ? (asks ? STATE_BOTH : STATE_AT) : asks ? STATE_REQUESTED : STATE_NONE;
  }

  return { updateFields, fieldUpdateRefusal, fieldUpdateState };
}

/**
 * The paragraph ids of the laid-out text-box stories of a part (`w:txbxContent`,
 * `CT_TxbxContent`, ECMA-376 Part 1, §20.4.2.38), in document order. The body paragraph list
 * leaves them out, but they are part of the body part and an update writes them.
 */
function textboxParagraphIds(part: OoxmlPart): readonly string[] {
  return textboxStoriesInPart(part).flatMap((box) => storyParagraphs(box.root).map(({ id }) => id));
}

/** The paragraph ids of the text-box story that holds `paragraphId`, or null. */
function textboxStoryParagraphIds(part: OoxmlPart, paragraphId: string): string[] | null {
  // A direct w:body child (CT_Body, §17.2.2) needs no text-box scan.
  if (parentNodeOf(part, paragraphId)?.kind === 'body') return null;
  for (const box of textboxStoriesInPart(part)) {
    const ids = storyParagraphs(box.root).map(({ id }) => id);
    if (ids.includes(paragraphId)) return ids;
  }
  return null;
}

/** Most nodes walked to list the paragraphs of one notes part. */
const MAX_NOTE_WALK_NODES = 200_000;

/** The paragraph ids of a notes part, in document order. Iterative and bounded. */
function paragraphIdsOf(part: OoxmlPart): readonly string[] {
  const ids: string[] = [];
  const stack: OoxmlNode[] = [part.root];
  for (let walked = 0; stack.length > 0 && walked < MAX_NOTE_WALK_NODES; walked += 1) {
    const node = stack.pop()!;
    if (node.kind === 'textValue') continue;
    if (node.kind === 'paragraph') ids.push(node.id);
    for (let index = node.children.length - 1; index >= 0; index -= 1)
      stack.push(node.children[index]!);
  }
  return ids;
}
