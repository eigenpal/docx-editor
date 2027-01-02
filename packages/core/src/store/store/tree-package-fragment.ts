// Fragment-paste intent: resource merge + `insertFragment` in ONE story transaction,
// promoted to a package undo unit (rich-clipboard-fidelity task 2.2, pattern from
// tree-package-images.ts). Undo reverts the tree and the imported styles, numbering,
// media, rels and note parts together — a story-only undo would strand the resources.
//
// The story store commits the write. Capture must be armed on the package store, the
// same way `addPackageComment` does: `storyStore.transact` alone never entered
// `runObservedStoreTransaction`, so a paste produced no primitive journal and a peer
// never saw the blocks or the imported parts.

import {
  currentPasteOfCut,
  packageTransactionPublished,
  runObservedStoreTransaction,
} from '../package/canonical-primitive-capture.ts';
import type { OoxmlPackage } from '../package/ooxml-package.ts';
import { tableContentChildren } from '../package/content-control-nodes.ts';
import { readFragmentPackage } from '../package/fragment-package-read.ts';
import { withoutStoryEndParagraph } from '../package/ooxml-story-end-repair.ts';
import { textBoxOf } from './clipboard-fragment-extract.ts';
import { isOwnFragment } from './clipboard-own-fragment.ts';
import { withinFragmentBudget } from './clipboard-fragment-budget.ts';
import { mergePasteResources, type FragmentMergeResult } from './clipboard-fragment-merge.ts';
import { holdsParagraph, MAX_FRAGMENT_NODES } from './tree-op-fragment.ts';
import { expandedNameMatches } from './tree-op-table-shared.ts';
import { rowHidesCellInWrapper, tableHidesRows } from './tree-op-table-vmerge.ts';
import type {
  OoxmlElement,
  OoxmlNode,
  OoxmlParagraphNode,
  OoxmlPart,
} from '../package/ooxml-tree.ts';
import { paragraphLength } from './tree-op-segments.ts';
import { contentControlValueTypeOf, isParagraphPropertiesNode } from './tree-op-nodes.ts';
import { emptiedControlAt } from './emptied-control-owner.ts';
import { isClipboardDrawing } from './clipboard-deferral-policy.ts';
import { namedOwnerRefusal } from './tree-op-validate.ts';
import { findNode } from '../package/ooxml-edit.ts';
import { storyParagraphs, storyRootsOf } from '../package/story-blocks.ts';
import type { PackageTransactResult, StoryScope, TreePackageStore } from './tree-package-store.ts';
import type { TreeDocOp } from './tree-op-types.ts';
import type { RevisionAttributionInput } from './tree-op-validate.ts';
import { fragmentCommentsPart } from './clipboard-fragment-comments.ts';
import { runWithRetiredCommentIds } from './comment-id-mint.ts';
import { seenCommentIds } from './comment-id-history.ts';
import { discardSharedCommentParts, prepareSharedCommentParts } from './comment-part-setup.ts';
import { trackedFragment } from './clipboard-fragment-tracked.ts';
import { expandedForCells } from './fragment-cell-source.ts';
import type { HistoryGroup } from './history-group.ts';
import { transactionStoryPart } from './tree-store.ts';
import { tryBodyRemoval } from './prepared-body-ops.ts';

/** Decoded fragment payloads above this cap are refused before any package work. */
export const MAX_FRAGMENT_DECODED_BYTES = 16 * 1024 * 1024;

/** The same cap for a fragment that this page copied itself and still holds in memory. */
export const MAX_OWN_FRAGMENT_BYTES = 256 * 1024 * 1024;

// Only the freshly decoded bytes of a verified in-editor copy get this
// hint. The normal size, parsing, sanitization and merge checks still run.
const copiedStyles = new WeakMap<Uint8Array, OoxmlElement>();
export function noteLocalStyleSource(bytes: Uint8Array, styles: OoxmlElement) {
  copiedStyles.set(bytes, styles);
}

export interface FragmentPasteInput {
  readonly paragraphId: string;
  readonly offset: number;
  /** The fragment package zip (from the clipboard codec or the HTML projection). */
  readonly fragmentBytes: Uint8Array;
  readonly lastMarkCovered: boolean;
  /** Pin a suggested replacement to the original drawing, before adjacent range ends. @internal */
  readonly afterNodeId?: string;
  /**
   * The content control whose prompt (`w:showingPlcHdr`, ECMA-376 Part 1, §17.5.2.39) typed text
   * replaces here. The pasted content goes into it too.
   * @internal
   */
  readonly promptId?: string;
  /** Ops that clear the current selection first (the surface's deleteSelectionPlan). */
  readonly priorOps?: readonly TreeDocOp[];
  /**
   * Collaboration actor for the ids this paste mints.
   *
   * A paste freshens three package-wide namespaces — bookmark `@w:id`, revision `@w:id` and
   * `wp:docPr/@id` — and the merge reads the actor off the open transaction. Without one, two
   * replicas pasting the same fragment from one snapshot mint the same numbers, and only the
   * merged document shows it. Omitted (solo) keeps the standard dense sequences.
   */
  readonly actorId?: string;
  /**
   * Suggesting mode: the author and date the whole paste is proposed under, as one tracked
   * insertion (`trackedFragment`). The caller tracks `priorOps` itself.
   */
  readonly revision?: RevisionAttributionInput;
  /**
   * The history group this paste is a frame of. The paste then starts the group's undo entry,
   * or extends the open one, locally and in the collaboration journal. Set by the editor
   * surface for a grouped paste; omitted, the paste is its own undo step.
   * @internal
   */
  readonly historyGroup?: HistoryGroup;
  /**
   * A paste over a cell rectangle (`w:tc`, CT_Tc, ECMA-376 Part 1 §17.4.65): each target is a
   * selected cell, where its text goes once `priorOps` clear it, and its row in the rectangle.
   * Paragraph `row` of the fragment, repeating when the rectangle has more rows, goes into the
   * cell as runs at that place; the cell keeps its own paragraph properties. A table with a
   * plain grid fills cell by cell instead: the cell takes the content of source cell (`row`,
   * `column`), repeating (`fragment-cell-source.ts`). `paragraphId` and `offset` then name
   * the caret only. Any other fragment refuses (`fragment-cells:blocks`).
   * @internal
   */
  readonly cells?: readonly FragmentCellTarget[];
  /**
   * Paste a table over selected rows: the pasted table lands above row `rowId` of table
   * `tableId` (`pasteTableRows`), and `paragraphId` / `offset` only name the caret. A fragment
   * that is not one table refuses with `fragment-not-a-table`, so the caller can paste as text.
   */
  readonly tableRows?: { readonly tableId: string; readonly rowId: string };
  /**
   * Where the fragment goes, read from the story after `priorOps` apply, in the same
   * transaction: more ops to apply first, and the landing point in place of `paragraphId` and
   * `offset`. A text drag uses it to remove its source and land the fragment as one write,
   * because the drop point after the removal is known only from the edited story. Null
   * refuses the paste (`fragment-landing:stale`) and leaves the document as it was.
   * @internal
   */
  readonly landing?: (story: OoxmlPart) => FragmentLanding | null;
}

/** The ops and the landing point that {@link FragmentPasteInput.landing} reads. @internal */
export interface FragmentLanding {
  /** Ops to apply after `priorOps` and before the fragment, such as a paragraph join. */
  readonly ops: readonly TreeDocOp[];
  /** The paragraph that the fragment goes into. */
  readonly paragraphId: string;
  /** The UTF-16 offset in that paragraph, after every op applies. */
  readonly offset: number;
}

/** One selected cell that a rich paste fills. @internal */
export interface FragmentCellTarget {
  /** The cell paragraph that takes the pasted runs. */
  readonly paragraphId: string;
  /** The UTF-16 offset in that paragraph, after the clearing ops apply. */
  readonly offset: number;
  /** The cell's row in the rectangle, counted from 0. */
  readonly row: number;
  /** The cell's grid column in the rectangle, counted from 0. A table fragment reads it. */
  readonly column?: number;
}

/** A run that holds nothing but properties and line breaks (`br`, §17.3.3.1). */
const isBlankRun = (node: OoxmlNode): boolean =>
  node.kind === 'run' &&
  node.children.every((part) => part.kind === 'runProperties' || part.kind === 'hardBreak');

/**
 * A paragraph that holds nothing but properties and blank runs, also inside the insertion
 * (`ins`, §17.13.5.18) that suggesting mode wraps them in.
 */
function isBlankParagraph(block: OoxmlNode): boolean {
  if (block.kind !== 'paragraph') return false;
  return block.children.every(
    (child) =>
      isParagraphPropertiesNode(child) ||
      isBlankRun(child) ||
      (child.localName === 'ins' && child.children.every(isBlankRun))
  );
}

/**
 * The blocks a pasted table puts above selected rows: the table itself, or the content of its
 * only cell, which pastes as paragraphs. Null when the fragment is not one table.
 */
function tableRowBlocks(blocks: readonly OoxmlNode[]): readonly OoxmlNode[] | null {
  // A blank paragraph around the table is the line break a browser copy adds after it.
  const content = blocks.filter((block) => !isBlankParagraph(block));
  const table = content.length === 1 ? content[0]! : undefined;
  if (!table || table.kind !== 'table') return null;
  const rows = tableContentChildren(table.children).filter((child) => child.kind === 'tableRow');
  if (rows.length === 0) return null;
  // A single direct w:tc does not prove that the copied table has only one cell.
  // Keep the table if unwrapping it would omit a row, cell, or block inside
  // w:customXml (CT_CustomXmlCell, CT_CustomXmlRow, CT_CustomXmlBlock, §§17.5.1.4–17.5.1.6).
  if (rows.length !== 1 || tableHidesRows(table) || rowHidesCellInWrapper(rows[0]!)) return [table];
  const cells = rows[0]!.children.filter((c) => c.kind === 'tableCell');
  if (cells.length !== 1) return [table];
  const inner = cells[0]!.children.filter((child) => !expandedNameMatches(child, 'tcPr'));
  if (
    inner.some(
      (child) =>
        child.kind !== 'paragraph' && child.kind !== 'table' && child.kind !== 'contentControl'
    )
  )
    return [table];
  return inner.length > 0 ? inner : null;
}

/**
 * The end of the pasted content: where the caret goes after a paste.
 *
 * The id names a paragraph the story holds after the change published, including when a
 * collaboration session re-keyed the paragraphs that the paste created.
 */
export interface FragmentPasteEnd {
  /** The paragraph that holds the end: the host's trailing text follows it. */
  readonly paragraphId: string;
  /** The UTF-16 offset in that paragraph, just after the last pasted unit. */
  readonly offset: number;
}

export type FragmentPasteResult =
  | (Extract<PackageTransactResult, { ok: true }> & {
      readonly blockCount: number;
      /**
       * Where the pasted content ends. Absent when the paste changed nothing, or when the
       * story no longer holds the paragraph that the paste ended in.
       */
      readonly end?: FragmentPasteEnd;
    })
  | Extract<PackageTransactResult, { ok: false }>;

/**
 * Read the fragment through the bounded file-open trust boundary, merge its resources,
 * and land its blocks — all inside one transaction. Any refusal leaves the document
 * exactly as it was; the caller (the paste router) degrades to the next flavour.
 */
export function applyFragmentPaste(
  store: TreePackageStore,
  scope: StoryScope,
  input: FragmentPasteInput
): FragmentPasteResult {
  // The page's own copy can hold pictures that the clipboard had no room for.
  const own = isOwnFragment(input.fragmentBytes);
  if (
    input.fragmentBytes.byteLength > (own ? MAX_OWN_FRAGMENT_BYTES : MAX_FRAGMENT_DECODED_BYTES)
  ) {
    return { ok: false, reason: 'invalidArgs', detail: 'fragment-too-large' };
  }
  const read = readFragmentPackage(input.fragmentBytes, own);
  if (!read.ok) {
    return { ok: false, reason: 'invalidArgs', detail: `fragment-read:${read.reason}` };
  }
  const unpacked = withoutStoryEndParagraph(read.package);
  // Over cells, one copy per target cell BEFORE the merge, so the merge renumbers each copy.
  const expanded = input.cells ? expandedForCells(unpacked, input.cells, MAX_FRAGMENT_NODES) : null;
  if (expanded === 'over-budget') {
    return { ok: false, reason: 'invalidArgs', detail: 'fragment-over-budget' };
  }
  if (input.cells && !expanded) {
    return { ok: false, reason: 'invalidArgs', detail: 'fragment-cells:blocks' };
  }
  const blocks = expanded ? expanded.pkg : unpacked;
  const proposed = input.revision ? trackedFragment(blocks, input.revision) : blocks;
  if (!proposed) return { ok: false, reason: 'invalidArgs', detail: 'fragment-untrackable' };
  const fragment: OoxmlPackage = proposed;

  // The insert budgets, applied BEFORE the merge: `insertFragment` would refuse an
  // oversized fragment anyway, but only after the merge had already walked the whole
  // decompressed envelope a dozen times. One bounded pass here rejects it first.
  if (!withinFragmentBudget(fragment, own ? 'own' : 'foreign', expanded?.chartCells)) {
    return { ok: false, reason: 'invalidArgs', detail: 'fragment-over-budget' };
  }

  const resolved = store.resolveStory(scope);
  if (!resolved.ok) {
    return {
      ok: false,
      reason: resolved.reason,
      ...(resolved.detail ? { detail: resolved.detail } : {}),
    };
  }
  const { store: storyStore, story } = resolved;
  if (storyStore.compositionActive || store.compositionSessionOpen()) {
    return { ok: false, reason: 'invalidArgs', detail: 'ime-composition-active' };
  }

  // In a session the comment parts commit first, outside shared undo (`comment-part-setup.ts`).
  const inTextBox = textBoxOf(storyStore.part, input.paragraphId) !== null;
  const bringsComments =
    !inTextBox && scope.kind === 'body' && fragmentCommentsPart(fragment) !== null;
  const setup = bringsComments
    ? prepareSharedCommentParts(store, storyStore, story.partName, {
        comments: true,
        extended: true,
      })
    : { ok: true as const, created: [] };
  if (!setup.ok) return { ok: false, reason: setup.reason };
  const beforePackage = store.currentPackage();
  const checkpoint = storyStore.checkpoint();
  // The working package starts at the coordinator's truth, as `transact` does: shell writes
  // (a list the toolbar just created, a remote install) never reach the story store's own
  // copy, and the promotion below installs the committed package as it stands.
  storyStore.graftPackage(() => store.currentPackage());
  let blockCount = 0;
  let refusalDetail = '';
  let tailDistance: number | null = null;
  // The landing point: the input's, or the one `input.landing` read inside the transaction.
  let at: { readonly paragraphId: string; readonly offset: number } = {
    paragraphId: input.paragraphId,
    offset: input.offset,
  };

  const paste = (): FragmentPasteResult =>
    runObservedStoreTransaction(
      store,
      () => {
        const result = storyStore.transact(
          (ctx) => {
            // Poison the transaction so nothing commits.
            const abort = (detail: string): void => {
              refusalDetail = detail;
              ctx.apply({
                op: 'insertText',
                paragraphId: '\0fragment-abort',
                offset: 0,
                text: 'x',
              });
            };
            const before = transactionStoryPart(storyStore);
            if (input.priorOps && (scope.kind !== 'body' || !tryBodyRemoval(ctx, input.priorOps))) {
              for (const op of input.priorOps) if (!ctx.apply(op)) return;
            }
            if (input.landing) {
              const landing = input.landing(transactionStoryPart(storyStore));
              if (!landing) {
                abort('fragment-landing:stale');
                return;
              }
              for (const op of landing.ops) {
                if (!ctx.apply(op)) return;
              }
              at = { paragraphId: landing.paragraphId, offset: landing.offset };
            }
            // The merge MUST run against the transaction's WORKING package — the one the
            // selection-clearing ops above just edited. Merging from `store.currentPackage()`
            // (the pre-transaction snapshot) and replacing the working package wholesale threw
            // those deletions away, so a rich paste over a selection kept the old content.
            let merged: FragmentMergeResult | null = null;
            const packageApplied = ctx.applyPackage((current) => {
              const cutId = own ? currentPasteOfCut() : null;
              merged = mergePasteResources(current, fragment, story.partName, {
                chartCells: expanded?.chartCells,
                cut: cutId ? { id: cutId, bytes: input.fragmentBytes } : undefined,
                inTextBox,
                copiedStyles:
                  input.actorId || input.revision
                    ? undefined
                    : copiedStyles.get(input.fragmentBytes),
                trust: own ? 'own' : 'foreign',
              });
              return merged.ok ? merged.pkg : current;
            });
            const landed = merged as FragmentMergeResult | null;
            if (!landed || !landed.ok) {
              abort(`fragment-merge:${landed ? landed.reason : 'no-merge'}`);
              return;
            }
            if (!packageApplied) return;
            blockCount = landed.blocks.length;
            if (input.tableRows) {
              const blocks = tableRowBlocks(landed.blocks);
              if (!blocks) {
                abort('fragment-not-a-table');
                return;
              }
              ctx.apply({ op: 'pasteTableRows', ...input.tableRows, blocks });
              return;
            }
            if (expanded && input.cells) {
              // The copies landed in target order: each cell takes its own run of blocks.
              // Without its last mark, the last paragraph joins the cell paragraph as runs, and
              // the cell keeps that paragraph's properties.
              const planned = expanded.counts.reduce((sum, count) => sum + count, 0);
              if (landed.blocks.length !== planned) {
                abort('fragment-cells:blocks');
                return;
              }
              let next = 0;
              for (const [index, cell] of input.cells.entries()) {
                const count = expanded.counts[index] ?? 0;
                const applied = ctx.apply({
                  op: 'insertFragment',
                  paragraphId: cell.paragraphId,
                  offset: cell.offset,
                  blocks: landed.blocks.slice(next, next + count),
                  lastMarkCovered: false,
                });
                next += count;
                if (!applied) return;
              }
              return;
            }
            const cleared = transactionStoryPart(storyStore);
            const inline =
              landed.blocks.length === 1 &&
              landed.blocks[0]!.kind === 'paragraph' &&
              !input.lastMarkCovered;
            const owner =
              input.afterNodeId || input.revision
                ? undefined
                : controlForFragment(before, cleared, at, input.promptId);
            // Only a control around the whole paragraph can hold more than the content of one.
            const inside =
              owner && (inline || holdsParagraph(cleared, at.paragraphId, owner))
                ? owner
                : undefined;
            if (inside && takesOnlyText(cleared, inside, landed.blocks)) {
              abort('fragment-plain-text-control');
              return;
            }
            if (
              !ctx.apply({
                op: 'insertFragment',
                paragraphId: at.paragraphId,
                offset: at.offset,
                blocks: landed.blocks,
                lastMarkCovered: input.lastMarkCovered,
                ...(input.afterNodeId ? { afterNodeId: input.afterNodeId } : {}),
                ...(inside ? { inside } : {}),
              })
            ) {
              return;
            }
            // A fragment that opens with a table (or another block) splits the host paragraph,
            // and the head keeps a copy of the host mark: a NEW mark, which a suggested paste
            // proposes like its own. Opening with a paragraph, the head takes that one's mark.
            if (input.revision && landed.blocks[0]?.kind !== 'paragraph') {
              ctx.apply({
                op: 'setParagraphMarkRevision',
                paragraphId: at.paragraphId,
                kind: 'ins',
                revision: input.revision,
              });
            }
          },
          {
            story,
            // THE BINDING THAT REACHES THE MINT. `transact` wraps the whole synchronous build in
            // `runWithTransactionActor`, and the build is where the merge takes its bookmark,
            // revision and `docPr` ids.
            ...(input.actorId ? { actorId: input.actorId } : {}),
          }
        );

        if (refusalDetail.length > 0) {
          return { ok: false as const, reason: 'invalidArgs' as const, detail: refusalDetail };
        }
        if (!result.ok) {
          return {
            ok: false as const,
            reason: result.reason,
            ...(result.detail ? { detail: result.detail } : {}),
          };
        }
        if (!result.change) return { ok: true as const, change: null, blockCount };

        // `insertFragment` commits the paste end as the story change's caret. The package
        // unit below publishes a synthetic change without one, so it travels on the result.
        const caret = result.change.caret;
        const end = caret ? { paragraphId: caret.paragraphId, offset: caret.start } : undefined;
        if (end) tailDistance = paragraphDistance(storyStore.part, at.paragraphId, end.paragraphId);
        const change = store.promoteGroupedStoryTransaction(
          beforePackage,
          storyStore,
          checkpoint,
          input.historyGroup
        );
        return { ok: true as const, change, blockCount, ...(end ? { end } : {}) };
      },
      (outcome) => packageTransactionPublished(outcome),
      input.historyGroup
    );
  const outcome = bringsComments ? runWithRetiredCommentIds(seenCommentIds(store), paste) : paste();
  if (!outcome.ok) discardSharedCommentParts(store, storyStore, setup.created);
  if (!outcome.ok || !outcome.end) return outcome;
  const { end: transactionEnd, ...rest } = outcome;
  // Resolved again: a collaboration publish can install a new story store for the part.
  const published = store.resolveStory(scope);
  const end = publishedPasteEnd(
    transactionEnd,
    at.paragraphId,
    tailDistance,
    published.ok ? published.store.part : null
  );
  return end ? { ...rest, end } : rest;
}

/**
 * The control that the pasted content goes into: the one that the clearing ops emptied, or
 * `promptId` when that control still holds the landing point.
 */
function controlForFragment(
  before: OoxmlPart,
  after: OoxmlPart,
  { paragraphId, offset }: { readonly paragraphId: string; readonly offset: number },
  promptId: string | undefined
): string | undefined {
  const emptied = emptiedControlAt(before, after, paragraphId, offset);
  if (emptied || !promptId) return emptied;
  return namedOwnerRefusal(after, paragraphId, offset, promptId) === null ? promptId : undefined;
}

/**
 * Whether `controlId` holds only text with one format, as a plain text (`w:text`, ECMA-376
 * Part 1, §17.5.2.44), date or combo box control does. The caller then pastes the text. A
 * picture has no text, so it goes in as it is.
 */
function takesOnlyText(part: OoxmlPart, controlId: string, pasted: readonly OoxmlNode[]): boolean {
  const control = findNode(part, controlId);
  const holdsPicture = (node: OoxmlNode): boolean =>
    node.kind !== 'textValue' && (isClipboardDrawing(node) || node.children.some(holdsPicture));
  return (
    control !== null &&
    contentControlValueTypeOf(control) !== 'richText' &&
    !pasted.some(holdsPicture)
  );
}

/** The paragraphs of every story in a part, in the order the editor addresses them. */
function paragraphIdsOf(part: OoxmlPart): readonly string[] {
  return storyRootsOf(part).flatMap((story) => storyParagraphs(story.root).map((node) => node.id));
}

/** How many paragraphs `to` follows `from` by, or null when either is missing. */
function paragraphDistance(part: OoxmlPart, from: string, to: string): number | null {
  if (from === to) return 0;
  const ids = paragraphIdsOf(part);
  const start = ids.indexOf(from);
  const end = ids.indexOf(to);
  return start === -1 || end === -1 ? null : end - start;
}

/**
 * The paste end in the ids the story holds after the change published.
 *
 * A collaboration session re-keys the paragraphs a paste creates when it publishes the change,
 * so the transaction's id for the landing paragraph can be gone, or name another node. The host
 * paragraph keeps its id, and every paragraph between it and the landing paragraph is pasted
 * content, so the landing paragraph is the same distance after the host.
 */
function publishedPasteEnd(
  end: FragmentPasteEnd,
  hostId: string,
  distance: number | null,
  after: OoxmlPart | null
): FragmentPasteEnd | undefined {
  if (!after || distance === null) return undefined;
  let paragraphId: string | undefined = hostId;
  if (distance > 0) {
    const ids = paragraphIdsOf(after);
    const host = ids.indexOf(hostId);
    paragraphId = host === -1 ? undefined : ids[host + distance];
  }
  if (paragraphId === undefined) return undefined;
  const node = findNode(after, paragraphId);
  if (!node || node.kind !== 'paragraph') return undefined;
  const length = paragraphLength(node as OoxmlParagraphNode);
  return { paragraphId, offset: Math.min(end.offset, length) };
}
