import type { OoxmlPart } from '../store/package/ooxml-tree.ts';
import { editingRange, hasEditingRange } from '../store/store/editing-ranges.ts';
import { permitsRunFormatting } from '../store/store/protected-range-edit.ts';
import { paragraphsInCells } from '../layout/semantic-cell-selection.ts';
import { partOfNodeId } from './surface-scope.ts';
import { paragraphTextOf } from '../store/store/tree-op-apply.ts';
import { isTableEditorCommand } from './table-command-plan.ts';
import type { EditorCommand, ExecResult } from '../contracts/editor.ts';
import {
  readDocumentProtection,
  trackedChangesProtectionRefusal,
} from '../store/package/document-protection.ts';
import { settingsPartOf } from '../store/package/note-properties.ts';
import {
  formsProtectionCommandRefusal,
  type FormsProtectionCommand,
} from '../store/store/forms-protection-command.ts';
import type { PaginatedSurface } from './paginated-surface-contract.ts';
import type { ContentLockPolicy } from '../store/package/ooxml-edit.ts';
import { contentLockPolicyOf } from '../store/store/content-lock-policy.ts';
import { COMMENTS_PROTECTION_REASON, READ_ONLY_PROTECTION_REASON } from './opening-editing-mode.ts';
import { insertOwnerOf } from './content-control-prompt-landing.ts';
import { insertableText } from './clipboard-plain-text.ts';

const formFieldIdentities = new WeakMap<PaginatedSurface, () => string | null>();

/** Share active field affinity with admission without adding it to the public surface API. */
export function registerFormFieldIdentity(
  surface: PaginatedSurface,
  read: () => string | null
): void {
  formFieldIdentities.set(surface, read);
}

const contentLockPolicies = new WeakMap<PaginatedSurface, ContentLockPolicy>();

/** Share the host's lock policy with admission, so a preflight answers as the commit will. */
export function registerContentLockPolicy(
  surface: PaginatedSurface,
  policy: ContentLockPolicy | undefined
): void {
  const kept = contentLockPolicyOf(policy);
  if (kept) contentLockPolicies.set(surface, kept);
}

/** The host's lock policy for this surface, as admission sees it. */
export function contentLockPolicyFor(surface: PaginatedSurface): ContentLockPolicy | undefined {
  return contentLockPolicies.get(surface);
}

export {
  TRACKED_CHANGES_AUTHOR_REASON,
  TRACKED_CHANGES_DECISION_REASON,
} from '../store/package/document-protection.ts';

/** The commands that accept or reject tracked changes. */
const REVIEW_DECISION_COMMANDS: ReadonlySet<string> = new Set<EditorCommand['type']>([
  'resolveAllReviewChanges',
  'acceptAllRevisions',
  'rejectAllRevisions',
  'acceptRevision',
  'rejectRevision',
]);

export const FORMS_WRITE_REASON = 'this document is protected; only form fields can be filled';

const lockedContent = 'this content is locked';

function readOnlyReason(part: OoxmlPart) {
  return hasEditingRange(part) ? lockedContent : READ_ONLY_PROTECTION_REASON;
}

// w:permStart (CT_PermStart, ECMA-376 Part 1 §17.13.7.2) applies
// to one text interval here. The store checks every resulting operation.
function inEditingRange(surface: PaginatedSurface, command: EditorCommand) {
  const {
    selection: { anchor, head },
    cellSelection,
  } = surface.state();
  if (
    cellSelection ||
    anchor.paragraphId !== head.paragraphId ||
    surface.session.trackingSettings().trackRevisions
  )
    return false;
  const from = Math.min(anchor.offset, head.offset);
  const to = Math.max(anchor.offset, head.offset);
  switch (command.type) {
    case 'paste':
      if (command.html !== undefined) return false;
      break;
    case 'insertText':
    case 'pasteWithoutFormatting':
    case 'replaceText':
      break;
    case 'deleteText':
    case 'cut':
      if (from === to) return false;
      break;
    case 'toggleMark':
    case 'setMarkAttr':
    case 'increaseFontSize':
    case 'decreaseFontSize':
    case 'applyFormatting': {
      const root = surface.session.settingsRoot();
      if (from === to || !root || !permitsRunFormatting(root)) return false;
      break;
    }
    default:
      return false;
  }
  if ('text' in command && /[\t\n\v\r]/.test(command.text)) return false;
  return !!editingRange(surface.session.part(), head.paragraphId, from, to);
}

/** Called only for mutating commands. History restores complete, already admitted transactions. */
export function commandProtectionRefusal(
  command: EditorCommand,
  surface: PaginatedSurface
): Exclude<ExecResult, { ok: true }> | null {
  if (
    command.type === 'undo' ||
    command.type === 'redo' ||
    command.type === 'toggleDocumentProtection'
  )
    return null;
  const settings = settingsPartOf(surface.session.currentPackage());
  const protection = readDocumentProtection(settings?.root);
  if (!protection.enforced) return null;
  if (protection.edit === 'readOnly' && inEditingRange(surface, command)) return null;
  if (protection.edit === 'readOnly' || protection.edit === 'comments') {
    return {
      ok: false,
      code: 'locked',
      reason:
        protection.edit === 'comments'
          ? COMMENTS_PROTECTION_REASON
          : readOnlyReason(surface.session.part()),
    };
  }
  // Tracked-changes protection keeps every change pending and attributed to its author.
  const tracked =
    command.type === 'setReviewChangesAuthor'
      ? trackedChangesProtectionRefusal(protection, 'attribute')
      : REVIEW_DECISION_COMMANDS.has(command.type)
        ? trackedChangesProtectionRefusal(protection, 'decide')
        : null;
  if (tracked) return { ok: false, code: 'locked', reason: tracked };
  if (protection.edit !== 'forms') return null;
  // Table commands check their complete planned ops, including explicit off-caret targets.
  if (isTableEditorCommand(command)) return null;
  let intent: FormsProtectionCommand['intent'] = 'structure';
  let text: string | undefined;
  let paste = false;
  switch (command.type) {
    case 'insertText':
      intent = 'text';
      text = command.text;
      break;
    case 'paste':
    case 'pasteWithoutFormatting':
      intent = 'text';
      text = command.text;
      paste = true;
      break;
    case 'replaceText':
      intent = 'text';
      text = command.text;
      paste = true;
      break;
    case 'deleteText':
    case 'cut':
      intent = 'text';
      break;
    case 'toggleMark':
    case 'setMarkAttr':
    case 'increaseFontSize':
    case 'decreaseFontSize':
    case 'applyFormatting':
    case 'pasteFormatting':
      intent = 'runFormat';
      break;
    case 'clearFormatting':
    case 'setAlignment':
    case 'setParagraphDirection':
    case 'setLineSpacing':
    case 'setParagraphSpacing':
    case 'setIndent':
    case 'adjustIndent':
    case 'toggleList':
    case 'restartListNumbering':
    case 'continueListNumbering':
    case 'setParagraphStyle':
    case 'setParagraphFormat':
    case 'removeTabMark':
      intent = 'paragraph';
      break;
    case 'setPageSetup':
    case 'setPageNumbering':
    case 'setHeaderFooterOptions':
    case 'setWatermark':
    case 'setAutoHyphenation':
    case 'convertAllNotes':
    case 'insertToc':
    case 'refreshToc':
    case 'removeToc':
    case 'updateFields':
    case 'setSectionBreakType':
    case 'replaceAllMatches':
    case 'resolveAllReviewChanges':
    case 'setReviewChangesAuthor':
    case 'acceptRevision':
    case 'rejectRevision':
    case 'acceptAllRevisions':
    case 'rejectAllRevisions':
      intent = 'document';
      break;
  }
  const selection = surface.state().selection;
  const part = partOfNodeId(surface.session, selection.head.paragraphId);
  if (!part) return { ok: false, code: 'locked', reason: FORMS_WRITE_REASON };
  const collapsed =
    selection.anchor.paragraphId === selection.head.paragraphId &&
    selection.anchor.offset === selection.head.offset;
  // Typing and a one-line plain paste name the caret's control, so a text control's trailing
  // edge is inside it. Admission asks about the same insert, or `can` refuses what the keyboard
  // does. A multi-line paste lands beside the control, as the paste itself does.
  const inside =
    intent === 'text' && text !== undefined && !insertableText(text).includes('\n') && collapsed
      ? insertOwnerOf(surface.contentControls.atCaret(), surface.session)
      : undefined;
  const cells = surface.state().cellSelection;
  const selections =
    cells && (intent === 'runFormat' || intent === 'paragraph')
      ? [...paragraphsInCells(surface.layout(), cells.cellIds)].map((paragraphId) => ({
          anchor: { paragraphId, offset: 0 },
          head: { paragraphId, offset: (paragraphTextOf(part, paragraphId) ?? '').length },
        }))
      : [selection];
  const refused = selections.some((selected) =>
    formsProtectionCommandRefusal(part, settings, {
      selection: selected,
      intent,
      text,
      paste,
      fieldId: formFieldIdentities.get(surface)?.() ?? undefined,
      ...(inside === undefined ? {} : { inside }),
      contentLockPolicy: contentLockPolicies.get(surface),
    })
  );
  return refused ? { ok: false, code: 'locked', reason: FORMS_WRITE_REASON } : null;
}

/** Store codes are never suitable text for the status UI. */
/** Why a control bound to custom XML (`w:dataBinding`, §17.5.2.6) refuses edits to its content. */
export const DATA_BOUND_REASON = 'this content is bound to data';

/**
 * Store rejection codes that reach the user, as sentences. The raw code stays in the refusal
 * log. A code not listed here is a programming error, not a state the user can act on.
 */
export const STORE_REJECTION_REASONS: Readonly<Record<string, string>> = {
  bound: DATA_BOUND_REASON,
  'unknown-paragraph': 'the selection is not in the part of the document being edited',
  // A paragraph break inside an inline content control refuses with this code too.
  'indivisible-content':
    'this position is inside content that cannot be divided, such as a content control, a link, or a field',
  'field-structure': 'the selection crosses the edge of a field result',
  'field-result-unsupported': 'this edit is not supported inside a field result',
  'unsupported-revision:foreign-insertion':
    "this edit would land inside another author's tracked insertion",
  'deleted-content-control': 'this content control is deleted as a tracked change',
  'unsupported-revision': 'this edit touches a tracked change that cannot be changed here',
  'resource-limit': 'this edit would exceed a size or nesting limit',
};

/** The sentence for a tracked strike of a control that holds one end of a range. */
export const TRACKED_CONTROL_OPEN_RANGE_REASON =
  'a suggested deletion cannot remove a content control that holds one end of a bookmark or other range';
/**
 * The sentence for a tracked strike of a `w:fldSimple` whose result holds more than runs, such as
 * a link or a bookmark (`simpleFieldRefusesStrike`).
 */
export const TRACKED_SIMPLE_FIELD_REASON =
  'a suggested change cannot remove this field, because its result is more than plain text; switch to editing to change it';
/**
 * Store refusal details that reach the user, as sentences, for a reason too broad to explain
 * itself (`unsupported`).
 */
export const STORE_REJECTION_DETAILS: Readonly<Record<string, string>> = {
  'tracked-control-open-range': TRACKED_CONTROL_OPEN_RANGE_REASON,
  'tracked-simple-field-result': TRACKED_SIMPLE_FIELD_REASON,
};

export function writeRejectionReason(
  reason: string,
  session: Pick<PaginatedSurface['session'], 'settingsRoot' | 'part'>,
  detail?: string
): string {
  if (
    reason === 'unsupported' &&
    detail !== undefined &&
    Object.hasOwn(STORE_REJECTION_DETAILS, detail)
  )
    return STORE_REJECTION_DETAILS[detail]!;
  if (reason !== 'locked') return STORE_REJECTION_REASONS[reason] ?? reason;
  const protection = readDocumentProtection(session.settingsRoot());
  if (!protection.enforced) return lockedContent;
  if (protection.edit === 'comments') return COMMENTS_PROTECTION_REASON;
  if (protection.edit === 'readOnly') return readOnlyReason(session.part());
  return protection.edit === 'forms' ? FORMS_WRITE_REASON : READ_ONLY_PROTECTION_REASON;
}

/** Revision cards and their commands use the same document-wide permission. */
export function reviewChangesLocked(surface: PaginatedSurface | null): boolean {
  return (
    surface !== null &&
    commandProtectionRefusal({ type: 'resolveAllReviewChanges', action: 'accept' }, surface) !==
      null
  );
}

/** Control widgets address a control, so their host gate must not judge the caret's TOC. */
export function createControlWriteRefusal(
  writeRefusal: () => string | null,
  editable: () => boolean
): () => string | null {
  return () => writeRefusal() ?? (editable() ? null : 'the document is read-only');
}
