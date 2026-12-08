/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
/**
 * A paste of a cut moves the cut text, as a drag does.
 *
 * A cut removes paragraphs (`w:p`, CT_P, ECMA-376 Part 1 §17.3.1.22), or a table (`w:tbl`,
 * CT_Tbl, §17.4.37) or whole rows (`w:tr`, CT_Row, §17.4.78) with the paragraphs in their
 * cells (`w:tc`, CT_Tc, §17.4.65), and a later paste of the cut writes new paragraphs from the
 * clipboard. A peer can type into the cut text
 * while the cut travels. That typing lands in a paragraph that no longer shows, and the
 * clipboard does not hold it, so the paste showed the text without it.
 *
 * The editor links a cut and the paste of it by a local id (`clipboardMoveOfJournal`), never
 * by their text: content with the same text from elsewhere has no link. With the link, the
 * paste writes each pasted character that the cut removed as a moved copy of it
 * (`paragraph-text-moves.ts`), and deletes the character where the cut left it, as a move
 * does. Text a peer typed next to a cut character then follows that copy
 * (`paragraph-text-follow.ts`). Every replica reads this from shared state, so typing that
 * arrives after the paste follows too, and an undo of the paste puts it back where it was.
 *
 * The cut recorded its characters as deleted (`paragraph-text-deletions.ts`), which hides every
 * copy of them. The paste takes the characters it copies out of those records, in the same
 * step, so an undo of the paste records them again. A cut of rows records no deletion, as any
 * row removal does (`removed-container-text.ts`): its paragraphs stay in the removed rows, and
 * a paste does not count them as holding the characters it copies.
 *
 * Only the replica that cut knows the link, so the memory is local and never replicated. A
 * paste moves only cut characters that no paragraph in the document holds: a second paste of
 * the cut writes plain text, and so does a paste after an undo of the cut. An undo of a paste
 * lets the next paste of the cut move the text again.
 *
 * A text drag of whole paragraphs is a cut and the paste of it in one step, and its journals
 * say `drag`. Its record is kept apart from the last clipboard cut, so a drag between a cut
 * and its paste does not end the link of that cut.
 */
import {
  clipboardMoveOfJournal,
  cutLinksOfJournal,
  type CanonicalClipboardMove,
  type CanonicalPrimitiveJournal,
} from '@docx-editor.dev/core/collaboration/replication';
import { isNextClock, parseClientClock, type LogicalId } from './identity.ts';
import { deletePositions } from './yjs-items.ts';
import { compareDocumentOrder } from './registry-document-order.ts';
import { tokensOfText, type Token } from './paragraph-text-diff.ts';
import { textDeletionsOf } from './paragraph-text-deletions.ts';
import { ORIGIN_KEY, type ParagraphWrite } from './paragraph-text-moves.ts';
import { attributeSignature } from './paragraph-text.ts';
import type { DocumentRegistry } from './registry.ts';

interface Landing {
  readonly paragraphId: LogicalId;
  readonly offset: number;
}

export interface SharedClipboardMove extends CanonicalClipboardMove {
  readonly sourceParagraphs?: readonly LogicalId[];
  readonly landed?: readonly Landing[];
}

/** Resolve the copied paragraphs and their landing sites before writing shared text. */
export function sharedClipboardMove(
  journal: CanonicalPrimitiveJournal,
  resolve: (id: string) => LogicalId
): SharedClipboardMove | undefined {
  const move = clipboardMoveOfJournal(journal);
  if (!move) return undefined;
  const { cut, paste } = cutLinksOfJournal(journal);
  if (cut) return { ...move, sourceParagraphs: cut.paragraphIds.map(resolve) };
  if (paste)
    return {
      ...move,
      landed: paste.landed.map(({ paragraphId, offset }) => ({
        paragraphId: resolve(paragraphId),
        offset,
      })),
    };
  return move;
}

/** The most characters one cut is remembered for; a larger cut moves nothing on paste. */
const MAX_CUT_CHARACTERS = 1 << 18;

/** The most characters a paste compares with the cut text; past it, the rest is not moved. */
const MAX_FIND_STEPS = 1 << 22;

/** The most paragraphs one cut reads; a larger cut moves nothing on paste. */
const MAX_CUT_PARAGRAPHS = 4096;

/** Stands between paragraphs and for characters the cut kept; never in pasted text. */
const GAP = '\u0000';

/** What the paragraphs a cut touches showed before it, in document order. */
export interface CutSource {
  /** The characters, with {@link GAP} between paragraphs and for each embed. */
  readonly value: string;
  /** The identity of each character of `value`, or null for a gap. */
  readonly identities: readonly (string | null)[];
  /** The paragraph that holds each character of `value`, or null for a gap. */
  readonly places: readonly (LogicalId | null)[];
  /** The removed row or cell each paragraph was read in, for paragraphs read in one. */
  readonly structureOf: ReadonlyMap<LogicalId, LogicalId>;
}

/**
 * Kinds whose removal leaves the paragraphs inside them listed: a row (`w:tr`, CT_Row,
 * §17.4.78) or a cell (`w:tc`, CT_Tc, §17.4.65). Their deletion records leave the text out
 * (`removed-container-text.ts`), so a cut of them names its characters here.
 */
const STRUCTURE_KINDS = new Set(['tableRow', 'tableCell']);

/** A cut this replica made, for the paste of it. */
interface CutRecord {
  readonly sourceParagraphs: readonly LogicalId[] | undefined;
  readonly id: string;
  /** The cut characters with their identities, {@link GAP} for others. */
  readonly value: string;
  readonly identities: readonly (string | null)[];
  readonly places: readonly (LogicalId | null)[];
  /** The deletion records the cut wrote. */
  readonly keys: readonly string[];
}

/** What a paste of a cut moved: the identities it copied, by the paragraph that held them. */
export interface PastedCut {
  readonly copied: ReadonlySet<string>;
  readonly originals: ReadonlyMap<LogicalId, ReadonlySet<string>>;
}

/** The last clipboard cut and the last drag of each replica. Local, never in shared state. */
const lastCutsOf = new WeakMap<
  DocumentRegistry,
  { clipboard?: CutRecord | undefined; drag?: CutRecord | undefined }
>();

/** The replica's last clipboard cut or last drag whose id is `id`. */
function cutRecordOf(registry: DocumentRegistry, id: string): CutRecord | undefined {
  const cuts = lastCutsOf.get(registry);
  return [cuts?.clipboard, cuts?.drag].find((cut) => cut?.id === id);
}

/**
 * Read, before a cut writes, what the paragraphs it touches show: the paragraphs it rewrites
 * and the paragraphs inside the nodes it removes. Null when the cut is too large to remember.
 */
export function readCutSource(
  registry: DocumentRegistry,
  removed: readonly LogicalId[],
  rewritten: readonly LogicalId[]
): CutSource | null {
  const reads = {
    parentOf: (id: LogicalId) => registry.parentOf(id) ?? undefined,
    childrenOf: (id: LogicalId) => registry.nodeShape(id)?.children,
    maxDepth: registry.limits.maxTreeDepth,
  };
  // A removed node inside another removed node is read with it.
  const removedSet = new Set(removed);
  const outermost = removed.filter((id) => {
    const parent = registry.parentOf(id);
    return parent === null || !removedSet.has(parent);
  });
  const roots = [...new Set([...outermost, ...rewritten])].sort((left, right) =>
    compareDocumentOrder(reads, left, right)
  );
  const paragraphs: LogicalId[] = [];
  const seen = new Set<LogicalId>();
  const structureOf = new Map<LogicalId, LogicalId>();
  const visit = (id: LogicalId, depth: number, structure: LogicalId | null): boolean => {
    if (seen.has(id) || depth > registry.limits.maxTreeDepth) return true;
    seen.add(id);
    if (registry.kindOf(id) === 'paragraph') {
      paragraphs.push(id);
      if (structure !== null) structureOf.set(id, structure);
      return paragraphs.length <= MAX_CUT_PARAGRAPHS;
    }
    const shape = registry.nodeShape(id);
    if (!shape || shape.isText) return true;
    return shape.children.every((child) => visit(child, depth + 1, structure));
  };
  const structureRoot = (root: LogicalId): LogicalId | null =>
    removedSet.has(root) && STRUCTURE_KINDS.has(registry.kindOf(root) ?? '') ? root : null;
  if (!roots.every((root) => visit(root, 0, structureRoot(root)))) return null;
  let value = '';
  const identities: (string | null)[] = [];
  const places: (LogicalId | null)[] = [];
  const gap = (): void => {
    value += GAP;
    identities.push(null);
    places.push(null);
  };
  for (const paragraph of paragraphs) {
    const text = registry.inline.textOf(paragraph);
    if (!text) continue;
    const shown = registry.inline.viewOf(paragraph).shown(text);
    const context = { limits: registry.limits, paragraphId: paragraph };
    for (const token of tokensOfText(text, shown.hidden, context)) {
      const identity = shown.identities.ids[token.position!] ?? null;
      const character = typeof token.insert === 'string' ? token.insert : GAP;
      if (character.length !== 1 || character === GAP || !identity) gap();
      else {
        value += character;
        identities.push(identity);
        places.push(paragraph);
      }
      if (value.length > MAX_CUT_CHARACTERS) return null;
    }
    gap();
  }
  return { value, identities, places, structureOf };
}

/**
 * The characters a cut took out of view with the rows or cells it removed: what each
 * paragraph inside them showed before the cut. A row or cell that the edit listed again, or
 * that stays live, took nothing. Read after the cut writes.
 */
export function cutStructureText(
  registry: DocumentRegistry,
  source: CutSource | null,
  reinserted: ReadonlySet<LogicalId>
): Set<string> {
  const gone = new Set<string>();
  if (!source || source.structureOf.size === 0) return gone;
  const removed = new Map<LogicalId, boolean>();
  const isRemoved = (structure: LogicalId): boolean => {
    let known = removed.get(structure);
    if (known === undefined) {
      known = registry.isTombstoned(structure) && !reinserted.has(structure);
      removed.set(structure, known);
    }
    return known;
  };
  source.places.forEach((paragraph, at) => {
    const structure = paragraph === null ? undefined : source.structureOf.get(paragraph);
    const identity = source.identities[at];
    if (structure !== undefined && identity && isRemoved(structure)) gone.add(identity);
  });
  return gone;
}

/**
 * Remember a cut: the characters of `source` it removed, and the deletion records it wrote.
 * The last cut of a replica replaces the one before; the last drag, the drag before.
 */
export function rememberCut(
  registry: DocumentRegistry,
  id: string,
  source: CutSource | null,
  cut: ReadonlySet<string>,
  keys: readonly string[],
  drag = false,
  sourceParagraphs?: readonly LogicalId[]
): void {
  const slot = drag ? 'drag' : 'clipboard';
  const cuts = lastCutsOf.get(registry) ?? {};
  lastCutsOf.set(registry, cuts);
  cuts[slot] = undefined;
  if (!source || cut.size === 0) return;
  let value = '';
  const identities: (string | null)[] = [];
  const places: (LogicalId | null)[] = [];
  source.identities.forEach((identity, at) => {
    const kept = identity !== null && cut.has(identity);
    value += kept ? source.value[at]! : GAP;
    identities.push(kept ? identity : null);
    places.push(kept ? source.places[at]! : null);
  });
  cuts[slot] = { id, value, identities, places, keys, sourceParagraphs };
}

/** A planned paragraph write the paste writes. */
type PasteWrite = ParagraphWrite<Token> & { readonly id: LogicalId };

/**
 * For a paste of the replica's last cut, mark each inserted run of pasted characters that
 * the cut removed as a moved copy of them. Runs that a move of this edit already marked
 * stay as they are. Runs pair with the cut text in order, and only with it. A cut character
 * that a paragraph in the document holds is not moved: an earlier paste of the cut copied it,
 * or an undo of the cut put it back. Returns what the marks copy.
 */
export function markPastedCut(
  registry: DocumentRegistry,
  id: string,
  writes: PasteWrite[],
  landed?: readonly Landing[]
): PastedCut {
  const copied = new Set<string>();
  const originals = new Map<LogicalId, Set<string>>();
  const cut = cutRecordOf(registry, id);
  if (!cut) return { copied, originals };
  // Characters a paragraph in the document holds count as taken. A paragraph in a removed row
  // or cell keeps its text, as the removal records no deletion of it, but it shows nowhere.
  const cutAway = new Map<LogicalId, boolean>();
  const shows = (holder: LogicalId): boolean => {
    let away = cutAway.get(holder);
    if (away === undefined) {
      away = inCutContainer(registry, holder);
      cutAway.set(holder, away);
    }
    return !away;
  };
  const taken = cut.identities.map((identity) => {
    const parsed = identity === null ? null : parseClientClock(identity);
    return !parsed || registry.inline.follow.holdersOf(identity!).some(shows);
  });
  let budget = MAX_FIND_STEPS;
  /** Where the run starts in the cut text, or -1: after `from` first, then anywhere free. */
  const find = (run: string, from: number): number => {
    for (const start of [from, 0]) {
      for (let at = cut.value.indexOf(run, start); at >= 0; at = cut.value.indexOf(run, at + 1)) {
        budget -= run.length;
        if (budget < 0) return -1;
        let free = true;
        for (let offset = 0; offset < run.length && free; offset += 1) free = !taken[at + offset];
        if (free) return at;
      }
    }
    return -1;
  };
  // A normal fragment paste records exactly where each copied paragraph landed.
  // Match a run at its recorded offset, including when two source cells contain the same text.
  const destinations = new Map<LogicalId, { start: number; offset: number; source: LogicalId }>();
  if (landed && cut.sourceParagraphs) {
    if (landed.length !== cut.sourceParagraphs.length) return { copied, originals };
    const starts = new Map<LogicalId, number>();
    cut.places.forEach((place, at) => {
      if (place !== null && !starts.has(place)) starts.set(place, at);
    });
    landed.forEach(({ paragraphId, offset }, index) => {
      const source = cut.sourceParagraphs![index]!;
      const start = starts.get(source);
      if (start !== undefined) destinations.set(paragraphId, { start, offset, source });
    });
  }
  let cursor = 0;
  writes.forEach((write, index) => {
    const after = [...write.after];
    let changed = false;
    for (const run of insertedRuns(write)) {
      const value = run.map((at) => after[at]!.insert as string).join('');
      const site = destinations.get(write.id);
      const start =
        landed && cut.sourceParagraphs
          ? site
            ? site.start + run[0]! - site.offset
            : -1
          : find(value, cursor);
      if (
        site &&
        (start < site.start ||
          !cut.value.startsWith(value, start) ||
          cut.places[start + value.length - 1] !== site.source ||
          run.some((_, at) => taken[start + at]))
      )
        continue;
      if (start < 0) continue;
      let origin: string | null = null;
      run.forEach((at, offset) => {
        const identity = cut.identities[start + offset]!;
        const paragraph = cut.places[start + offset]!;
        taken[start + offset] = true;
        copied.add(identity);
        const held = originals.get(paragraph) ?? new Set<string>();
        held.add(identity);
        originals.set(paragraph, held);
        // A copy names the identity of its first character, and each later character of one
        // insert copies the next identity. A change of formatting starts another insert.
        const previous = offset > 0 ? cut.identities[start + offset - 1]! : null;
        const sameInsert =
          offset > 0 &&
          attributeSignature(write.after[run[offset - 1]!]!.attributes) ===
            attributeSignature(write.after[at]!.attributes);
        if (!origin || !sameInsert || !isNextClock(previous, identity)) origin = identity;
        after[at] = {
          ...after[at]!,
          attributes: { ...after[at]!.attributes, [ORIGIN_KEY]: origin },
        };
      });
      cursor = start + value.length;
      changed = true;
    }
    if (changed) writes[index] = { ...write, after };
  });
  return { copied, originals };
}

/**
 * The inserted characters of a write, as runs of positions in `after`: consecutive inserts of
 * characters no move of this edit marked. An embed, or a character the write keeps, ends a run.
 */
function insertedRuns(write: PasteWrite): number[][] {
  const runs: number[][] = [];
  let run: number[] = [];
  let last = -2;
  for (const step of write.steps) {
    if (step.op !== 'ins') continue;
    const token = write.after[step.after]!;
    const plain =
      typeof token.insert === 'string' &&
      token.insert.length === 1 &&
      token.insert !== GAP &&
      !token.attributes[ORIGIN_KEY];
    if (!plain || step.after !== last + 1) {
      if (run.length > 0) runs.push(run);
      run = [];
    }
    if (plain) run.push(step.after);
    last = step.after;
  }
  if (run.length > 0) runs.push(run);
  return runs;
}

/**
 * Delete the cut characters a paste copied where the cut left them, as a move deletes what
 * it copies. A removed paragraph keeps its text, and a paragraph in a removed table keeps its
 * listing too; text typed after a character follows its copy only once that character is
 * deleted (`paragraph-text-identity.ts`). Characters a peer already deleted stay deleted.
 */
export function deletePastedOriginals(registry: DocumentRegistry, pasted: PastedCut): void {
  for (const [paragraph, held] of pasted.originals) {
    const text = registry.inline.textOf(paragraph);
    if (!text) continue;
    // A cut table (w:tbl, CT_Tbl, §17.4.37) or row (w:tr, CT_Row, §17.4.78) still lists the
    // paragraphs in its cells (w:tc, CT_Tc, §17.4.65). Publish the ordinary paragraph
    // tombstone on paste. Released readers can then follow text typed before the first moved
    // character. Undo restores this listing in the same step as the rest of the paste.
    if (!registry.isTombstoned(paragraph) && inCutContainer(registry, paragraph))
      registry.tombstone(paragraph);
    // By identity: an undo of an earlier paste puts the characters back as new items.
    const { ids } = registry.inline.viewOf(paragraph).shown(text).identities;
    const positions: number[] = [];
    ids.forEach((identity, position) => {
      if (identity !== null && held.has(identity)) positions.push(position);
    });
    if (positions.length === 0) continue;
    deletePositions(text, positions);
    registry.inline.follow.invalidate(paragraph);
  }
}

/** Kinds whose removal leaves the paragraphs in their cells listed. */
const CUT_CONTAINER_KINDS = new Set(['table', ...STRUCTURE_KINDS]);

/** Whether the paragraph is in a table, row, or cell that an edit removed and did not replace. */
function inCutContainer(registry: DocumentRegistry, paragraph: LogicalId): boolean {
  let at = registry.parentOf(paragraph);
  for (let depth = 0; at !== null && depth < registry.limits.maxTreeDepth; depth += 1) {
    const kind = registry.kindOf(at);
    if (
      kind !== null &&
      CUT_CONTAINER_KINDS.has(kind) &&
      registry.isTombstoned(at) &&
      !registry.replacedByOf(at)
    )
      return true;
    at = registry.parentOf(at);
  }
  return false;
}

/**
 * Take the characters a paste copied out of the deletion records of the cut, so the copies
 * show. Part of the paste's step: its undo records them as deleted again.
 */
export function releasePastedCut(
  registry: DocumentRegistry,
  keys: readonly string[],
  copied: ReadonlySet<string>
): void {
  if (copied.size > 0 && keys.length > 0) textDeletionsOf(registry.doc).release(keys, copied);
}

/** The deletion records of the replica's last cut or last drag, when its id is `id`. */
export function cutRecordKeys(registry: DocumentRegistry, id: string): readonly string[] {
  return cutRecordOf(registry, id)?.keys ?? [];
}
