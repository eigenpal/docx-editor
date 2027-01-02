import { carryBlockFacts } from './block-facts.ts';
import { knownToOmit, NESTED_PARAGRAPH, PARAGRAPH_ID } from './paragraph-content-flags.ts';
import { mintStates } from './ooxml-index-storage.ts';
import {
  carryReadFacts,
  hasParsedPaths,
  isReaderTree,
  readForeignPrefixes,
} from './ooxml-read-metadata.ts';
// `w14:paraId` — the stable paragraph identity.
//
// Files stamp every `<w:p>` with an 8-hex `w14:paraId` (paired with
// `w14:textId`). Other parts anchor to it: `commentsExtended.xml` threads comment
// replies by it, tracked-changes/coauthoring merge references it, and the public
// contract addresses paragraphs by it (`DocAnchor.paraId`). This module owns the
// value rules, deterministic minting, and the load-time normalization pass that
// guarantees every paragraph of an opened part carries a valid, part-unique id.
//
// Value rules (MS-DOCX §2.6.2.3 / §2.6.2.4 — an MS extension, not ECMA-376):
// 8 hex digits, greater than 0x00000000 and less than 0x80000000, unique among
// the paragraphs of one document part, matched case-insensitively. Consumers treat
// `00000000` as absent. `w14:textId` carries no uniqueness requirement.
//
// Minting is DETERMINISTIC (FNV-1a over a caller-supplied seed), not random:
// `splitParagraphMany` must stay byte-identical to the sequence of single splits
// it stands for, reopening the same bytes must rebuild the same tree, and tests
// must be reproducible. Randomness buys nothing here — uniqueness is what consumers
// require, and the collision bump provides it.

import {
  MC_NAMESPACE_URI,
  W14_NAMESPACE_URI,
  W15_NAMESPACE_URI,
  WML_NAMESPACE_URI,
} from './ooxml-shared.ts';
import { carryIndexToRebuiltRoot, parentNodeOf } from './ooxml-edit.ts';
import type { OoxmlAttribute, OoxmlElement, OoxmlNode, OoxmlPart } from './ooxml-tree.ts';
import { validateOoxmlPart, validateOoxmlPartDelta } from './ooxml-validate.ts';
import { createSubtreeAggregateMemo, keepsSubtreeMemo } from './subtree-memo-policy.ts';
import { createRecentRootCache } from '../store/recent-root-cache.ts';

/**
 * Valid per MS-DOCX: 8 hex digits, non-zero, below 0x80000000.
 *
 * One pass over the char codes. It accepts exactly what `/^[0-9A-Fa-f]{8}$/` plus a
 * `parseInt` range check accepted: below 0x80000000 means a first digit of 0-7, and
 * non-zero means some digit is not 0. Load-time normalization calls this once per
 * paragraph, so the regex and the number parse were a measurable part of opening.
 */
export function isValidParaId(value: string): boolean {
  if (value.length !== 8) return false;
  let nonZero = false;
  for (let index = 0; index < 8; index += 1) {
    const code = value.charCodeAt(index);
    let digit: number;
    if (code >= 48 && code <= 57) digit = code - 48;
    else if (code >= 65 && code <= 70) digit = code - 55;
    else if (code >= 97 && code <= 102) digit = code - 87;
    else return false;
    if (index === 0 && digit > 7) return false;
    if (digit !== 0) nonZero = true;
  }
  return nonZero;
}

/** The authored `w14:paraId` value of an element, verbatim, or null. */
export function paraIdOf(node: OoxmlNode): string | null {
  if (node.kind === 'textValue') return null;
  for (let index = 0; index < node.attributes.length; index += 1) {
    const attribute = node.attributes[index]!;
    if (attribute.namespaceUri === W14_NAMESPACE_URI && attribute.localName === 'paraId')
      return attribute.value;
  }
  return null;
}

/** FNV-1a over UTF-16 code units — the deterministic mint every id derivation shares. */
export function fnv1a32(value: string): number {
  let hash = 0x811c9dc5;
  for (let index = 0; index < value.length; index += 1) {
    hash ^= value.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193);
  }
  return hash >>> 0;
}

function toHex8(value: number): string {
  return value.toString(16).toUpperCase().padStart(8, '0');
}

/**
 * Deterministic 8-hex mint in (0x00000000, 0x80000000), collision-free against
 * `used` (uppercase hex). Same seed + same used-set → same value, which is what
 * keeps `splitParagraphMany` byte-identical to its equivalent single splits and
 * a reopened save identical to the session that produced it.
 */
export function mintParaId(seed: string, used: ReadonlySet<string>): string {
  let candidate = 0;
  for (let attempt = 0; attempt < 64; attempt += 1) {
    candidate = fnv1a32(attempt === 0 ? seed : `${seed} ${attempt}`) & 0x7fffffff;
    const hex = toHex8(candidate);
    if (candidate !== 0 && !used.has(hex)) return hex;
  }
  // Hostile saturation: bounded linear probe. Terminates because a document part
  // cannot hold 0x7FFFFFFF paragraphs, so a free value always exists.
  for (;;) {
    candidate = (candidate % 0x7fffffff) + 1;
    const hex = toHex8(candidate);
    if (!used.has(hex)) return hex;
  }
}

interface PartParaIds {
  readonly ids: ReadonlySet<string>;
  /** False when two elements share an id, so an id can stay after one of them goes. */
  readonly unique: boolean;
}

/** Bounded: the undo history keeps old roots, and each set holds every id of a part. */
const usedParaIdCache = createRecentRootCache<PartParaIds>(3);

/** One shared empty list for the (vast) majority of subtrees that carry no paraId. */
const EMPTY_PARA_IDS: readonly string[] = Object.freeze([]);

/**
 * Valid paraIds under one immutable node, in document pre-order, uppercased.
 *
 * Per-NODE memo: an edit shares every untouched subtree by reference, so recomputing the
 * root set after a split touches only the rebuilt spine and reuses every sibling block's
 * cached list. The full walk this composes replaced was O(document) per fresh root, which
 * every structural keystroke paid inside `applyOps` (a split mints its new id against this
 * set). Subtrees with no id share one frozen empty list. Only nodes `keepsSubtreeMemo`
 * admits get an entry: a node of leaves rebuilds its short list from those leaves.
 */
const subtreeParaIdsCache = createSubtreeAggregateMemo<readonly string[]>();

function subtreeParaIds(node: OoxmlNode): readonly string[] {
  if (node.kind === 'textValue') return EMPTY_PARA_IDS;
  const cached = subtreeParaIdsCache.get(node);
  if (cached) return cached;
  let found: string[] | null = null;
  const value = paraIdOf(node);
  if (value !== null && isValidParaId(value)) (found ??= []).push(value.toUpperCase());
  // Most paragraphs hold no other w14:paraId, so their own needs neither a walk nor an entry.
  if (knownToOmit(node, PARAGRAPH_ID)) return found ?? EMPTY_PARA_IDS;
  for (const child of node.children) {
    const ids = subtreeParaIds(child);
    if (ids.length === 0) continue;
    found ??= [];
    for (const id of ids) found.push(id);
  }
  const result: readonly string[] = found ?? EMPTY_PARA_IDS;
  // A run answers from its few children again: an entry per run is most of the memo.
  if (node.kind !== 'run' && keepsSubtreeMemo(node))
    subtreeParaIdsCache.set(node, result, result.length);
  return result;
}

/** An update that reads more nodes than this costs as much as a walk of the changed blocks. */
const MAX_UPDATE_NODES = 512;

/**
 * The ids of `after` from the ids of `before`, another root of the same part, or of the
 * same part in another document: the roots pair by node id. Null when the
 * two differ in too many nodes, or when an id that went can belong to another element too.
 *
 * An edit shares every node that it did not rebuild, so the two roots differ only between the
 * common first and last children of each rebuilt element. The full walk visits each block of the
 * story instead, and a list or a chapter has thousands.
 */
function updatedParaIds(
  before: OoxmlElement,
  known: PartParaIds,
  after: OoxmlElement
): PartParaIds | null {
  const gone: string[] = [];
  const added: string[] = [];
  const pairs: [OoxmlNode, OoxmlNode][] = [[before, after]];
  let left = MAX_UPDATE_NODES;
  for (let pair = pairs.pop(); pair; pair = pairs.pop()) {
    const [old, next] = pair;
    if (old === next) continue;
    if (--left < 0) return null;
    const oldChildren = old.kind === 'textValue' ? [] : old.children;
    const nextChildren = next.kind === 'textValue' ? [] : next.children;
    const oldId = paraIdOf(old);
    const nextId = paraIdOf(next);
    if (oldId !== nextId) {
      if (oldId !== null && isValidParaId(oldId)) gone.push(oldId.toUpperCase());
      if (nextId !== null && isValidParaId(nextId)) added.push(nextId.toUpperCase());
    }
    let start = 0;
    let oldEnd = oldChildren.length;
    let nextEnd = nextChildren.length;
    const shared = Math.min(oldEnd, nextEnd);
    while (start < shared && oldChildren[start] === nextChildren[start]) start += 1;
    while (
      oldEnd > start &&
      nextEnd > start &&
      oldChildren[oldEnd - 1] === nextChildren[nextEnd - 1]
    ) {
      oldEnd -= 1;
      nextEnd -= 1;
    }
    left -= oldEnd - start + (nextEnd - start);
    if (left < 0) return null;
    if (oldEnd === nextEnd) {
      for (let index = start; index < nextEnd; index += 1)
        pairs.push([oldChildren[index]!, nextChildren[index]!]);
      continue;
    }
    for (let index = start; index < oldEnd; index += 1)
      for (const id of subtreeParaIds(oldChildren[index]!)) gone.push(id);
    for (let index = start; index < nextEnd; index += 1)
      for (const id of subtreeParaIds(nextChildren[index]!)) added.push(id);
  }
  if (gone.length === 0 && added.length === 0) return known;
  if (gone.length > 0 && !known.unique) return null;
  const ids = new Set(known.ids);
  for (const id of gone) ids.delete(id);
  const size = ids.size + added.length;
  for (const id of added) ids.add(id);
  return { ids, unique: known.unique && ids.size === size };
}

/** Every valid `w14:paraId` in the tree, uppercased. Memoized per root object. */
export function usedParaIds(root: OoxmlElement): ReadonlySet<string> {
  const cached = usedParaIdCache.get(root);
  if (cached) return cached.ids;
  const recent = usedParaIdCache.latest((other) => (other as OoxmlElement).id === root.id);
  let known = recent ? updatedParaIds(recent.root as OoxmlElement, recent.value, root) : null;
  if (!known) {
    const found = subtreeParaIds(root);
    const ids = new Set(found);
    known = { ids, unique: ids.size === found.length };
  }
  usedParaIdCache.set(root, known);
  return known.ids;
}

// Only the next split needs this membership test. Keep one private set,
// never a set returned by usedParaIds: callers can still read the old
// root, in its original document order, after a split or undo.
let splitIds = new WeakMap<OoxmlElement, Set<string>>();

export function mintSplitParaId(seed: string, root: OoxmlElement): string {
  return mintParaId(seed, splitIds.get(root) ?? usedParaIds(root));
}

/** Splitting w:p (CT_P, ECMA-376 Part 1 §17.3.1.22) adds only the
 * tail's w14:paraId (MS-DOCX §2.6.2.3) when all three paragraphs
 * carry their own id and no descendant has another valid id. */
export function carrySplitParaIds(
  before: OoxmlElement,
  after: OoxmlElement,
  original: OoxmlElement,
  head: OoxmlElement,
  tail: OoxmlElement
): void {
  const headId = paraIdOf(head);
  const tailId = paraIdOf(tail);
  if (
    !headId ||
    !isValidParaId(headId) ||
    headId !== paraIdOf(original) ||
    !tailId ||
    !isValidParaId(tailId) ||
    subtreeParaIds(original).length !== 1 ||
    subtreeParaIds(head).length !== 1 ||
    subtreeParaIds(tail).length !== 1
  )
    return;
  const ids = splitIds.get(before) ?? new Set(usedParaIds(before));
  // Transfer exclusive ownership before extending the set. A different
  // branch, document, or edit falls back to the full root lookup.
  splitIds = new WeakMap([[after, ids]]);
  ids.add(tailId.toUpperCase());
}

/**
 * The paraIds that the thread entries (`w15:commentEx`) of a `w15:commentsEx` root name, as
 * `w15:paraId` or `w15:paraIdParent`, uppercased. `w15:commentEx` is an extension that
 * ECMA-376 does not define. An entry can name a paraId that no paragraph holds: a reply to a
 * comment that a collaborator removed, or an entry that a collaboration room hides. A comment
 * minted with that paraId would take over the entry, or join a thread it does not belong to.
 */
export function threadEntryParaIds(root: OoxmlElement): ReadonlySet<string> {
  const used = new Set<string>();
  if (root.namespaceUri !== W15_NAMESPACE_URI || root.localName !== 'commentsEx') return used;
  for (const entry of root.children) {
    if (entry.kind === 'textValue' || entry.localName !== 'commentEx') continue;
    for (const attribute of entry.attributes) {
      if (attribute.namespaceUri !== W15_NAMESPACE_URI) continue;
      if (attribute.localName !== 'paraId' && attribute.localName !== 'paraIdParent') continue;
      if (isValidParaId(attribute.value)) used.add(attribute.value.toUpperCase());
    }
  }
  return used;
}

/**
 * The non-empty prefix the part ROOT binds to the w14 namespace, or null.
 *
 * Minted attributes require an in-scope binding (the invariant validator reports
 * `invalid-qname` otherwise, and the serializer would allocate an `nsN` alias).
 * Only the root binding counts: a binding authored on some descendant does not
 * cover paragraphs elsewhere in the tree.
 */
export function w14RootPrefix(root: OoxmlElement): string | null {
  for (const binding of root.namespaceBindings) {
    if (binding.namespaceUri === W14_NAMESPACE_URI && binding.prefix !== '') return binding.prefix;
  }
  return null;
}

/**
 * A root-declared w14 prefix that still resolves to the w14 URI at `node`.
 *
 * A hostile descendant can rebind the same prefix (`xmlns:w14="urn:evil"`), so each
 * root alias is checked against the node's ancestor chain and the first unshadowed one wins.
 */
export function w14PrefixInScopeAt(part: OoxmlPart, node: OoxmlElement): string | null {
  const rootBindings = part.root.namespaceBindings.filter(
    (binding) => binding.namespaceUri === W14_NAMESPACE_URI && binding.prefix !== ''
  );
  if (rootBindings.length === 0) return null;
  const chain: OoxmlElement[] = [];
  let current: OoxmlElement | null = node;
  while (current && current.id !== part.root.id) {
    chain.push(current);
    current = parentNodeOf(part, current.id);
  }
  for (const binding of rootBindings) {
    const shadowed = chain.some((ancestor) =>
      ancestor.namespaceBindings.some(
        (candidate) =>
          candidate.prefix === binding.prefix && candidate.namespaceUri !== W14_NAMESPACE_URI
      )
    );
    if (!shadowed) return binding.prefix;
  }
  return null;
}

/** The minted `[w14:paraId, w14:textId]` pair. `textId` mirrors `paraId`: it has no uniqueness requirement, no consumer reads it, and one allocator is simpler than two — but files carry both, so we write both. */
export function mintedParagraphIdentityAttributes(
  prefix: string,
  value: string
): readonly OoxmlAttribute[] {
  return Object.freeze([
    Object.freeze({
      kind: 'genericExtension',
      namespaceUri: W14_NAMESPACE_URI,
      localName: 'paraId',
      prefix,
      value,
    } as const),
    Object.freeze({
      kind: 'genericExtension',
      namespaceUri: W14_NAMESPACE_URI,
      localName: 'textId',
      prefix,
      value,
    } as const),
  ]);
}

/**
 * Fresh `w14:paraId`/`w14:textId` on every cloned paragraph, deterministic per seat.
 *
 * `hostPrefix` is the w14 prefix in scope where the clones land, or null when the host part
 * carries no paragraph identity. With a prefix, EVERY paragraph gets an identity, whether
 * or not its source had one: the body's identity invariant (every paragraph addressable by
 * `paraId`) is established at load, and content from outside the document must not punch
 * holes in it. Projected HTML and hand-built fragments carry no ids at all, so minting only
 * over an existing id left every pasted paragraph after the first unaddressable.
 */
export function withFreshParaIds(
  node: OoxmlNode,
  used: Set<string>,
  seedBase: string,
  counter: { value: number },
  hostPrefix: string | null,
  hostPrefixShadowed = false
): OoxmlNode {
  if (node.kind === 'textValue') return node;
  const element: OoxmlElement = node;
  // A fragment element can rebind the host's prefix to another namespace. Inside it the
  // host prefix no longer names w14, so minting under it would write a foreign attribute.
  const shadowed =
    hostPrefixShadowed ||
    (hostPrefix !== null &&
      element.namespaceBindings.some(
        (binding) => binding.prefix === hostPrefix && binding.namespaceUri !== W14_NAMESPACE_URI
      ));
  let attributes = element.attributes;
  if (element.localName === 'p' && element.namespaceUri === WML_NAMESPACE_URI) {
    const identity = element.attributes.find(
      (attribute) =>
        attribute.namespaceUri === W14_NAMESPACE_URI && attribute.localName === 'paraId'
    );
    // Re-mint whenever a `w14:paraId` is present, valid or not: a crafted fragment can
    // carry a syntactically INVALID id shared across paragraphs, which would plant
    // duplicate identities in the host. A fresh valid id replaces it either way.
    const prefix =
      hostPrefix !== null && !shadowed ? hostPrefix : identity ? (identity.prefix ?? 'w14') : null;
    if (prefix !== null) {
      const minted = mintParaId(`${seedBase}:${counter.value}`, used);
      counter.value += 1;
      used.add(minted);
      const kept = element.attributes.filter(
        (attribute) =>
          !(
            attribute.namespaceUri === W14_NAMESPACE_URI &&
            (attribute.localName === 'paraId' || attribute.localName === 'textId')
          )
      );
      attributes = [
        ...kept,
        ...mintedParagraphIdentityAttributes(prefix, minted),
      ] as typeof element.attributes;
    }
  }
  const children = element.children.map((child) =>
    withFreshParaIds(child, used, seedBase, counter, hostPrefix, shadowed)
  );
  const childrenChanged = children.some((child, index) => child !== element.children[index]);
  if (attributes === element.attributes && !childrenChanged) return node;
  return { ...element, attributes, children } as OoxmlNode;
}

function isWmlParagraphElement(node: OoxmlNode): node is OoxmlElement {
  return (
    node.kind !== 'textValue' && node.namespaceUri === WML_NAMESPACE_URI && node.localName === 'p'
  );
}

function isIdentityAttribute(attribute: OoxmlAttribute): boolean {
  return (
    attribute.namespaceUri === W14_NAMESPACE_URI &&
    (attribute.localName === 'paraId' || attribute.localName === 'textId')
  );
}

/** Every prefix that ANY binding in the tree ties to a URI other than w14 — a prefix in this set can be shadowed at some paragraph's depth (`xmlns:w14="urn:evil"` mid-tree) and is unusable for minting. */
export function conflictingW14Prefixes(root: OoxmlElement): ReadonlySet<string> {
  return scanParagraphIdentity(root);
}

/**
 * Visit every element, including generic wrappers. A nested w:p (CT_P,
 * ECMA-376 Part 1 §17.3.1.22) contributes an identity even in a text box.
 * Collect the namespace conflicts in the same document-order walk.
 */
function scanParagraphIdentity(
  root: OoxmlElement,
  visitParagraph?: (paragraph: OoxmlElement) => void
): ReadonlySet<string> {
  const conflicting = new Set<string>();
  const visit = (node: OoxmlNode): void => {
    if (node.kind === 'textValue') return;
    if (visitParagraph && isWmlParagraphElement(node)) visitParagraph(node);
    for (const binding of node.namespaceBindings) {
      if (binding.namespaceUri !== W14_NAMESPACE_URI) conflicting.add(binding.prefix);
    }
    for (const child of node.children) visit(child);
  };
  visit(root);
  return conflicting;
}

/** A prefix for the w14 URI outside the conflicting set — usable at EVERY depth. */
export function chooseW14Prefix(conflicting: ReadonlySet<string>): string {
  if (!conflicting.has('w14')) return 'w14';
  for (let suffix = 97; suffix <= 122; suffix += 1) {
    const candidate = `w14${String.fromCharCode(suffix)}`;
    if (!conflicting.has(candidate)) return candidate;
  }
  for (let counter = 2; ; counter += 1) {
    const candidate = `w14x${counter}`;
    if (!conflicting.has(candidate)) return candidate;
  }
}

function freezeElement(element: OoxmlElement): OoxmlElement {
  Object.freeze(element.attributes);
  Object.freeze(element.namespaceBindings);
  Object.freeze(element.children);
  return Object.freeze(element);
}

/**
 * Load-time paragraph-identity normalization for a session's main part.
 *
 * Keeps every valid, first-seen paraId verbatim; mints (deterministically, seeded
 * by the paragraph's structural node id) for paragraphs whose id is missing,
 * malformed, zero, out of range, or a duplicate. Adds the root `xmlns` binding
 * the minted attributes need. Returns the INPUT PART REFERENCE when there is
 * nothing to do — a document saved with valid ids re-serializes byte-identical.
 *
 * Attribute-only rebuilds move no child, so every node keeps its structural-path
 * id; the copy respreads only the ancestors of changed paragraphs.
 *
 * Fail-open: if the rebuilt part does not validate (a bug, or a pathology the
 * prefix choice could not defuse), the original part is returned — a document
 * must never become unopenable over an identity enhancement.
 */
export function normalizeParagraphIdentity(part: OoxmlPart): OoxmlPart {
  const known = normalizedParts.get(part);
  if (known) {
    // The input can reserve node ids after its first normalization. A
    // previous result can have its own reservations. Rebuild when their
    // allocation histories diverge so neither history overwrites the other.
    const inputState = mintStates.get(part.root);
    if (!inputState || inputState === mintStates.get(known.root)) return known;
  }
  const normalized = normalizeUncached(part);
  // Reuse needs an input that cannot change to its last node. A frozen part over a reader
  // tree is such an input, and so is its result. A shallow freeze is not enough: a frozen
  // root can still hold a mutable descendant, so a part from any other source is never kept.
  if (Object.isFrozen(part) && isReaderTree(part.root)) {
    normalizedParts.set(part, normalized);
    if (normalized !== part) normalizedParts.set(normalized, normalized);
  }
  return normalized;
}

/**
 * The result of `normalizeParagraphIdentity` for each frozen reader part and each result.
 *
 * Opening can normalize one part more than once: a collaboration bootstrap normalizes every
 * story part and then the main part again, and a reader view can normalize the part that the
 * session normalized. The result depends only on the immutable part, so a second call reuses
 * it instead of walking the whole part again. A result is its own normalization: every
 * paragraph in it has a unique valid id, and its root binds w14.
 *
 * Weak keys keep no part alive. An entry keeps the result alive while its input lives. The
 * result shares every unchanged subtree with the input, so the extra memory is at most the
 * rebuilt spine: the changed paragraphs and their ancestors, without their other children.
 */
const normalizedParts = new WeakMap<OoxmlPart, OoxmlPart>();

function normalizeUncached(part: OoxmlPart): OoxmlPart {
  // Collision universe: PARAGRAPH ids only — MS-DOCX scopes uniqueness to paragraphs,
  // so a paraId planted on some other element (attacker noise) neither blocks a mint
  // nor gets deduplicated. The split path's `usedParaIds` walks the whole tree and is
  // therefore strictly wider; both guarantee paragraph-level uniqueness.
  const seen = new Set<string>();
  const toMint: OoxmlElement[] = [];
  let keptAny = false;
  const foreign = readForeignPrefixes(part.root);
  const conflicting = new Set(foreign);
  // Every element on the path from the root to a paragraph in `toMint`, that paragraph
  // included. The rebuild descends only into these, so it visits the changed spine and
  // not the whole part a second time.
  const spine = new Set<OoxmlNode>();
  const path: OoxmlElement[] = [];
  // The ids on other elements, such as w:tr (CT_Row, ECMA-376 Part 1 §17.4.78), for the set that
  // the first split mints against (`usedParaIds`). Null when this scan can miss one.
  let others: string[] | null = part.root.kind === 'document' ? [] : null;
  // The same document-order walk as `scanParagraphIdentity`, inlined for opening: it
  // visits every element once, reads each paragraph's attributes once, and skips text
  // values without a call. Generated documents reach hundreds of thousands of elements, and
  // the XML reader knows which blocks hold no paragraph and which prefixes the part binds.
  const visit = (node: OoxmlElement): void => {
    path.push(node);
    const bindings = node.namespaceBindings;
    for (let index = 0; index < bindings.length; index += 1) {
      const binding = bindings[index]!;
      if (binding.namespaceUri !== W14_NAMESPACE_URI) conflicting.add(binding.prefix);
    }
    if (node.localName === 'p' && node.namespaceUri === WML_NAMESPACE_URI) {
      const value = paraIdOf(node);
      const canonical = value !== null && isValidParaId(value) ? value.toUpperCase() : null;
      if (canonical !== null && !seen.has(canonical)) {
        seen.add(canonical);
        keptAny = true;
      } else {
        toMint.push(node);
        // Mark up to the first ancestor that an earlier paragraph already marked.
        for (let index = path.length - 1; index >= 0 && !spine.has(path[index]!); index -= 1)
          spine.add(path[index]!);
      }
    } else if (others && node.attributes.length > 0) {
      const value = paraIdOf(node);
      if (value !== null && isValidParaId(value)) others.push(value.toUpperCase());
    }
    if (foreign && knownToOmit(node, NESTED_PARAGRAPH)) {
      if (others && !knownToOmit(node, PARAGRAPH_ID)) others = null;
      path.pop();
      return;
    }
    const children = node.children;
    for (let index = 0; index < children.length; index += 1) {
      const child = children[index]!;
      if (child.kind !== 'textValue') visit(child);
    }
    path.pop();
  };
  visit(part.root);

  const rootPrefix = w14RootPrefix(part.root);
  // Preserve the bytes of fully identified parts, even under local prefix overrides.
  if (toMint.length === 0 && !(keptAny && rootPrefix === null)) {
    rememberUsedParaIds(part.root, seen, others);
    return part;
  }

  // A root prefix that some descendant rebinds to another URI is unusable: minting
  // under it fails validation for every paragraph inside the shadow, and the fail-open
  // below would then strip identity from the WHOLE document. Mint under a fresh alias
  // (outside the conflicting set → valid at every depth) instead.
  const prefix =
    rootPrefix !== null && !conflicting.has(rootPrefix) ? rootPrefix : chooseW14Prefix(conflicting);
  const needsRootBinding = !part.root.namespaceBindings.some(
    (binding) => binding.prefix === prefix && binding.namespaceUri === W14_NAMESPACE_URI
  );
  // Rebuild in the same order as the scan. Only the next missing paragraph
  // can need an id here. Its descendants follow it even in a nested story.
  // A node off the spine holds no paragraph to mint, so it is returned as it is.
  let nextMint = 0;
  const rebuild = (node: OoxmlNode): OoxmlNode => {
    if (node.kind === 'textValue' || nextMint === toMint.length || !spine.has(node)) return node;
    let attributes: readonly OoxmlAttribute[] | undefined;
    if (node === toMint[nextMint]) {
      nextMint++;
      const minted = mintParaId(node.id, seen);
      seen.add(minted);
      attributes = [
        ...mintedParagraphIdentityAttributes(prefix, minted),
        ...node.attributes.filter((attribute) => !isIdentityAttribute(attribute)),
      ];
    }
    let children: OoxmlNode[] | null = null;
    for (let index = 0; index < node.children.length && nextMint < toMint.length; index++) {
      const child = node.children[index]!;
      const next = rebuild(child);
      if (next !== child) {
        children ??= node.children.slice();
        children[index] = next;
      }
    }
    if (!attributes && !children) return node;
    const rebuilt = freezeElement({
      ...node,
      ...(children ? { children } : {}),
      ...(attributes ? { attributes } : {}),
    } as OoxmlElement);
    carryBlockFacts(node, rebuilt, children ? PARAGRAPH_ID : 0);
    return rebuilt;
  };

  let root = rebuild(part.root) as OoxmlElement;
  // The part the validation compares against. Without a new root binding it is the input.
  let baseline: OoxmlPart = part;
  if (needsRootBinding) {
    const bindings = Object.freeze([
      ...root.namespaceBindings,
      Object.freeze({ prefix, namespaceUri: W14_NAMESPACE_URI }),
    ]);
    // `mc:Ignorable` tells strict consumers the prefix is skippable. Append the
    // token only when the attribute already exists without it — creating one
    // would drag in an `mc` binding for a purely cosmetic gain.
    const ignorable = root.attributes.find(
      (attribute) =>
        attribute.namespaceUri === MC_NAMESPACE_URI && attribute.localName === 'Ignorable'
    );
    let attributes: readonly OoxmlAttribute[] = root.attributes;
    if (ignorable && !ignorable.value.trim().split(/\s+/).includes(prefix)) {
      attributes = root.attributes.map((attribute) =>
        attribute === ignorable
          ? (Object.freeze({
              ...attribute,
              value: [ignorable.value.trim(), prefix].filter(Boolean).join(' '),
            }) as OoxmlAttribute)
          : attribute
      );
    }
    const unbound = root;
    root = freezeElement({ ...root, namespaceBindings: bindings, attributes } as OoxmlElement);
    carryBlockFacts(unbound, root);
    // The input root with only the new binding: same children, same attributes, and the
    // very binding array of the result, so the delta walk below can prune under it.
    baseline = Object.freeze({
      ...part,
      root: freezeElement({ ...part.root, namespaceBindings: bindings } as OoxmlElement),
    });
  }

  // A rebuilt root outside the edit primitives carries its index — a no-op at document
  // open (no index exists yet), load-bearing when a story replacement normalizes mid-life.
  carryReadFacts(part.root, root);
  carryIndexToRebuiltRoot(part.root, root);
  // Frozen like every part the edit primitives publish — layout memos key on part identity,
  // and the freeze discipline is what makes that identity trustworthy.
  const normalized: OoxmlPart = Object.freeze({ ...part, root });
  if (!validNormalization(part, baseline, normalized)) return part;
  rememberUsedParaIds(root, seen, others);
  return normalized;
}

/**
 * Keep the ids that the identity scan of an opened main story met, so that {@link usedParaIds}
 * does not walk the same story again. Only the main story: each header and note part is scanned
 * too, and the cache holds few roots. `paragraphs` becomes the kept set.
 */
function rememberUsedParaIds(
  root: OoxmlElement,
  paragraphs: Set<string>,
  others: readonly string[] | null
): void {
  if (!others) return;
  const size = paragraphs.size + others.length;
  for (const id of others) paragraphs.add(id);
  usedParaIdCache.set(root, { ids: paragraphs, unique: paragraphs.size === size });
}

/**
 * Whether the normalized part validates, without a second walk of a parsed document.
 *
 * A part that an XML reader built and nothing edited (`hasParsedPaths`) is a validated
 * baseline: the store publishes it as its first revision and validates each later edit as a
 * delta against it (`commitInvariantRefusal`). Normalization changes only attributes of w:p
 * (CT_P, ECMA-376 Part 1 §17.3.1.22), the root attributes, and the root bindings. It moves
 * and renames no node, so the delta check visits only the root and the rebuilt spine.
 *
 * The baseline is the input root with the new binding. It stays valid: the minted prefix is
 * outside every binding in the tree that names another URI (`chooseW14Prefix`). So at each
 * node the prefix either resolved to nothing before, or a nearer binding still resolves it
 * to w14. Each rule the validator
 * applies to a prefix (element, attribute, and QName values such as `mc:Ignorable`) asks
 * only that the prefix resolve to the expected URI, so an extra binding breaks none of them.
 *
 * Any other part (a story replacement, a copied root) gets the full walk, as before.
 */
function validNormalization(input: OoxmlPart, baseline: OoxmlPart, normalized: OoxmlPart): boolean {
  if (!hasParsedPaths(input.root)) return validateOoxmlPart(normalized).ok;
  return validateOoxmlPartDelta(baseline, normalized).ok;
}
