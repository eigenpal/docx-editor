// Update fields: write the value the engine computes into the cached result of REF
// (ECMA-376 Part 1, §17.16.5.51), NOTEREF (§17.16.5.40), and PAGEREF (§17.16.5.45) fields,
// after a `w:fldChar` separate (`CT_FldChar`, §17.16.18) or inside a `w:fldSimple`
// (`CT_SimpleField`, §17.16.19). The field instruction is read and never executed.
//
// Paint already shows a computed value when it reproduces the saved one. A saved result that
// the computed value does not reproduce stays on the page until the user asks for an update:
// this module is that request. A REF with a number switch writes only a value that
// calibrated, because its composition is not proven for every numbering scheme.
//
// A document can ask for an update on open: `w:updateFields` in the settings part
// (`CT_OnOff`, §17.15.1.90), or `w:dirty` on a field (§17.16.18, §17.16.19). The editor never
// updates on its own; it reports the request, and the user decides.

import type { TreeApplyResult, TreeDocxSessionView } from '@docx-editor.dev/core/binding';
import type { SemanticLayout } from '@docx-editor.dev/core/layout';
import type { StoryScope, TreeDocOp } from '@docx-editor.dev/core/store';
import { fieldsInParagraph } from '../automation/fields.ts';
import {
  pageRefPageNumbersFromLayout,
  planFieldUpdates,
  type FieldUpdateSelection,
  type RefFieldRefreshOptions,
} from '../layout/field-ref-refresh.ts';
import { parseRefInstruction } from '../layout/field-ref-parse.ts';
import { fieldOnOffAttribute } from '../store/package/field-nodes.ts';
import { storyParagraphs, storyRootsOf } from '../store/package/story-blocks.ts';
import { locateHeaderFooterPart } from '../store/store/tree-package-gates.ts';
import { resolveNotesPart } from '../store/package/note-references.ts';
import { findNode } from '../store/package/ooxml-edit.ts';
import type { OoxmlNode, OoxmlPart } from '../store/package/ooxml-tree.ts';
import { readOnOffChild } from '../store/package/ooxml-shared.ts';
import { inBodyToc } from '../store/package/toc-detect.ts';
import type { CommitHistoryGroup } from './history-group-scope.ts';

/** Which fields an update covers: the ones the selection touches, or every one. */
export type FieldUpdateScope = 'selection' | 'document';

/** Why an update would not run. */
export interface FieldUpdateRefusal {
  readonly code: 'notFound' | 'unsupported' | 'locked' | 'invalidArgs';
  readonly reason: string;
}

/** What chrome shows about field updates. */
export interface FieldUpdateState {
  /** The selection touches a REF, NOTEREF, or PAGEREF field. */
  readonly atSelection: boolean;
  /** The document asks for a field update on open, and the user has not run one. */
  readonly requested: boolean;
}

export const NO_FIELD_AT_SELECTION = 'there is no field to update at the selection';
export const NO_FIELD_IN_DOCUMENT = 'the document has no field to update';
export const FIELD_NOT_COMPUTABLE = 'the editor cannot compute the result of this field';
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
  /** Update the fields of `scope` as one undo step. False, with a refusal, when it cannot. */
  updateFields(scope: FieldUpdateScope): boolean;
  /** Why `updateFields(scope)` would refuse, or null. Reads no layout. */
  fieldUpdateRefusal(scope: FieldUpdateScope): FieldUpdateRefusal | null;
  /** What chrome shows: whether the selection touches a field, and whether an update is asked. */
  fieldUpdateState(): FieldUpdateState;
}

export interface FieldUpdateDeps {
  readonly session: TreeDocxSessionView;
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
  readonly apply: (ops: readonly TreeDocOp[], scope: StoryScope) => TreeApplyResult;
  readonly refuse: (reason: string) => void;
  readonly history: CommitHistoryGroup;
  readonly owner: () => object;
}

const BODY: StoryScope = { kind: 'body' };
const STATE_NONE: FieldUpdateState = Object.freeze({ atSelection: false, requested: false });
const STATE_AT: FieldUpdateState = Object.freeze({ atSelection: true, requested: false });

/** Whether a field instruction is one this update supports. */
function supported(code: string): boolean {
  return parseRefInstruction(code) !== null;
}

/** A REF, NOTEREF, or PAGEREF instruction, supported or not. Linear: one anchored token. */
const REF_FAMILY = /^\s*(?:REF|NOTEREF|PAGEREF)(?:\s|$)/i;

interface FieldsInRange {
  /** The supported, unlocked fields by paragraph. */
  readonly fields: ReadonlyMap<string, ReadonlySet<string>>;
  /** Supported fields with `w:fldLock`, which an update never writes. */
  readonly locked: number;
  /** REF-family fields the update cannot compute: other switches, or another story. */
  readonly unsupported: number;
}
const NO_FIELDS: FieldsInRange = { fields: new Map(), locked: 0, unsupported: 0 };

/** Inspecting field availability must not open an editable story store. */
function fieldStoryPart(session: TreeDocxSessionView, scope: StoryScope): OoxmlPart | null {
  if (scope.kind === 'body') return session.part();
  const pkg = session.currentPackage();
  if (scope.kind === 'notesPart') return resolveNotesPart(pkg, scope.noteKind) ?? null;
  const located = locateHeaderFooterPart(pkg, scope.rId);
  return located.ok ? located.part : null;
}

/** The REF-family fields of the paragraphs a selection covers. */
function fieldsInRange(deps: FieldUpdateDeps): FieldsInRange {
  const scope = deps.storyScope();
  const part = fieldStoryPart(deps.session, scope);
  if (!part) return NO_FIELDS;
  // Only the body and the notes have a computed value; another story's fields are refused.
  const computable = scope.kind === 'body' || scope.kind === 'notesPart';
  const { start, end } = deps.range();
  const ids =
    start.paragraphId === end.paragraphId
      ? [start.paragraphId]
      : scope.kind === 'body'
        ? deps.session.paragraphIds()
        : storyRootsOf(part).flatMap(({ root }) => storyParagraphs(root).map(({ id }) => id));
  const from = ids.indexOf(start.paragraphId);
  const to = ids.indexOf(end.paragraphId);
  if (from < 0 || to < from) return NO_FIELDS;
  const found = new Map<string, Set<string>>();
  let locked = 0;
  let unsupported = 0;
  for (const paragraphId of ids.slice(from, to + 1)) {
    if (scope.kind === 'body' && inBodyToc(part, paragraphId)) continue;
    for (const field of fieldsInParagraph(part, paragraphId)) {
      if (!REF_FAMILY.test(field.code)) continue;
      // A caret inside a field or at one of its edges names it; a range names what it overlaps.
      if (paragraphId === start.paragraphId && field.end < start.offset) continue;
      if (paragraphId === end.paragraphId && field.start > end.offset) continue;
      if (!computable || !supported(field.code)) unsupported += 1;
      else if (field.locked) locked += 1;
      else {
        let set = found.get(paragraphId);
        if (!set) found.set(paragraphId, (set = new Set()));
        set.add(field.fieldNodeId);
      }
    }
  }
  return { fields: found, locked, unsupported };
}

/** What the body and note stories hold, memoized per story revisions. */
interface DocumentFields {
  /** A REF, NOTEREF, or PAGEREF field, supported or not. */
  readonly any: boolean;
  /** A field this update supports. */
  readonly supported: boolean;
}
/** Body, footnote, and endnote revisions: a key that changes when any of the three changes. */
function storiesKey(session: TreeDocxSessionView): string {
  const footnotes = session.revisionFor({ kind: 'notesPart', noteKind: 'footnote' });
  const endnotes = session.revisionFor({ kind: 'notesPart', noteKind: 'endnote' });
  return `${session.revision()}:${footnotes ?? ''}:${endnotes ?? ''}`;
}

/** Why a plan writes nothing although it found fields, or null when it writes or is fresh. */
function planRefusal(selection: FieldUpdateSelection): FieldUpdateRefusal | null {
  const { found, locked, fieldLocked, uncomputable } = selection;
  if (found === 0) return null;
  if (locked === found) return { code: 'locked', reason: FIELD_PROTECTED };
  if (fieldLocked === found) return { code: 'locked', reason: FIELD_LOCKED };
  return uncomputable + locked + fieldLocked === found
    ? { code: 'unsupported', reason: FIELD_NOT_COMPUTABLE }
    : null;
}

export function createFieldUpdates(deps: FieldUpdateDeps): SurfaceFieldUpdateOps {
  const { session } = deps;
  let requested: boolean | undefined;
  let handled = false;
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
    ];
    for (const kind of ['footnote', 'endnote'] as const) {
      const notesPart = resolveNotesPart(pkg, kind);
      if (notesPart) stories.push([notesPart, paragraphIdsOf(notesPart), false]);
    }
    let any = false;
    let isSupported = false;
    for (const [story, ids, skipToc] of stories) {
      for (const paragraphId of ids) {
        if (skipToc && inBodyToc(story, paragraphId)) continue;
        for (const field of fieldsInParagraph(story, paragraphId)) {
          if (!REF_FAMILY.test(field.code)) continue;
          any = true;
          if (supported(field.code)) isSupported = true;
        }
        if (isSupported) break;
      }
      if (isSupported) break;
    }
    const found = Object.freeze({ any, supported: isSupported });
    documentFields = { key, fields: found };
    return found;
  }

  /** Whether the document asks for an update: read once, from the document as opened. */
  function requestedOnOpen(): boolean {
    if (requested !== undefined) return requested;
    const settings = session.settingsRoot();
    if (settings && readOnOffChild(settings, 'updateFields'))
      return (requested = documentFieldsOf().supported);
    const pkg = session.currentPackage();
    const stories: [OoxmlPart, readonly string[]][] = [[session.part(), session.paragraphIds()]];
    for (const kind of ['footnote', 'endnote'] as const) {
      const notesPart = resolveNotesPart(pkg, kind);
      if (notesPart) stories.push([notesPart, paragraphIdsOf(notesPart)]);
    }
    requested = stories.some(([story, ids]) =>
      ids.some((paragraphId) =>
        fieldsInParagraph(story, paragraphId).some((field) => {
          if (!supported(field.code)) return false;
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
        if (inRange.unsupported > 0) return { code: 'unsupported', reason: FIELD_NOT_COMPUTABLE };
        if (inRange.locked > 0) return { code: 'locked', reason: FIELD_LOCKED };
        return { code: 'notFound', reason: NO_FIELD_AT_SELECTION };
      }
    } else {
      const fields = documentFieldsOf();
      if (!fields.any) return { code: 'notFound', reason: NO_FIELD_IN_DOCUMENT };
      if (!fields.supported) return { code: 'unsupported', reason: FIELD_NOT_COMPUTABLE };
    }
    return plannedRefusal(scope);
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
      { ...deps.refreshOptions(), pageRefPageNumberOf: () => '1' },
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
      found: 0,
      uncomputable: 0,
      locked: 0,
      fieldLocked: 0,
    };
  }

  function updateFields(scope: FieldUpdateScope): boolean {
    const refusal = fieldUpdateRefusal(scope);
    if (refusal) {
      deps.refuse(refusal.reason);
      return false;
    }
    deps.completeOpen(); // PAGEREF results read the whole pagination.
    const selection = selectionFor(scope);
    const plan = planFieldUpdates(
      session.part(),
      {
        ...deps.refreshOptions(),
        pageRefPageNumberOf: pageRefPageNumbersFromLayout(deps.layout()),
      },
      selection
    );
    const groups: { scope: StoryScope; ops: readonly TreeDocOp[] }[] = [];
    if (plan.body) groups.push({ scope: BODY, ops: [plan.body] });
    for (const note of plan.notes)
      groups.push({ scope: { kind: 'notesPart', noteKind: note.noteKind }, ops: [note.op] });
    if (groups.length === 0) {
      // Nothing to write: every field is fresh, or none can be written. Say which.
      const nothing = planRefusal(selection);
      if (nothing) {
        deps.refuse(nothing.reason);
        return false;
      }
      if (scope === 'document') handled = true;
      return true;
    }
    const run = (): boolean => {
      for (const group of groups) {
        const result = deps.apply(group.ops, group.scope);
        if (!result.committed) {
          deps.refuse(result.reason ?? FIELD_PROTECTED);
          return false;
        }
      }
      return true;
    };
    // One undo step for every story the update writes.
    const done = deps.history.value ? run() : deps.history.around(deps.owner(), run, (ok) => ok);
    if (done && scope === 'document') handled = true;
    return done;
  }

  function fieldUpdateState(): FieldUpdateState {
    const inRange = fieldsInRange(deps);
    const at = inRange.fields.size > 0 || inRange.locked > 0 || inRange.unsupported > 0;
    const asks = !handled && requestedOnOpen();
    return at ? (asks ? STATE_BOTH : STATE_AT) : asks ? STATE_REQUESTED : STATE_NONE;
  }

  return { updateFields, fieldUpdateRefusal, fieldUpdateState };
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
