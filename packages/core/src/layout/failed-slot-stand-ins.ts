// The substitutions that fill the slot of a face that failed to load.
//
// A source can declare a face and fail to load it. The stand-in origin then gives that face the
// fallback face of its family's class (`standInFontResolver`), and each face that reaches the
// failed slot first in CSS font matching draws in the same face. Such a substitution is not the
// family that serves the document family: the other faces keep their own family.

const failedSlotStandIns = new WeakSet<object>();

/**
 * Mark a substitution that gives a face the fallback face of a failed slot
 * (`standInFontResolver`). That face fills the slot of a failed face only: it never decides
 * which family serves the document family (`servedFontFamilies`), and paint adds it to the
 * family's alias in that slot (`registerEmbeddedFontFaces`).
 */
export function markFailedSlotStandIn<T extends object>(substitution: T): T {
  failedSlotStandIns.add(substitution);
  return substitution;
}

/** Whether `substitution` fills a failed slot ({@link markFailedSlotStandIn}). */
export function isFailedSlotStandIn(substitution: object): boolean {
  return failedSlotStandIns.has(substitution);
}
