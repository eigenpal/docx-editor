import type { TreeDocOp, TreeOpEffect } from './tree-op-types.ts';
import { noteParagraphJoin } from '../package/canonical-primitive-capture.ts';

type Join = Extract<TreeDocOp, { readonly op: 'joinParagraphs' }>;

// An internal command detail. Keep the same paragraph merge and selection mapping,
// but do not transfer unseen text from a deliberately cleared cell (w:tc, CT_Tc,
// ECMA-376 Part 1 §17.4.65). Only the command knows why it removed the break.
type ClearCellJoin = Join & { readonly intent: 'clearCell' };

export function joinClearedParagraphs(firstId: string, secondId: string): TreeDocOp {
  const operation: ClearCellJoin = { op: 'joinParagraphs', firstId, secondId, intent: 'clearCell' };
  return operation;
}

/** Record a removed paragraph break (w:p, CT_P, §17.3.1.22) only for a content-preserving join. */
export function captureJoin(op: TreeDocOp, effect: NonNullable<TreeOpEffect['join']>): void {
  if (op.op === 'joinParagraphs' && 'intent' in op && op.intent === 'clearCell') return;
  noteParagraphJoin(effect.removed, effect.kept);
}
