/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
/**
 * Which paragraph's shared text holds each inline ID. Derived, never replicated.
 *
 * Runs, text elements, run properties and wrappers live in a paragraph's shared text as
 * attributes, not as records, and an embedded node is listed by no child array. The registry
 * asks this index for their paragraph: to dirty it when they change, to answer `parentOf`,
 * and to route a local edit of them to that paragraph's text.
 *
 * Concurrent edits can leave one shell ID in several paragraphs: a peer types into a run
 * that another peer's split moved to a new paragraph. The ID shows bare in the first holder
 * by ID and tagged in the others, so every replica shows the same unique IDs.
 */
import type { JoinBoundaries } from './join-sequences.ts';
import { rejectDangerousKey } from './limits.ts';
import { fieldOf, holderItem, structAt } from './yjs-items.ts';
import * as Y from 'yjs';
import { asLogicalId, parseClientClock, type LogicalId } from './identity.ts';
import { keyId } from './registry-node-reads.ts';
import {
  isNodeMap,
  type PackageSchema,
  nodeRecordJoinedAfter,
  nodeRecordReplacedBy,
  nodeRecordTombstoned,
  joinRankOf,
} from './schema.ts';
import { relocatedMarkerLineage } from './relocated-markers.ts';
import { joinAnchors } from './paragraph-text-identity.ts';
import { undoneIntoOf } from './undo-unlisted-text.ts';
import type { DocumentLimits } from './limits.ts';
import {
  decodeAttributes,
  INLINE_FIELD,
  repairedTextId,
  repairedTextRun,
} from './paragraph-text.ts';
import { EmbedHolderChoice } from './embed-holder-choice.ts';
import { TextFollow, type DocumentOrder, type ShownText } from './paragraph-text-follow.ts';

/** How one paragraph shows what it shares with other paragraphs. */
export interface ParagraphView {
  /** The ID a shell shows here. */
  shownId(id: string): string;
  /** An ID derived from a shown one, made different from any another paragraph shows. */
  freeId(id: string): string;
  /** Which characters of the paragraph's text show, and what text of others shows here. */
  shown(text: Y.Text, observed?: Map<string | null, string>): ShownText;
  /** Another paragraph's shared text, for text that follows a move into this one. */
  textOf(paragraphId: LogicalId): Y.Text | null;
  /** Note that the view shows something the paragraph's text does not say. */
  noteDrift(): void;
  /**
   * Whether an embedded node shows out of `holder`'s text: this paragraph's own, or the text
   * that follows a move or a join into it. A node several texts embed shows out of one of them
   * (`InlineIndex.showingHolder`).
   */
  showsEmbed(id: string, holder: LogicalId): boolean;
  /** The marker a relocated marker copy replaced, or null (`relocated-markers.ts`). */
  lineageOf?(id: string): string | null;
  /** Whether a node shows where a parent lists it, as a restored original does. */
  listed?(id: string): boolean;
}

/** What {@link isOutOfDocument} reads of the registry. */
export interface DocumentPlacement {
  readonly schema: Pick<PackageSchema, 'parts'>;
  readonly limits: DocumentLimits;
  isTombstoned(id: LogicalId): boolean;
  parentOf(id: LogicalId): LogicalId | null;
  partEntries(): readonly { readonly rootLogicalId: string }[];
}

/**
 * Whether a paragraph is out of the document: it, or a node that holds it, is deleted, or
 * no part's root holds it. A deletion of a table (`w:tbl`, CT_Tbl, ECMA-376 Part 1 §17.4.37)
 * leaves the paragraphs in its cells (`w:tc`, CT_Tc, §17.4.65) as they were, so the
 * paragraphs' own records do not say that they are gone. `parentOf` names the
 * node whose child array lists a node; the registry passes its listings while it indexes text.
 */
export function isOutOfDocument(
  registry: DocumentPlacement,
  paragraph: LogicalId,
  parentOf: (id: LogicalId) => LogicalId | null = (id) => registry.parentOf(id)
): boolean {
  let at: LogicalId | null = paragraph;
  for (let depth = 0; at !== null && depth <= registry.limits.maxTreeDepth; depth += 1) {
    if (registry.isTombstoned(at)) return true;
    const parent: LogicalId | null = parentOf(at);
    if (parent === null) {
      const root = at;
      // Parsed roots carry the part name. Check that entry first so asking about
      // Redo does not repeatedly sort the part directory. A name alone proves
      // nothing. A minted or renamed root still needs the directory lookup.
      const separator = root.indexOf('#');
      if (separator > 0) {
        const name = root.slice(0, separator);
        const entry = registry.schema.parts.get(name);
        if (!rejectDangerousKey(name) && isNodeMap(entry) && entry.get('rootId') === root)
          return false;
      }
      return !registry.partEntries().some((part) => part.rootLogicalId === root);
    }
    at = parent;
  }
  return true;
}

/**
 * The ten-digit tag a paragraph adds to a shell ID that an earlier paragraph shows. Digits
 * only, so encoding strips it as it strips a repeat's count.
 */
function paragraphTag(paragraphId: string): string {
  let hash = 0x811c9dc5;
  for (let at = 0; at < paragraphId.length; at += 1) {
    hash = Math.imul(hash ^ paragraphId.charCodeAt(at), 0x01000193) >>> 0;
  }
  return String(hash).padStart(10, '0');
}

const TAG = /^\d{10}$/;

/** The ID another one derives from, and what the derivation added, or null for a plain ID. */
function derivedFrom(id: string): { readonly base: string; readonly part: string } | null {
  const at = id.endsWith('/value') ? id.length - '/value'.length : id.lastIndexOf('~');
  return at > 0 ? { base: id.slice(0, at), part: id.slice(at + 1) } : null;
}

/** How many derivations of a changed ID are read. A peer can write any ID, so there is a limit. */
const MAX_DERIVATIONS = 64;

/**
 * The paragraphs whose text names one ID, with the first of them by ID at hand. A peer can
 * name one ID in any number of texts, and every view of each asks for the first, so it is
 * kept in a heap rather than found by a scan. Removed holders leave the heap lazily.
 */
class Holders extends Set<LogicalId> {
  private readonly heap: LogicalId[] = [];

  override add(id: LogicalId): this {
    if (!this.has(id)) {
      super.add(id);
      // Built by `Set`'s constructor before the heap exists; it adds nothing then.
      if (this.heap) this.push(id);
    }
    return this;
  }

  first(): LogicalId {
    const heap = this.heap;
    while (heap.length > 0 && !this.has(heap[0]!)) this.pop();
    return heap[0]!;
  }

  private push(id: LogicalId): void {
    const heap = this.heap;
    heap.push(id);
    for (let at = heap.length - 1; at > 0;) {
      const parent = (at - 1) >> 1;
      if (heap[parent]! <= heap[at]!) break;
      [heap[parent], heap[at]] = [heap[at]!, heap[parent]!];
      at = parent;
    }
  }

  private pop(): void {
    const heap = this.heap;
    const last = heap.pop()!;
    if (heap.length === 0) return;
    heap[0] = last;
    for (let at = 0; ;) {
      const left = 2 * at + 1;
      const right = left + 1;
      let least = at;
      if (left < heap.length && heap[left]! < heap[least]!) least = left;
      if (right < heap.length && heap[right]! < heap[least]!) least = right;
      if (least === at) break;
      [heap[least], heap[at]] = [heap[at]!, heap[least]!];
      at = least;
    }
  }
}

function firstHolder(holders: ReadonlySet<LogicalId>): LogicalId {
  return (holders as Holders).first();
}

/** The node IDs one stretch of text names in its attributes. */
function idsOfAttributes(attributes: ReturnType<typeof decodeAttributes>): string[] {
  const ids: string[] = [];
  for (const id of [
    attributes.run?.id,
    attributes.runProperties?.id,
    attributes.text?.id,
    attributes.textValueId,
    ...attributes.wrap.map((wrapper) => wrapper.id),
  ]) {
    if (id) ids.push(id);
  }
  return ids;
}

export class InlineIndex {
  /** The paragraphs whose shared text names each ID. */
  private readonly holders = new Map<string, Holders>();
  private readonly idsOf = new Map<LogicalId, Set<string>>();
  private readonly embeds = new Set<string>();
  /** For each embedded node several texts name, those of its holders that are in the document. */
  private readonly listed = new Map<string, Holders>();
  /** Of those, the one that shows each node, for nodes several paragraphs in the document hold. */
  private readonly shownIn = new Map<string, LogicalId>();
  /**
   * Nodes whose holders, or the texts of these, changed since `settleShown`, with the holder
   * that showed each before. One change can name a node in any number of texts, so the index
   * chooses once after all of them, not once for each.
   */
  private readonly unsettled = new Map<string, LogicalId>();
  private readonly choice: EmbedHolderChoice;
  /** Paragraphs whose shown IDs changed because another paragraph's text changed. */
  private readonly affected = new Set<LogicalId>();
  /** A registry over a document it did not load reads every text on first use. */
  private built = false;
  /** Each paragraph by its tag, once a text takes or gives up a tagged ID. */
  private byTag: Map<string, LogicalId> | null = null;
  /** Whether a view read since the last `takeDrift` showed something its text does not say. */
  private drift = false;
  readonly follow: TextFollow;

  constructor(
    private readonly nodes: Y.Map<Y.Map<unknown>>,
    private readonly limits: DocumentLimits,
    private readonly isDeleted: (paragraphId: LogicalId) => boolean,
    order: DocumentOrder,
    /** Hears each paragraph whose text or marks changed, before the index is first built too. */
    private readonly textChanged: (paragraphId: LogicalId) => void = () => {},
    /** Whether a paragraph is out of the document (`isOutOfDocument`). */
    private readonly isGone: (paragraphId: LogicalId) => boolean = isDeleted,
    boundariesOf: (id: LogicalId) => JoinBoundaries | undefined = () => undefined
  ) {
    this.choice = new EmbedHolderChoice({
      recordOf: (paragraph) => this.nodes.get(paragraph),
      textOf: (paragraph) => this.textOf(paragraph),
      order,
      shownCopy: (identity) => this.follow.shownCopy(identity),
    });
    this.follow = new TextFollow(
      (id) => this.textOf(id),
      isDeleted,
      order,
      (paragraphs) => this.noteOthers(paragraphs),
      (identity) => this.paragraphHolding(identity),
      (paragraphId) => {
        const record = this.nodes.get(paragraphId);
        if (!nodeRecordTombstoned(record)) return undoneIntoOf(record);
        // Only a join names a survivor (`tombstoneRemoved` in journal.ts). A deletion has none.
        const paragraph = nodeRecordReplacedBy(record);
        const text = paragraph && this.textOf(paragraph);
        if (!paragraph || !text) return null;
        const joined = nodeRecordJoinedAfter(record);
        return {
          paragraph,
          atStart: joined?.identity === null,
          ...(joined?.identity ? { anchors: joinAnchors(text, joined.identity) } : {}),
          joinRank: joinRankOf(record, joined?.sequence ?? 0),
        };
      },
      isGone,
      boundariesOf
    );
  }

  /** The paragraph whose shared text holds the item of `client:clock`, deleted or not. */
  private paragraphHolding(identity: string): LogicalId | null {
    const parsed = parseClientClock(identity);
    const doc = this.nodes.doc;
    if (!doc || !parsed) return null;
    const { client, clock } = parsed;
    const text = structAt(doc, { client, clock })?.parent;
    if (!(text instanceof Y.Text) || fieldOf(text) !== INLINE_FIELD) return null;
    const record = holderItem(text)?.parent;
    const key = record instanceof Y.Map ? fieldOf(record) : null;
    if (key === null || rejectDangerousKey(key)) return null;
    const id = keyId(key);
    return this.textOf(id) === text ? id : null;
  }

  /** Whether a paragraph is deleted or unlisted, so its text shows only where it follows. */
  isDeletedParagraph(paragraphId: LogicalId): boolean {
    return this.isDeleted(paragraphId);
  }

  /** A paragraph's shared inline text, or null for a node that has none. */
  textOf(paragraphId: string): Y.Text | null {
    const record = this.nodes.get(paragraphId);
    if (!isNodeMap(record)) return null;
    const text = record.get(INLINE_FIELD);
    return text instanceof Y.Text ? text : null;
  }

  /** The paragraph that shows this ID, or an ID derived from it. */
  owner(id: string): LogicalId | null {
    this.ensureBuilt();
    let candidate = id;
    const tags: string[] = [];
    for (let depth = 0; depth < 64; depth += 1) {
      const holders = this.holders.get(candidate);
      if (holders) {
        // A tag names the paragraph that shows the node, whatever holds its shell now. A join
        // can copy a tagged ID out of a paragraph it removes, which then shows nothing. After a
        // split, the copy's text shows as `<run>~<tag>~<older tag>~t`: a paragraph tags its run
        // in front of what the text's own ID already has. So the first live paragraph counts.
        let tagged: LogicalId | null = null;
        for (const tag of tags) {
          const named = this.taggedOwner(tag, holders);
          if (named && !this.isDeleted(named)) return named;
          tagged ??= named;
        }
        const shown = this.showingHolder(candidate, holders);
        return tagged && this.isDeleted(shown) ? tagged : shown;
      }
      // A shell a repair gave the paragraph derives from the paragraph's own ID.
      if (candidate !== id && this.textOf(candidate)) return asLogicalId(candidate);
      const at = candidate.lastIndexOf('~');
      if (at < 0) return null;
      const segment = candidate.slice(at + 1);
      if (TAG.test(segment)) tags.unshift(segment);
      candidate = candidate.slice(0, at);
    }
    return null;
  }

  private taggedOwner(tag: string, holders: ReadonlySet<LogicalId>): LogicalId | null {
    for (const holder of holders) if (paragraphTag(holder) === tag) return holder;
    // Text that follows a move shows the IDs of the paragraph it was typed in, tagged with the
    // paragraph that shows it.
    for (const holder of holders) {
      for (const target of this.follow.targetsFor(holder)) {
        if (paragraphTag(target) === tag) return target;
      }
    }
    return this.paragraphTagged(tag);
  }

  /**
   * The paragraph whose tag this is. Only an ID no holder resolves asks, which is rare, so
   * the paragraphs are searched rather than indexed.
   */
  private paragraphTagged(tag: string): LogicalId | null {
    for (const paragraphId of this.idsOf.keys())
      if (paragraphTag(paragraphId) === tag) return paragraphId;
    let found: LogicalId | null = null;
    this.nodes.forEach((_record, id) => {
      if (found === null && paragraphTag(id) === tag && this.textOf(id)) found = asLogicalId(id);
    });
    return found;
  }

  /** Every paragraph whose shared text names this ID. */
  holdersOf(id: string): ReadonlySet<LogicalId> {
    this.ensureBuilt();
    return this.holders.get(id) ?? new Set();
  }

  /** The ID a paragraph shows for a shell ID in its text: tagged unless it holds it first. */
  shownId(paragraphId: LogicalId, id: string): string {
    this.ensureBuilt();
    return this.freeId(paragraphId, this.taggedId(paragraphId, id));
  }

  /**
   * `id`, tagged while another paragraph shows it as its own. A paragraph derives the IDs of its
   * tagged, repeated, and repaired shells. An edit writes them into its text, and a join or a
   * move copies them to another paragraph, so the first one could derive the same ID again. The
   * walk ends, because each step needs a longer ID that the document names.
   */
  freeId(paragraphId: LogicalId, id: string): string {
    this.ensureBuilt();
    let free = id;
    for (;;) {
      const holders = this.holders.get(free);
      if (!holders || firstHolder(holders) === paragraphId) return free;
      free = `${free}~${paragraphTag(paragraphId)}`;
    }
  }

  private taggedId(paragraphId: LogicalId, id: string): string {
    // A record's ID is taken: only a damaged or hostile text names one for a shell.
    if (this.nodes.has(id)) return `${id}~${paragraphTag(paragraphId)}`;
    const holders = this.holders.get(id);
    // No text holds the ID of a text element that a repair made, and the run it was made for
    // can be another paragraph's. It shows as that run's ID shows here.
    const run = holders ? null : repairedTextRun(id);
    if (run !== null && this.holders.has(run))
      return repairedTextId(this.taggedId(paragraphId, run));
    // A paragraph can show an ID its own text does not hold: text that follows a move into
    // it carries the IDs of the paragraph it was typed in.
    if (holders && !holders.has(paragraphId)) return `${id}~${paragraphTag(paragraphId)}`;
    if (!holders || holders.size < 2 || firstHolder(holders) === paragraphId) return id;
    return `${id}~${paragraphTag(paragraphId)}`;
  }

  /** The view one paragraph's materialization reads. */
  viewOf(paragraphId: LogicalId): ParagraphView {
    this.ensureBuilt();
    return {
      shownId: (id) => this.shownId(paragraphId, id),
      freeId: (id) => this.freeId(paragraphId, id),
      noteDrift: () => this.noteDrift(),
      showsEmbed: (id, holder) => {
        const holders = this.holders.get(id);
        return !holders || holders.size < 2 || this.showingHolder(id, holders) === holder;
      },
      shown: (text, observed) => this.follow.shown(paragraphId, text, observed),
      textOf: (id) => this.textOf(id),
      lineageOf: (id) => relocatedMarkerLineage(this.nodes.get(id)),
      listed: (id) => !this.isDeleted(asLogicalId(id)),
    };
  }

  /**
   * Whether a paragraph's text names an ID that shows tagged anywhere: one another text names
   * too, or a shell ID a record already has. Such a paragraph shows other IDs than its text
   * says, so an edit of it reads the whole paragraph.
   */
  sharesIds(paragraphId: LogicalId): boolean {
    this.ensureBuilt();
    for (const id of this.idsOf.get(paragraphId) ?? []) {
      if ((this.holders.get(id)?.size ?? 0) > 1) return true;
      if (!this.embeds.has(id) && this.nodes.has(id)) return true;
    }
    return false;
  }

  /** Whether this ID names a registry node a paragraph's text embeds. */
  isEmbed(id: string): boolean {
    this.ensureBuilt();
    return this.embeds.has(id);
  }

  /**
   * Note that a paragraph shows something its own text does not say: a renamed ID, a hidden
   * position, text that follows a move, a repair, or a write to another paragraph's text.
   */
  noteDrift(): void {
    this.drift = true;
  }

  /**
   * Whether the editor's own tree can differ from what shared state shows, since the last
   * call: a local edit installs the tree it computed, not the one shared state shows.
   */
  takeDrift(): boolean {
    this.follow.settle();
    this.settleShown();
    const drift = this.drift || this.affected.size > 0;
    this.drift = false;
    return drift;
  }

  /** Paragraphs that show other IDs since the last call, though their own text is unchanged. */
  takeAffected(): ReadonlySet<LogicalId> {
    this.follow.settle();
    this.settleShown();
    if (this.affected.size === 0) return new Set();
    const taken = new Set(this.affected);
    this.affected.clear();
    return taken;
  }

  /** Every paragraph's shared text. */
  allTexts(): ReadonlySet<Y.Text> {
    const texts = new Set<Y.Text>();
    this.nodes.forEach((_record, id) => {
      const text = this.textOf(id);
      if (text) texts.add(text);
    });
    return texts;
  }

  /**
   * The marks of inserts in some texts changed, so their characters read other identities.
   * Reads those paragraphs again. Returns their IDs.
   */
  marksChanged(texts: ReadonlySet<Y.Text>): ReadonlySet<LogicalId> {
    const ids = new Set<LogicalId>();
    if (!this.built) return ids;
    for (const text of texts) {
      if (fieldOf(text) !== INLINE_FIELD) continue;
      const record = holderItem(text)?.parent;
      const key = record instanceof Y.Map ? fieldOf(record) : null;
      if (key === null || rejectDangerousKey(key)) continue;
      const id = keyId(key);
      if (this.textOf(id) !== text) continue;
      this.follow.invalidate(id);
      this.paragraphChanged(id);
      ids.add(id);
    }
    return ids;
  }

  /** Read one paragraph's text again after it changed. */
  paragraphChanged(paragraphId: LogicalId): void {
    this.textChanged(paragraphId);
    // Before the first read, the first read builds from the whole document instead.
    if (!this.built) return;
    this.choice.forget(paragraphId);
    this.byTag?.set(paragraphTag(paragraphId), paragraphId);
    const before = this.idsOf.get(paragraphId) ?? new Set<string>();
    const ids = new Set<string>();
    const embedded = new Set<string>();
    const text = this.textOf(paragraphId);
    if (text) {
      for (const op of text.toDelta() as {
        insert: unknown;
        attributes?: Record<string, unknown>;
      }[]) {
        if (typeof op.insert === 'object' && op.insert !== null) {
          const node = (op.insert as { n?: unknown }).n;
          if (typeof node === 'string') {
            ids.add(node);
            embedded.add(node);
          }
        }
        for (const id of idsOfAttributes(
          decodeAttributes(op.attributes, this.limits, paragraphId)
        )) {
          ids.add(id);
        }
      }
    }
    for (const id of before) if (!ids.has(id)) this.release(id, paragraphId);
    for (const id of embedded) this.embeds.add(id);
    for (const id of ids) if (!before.has(id)) this.hold(id, paragraphId);
    if (ids.size > 0) this.idsOf.set(paragraphId, ids);
    else this.idsOf.delete(paragraphId);
    if (this.shownIn.size > 0) for (const id of ids) this.chooseAgain(id);
    this.noteOthers(this.follow.paragraphChanged(paragraphId));
  }

  /**
   * Another paragraph's view changed: a copy it holds now shows or hides, or text that
   * follows a move now shows in it. A local edit's own tree does not show that, so the
   * session has to install the shared view.
   */
  private noteOthers(others: ReadonlySet<LogicalId>): void {
    if (others.size === 0) return;
    for (const other of others) this.affected.add(other);
    // Which removed paragraph shows a picture depends on whose text follows (`showingHolder`).
    for (const [id, listed] of this.listed) {
      if (listed.size === 0)
        for (const holder of this.holders.get(id)!) this.holderAffected(holder);
    }
    this.noteDrift();
  }

  /** A join boundary appeared or disappeared without a text edit. */
  boundariesChanged(id: LogicalId): void {
    if (!this.built) return;
    this.affected.add(id);
  }

  /** Document order changed; paragraphs whose shown copies depend on it read again. */
  orderChanged(): void {
    if (!this.built) return;
    for (const id of this.follow.orderChanged()) this.affected.add(id);
    this.choice.clear();
    this.relistHolders();
    for (const id of this.shownIn.keys()) this.chooseAgain(id);
  }

  /**
   * The holder whose text shows an ID. An embedded node shows out of the first holder by ID
   * that is in the document, or the one concurrent splits leave it in (`embed-holder-choice.ts`),
   * so a paragraph that a peer deleted or joined away never takes a
   * picture (`w:drawing`, CT_Drawing, ECMA-376 Part 1 §17.3.3.9) from the paragraph another
   * peer moved it to. With no holder in the document, it shows out of the first one whose text
   * follows into a paragraph there, so a deleted paragraph does not take it from a joined one.
   */
  private showingHolder(id: string, holders: ReadonlySet<LogicalId>): LogicalId {
    const listed = this.listed.get(id);
    if (!listed) return firstHolder(holders);
    if (listed.size > 1) {
      let shown = this.shownIn.get(id);
      if (shown === undefined) {
        shown = this.choice.choose(id, listed, firstHolder(listed));
        this.shownIn.set(id, shown);
      }
      return shown;
    }
    if (listed.size > 0) return firstHolder(listed);
    const following = new Holders();
    for (const holder of holders)
      if (this.follow.placedTargetsFor(holder).size > 0) following.add(holder);
    return firstHolder(following.size > 0 ? following : holders);
  }

  /** The holder that shows an embedded node now, or null when no text holds it. */
  private shownHolder(id: string): LogicalId | null {
    const holders = this.holders.get(id);
    return holders && holders.size > 0 ? this.showingHolder(id, holders) : null;
  }

  /**
   * Choose again which paragraph shows an embedded node that several in the document hold: the
   * text of one of them or the document order changed.
   */
  private chooseAgain(id: string): void {
    const before = this.shownIn.get(id);
    if (before === undefined) return;
    if (!this.unsettled.has(id)) this.unsettled.set(id, before);
    this.shownIn.delete(id);
  }

  /** Run a change of an embedded node's holders, and note who showed it before. */
  private changeShowing(id: string, change: () => void): void {
    // A node that no text held before changes only the paragraph that wrote it.
    const before = this.unsettled.has(id) ? null : this.shownHolder(id);
    if (before !== null) this.unsettled.set(id, before);
    change();
    this.shownIn.delete(id);
  }

  /** Note each paragraph where an embedded node now shows or hides, after all changes. */
  private settleShown(): void {
    for (const [id, before] of this.unsettled) {
      const after = this.shownHolder(id);
      // A node that no text holds now changes only the paragraph that wrote it.
      if (after === null || before === after) continue;
      this.holderAffected(before);
      this.holderAffected(after);
    }
    this.unsettled.clear();
  }

  /**
   * The document's structure changed, so a paragraph that holds a node several texts embed can
   * have left the document or come back, also with the table that holds it.
   */
  private relistHolders(): void {
    for (const [id, listed] of this.listed) {
      this.changeShowing(id, () => {
        for (const holder of this.holders.get(id) ?? []) {
          if (this.isGone(holder)) listed.delete(holder);
          else listed.add(holder);
        }
      });
    }
  }

  /** Keep `listed` for an embedded node while several texts hold it. */
  private syncListed(id: string, changed: LogicalId): void {
    const holders = this.holders.get(id);
    if (!holders || holders.size < 2 || !this.embeds.has(id)) {
      this.listed.delete(id);
      return;
    }
    const listed = this.listed.get(id);
    if (!listed) {
      const first = new Holders();
      for (const holder of holders) if (!this.isGone(holder)) first.add(holder);
      this.listed.set(id, first);
    } else if (holders.has(changed) && !this.isGone(changed)) listed.add(changed);
    else listed.delete(changed);
  }

  /**
   * A record a text embeds arrived after the text: the paragraphs holding it read again. A text
   * that `transaction` changed too reads again by itself: a mark on the embed can have made the
   * index read that text before the record's event.
   */
  recordArrived(id: LogicalId, transaction: Y.Transaction): void {
    if (!this.built) return;
    for (const holder of this.holders.get(id) ?? []) {
      const text = this.textOf(holder) as Y.AbstractType<any> | null;
      if (!text || !transaction.changed.has(text)) this.holderAffected(holder);
    }
  }

  /**
   * A paragraph whose text holds a node that can now show, or no longer can, reads again, and
   * so does each paragraph that shows part of its text where it follows a move: the node may
   * be in that part, though neither text changed.
   */
  private holderAffected(holder: LogicalId): void {
    this.affected.add(holder);
    for (const target of this.follow.placedTargetsFor(holder)) this.affected.add(target);
  }

  /**
   * A paragraph that no parent lists any more, or lists again, has its text count as a
   * deleted paragraph's, or no longer: an undo of the edit that made it unlists it.
   */
  listingChanged(paragraphId: LogicalId): void {
    if (!this.built) return;
    // A text embeds only a node no child array lists, so a listing decides where it shows.
    for (const holder of this.holders.get(paragraphId) ?? []) this.holderAffected(holder);
    if (!this.textOf(paragraphId)) return;
    this.noteOthers(this.follow.paragraphChanged(paragraphId));
    this.affected.add(paragraphId);
  }

  /**
   * A node was deleted or restored, so each paragraph under it left the document or came back
   * (`isOutOfDocument`), though its own record and text did not change. Text typed in front
   * of a character follows only out of a paragraph that is out of the document, so each one
   * with text reads again. `childrenOf` names the nodes a node's child array lists.
   */
  subtreeChanged(nodeId: LogicalId, childrenOf: (id: LogicalId) => readonly LogicalId[]): void {
    if (!this.built) return;
    // A picture that an undo restores can show in a text of another paragraph.
    for (const holder of this.holders.get(nodeId) ?? []) this.holderAffected(holder);
    const seen = new Set<LogicalId>();
    const stack = [...childrenOf(nodeId)];
    while (stack.length > 0 && seen.size < this.limits.maxNodes) {
      const id = stack.pop()!;
      if (seen.has(id)) continue;
      seen.add(id);
      if (this.textOf(id)) {
        this.noteOthers(this.follow.paragraphChanged(id));
        this.affected.add(id);
      }
      stack.push(...childrenOf(id));
    }
  }

  private hold(id: string, paragraphId: LogicalId): void {
    if (!this.embeds.has(id)) return this.addHolder(id, paragraphId);
    this.changeShowing(id, () => {
      this.addHolder(id, paragraphId);
      this.syncListed(id, paragraphId);
    });
  }

  private release(id: string, paragraphId: LogicalId): void {
    if (!this.embeds.has(id)) return this.removeHolder(id, paragraphId);
    this.changeShowing(id, () => {
      this.removeHolder(id, paragraphId);
      this.syncListed(id, paragraphId);
    });
  }

  private addHolder(id: string, paragraphId: LogicalId): void {
    let holders = this.holders.get(id);
    if (!holders) {
      holders = new Holders();
      this.holders.set(id, holders);
    }
    // The paragraph that showed the ID bare shows it tagged once an earlier one holds it.
    if (holders.size > 0) {
      const first = firstHolder(holders);
      if (paragraphId < first) this.affected.add(first);
    }
    const alone = holders.size < 2;
    if (holders.size === 0) this.derivedIdChanged(id, paragraphId);
    holders.add(paragraphId);
    if (alone) this.holdersChanged(holders);
  }

  private removeHolder(id: string, paragraphId: LogicalId): void {
    const holders = this.holders.get(id);
    if (!holders) return;
    if (holders.size <= 2) this.holdersChanged(holders);
    const wasFirst = firstHolder(holders) === paragraphId;
    holders.delete(paragraphId);
    if (holders.size === 0) {
      this.holders.delete(id);
      this.embeds.delete(id);
      this.derivedIdChanged(id, paragraphId);
      return;
    }
    // The next holder now shows the ID bare.
    if (wasFirst) this.affected.add(firstHolder(holders));
  }

  /**
   * A text took a derived ID, or gave it up. Another paragraph can derive the same one (`freeId`):
   * the paragraph whose tag it has, or one that holds the ID it derives from. It reads again.
   */
  private derivedIdChanged(id: string, paragraphId: LogicalId): void {
    let derived = derivedFrom(id);
    for (let depth = 0; derived && depth < MAX_DERIVATIONS; depth += 1) {
      const { base, part } = derived;
      if (TAG.test(part)) {
        const shown = this.paragraphWithTag(part);
        if (shown !== null && shown !== paragraphId) this.affected.add(shown);
        return;
      }
      const holders = this.holders.get(base);
      if (holders) {
        for (const holder of holders) if (holder !== paragraphId) this.holderAffected(holder);
        return;
      }
      derived = derivedFrom(base);
    }
  }

  /** The paragraph with this tag. Keeps the tags, because one change can name many of them. */
  private paragraphWithTag(tag: string): LogicalId | null {
    if (!this.byTag) {
      const byTag = new Map<string, LogicalId>();
      this.nodes.forEach((_record, id) => {
        if (this.textOf(id)) byTag.set(paragraphTag(id), asLogicalId(id));
      });
      this.byTag = byTag;
    }
    return this.byTag.get(tag) ?? null;
  }

  /**
   * The holders of one ID changed. A paragraph that shows a holder's text where it follows a
   * move shows that ID by the holders too: tagged or bare, and an embed only while no other
   * text holds it. Its own text and its following text can stay the same, so it reads again.
   *
   * Such a paragraph holds none of it, so it reads only whether one text holds the ID or
   * several: the callers ask only when that changes, which keeps a peer that names one ID
   * in many texts from making every hold walk every holder.
   */
  private holdersChanged(holders: ReadonlySet<LogicalId>): void {
    for (const holder of holders) {
      for (const target of this.follow.placedTargetsFor(holder)) {
        if (!holders.has(target)) this.affected.add(target);
      }
    }
  }

  /**
   * Forget everything and read every paragraph's text. Every paragraph that shares an ID or
   * an origin before or after is affected: what it shows can change without its own text.
   */
  rebuild(): void {
    this.built = true;
    this.markShared();
    this.follow.clear();
    this.holders.clear();
    this.idsOf.clear();
    this.embeds.clear();
    this.listed.clear();
    this.shownIn.clear();
    this.unsettled.clear();
    this.choice.clear();
    this.byTag = null;
    this.nodes.forEach((record, id) => {
      if (isNodeMap(record) && record.get(INLINE_FIELD) instanceof Y.Text) {
        this.paragraphChanged(keyId(id));
      }
    });
    this.markShared();
  }

  private ensureBuilt(): void {
    if (this.built) return;
    this.rebuild();
    this.follow.settle();
    this.unsettled.clear();
    this.affected.clear();
  }

  private markShared(): void {
    for (const holders of this.holders.values()) {
      if (holders.size > 1) for (const holder of holders) this.affected.add(holder);
    }
  }
}
