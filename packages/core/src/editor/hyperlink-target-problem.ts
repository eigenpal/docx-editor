// Why a typed link target cannot be written, before any document is involved.
//
// A link (`hyperlink`, ECMA-376 Part 1 §17.16.22, `CT_Hyperlink`) points at a bookmark in this
// document through `w:anchor`, or at an external target through `r:id`. The link panel and the
// `insertHyperlink` command both take the web's spelling: `#name` is a bookmark, anything else
// is an address. These are the same checks the write applies, so `can`, `exec`, and link chrome
// refuse the same targets for the same reason.

import { authorableHyperlinkTarget } from '../store/package/hyperlink-part.ts';
import { validateHyperlinkTarget } from '../store/store/tree-op-validate.ts';

/**
 * Why a link target cannot be written.
 *
 * - `missing`: the target is empty.
 * - `bookmarkName`: the target starts with `#`, and the bookmark name after it is empty, too
 *   long, or holds a character a document cannot store.
 * - `address`: the target is not an absolute address with an allowed scheme (`http`, `https`,
 *   `mailto`, `tel`, or `ftp`).
 *
 * @public
 */
export type HyperlinkTargetProblem = 'missing' | 'bookmarkName' | 'address';

/**
 * Why `target` cannot be a link target, or null when the target itself can be written.
 *
 * Link chrome calls it after a refused apply to say why. Null means that something other than
 * the target refused the link, for example a selection that spans paragraphs.
 *
 * @public
 */
export function hyperlinkTargetProblem(target: string): HyperlinkTargetProblem | null {
  if (typeof target !== 'string' || target.length === 0) return 'missing';
  if (target.startsWith('#')) {
    return validateHyperlinkTarget({ anchor: target.slice(1) }) === null ? null : 'bookmarkName';
  }
  return authorableHyperlinkTarget(target) === null ? 'address' : null;
}
