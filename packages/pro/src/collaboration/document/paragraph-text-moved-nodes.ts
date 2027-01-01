/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
/**
 * Nodes that a move took to another paragraph (`w:p`, CT_P, ECMA-376 Part 1 §17.3.1.22), as a
 * tab (`w:tab`, §17.3.3.32), a break (`w:br`, CT_Br, §17.3.3.1), or a picture.
 *
 * A move writes a node again and deletes its old item, which then holds nothing: a reader
 * cannot tell it from a deleted node or format marker. So the new item gets a mark that names
 * the old one. Text typed beside the old item at the same time then shows on the same side
 * of the new one. A participant that does not read these marks shows the text right beside
 * its character.
 */
import * as Y from 'yjs';
import { parseClientClock, type LogicalId } from './identity.ts';
import type { Token } from './paragraph-text-diff.ts';
import type { FollowingText } from './paragraph-text-follow-types.ts';
import {
  itemIdentity,
  nodeIdentity,
  type Identity,
  type TextIdentities,
} from './paragraph-text-identity.ts';
import { marksOfText, textMarksOf } from './paragraph-text-marks.ts';
import type { ParagraphWrite } from './paragraph-text-moves.ts';
import { firstItem, structAt } from './yjs-items.ts';

/** The item each node stands in before a plan's writes delete it there, by node. */
export function nodesTakenOut(
  writes: readonly (ParagraphWrite<Token> & { readonly shownIdentities: TextIdentities | null })[]
): ReadonlyMap<string, string> {
  const taken = new Map<string, string>();
  for (const { steps, before, shownIdentities } of writes) {
    for (const step of steps) {
      if (step.op !== 'del') continue;
      const { insert, position } = before[step.before]!;
      if (typeof insert === 'string' || !('n' in insert) || position === undefined) continue;
      const item = shownIdentities?.items[position];
      if (item) taken.set(insert.n, item);
    }
  }
  return taken;
}

/** Mark `item`, a node written again, with the item `from` it was taken out of. */
export function markMovedNode(doc: Y.Doc, item: Y.Item, from: string): void {
  const old = parseClientClock(from);
  if (!old) return;
  const marks = textMarksOf(doc);
  const identity = nodeIdentity(marks, old.client, old.clock);
  marks.markCopy('node', item.id.client, item.id.clock, 1, identity);
}

/**
 * On which side of a moved node, as the tab in `Name>12`, text stood in the paragraph it was
 * typed in. One paragraph's read shares it, so each source is read once.
 */
export class NodeSides {
  /** Where each character and node of a source stands, by identity and by item ID. */
  private readonly places = new Map<LogicalId, ReadonlyMap<Identity, number>>();

  constructor(
    private readonly shownIn: Y.Text,
    private readonly textOf: (paragraphId: LogicalId) => Y.Text | null
  ) {}

  /** Whether the node in the item `node` stood between `piece` and what it is placed beside. */
  isBetween(piece: PlacedPiece, node: string): boolean {
    const id = parseClientClock(node);
    const source = this.textOf(piece.source);
    if (!id || !source || source === this.shownIn) return false;
    const origin = nodeIdentity(marksOfText(this.shownIn), id.client, id.clock);
    const places = this.placesIn(piece.source, source);
    const at = places.get(origin);
    if (at === undefined) return false;
    const beside = typedBeside(source, piece, origin);
    const edge = beside === null ? undefined : places.get(beside);
    if (edge === undefined) return false;
    // A node on the far side of the character the text is placed beside was not between them:
    // the tab in `>dX` stands in front of `d`, and `X` behind it.
    const anchor = places.get(piece.after);
    if (anchor !== undefined && (piece.before ? at > anchor : at < anchor)) return false;
    return piece.before ? at >= edge : at <= edge;
  }

  private placesIn(source: LogicalId, text: Y.Text): ReadonlyMap<Identity, number> {
    let places = this.places.get(source) as Map<Identity, number> | undefined;
    if (places) return places;
    this.places.set(source, (places = new Map()));
    const marks = marksOfText(text);
    let at = 0;
    for (let item = firstItem(text); item; item = item.right) {
      const { client, clock: start } = item.id;
      for (let clock = start; clock < start + item.length; clock += 1, at += 1) {
        places.set(`${client}:${clock}`, at);
        const identity = nodeIdentity(marks, client, clock);
        if (!places.has(identity)) places.set(identity, at);
        // A character that an earlier move brought here keeps its first identity.
        const copied = itemIdentity(text, item, clock - start);
        if (!places.has(copied)) places.set(copied, at);
      }
    }
    return places;
  }
}

/** How many characters and markers of its own author a piece can stand behind. */
const MAX_OWN = 64;

/**
 * The item that stood in front of a piece when it was typed, or after it for one placed before
 * its anchor. What stands between the two came at the same time or later, as the copies of a
 * join that a peer made: the text was not typed on the far side of those.
 */
function typedBeside(
  source: Y.Text,
  { items, before }: PlacedPiece,
  node: Identity
): string | null {
  const id = parseClientClock(items[before ? items.length - 1 : 0]!);
  const item = id && source.doc ? structAt(source.doc, id) : null;
  if (!id || !item) return null;
  const { client, clock } = id;
  if (before && clock < item.lastId.clock) return `${client}:${clock + 1}`;
  if (!before && clock > item.id.clock) return `${client}:${clock - 1}`;
  const beside = before ? item.rightOrigin : item.origin;
  if (!beside) return null;
  const front = before ? beside : behindOwn(source, beside, client, node);
  return front && `${front.client}:${front.clock}`;
}

/**
 * What stands in front of the items `client` wrote right before it typed. Typing in an empty
 * paragraph writes its formatting first, and an undone word stays in front of the next one as
 * deleted text. Neither is what the text was typed beside, but `node` is, also when it is the
 * typist's own and a peer's join took it away.
 */
function behindOwn(source: Y.Text, from: Y.ID, client: number, node: Identity): Y.ID | null {
  const marks = marksOfText(source);
  let beside: Y.ID | null = from;
  let left = MAX_OWN;
  while (beside?.client === client) {
    const item: Y.Item | null = structAt(source.doc!, beside);
    if (!item || !(item.deleted || item.content instanceof Y.ContentFormat)) break;
    // Collection merges deleted items on some replicas, so count and compare each clock.
    for (let clock = beside.clock; clock >= item.id.clock; clock -= 1) {
      if (nodeIdentity(marks, client, clock) === node) return { client, clock };
      left -= 1;
      if (left < 0) return from;
    }
    beside = item.origin;
  }
  return beside;
}

/** What {@link NodeSides} reads of following text. */
type PlacedPiece = Pick<FollowingText, 'source' | 'items' | 'before' | 'after'>;
