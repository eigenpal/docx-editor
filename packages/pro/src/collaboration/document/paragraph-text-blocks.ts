/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
/** How a write groups the steps of an edit script. */
import type { Step, Token } from './paragraph-text-diff.ts';

interface Block {
  /** Equal tokens, or a run of deletions and insertions. */
  readonly kind: 'eq' | 'change';
  readonly steps: Step[];
  /** The shared text position after the last equal token before this block, or 0. */
  readonly after: number;
}

/** The script's steps, as stretches of equal tokens and of changes. */
export function blocksOf(before: readonly Token[], steps: readonly Step[]): Block[] {
  const blocks: Block[] = [];
  let after = 0;
  for (const step of steps) {
    const kind = step.op === 'eq' ? 'eq' : 'change';
    const last = blocks[blocks.length - 1];
    if (last && last.kind === kind) last.steps.push(step);
    else blocks.push({ kind, steps: [step], after });
    if (step.op === 'eq') after = before[step.before]!.position! + 1;
  }
  return blocks;
}

/** Group consecutive values with one key. */
export function groups<T>(items: readonly T[], key: (item: T) => string): T[][] {
  const out: T[][] = [];
  for (const item of items) {
    const last = out[out.length - 1];
    if (last && key(last[last.length - 1]!) === key(item)) last.push(item);
    else out.push([item]);
  }
  return out;
}
