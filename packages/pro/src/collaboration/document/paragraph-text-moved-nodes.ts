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
import { nodeIdentity, type Identity, type TextIdentities } from './paragraph-text-identity.ts';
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
    const beside = typedBeside(source, piece);
    const edge = beside === null ? undefined : places.get(beside);
    if (edge === undefined) return false;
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
      }
    }
    return places;
  }
}

/** How many format markers of its own a piece can stand behind: one for each property. */
const MAX_MARKERS = 16;

/**
 * The item that stood in front of a piece when it was typed, or after it for one placed before
 * its anchor. What stands between the two came at the same time or later, as the copies of a
 * join that a peer made: the text was not typed on the far side of those.
 */
function typedBeside(source: Y.Text, { items, before }: PlacedPiece): string | null {
  const id = parseClientClock(items[before ? items.length - 1 : 0]!);
  const item = id && source.doc ? structAt(source.doc, id) : null;
  if (!id || !item) return null;
  const { client, clock } = id;
  if (before && clock < item.lastId.clock) return `${client}:${clock + 1}`;
  if (!before && clock > item.id.clock) return `${client}:${clock - 1}`;
  let beside = before ? item.rightOrigin : item.origin;
  // Typing in an empty paragraph writes its formatting first, and stands behind that marker.
  for (let depth = 0; !before && beside?.client === client && depth < MAX_MARKERS; depth += 1) {
    const marker: Y.Item | null = structAt(source.doc!, beside);
    if (marker?.deleted !== false || !(marker.content instanceof Y.ContentFormat)) break;
    beside = marker.origin;
  }
  return beside && `${beside.client}:${beside.clock}`;
}

/** What {@link NodeSides} reads of following text. */
type PlacedPiece = Pick<FollowingText, 'source' | 'items' | 'before'>;
