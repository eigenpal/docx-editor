// Transaction-local journal capture. Allocation happens only while a store transaction
// has at least one observer. Primitive call sites check the active capture before they
// build an effect, so a disabled observer path does not allocate a journal.
//
// Capture isolation is a synchronous frame stack. Every store transaction pushes one
// frame, including an unobserved transaction nested under an observed one. Recording
// targets only the top observed frame. Suppression is local to that frame.

import type {
  CanonicalAttributeName,
  CanonicalBinaryDescriptor,
  CanonicalClipboardMove,
  CanonicalCutLinks,
  CanonicalCutSource,
  CanonicalLandedParagraph,
  CanonicalNodeDescriptor,
  CanonicalPrimitiveEffect,
  CanonicalPrimitiveJournal,
  CanonicalSplitCut,
} from './canonical-primitive-journal.ts';
import {
  bindCanonicalPrimitiveJournalListeners,
  publishCanonicalPrimitiveJournal,
  storeHasPendingCanonicalJournals,
  storePublishesCanonicalJournal,
} from './canonical-primitive-publish.ts';
import { partNameKey } from './opc-names.ts';
import type { RelationshipRecord } from './relationships.ts';
import type { HistoryGroup } from '../store/history-group.ts';
import type { OoxmlNode } from './ooxml-tree.ts';

export {
  flushPendingCanonicalJournals,
  pendingCanonicalJournalCount,
  storeHasPendingCanonicalJournals,
} from './canonical-primitive-publish.ts';

interface CaptureFrame {
  readonly store: object;
  readonly observed: boolean;
  readonly effects: CanonicalPrimitiveEffect[] | null;
  /** The gesture the transaction named, carried onto the journal it publishes. */
  readonly historyGroup: HistoryGroup | undefined;
  /** Opened inside `runOutsideSharedUndo`: the journal is marked to stay out of undo. */
  readonly outsideUndo: boolean;
  /** The cut or paste `runAsClipboardMove` named, carried onto the journal it publishes. */
  readonly clipboardMove: CanonicalClipboardMove | undefined;
  /** The cut this transaction makes, when it runs inside {@link runAsCut}. */
  readonly cut: CanonicalCutSource | null;
  /** The cut whose copy this transaction pastes, inside {@link runAsPasteOfCut}. */
  readonly pasteOf: string | null;
  /** Where the pasted copy landed; `false` once a second fragment makes it unknown. */
  landed: readonly CanonicalLandedParagraph[] | false | null;
  suppressDepth: number;
  /** What the transaction knows of its paragraph splits (`split-cut-tracker.ts`), if any. */
  splitCuts: SplitCutSource | null;
  /** Paragraphs this transaction joined into another, by removed id: the survivor's id. */
  joins?: Map<string, string>;
  /** Nodes an earlier edit of this transaction removed, by id (`reassigned-node-ids.ts`). */
  retired: Map<string, RetiredNode> | null;
}

/** A node an edit of the running transaction removed, and the id of the node that held it. */
export interface RetiredNode {
  readonly node: OoxmlNode;
  readonly parentId: string;
}

/** The splits one transaction recorded, read when its journal publishes. @internal */
export interface SplitCutSource {
  cuts(): readonly CanonicalSplitCut[];
  /** A write the source cannot follow changed these parts: it records no split in them. */
  forget(partNames: Iterable<string>): void;
}

let outsideUndoArmed = false;

/**
 * Run `body`, one store transaction, so that the journal it publishes is marked outside
 * shared undo (`isJournalOutsideUndo`). Only that transaction's frame takes the mark: a
 * transaction a subscriber opens while it publishes is an ordinary one. Local history is the
 * caller's own choice; this marks only the published journal.
 */
export function runOutsideSharedUndo<T>(body: () => T): T {
  const previous = outsideUndoArmed;
  outsideUndoArmed = true;
  try {
    return body();
  } finally {
    outsideUndoArmed = previous;
  }
}

/** The cut that the transactions running now make (`runAsCut`). */
let cutInScope: CanonicalCutSource | null = null;
/** The id of the cut whose copy the transactions running now paste (`runAsPasteOfCut`). */
let pasteInScope: string | null = null;

/**
 * Run `body`, the delete of a cut, so that each journal it publishes names the cut: its id,
 * which the clipboard copy carries, and the paragraphs of the copied range. A collaboration
 * writer then knows which removal a later paste of that copy moves. @internal
 */
export function runAsCut<T>(cut: CanonicalCutSource, body: () => T): T {
  const previous = cutInScope;
  cutInScope = cut;
  try {
    return body();
  } finally {
    cutInScope = previous;
  }
}

/**
 * Run `body`, a paste of the clipboard copy that names cut `cutId`, so that the journal of
 * the transaction that lands the copy names the cut and where each paragraph of it landed
 * (`notePastedFragment`). @internal
 */
export function runAsPasteOfCut<T>(cutId: string, body: () => T): T {
  const previous = pasteInScope;
  pasteInScope = cutId;
  try {
    return body();
  } finally {
    pasteInScope = previous;
  }
}

/**
 * Note where the paragraphs of a fragment the running transaction inserts landed, when it
 * pastes a cut's copy. A second fragment in one transaction leaves the landing unknown, so the
 * journal names no paste. @internal
 */
export function notePastedFragment(
  landing: () => readonly CanonicalLandedParagraph[] | null
): void {
  const frame = topFrame();
  if (!frame || !frame.observed || frame.suppressDepth !== 0 || frame.pasteOf === null) return;
  const landed = frame.landed === null ? landing() : null;
  frame.landed = landed ? Object.freeze([...landed]) : false;
}

/** What links a finished frame's journal to a cut, or to the paste of one. */
function cutLinksOf(frame: CaptureFrame): CanonicalCutLinks {
  return {
    ...(frame.cut ? { cut: frame.cut } : {}),
    ...(frame.pasteOf !== null && frame.landed
      ? { paste: { cutId: frame.pasteOf, landed: frame.landed } }
      : {}),
  };
}

let clipboardMoveArmed: CanonicalClipboardMove | undefined;

/**
 * Run `body` so that the first journal published inside it carries `move`
 * (`clipboardMoveOfJournal`). Only the first observed transaction takes it: a cut or a paste
 * is one store transaction, and a transaction that a subscriber opens while it publishes is
 * an ordinary one. Without a collaboration observer the mark goes nowhere.
 */
export function runAsClipboardMove<T>(move: CanonicalClipboardMove, body: () => T): T {
  const previous = clipboardMoveArmed;
  clipboardMoveArmed = move;
  try {
    return body();
  } finally {
    clipboardMoveArmed = previous;
  }
}

const observersByStore = new WeakMap<object, Set<(journal: CanonicalPrimitiveJournal) => void>>();

const frames: CaptureFrame[] = [];
let allocationCount = 0;

/** How many journals this process has allocated. Tests use this for the disabled path. */
export function canonicalPrimitiveJournalAllocationCount(): number {
  return allocationCount;
}

function topFrame(): CaptureFrame | undefined {
  return frames[frames.length - 1];
}

/**
 * The split record of the transaction being captured, made with `create` on first use, or
 * null when no observed transaction runs: an unobserved edit records nothing. @internal
 */
export function splitCutSlot<T extends SplitCutSource>(create: () => T): T | null {
  const frame = topFrame();
  if (!frame || !frame.observed || frame.suppressDepth !== 0) return null;
  frame.splitCuts ??= create();
  return frame.splitCuts as T;
}

/**
 * Note that this observed transaction removed paragraph `from` by joining it into `into`. A
 * collaborating replica reads it for an empty paragraph, whose join moves no content that could
 * name the survivor: text a peer types there at the same time then shows at the survivor's end.
 */
export function noteParagraphJoin(from: string, into: string): void {
  const frame = topFrame();
  if (frame?.observed && !frame.suppressDepth) (frame.joins ??= new Map()).set(from, into);
}

/** Length of the current observed frame's effect list. Used to drop a capture that then failed. */
export function journalCaptureMark(): number {
  return topFrame()?.effects?.length ?? 0;
}

/** Drop effects recorded after {@link journalCaptureMark}, when the edit that produced them failed. */
export function truncateJournalCapture(mark: number): void {
  const frame = topFrame();
  if (!frame?.effects || frame.effects.length <= mark) return;
  frame.effects.length = mark;
}

let spliceHints: ReadonlyMap<string, number> | null = null;

/**
 * Run an edit with the offset it names in each text value. Comparing the text
 * alone cannot tell which of two equal letters the author added or removed.
 */
export function withTextSpliceHints<T>(hints: ReadonlyMap<string, number>, run: () => T): T {
  const outer = spliceHints;
  spliceHints = hints;
  try {
    return run();
  } finally {
    spliceHints = outer;
  }
}

/** Where the running edit starts in a text value, when it said. */
export function textSpliceHint(logicalId: string): number | undefined {
  return spliceHints?.get(logicalId);
}

/**
 * Note that an edit removed `node` and its subtree from `parentId`, so a later edit of the same
 * observed transaction still sees its ids as taken. Records nothing while capture is off.
 */
export function retireRemovedNode(node: OoxmlNode, parentId: string): void {
  if (!isCanonicalPrimitiveCaptureActive()) return;
  const frame = topFrame()!;
  const retired = (frame.retired ??= new Map());
  const visit = (at: OoxmlNode, holder: string): void => {
    if (!retired.has(at.id)) retired.set(at.id, { node: at, parentId: holder });
    if (at.kind === 'textValue') return;
    for (const child of at.children) visit(child, at.id);
  };
  visit(node, parentId);
}

/** The node an earlier edit of the running observed transaction removed under this id. */
export function retiredNode(id: string): RetiredNode | undefined {
  return topFrame()?.retired?.get(id);
}

/** True only while the top frame is observed and that frame is not suppressed. */
export function isCanonicalPrimitiveCaptureActive(): boolean {
  const frame = topFrame();
  return frame !== undefined && frame.observed && frame.suppressDepth === 0;
}

/**
 * Subscribe to one settled journal per committed `TreePackageStore` transaction.
 *
 * No journal is allocated until a later observed transaction starts.
 */
export function observeCanonicalPrimitiveJournal(
  store: object,
  listener: (journal: CanonicalPrimitiveJournal) => void
): () => void {
  let listeners = observersByStore.get(store);
  if (!listeners) {
    listeners = new Set();
    observersByStore.set(store, listeners);
  }
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0) observersByStore.delete(store);
  };
}

bindCanonicalPrimitiveJournalListeners((store) => observersByStore.get(store));

function storeObserverCount(store: object): number {
  return observersByStore.get(store)?.size ?? 0;
}

/** Whether a transaction on `store` publishes a journal (a collaboration session listens). */
export function hasCanonicalPrimitiveObservers(store: object): boolean {
  return storeObserverCount(store) > 0;
}

/**
 * True when this store holds an edit whose journal its observers have not got: it waits in the
 * FIFO, or its transaction still runs. A store subscriber hears of a commit inside it.
 */
export function storeHasUnpublishedEdit(store: object): boolean {
  return (
    storeHasPendingCanonicalJournals(store) ||
    frames.some((frame) => frame.store === store && (frame.effects?.length ?? 0) > 0)
  );
}

/** What waits for the end of a store's unpublished edit. */
const editEnds = new WeakMap<object, (() => void)[]>();

/**
 * Run `listener` once when the unpublished edit of this store ends, as a part of the call that
 * made it. Its transaction can also end without a journal: with an error, or with no change.
 * It never waits for a transaction of another store. An error of `listener` is reported as an
 * uncaught one: the call returns what the transaction gave. Does nothing for a store without
 * such an edit.
 */
export function afterUnpublishedEdit(store: object, listener: () => void): void {
  if (!storeHasUnpublishedEdit(store)) return;
  const waiting = editEnds.get(store);
  if (waiting) waiting.push(listener);
  else editEnds.set(store, [listener]);
}

function pushFrame(store: object, observed: boolean, historyGroup: HistoryGroup | undefined): void {
  const effects = observed ? [] : null;
  if (observed) allocationCount += 1;
  const outsideUndo = outsideUndoArmed;
  outsideUndoArmed = false;
  const clipboardMove = observed ? clipboardMoveArmed : undefined;
  if (observed) clipboardMoveArmed = undefined;
  frames.push({
    store,
    observed,
    effects,
    historyGroup,
    outsideUndo,
    clipboardMove,
    cut: clipboardMove?.kind === 'cut' ? cutInScope : null,
    pasteOf: clipboardMove?.kind === 'paste' ? pasteInScope : null,
    landed: null,
    suppressDepth: 0,
    splitCuts: null,
    retired: null,
  });
}

function popFrame(): CaptureFrame | undefined {
  return frames.pop();
}

/**
 * Run one store transaction. Capture is armed only when that store has observers.
 *
 * A rejected or identity result discards the journal and notifies nobody. A committed one
 * publishes here, in this frame: the journal's positions describe the tree this transaction
 * just left behind, and nothing else may move that tree first.
 */
export function runObservedStoreTransaction<T>(
  store: object,
  run: () => T,
  committed: (result: NoInfer<T>) => boolean,
  historyGroup?: HistoryGroup,
  /** The transaction adds one comment and nothing else (`isNewCommentJournal`). */
  newComment = false
): T {
  const observed = storeObserverCount(store) > 0;
  pushFrame(store, observed, historyGroup);
  const parentStore = activeStore;
  activeStore = store;
  let completed = false;
  try {
    let result: T;
    let frame: CaptureFrame | undefined;
    try {
      result = run();
    } finally {
      frame = popFrame();
    }
    if (observed && frame?.effects && committed(result)) {
      publishCanonicalPrimitiveJournal(
        store,
        frame.effects,
        frame.historyGroup,
        frame.outsideUndo,
        frame.splitCuts?.cuts() ?? [],
        cutLinksOf(frame),
        frame.clipboardMove,
        newComment,
        frame.joins
      );
    }
    completed = true;
    return result;
  } finally {
    endTransaction(store, parentStore, completed);
  }
}

/** Store of the current transaction, including synchronous journal publication. */
let activeStore: object | undefined;

interface StoreCallback {
  readonly store: object | undefined;
  readonly run: () => void;
}
/** Callbacks that read a finished transaction. */
const reads: StoreCallback[] = [];
/** Callbacks that hand a read result to code that can open another transaction. */
const deliveries: StoreCallback[] = [];
let delivering = false;

/**
 * Run `read` after the outermost store transaction, with the journal that it publishes, ends,
 * and then `deliver`. Outside a transaction, run both now. A store subscriber reads its commit
 * here: while the journal publishes, a collaboration session gives the new nodes their shared
 * ids in a nested transaction, so a read inside the subscriber saw the temporary ids.
 *
 * A `read` runs when its transaction ends, before any delivery that follows it. Deliveries run
 * in order, one at a time: a delivery that edits the document (a host listener) never moves
 * the document that a later `read` describes.
 */
export function afterStoreTransactions(read: () => void, deliver?: () => void): void {
  if (activeStore) {
    reads.push({ store: activeStore, run: read });
    if (deliver) deliveries.push({ store: activeStore, run: deliver });
    return;
  }
  read();
  if (!deliver) return;
  if (delivering) deliveries.push({ store: undefined, run: deliver });
  else deliver();
}

/** Take the listeners for the end of this store's edit, once every observer has the edit. */
function takeEditEnds(store: object): readonly (() => void)[] {
  const ends = editEnds.get(store);
  if (!ends || storeHasUnpublishedEdit(store) || storePublishesCanonicalJournal(store)) return [];
  editEnds.delete(store);
  return ends;
}

/** Take the first read of a finished transaction of this store. */
function takeRead(store: object): StoreCallback | undefined {
  const at = reads.findIndex((read) => read.store === store);
  return at < 0 ? undefined : reads.splice(at, 1)[0];
}

/**
 * Run the callbacks that wait for this transaction: the ends of its edit, and those of all
 * transactions after the outermost one. That one propagates the first error of its store.
 */
function endTransaction(store: object, parentStore: object | undefined, completed: boolean): void {
  let first: { readonly value: unknown } | undefined;
  const run = (callback: StoreCallback) => {
    try {
      callback.run();
    } catch (value) {
      // Synchronous delivery can apply an edit to another store on this call stack.
      // Its listener error has no caller here. The sender must finish its own commit.
      if (callback.store === store && !parentStore) first ??= { value };
      else reportUncaught(value);
    }
  };
  for (const end of takeEditEnds(store)) {
    // A listener can move the document that these reads describe.
    for (let read = takeRead(store); read; read = takeRead(store)) run(read);
    run({ store: undefined, run: end });
  }
  activeStore = parentStore;
  if (parentStore) return;
  while (reads.length > 0) run(reads.shift()!);
  // A transaction that a delivery opened queues its delivery behind the running ones.
  if (!delivering) {
    delivering = true;
    try {
      while (deliveries.length > 0) run(deliveries.shift()!);
    } finally {
      delivering = false;
    }
  }
  if (!first) return;
  const { value } = first;
  if (completed) throw value;
  // Preserve the transaction’s own failure.
  reportUncaught(value);
}

function reportUncaught(value: unknown): void {
  queueMicrotask(() => {
    throw value;
  });
}

/** Whether a package transact result published a change. */
export function packageTransactionPublished(
  result: { readonly ok: false } | { readonly ok: true; readonly change: unknown }
): boolean {
  return result.ok && result.change != null;
}

/**
 * Run a nested package hook without recording its inner tree splices.
 *
 * Relationship, content-type, part-delete, and binary hooks are first-class effects.
 * Suppression applies only to the current frame.
 */
export function runWithoutJournalCapture<T>(run: () => T): T {
  const frame = topFrame();
  if (!frame) return run();
  frame.suppressDepth += 1;
  try {
    return run();
  } finally {
    frame.suppressDepth -= 1;
  }
}

function record(effect: CanonicalPrimitiveEffect): void {
  const frame = topFrame();
  if (!frame || !frame.observed || frame.suppressDepth !== 0 || !frame.effects) return;
  frame.effects.push(effect);
}

export function recordPutNode(descriptor: CanonicalNodeDescriptor): void {
  record({ kind: 'putNode', descriptor });
}

export function recordSpliceText(
  logicalId: string,
  utf16Start: number,
  deleteCount: number,
  insert: string
): void {
  if (deleteCount === 0 && insert.length === 0) return;
  record({ kind: 'spliceText', logicalId, utf16Start, deleteCount, insert });
}

export function recordSetAttribute(
  logicalId: string,
  qname: CanonicalAttributeName,
  value: string | null
): void {
  record({ kind: 'setAttribute', logicalId, qname, value });
}

export function recordSetNamespaceBinding(
  logicalId: string,
  prefix: string,
  uri: string | null
): void {
  record({ kind: 'setNamespaceBinding', logicalId, prefix, uri });
}

export function recordSpliceChildren(
  parentLogicalId: string,
  start: number,
  deleteCount: number,
  childLogicalIds: readonly string[]
): void {
  if (deleteCount === 0 && childLogicalIds.length === 0) return;
  record({
    kind: 'spliceChildren',
    parentLogicalId,
    start,
    deleteCount,
    childLogicalIds,
  });
}

export function recordMoveNode(
  logicalId: string,
  destinationParentLogicalId: string,
  destinationIndex: number
): void {
  record({
    kind: 'moveNode',
    logicalId,
    destinationParentLogicalId,
    destinationIndex,
  });
}

export function recordPutXmlPart(name: string, rootLogicalId: string): void {
  record({ kind: 'putXmlPart', name, rootLogicalId });
}

export function recordDeleteXmlPart(name: string): void {
  record({ kind: 'deleteXmlPart', name });
}

export function recordPutRelationship(owner: string, recordValue: RelationshipRecord): void {
  record({ kind: 'putRelationship', owner, record: recordValue });
}

export function recordDeleteRelationship(owner: string, relationshipId: string): void {
  record({ kind: 'deleteRelationship', owner, relationshipId });
}

export function recordPutContentTypeOverride(partName: string, mediaType: string): void {
  // The package index stores Override keys case-folded. Recording the authored spelling
  // left `/customXml/itemProps1.xml` in the journal; a peer looks up
  // `/customxml/itemprops1.xml` and falls through to Default `application/xml`. Then
  // `findCustomXmlDataPart` refuses the props part, and a bound control names a store
  // the reader will not load.
  record({ kind: 'putContentTypeOverride', partName: partNameKey(partName), mediaType });
}

export function recordDeleteContentTypeOverride(partName: string): void {
  record({ kind: 'deleteContentTypeOverride', partName: partNameKey(partName) });
}

export function recordPutBinary(descriptor: CanonicalBinaryDescriptor): void {
  record({ kind: 'putBinary', descriptor });
}

export function recordDeleteBinary(storageKey: string): void {
  record({ kind: 'deleteBinary', storageKey });
}
