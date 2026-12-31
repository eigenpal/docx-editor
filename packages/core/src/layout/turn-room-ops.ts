import type { OoxmlPackage } from '../store/package/ooxml-package.ts';
import type { TreeDocOp } from '../store/store/tree-ops.ts';
import { turnedDrawingsApply } from './inline-drawing-source.ts';

/**
 * `ops` that keep the room of a turned picture in `wp:effectExtent` (CT_EffectExtent, ECMA-376
 * Part 1, 20.4.2.6), for the box that the compatibility mode of `pkg` lays the picture out by.
 * Without that room its line would cut the picture, and wrapped text would cover it.
 */
export function withTurnRoomOps<Op extends TreeDocOp>(
  ops: readonly Op[],
  pkg: OoxmlPackage
): readonly Op[] {
  const sizes = (op: TreeDocOp) => op.op === 'transformDrawing' || op.op === 'resizeDrawing';
  const changesRoom = (op: TreeDocOp) => sizes(op) || op.op === 'setDrawingWrap';
  if (!ops.some(changesRoom)) return ops;
  if (turnedDrawingsApply(pkg)) {
    return ops.map((op) => (sizes(op) ? { ...op, turnRoom: 'box' } : op));
  }
  return ops.map((op) => (changesRoom(op) ? { ...op, turnRoom: 'effect' } : op));
}
