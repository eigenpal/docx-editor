// The invariant checks a store transaction runs once, at its commit boundary.

import type { OoxmlPackage } from '../package/ooxml-package.ts';
import { validateOoxmlPartDelta } from '../package/ooxml-tree.ts';
import { isCanonicalPrimitiveCaptureActive } from '../package/canonical-primitive-capture.ts';
import { validateEditedPackage } from '../package/package-edit.ts';
import { isValidatedFormat } from './prepared-body-format.ts';
import type { TreeOpRejection } from './tree-op-types.ts';

/** A refused commit, in the shape `TreeDocumentStore.transact` returns. */
export interface CommitInvariantRefusal {
  readonly ok: false;
  readonly reason: TreeOpRejection;
  readonly detail: string;
}

/**
 * The refusal for a transaction whose result breaks a part or package invariant, or null.
 *
 * The commit boundary is where fail-closed lives: the SAME invariant rules the primitives used
 * to run each, applied once to the final tree. Validated as a DELTA against the tree the
 * transaction started from — that tree was validated when it was published, and structural
 * sharing means everything the ops did not touch is object-identical to it, so only the
 * changed subtrees need walking. An invalid result abandons the whole transaction — no
 * revision, no history entry, no notification — exactly as a per-op rejection would have, so
 * nothing invalid is ever published.
 */
export function commitInvariantRefusal(
  before: OoxmlPackage,
  working: OoxmlPackage,
  touched: ReadonlySet<string>,
  previousSnapshot?: OoxmlPackage
): CommitInvariantRefusal | null {
  for (const name of touched) {
    const previous = before.parts.get(name);
    const next = working.parts.get(name);
    if (next === undefined) continue;
    // A cut followed by its paste can restore the exact immutable part
    // that undo would install. The store already validated this object.
    // Recheck the package below, including all part relationships.
    if (next === previousSnapshot?.parts.get(name) || isValidatedFormat(previous, next)) continue;
    // A part this transaction CREATED has no previous tree to diff against, so it is
    // validated whole; an edited part is validated as a delta, because everything the ops
    // did not touch is object-identical to a tree that was already validated.
    const validation = previous
      ? validateOoxmlPartDelta(previous, next)
      : validateOoxmlPartDelta(next, next);
    if (!validation.ok) {
      return { ok: false, reason: 'tree-invariant', detail: JSON.stringify(validation.issues) };
    }
  }
  // Package invariants are checked HERE and nowhere else, for the same reason part
  // validation moved to the commit: a transaction may pass through a package that has a
  // relationship to a part it has not created yet, as long as nothing can observe it. What
  // must never be published is an edit that introduces a new violation.
  const packageValidation = validateEditedPackage(working, before);
  if (!packageValidation.ok) {
    return {
      ok: false,
      reason: 'package-invariant',
      detail: JSON.stringify(packageValidation.issues),
    };
  }
  return sharedRelationshipRefusal(before, working, touched);
}

/**
 * A shared edit must also work backwards. A participant can join after deletion of a
 * w:hdr or w:ftr (CT_HdrFtr, ECMA-376 Part 1 §17.10.4 and §17.10.3), replacement of the
 * document, or repair of a target. That participant has no record of the earlier damage.
 * Refuse the edit before publication if undo would introduce a broken relationship.
 * Standalone undo restores the original package directly.
 */
export function sharedRelationshipRefusal(
  before: OoxmlPackage,
  after: OoxmlPackage,
  validatedParts?: ReadonlySet<string>
): CommitInvariantRefusal | null {
  if (!isCanonicalPrimitiveCaptureActive()) return null;
  // Text and formatting edits retain the relationships, binary resources, and part names.
  if (
    validatedParts &&
    before.relationships === after.relationships &&
    before.partBytes === after.partBytes &&
    before.parts.size === after.parts.size
  ) {
    // A replacement can add one part and remove another in the same transaction.
    // Check the names too before assuming that the same targets still resolve on undo.
    let stable = true;
    for (const name of validatedParts) {
      if (!before.parts.has(name) || !after.parts.has(name)) {
        stable = false;
        break;
      }
    }
    if (stable) return null;
  }
  if (
    (!validatedParts && !validateEditedPackage(after, before).ok) ||
    // Another participant can delete a different header with the same missing target.
    // Undo must preserve the exact owner, even when a second story looks like a clone.
    !validateEditedPackage(before, after, 'undo').ok
  ) {
    return { ok: false, reason: 'package-invariant', detail: 'missing-relationship-target' };
  }
  return null;
}
