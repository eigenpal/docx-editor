// Evidence that the headers, footers and notes of an active Find answer stay the same after
// a text edit of one body paragraph, checked without a walk of the body or of the notes.
//
// ECMA-376 Part 1: w:body (CT_Body, §17.2.2) is in the main document part. Each w:hdr and
// w:ftr (CT_HdrFtr, §17.10.4, §17.10.3) is a separate part that a w:headerReference or
// w:footerReference (CT_HdrFtrRef, §17.10.5, §17.10.2) in a w:sectPr (CT_SectPr, §17.6.17,
// §17.6.18) names by relationship. Each w:footnote and w:endnote (CT_FtnEdn, §17.11.10,
// §17.11.2) is in the notes part (CT_Footnotes, §17.11.15; CT_Endnotes, §17.11.8), and the
// search reads a note only if the body holds a w:footnoteReference or w:endnoteReference
// (CT_FtnEdnRef, §17.11.14, §17.11.7) to it.
//
// The reference scan walks w:body down to each w:p (CT_P, §17.3.1.22), through w:tbl
// (CT_Tbl, §17.4.37), w:tc (CT_Tc, §17.4.65) and w:sdt (CT_SdtBlock, §17.5.2.29), and gives
// each reference the ID of that paragraph. It does not walk into a paragraph: a w:drawing
// (CT_Drawing, §17.3.3.9) with a w:txbxContent (CT_TxbxContent, §20.4.2.38) is one atom of
// it. Call that paragraph the scanned paragraph: the outermost paragraph that holds a node.
//
// So the stories after the body stay the same if:
// - the change edits only the text of one w:p of w:body, from the revision of the evidence,
//   and in the same package that the edit published;
// - each notes part is the same immutable part, found by relationship;
// - the scanned paragraph of the edited paragraph had no reference in the scan before the
//   edit, and holds no reference at any depth after it;
// - the painted header and footer stories are the same parts and roots, in the same order.
//
// Their saved text is in their own parts, so a body edit cannot change their matches. Any
// other case refuses, and the caller collects the stories again.
import {
  collectNoteReferences,
  type OoxmlNode,
  type OoxmlPackage,
  type OoxmlPart,
  type TreeModelChange,
} from '@docx-editor.dev/core/store';
import type { HeaderFooterSectionResolution } from '../store/package/hf-references.ts';
import { MAX_NOTE_REFERENCE_SCAN, resolveNotesPart } from '../store/package/note-references.ts';
import { cachedUniqueNode, parentNodeOf } from '../store/package/ooxml-edit.ts';
import { noteReferenceKindOf } from '../store/package/note-nodes.ts';
import { DESCENDANT_ID, paragraphContentFlags } from '../store/package/paragraph-content-flags.ts';
import { MAX_XML_DEPTH } from '../store/package/xml-reader.ts';
import { keepsBodyOrder } from './body-search-order.ts';
import {
  furnitureSearchStories,
  type DocumentSearchResult,
  type DocumentSearchSources,
} from './document-search.ts';
import type { SearchStory } from './document-search-frames.ts';
import type { BodySearch } from './incremental-search.ts';

type Body = Exclude<OoxmlNode, { kind: 'textValue' }>;

/** The answer of one query in the stories after the body, and the evidence it holds on. */
export interface SecondarySearch {
  readonly key: string;
  readonly stories: readonly SearchStory[];
  readonly result: DocumentSearchResult;
  /** The package revision where the evidence holds, or undefined without evidence. */
  readonly revision?: number;
  /** The number of header and footer stories at the start of `stories`. */
  readonly furniture: number;
  readonly footnotes: OoxmlPart | null;
  readonly endnotes: OoxmlPart | null;
  /**
   * The scanned paragraphs that hold a note reference, or null when the scan cannot prove it.
   * A scanned paragraph is a direct w:body child or a paragraph in a cell or a block control.
   */
  readonly references: ReadonlySet<string> | null;
}

const referenceSets = new WeakMap<object, ReadonlySet<string> | null>();

/** The secondary answer with evidence for `revision`, from the sources of a complete search. */
export function secondaryWithEvidence(
  key: string,
  stories: readonly SearchStory[],
  result: DocumentSearchResult,
  part: OoxmlPart,
  sources: DocumentSearchSources,
  revision: number
): SecondarySearch {
  let furniture = 0;
  while (stories[furniture]?.scope?.kind === 'headerFooter') furniture++;
  const { footnotes, endnotes } = sources;
  let references: ReadonlySet<string> | null = null;
  if (footnotes || endnotes) {
    // The complete search read these hits just before, so this is its memoized answer.
    const hits = collectNoteReferences(part);
    const known = referenceSets.get(hits);
    if (known !== undefined) references = known;
    else {
      // A scan that reaches its hit cap can omit a reference: no evidence.
      references =
        hits.length >= MAX_NOTE_REFERENCE_SCAN ? null : new Set(hits.map((hit) => hit.paragraphId));
      referenceSets.set(hits, references);
    }
  } else references = new Set();
  return { key, stories, result, revision, furniture, footnotes, endnotes, references };
}

/**
 * `secondary` when its stories still hold at `revision` after `change`, else undefined.
 * Reads one edited paragraph, its ancestors in the existing node index of `part`, the notes
 * relationships and the header and footer slots.
 */
export function reusableSecondary(
  secondary: SecondarySearch | undefined,
  latest: BodySearch | undefined,
  change: TreeModelChange | null,
  key: string,
  revision: number,
  part: OoxmlPart,
  body: Body,
  pkg: OoxmlPackage,
  sections: () => readonly HeaderFooterSectionResolution[]
): SecondarySearch | undefined {
  if (
    !secondary ||
    !latest ||
    !change ||
    secondary.key !== key ||
    latest.key !== key ||
    secondary.revision !== latest.revision ||
    !keepsBodyOrder(latest, change, revision, body)
  )
    return;
  if (
    resolveNotesPart(pkg, 'footnote') !== secondary.footnotes ||
    resolveNotesPart(pkg, 'endnote') !== secondary.endnotes
  )
    return;
  if (secondary.footnotes || secondary.endnotes) {
    if (!secondary.references) return;
    const id = change.dirty[0]!;
    const at = latest.slots.get(id);
    // A direct w:body paragraph is its own scanned paragraph. Find any other by its ancestors.
    let scanned: OoxmlNode | undefined;
    if (at === undefined || at >= latest.direct) scanned = scannedParagraph(part, body, id);
    else {
      const node = body.children[at];
      if (node?.kind === 'paragraph' && node.id === id) scanned = node;
    }
    // A text edit keeps the IDs of the edited paragraph and of its ancestors.
    if (
      scanned?.kind !== 'paragraph' ||
      secondary.references.has(scanned.id) ||
      holdsNoteReference(scanned)
    )
      return;
  }
  const furniture = furnitureSearchStories(sections());
  if (furniture.length !== secondary.furniture) return;
  for (let index = 0; index < furniture.length; index++) {
    const left = furniture[index]!;
    const right = secondary.stories[index]!;
    if (
      left.part !== right.part ||
      left.root !== right.root ||
      left.scope?.kind !== 'headerFooter' ||
      right.scope?.kind !== 'headerFooter' ||
      left.scope.rId !== right.scope.rId
    )
      return;
  }
  return secondary;
}

/**
 * The scanned paragraph of the paragraph `id` in `body`: its outermost w:p ancestor, or
 * itself. Reads the existing node index of `part` and never builds one. Undefined without an
 * index, for an ID outside `body`, or past the depth limit. The current root owns
 * the unique index. Its parent links avoid a search of each ancestor's children.
 */
function scannedParagraph(part: OoxmlPart, body: Body, id: string): OoxmlNode | undefined {
  const node = cachedUniqueNode(part.root, id);
  if (node?.kind !== 'paragraph') return;
  let scanned: OoxmlNode = node;
  let current: OoxmlNode = node;
  for (let depth = 0; current !== body; depth++) {
    // The index is unique, so this lookup reads it and builds nothing.
    if (depth >= MAX_XML_DEPTH) return;
    const parent: Body | null = parentNodeOf(part, current.id);
    if (!parent) return;
    if (parent.kind === 'paragraph') scanned = parent;
    current = parent;
  }
  return scanned;
}

const referenceHolders = new WeakMap<OoxmlNode, boolean>();
const MAX_VISITS = 4096;

/**
 * Whether one immutable paragraph holds a w:footnoteReference or w:endnoteReference
 * (CT_FtnEdnRef, §17.11.14, §17.11.7). Its required w:id makes the content flags a
 * negative test. A large or deep paragraph answers true.
 */
export function holdsNoteReference(paragraph: OoxmlNode): boolean {
  if (!(paragraphContentFlags(paragraph) & DESCENDANT_ID)) return false;
  const known = referenceHolders.get(paragraph);
  if (known !== undefined) return known;
  let left = MAX_VISITS;
  const stack: [OoxmlNode, number][] = [[paragraph, 0]];
  let found = false;
  while (stack.length) {
    const [node, depth] = stack.pop()!;
    if (--left < 0 || depth > MAX_XML_DEPTH || noteReferenceKindOf(node)) {
      found = true;
      break;
    }
    if (node.kind === 'textValue') continue;
    // Include queued siblings in the budget before allocating entries for children.
    if (node.children.length > left - stack.length) {
      found = true;
      break;
    }
    for (const child of node.children) stack.push([child, depth + 1]);
  }
  referenceHolders.set(paragraph, found);
  return found;
}
