// Yjs-free canonical mutation journal (full-document-yjs-collaboration task 3.5).
//
// These effects are the compositional package mutation language from design D3. TreeDocOp
// remains the intent API. Collaboration later applies one settled journal as one Yjs
// transaction. Core never imports a CRDT.

import type { OoxmlElement } from './ooxml-tree.ts';
import type { HistoryGroup } from '../store/history-group.ts';

/** Attribute name as the journal addresses it. Prefix is authored fidelity, not identity. @public */
export interface CanonicalAttributeName {
  readonly namespaceUri: string;
  readonly localName: string;
  readonly prefix?: string;
}

/** Content-addressed binary part reference. Bytes stay out of the journal. @public */
export interface CanonicalBinaryDescriptor {
  readonly storageKey: string;
  readonly digest: string;
  readonly size: number;
  readonly mediaType: string;
}

/** Text node shell. Value arrives later through `spliceText`. @public */
export interface CanonicalTextNodeDescriptor {
  readonly logicalId: string;
  readonly kind: 'textValue';
}

/** OOXML element shell. Attributes, bindings, and children arrive as later effects. @public */
export interface CanonicalElementNodeDescriptor {
  readonly logicalId: string;
  readonly kind: OoxmlElement['kind'];
  readonly qname: CanonicalAttributeName;
}

/** Immutable node record required to create a registry entry. @public */
export type CanonicalNodeDescriptor = CanonicalTextNodeDescriptor | CanonicalElementNodeDescriptor;

/** One relationship as the journal records it. @public */
export interface CanonicalRelationshipRecord {
  readonly ownerPart: string;
  readonly id: string;
  readonly type: string;
  readonly rawTarget: string;
  readonly targetMode: 'Internal' | 'External';
  readonly order: number;
}

/** One compositional tree or package effect captured from a canonical write. @public */
export type CanonicalPrimitiveEffect =
  | {
      readonly kind: 'putNode';
      readonly descriptor: CanonicalNodeDescriptor;
    }
  | {
      readonly kind: 'spliceText';
      readonly logicalId: string;
      readonly utf16Start: number;
      readonly deleteCount: number;
      readonly insert: string;
    }
  | {
      readonly kind: 'setAttribute';
      readonly logicalId: string;
      readonly qname: CanonicalAttributeName;
      readonly value: string | null;
    }
  | {
      readonly kind: 'setNamespaceBinding';
      readonly logicalId: string;
      readonly prefix: string;
      readonly uri: string | null;
    }
  | {
      readonly kind: 'spliceChildren';
      readonly parentLogicalId: string;
      readonly start: number;
      readonly deleteCount: number;
      readonly childLogicalIds: readonly string[];
    }
  | {
      readonly kind: 'moveNode';
      readonly logicalId: string;
      readonly destinationParentLogicalId: string;
      readonly destinationIndex: number;
    }
  | {
      readonly kind: 'putXmlPart';
      readonly name: string;
      readonly rootLogicalId: string;
    }
  | {
      readonly kind: 'deleteXmlPart';
      readonly name: string;
    }
  | {
      readonly kind: 'putRelationship';
      readonly owner: string;
      readonly record: CanonicalRelationshipRecord;
    }
  | {
      readonly kind: 'deleteRelationship';
      readonly owner: string;
      readonly relationshipId: string;
    }
  | {
      readonly kind: 'putContentTypeOverride';
      readonly partName: string;
      readonly mediaType: string;
    }
  | {
      readonly kind: 'deleteContentTypeOverride';
      readonly partName: string;
    }
  | {
      readonly kind: 'putBinary';
      readonly descriptor: CanonicalBinaryDescriptor;
    }
  | {
      readonly kind: 'deleteBinary';
      readonly storageKey: string;
    };

/**
 * One immutable journal for one `TreePackageStore` transaction.
 *
 * Empty only when a committed write used a path the journal does not yet intercept.
 *
 * @public
 */
export interface CanonicalPrimitiveJournal {
  readonly effects: readonly CanonicalPrimitiveEffect[];
}

/**
 * The gesture each journal's transaction named, beside the journal rather than on it.
 *
 * Local history groups consecutive transactions carrying one token into one undo step, and
 * the shared undo authority groups the matching journals the same way — so it needs the
 * token. It is a symbol, and a host port may relay journals through `postMessage` or
 * `structuredClone`, which refuse symbols; a property would have broken such a port the
 * first time a gesture ran. Keyed by identity, so the entry lives exactly as long as the
 * journal does.
 */
const journalHistoryGroups = new WeakMap<CanonicalPrimitiveJournal, HistoryGroup>();

/** The history group the transaction behind `journal` named, if any. @public */
export function historyGroupOfJournal(
  journal: CanonicalPrimitiveJournal
): HistoryGroup | undefined {
  return journalHistoryGroups.get(journal);
}

/**
 * Old characters of one text element, by their node and the offset of the first: `length`
 * characters from `offset` on, or one atom, as a tab, at offset 0. @internal
 */
export interface CanonicalOldText {
  /** The paragraph that held the text before the transaction. */
  readonly paragraphId: string;
  /** The text element (`w:t`'s text value) or the atom, as a tab, that holds the text. */
  readonly nodeId: string;
  /** The offset of the first character in the node's value; 0 for an atom. */
  readonly offset: number;
  /** How many characters, from `offset` on; 1 for an atom. */
  readonly length: number;
}

/**
 * A paragraph a join merged into a split paragraph, and the first of its old characters the
 * split moved, or `nodeId` null when the split moved none of them. @internal
 */
export interface CanonicalJoinedCut {
  /** The joined paragraph, which the join removed. */
  readonly paragraphId: string;
  /** The node of the first of its old characters the split moved, or null for none. */
  readonly nodeId: string | null;
  /** That character's offset in the node's value; 0 for an atom or when `nodeId` is null. */
  readonly offset: number;
}

/**
 * Where one transaction split or joined a paragraph, in the text the paragraphs held before
 * the transaction. A join with no split gives a record with a null `nodeId` and no `products`:
 * all of its old text, and the joined text it kept, stays in the paragraph. `nodeId` and
 * `offset` name the first old character or atom of the paragraph that the split moved into
 * the new paragraphs after it, or `nodeId` is null when the split moved none of its old text. `products` lists those new paragraphs. `joined` lists, in order,
 * the paragraphs an earlier join of the same transaction merged into it that still hold old
 * text there, each with the first of it the split moved: the old text before that stays in
 * this paragraph. `deleted` lists the old text of these paragraphs that
 * the transaction removed. Text that suggesting mode marks deleted (w:del, CT_RunTrackChange,
 * §17.13.5.14) stays and is not listed; text a suggestion removes, as its own insertion, is.
 * Recorded only when the transaction's other edits of these paragraphs are inserts, deletes,
 * and joins of text, so the old text is known. @internal
 */
export interface CanonicalSplitCut {
  /** The paragraph the split kept: it holds the old text before the cut. */
  readonly paragraphId: string;
  /** The node of the first of its old characters the split moved, or null for none. */
  readonly nodeId: string | null;
  /** That character's offset in the node's value; 0 for an atom or when `nodeId` is null. */
  readonly offset: number;
  /** The paragraphs a join merged into it that still hold old text there, in order. */
  readonly joined: readonly CanonicalJoinedCut[];
  /** The paragraphs the split created, in document order: they hold the text it moved. */
  readonly products: readonly string[];
  /** The old text of these paragraphs the transaction removed. */
  readonly deleted: readonly CanonicalOldText[];
}

const joinsByJournal = new WeakMap<CanonicalPrimitiveJournal, ReadonlyMap<string, string>>();
/** The paragraphs the journal's transaction joined into another: removed id to survivor id. @internal */
export function paragraphJoinsOfJournal(
  journal: CanonicalPrimitiveJournal
): ReadonlyMap<string, string> | undefined {
  return joinsByJournal.get(journal);
}

const journalSplitCuts = new WeakMap<CanonicalPrimitiveJournal, readonly CanonicalSplitCut[]>();

/**
 * The paragraph splits the transaction behind `journal` made, where it knew them. Local
 * metadata beside the journal, as the history group is: a copied journal has none, and a
 * collaboration writer then diffs each paragraph alone. @internal
 */
export function splitCutsOfJournal(
  journal: CanonicalPrimitiveJournal
): readonly CanonicalSplitCut[] {
  return journalSplitCuts.get(journal) ?? [];
}

/**
 * A cut, or the paste of that cut, by the local id that links the two. The editor that cuts
 * puts the id on the clipboard, and its own paste of that clipboard names the same id, so a
 * collaboration writer can write the pasted characters as moved copies of the cut ones.
 * Local metadata beside the journal: the id never reaches shared state. @internal
 */
export interface CanonicalClipboardMove {
  /** `cut` for the transaction that removed the content, `paste` for its paste. */
  readonly kind: 'cut' | 'paste';
  /** The local id the cut put on the clipboard. */
  readonly id: string;
  /**
   * True for the removal and the landing of one text drag. A writer keeps the link of a drag
   * apart from the last clipboard cut, so a drag never ends the link of that cut.
   */
  readonly drag?: true;
}

const journalClipboardMoves = new WeakMap<CanonicalPrimitiveJournal, CanonicalClipboardMove>();

/** The cut or paste the transaction behind `journal` made, if any. @internal */
export function clipboardMoveOfJournal(
  journal: CanonicalPrimitiveJournal
): CanonicalClipboardMove | undefined {
  return journalClipboardMoves.get(journal);
}

/**
 * A cut, as the transaction that removed its content knows it: the id the clipboard copy of
 * the cut carries (`data-docx-cut`), and every paragraph (`w:p`, CT_P, ECMA-376 Part 1
 * §17.3.1.22) the copied range touches, in document order. The copy holds one paragraph for
 * each, in the same order. @internal
 */
export interface CanonicalCutSource {
  readonly cutId: string;
  readonly paragraphIds: readonly string[];
}

/** Where one paragraph of a pasted fragment landed: its paragraph and its first offset. @internal */
export interface CanonicalLandedParagraph {
  readonly paragraphId: string;
  readonly offset: number;
}

/**
 * A paste of the clipboard copy that a cut of this editor wrote: the cut's id, and where each
 * paragraph of the copy landed, in the copy's order. @internal
 */
export interface CanonicalCutPaste {
  readonly cutId: string;
  readonly landed: readonly CanonicalLandedParagraph[];
}

/** What links one journal to a cut and its paste. Local metadata beside the journal. @internal */
export interface CanonicalCutLinks {
  readonly cut?: CanonicalCutSource;
  readonly paste?: CanonicalCutPaste;
}

const journalCutLinks = new WeakMap<CanonicalPrimitiveJournal, CanonicalCutLinks>();

/**
 * The cut the transaction behind `journal` made, or the paste of a cut it landed, when an
 * editor's clipboard entry points named it. Local metadata beside the journal, as the split
 * record is: a copied journal has none, and nothing links it to a cut. @internal
 */
export function cutLinksOfJournal(journal: CanonicalPrimitiveJournal): CanonicalCutLinks {
  return journalCutLinks.get(journal) ?? {};
}

/** Freeze one effect and any nested arrays it owns. */
export function freezeCanonicalPrimitiveEffect(
  effect: CanonicalPrimitiveEffect
): CanonicalPrimitiveEffect {
  if (effect.kind === 'spliceChildren') {
    return Object.freeze({
      ...effect,
      childLogicalIds: Object.freeze([...effect.childLogicalIds]),
    });
  }
  if (effect.kind === 'setAttribute') {
    return Object.freeze({ ...effect, qname: Object.freeze({ ...effect.qname }) });
  }
  if (effect.kind === 'putRelationship') {
    return Object.freeze({ ...effect, record: Object.freeze({ ...effect.record }) });
  }
  if (effect.kind === 'putBinary') {
    return Object.freeze({ ...effect, descriptor: Object.freeze({ ...effect.descriptor }) });
  }
  if (effect.kind === 'putNode') {
    return Object.freeze({
      ...effect,
      descriptor: freezeCanonicalNodeDescriptor(effect.descriptor),
    });
  }
  return Object.freeze({ ...effect });
}

function freezeCanonicalNodeDescriptor(
  descriptor: CanonicalNodeDescriptor
): CanonicalNodeDescriptor {
  if (descriptor.kind === 'textValue') {
    return Object.freeze({ logicalId: descriptor.logicalId, kind: 'textValue' });
  }
  return Object.freeze({
    logicalId: descriptor.logicalId,
    kind: descriptor.kind,
    qname: Object.freeze({ ...descriptor.qname }),
  });
}

/** Journals no user undo may take back (see `runOutsideSharedUndo`). Keyed by identity. */
const journalsOutsideUndo = new WeakSet<CanonicalPrimitiveJournal>();

/**
 * Whether the transaction behind `journal` ran outside shared undo: document setup, such as
 * a built-in style that content of every participant may come to use. A collaboration session
 * publishes it without an undo entry, so one participant's undo cannot remove what another
 * participant's content needs. @public
 */
export function isJournalOutsideUndo(journal: CanonicalPrimitiveJournal): boolean {
  return journalsOutsideUndo.has(journal);
}

/** Journals of a transaction that added one comment or reply and nothing else. By identity. */
const journalsOfNewComment = new WeakSet<CanonicalPrimitiveJournal>();

/**
 * Whether the transaction behind `journal` added one comment or one reply (`w:comment`,
 * `CT_Comment`, ECMA-376 Part 1, 17.13.4.2) and made no other edit. The journal holds what the
 * comment needs: its markers, the comment parts when the document has none, and the thread
 * entries of a reply and its parent. A collaboration session gives such a journal an undo step
 * of its own, and keeps the comment when its author undoes the step after another participant
 * replied to it. A journal that adds a comment among other edits, as a whole-document update
 * does, is not one. The answer is kept by identity, so a journal that a host copies reads as an
 * ordinary one. @public
 */
export function isNewCommentJournal(journal: CanonicalPrimitiveJournal): boolean {
  return journalsOfNewComment.has(journal);
}

/** Freeze a captured effect list into one journal object. */
export function freezeCanonicalPrimitiveJournal(
  effects: readonly CanonicalPrimitiveEffect[],
  historyGroup?: HistoryGroup,
  outsideUndo = false,
  splitCuts: readonly CanonicalSplitCut[] = [],
  cutLinks: CanonicalCutLinks = {},
  clipboardMove?: CanonicalClipboardMove,
  newComment = false,
  joins?: ReadonlyMap<string, string>
): CanonicalPrimitiveJournal {
  const journal: CanonicalPrimitiveJournal = Object.freeze({
    effects: Object.freeze(effects.map(freezeCanonicalPrimitiveEffect)),
  });
  if (historyGroup !== undefined) journalHistoryGroups.set(journal, historyGroup);
  if (outsideUndo) journalsOutsideUndo.add(journal);
  if (splitCuts.length > 0) journalSplitCuts.set(journal, Object.freeze([...splitCuts]));
  if (cutLinks.cut || cutLinks.paste) journalCutLinks.set(journal, Object.freeze({ ...cutLinks }));
  if (clipboardMove) journalClipboardMoves.set(journal, Object.freeze({ ...clipboardMove }));
  if (joins) joinsByJournal.set(journal, joins);
  if (newComment) journalsOfNewComment.add(journal);
  return journal;
}
