// Where a text edit starts in each affected text value, for the journal.
import {
  isCanonicalPrimitiveCaptureActive,
  withTextSpliceHints,
} from '../package/canonical-primitive-capture.ts';
import { findNode } from '../package/ooxml-edit.ts';
import type { OoxmlNode, OoxmlPart } from '../package/ooxml-tree.ts';
import { paragraphOffsetIndex } from './tree-op-segments.ts';
import type { TreeDocOp } from './tree-op-types.ts';

/**
 * A run (r, CT_R, ECMA-376 Part 1, 17.3.2.25) can contain repeated literal text
 * (t, CT_Text, 17.3.3.31). Two different deletions can then leave the same text.
 * Keep the offset the author edited so a peer can follow the surviving letters.
 * The journal uses a hint only when it explains the change exactly.
 */
export function withTextEditHints<T>(part: OoxmlPart, op: TreeDocOp, run: () => T): T {
  if (op.op !== 'insertText' && (op.op !== 'deleteText' || op.revision)) return run();
  if (!isCanonicalPrimitiveCaptureActive()) return run();
  const paragraph = findNode(part, op.paragraphId);
  if (!paragraph || paragraph.kind !== 'paragraph') return run();
  const index = paragraphOffsetIndex(paragraph);
  const hints = new Map<string, number>();
  const visit = (node: OoxmlNode): void => {
    if (node.kind === 'textValue') {
      const span = index.spanOf(node);
      if (span && span.end - span.start === node.value.length) {
        if (op.op === 'insertText') {
          if (span.start <= op.offset && op.offset <= span.end)
            hints.set(node.id, op.offset - span.start);
        } else if (op.start < span.end && op.end > span.start) {
          hints.set(node.id, Math.max(0, op.start - span.start));
        }
      }
      return;
    }
    for (const child of node.children) visit(child);
  };
  visit(paragraph);
  return hints.size === 0 ? run() : withTextSpliceHints(hints, run);
}
