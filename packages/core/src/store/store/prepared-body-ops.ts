import { interiorOpCount } from './whole-body-removal.ts';
import { startsPreparedFormat } from './prepared-body-format.ts';
import type { TransactionContext } from './tree-store.ts';
import type { TreeDocOp } from './tree-op-types.ts';

// An optional private transaction hook. Other stores and collaborative
// transactions fall back to applying each edit with the usual checks.
const batch = Symbol('prepared body operations');
type Batch = { [batch]?: (ops: readonly TreeDocOp[]) => boolean };
export function bodyBatchHandler(apply: NonNullable<Batch[typeof batch]>): Batch {
  return { [batch]: apply };
}

export function tryPreparedBodyOps(ctx: TransactionContext, ops: readonly TreeDocOp[]): boolean {
  if (startsPreparedFormat(ops[0]))
    return (ctx as TransactionContext & Batch)[batch]?.(ops) === true;
  return tryBodyRemoval(ctx, ops);
}

export function tryBodyRemoval(ctx: TransactionContext, ops: readonly TreeDocOp[]): boolean {
  const interior = interiorOpCount(ops);
  if (!interior && ops[0]?.op !== 'deleteBookmark' && ops[0]?.op !== 'deleteBlock') return false;
  // Validate the exact removal prefix. The same transaction still checks
  // every insert, split and format operation against the retained paragraph.
  const next =
    interior ||
    ops.findIndex(
      (op) => op.op !== 'deleteBookmark' && op.op !== 'deleteBlock' && op.op !== 'deleteText'
    );
  const prefix = next < 0 ? ops : ops.slice(0, next);
  if (!(ctx as TransactionContext & Batch)[batch]?.(prefix)) return false;
  for (let i = prefix.length; i < ops.length; i++) ctx.apply(ops[i]!);
  return true;
}
