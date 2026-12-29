// The cache identity of a header or footer part.

import type { OoxmlPart } from '@docx-editor.dev/core/store';
import { stableHash } from '../store/comparators/canonical.ts';
import { canonicalOoxmlFingerprint } from '../store/package/ooxml-tree.ts';

/** Memoized per immutable part: the fingerprint+hash walk is pure and parts never mutate. */
const headerFooterContentKeys = new WeakMap<OoxmlPart, string>();

/** Bounded digest of a header/footer part's canonical tree for furniture cache identity. */
export function headerFooterContentKey(part: OoxmlPart): string {
  const cached = headerFooterContentKeys.get(part);
  if (cached !== undefined) return cached;
  const key = stableHash(canonicalOoxmlFingerprint(part));
  headerFooterContentKeys.set(part, key);
  return key;
}
