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
import { IdentityIndex, type IdentityRun } from './paragraph-identity-index.ts';
import type { Token } from './paragraph-text-diff.ts';
import type { FollowingText, PlacedText } from './paragraph-text-follow-types.ts';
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

/** The identities of what a piece of following text shows, its nodes among them. */
export function identitiesIn(source: Y.Text, piece: PlacedText): readonly (Identity | null)[] {
  if (!piece.identities.includes(null)) return piece.identities;
  const marks = marksOfText(source);
  return piece.identities.map((identity, at) => {
    const id = identity === null ? parseClientClock(piece.items[at]!) : null;
    return id ? nodeIdentity(marks, id.client, id.clock) : identity;
  });
}

/** Mark `item`, a node written again, with the item `from` it was taken out of. */
export function markMovedNode(doc: Y.Doc, item: Y.Item, from: string): void {
  const old = parseClientClock(from);
  if (!old) return;
  const marks = textMarksOf(doc);
  const identity = nodeIdentity(marks, old.client, old.clock);
  marks.markCopy('node', item.id.client, item.id.clock, 1, identity);
}

/** Which live paragraphs hold the nodes that moves wrote again, by the nodes' identities. */
export class MovedNodes {
  private readonly index = new IdentityIndex();

  /** Replace what one paragraph holds. Returns the nodes that came or went. */
  update(paragraph: LogicalId, identities: TextIdentities | null): readonly IdentityRun[] {
    const runs: IdentityRun[] = [];
    for (const identity of identities?.nodes.values() ?? []) {
      const id = parseClientClock(identity);
      if (id) runs.push({ client: id.client, start: id.clock, end: id.clock + 1, kind: 'move' });
    }
    return this.index.update(paragraph, runs).changed;
  }

  /** The paragraphs that hold a node a move wrote again. */
  holdersOf(identity: Identity): LogicalId[] {
    const id = parseClientClock(identity);
    return id ? this.index.holdersOf('move', id.client, id.clock) : [];
  }

  /** The nodes in `runs` that moves wrote again and a live paragraph holds. */
  *within(runs: readonly IdentityRun[]): Iterable<Identity> {
    for (const { client, start, end } of runs)
      for (const { run } of this.index.overlapping('move', client, start, end))
        yield `${client}:${run.start}`;
  }

  /**
   * What a piece shows, without the nodes that a live paragraph holds too: text that waits
   * beside such a node goes to that paragraph.
   */
  onlyIn(source: Y.Text | null, piece: PlacedText): readonly (Identity | null)[] {
    if (!source) return piece.identities;
    return identitiesIn(source, piece).map((identity, at) =>
      identity !== null && piece.identities[at] === null && this.holdersOf(identity).length > 0
        ? null
        : identity
    );
  }

  /** The nodes that more than one paragraph holds: document order decides between those. */
  contested(): readonly IdentityRun[] {
    return this.index.contested().runs;
  }

  clear(): void {
    this.index.clear();
  }
}

/**
 * On which side of a moved node, as the tab in `Name>12`, text stood in the paragraph it was
 * typed in. One paragraph's read shares it, so each source is read once.
 */
export class NodeSides {
  /** Where each character and node of a source stands, by identity and by item ID. */
  private readonly places = new Map<LogicalId, ReadonlyMap<Identity, number>>();
  /** What each piece was typed beside, read once for all the nodes it can stand past. */
  private readonly edges = new Map<PlacedPiece, TypedBeside | null>();

  constructor(
    private readonly shownIn: Y.Text,
    private readonly textOf: (paragraphId: LogicalId) => Y.Text | null
  ) {}

  /** What a piece shows here, its nodes among them (`identitiesIn`). */
  identitiesOf(piece: FollowingText): readonly (Identity | null)[] {
    const source = this.textOf(piece.source);
    return source ? identitiesIn(source, piece) : piece.identities;
  }

  /** Whether the node in the item `node` stood between `piece` and what it is placed beside. */
  isBetween(piece: PlacedPiece, node: string): boolean {
    const id = parseClientClock(node);
    const source = this.textOf(piece.source);
    if (!id || !source || source === this.shownIn) return false;
    const origin = nodeIdentity(marksOfText(this.shownIn), id.client, id.clock);
    const places = this.placesIn(piece.source, source);
    const at = places.get(origin);
    if (at === undefined) return false;
    let beside = this.edges.get(piece);
    if (beside === undefined) this.edges.set(piece, (beside = typedBeside(source, piece)));
    if (!beside) return false;
    const edge = places.get(beside.own.get(origin) ?? beside.item);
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

/** What a piece was typed beside. */
interface TypedBeside {
  /** The item in front of it, or after it for a piece placed before its anchor. */
  readonly item: string;
  /** The nodes among the typist's own items passed on the way, by identity, with their items. */
  readonly own: ReadonlyMap<Identity, string>;
}

/**
 * The item that stood in front of a piece when it was typed, or after it for one placed before
 * its anchor. What stands between the two came at the same time or later, as the copies of a
 * join that a peer made: the text was not typed on the far side of those.
 */
function typedBeside(source: Y.Text, { items, before }: PlacedPiece): TypedBeside | null {
  const id = parseClientClock(items[before ? items.length - 1 : 0]!);
  const item = id && source.doc ? structAt(source.doc, id) : null;
  if (!id || !item) return null;
  const { client, clock } = id;
  if (before && clock < item.lastId.clock) return besideOnly({ client, clock: clock + 1 });
  if (!before && clock > item.id.clock) return besideOnly({ client, clock: clock - 1 });
  const beside = before ? item.rightOrigin : item.origin;
  if (!beside) return null;
  return before ? besideOnly(beside) : behindOwn(source, beside, client);
}

const besideOnly = ({ client, clock }: Y.ID): TypedBeside => ({
  item: `${client}:${clock}`,
  own: new Map(),
});

/**
 * What stands in front of the items `client` wrote right before it typed. Typing in an empty
 * paragraph writes its formatting first, and an undone word stays in front of the next one as
 * deleted text. Neither is what the text was typed beside, but a node is, also when it is the
 * typist's own and a peer's join took it away.
 */
function behindOwn(source: Y.Text, from: Y.ID, client: number): TypedBeside {
  const marks = marksOfText(source);
  const own = new Map<Identity, string>();
  let beside: Y.ID | null = from;
  let left = MAX_OWN;
  while (beside?.client === client) {
    const item: Y.Item | null = structAt(source.doc!, beside);
    if (!item || !(item.deleted || item.content instanceof Y.ContentFormat)) break;
    // Collection merges deleted items on some replicas, so count and compare each clock.
    for (let clock = beside.clock; clock >= item.id.clock; clock -= 1) {
      const identity = nodeIdentity(marks, client, clock);
      if (!own.has(identity)) own.set(identity, `${client}:${clock}`);
      left -= 1;
      if (left < 0) return { ...besideOnly(from), own };
    }
    beside = item.origin;
  }
  return { item: beside ? `${beside.client}:${beside.clock}` : '', own };
}

/** What {@link NodeSides} reads of following text. */
type PlacedPiece = Pick<FollowingText, 'source' | 'items' | 'before' | 'after'>;
