// The bounded read of a clipboard fragment: a package the engine wrote into pasted HTML.
//
// A fragment is untrusted (any page can put one on the clipboard), and it never needs the part
// count of a whole document: it carries the copied blocks and the parts they use, such as
// styles, numbering, and notes. So a paste reads with fixed part and relationship budgets of its
// own, not with the document defaults or the host's `limits`. The archive and XML caps keep the
// engine defaults, and a caller still refuses a fragment over `MAX_FRAGMENT_DECODED_BYTES` first.

import { readOoxmlPackage, type OoxmlPackageResult } from './ooxml-package.ts';

/** Part and relationship budgets for one clipboard fragment. */
export const FRAGMENT_PACKAGE_LIMITS = Object.freeze({
  maxXmlParts: 512,
  maxRelationships: 10_000,
});

/**
 * Read fragment `bytes` through the package trust boundary with the fragment budgets. A copy
 * that this page made itself (`own`) came from an open document, so it reads as one.
 */
export function readFragmentPackage(bytes: Uint8Array, own = false): OoxmlPackageResult {
  return readOoxmlPackage(bytes, own ? {} : FRAGMENT_PACKAGE_LIMITS);
}
