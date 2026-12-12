// The records a review queue leaves out, in the shape paint reads them.

import { fnv1a64Hex } from '../comparators/canonical.ts';
import { revisionSiteNodeIdsOf, type ReviewItem } from './review-items.ts';

/** Above this many sites, an item's key is a digest of its sorted ids instead of the ids. */
const EXACT_SITE_KEY_LIMIT = 32;

/**
 * One key per item over its sorted site ids. A tracked format change over a whole document is
 * one item with a site in every run: its key is built once, and a digest keeps the per-paragraph
 * keys short, so neither building nor comparing them grows with the item's size.
 */
function siteKeyOf(own: readonly string[]): string {
  const joined = [...new Set(own)].sort().join('\u0000');
  return own.length <= EXACT_SITE_KEY_LIMIT ? joined : `#${own.length}:${fnv1a64Hex(joined)}`;
}

/**
 * Change-element node ids of the items left out, and for each paragraph an item touches, a key
 * over the site ids of every left-out item that touches it. An item can span paragraphs and is
 * left out only when all its sites are, so a paragraph's key can change while the paragraph
 * itself does not: the key says when its painted markup must be laid out again.
 *
 * Linear in the items' sites and ranges: an item that touches many paragraphs adds its key to
 * each paragraph once, not its every site once per range.
 */
export function unlistedSitesOf(items: readonly ReviewItem[]): {
  readonly sites: string[];
  readonly paragraphs: Map<string, string>;
  /**
   * Paragraphs an item touches that also touches another paragraph. A paragraph-property group
   * is not counted: a text-local edit leaves every member's properties as they were, so its
   * members stay left out together, and a patch of one member keeps that answer.
   */
  readonly spanning: string[];
} {
  const sites = unlistedSiteIdsOf(items);
  const spanning: string[] = [];
  const byParagraph = new Map<string, string[]>();
  for (const item of items) {
    if (item.kind !== 'revision') continue;
    const own = revisionSiteNodeIdsOf(item);
    const touched = new Set(item.ranges.map((range) => range.start.paragraphId));
    const propertyGroup = item.revisionKind === 'format' && item.formattingKind === 'pPrChange';
    if (touched.size > 1 && !propertyGroup) for (const id of touched) spanning.push(id);
    const key = siteKeyOf(own);
    for (const paragraphId of touched) {
      const list = byParagraph.get(paragraphId);
      if (list) list.push(key);
      else byParagraph.set(paragraphId, [key]);
    }
  }
  const paragraphs = new Map<string, string>();
  for (const [paragraphId, keys] of byParagraph) {
    paragraphs.set(
      paragraphId,
      keys.length === 1 ? keys[0]! : [...new Set(keys)].sort().join('\u0001')
    );
  }
  return { sites, paragraphs, spanning };
}

/** Change-element node ids of `items`, without the per-paragraph keys. */
export function unlistedSiteIdsOf(items: readonly ReviewItem[]): string[] {
  const sites: string[] = [];
  for (const item of items) {
    if (item.kind !== 'revision') continue;
    for (const id of revisionSiteNodeIdsOf(item)) sites.push(id);
  }
  return sites;
}

/** The paragraphs `items` touch, for replacing their entries in a patched map. */
export function paragraphsTouchedBy(items: readonly ReviewItem[]): string[] {
  return items.flatMap((item) =>
    item.kind === 'revision' ? item.ranges.map((range) => range.start.paragraphId) : []
  );
}

const rootIds = new WeakMap<object, number>();
let nextRootId = 1;
const NO_ROOT = {};

function rootId(root: object | null): number {
  const key = root ?? NO_ROOT;
  let id = rootIds.get(key);
  if (id === undefined) {
    id = nextRootId++;
    rootIds.set(key, id);
  }
  return id;
}

/** A key that changes exactly when the styles or numbering root does. */
export function stylesAndNumberingKey(
  stylesRoot: object | null,
  numberingRoot: object | null
): string {
  return `${rootId(stylesRoot)}:${rootId(numberingRoot)}`;
}
