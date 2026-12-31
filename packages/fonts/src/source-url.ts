// The URL of one font file under the `source` that a host sets.

/**
 * `base` with `file` as its last path segment, before any query or fragment. A base with no
 * path (`?v=2`) gives a URL relative to the page (`<file>?v=2`), never one at the origin root.
 */
export function joinSourceUrl(base: string, file: string): string {
  const cut = base.search(/[?#]/);
  const path = cut < 0 ? base : base.slice(0, cut);
  const rest = cut < 0 ? '' : base.slice(cut);
  if (path === '') return `${file}${rest}`;
  return `${path.replace(/\/+$/, '')}/${file}${rest}`;
}
