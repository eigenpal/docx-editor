// A user gesture can prepare a large property change in an isolated
// TreeDocumentStore. The live store can reuse its validated result only
// during that gesture's commit, and only for the exact operations it ran.
import { isCanonicalPrimitiveCaptureActive } from '../package/canonical-primitive-capture.ts';
import { readDocumentProtection } from '../package/document-protection.ts';
import { currentFieldResultsMode, type FieldResultsMode } from '../package/field-result-mode.ts';
import type { OoxmlPart } from '../package/ooxml-tree.ts';
import type { TreeDocOp, TreeOpEffect, TreeOpResult } from './tree-op-types.ts';

interface PreparedFormat {
  readonly before: OoxmlPart;
  readonly after: OoxmlPart;
  readonly ops: readonly TreeDocOp[];
  readonly effect: TreeOpEffect;
  readonly mode: FieldResultsMode;
}

let preparing: PreparedFormat | undefined;

export function withPreparedFormat<T>(format: PreparedFormat, publish: () => T): T {
  const prior = preparing;
  preparing = format;
  try {
    return publish();
  } finally {
    preparing = prior;
  }
}

// All slices passed transact, including its part checks. The live commit
// still checks the package. Any intervening edit loses the identity proof.
export function isValidatedFormat(before: OoxmlPart | undefined, after: OoxmlPart): boolean {
  return !!preparing && preparing.before === before && preparing.after === after;
}

export function startsPreparedFormat(op: TreeDocOp | undefined) {
  return !!preparing && preparing.ops[0] === op;
}

export function preparedBodyFormat(
  before: OoxmlPart,
  settings: OoxmlPart | null | undefined,
  ops: readonly TreeDocOp[]
): TreeOpResult | null {
  const staged = preparing;
  if (
    !staged ||
    !ops.length ||
    staged.before !== before ||
    currentFieldResultsMode() !== staged.mode ||
    isCanonicalPrimitiveCaptureActive() ||
    readDocumentProtection(settings?.root).enforced ||
    ops.length !== staged.ops.length ||
    ops.some((op, i) => op !== staged.ops[i])
  )
    return null;
  return { ok: true, part: staged.after, effect: staged.effect };
}
