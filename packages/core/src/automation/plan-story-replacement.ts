// Emptying a whole story, with or without text to write in its place.
//
// `Body.clear()` and `Body.insertText(…, 'Replace')` name the story rather than two endpoints, so
// this write may take blocks out of it instead of joining text across table cells. Paragraphs that
// own a section, and paragraphs inside block content controls, stay.
import type { TreeDocOp } from '../store/store/tree-ops.ts';
import { insertTextOps, lineBreakRefusal, PARAGRAPH_MARK_IN_TEXT } from './line-break-text.ts';
import type { BatchPlannerHost } from './plan-planner-types.ts';
import { refused as refuse } from './plan-results.ts';
import { storyKeeper } from './plan-story-edge.ts';
import type { PlannedOperation } from './plan-types.ts';
import type { AutomationSpan } from './protocol.ts';
import type { AutomationStoryReads } from './reads.ts';
import type { ResolvedRange } from './spans.ts';
import {
  suggestedRemovalOps,
  wholeParagraph,
  type SuggestedRemovalPiece,
} from './suggested-paragraph-removal.ts';
import { nextSiblingParagraph } from './tracked-paragraph-marks.ts';

/** What a story replacement needs from the batch around it. */
export interface StoryReplacementPlanning extends Pick<
  BatchPlannerHost,
  'replacementLanding' | 'suggestedRevision'
> {
  /** Bind the batch to this story, or say why it cannot. */
  pin(): PlannedOperation | null;
  /** Claim a paragraph for this command, or say why it is taken. */
  claim(paragraphId: string): PlannedOperation | null;
  /** Take a paragraph that leaves the story out of the batch's symbolic order. */
  drop(paragraphId: string): void;
  spanOf(range: ResolvedRange): AutomationSpan;
}

export function planStoryReplacement(
  reads: AutomationStoryReads,
  text: string,
  planning: StoryReplacementPlanning
): PlannedOperation {
  if (typeof text !== 'string')
    return refuse('unsupported-content', 'replaceSpan needs text', 'invalid-text');
  if (PARAGRAPH_MARK_IN_TEXT.test(text)) {
    return refuse(
      'unsupported-content',
      'text carrying a paragraph mark is not written by this host',
      'invalid-text'
    );
  }

  const removed = reads.blocks.filter((block) => block.removable);
  const survivors = reads.blocks
    .filter((block) => !block.removable)
    .flatMap((block) => block.paragraphIds);

  // One paragraph has to remain to hold the text. When something already has to stay — a section
  // mark, a content control's contents — that IS the remainder, plus the empty paragraph after
  // a final table; otherwise the story's first paragraph is kept, so a caller's handle for it
  // goes on naming a paragraph and a script can clear a story and keep writing to it.
  const keeper = storyKeeper(reads.part, removed, survivors.length);
  if (!keeper && survivors.length === 0) {
    // Every block is a table (or the story is empty). Emptying this story would need a paragraph
    // CREATED at the top level, which is not an op this slice has — and inventing one here would
    // mean guessing at its properties. Refused whole; the document is untouched.
    return refuse(
      'invalid-offset',
      'that story holds no paragraph this host can write into',
      'no-top-level-paragraph'
    );
  }

  // Every paragraph in the story belongs to this one command: it either goes away or is emptied,
  // so a second operation addressing any of them in this batch is planned against text that will
  // not be there.
  const pin = planning.pin();
  if (pin) return pin;
  for (const paragraphId of reads.paragraphIds) {
    const conflict = planning.claim(paragraphId);
    if (conflict) return conflict;
  }

  const lengthOf = (paragraphId: string): number =>
    // RAW text, for the reason `planReplaceSpan` spells out: this is the same measure the
    // `deleteText` below strikes with, and the projected one disagrees over a field.
    (reads.rawText(paragraphId) ?? '').length;
  // Reading order, so the text lands in the first paragraph the story still has.
  const kept: string[] = [...(keeper ? [keeper.id] : []), ...survivors].sort(
    (a, b) => reads.indexOf(a) - reads.indexOf(b)
  );
  const target = kept[0] as string;
  const targetLength = lengthOf(target);
  const lineBreak = lineBreakRefusal(reads.part, target, 0, targetLength, text);
  if (lineBreak) return lineBreak;

  const revision = planning.suggestedRevision?.() ?? null;
  const ops: TreeDocOp[] = [];
  if (revision) {
    // A suggestion keeps the paragraphs, so it strikes each one's text and each mark that a
    // paragraph follows. A paragraph before a table or a content control keeps its mark: nothing
    // there can take it in. A table has no tracked form in this write, and the editor refuses it.
    const staying = new Set(kept);
    const pieces: SuggestedRemovalPiece[] = [];
    for (const block of reads.blocks) {
      if (block.removable && block.kind === 'table') {
        ops.push({ op: 'deleteBlock', blockId: block.id });
        continue;
      }
      for (const paragraphId of block.paragraphIds) {
        const joins = block.removable && nextSiblingParagraph(reads.part, paragraphId) !== null;
        pieces.push({
          ...wholeParagraph(paragraphId, lengthOf(paragraphId)),
          ...(joins ? {} : { continuesBefore: false, continuesAfter: false }),
          // The paragraph that takes the text stays, also when the author proposed it.
          mark: !joins ? 'keep' : staying.has(paragraphId) ? 'strike' : 'whole',
        });
      }
    }
    const step = suggestedRemovalOps(reads.part, pieces, revision);
    if (!step.ok) return step;
    ops.push(...step.ops);
  } else {
    for (const paragraphId of kept) {
      const length = lengthOf(paragraphId);
      if (length > 0) ops.push({ op: 'deleteText', paragraphId, start: 0, end: length });
    }
    for (const block of removed) {
      if (block.id === keeper?.id) continue;
      ops.push({ op: 'deleteBlock', blockId: block.id });
      block.paragraphIds.forEach(planning.drop);
    }
  }
  // The same landing rule `planReplaceSpan` reads, for the same reason: in suggesting mode
  // the struck words keep their offsets and the new text belongs after them. Aimed at
  // offset 0 the store relocates it anyway, and the span answered here then named the
  // struck words rather than what replaced them.
  const at = planning.replacementLanding?.(target, 0, targetLength) ?? 0;
  ops.push(...insertTextOps(target, at, text));

  const start = {
    story: reads.story,
    paragraphId: target,
    index: reads.indexOf(target),
    offset: at,
  };
  return {
    ok: true,
    kind: 'command',
    ops,
    story: reads.story,
    answer: () => ({
      kind: 'span',
      span: planning.spanOf({ start, end: { ...start, offset: at + text.length } }),
    }),
  };
}
