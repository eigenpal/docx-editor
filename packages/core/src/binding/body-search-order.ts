// Paragraph positions that one Find query can reuse across adjacent edits.
//
// ECMA-376 Part 1: w:body (CT_Body, §17.2.2) holds block-level content.
// The story walk flattens w:tbl (CT_Tbl, §17.4.37) and w:sdt (CT_SdtBlock,
// §17.5.2.29) and skips range markup such as w:bookmarkStart (CT_Bookmark,
// §17.13.6.2). After the first such child, a walk ordinal is no longer a
// w:body child index. Record the ordinal during the existing search and keep
// the length of the direct prefix for operations that need a child index.
import type { OoxmlNode, OoxmlParagraphNode, TreeModelChange } from '@docx-editor.dev/core/store';
import {
  NESTED_PARAGRAPH,
  paragraphContentFlags,
} from '../store/package/paragraph-content-flags.ts';
import { DEPENDENCY_KEY_IDS } from '../store/registry/frozen-ids.ts';

type Body = Exclude<OoxmlNode, { kind: 'textValue' }>;

/** The first paragraph positions visited during a body search. */
export interface BodyOrder {
  readonly revision: number;
  readonly slots: ReadonlyMap<string, number>;
  /** Before this ordinal, each w:p (CT_P, §17.3.1.22) is the corresponding body child. */
  readonly direct: number;
  /** The leading direct paragraphs that contain no nested paragraph. */
  readonly plain: number;
  readonly childCount: number;
  /** A query limit stopped the walk before it could record the whole order. */
  readonly partial: boolean;
}

// One map for the body, even when the first paragraph is in a table.
const MAX_SLOTS = 16384;

export function captureBodyOrder(body: Body, prefix?: BodyOrder) {
  const start = prefix?.slots.size ?? 0;
  let slots: Map<string, number> | undefined;
  let recording = true;
  let direct = prefix?.direct ?? 0;
  let plain = prefix?.plain ?? 0;
  return {
    visit(paragraph: OoxmlParagraphNode, index: number) {
      if (!recording || index < start) return;
      if (index >= MAX_SLOTS || (slots ?? prefix?.slots)?.has(paragraph.id)) {
        recording = false;
        return;
      }
      // A coincidental match after a container cannot extend the direct prefix.
      if (index === direct && body.children[index] === paragraph) {
        direct++;
        // A text box (w:txbxContent, CT_TxbxContent, §20.4.2.38) can contain
        // another paragraph with its own ID before the next body child.
        if (plain === index && !(paragraphContentFlags(paragraph) & NESTED_PARAGRAPH)) plain++;
      }
      // Undo can still use the old map. Copy it only when the walk reaches a new slot.
      slots ??= new Map(prefix?.slots);
      slots.set(paragraph.id, index);
    },
    finish: (revision: number, truncated = false): BodyOrder | undefined =>
      slots
        ? {
            revision,
            slots,
            direct,
            plain,
            childCount: body.children.length,
            partial: truncated && recording && slots.size < MAX_SLOTS,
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
  const { slots, childCount, direct, partial } = before;
  const id = change.dirty[0]!;
  const at = slots.get(id);
  if (at === undefined || at >= direct)
    return { revision, slots, direct, partial, plain: before.plain, childCount };
  const node = body.children[at];
  if (node?.kind !== 'paragraph' || node.id !== id) return;
  const nested = at < before.plain && paragraphContentFlags(node) & NESTED_PARAGRAPH;
  return { revision, slots, direct, partial, plain: nested ? at : before.plain, childCount };
}

/**
 * How many leading search paragraphs must precede the edit. An unknown ID
 * can belong to a nested paragraph, so count only the plain prefix then.
 */
export function unchangedPrefix(order: BodyOrder, id: string): number {
  return order.slots.get(id) ?? order.plain;
}
