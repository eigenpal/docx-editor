/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
/**
 * The local selection, carried across remote changes on the shared characters beside it.
 *
 * Before shared state changes, while it still holds what the editor shows, each endpoint is
 * anchored on the character beside it (`selection-anchors.ts`). After the session publishes
 * the change, each endpoint stands beside that character again, wherever it shows. The
 * editor reads the result and falls back to mapping by text when there is none.
 *
 * Endpoints are kept in the editor's paragraph node ids, and paragraphs are read by node id.
 * A paragraph's stable id is its `w14:paraId`: two participants can mint the same one, and
 * the editor then renames one of them in its own tree while shared state keeps both.
 */
import * as Y from 'yjs';
import type { OoxmlNode } from '@docx-editor.dev/core/store';
import type {
  CollaborationEditorSelection,
  CollaborationLocalSelection,
  CollaborationSelectionMove,
} from '@docx-editor.dev/core/collaboration';
import type { CollaborationDocumentPort } from '@docx-editor.dev/core/collaboration/replication';
import type { EncodedCharacter } from './document-awareness.ts';
import type { DocumentRegistry } from './document/registry.ts';
import type { LogicalId } from './document/identity.ts';
import {
  anchorAt,
  offsetIn,
  paragraphLayout,
  type CaretAnchor,
} from './document/selection-anchors.ts';
import { structAt } from './document/yjs-items.ts';

type EditorPoint = CollaborationEditorSelection['anchor'];

/** How many items a caret beside deleted text walks past to find a character still shown. */
const MAX_DELETED_WALK = 4096;
/** How many paragraphs an endpoint looks in for its character, along the moves it followed. */
const MAX_FOLLOW_CANDIDATES = 64;

interface AnchoredPoint {
  /** The paragraph it was anchored in, or null when this replica no longer has it. */
  readonly paragraph: LogicalId | null;
  readonly anchor: CaretAnchor;
}

export interface CaretAnchorDeps {
  readonly registry: DocumentRegistry;
  readonly port: () => CollaborationDocumentPort | null;
  /** The logical ID of a node of the editor's tree. */
  readonly logicalIdOf: (nodeId: string) => LogicalId;
  /** An embedded node as last built. */
  readonly embedOf: (id: LogicalId) => OoxmlNode | null;
  /** Whether the editor shows what shared state holds, so a layout of it means what it shows. */
  readonly viewIsCurrent: () => boolean;
}

export class CaretAnchors {
  /** The selection the editor published, in its node ids. */
  private selection: CollaborationEditorSelection | null = null;
  private anchored: {
    readonly anchor: AnchoredPoint;
    readonly head: AnchoredPoint;
  } | null = null;
  private stale = true;
  private carried: CollaborationSelectionMove | null = null;
  /**
   * A remote change started and its carry is not computed yet. The editor can lay out while
   * the change publishes, when its host reads state on every change, and asks for the carry
   * then: the one the previous change left would move the caret by that change instead.
   */
  private carryOwed = false;

  constructor(private readonly deps: CaretAnchorDeps) {}

  /**
   * The editor published its selection. Its stable ids name its paragraphs only right now.
   * The same selection published again, as presence is, keeps its anchors: the characters
   * beside it still hold it, across any number of remote changes. When the last change carried
   * them elsewhere, the editor chose these offsets instead, and other characters hold them.
   */
  track(selection: CollaborationLocalSelection | null): void {
    const port = this.deps.port();
    const point = (address: CollaborationLocalSelection['anchor']): EditorPoint | null => {
      const paragraph = port?.paragraphByStableId(address.paragraphId);
      return paragraph ? { nodeId: paragraph.nodeId, offset: address.offset } : null;
    };
    const anchor = selection ? point(selection.anchor) : null;
    const head = selection ? point(selection.head) : null;
    const next = anchor && head ? { anchor, head } : null;
    if (next && this.selection && sameSelection(next, this.selection)) {
      const carried = this.move();
      if (!carried || sameSelection(next, carried.to)) return;
    }
    this.selection = next;
    this.stale = true;
    this.anchored = null;
    this.carried = null;
    this.carryOwed = false;
  }

  /**
   * This participant changes shared state. Its characters can move or go, so the selection is
   * anchored again at the next remote change, from what the editor then shows, even when the
   * editor publishes the same offsets again.
   */
  localChange(): void {
    this.stale = true;
    this.anchored = null;
    this.carried = null;
    this.carryOwed = false;
  }

  /**
   * Shared state is about to change: anchor the selection on what the editor shows.
   *
   * A selection that cannot be anchored now is tried again at the next change. The editor can
   * show a node that no build holds yet, as a tab this participant inserted, and the layout of
   * its paragraph is then not trusted. The next build holds it, and the selection the editor
   * still shows is anchored then. Anchoring only once left the selection to text mapping for
   * every later change, which loses the caret when a change also joins or moves paragraphs.
   */
  beforeChange(): void {
    this.carried = null;
    this.carryOwed = true;
    if (!this.stale) return;
    this.anchored = null;
    const selection = this.selection;
    if (!selection || !this.deps.viewIsCurrent()) return;
    const anchor = this.anchorOf(selection.anchor);
    const head = this.anchorOf(selection.head);
    if (!anchor || !head) return;
    this.anchored = { anchor, head };
    this.stale = false;
  }

  /** The editor shows the change: carry the selection onto the characters it was beside. */
  afterPublish(): void {
    this.carryOwed = false;
    const { anchored, selection } = this;
    if (!anchored || !selection || !this.deps.viewIsCurrent()) {
      this.carried = null;
      return;
    }
    const anchor = this.resolve(anchored.anchor);
    const head = this.resolve(anchored.head);
    this.carried = anchor && head ? { from: selection, to: { anchor, head } } : null;
  }

  /** Where the last remote change carried the selection, or null to map it by text. */
  move(): CollaborationSelectionMove | null {
    // Asked while the change publishes: the editor already shows it, so carry now.
    if (this.carryOwed) this.afterPublish();
    return this.carried;
  }

  /** The shared character an endpoint the editor publishes stands beside, for peers. */
  characterOf(point: CollaborationLocalSelection['anchor']): EncodedCharacter | undefined {
    const paragraph = this.deps.port()?.paragraphByStableId(point.paragraphId);
    if (!paragraph || !this.deps.viewIsCurrent()) return undefined;
    const anchored = this.anchorOf({ nodeId: paragraph.nodeId, offset: point.offset });
    if (!anchored) return undefined;
    const { character, after } = anchored.anchor;
    return {
      item: character.item,
      ...(character.identity !== null ? { identity: character.identity } : {}),
      after,
    };
  }

  /**
   * Where a peer's endpoint stands here: beside the character it published, wherever that
   * shows. Null when this replica does not show it yet; the peer's offset then stands.
   */
  find(paragraphId: string, character: EncodedCharacter): EditorPoint | null {
    if (!this.deps.viewIsCurrent()) return null;
    // A paragraph a join or deletion removed: the character can still show in another.
    const paragraph = this.deps.port()?.paragraphByStableId(paragraphId);
    return this.resolve({
      paragraph: paragraph ? this.deps.logicalIdOf(paragraph.nodeId) : null,
      anchor: {
        character: { item: character.item, identity: character.identity ?? null },
        after: character.after,
      },
    });
  }

  /** As `find`, by the stable id of the paragraph that shows the character. */
  findStable(
    paragraphId: string,
    character: EncodedCharacter
  ): CollaborationLocalSelection['anchor'] | null {
    const found = this.find(paragraphId, character);
    const shown = found ? this.deps.port()?.paragraphByNodeId(found.nodeId) : null;
    return found && shown ? { paragraphId: shown.paragraphId, offset: found.offset } : null;
  }

  // Keep the selected characters at both ends of a comment range (commentRangeStart
  // and commentRangeEnd, CT_MarkupRange, ECMA-376 Part 1, 17.13.4.4 and 17.13.4.3).
  // The caret can move inside the range without changing either of its endpoints.
  readonly retain = (range: CollaborationEditorSelection) => {
    if (!this.deps.viewIsCurrent()) return null;
    const start = this.anchorOf(range.anchor, true);
    const end = this.anchorOf(range.head);
    if (!start || !end) return null;
    return () => {
      if (!this.deps.viewIsCurrent()) return null;
      const anchor = this.resolve(start);
      const head = this.resolve(end);
      return anchor && head ? { anchor, head } : null;
    };
  };

  private anchorOf(point: EditorPoint, preferNext = false): AnchoredPoint | null {
    const paragraph = this.deps.logicalIdOf(point.nodeId);
    const text = this.shownText(point.nodeId);
    if (text === null) return null;
    const layout = paragraphLayout(this.deps.registry, paragraph, this.deps.embedOf, text);
    const anchor = layout ? anchorAt(layout, point.offset, preferNext) : null;
    return anchor ? { paragraph, anchor } : null;
  }

  private resolve(point: AnchoredPoint): EditorPoint | null {
    const { registry } = this.deps;
    const follow = registry.inline.follow;
    // An original character is its own identity; its copies carry its item key.
    const identity = point.anchor.character.identity ?? point.anchor.character.item;
    // Where the character can show: its paragraph, and wherever a copy of it shows.
    const candidates = new Set<LogicalId>(point.paragraph ? [point.paragraph] : []);
    const shown = follow.shownCopy(identity);
    if (shown) candidates.add(shown);
    for (const holder of follow.holdersOf(identity)) candidates.add(holder);
    // Text typed in a paragraph a peer removed shows where it follows the move.
    if (point.paragraph) {
      for (const target of follow.targetsFor(point.paragraph)) candidates.add(target);
    }
    // From there it can follow on: a join takes the text back into a paragraph that a
    // concurrent split moves it out of again.
    for (const candidate of candidates) {
      if (candidates.size >= MAX_FOLLOW_CANDIDATES) break;
      for (const target of follow.targetsFor(candidate)) {
        if (candidates.size >= MAX_FOLLOW_CANDIDATES) break;
        candidates.add(target);
      }
    }
    for (const candidate of candidates) {
      if (registry.inline.isDeletedParagraph(candidate)) continue;
      // After a publish, the editor's node id of a paragraph is its logical id.
      const text = this.shownText(candidate);
      if (text === null) continue;
      const layout = paragraphLayout(registry, candidate, this.deps.embedOf, text);
      const offset = layout ? offsetIn(layout, point.anchor) : null;
      if (offset !== null) return { nodeId: candidate, offset };
    }
    return point.paragraph ? this.besideDeleted(point.paragraph, point.anchor) : null;
  }

  /**
   * A peer deleted the character an endpoint stood beside, and no copy of it shows: the
   * endpoint goes where the deleted text was, beside the nearest character still shown, the
   * one before it first. Mapping by text instead guessed among the letters around the gap.
   */
  private besideDeleted(paragraph: LogicalId, anchor: CaretAnchor): EditorPoint | null {
    const { registry } = this.deps;
    const shared = registry.inline.textOf(paragraph);
    const text = this.shownText(paragraph);
    const match = /^(\d{1,16}):(\d{1,16})$/.exec(anchor.character.item);
    if (!shared?.doc || text === null || !match || registry.inline.isDeletedParagraph(paragraph)) {
      return null;
    }
    const start = structAt(shared.doc, { client: Number(match[1]), clock: Number(match[2]) });
    if (!start || !start.deleted || start.parent !== shared) return null;
    const layout = paragraphLayout(registry, paragraph, this.deps.embedOf, text);
    if (!layout) return null;
    if (text.length === 0) return { nodeId: paragraph, offset: 0 };
    for (const after of [true, false]) {
      let steps = 0;
      for (
        let item = after ? start.left : start.right;
        item && steps < MAX_DELETED_WALK;
        item = after ? item.left : item.right, steps += 1
      ) {
        if (item.deleted || !(item.content instanceof Y.ContentString)) continue;
        const clock = after ? item.id.clock + item.length - 1 : item.id.clock;
        const offset = offsetIn(layout, {
          character: { item: `${item.id.client}:${clock}`, identity: null },
          after,
        });
        if (offset !== null) return { nodeId: paragraph, offset };
      }
    }
    return null;
  }

  /** The text the editor shows for the paragraph with this node id, or null. */
  private shownText(nodeId: string): string | null {
    return this.deps.port()?.paragraphTextOf?.(nodeId) ?? null;
  }
}

function sameSelection(
  left: CollaborationEditorSelection,
  right: CollaborationEditorSelection
): boolean {
  return (
    left.anchor.nodeId === right.anchor.nodeId &&
    left.anchor.offset === right.anchor.offset &&
    left.head.nodeId === right.head.nodeId &&
    left.head.offset === right.head.offset
  );
}
