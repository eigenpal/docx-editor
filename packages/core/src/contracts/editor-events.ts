import type { EditorDropEvent } from './editor-drop.ts';
import type { ResolvedRevisionMarkup } from './revision-markup.ts';
import type { EditorSnapshot } from './editor.ts';
import type { HistoryDiagnostic } from './editor-scope.ts';
import type { EditorDiagnostic } from './diagnostics.ts';
import type { RevisionBatchSkipDetail } from './types.ts';
import type { ReviewRevisionItem } from '../store/store/review-items.ts';

/**
 * An error the engine raised, carrying a machine-readable `code` alongside the message.
 *
 * `code` is optional because an `Error` from deeper down (a parser, a codec) is surfaced as-is
 * rather than wrapped in a fabricated code. The editor's own codes: `invalidTarget` (`attach`
 * cannot mount there), `unsupported` (a source it refuses to open), and `hostCallback` (a host
 * callback such as a bookmark mark's `decorate` threw; the editor kept its default behavior).
 */
export interface EditorError extends Error {
  readonly code?: string;
}

/**
 * What `editor.on(...)` can be subscribed to, and what each handler receives.
 *
 * These are PUSH notifications and are not interchangeable with reading `snapshot()`: a snapshot
 * read cannot observe an event that was never emitted, which is why adapter behaviour is asserted
 * against these rather than against the snapshot.
 */
export interface EditorEvents {
  /**
   * An explicit request to open an external hyperlink, after URL checks.
   * Call `preventDefault()` synchronously to handle navigation in the host or cancel it.
   * With no intervention the editor opens `href` alone.
   */
  hyperlinkNavigate: (request: {
    readonly href: string;
    /** Untrusted text from w:docLocation. The host decides how to locate it in the target. */
    readonly docLocation?: string;
    readonly defaultPrevented: boolean;
    preventDefault(): void;
  }) => void;
  /** Accept a custom drag with synchronous `event.preventDefault()`. */
  dragOver: (event: EditorDropEvent) => void;
  /** Handle a custom drop with synchronous `event.preventDefault()` before asynchronous work. */
  drop: (event: EditorDropEvent) => void;
  /** Local viewer preferences changed through the API or review dialog. */
  revisionMarkupChange: (settings: ResolvedRevisionMarkup) => void;
  /**
   * A document mutation committed, with the ids it touched. A local handler runs after the edit
   * completes. If it throws, the edit stays committed. A command that flushes buffered typing
   * and then commits receives a typing listener's error after both edits finish. A command
   * that makes no edit can leave the error to report as uncaught. If a listener throws while
   * handling a peer's update, the receiver reports that error as uncaught and stays editable.
   */
  change: (change: DocumentChange) => void;
  /**
   * A committed change added, changed, or deleted paragraphs. The ids are the `blockId`s that
   * `getParagraphs()` lists, across every story: body, tables, content controls, headers,
   * footers, notes, and text boxes. Re-check only these paragraphs instead of the whole
   * document.
   *
   * It fires once per commit, after the `change` event of the same commit, and only when at
   * least one list is not empty. It never fires for a selection, view, or highlight change.
   * `source` is `'remote'` for a change applied from a collaboration peer, and `'local'` for
   * every other commit, including undo and redo.
   *
   * The `replaceDocument` command is an undoable edit, so it fires: the paragraphs it removes
   * are in `deleted`, and the paragraphs it brings are in `added` or `changed`. `load()`, a
   * refresh, and a recovery do not fire it: the `change` event reports them with `source`,
   * and every paragraph needs a check then.
   *
   * @example
   * ```ts
   * editor.on('paragraphsChange', ({ added, changed, deleted }) => {
   *   for (const id of deleted) results.delete(id);
   *   for (const id of [...added, ...changed]) {
   *     const paragraph = editor.getParagraphText(id);
   *     if (paragraph) results.set(id, check(paragraph.acceptedText));
   *   }
   * });
   * ```
   */
  paragraphsChange: (event: ParagraphsChangeEvent) => void;
  /**
   * Observable editor state moved without a document change: the selection or its derived
   * formatting, the armed typing format, the open header or footer, the collaboration
   * session's status, or the page count when pages finish laying out in the background. It
   * also fires when a relayout changes the mark of the open note (`getNoteDisplayMark`), for
   * example after a font loads in a document whose notes restart on each page.
   */
  selectionChange: (snapshot: EditorSnapshot) => void;
  error: (error: EditorError) => void;
  historyDiagnostic: (diagnostic: HistoryDiagnostic) => void;
  /**
   * An anonymous diagnostic: a document opened or failed to open, an edit or a tracked change
   * was refused, a font failed. Carries stable codes and bucketed numbers, never document
   * content, so a handler may send it to an error tracker as it is.
   *
   * A document passed at construction opens before a host can subscribe. To see that open,
   * register a module with `onDiagnostic` instead.
   *
   * @example
   * ```ts
   * editor.on('diagnostic', (event) => {
   *   if (event.kind === 'edit.rejected') console.warn(explainDiagnostic(event.code).hint);
   * });
   * ```
   */
  diagnostic: (event: EditorDiagnostic) => void;
  /**
   * An explicit request landed on a review item, and its card or balloon should open.
   *
   * Fires each time Next Change or Previous Change lands (`source: 'navigate'`), and each time
   * `setActiveReviewItem(key, { announce: true })` succeeds (`source: 'host'`). It fires again
   * when the item was already active, so a card the reader closed can open again.
   *
   * It does not fire for a caret move, a click in the page, a dismissal (`key` of `null`), a
   * refused activation, or `setActiveReviewItem(key)` without `announce: true`. A remote edit in a
   * collaboration session never fires it: it is a local view event.
   *
   * @example
   * ```ts
   * editor.on('reviewItemReveal', ({ key, source }) => {
   *   openMyBalloon(key); // `source` is 'navigate' or 'host'
   * });
   * ```
   */
  reviewItemReveal: (event: ReviewItemRevealEvent) => void;
  /**
   * An accept-all or reject-all decision committed: from the toolbar, the menu, or
   * `exec()` with `resolveAllReviewChanges`, `acceptAllRevisions`, or `rejectAllRevisions`.
   * `action` is `'accept'` or `'reject'` for all three. `skipped` names the changes it left pending,
   * so a host can say why they stay. A remote decision in a collaboration session never fires
   * it: it is a local event.
   *
   * @example
   * ```ts
   * editor.on('reviewChangesResolved', ({ skipped }) => {
   *   if (skipped.length) showNotice(`${skipped.length} changes stay pending`);
   * });
   * ```
   */
  reviewChangesResolved: (event: ReviewChangesResolvedEvent) => void;
  /**
   * A local edit accepted or rejected tracked changes, or an undo or redo moved such a
   * decision. It fires once for each decision, however it was made: a card, the toolbar, a menu, `acceptReviewItem`, `rejectReviewItem`,
   * `deleteReviewItem`, `exec()`, or the editing API. `changes` names every change that left
   * the document, with its outcome.
   *
   * `decisionId` stays the same when the decision is undone and redone, so a host can match the
   * three phases. A decision that was made while nothing listened to this event is not
   * reported when it is undone.
   *
   * It does not fire for a refused decision or for one that changed nothing. A remote edit in a
   * collaboration session never fires it, and neither does a remote undo.
   *
   * @example
   * ```ts
   * editor.on('reviewDecision', ({ decisionId, phase, changes }) => {
   *   if (phase !== 'decided') return markChanges(decisionId, phase, changes);
   *   for (const { item, outcome } of changes) {
   *     log(decisionId, `${outcome} ${item.revisionKind} by ${item.author}: ${item.text}`);
   *   }
   * });
   * ```
   */
  reviewDecision: (event: ReviewDecisionEvent) => void;
  /**
   * The editor's pages are now in another document: it was attached for the first time, moved
   * into another element or window, detached (`document` is `null`), or found its element
   * moved to another window by the host. Custom chrome that listens on the editor's document
   * or measures its window re-binds here.
   *
   * @example
   * ```ts
   * editor.on('hostChange', ({ document }) => {
   *   stopShortcuts?.();
   *   stopShortcuts = document ? listenForShortcuts(document) : undefined;
   * });
   * ```
   */
  hostChange: (event: EditorHostChange) => void;
  /**
   * The editor refused a reader's action and changed nothing: a key, typing, a clipboard
   * action, or a table control in the pages, or an `exec()` call outside an editing API batch. The packaged chrome
   * shows it in `DocxEditor.RefusalNotice`, and the editor announces it through its own polite
   * live region.
   *
   * It does not fire while a write lock is set (`snapshot().writeLock`), because the write-lock
   * notice already says why. It does not fire for a refusal that only says there was nothing
   * to do, such as `nothing to undo`, or for a picture or chart clipboard refusal, which the
   * packaged chrome shows in a dialog.
   *
   * @example
   * ```ts
   * editor.on('refusal', ({ reason }) => {
   *   showStatus(localizeDisabledReason(reason, t));
   * });
   * ```
   */
  refusal: (event: EditorRefusalEvent) => void;
}

/**
 * The payload of the `refusal` event.
 *
 * @public
 */
export interface EditorRefusalEvent {
  /**
   * The engine's reason, in English, such as `'this content is locked'`. Translate it with
   * `localizeDisabledReason` from `@docx-editor.dev/i18n`.
   */
  readonly reason: string;
  /**
   * `'input'` for a key, typing, a clipboard action, or a table control in the pages, such as
   * a row grip drag. `'command'` for an `exec()` call, such as a toolbar button.
   */
  readonly source: 'input' | 'command';
}

/**
 * The payload of the `paragraphsChange` event. Each id appears in at most one list.
 *
 * @public
 */
export interface ParagraphsChangeEvent {
  /** Paragraphs that the change created, such as the new half of a split paragraph. */
  readonly added: readonly string[];
  /**
   * Paragraphs that still exist with the same id and whose text, properties, or content can
   * differ. A paragraph that holds a changed text box can be listed with the text box
   * paragraph. A change to the document styles lists every paragraph.
   */
  readonly changed: readonly string[];
  /** Paragraphs that the change removed, such as the second paragraph of a merge. */
  readonly deleted: readonly string[];
  /** `'remote'` for a change from a collaboration peer, `'local'` for every other commit. */
  readonly source: 'local' | 'remote';
  /** Package revision after the change, the same number as the `change` event's `revision`. */
  readonly revision: number;
}

/**
 * The payload of the `hostChange` event.
 *
 * @public
 */
export interface EditorHostChange {
  /** The document the pages are mounted in now, or `null` while the editor is detached. */
  readonly document: EditorHostDocument | null;
}

/**
 * The DOM `Document`, wherever DOM types are loaded (every browser host).
 *
 * Read from `globalThis` rather than named, so this contract also compiles in the engine's
 * DOM-free lanes and on servers, where it falls back to `object`.
 *
 * @public
 */
export type EditorHostDocument = typeof globalThis extends { readonly document: infer D }
  ? D
  : object;

/**
 * The payload of the `reviewItemReveal` event.
 *
 * @public
 */
export interface ReviewItemRevealEvent {
  /**
   * The key of the review item to open, as `getReviewItems({ pairReplacements: false })`
   * lists it, so for a replacement this is the key of its deletion or its insertion. Next
   * Change and Previous Change stop once on a replacement and report its deletion's key,
   * with the pair's key in {@link ReviewItemRevealEvent.pairKey}. `setActiveReviewItem`
   * reports the key it was given, so a call with a pair's key reports that key here and in
   * {@link ReviewItemRevealEvent.pairKey}.
   */
  readonly key: string;
  /**
   * The key that `getReviewItems()` gives the replacement this item belongs to, since it
   * pairs replacements by default. Present only when the item is a paired replacement or one
   * half of one. A host that reads the default list opens `pairKey ?? key`.
   */
  readonly pairKey?: string;
  /**
   * What asked for the item. `'navigate'` is Next Change or Previous Change, from the menu,
   * the toolbar, a shortcut, or `exec({ type: 'navigateReviewChange' })`. `'host'` is a call
   * to `setActiveReviewItem` (and so `useReview().setActive`) with `announce: true`.
   */
  readonly source: ReviewItemRevealSource;
}

/**
 * The payload of the `reviewChangesResolved` event.
 *
 * @public
 */
export interface ReviewChangesResolvedEvent {
  /** Whether the decision accepted or rejected the changes. */
  readonly action: 'accept' | 'reject';
  /** How many listed changes it resolved. The `exec` result lists them in `revisions.resolved`. */
  readonly resolvedCount: number;
  /**
   * The listed changes it left pending, with why: `'retained-structure'` for a row that stays
   * to keep a nested table, `'incomplete-group'` for a change that would also resolve one the
   * selection leaves out, `'unsupported-revision'` for a structure the engine cannot resolve,
   * and `'unknown-revision'` for a key that no longer names a change. `reviewCodeOfSkip(skip)`
   * gives each entry's review code, with its `detail`.
   */
  readonly skipped: readonly {
    /** The skipped change's key, as `getReviewItems({ pairReplacements: false })` lists it. */
    readonly key: string;
    /** The key of the replacement it is one half of, as the default `getReviewItems()` lists it. */
    readonly pairKey?: string;
    readonly reason:
      'unsupported-revision' | 'incomplete-group' | 'retained-structure' | 'unknown-revision';
    /** Which condition kept it, such as `'locked-content'` (a content lock) or `'bound-content'` (a data binding). */
    readonly detail?: RevisionBatchSkipDetail;
  }[];
}

/**
 * The payload of the `reviewDecision` event.
 *
 * @public
 */
export interface ReviewDecisionEvent {
  /**
   * Identifies the decision. An undo and a redo of the decision carry the same id. It is unique
   * across editors, so the participants of a collaboration session can write to one log.
   */
  readonly decisionId: string;
  /**
   * `'decided'` when the changes were accepted or rejected, `'undone'` when an undo took the
   * decision back, and `'redone'` when a redo made it again.
   */
  readonly phase: 'decided' | 'undone' | 'redone';
  /**
   * The changes that this phase moved, in the order of the review queue. For `'undone'`, those
   * that are pending again, and for `'redone'`, those that left again. In a collaboration
   * session that can be fewer than were decided, or none, because another participant can
   * remove or decide the same content meanwhile.
   */
  readonly changes: readonly ReviewDecisionChange[];
}

/**
 * One tracked change that a decision took out of the review queue. A change that lost a part
 * and is still pending is not listed.
 *
 * @public
 */
export interface ReviewDecisionChange {
  /**
   * The key of the change, as the default `getReviewItems()` listed it before the decision. A
   * replacement is one change here when both halves had the same decision. Otherwise each half
   * is listed by its own key, with `pairKey`.
   */
  readonly key: string;
  /** The key of the replacement, when the change is one or was half of one. */
  readonly pairKey?: string;
  /**
   * The change as it was before the decision: its author, date, `revisionKind`, `text`,
   * `replacedText`, and Word addresses. `ranges` point into the document before the decision.
   */
  readonly item: ReviewRevisionItem;
  /**
   * What happened to the change. A change whose content went away with another change, such as a
   * suggestion inside a rejected insertion or an accepted deletion, counts as `'rejected'`.
   */
  readonly outcome: 'accepted' | 'rejected';
  /**
   * True when the decision named this change or asked for every change. False when the change
   * went as a consequence, such as the other half of a move or a suggestion inside a rejected
   * insertion.
   */
  readonly requested: boolean;
}

/** What asked to reveal a review item. See {@link ReviewItemRevealEvent.source}. @public */
export type ReviewItemRevealSource = 'navigate' | 'host';

/**
 * The payload of the `change` event / `onChange`. It carries revision + identity
 * deltas, NOT serialized bytes: serializing a whole DOCX on every keystroke would
 * be prohibitive for large documents. Call `save()` to get bytes on demand.
 */
export interface DocumentChange {
  /** Replacement events must not start another external processing request. Absent for edits. */
  readonly source?: 'load' | 'refresh' | 'recovery';
  /** Package revision after this change — `getDocumentHandle()`'s number, monotonic. */
  readonly revision: number;
  /** Block ids created/deleted/edited by this change, when the engine reports them. */
  readonly created?: readonly string[];
  readonly deleted?: readonly string[];
  readonly dirty?: readonly string[];
}
