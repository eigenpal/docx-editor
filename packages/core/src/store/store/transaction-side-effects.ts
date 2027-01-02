import type { OoxmlPart } from '../package/ooxml-tree.ts';
import type { TreeOpResult } from './tree-op-types.ts';
import { changedProofState } from '../package/proof-state.ts';
import { withPart, type OoxmlPackage } from '../package/ooxml-package.ts';
import { boundWriteBack } from './bound-value-write-back.ts';

const sideEffects = new WeakSet<object>();

/** A successful operation can leave both the part and its edit effects empty. */
export function isIdentityResult(target: OoxmlPart, result: Extract<TreeOpResult, { ok: true }>) {
  return (
    result.part === target &&
    result.effect.dirty.length === 0 &&
    result.effect.created.length === 0 &&
    result.effect.deleted.length === 0 &&
    result.effect.split === undefined &&
    (result.effect.splits === undefined || result.effect.splits.length === 0) &&
    result.effect.join === undefined &&
    result.effect.caret === undefined
  );
}

/** One edit can also update a bound value or invalidate proofing. Do both
 * before validation so undo, composition and rejected edits stay atomic. */
export function applyStorySideEffects(
  store: object,
  before: OoxmlPackage,
  working: OoxmlPackage,
  touched: Set<string>,
  storyPartName: string
) {
  const bound = boundWriteBack(before, working, touched, storyPartName);
  if (bound) for (const name of bound.changed) touched.add(name);
  const pkg = bound?.pkg ?? working;
  const proof = changedProofState(before, pkg, touched);
  if (proof) touched.add(proof.name);
  if (proof || bound?.shellWritten) sideEffects.add(store);
  else sideEffects.delete(store);
  return { pkg: proof ? withPart(pkg, proof) : pkg, storyChanged: !!bound?.storyChanged };
}

/** The package coordinator needs the full transaction if it wrote another part. */
export function lastTransactionWroteSideEffects(store: object): boolean {
  return sideEffects.has(store);
}
