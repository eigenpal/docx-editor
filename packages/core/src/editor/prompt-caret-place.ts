// Where an untracked insertion goes when the caret is in an inline prompt.
//
// The store replaces a prompt (`w:showingPlcHdr`, ECMA-376 Part 1, §17.5.2.39) whole, so the new
// content starts where the prompt began. An offset that counts from the caret is then stale, and
// the next letter is refused.

import { findNode } from '@docx-editor.dev/core/store';
import type { SemanticPosition } from '../layout/semantic-interaction.ts';
import { namedPlaceholderControl } from '../store/store/named-placeholder-control.ts';
import { contentControlsIn } from '../store/package/content-control-nodes.ts';
import type { OoxmlNode } from '../store/package/ooxml-tree.ts';
import type { InlineInsertionBias } from '../store/store/text-edit-op-types.ts';
import { placeholderControlForInsertion } from '../store/store/tree-op-content-controls.ts';
import { refusesTypedContent } from '../store/store/tree-op-nodes.ts';
import { paragraphOffsetIndex } from '../store/store/tree-op-segments.ts';
import { promptsIn } from './surface-prompt-deletion.ts';
import { partOfNodeId } from './surface-scope.ts';

/** The position of an insertion, and the offset where its content starts after the edit. */
export interface PromptCaretPlace {
  readonly position: SemanticPosition;
  readonly landsAt: number;
  readonly bias?: InlineInsertionBias;
}

/**
 * The place of an insertion at `caret`. A `unit` is a tab or a line break. `inside` is the control
 * that owns the insertion, when one does. Only an untracked insertion at a caret that is not
 * outside the prompt is `inPrompt`.
 *
 * Content that fills the prompt keeps the caret's position and starts at the prompt's start. A
 * control that takes no text, such as a drop-down list, keeps its prompt, and the content goes
 * before it. Several `paragraphs` cannot fill an inline control: after the prompt they stay after
 * it, and elsewhere in it they go where they go from its start.
 */
export function promptCaretPlace(
  session: Parameters<typeof partOfNodeId>[0],
  caret: SemanticPosition,
  inPrompt: boolean,
  content: 'unit' | 'text' | 'paragraphs',
  inside?: string
): PromptCaretPlace {
  const { paragraphId, offset } = caret;
  const splits = content === 'paragraphs';
  const unmoved = { position: caret, landsAt: offset };
  if (!inPrompt) return unmoved;
  const part = partOfNodeId(session, paragraphId);
  const prompt =
    part &&
    (inside === undefined
      ? placeholderControlForInsertion(part, paragraphId, offset)
      : namedPlaceholderControl(part, paragraphId, inside));
  if (!prompt || prompt.offset === offset) return unmoved;
  const { control } = prompt;
  const paragraph = findNode(part, paragraphId);
  if (paragraph?.kind !== 'paragraph') return unmoved;
  const offsets = paragraphOffsetIndex(paragraph);
  const atEnd = offset === offsets.spanOf(control)?.end;
  if (splits && atEnd) return { ...unmoved, bias: { after: control.id } };
  // A control that starts at the end of the prompt takes a tab or a break, or keeps it before it.
  const startsAt = (node: OoxmlNode) => offsets.spanOf(node)?.start === offset;
  if (atEnd && content === 'unit' && contentControlsIn(paragraph).some((c) => startsAt(c.node)))
    return unmoved;
  const start = { position: { paragraphId, offset: prompt.offset }, landsAt: prompt.offset };
  if (refusesTypedContent(control)) return { ...start, bias: { before: control.id } };
  if (!splits) return { position: caret, landsAt: prompt.offset };
  // The lines before the last one stay outside a prompt that ends where this one starts.
  const prior = promptsIn(part, paragraphId).find(
    ({ end, struck }) => end === prompt.offset && !struck
  );
  return { ...start, ...(prior ? { bias: { after: prior.control.id } } : {}) };
}
