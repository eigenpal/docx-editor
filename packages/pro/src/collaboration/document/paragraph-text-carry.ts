/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
/**
 * A paste of a cut's copy moves the cut text, so text a peer types into it follows.
 *
 * A cut removes whole paragraphs (`w:p`, CT_P, ECMA-376 Part 1 §17.3.1.22), or a table
 * (`w:tbl`, CT_Tbl, §17.4.37) with the paragraphs in its cells (`w:tc`, CT_Tc, §17.4.65). A
 * peer can type into one of those paragraphs before the cut reaches it, or before the paste
 * does. The paste writes new paragraphs from the clipboard copy, which holds none of that text.
 *
 * The editor links a cut to a paste of its copy explicitly (`clipboard-cut-link.ts` in core):
 * the delete's journal names the cut id and the copied paragraphs in order, and the paste's
 * journal names the same id and where each copied paragraph landed. Text decides nothing:
 * the copied paragraph at place `i` is the landed paragraph at place `i`. A paste without the
 * link, other text that equals the cut text, and a cut of another participant carry nothing.
 *
 * With the link, the paste is a move, as a drag is: the cut characters are deleted from the
 * removed paragraph, and the pasted characters are inserted as moved copies of them
 * (`paragraph-text-moves.ts`). Text a peer typed after a cut character then shows after its
 * copy (`paragraph-text-follow.ts`), whether it arrives before the paste or after it, on
 * every replica. An undo of the paste deletes the copies and puts the cut characters back.
 *
 * The memory of the cut is local and never replicated: only the participant that cut it
 * knows the paste of its copy.
 */
import type * as Y from 'yjs';
import type { CanonicalCutLinks } from '@docx-editor.dev/core/collaboration/replication';
import { parseClientClock, type LogicalId } from './identity.ts';
import type { MovePair, ParagraphWrite } from './paragraph-text-moves.ts';
import { diffTokens, tokensOfText, type Token } from './paragraph-text-diff.ts';
import type { TextIdentities } from './paragraph-text-identity.ts';
import type { DocumentRegistry } from './registry.ts';
import { deletedRunsOf, textDeletionsOf, type TextDeletions } from './paragraph-text-deletions.ts';

/** A cut, in shared identities: its id and the copied paragraphs in order. */
export interface SharedCutSource {
  readonly cutId: string;
  readonly paragraphIds: readonly LogicalId[];
}

/** A paste of a cut's copy, in shared identities: where each copied paragraph landed. */
export interface SharedCutPaste {
  readonly cutId: string;
  readonly landed: readonly { readonly paragraphId: LogicalId; readonly offset: number }[];
}

/** What links a journal to a cut, or to a paste of one, in shared identities. */
export interface CutLinks {
  readonly cut?: SharedCutSource;
  readonly paste?: SharedCutPaste;
}

/** A journal's links (`cutLinksOfJournal`), with the editor's ids resolved to shared ones. */
export function sharedCutLinks(
  links: CanonicalCutLinks,
  resolve: (id: string) => LogicalId
): CutLinks {
  return {
    ...(links.cut
      ? { cut: { cutId: links.cut.cutId, paragraphIds: links.cut.paragraphIds.map(resolve) } }
      : {}),
    ...(links.paste
      ? {
          paste: {
            cutId: links.paste.cutId,
            landed: links.paste.landed.map(({ paragraphId, offset }) => ({
              paragraphId: resolve(paragraphId),
              offset,
            })),
          },
        }
      : {}),
  };
}

/** What one copied paragraph that the cut removed showed. */
interface RemovedParagraph {
  readonly id: LogicalId;
  /** The identities of the characters it showed, in order. */
  readonly identities: readonly string[];
  /** Those characters, an object as U+FFFC: the text its copy holds. */
  readonly value: string;
}

/** The last cut of this replica's own edits. */
interface RememberedCut {
  readonly cutId: string;
  /** How many paragraphs the copy holds. */
  readonly count: number;
  /** The removed paragraphs, by their place in the copy. */
  readonly removed: Map<number, RemovedParagraph>;
}

/** Local state, never in shared state. */
const lastCutOf = new WeakMap<DocumentRegistry, RememberedCut>();

/** The most paragraphs one cut is remembered for; a larger cut carries nothing. */
const MAX_REMEMBERED_PARAGRAPHS = 4096;

/** The most characters one cut is remembered for; a larger cut carries nothing. */
const MAX_REMEMBERED_CHARACTERS = 1 << 18;

const OBJECT = '￼';
const valueOf = (token: Token): string =>
  typeof token.insert === 'string' ? token.insert : OBJECT;

/** A planned paragraph write, as `applyInlinePlan` builds it. */
export type CarryWrite = ParagraphWrite<Token> & {
  readonly id: LogicalId;
  readonly record: Y.Map<unknown>;
  readonly text: Y.Text | null;
  readonly shownIdentities: TextIdentities | null;
  readonly hidden: ReadonlySet<number>;
};

/** The tokens of `paragraph` whose identities are in `wanted`, in the order its text holds. */
function tokensWith(
  registry: DocumentRegistry,
  paragraph: LogicalId,
  wanted: (identity: string) => boolean
): { readonly tokens: Token[]; readonly identities: string[] } {
  const text = registry.inline.textOf(paragraph);
  if (!text) return { tokens: [], identities: [] };
  const ids = registry.inline.viewOf(paragraph).shown(text).identities.ids;
  const tokens: Token[] = [];
  const identities: string[] = [];
  for (const token of tokensOfText(text, undefined, {
    limits: registry.limits,
    paragraphId: paragraph,
  })) {
    const identity = ids[token.position!];
    if (!identity || !wanted(identity)) continue;
    tokens.push(token);
    identities.push(identity);
  }
  return { tokens, identities };
}

/**
 * Remember the paragraphs of a cut that its delete removed, with what each showed. Called in
 * the delete's transaction. Only a journal that names a cut replaces the memory, so typing or
 * other edits between a cut and its paste keep it.
 */
export function rememberCut(
  registry: DocumentRegistry,
  cut: SharedCutSource | undefined,
  shownBy: ReadonlyMap<LogicalId, readonly string[]>
): void {
  if (!cut) return;
  lastCutOf.delete(registry);
  if (cut.paragraphIds.length > MAX_REMEMBERED_PARAGRAPHS) return;
  let characters = 0;
  const removed = new Map<number, RemovedParagraph>();
  cut.paragraphIds.forEach((id, place) => {
    const shown = shownBy.get(id);
    if (!shown || shown.length === 0) return;
    characters += shown.length;
    if (characters > MAX_REMEMBERED_CHARACTERS) return;
    const showed = new Set(shown);
    const { tokens, identities } = tokensWith(registry, id, (identity) => showed.has(identity));
    removed.set(place, { id, identities, value: tokens.map(valueOf).join('') });
  });
  if (characters > MAX_REMEMBERED_CHARACTERS) return;
  lastCutOf.set(registry, { cutId: cut.cutId, count: cut.paragraphIds.length, removed });
}

/** Whether a paragraph, or a node that holds it, is out of the document. */
function outOfDocument(registry: DocumentRegistry, paragraph: LogicalId): boolean {
  let at: LogicalId | null = paragraph;
  for (let depth = 0; at !== null && depth <= registry.limits.maxTreeDepth; depth += 1) {
    if (registry.isTombstoned(at)) return true;
    const parent: LogicalId | null = registry.parentOf(at);
    if (parent === null) {
      const root = at;
      return !registry.partEntries().some((part) => part.rootLogicalId === root);
    }
    at = parent;
  }
  return true;
}

/**
 * Where the copy of `value` starts in a landed write: at the landed offset, when the text there
 * spells it and the paste inserted some of it (the diff can keep equal old characters), or
 * else at the one place of inserted characters that spell it. Null when neither holds, so
 * nothing is guessed.
 */
function startIn(write: CarryWrite, offset: number, value: string): number | null {
  const inserted = new Set<number>();
  for (const step of write.steps) if (step.op === 'ins') inserted.add(step.after);
  const spells = (start: number): boolean =>
    write.after
      .slice(start, start + value.length)
      .map(valueOf)
      .join('') === value;
  const span = (start: number) => Array.from({ length: value.length }, (_, at) => start + at);
  if (spells(offset) && span(offset).some((at) => inserted.has(at))) return offset;
  let found: number | null = null;
  for (let start = 0; start + value.length <= write.after.length; start += 1) {
    if (!span(start).every((at) => inserted.has(at)) || !spells(start)) continue;
    if (found !== null) return null;
    found = start;
  }
  return found;
}

/** Whether a peer's character still counts: no participant deleted it, and no copy shows. */
function isLate(registry: DocumentRegistry, deletions: TextDeletions, identity: string): boolean {
  const parsed = parseClientClock(identity);
  if (!parsed || deletions.isDeleted(parsed.client, parsed.clock)) return false;
  return registry.inline.follow.shownCopy(identity) === null;
}

/**
 * Make a paste of the remembered cut's copy a move. Adds to `writes` one write per removed
 * paragraph that deletes the cut characters still there and the text peers typed among them,
 * puts that text among the pasted characters, and returns the pairs for `markMoves`, which
 * marks each pasted character as a copy of its cut character. Text that a peer types later
 * follows its copy (`paragraph-text-follow.ts`).
 */
export function carryCutText(
  registry: DocumentRegistry,
  writes: CarryWrite[],
  paste: SharedCutPaste | undefined
): CarriedCut {
  const cut = lastCutOf.get(registry);
  const none: CarriedCut = { pairs: [], identities: [] };
  if (!paste || !cut || paste.cutId !== cut.cutId) return none;
  // Its text moves once; a second paste of the same copy is a copy.
  lastCutOf.delete(registry);
  // A copy that does not hold one paragraph for each copied one is not this cut's.
  if (paste.landed.length !== cut.count) return none;
  const deletions = textDeletionsOf(registry.doc);
  const pairs: MovePair[] = [];
  const identities: string[] = [];
  for (const [place, removed] of cut.removed) {
    const landed = paste.landed[place]!;
    const target = writes.findIndex((write) => write.id === landed.paragraphId);
    if (target < 0 || writes.some((write) => write.id === removed.id)) continue;
    const text = registry.inline.textOf(removed.id);
    if (!text || !outOfDocument(registry, removed.id)) continue;
    const start = startIn(writes[target]!, landed.offset, removed.value);
    if (start === null) continue;
    const order = new Map(removed.identities.map((identity, at) => [identity, at]));
    const shown = registry.inline.viewOf(removed.id).shown(text);
    const context = { limits: registry.limits, paragraphId: removed.id };
    // The cut characters still there (a peer can have deleted some), and the characters peers
    // typed among them, each with the number of cut characters before it in the copy.
    const kept = new Set<number>();
    const lateAt = new Map<number, number>();
    let copied = 0;
    for (const token of tokensOfText(text, undefined, context)) {
      const identity = shown.identities.ids[token.position!];
      if (!identity) continue;
      const at = order.get(identity);
      if (at !== undefined) {
        kept.add(token.position!);
        copied = at + 1;
      } else if (typeof token.insert === 'string' && isLate(registry, deletions, identity)) {
        kept.add(token.position!);
        lateAt.set(token.position!, copied);
      }
    }
    if (kept.size === 0) continue;
    const hidden = new Set<number>();
    for (let position = 0; position < text.length; position += 1) {
      if (!kept.has(position)) hidden.add(position);
    }
    const before = tokensOfText(text, hidden, context);
    const source = writes.length;
    writes.push({
      id: removed.id,
      record: registry.schema.nodes.get(removed.id) as Y.Map<unknown>,
      text,
      before,
      after: [],
      steps: diffTokens(before, [], true),
      identities: shown.identities.ids,
      shownIdentities: shown.identities,
      hidden,
    });
    // The pasted characters with the peers' text put among them, in the removed order.
    const into = writes[target]!;
    const pasted = into.after.slice(start, start + removed.value.length);
    const landedTokens: Token[] = [];
    let next = 0;
    before.forEach((token, index) => {
      const late = lateAt.get(token.position!);
      if (late === undefined) {
        const at = order.get(shown.identities.ids[token.position!]!)!;
        while (next <= at) landedTokens.push(pasted[next++]!);
        pairs.push({ source, before: index, target, after: start + landedTokens.length - 1 });
        identities.push(shown.identities.ids[token.position!]!);
        return;
      }
      while (next < late) landedTokens.push(pasted[next++]!);
      const neighbour = pasted[late > 0 ? late - 1 : 0]!;
      const { position: _position, ...like } = neighbour;
      landedTokens.push({
        ...like,
        key: token.key,
        strong: token.key + neighbour.strong.slice(neighbour.key.length),
        insert: token.insert,
      });
      pairs.push({ source, before: index, target, after: start + landedTokens.length - 1 });
    });
    while (next < pasted.length) landedTokens.push(pasted[next++]!);
    if (lateAt.size === 0) continue;
    const after = [
      ...into.after.slice(0, start),
      ...landedTokens,
      ...into.after.slice(start + pasted.length),
    ];
    writes[target] = { ...into, after, steps: diffTokens(into.before, after, true) };
    // The peers' text is not in the editor's tree, so the editor takes the shared view.
    registry.inline.noteDrift();
  }
  return { pairs, identities };
}

/** The moves of a paste of the cut's copy, and the cut characters they copy. */
export interface CarriedCut {
  readonly pairs: readonly MovePair[];
  readonly identities: readonly string[];
}

/**
 * Release from this replica's deletion records the cut characters the paste copied, so the
 * copies show (`TextDeletions.release`). Characters the moves did not copy stay deleted.
 */
export function releaseCarried(
  registry: DocumentRegistry,
  carried: CarriedCut,
  copied: ReadonlySet<string>
): void {
  const moved = carried.identities.filter((identity) => copied.has(identity));
  textDeletionsOf(registry.doc).release(deletedRunsOf(moved));
}
