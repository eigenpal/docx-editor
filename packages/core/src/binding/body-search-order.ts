// Direct w:body positions that one Find query can reuse across adjacent edits.
//
// ECMA-376 Part 1: w:body (CT_Body, §17.2.2) holds block-level content.
// The story walk flattens w:tbl (CT_Tbl, §17.4.37) and w:sdt (CT_SdtBlock,
// §17.5.2.29) and skips range markup such as w:bookmarkStart (CT_Bookmark,
// §17.13.6.2). After the first such child, a walk ordinal is no longer a
// w:body child index. The positions before it stay exact, so keep that prefix.
import type { OoxmlNode, OoxmlParagraphNode, TreeModelChange } from '@docx-editor.dev/core/store';
import {
  NESTED_PARAGRAPH,
  paragraphContentFlags,
} from '../store/package/paragraph-content-flags.ts';
import { DEPENDENCY_KEY_IDS } from '../store/registry/frozen-ids.ts';

type Body = Exclude<OoxmlNode, { kind: 'textValue' }>;

/**
 * The walk ordinal of each paragraph in `body.children[0, slots.size)`. Every
 * child in that range is a w:p (CT_P, §17.3.1.22) at the same index. The
 * first `plain` children contain no nested paragraph.
 */
export interface BodyOrder {
  readonly revision: number;
  readonly slots: ReadonlyMap<string, number>;
  readonly plain: number;
  readonly childCount: number;
}

// Bound retained IDs independently of history and query count. Direct body
// children need no tree walk to recover the current paragraph by its ordinal.
const MAX_SLOTS = 16384;

/** Only a query cap can leave more direct paragraphs to record. */
export function canExtendBodyOrder(order: BodyOrder, body: Body): boolean {
  const next = order.slots.size;
  return next < MAX_SLOTS && body.children[next]?.kind === 'paragraph';
}

export function captureBodyOrder(body: Body, prefix?: BodyOrder) {
  const start = prefix?.slots.size ?? 0;
  let slots: Map<string, number> | undefined;
  let recording = true;
  let plain = prefix && prefix.plain < start ? prefix.plain : -1;
  return {
    visit(paragraph: OoxmlParagraphNode, index: number) {
      if (!recording || index < start) return;
      // Copy the known prefix only when the query reaches a new position.
      // Undo can still use the original map.
      slots ??= new Map(prefix?.slots);
      if (index >= MAX_SLOTS || body.children[index] !== paragraph || slots.has(paragraph.id)) {
        recording = false;
        return;
      }
      // A txbxContent (CT_TxbxContent, §20.4.2.38) paragraph has its own ID
      // inside this one. Mark where an unknown ID can no longer be later.
      if (plain < 0 && paragraphContentFlags(paragraph) & NESTED_PARAGRAPH) plain = index;
      slots.set(paragraph.id, index);
    },
    finish: (revision: number): BodyOrder | undefined =>
      slots?.size
        ? {
            revision,
            slots,
            plain: plain < 0 ? slots.size : plain,
            childCount: body.children.length,
          }
        : prefix,
  };
}

/**
 * Whether `change` edits the text of one paragraph and keeps every w:body
 * child at its index. A move, split, join, insertion or deletion fails.
 */
export function keepsBodyOrder(
  before: BodyOrder,
  change: TreeModelChange,
  revision: number,
  body: Body
): boolean {
  return (
    change.fromRevision === before.revision &&
    change.toRevision === revision &&
    editsOneBodyParagraph(change) &&
    body.children.length === before.childCount
  );
}

/** Whether `change` edits only the text of one w:p (CT_P, §17.3.1.22) in w:body. */
export function editsOneBodyParagraph(change: TreeModelChange): boolean {
  return (
    change.story?.kind === 'body' &&
    change.impact === 'text-local' &&
    !change.created.length &&
    !change.deleted.length &&
    !change.splitJoin.length &&
    change.dirty.length === 1 &&
    change.dependencyKeys.every((key) => key === DEPENDENCY_KEY_IDS.story)
  );
}

/**
 * The positions after an order-preserving `change`, without a new walk. The
 * edited paragraph keeps its ID and index. If it is in the prefix, recheck
 * whether it now holds a nested paragraph.
 */
export function carryBodyOrder(
  before: BodyOrder,
  change: TreeModelChange,
  revision: number,
  body: Body
): BodyOrder | undefined {
  if (!keepsBodyOrder(before, change, revision, body)) return;
  const { slots, childCount } = before;
  const id = change.dirty[0]!;
  const at = slots.get(id);
  if (at === undefined) return { revision, slots, plain: before.plain, childCount };
  const node = body.children[at];
  if (node?.kind !== 'paragraph' || node.id !== id) return;
  const nested = at < before.plain && paragraphContentFlags(node) & NESTED_PARAGRAPH;
  return { revision, slots, plain: nested ? at : before.plain, childCount };
}

/**
 * How many leading w:body children the edited paragraph cannot be in or
 * inside. An ID outside the prefix belongs to a later child when no
 * paragraph before it nests others.
 */
export function unchangedPrefix(order: BodyOrder, id: string): number {
  return order.slots.get(id) ?? order.plain;
}
