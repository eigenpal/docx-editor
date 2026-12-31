import type { OoxmlPackage } from '../store/package/ooxml-package.ts';
import type { TreeDocOp } from '../store/store/tree-ops.ts';
import { turnedDrawingsApply } from './inline-drawing-source.ts';

/**
 * `ops` that keep the room of a turned picture in `wp:effectExtent` (CT_EffectExtent, ECMA-376
 * Part 1, 20.4.2.6), where the compatibility mode of `pkg` lays the picture out by its extent.
 * Without that room its line would cut the picture, and wrapped text would cover it.
 */
export function withTurnRoomOps<Op extends TreeDocOp>(
  ops: readonly Op[],
  pkg: OoxmlPackage
): readonly Op[] {
  const changesRoom = (op: TreeDocOp) =>
    op.op === 'transformDrawing' || op.op === 'resizeDrawing' || op.op === 'setDrawingWrap';
  if (!ops.some(changesRoom) || turnedDrawingsApply(pkg)) return ops;
  return ops.map((op) => (changesRoom(op) ? { ...op, turnRoom: 'effect' } : op));
}
