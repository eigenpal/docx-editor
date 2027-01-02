/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
/**
 * Comments and notes an undo takes out of their part stay out on every replica.
 *
 * An undo of an insert removes the record's listing and keeps the record, so a redo can list
 * it again. A comment or note no parent lists looks, to every replica, like one a concurrent
 * edit lost, and the materializer gives it an edge back into its part, which brings an undone
 * comment back. Only the replica that undid knows the difference, so it marks the records
 * the undo unlisted, keeps their IDs on the step it pushes to the redo stack, and the redo of
 * that step clears exactly those marks.
 */
import * as Y from 'yjs';
import { stepWrites, keepProofStateDirty } from './undo-step-writes.ts';
import { asLogicalId, type LogicalId } from './identity.ts';
import { canRedoJoin, redoJoinAnchor } from './empty-join-anchor.ts';
import type { PackageMaterializer } from './materialize.ts';
import { captureCoveredCells, carryOmissions, canOmitCells } from './history-cell-merge.ts';
import {
  keepRemovedStories,
  carryRemovedStories,
  canDeleteStories,
} from './history-removed-content.ts';
import { hasQueuedTyping, separateQueuedTyping } from './queued-text-history.ts';
import type { DocumentRegistry } from './registry.ts';
import { followShownValues } from './control-value-attributes.ts';
import { hideReturnedPrompts, promptsOff } from './control-returned-prompts.ts';
import { collapseBesidePutBack } from './control-value-copies.ts';
import { markRestoredText, RESTORE_ORIGIN } from './paragraph-text-restore.ts';
import { FIRST_STATE, recordRestoredOutsideStrikes } from './paragraph-text-restored-strikes.ts';
import { relistSplitEntries } from './split-points.ts';
import {
  commentStepOf,
  isNoteSeparator,
  isStyle,
  undoKeepsCommentContent,
  undoKeepsSharedParts,
  type StepClocks,
} from './undo-replied-comment.ts';
import { stepRemovesOthersHeaderEdits } from './undo-created-parts.ts';
import {
  isElementRecord,
  isNodeMap,
  NODE_UNDONE_FIELD,
  readNodeShell,
  type ElementRecord,
} from './schema.ts';
import {
  markPicturesUndone,
  picturesOfStep,
  restorePictures,
  stylesNamedBefore,
  undoKeepsPictures,
  type KeptPictures,
} from './undo-shared-resources.ts';
import { textDeletionsOf, type DeletedRun } from './paragraph-text-deletions.ts';
import {
  columnsOfStep,
  removeColumnCopies,
  restoreColumnCopies,
  type ColumnCopy,
  type StepColumns,
  type SuggestedColumn,
} from './undo-column-copies.ts';
import { removeStrandedCopies, undoneTexts, type UndoneText } from './undo-stranded-copies.ts';
import { deleteSetRuns, fieldOf, itemsIn, structAt } from './yjs-items.ts';
import { textMarksOf } from './paragraph-text-marks.ts';
import { withdrawnAnchor } from './history-withdrawn-anchor.ts';
import { keepTypedFormats, typedFormats, type TypedFormat } from './undone-typed-format.ts';
import { clearStaleRunProperties, INLINE_FIELD } from './paragraph-text.ts';
import { whileSteppingReplaced, whileUndoingCreations } from './undo-delete-filter.ts';
import {
  OWN_JOINS,
  restoreLostTombstones,
  ownDeletedRecords,
  redoRefusedDeletes,
  type RedoJoin,
} from './tombstone-guard.ts';
import { noteUndoneParagraphTargets, undoKeeps } from './undo-unlisted-text.ts';
import {
  carryCreatedNodes,
  createdNodes,
  holdNodes,
  isWithdrawn,
  returnNodes,
  withdrawRelistedNodes,
  withCopiedCells,
  withdrawNodes,
} from './undo-withdrawn-nodes.ts';
import {
  deletedProposals,
  proposalCopies,
  relistUndoneProposals,
  removeProposalCopies,
  removeStaleProposals,
  restoreProposalCopies,
  restoreRelisted,
  staleRestoredProposals,
  undoKeepsCarried,
  undoKeepsProperties,
  undoneProposals,
  type ProposalCopy,
  type RelistedProposal,
  type StaleProposal,
  type UndoneProposal,
} from './undo-kept-properties.ts';

/**
 * The part members a part always lists. Numbering definitions are not among them: concurrent
 * list edits leave them loose by design, and the repair is how they show. A comment's thread
 * record (`w15:commentEx`) is one: an undo that removes it must not see it adopted back. A
 * style is one too: its mark lets it show while content names it (`undone-resources.ts`). The
 * separators of a notes part are not: the other notes in the part need them.
 */
const LISTED_MEMBERS = new Set(['comment', 'commentEx', 'footnote', 'endnote']);

function isListedMember(record: ElementRecord): boolean {
  if (LISTED_MEMBERS.has(record.localName)) return !isNoteSeparator(record);
  return isStyle(record);
}

/** An item either rule keeps, or null when neither keeps any. */
function eitherKeeps(
  first: ((item: Y.Item) => boolean) | null,
  second: ((item: Y.Item) => boolean) | null
): ((item: Y.Item) => boolean) | null {
  if (!first || !second) return first ?? second;
  return (item) => first(item) || second(item);
}

/** The meta key under which a history step keeps the pictures its undo left in shared state. */
const PICTURES = 'docx-kept-pictures';
/** The styles that a history step removes on undo with no mark (`stylesNamedBefore`). */
const UNMARKED = 'docx-unmarked-styles';
/** The meta key under which a history step keeps the records its undo marked. */
const MARKED = 'docx-undone-records';

interface StackItemShape {
  readonly meta: Map<unknown, unknown>;
}

/** A history step as Yjs records it: what it inserted and what it deleted. */
type YjsStep = StackItemShape & { readonly insertions?: unknown; readonly deletions?: unknown };

export function markUndoneRecords(
  registry: DocumentRegistry,
  direction: 'undo' | 'redo',
  item: unknown,
  unlisted: readonly LogicalId[],
  repair: (write: () => void) => void
): void {
  const meta = (item as StackItemShape | undefined)?.meta;
  const marked =
    direction === 'undo'
      ? unlisted.filter((id) => {
          const record = registry.record(id);
          return (
            isNodeMap(registry.schema.nodes.get(id)) &&
            !registry.isTombstoned(id) &&
            !!record &&
            isElementRecord(record) &&
            isListedMember(record)
          );
        })
      : [];
  const cleared =
    direction === 'redo' ? ((meta?.get(MARKED) as readonly LogicalId[] | undefined) ?? []) : [];
  if (direction === 'undo') meta?.set(MARKED, marked);
  if (marked.length === 0 && cleared.length === 0) return;
  // The marks follow the history step; no undo stack tracks them.
  repair(() => {
    for (const id of marked) registry.schema.nodes.get(id)?.set(NODE_UNDONE_FIELD, true);
    for (const id of cleared) {
      const record = registry.schema.nodes.get(id);
      if (isNodeMap(record) && record.has(NODE_UNDONE_FIELD)) record.delete(NODE_UNDONE_FIELD);
    }
  });
}

/** The deleted runs whose copies the undo of a step hides. */
const COPY_RUNS = 'docx-copy-runs';
/** The deletion records the undo that pushed this redo step wrote. */
const HIDDEN_KEYS = 'docx-hidden-copies';
/** The meta key under which a redo step keeps the proposals its undo relisted. */
const RELISTED = 'docx-relisted-proposals';
/** On an undo's redo step: the copies of the undone split's proposals the undo unlisted. */
const REMOVED_COPIES = 'docx-removed-proposal-copies';
/** On an undo's redo step: what the undo took out of later rows with a suggested column. */
const REMOVED_COLUMN_COPIES = 'docx-removed-column-copies';
/** On an undo's redo step: the suggested columns that cross the rows the undo removed. */
const CROSSED_COLUMNS = 'docx-crossed-columns';
/** The proposals on paragraphs a step listed and deleted, kept through undo and redo. */
const DELETED_PROPOSALS = 'docx-deleted-proposals';
/** A step with nothing for Yjs to reverse: only copies to hide or show again. */
const COPIES_ONLY = 'docx-copies-only';
/** The nodes whose deletion the undo that pushed this redo step took back. */
const OWN_DELETES = 'docx-own-deletes';
/** A step that a host undo group collected: one undo reverts it and nothing older. */
const GROUP_STEP = 'docx-undo-group';

/** Mark `item` as the step of a host undo group. */
export function markGroupStep(item: { readonly meta: Map<unknown, unknown> }): void {
  item.meta.set(GROUP_STEP, true);
}

/** Keep both ends of a cell move while the local step is on either history stack. */
const MOVED_CELLS = 'docx-moved-cells';
const TABLE_NODES = new Set(['tableCell', 'tableRow', 'table']);

interface CellMoves {
  readonly cells: Set<LogicalId>;
  readonly created: Set<LogicalId>;
}

/** Match local deletions to the history step that owns them. */
export function reconcileTombstones(
  transaction: Y.Transaction,
  registry: DocumentRegistry,
  history: Y.UndoManager,
  localEdit: boolean
): void {
  restoreLostTombstones(
    transaction,
    registry.schema.nodes,
    history,
    localEdit ? markCellMove : undefined
  );
  withdrawRelistedNodes(transaction, registry, history);
  const step = localEdit && history.undoStack.at(-1);
  // A no-op above this step must not let Yjs redo the deletion without a check.
  if (step) {
    const moves = step.meta.get(MOVED_CELLS) as CellMoves | undefined;
    const stories = keepRemovedStories(transaction, registry, step);
    if (captureCoveredCells(transaction, registry, step, moves?.cells) || stories)
      markGroupStep(step);
  }
}

function markCellMove(step: StackItemShape, from: LogicalId, to: LogicalId): void {
  let moves = step.meta.get(MOVED_CELLS) as CellMoves | undefined;
  if (!moves) {
    moves = { cells: new Set(), created: new Set() };
    step.meta.set(MOVED_CELLS, moves);
    // Never let Yjs skip a no-op above this step and redo the move without checking it.
    markGroupStep(step);
  }
  moves.cells.add(from);
  moves.cells.add(to);
}

/**
 * A merge moves paragraphs (w:p, CT_P, ECMA-376 Part 1 §17.3.1.22) between
 * cells (w:tc, CT_Tc, §17.4.65). Redo must neither hide text in a deleted
 * destination nor restore text from a deleted source. A row (w:tr, CT_Row,
 * §17.4.78) or table (w:tbl, CT_Tbl, §17.4.37) can disappear while its
 * cells stay live. A peer's merge, however, can retain them in another cell.
 */
export function canRedoStep(
  registry: DocumentRegistry,
  history: HistoryStack,
  view: PackageMaterializer
): boolean {
  const step = history.redoStack.at(-1);
  if (!step || !canRedoJoins(registry, step)) return false;
  const deleted = runsOf<string>(step, OWN_DELETES);
  if (
    !canDeleteStories(step, registry, view, deleted) ||
    !canOmitCells(step, view, registry, deleted)
  )
    return false;
  const moves = step.meta.get(MOVED_CELLS) as CellMoves | undefined;
  if (!moves) return true;
  // Visit each shared ancestor once. A repeat on the same path is a cycle.
  const visited = new Map<LogicalId, LogicalId>();
  for (const cell of moves.cells) {
    let id: LogicalId | null = cell;
    for (let depth = 0; id !== null; depth++) {
      const first = visited.get(id);
      if (first === cell) return false;
      if (first !== undefined) break;
      if (depth >= registry.limits.maxTreeDepth || !registry.hasNode(id)) return false;
      visited.set(id, cell);
      // The redo takes back the deletion that the undo wrote on a node it took out.
      if (registry.isTombstoned(id) && !isWithdrawn(registry, history, id)) {
        id = registry.replacedByOf(id);
        if (id === null) return false;
      } else {
        const parent: LogicalId | null = registry.parentOf(id);
        if (parent === null && !moves.created.has(id)) {
          // Undo of an insertion unlists the records without deleting them.
          // Only the step that created them can restore their listing.
          const node = registry.schema.nodes.get(id);
          if (!isNodeMap(node) || TABLE_NODES.has(readNodeShell(node).kind)) return false;
        }
        id = parent;
      }
    }
  }
  return true;
}

/** Drop an unsafe header or footer undo before any history write. */
export function prepareUndoStep(registry: DocumentRegistry, history: HistoryStack): boolean {
  const step = history.undoStack.at(-1);
  if (!step) return false;
  // Never remove a new header or footer after a peer edits it.
  if (!stepRemovesOthersHeaderEdits(registry.schema, step, registry.doc.clientID)) return true;
  history.undoStack.pop();
  return false;
}

/** Set on a step that holds one journal, which created a comment (`undo-replied-comment.ts`). */
const COMMENT_STEP = 'docx-comment-step';
/** The comments, thread entries, and notes that a step created, kept through undo and redo. */
const STEP_MEMBERS = 'docx-step-members';

/** The clock of each client when a comment step was captured, kept through undo and redo. */
const STEP_SINCE = 'docx-comment-step-since';

/**
 * Mark `item` as a step that holds a new comment and nothing else.
 *
 * It is stepped alone, as the step of a group is: an undo of an emptied step above it does not
 * pass on into it, so the checks for a comment with a reply always run on its own undo. `doc`
 * gives the clocks at this moment: a record that a client wrote before them is older than the
 * comment, so it is no reply to it.
 */
export function markCommentStep(item: { readonly meta: Map<unknown, unknown> }, doc: Y.Doc): void {
  item.meta.set(COMMENT_STEP, true);
  const since: Record<string, number> = {};
  for (const client of doc.store.clients.keys()) since[client] = Y.getState(doc.store, client);
  item.meta.set(STEP_SINCE, since);
  markGroupStep(item);
}

/**
 * Another journal joined `item`: it no longer holds a comment and nothing else. The step also
 * stops being stepped alone, unless a host undo group holds it (`inGroup`).
 */
export function unmarkCommentStep(
  item: { readonly meta: Map<unknown, unknown> },
  inGroup: boolean
): void {
  if (!item.meta.delete(COMMENT_STEP)) return;
  item.meta.delete(STEP_SINCE);
  if (!inGroup) item.meta.delete(GROUP_STEP);
}

type HistoryStep = Y.UndoManager['undoStack'][number];

interface HistoryStack {
  readonly undoStack: HistoryStep[];
  readonly redoStack: HistoryStep[];
  currStackItem: Y.UndoManager['currStackItem'];
  /** The step Yjs reverted, or null. */
  undo(): unknown;
  redo(): unknown;
  stopCapturing(): void;
}

/**
 * Repairs what an undo or redo step restored, after Yjs wrote it. `from` is this client's clock
 * before the step: split text anchors, restored text marks and split entries written since
 * then are put back the way the step's peers read them. `step` is the step Yjs reverted, or
 * null: restored text stays out of a strike that was not there when the step was made.
 */
export function repairRestored(
  registry: DocumentRegistry,
  doc: Y.Doc,
  from: number,
  step: unknown
): void {
  registry.normalizeRestoredSplitTextAnchors();
  markRestoredText(doc, from);
  doc.transact(() => {
    recordRestoredOutsideStrikes(doc, from, step);
    relistSplitEntries(doc, (id) => registry.schema.nodes.get(id), from);
  }, RESTORE_ORIGIN);
}

function joinsOf(step: StackItemShape | undefined) {
  return step?.meta.get(OWN_JOINS) as ReadonlyMap<string, RedoJoin> | undefined;
}

/** A missing destination would hide the restored paragraph's text. Leave the entire step for a retry. */
function canRedoJoins(registry: DocumentRegistry, step: StackItemShape): boolean {
  const joins = joinsOf(step);
  if (!joins) return true;
  for (const [id, { survivor, joinedAfter }] of joins) {
    if (!canRedoJoin(registry, asLogicalId(id), survivor, joinedAfter)) return false;
  }
  return true;
}

/** Read the original sides of the break before Yjs removes it again. */
function joinsForRedo(registry: DocumentRegistry, step: StackItemShape | undefined) {
  const joins = joinsOf(step);
  if (!joins) return;
  let updated: Map<string, RedoJoin> | undefined;
  for (const [id, join] of joins) {
    const { survivor, joinedAfter } = join;
    const next = redoJoinAnchor(registry, asLogicalId(id), survivor, joinedAfter);
    if (next !== joinedAfter) {
      (updated ??= new Map(joins)).set(id, { survivor, joinedAfter: next });
    }
  }
  return updated ?? joins;
}

/**
 * Undo or redo one step, with what only the stepping replica knows.
 *
 * A peer's Enter or join before typed text moves it: the moved paragraph shows copies of the
 * typed characters and deletes the originals. Yjs then has nothing left to reverse for the
 * typing: it skipped the step and undid an older one, while the copies stayed. So an undo
 * first finds the copies of the characters its step typed. It records those characters as
 * deleted, as a deletion does, and every replica hides their copies. A step with nothing
 * else to reverse is popped here, not by Yjs. The redo step keeps the records, and its redo
 * withdraws them, so the text shows again; the undo step that redo pushes keeps the
 * characters, so the next undo hides them again.
 */
export function stepHistory(
  registry: DocumentRegistry,
  history: HistoryStack,
  direction: 'undo' | 'redo',
  /** Runs after the step, with the step Yjs reverted, or null when Yjs reverted none. */
  afterStep: (stepped: unknown) => void,
  /**
   * Whether a reply that is not one of `comments` names one of them as its parent. Asked only
   * for an undo of a step that holds a new comment and nothing else
   * (`undo-replied-comment.ts`). `since` holds each client's clock when the step was captured.
   */
  repliedTo: (comments: ReadonlySet<string>, since: StepClocks) => boolean,
  interruptedPop: (item: Y.UndoManager['undoStack'][number]) => void
): void {
  const stack = direction === 'undo' ? history.undoStack : history.redoStack;
  const opposite = direction === 'undo' ? history.redoStack : history.undoStack;
  const popped = stack[stack.length - 1];
  if (popped) separateQueuedTyping(registry, popped);
  const giveShownValuesTheirAttributes = followShownValues(registry);
  const from = Y.getState(registry.doc.store, registry.doc.clientID);
  let writes = direction === 'undo' ? stepWrites(registry, popped) : null;
  const created = writes?.created ?? new Set<string>();
  // A redo lists a kept record again and creates none, so the step it pushes takes the list of
  // the comments, thread entries, and notes of the step it restores.
  const moves = popped?.meta.get(MOVED_CELLS) as CellMoves | undefined;
  const members = new Set<LogicalId>((popped?.meta.get(STEP_MEMBERS) as LogicalId[]) ?? []);
  for (const id of created) {
    const record = registry.record(id as LogicalId);
    if (!record || !isElementRecord(record)) continue;
    if (isListedMember(record)) members.add(id as LogicalId);
    // Retain only moved cells and the rows or tables the group can restore.
    if (
      moves &&
      (moves.cells.has(record.logicalId) || record.kind === 'tableRow' || record.kind === 'table')
    ) {
      moves.created.add(record.logicalId);
    }
  }
  let nodes = createdNodes(registry, popped, created);
  const commentStep = popped?.meta.get(COMMENT_STEP) === true;
  const comments =
    direction === 'undo' && commentStep
      ? commentStepOf(registry, popped as YjsStep | undefined, members)
      : null;
  const since = (popped?.meta.get(STEP_SINCE) as StepClocks | undefined) ?? {};
  if (comments && (comments.deletedByOthers || repliedTo(comments.comments, since))) {
    // Another participant replied to the comment of this step, or deleted it: the step goes and
    // changes nothing.
    stack.pop();
    history.stopCapturing();
    return;
  }
  // The content of a comment that the step created stays in its records
  // (`undoKeepsCommentContent`), so the undo records none of its characters as deleted.
  const commentContent =
    direction === 'undo' ? undoKeepsCommentContent(registry, created, commentStep) : null;
  const runs =
    direction === 'undo'
      ? copiesOf(registry, popped, commentContent)
      : (runsOf<DeletedRun>(popped, COPY_RUNS) ?? []);
  // A later undo of the step finds the styles it created in `popped` no more.
  const unmarked =
    (popped?.meta.get(UNMARKED) as ReadonlySet<string> | undefined) ??
    stylesNamedBefore(registry, created, popped?.meta.get(FIRST_STATE));
  const pictures =
    (popped?.meta.get(PICTURES) as KeptPictures | undefined) ??
    (direction === 'undo' ? picturesOfStep(registry, popped as YjsStep | undefined) : null);
  const before = opposite.length;
  const valued = promptsOff(registry, textsOfStep(registry, popped));
  // The nodes the step's own deletion writes name: the redo deletes them again, whatever a
  // peer wrote over those writes meanwhile (`tombstone-guard.ts`).
  const ownDeletes =
    direction === 'undo'
      ? ownDeletedRecords(registry.doc, registry.schema.nodes, popped as YjsStep | undefined)
      : (runsOf<string>(popped, OWN_DELETES) ?? []);
  const joins = direction === 'undo' ? joinsOf(popped) : joinsForRedo(registry, popped);
  // A step for copies alone that Yjs later merged an edit into has that edit to reverse too.
  const copiesOnly = popped?.meta.get(COPIES_ONLY) === true && changesOf(popped) === 0;
  // Yjs pops steps until one changes something. When other participants already removed
  // everything a step wrote, that would revert older steps too. A group's step must never
  // be reverted that way: a group step is stepped alone, and with nothing left to reverse
  // it is popped and changes nothing. A join also needs its own turn so that
  // Redo checks its destination, even after a peer supersedes another edit.
  const alone = popped !== undefined && mustStepAlone(popped);
  let proposals: readonly UndoneProposal[] = [];
  let texts: readonly UndoneText[] = [];
  let copies: readonly ProposalCopy[] = [];
  let columns: StepColumns = { suggested: [], crossed: [] };
  let stale: readonly StaleProposal[] = [];
  let deleted = runsOf<string>(popped, DELETED_PROPOSALS) ?? [];
  let formatted: ReadonlySet<Y.Text> = new Set();
  let typed: readonly TypedFormat[] = [];
  let stepped: unknown = null;
  let interruption: { error: unknown } | undefined;
  if (copiesOnly || (runs.length > 0 && nothingElse(registry, popped))) {
    stack.pop();
  } else {
    const below = stack.splice(0, alone ? stack.length - 1 : stepsToSetAside(stack));
    try {
      if (direction === 'undo') {
        proposals = undoneProposals(registry, popped);
        texts = undoneTexts(registry, popped);
        copies = proposalCopies(registry, popped);
        columns = columnsOfStep(registry, popped);
        deleted = [...new Set([...deleted, ...deletedProposals(registry, popped)])];
        stale = staleRestoredProposals(registry, popped, deleted);
        formatted = textsOfStep(registry, popped);
        typed = typedFormats(registry.doc, formatted, (popped as YjsStep | undefined)?.insertions);
        noteUndoneParagraphTargets(registry.doc, registry.schema.nodes, popped, (write) =>
          registry.doc.transact(write, RESTORE_ORIGIN)
        );
        if (nodes.length > 0) {
          registry.doc.transact(
            () => withdrawNodes(registry, history, popped, nodes),
            RESTORE_ORIGIN
          );
        }
        whileUndoingCreations(
          registry.schema,
          created,
          () =>
            whileSteppingReplaced(
              registry.doc,
              registry.schema,
              popped as YjsStep | undefined,
              () => (stepped = history.undo())
            ),
          eitherKeeps(
            eitherKeeps(
              undoKeeps(
                registry.doc,
                registry.schema.nodes,
                popped,
                (identity) => registry.inline.follow.holdersOf(identity),
                (id) => registry.listingParents(id as LogicalId).length > 0
              ),
              undoKeepsProperties(registry.doc, registry.schema.nodes, popped)
            ),
            eitherKeeps(
              undoKeepsCarried(registry, popped),
              eitherKeeps(
                undoKeepsSharedParts(registry, popped as YjsStep | undefined),
                eitherKeeps(commentContent, undoKeepsPictures(registry, pictures))
              )
            )
          )
        );
      } else
        whileSteppingReplaced(
          registry.doc,
          registry.schema,
          popped as YjsStep | undefined,
          () => (stepped = history.redo())
        );
    } catch (error) {
      // A listener can throw after the pop but before Yjs clears this field.
      // The pop already changed the room. Finish its text repairs exactly once.
      // Otherwise Redo can hide the replacement w:t (CT_Text, ECMA-376 Part 1 §17.3.3.31)
      // and the stale field makes Yjs skip the next pop.
      if (!history.currStackItem) throw error;
      const item = history.currStackItem;
      history.currStackItem = null;
      stepped = item;
      // The manager skipped its popped event. Carry the selection and the local history position.
      if (opposite.length > before) interruptedPop(item);
      interruption = { error };
    } finally {
      if (below.length > 0) {
        const restored = below.concat(stack);
        stack.length = 0;
        for (const step of restored) stack.push(step);
      }
    }
  }
  let pushed = opposite.length > before ? opposite[opposite.length - 1] : undefined;
  // Yjs passes over a step that changed nothing and reverts the one below it.
  const reverted = (stepped as HistoryStep | null) ?? popped;
  if (reverted !== popped) {
    writes = direction === 'undo' ? stepWrites(registry, reverted) : null;
    nodes = createdNodes(registry, reverted, writes?.created ?? []);
  } else nodes = withCopiedCells(nodes, columns.suggested);
  // The restore marks and the deletion records follow the history step in one transaction,
  // so each paragraph they touch reads its text again once, not once per write. No undo
  // stack tracks that transaction.
  repair(() => {
    if (writes?.proof) keepProofStateDirty(registry, writes.proof);
    const removed = removeProposalCopies(registry, copies);
    if (removed.length > 0) {
      pushed ??= pushCopiesOnly(opposite);
      pushed.meta.set(REMOVED_COPIES, removed);
    }
    const removedCells = removeColumnCopies(registry, columns.suggested);
    if (removedCells.length > 0) {
      pushed ??= pushCopiesOnly(opposite);
      pushed.meta.set(REMOVED_COLUMN_COPIES, removedCells);
    }
    if (columns.crossed.length > 0) pushed?.meta.set(CROSSED_COLUMNS, columns.crossed);
    if (pictures && reverted === popped) {
      if (direction === 'undo') markPicturesUndone(registry, pictures);
      else restorePictures(registry, pictures);
      pushed?.meta.set(PICTURES, pictures);
    }
    if (direction === 'undo') holdNodes(registry, history, reverted, nodes);
    else returnNodes(registry, history, nodes);
    removeStaleProposals(registry, stale);
    const relisted = relistUndoneProposals(registry, proposals);
    keepTypedFormats(typed);
    for (const text of formatted) clearStaleRunProperties(text);
    if (relisted.length > 0) {
      pushed ??= pushCopiesOnly(opposite);
      pushed.meta.set(RELISTED, relisted);
    }
    if (direction === 'redo') {
      const back = runsOf<RelistedProposal>(popped, RELISTED);
      if (back) restoreRelisted(registry, back);
      const copied = runsOf<ProposalCopy>(popped, REMOVED_COPIES);
      if (copied) restoreProposalCopies(registry, copied);
      const cells = runsOf<ColumnCopy>(popped, REMOVED_COLUMN_COPIES);
      if (cells) restoreColumnCopies(registry, cells);
      removeColumnCopies(registry, runsOf<SuggestedColumn>(popped, CROSSED_COLUMNS) ?? []);
    }
    afterStep(stepped);
    if (direction === 'redo' && popped) {
      redoRefusedDeletes(
        registry.doc,
        registry.schema.nodes,
        popped as YjsStep,
        ownDeletes,
        () => {
          pushed ??= pushCopiesOnly(opposite);
          return pushed as unknown as { insertions: unknown };
        },
        joins
      );
    }
    if (direction === 'undo' && ownDeletes.length > 0) {
      pushed ??= pushCopiesOnly(opposite);
      pushed.meta.set(OWN_DELETES, ownDeletes);
    }
    if (direction === 'redo') {
      const keys = runsOf<string>(popped, HIDDEN_KEYS);
      if (keys && keys.length > 0) textDeletionsOf(registry.doc).withdraw(keys);
    }
    if (runs.length > 0) {
      pushed ??= pushCopiesOnly(opposite);
      pushed.meta.set(COPY_RUNS, runs);
      if (direction === 'undo') {
        pushed.meta.set(HIDDEN_KEYS, textDeletionsOf(registry.doc).record(runs));
      }
    }
  });
  // Once the restore marks are in, the characters the undo put back follow the text they
  // were typed after, unless a copy a later split left behind shows them.
  if (texts.length > 0) repair(() => removeStrandedCopies(registry, texts));
  repair(() => collapseBesidePutBack(registry, history as unknown as Y.UndoManager, from));
  repair(() =>
    hideReturnedPrompts(registry, valued, () => (pushed ??= pushCopiesOnly(opposite)) as never)
  );
  repair(giveShownValuesTheirAttributes);
  if (alone) {
    // The step that undoes this undo is the group's step too, even when it changes nothing.
    pushed ??= pushCopiesOnly(opposite);
    if (joins) pushed.meta.set(OWN_JOINS, joins);
    if (popped?.meta.get(GROUP_STEP)) markGroupStep(pushed);
    if (moves) pushed.meta.set(MOVED_CELLS, moves);
  }
  if (popped && pushed) {
    pushed.meta.set(UNMARKED, unmarked);
    // A no-op must never skip over the check on the following redo step.
    const stories = carryRemovedStories(popped, pushed, created);
    if (carryOmissions(popped, pushed, created) || stories) markGroupStep(pushed);
  }
  // A record that the step created and also unlisted, as a group that adds a comment and deletes
  // it does, is in no listing for the undo to remove. The undo withdraws its tombstone, so it
  // gets the mark too, or its part would adopt it.
  const unlistedMembers =
    direction === 'undo'
      ? [...members].filter((id) => registry.listingParents(id).length === 0)
      : [];
  if (pushed && members.size > 0) pushed.meta.set(STEP_MEMBERS, [...members]);
  if (pushed && deleted.length > 0) pushed.meta.set(DELETED_PROPOSALS, deleted);
  if (pushed) carryCreatedNodes(pushed, nodes);
  if (pushed && commentStep) {
    pushed.meta.set(COMMENT_STEP, true);
    pushed.meta.set(STEP_SINCE, since);
  }
  markUndoneRecords(
    registry,
    direction,
    direction === 'redo' ? popped : pushed,
    [...registry.takeUnlisted(), ...unlistedMembers].filter((id) => !unmarked.has(id)),
    repair
  );
  // The next edit is a step of its own. Yjs merges an edit made within its capture window into
  // the step on top, and a step this module pushed would take an edit it then never reverses.
  history.stopCapturing();
  if (interruption) throw interruption.error;

  // A listener can throw after a repair callback completed. Keep its first
  // error for the caller and finish the remaining writes and safety metadata.
  // Repeating a callback or publishing an unprotected Redo can lose peer edits.
  function repair(write: () => void): void {
    let entered = false;
    let complete = false;
    try {
      registry.doc.transact(() => {
        entered = true;
        write();
        complete = true;
      }, RESTORE_ORIGIN);
    } catch (error) {
      if (!entered && registry.doc._transaction?.origin === RESTORE_ORIGIN) {
        // A listener stopped the repair before its callback. Finish this same
        // transaction once for full-state recovery. The provider may never send it.
        write();
      } else if (!complete) {
        throw error;
      }
      interruption ??= { error };
    }
  }
}

/**
 * The identities of one author's characters `[from, to)` of `client`, as spans.
 *
 * A redo writes this author's characters again under new IDs, with a restore mark naming the
 * identity they had, and a copy of them carries that identity. Only that mark is followed: a
 * step's other inserts, such as copies its own split wrote of another author's text, keep
 * their own IDs, so a record never hides that text.
 */
function identitySpans(
  marks: ReturnType<typeof textMarksOf>,
  client: number,
  from: number,
  to: number
): { client: number; from: number; to: number }[] {
  const spans: { client: number; from: number; to: number }[] = [];
  for (let at = from; at < to;) {
    const restored = marks.origin('restore', client, at);
    // A moved copy a redo wrote again carries a move mark too: it copies another character,
    // which can be one this author wrote earlier, as the text of a document they seeded.
    if (restored === null || restored.client !== client || marks.origin('move', client, at)) {
      // Without a mark here, the rest of the insert has none either: a mark covers whole
      // inserts.
      const end = restored === null ? to : Math.min(to, restored.firstClock + restored.length);
      spans.push({ client, from: at, to: end });
      at = end;
      continue;
    }
    const end = Math.min(to, restored.firstClock + restored.length);
    const start = restored.clock + (at - restored.firstClock);
    spans.push({ client: restored.client, from: start, to: start + (end - at) });
    at = end;
  }
  return spans;
}

/** Whether a paragraph shows a copy of any character of `client` in `[from, to)`. */
function hasShownCopy(
  follow: { shownCopy(identity: string): unknown },
  client: number,
  from: number,
  to: number
): boolean {
  for (let at = from; at < to; at += 1) if (follow.shownCopy(`${client}:${at}`)) return true;
  return false;
}

/** Whether `item` is a character or inline element of a paragraph's shared text. */
function isParagraphCharacter(item: Y.Item): boolean {
  if (!(item.content instanceof Y.ContentString) && !(item.content instanceof Y.ContentEmbed)) {
    return false;
  }
  return inParagraphText(item);
}

/** The paragraph texts that hold formatting a step wrote or removed. */
function textsOfStep(registry: DocumentRegistry, step: StackItemShape | undefined): Set<Y.Text> {
  const texts = new Set<Y.Text>();
  const shape = step as { insertions?: unknown; deletions?: unknown } | undefined;
  for (const deleteSet of [shape?.insertions, shape?.deletions]) {
    for (const { item } of itemsIn(registry.doc, deleteSet)) {
      if (item.content instanceof Y.ContentFormat && item.parent instanceof Y.Text)
        if (fieldOf(item.parent) === INLINE_FIELD) texts.add(item.parent);
    }
  }
  return texts;
}

/** Whether `item` sits in a paragraph's shared text; a deleted item may keep no content. */
function inParagraphText(item: Y.Item): boolean {
  if (item.content instanceof Y.ContentFormat) return false;
  return item.parent instanceof Y.Text && item.parent._item?.parentSub === INLINE_FIELD;
}

/** Yjs can skip an ineffective edit. Never let it cross a group or an unchecked join. */
function mustStepAlone(step: StackItemShape): boolean {
  return step.meta.get(GROUP_STEP) === true || step.meta.has(OWN_JOINS);
}

/** Keep these older steps out of reach while Yjs pops the current step. */
function stepsToSetAside(stack: readonly StackItemShape[]): number {
  for (let index = stack.length - 2; index >= 0; index -= 1) {
    if (mustStepAlone(stack[index]!) || hasQueuedTyping(stack[index]!)) return index + 1;
  }
  return 0;
}

/** How many runs of items a step reverses: what it inserted and what it deleted. */
function changesOf(step: StackItemShape): number {
  const shape = step as { insertions?: unknown; deletions?: unknown };
  return deleteSetRuns(shape.insertions).length + deleteSetRuns(shape.deletions).length;
}

/**
 * The characters a step typed whose copies show, those it typed that are still in place,
 * and those an earlier undo of it hid.
 *
 * Walked by item, not by character: a move deletes whole spans of a step's characters at
 * once. A span already deleted, with a copy of any of its characters, is recorded whole; its
 * other characters are deleted too, so the record hides nothing else. Every span of the step
 * is read: a step that undoes only in part is worse than one that does not undo.
 */
function copiesOf(
  registry: DocumentRegistry,
  step: HistoryStep | undefined,
  /** Items that the undo leaves in place: their characters are not recorded. */
  kept: ((item: Y.Item) => boolean) | null = null
): DeletedRun[] {
  const follow = registry.inline.follow;
  const marks = textMarksOf(registry.doc);
  let withdrawn: ReturnType<typeof Y.createDeleteSet> | undefined;
  const copied: { client: number; from: number; to: number }[] = (
    (runsOf(step, COPY_RUNS) as DeletedRun[] | undefined) ?? []
  ).map((run) => ({ ...run }));
  const add = (client: number, from: number, to: number): void => {
    const last = copied[copied.length - 1];
    if (last && last.client === client && last.to === from) last.to = to;
    else copied.push({ client, from, to });
  };
  for (const run of deleteSetRuns(step?.insertions)) {
    const runEnd = run.clock + run.length;
    for (let clock = run.clock; clock < runEnd;) {
      const item = structAt(registry.doc, { client: run.client, clock });
      const end = item ? Math.min(item.id.clock + item.length, runEnd) : clock + 1;
      // A peer that edits the paragraph a move took typed text to writes a copy of it there,
      // and the original, still live, no longer shows. Removing the original alone would
      // leave that copy in view, so typed text counts live too. Text a redo wrote again
      // counts only once deleted.
      if (item && kept?.(item)) {
        clock = end;
        continue;
      }
      if (item?.deleted || (item && !marks.origin('restore', run.client, clock))) {
        // A copy names only its own item, also when a redo wrote it again: the restore mark
        // of such a copy leads to the character it copies, which this undo puts back.
        const move = marks.origin('move', run.client, clock);
        if (
          move &&
          step &&
          !item.deleted &&
          item.content instanceof Y.ContentString &&
          end === item.id.clock + item.length &&
          inParagraphText(item)
        ) {
          const span = withdrawnAnchor(registry.doc, step, marks, item, move);
          if (span) {
            withdrawn ??= Y.createDeleteSet();
            const ranges = withdrawn.clients.get(span.insertClient) ?? [];
            ranges.push({ clock: span.firstClock, len: span.length });
            withdrawn.clients.set(span.insertClient, ranges);
          }
        }
        const spans = move
          ? [{ client: run.client, from: clock, to: end }]
          : identitySpans(marks, run.client, clock, end);
        // A peer can copy typed text this undo removes at the same time, as a join of its
        // paragraph does. The copy reaches this replica later, so the undo records every
        // character it wrote and removes, and that copy stays hidden too. A copy the step
        // wrote of another character records only its own item, which names nothing else.
        // Otherwise spans first, characters only where an index run holds a copy: an undo
        // of a long paste reads its marks once per insert, not once per character.
        // A character already deleted counts too: a peer can copy it before the deletion
        // reaches them, as a split of a paragraph another peer deleted does, and that copy
        // reaches this replica after the undo.
        const shown =
          (!!item && (item.deleted ? inParagraphText(item) : isParagraphCharacter(item))) ||
          spans.some(
            (span) =>
              follow.holdsCopyIn(span.client, span.from, span.to) &&
              hasShownCopy(follow, span.client, span.from, span.to)
          );
        if (shown) for (const span of spans) add(span.client, span.from, span.to);
      }
      clock = end;
    }
  }
  if (step && withdrawn) step.insertions = Y.mergeDeleteSets([step.insertions, withdrawn]);
  return copied;
}

/**
 * Whether Yjs has nothing to reverse for a step: it deleted nothing, and what it wrote is gone.
 *
 * Only the undo manager's own types count. A step also records the items its transaction
 * wrote elsewhere, such as the mark that says where typed text follows a moved character.
 * Yjs never reverses those, so a live one does not mean there is something to undo.
 */
function nothingElse(registry: DocumentRegistry, step: StackItemShape | undefined): boolean {
  if (!step) return false;
  const scope = new Set<unknown>(registry.trackedTypes());
  const shape = step as { deletions?: unknown; insertions?: unknown };
  for (const [runs, deletion] of [
    [deleteSetRuns(shape.deletions), true],
    [deleteSetRuns(shape.insertions), false],
  ] as const) {
    for (const run of runs) {
      for (let clock = run.clock; clock < run.clock + run.length;) {
        const item = structAt(registry.doc, { client: run.client, clock });
        if (!item) return false;
        if (inScope(item, scope) && (deletion || !item.deleted)) return false;
        clock = item.id.clock + item.length;
      }
    }
  }
  return true;
}

/** Whether `item` lives under one of the undo manager's root types. */
function inScope(item: Y.Item, scope: ReadonlySet<unknown>): boolean {
  let type: Y.AbstractType<unknown> | null = item.parent as Y.AbstractType<unknown> | null;
  while (type !== null) {
    if (scope.has(type)) return true;
    const parent: unknown = type._item?.parent;
    type = parent instanceof Y.AbstractType ? parent : null;
  }
  return false;
}

function runsOf<Value>(step: StackItemShape | undefined, key: string): Value[] | undefined {
  return step?.meta.get(key) as Value[] | undefined;
}

/** A step for copies alone, which this module pops, never Yjs. */
function pushCopiesOnly(stack: HistoryStep[]): HistoryStep {
  const step: HistoryStep = {
    meta: new Map<unknown, unknown>([[COPIES_ONLY, true]]),
    insertions: Y.createDeleteSet(),
    deletions: Y.createDeleteSet(),
  };
  stack.push(step);
  return step;
}
