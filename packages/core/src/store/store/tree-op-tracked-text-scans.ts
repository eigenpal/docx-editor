import { carryNoteReferencesAcrossTextEdit } from '../package/note-references.ts';
import type { OoxmlParagraphNode, OoxmlPart } from '../package/ooxml-tree.ts';
import { carryFieldDepthsAfterParagraphEdit } from './cross-paragraph-field.ts';
import type { TreeOpResult } from './tree-op-types.ts';

/**
 * A tracked text edit can rebuild the runs of one paragraph. Each scan
 * verifies its own inputs before it reuses an answer for the whole part.
 * Multi-paragraph edits and control-edge rewrites use their normal paths.
 */
export function afterTrackedTextEdit(
  before: OoxmlPart,
  paragraph: OoxmlParagraphNode,
  result: TreeOpResult
): TreeOpResult {
  if (result.ok) {
    carryFieldDepthsAfterParagraphEdit(before, paragraph, result.part);
    carryNoteReferencesAcrossTextEdit(before, paragraph, result.part);
  }
  return result;
}
