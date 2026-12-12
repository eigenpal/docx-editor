// The paragraph scope of a tracked swap dry run (issue 2249).
//
// A tracked swap deletes one run and inserts its copy in the same paragraph (`w:del` and
// `w:ins`, ECMA-376 Part 1, 17.13.5.14 and 17.13.5.18). Every check of those two ops reads the
// paragraph and its ancestors: the containers (`w:hyperlink`, 17.16.22; `w:sdt`, 17.5.2.29 to
// 17.5.2.32, with its `w:sdtPr`), a table cell, field results, and locks. None
// reads a sibling paragraph. So the dry run runs on a SCOPED part: the ancestors of the paragraph, each with its property
// children and the one child on the path, and the paragraph itself. Its cost is the paragraph
// and the depth, not the part.
//
// The scoped answer is cached per paragraph node. Nodes are immutable, so the same paragraph
// object with the same ancestor properties gives the same answer. An edit elsewhere keeps the
// paragraph object, so a listing after an edit runs dry runs only for changed paragraphs.

import { parentNodeOf } from '../package/ooxml-edit.ts';
import type { OoxmlAttribute, OoxmlElement, OoxmlNode, OoxmlPart } from '../package/ooxml-tree.ts';

/** An off-path child that the swap checks can read: a property element of an ancestor. */
function isPropertyChild(node: OoxmlNode): boolean {
  if (node.kind === 'textValue') return false;
  if (node.kind.endsWith('Properties')) return true;
  return node.kind === 'generic' && /(?:Pr|PrEx|PrChange)$|^tblGrid$/u.test(node.localName);
}

/** The ancestors of `paragraphId` in `part`, from the root down, or null past `maxDepth`. */
function ancestorsOf(part: OoxmlPart, paragraphId: string, maxDepth = 64): OoxmlElement[] | null {
  const path: OoxmlElement[] = [];
  for (let at = parentNodeOf(part, paragraphId); at; at = parentNodeOf(part, at.id)) {
    if (path.length >= maxDepth) return null;
    path.unshift(at);
  }
  return path;
}

const identities = new WeakMap<object, number>();
let nextIdentity = 0;
function identityOf(value: object): number {
  let id = identities.get(value);
  if (id === undefined) identities.set(value, (id = ++nextIdentity));
  return id;
}

/** A paragraph's scoped part and the signature of what its ancestors contribute. */
export interface SwapScope {
  readonly part: OoxmlPart;
  readonly paragraph: OoxmlElement;
  readonly signature: string;
}

/**
 * The scoped part of `paragraph` in `part`: each ancestor keeps its attributes, its property
 * children, and the child on the path. The signature names the identity of each ancestor's
 * attributes and kept children, so equal signatures mean equal ancestor facts.
 */
export function swapScopeOf(part: OoxmlPart, paragraph: OoxmlElement): SwapScope | null {
  const ancestors = ancestorsOf(part, paragraph.id);
  if (!ancestors) return null;
  const signature: string[] = [];
  // `original` is the node on the path in `part`; `scoped` is its copy in the scoped part.
  let original: OoxmlElement = paragraph;
  let scoped: OoxmlElement = paragraph;
  for (let index = ancestors.length - 1; index >= 0; index -= 1) {
    const ancestor = ancestors[index]!;
    const below = original;
    const kept = ancestor.children.filter((c) => c === below || isPropertyChild(c));
    signature.push(
      [
        ancestor.kind,
        ancestor.localName,
        identityOf(ancestor.attributes as readonly OoxmlAttribute[]),
        ...kept.map((c) => (c === below ? 'path' : identityOf(c))),
      ].join(':')
    );
    const copy = kept.map((c) => (c === below ? scoped : c));
    original = ancestor;
    scoped = { ...ancestor, children: copy } as OoxmlElement;
  }
  return { part: { ...part, root: scoped }, paragraph, signature: signature.join('/') };
}

/**
 * The most pictures and objects one paragraph may hold for a tracked swap. Each dry run reads
 * the whole paragraph, so this bounds the work of a listing to this count squared per paragraph.
 */
export const MAX_SWAP_PARAGRAPH_OBJECTS = 128;

/** The most node reads the dry runs of one paragraph may take: its objects times its nodes. */
export const MAX_SWAP_PARAGRAPH_WORK = 2_000_000;

const objectCounts = new WeakMap<OoxmlElement, boolean>();

/**
 * Whether `paragraph` holds more than {@link MAX_SWAP_PARAGRAPH_OBJECTS} drawings, objects
 * (`w:object`, `w:pict`), and run-level `mc:AlternateContent`. Bounded, cached per node.
 */
export function crowdedParagraph(paragraph: OoxmlElement): boolean {
  const known = objectCounts.get(paragraph);
  if (known !== undefined) return known;
  let count = 0;
  let nodes = 0;
  let budget = 200_000;
  const stack: OoxmlNode[] = [paragraph];
  while (stack.length > 0 && count <= MAX_SWAP_PARAGRAPH_OBJECTS && budget-- > 0) {
    const node = stack.pop()!;
    nodes += 1;
    if (node.kind === 'textValue') continue;
    if (node.kind === 'drawing' || OBJECT_NAMES.has(node.localName)) {
      count += 1;
      continue;
    }
    for (const child of node.children) stack.push(child);
  }
  // Each object's dry run reads the whole paragraph, so the work is objects times nodes.
  const crowded =
    count > MAX_SWAP_PARAGRAPH_OBJECTS || budget < 0 || count * nodes > MAX_SWAP_PARAGRAPH_WORK;
  objectCounts.set(paragraph, crowded);
  return crowded;
}

const OBJECT_NAMES = new Set(['object', 'pict', 'AlternateContent', 'drawing']);

/** Per paragraph: the answers for its last ancestor signature only, at most `MAX_ANSWERS`. */
const scopedAnswers = new WeakMap<
  OoxmlElement,
  { readonly signature: string; readonly answers: Map<string, string | null> }
>();
/** Two authors or field modes for every object a swap can take in one paragraph. */
const MAX_ANSWERS = 2 * MAX_SWAP_PARAGRAPH_OBJECTS;

/** The cached answer for `key` in `scope`, or `answer()` once, cached. */
export function cachedSwapAnswer(
  scope: SwapScope,
  key: string,
  answer: () => string | null
): string | null {
  let entry = scopedAnswers.get(scope.paragraph);
  if (!entry || entry.signature !== scope.signature) {
    entry = { signature: scope.signature, answers: new Map() };
    scopedAnswers.set(scope.paragraph, entry);
  }
  if (entry.answers.has(key)) return entry.answers.get(key)!;
  const result = answer();
  if (entry.answers.size >= MAX_ANSWERS) entry.answers.clear();
  entry.answers.set(key, result);
  return result;
}
