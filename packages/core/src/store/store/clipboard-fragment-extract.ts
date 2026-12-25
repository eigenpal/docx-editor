import { isClipboardDrawing, needsClipboardScan } from './clipboard-deferral-policy.ts';
import { bindAttributeValues } from './clipboard-fragment-namespaces.ts';
import { noteCopiedDeletions } from './clipboard-cut-deletions.ts';
import { addDiagramDrawingIds, travelPartsOf, type TravelPart } from './clipboard-travel-parts.ts';
import {
  copiedComments,
  isLeftBehindCommentMark,
  type CopiedComments,
} from './clipboard-fragment-comments.ts';
import {
  COMMENTS_EXTENDED_PART,
  COMMENTS_EXTENDED_REL,
  COMMENTS_EXTENDED_TYPE,
  COMMENTS_PART,
  COMMENTS_REL,
  COMMENTS_TYPE,
} from './comment-part-names.ts';
import { withoutDanglingReferences } from './clipboard-dangling-references.ts';
import { placeholderDrawing } from './clipboard-standalone-drawing.ts';
// Clipboard fragment extraction: a semantic range becomes a minimal, valid
// WordprocessingML package (rich-clipboard-fidelity tasks 1.2-1.6).
//
// The editing surface computes WHERE (the coverage description below) with the same
// predicate the range-deletion planner uses; this module computes WHAT travels. Only data
// crosses that lane boundary — the store never imports from the editor lane.
//
// The fragment is a real OPC zip readable by `readOoxmlPackage`, so the paste side reuses
// the bounded file-open trust boundary instead of growing a second parser.

import {
  WML_NAMESPACE_URI,
  type OoxmlElement,
  type OoxmlNode,
  type OoxmlPart,
} from '../package/ooxml-tree.ts';
import { parentNodeOf } from '../package/ooxml-edit.ts';
import type { OoxmlExternalTarget, OoxmlPackage } from '../package/ooxml-package.ts';
import { standardImageType, type ContentTypeIndex } from '../package/content-types.ts';
import { resolveContentTypeOf, relationshipsOf } from '../package/package-edit.ts';
import {
  partNameKey,
  resolveInternalTarget,
  validateExternalTarget,
} from '../package/opc-names.ts';
import type { RelationshipRecord } from '../package/relationships.ts';
import { escapeXmlAttribute } from '../package/sinks.ts';
import { resolveNotesPart } from '../package/note-references.ts';
import { serializeOoxmlPartSteps } from '../package/ooxml-serialize-steps.ts';
import { writeZipSteps, strToU8 } from '../package/zip.ts';
import { explicitDocDefaults } from '../package/application-doc-defaults.ts';
import { attributeValueOf } from './tree-op-nodes.ts';
import {
  DOCUMENT_CT,
  ENDNOTES_CT,
  ENDNOTES_REL,
  FOOTNOTES_CT,
  FOOTNOTES_REL,
  NUMBERING_CT,
  NUMBERING_REL,
  OFFICE_DOCUMENT_REL,
  RELS_CT,
  STYLES_CT,
  STYLES_REL,
  canonicalNoteId,
  collectNumIds,
  collectReferencesSteps,
  collectRelationshipIds,
  collectStyleIds,
  documentRootFor,
  freshRelationshipId,
  isNoteShaped,
  literalizeThemeReferences,
  mediaExtensionOf,
  noteDefinitionLookup,
  noteReferenceClosure,
  numberingClosure,
  relationshipXml,
  styleClosure,
  stylesIndexOf,
  syntheticPart,
  themeFontsOf,
  walkNodes,
} from './clipboard-fragment-closure.ts';
import { cellBlockTableSteps, partialTableBlocksSteps } from './clipboard-fragment-tables.ts';
import {
  balanceBookmarksSteps,
  balanceFieldsSteps,
  resolveEdgeInlineSdts,
  scanFragmentSteps,
} from './clipboard-fragment-balance.ts';
import { trimRangeEdgesSteps } from './clipboard-fragment-edges.ts';
import {
  completeClipboardSteps,
  rewriteBlocksSteps,
  rewriteNodesSteps,
  spendWalkBudget,
  walkNodesSteps,
  type NodeRewrite,
  type WalkBudget,
} from './clipboard-fragment-walk.ts';

const CT_XMLNS = 'http://schemas.openxmlformats.org/package/2006/content-types';

/** Hard bound on blocks a single fragment may carry; a select-all of a huge doc stays sane. */
const MAX_FRAGMENT_BLOCKS = 50_000;

/**
 * WHERE a copy reaches, computed by the editing surface against the published layout with
 * the same full-coverage predicate `planRangeDeletion` uses. Pure data: paragraph ids in
 * document order, edge offsets in the store's segment offset space, and the coverage sets.
 */
export interface FragmentCoverage {
  /** Story part the range lives in (`/word/document.xml` for the body). */
  readonly partName: string;
  /** Every paragraph the range touches, in document order, edges included. */
  readonly paragraphIds: readonly string[];
  /** Offset into the first paragraph where the range starts. */
  readonly startOffset: number;
  /** Offset into the last paragraph where the range ends. */
  readonly endOffset: number;
  /** Paragraphs the range covers mark-to-mark (the deletion planner's `covered`). */
  readonly coveredParagraphIds: readonly string[];
  /** Outermost tables and block SDTs whose every paragraph is covered. */
  readonly fullyCoveredBlockIds: readonly string[];
  /** True when the range reaches the last paragraph's far edge (its mark travels). */
  readonly lastMarkCovered: boolean;
  /**
   * A table cell rectangle: the fragment is one table of these cells (`w:tc` ids), with the
   * table, row, and cell properties. The offsets and the other ids then describe its paragraphs.
   */
  readonly cellBlock?: { readonly tableId: string; readonly cellIds: readonly string[] };
}

export type FragmentExtractRejection =
  | 'unknown-part'
  | 'empty-range'
  | 'trim-refused'
  | 'resource-limit'
  /** No longer returned: a copy keeps every object. Kept so that callers still compile. */
  | 'unsupported-content';

export type FragmentExtractResult =
  | {
      readonly ok: true;
      /** The fragment package zip, readable by `readOoxmlPackage`. */
      readonly bytes: Uint8Array;
      /** The same fragment as an already-assembled in-memory package, so the copy
       *  path renders interop HTML without re-inflating and re-parsing `bytes`. */
      readonly package: OoxmlPackage;
      /** Travels beside the zip (HTML attribute): whether the last paragraph mark is covered. */
      readonly lastMarkCovered: boolean;
      readonly blockCount: number;
      /** Total bytes of media carried, for the copy-side degrade tiers. */
      readonly mediaBytes: number;
    }
  | { readonly ok: false; readonly reason: FragmentExtractRejection };

function isElementNode(node: OoxmlNode): node is OoxmlElement {
  return node.kind !== 'textValue';
}

/** A `w:styles` root for a fragment whose source has no styles part. */
function emptyStylesRoot(): OoxmlElement {
  return {
    id: 'fragment#styles',
    kind: 'generic',
    namespaceUri: WML_NAMESPACE_URI,
    localName: 'styles',
    prefix: 'w',
    namespaceBindings: [{ prefix: 'w', namespaceUri: WML_NAMESPACE_URI }],
    attributes: [],
    children: [],
  } as unknown as OoxmlElement;
}

function withChildren(node: OoxmlElement, children: readonly OoxmlNode[]): OoxmlElement {
  return { ...node, children } as OoxmlElement;
}

// Deliberately NOT a type predicate: negating `node is OoxmlElement` would collapse the
// remaining union to `never` in every false branch.
function isWmlElement(node: OoxmlNode, localName: string): boolean {
  return (
    node.kind !== 'textValue' &&
    node.localName === localName &&
    node.namespaceUri === WML_NAMESPACE_URI
  );
}

// ---------------------------------------------------------------------------
// Block collection
// ---------------------------------------------------------------------------

interface CollectContext {
  readonly inRange: ReadonlySet<string>;
  readonly covered: ReadonlySet<string>;
  readonly fullBlocks: ReadonlySet<string>;
  readonly ancestors?: ReadonlySet<string>;
}

/** The story's block container: `w:body` for a document part, the root itself otherwise. */
function storyContainerOf(part: OoxmlPart): OoxmlElement | null {
  if (part.root.kind === 'document') {
    const body = part.root.children.find((child) => child.kind === 'body');
    return body && isElementNode(body) ? body : null;
  }
  return isElementNode(part.root) ? part.root : null;
}

/** The text box (`w:txbxContent`, ECMA-376 Part 1 §20.4.2.38) that holds a paragraph, or null. */
export function textBoxOf(part: OoxmlPart, paragraphId: string): OoxmlElement | null {
  for (let node = parentNodeOf(part, paragraphId); node; node = parentNodeOf(part, node.id))
    if (isWmlElement(node, 'txbxContent')) return node;
  return null;
}

/**
 * Collect the travelling blocks. Yields inside a table (`w:tbl`, CT_Tbl, ECMA-376 Part 1
 * §17.4.37) and between the blocks of a control (`w:sdt`, CT_SdtBlock, §17.5.2.29).
 */
function* collectBlocksSteps(
  children: readonly OoxmlNode[],
  ctx: CollectContext,
  out: OoxmlNode[],
  budget: WalkBudget
): Generator<void, void> {
  for (const child of children) {
    if (!isElementNode(child)) continue;
    yield* spendWalkBudget(budget);
    if (child.kind === 'paragraph') {
      if (ctx.inRange.has(child.id)) out.push(child);
      continue;
    }
    if (ctx.fullBlocks.has(child.id)) {
      out.push(child);
      continue;
    }
    if (ctx.ancestors && !ctx.ancestors.has(child.id)) continue;
    if (child.kind === 'table') {
      yield* partialTableBlocksSteps(child, ctx, out, budget);
      continue;
    }
    if (child.kind === 'contentControl') {
      // A partially covered block SDT unwraps: its covered inner blocks travel bare.
      const content = child.children.find((inner) => inner.kind === 'contentControlContent');
      if (content && isElementNode(content))
        yield* collectBlocksSteps(content.children, ctx, out, budget);
      continue;
    }
    // Unknown wrapper: descend so covered content inside it still travels.
    let touched = false;
    yield* walkNodesSteps(
      [child],
      (node) => {
        touched = node.kind === 'paragraph' && ctx.inRange.has(node.id);
        if (touched) return 'stop';
      },
      budget
    );
    if (touched) yield* collectBlocksSteps(child.children, ctx, out, budget);
  }
}

// ---------------------------------------------------------------------------
// Strip + balance passes
// ---------------------------------------------------------------------------

/**
 * The number at the start of a note (w:footnoteRef and w:endnoteRef, CT_Empty,
 * ECMA-376 Part 1 §§17.11.13 and 17.11.6) applies only in that note.
 * Keep other content in the same run, including text beside a comment reference.
 */
const withoutExcluded = (
  source: OoxmlPart | null,
  comments: ReadonlySet<string>,
  inNotes = false,
  deletions?: WeakRef<OoxmlElement>[]
): NodeRewrite => {
  const excluded = (node: OoxmlNode) =>
    isLeftBehindCommentMark(node, comments) ||
    isWmlElement(node, 'sectPr') ||
    (inNotes && (isWmlElement(node, 'footnoteRef') || isWmlElement(node, 'endnoteRef')));
  return (node) => {
    if (!inNotes && !needsClipboardScan(node)) return undefined;
    if (excluded(node)) return null;
    if (node.kind === 'revisionDelete') deletions?.push(new WeakRef(node));
    if (
      node.kind === 'run' &&
      node.children.some(excluded) &&
      node.children.every((child) => child.kind === 'runProperties' || excluded(child))
    )
      return null;
    return source && node.attributes.length ? bindAttributeValues(node, source) : node;
  };
};

// ---------------------------------------------------------------------------
// Entry point
// ---------------------------------------------------------------------------

/**
 * A covered range cut to its travelling blocks and note bodies, before the closure and the zip.
 * The cheap half of {@link extractFragmentPackage}.
 */
export interface PreparedFragment {
  readonly hasDrawing: boolean;
  readonly pkg: OoxmlPackage;
  readonly coverage: FragmentCoverage;
  readonly sourcePart: OoxmlPart;
  readonly part: OoxmlPart;
  readonly blocks: readonly OoxmlNode[];
  readonly footnotesPart: OoxmlPart | null;
  readonly endnotesPart: OoxmlPart | null;
  readonly footnotes: readonly OoxmlElement[];
  readonly endnotes: readonly OoxmlElement[];
  readonly comments: CopiedComments;
  readonly deletions: readonly WeakRef<OoxmlElement>[];
}

/**
 * Extract the covered range into a fragment package zip.
 *
 * Pure over its inputs: the package and the coverage description. The blocks travel with
 * their dependency closure (styles, numbering, media, hyperlink rels, referenced note
 * bodies, comments) and without headers/footers, `w:sectPr`, settings, docDefaults (beyond
 * the materialized copy in the fragment styles part), or theme.
 */
export function extractFragmentPackage(
  pkg: OoxmlPackage,
  coverage: FragmentCoverage,
  options?: {
    /** Copy-side degrade tier 1: leave media behind; their drawings degrade away. */
    readonly omitMedia?: boolean;
  }
): FragmentExtractResult {
  const prepared = prepareFragmentExtraction(pkg, coverage);
  return prepared.ok ? finishFragmentExtraction(prepared.fragment, options) : prepared;
}

type Preparation =
  | { readonly ok: true; readonly fragment: PreparedFragment }
  | { readonly ok: false; readonly reason: FragmentExtractRejection };

/**
 * The first half of {@link extractFragmentPackage}: trim the edges, collect and balance the
 * blocks, and find the note bodies. A large copy runs this half in the copy
 * event and {@link finishFragmentExtraction} later.
 */
export function prepareFragmentExtraction(
  pkg: OoxmlPackage,
  coverage: FragmentCoverage
): Preparation {
  return completeClipboardSteps(prepareFragmentSteps(pkg, coverage));
}

export function* prepareFragmentSteps(
  pkg: OoxmlPackage,
  coverage: FragmentCoverage
): Generator<void, Preparation> {
  const sourcePart = pkg.parts.get(coverage.partName);
  if (!sourcePart) return { ok: false, reason: 'unknown-part' };
  if (coverage.paragraphIds.length === 0) return { ok: false, reason: 'empty-range' };

  const firstId = coverage.paragraphIds[0]!;
  const lastId = coverage.paragraphIds[coverage.paragraphIds.length - 1]!;

  const range = yield* trimRangeEdgesSteps(sourcePart, coverage);
  if (!range.ok) return range;
  const { part, preTrimSdtLengths, cutComments, ancestors } = range;
  const container = storyContainerOf(part);
  if (!container) return { ok: false, reason: 'unknown-part' };

  const ctx: CollectContext = {
    inRange: new Set(coverage.paragraphIds),
    covered: new Set(coverage.coveredParagraphIds),
    fullBlocks: new Set(coverage.fullyCoveredBlockIds),
    ...(ancestors ? { ancestors } : {}),
  };
  const rawBlocks: OoxmlNode[] = [];
  const budget: WalkBudget = { visited: 0 };
  if (coverage.cellBlock) {
    const block = yield* cellBlockTableSteps(container, coverage.cellBlock, budget);
    if (block) rawBlocks.push(block);
  } else yield* collectBlocksSteps(container.children, ctx, rawBlocks, budget);
  // The text of a text box is inside a run, where the walk over blocks does not go.
  const textBox = rawBlocks.length === 0 ? textBoxOf(part, firstId) : null;
  if (textBox) yield* collectBlocksSteps(textBox.children, ctx, rawBlocks, budget);
  if (rawBlocks.length === 0) return { ok: false, reason: 'empty-range' };
  if (rawBlocks.length > MAX_FRAGMENT_BLOCKS) return { ok: false, reason: 'resource-limit' };

  yield;
  // Strip, resolve edge SDTs, balance fields and bookmarks.
  const inNotes =
    sourcePart.root.localName === 'footnotes' || sourcePart.root.localName === 'endnotes';
  const comments = copiedComments(pkg, sourcePart.name, rawBlocks, cutComments);
  const deletions: WeakRef<OoxmlElement>[] = [];
  let blocks = (yield* rewriteBlocksSteps(
    rawBlocks,
    withoutExcluded(sourcePart, comments.ids, inNotes, deletions)
  )).map((block) =>
    block.kind === 'paragraph' && (block.id === firstId || block.id === lastId)
      ? resolveEdgeInlineSdts(block, preTrimSdtLengths)
      : block
  );
  // One scan answers every question below while the blocks stay the same objects. A pass that
  // rebuilds a block makes the scan stale, so the next question reads the new blocks.
  let scan = yield* scanFragmentSteps(blocks);
  const wholeFields = yield* balanceFieldsSteps(blocks, scan.fields);
  if (wholeFields !== blocks) {
    blocks = [...wholeFields];
    scan = yield* scanFragmentSteps(blocks);
  }
  const wholeBookmarks = yield* balanceBookmarksSteps(blocks, scan);
  if (wholeBookmarks !== blocks) {
    blocks = [...wholeBookmarks];
    scan = yield* scanFragmentSteps(blocks);
  }

  // Referenced note bodies travel; their styles and rels join the closure. The set
  // is TRANSITIVE over note bodies — the SAME closure the merge scrubs against, so
  // the ship set and the scrub set cannot drift.
  let footnotesPart = resolveNotesPart(pkg, 'footnote');
  let endnotesPart = resolveNotesPart(pkg, 'endnote');
  // Ids match through `canonicalNoteId`, so a `w:id="07"` definition satisfies a `w:id="7"`
  // reference.
  const noteBodyOf = noteDefinitionLookup((kind) =>
    kind === 'footnote' ? footnotesPart : endnotesPart
  );
  yield;
  // The scan already found the blocks' references. The closure walks only the note bodies.
  const referencedNotes = noteReferenceClosure(scan.noteReferences, noteBodyOf);
  const footnoteIds = referencedNotes.footnote;
  const endnoteIds = referencedNotes.endnote;
  // A kind with no ids ships no part (separators included).
  if (footnoteIds.size === 0) footnotesPart = null;
  if (endnoteIds.size === 0) endnotesPart = null;

  // w:footnoteReference and w:endnoteReference (CT_FtnEdnRef, ECMA-376 Part 1
  // §§17.11.14, 17.11.7) also carry their note bodies. Check for drawings
  // while stripping excluded marks so that these copies finish in the event.
  let hasDrawing = scan.hasDrawing;
  const strip = withoutExcluded(null, new Set());
  const stripNote: NodeRewrite = (node) => {
    hasDrawing ||= isClipboardDrawing(node);
    return strip(node);
  };
  const includedNotes = (
    notesPart: OoxmlPart | null,
    kind: 'footnote' | 'endnote',
    ids: ReadonlySet<string>
  ): OoxmlElement[] => {
    if (!notesPart || !isElementNode(notesPart.root)) return [];
    const notes: OoxmlElement[] = [];
    for (const child of notesPart.root.children) {
      if (!isNoteShaped(child, kind)) continue;
      const id = attributeValueOf(child, 'id');
      const type = attributeValueOf(child, 'type');
      if (type === 'separator' || type === 'continuationSeparator') {
        notes.push(child);
        continue;
      }
      if (id !== undefined && ids.has(canonicalNoteId(id))) {
        const stripped = completeClipboardSteps(rewriteNodesSteps([child], stripNote))[0];
        if (stripped && isElementNode(stripped)) notes.push(stripped);
      }
    }
    return notes;
  };
  const footnotes = includedNotes(footnotesPart, 'footnote', footnoteIds);
  const endnotes = includedNotes(endnotesPart, 'endnote', endnoteIds);

  return {
    ok: true,
    fragment: {
      hasDrawing,
      pkg,
      coverage,
      sourcePart,
      part,
      blocks,
      footnotesPart,
      endnotesPart,
      footnotes,
      endnotes,
      comments,
      deletions,
    },
  };
}

/** The second half of {@link extractFragmentPackage}: the closure, the parts, and the zip. */
export function finishFragmentExtraction(
  fragment: PreparedFragment,
  options?: {
    /** Copy-side degrade tier 1: leave media behind; their drawings degrade away. */
    readonly omitMedia?: boolean;
  }
): FragmentExtractResult {
  return completeClipboardSteps(finishFragmentSteps(fragment, options));
}

export function* finishFragmentSteps(
  fragment: PreparedFragment,
  options?: { readonly omitMedia?: boolean; readonly distinguishCopy?: boolean }
): Generator<void, FragmentExtractResult> {
  const { pkg, coverage, sourcePart, part, footnotesPart, endnotesPart, footnotes, endnotes } =
    fragment;
  const { comments } = fragment;
  const noteBodies: OoxmlNode[] = [...footnotes, ...endnotes, ...comments.comments];

  // Closure inputs: blocks plus note bodies. The blocks' relationship ids come from the same
  // walk: the theme pass below changes WordprocessingML attributes only.
  const styleIds = new Set<string>();
  const numIds = new Set<string>();
  const usedDocRels = new Set<string>();
  const fonts = themeFontsOf(pkg, pkg.mainDocumentPart);
  let blocks = yield* collectReferencesSteps(
    fragment.blocks,
    {
      styleIds,
      numIds,
      relationshipIds: usedDocRels,
    },
    fonts
  );
  addDiagramDrawingIds(pkg, sourcePart.name, usedDocRels);
  yield* collectReferencesSteps(noteBodies, { styleIds, numIds });
  const stylesIndex = stylesIndexOf(pkg, pkg.mainDocumentPart);
  yield;
  let styles: OoxmlElement[] = [];
  let numbering = numberingClosure(pkg, pkg.mainDocumentPart, numIds);
  // Styles can reference numbering, while numbering can link back to styles. Close both
  // sets to a fixed point so a numStyleLink chain never ships a dangling w:numId.
  for (;;) {
    const previousStyleCount = styleIds.size;
    const previousNumCount = numIds.size;
    styles = styleClosure(stylesIndex, styleIds);
    collectNumIds(styles, numIds);
    numbering = numberingClosure(pkg, pkg.mainDocumentPart, numIds);
    const numberingNodes = [...numbering.nums, ...numbering.abstracts];
    collectStyleIds(numberingNodes, styleIds);
    for (const node of numberingNodes) {
      walkNodes(node, (current) => {
        if (current.kind === 'textValue') return;
        if (
          (current.localName === 'styleLink' || current.localName === 'numStyleLink') &&
          current.namespaceUri === WML_NAMESPACE_URI
        ) {
          const value = attributeValueOf(current, 'val');
          if (value) styleIds.add(value);
        }
      });
    }
    if (styleIds.size === previousStyleCount && numIds.size === previousNumCount) break;
  }

  // Theme literalization for everything the fragment ships.
  const literalStyles = styles.map(
    (style) => literalizeThemeReferences(style, fonts) as OoxmlElement
  );
  // Omitted default halves travel as the application's values the source painted, so the
  // receiver can tell them from content that carries no defaults at all.
  const sourceStylesRoot =
    stylesIndex.part && isElementNode(stylesIndex.part.root) ? stylesIndex.part.root : null;
  const docDefaults = explicitDocDefaults(
    sourceStylesRoot,
    stylesIndex.docDefaults,
    'fragment#doc-defaults'
  );
  const literalDocDefaults = docDefaults
    ? (literalizeThemeReferences(docDefaults, fonts) as OoxmlElement)
    : null;
  const literalFootnotes = footnotes.map(
    (note) => literalizeThemeReferences(note, fonts) as OoxmlElement
  );
  const literalEndnotes = endnotes.map(
    (note) => literalizeThemeReferences(note, fonts) as OoxmlElement
  );

  // Relationship subsets, per owner story.
  const docRecords = relationshipsOf(pkg, sourcePart.name).filter((record) =>
    usedDocRels.has(record.id)
  );

  // Media: internal image targets travel byte-identical under their ORIGINAL names, so no
  // target rewriting is needed. So does every other object with each part it reaches: a chart,
  // a diagram, an embedded object. What a reference cannot bring along degrades as
  // `clipboard-dangling-references.ts` says, rather than shipping dangling (review finding 13).
  // Droppable rel ids are tracked PER OWNER PART: rel-id namespaces are per part, and a
  // shared set let a dropped document rel id filter a valid footnote rel out of the zip.
  const mediaEntries = new Map<string, Uint8Array>();
  const objectParts = new Map<string, TravelPart>();
  let mediaBytes = 0;
  const lean = options?.omitMedia === true;
  /** `nodes` without the references in `droppable`; a picture that was already lost stays. */
  const settled = (nodes: readonly OoxmlNode[], droppable: ReadonlySet<string>): OoxmlNode[] =>
    withoutDanglingReferences(
      nodes,
      droppable,
      // Without its media, a copy has room for text only.
      lean ? {} : { standIn: (drawing) => placeholderDrawing(drawing, droppable) }
    );
  const resolveMedia = (
    records: readonly RelationshipRecord[],
    used: ReadonlySet<string>
  ): Set<string> => {
    // An id with no relationship behind it names nothing.
    const known = new Set(records.map(({ id }) => id));
    const droppable = new Set([...used].filter((id) => !known.has(id)));
    for (const record of records) {
      if (record.targetMode === 'External') continue;
      const resolved = resolveInternalTarget(record.ownerPart, record.rawTarget);
      if (!resolved.ok) {
        droppable.add(record.id);
        continue;
      }
      const travelling = travelPartsOf(pkg, record, 'own', lean);
      if (travelling) {
        for (const objectPart of travelling) objectParts.set(objectPart.name, objectPart);
        continue;
      }
      const contentType = resolveContentTypeOf(pkg, resolved.partName) ?? '';
      if (contentType.toLowerCase().startsWith('image/') && !lean) {
        const bytes =
          pkg.partBytes.get(resolved.partName) ??
          pkg.partBytes.get(resolved.partName.replace(/^\//, ''));
        if (bytes) {
          mediaEntries.set(resolved.partName, bytes);
          mediaBytes += bytes.byteLength;
        } else {
          droppable.add(record.id);
        }
        continue;
      }
      // Styles/numbering/notes/theme rels are re-authored below; anything else internal
      // cannot travel whole and its drawing degrades.
      droppable.add(record.id);
    }
    return droppable;
  };
  const docDroppable = resolveMedia(docRecords, usedDocRels);

  if (docDroppable.size > 0) {
    const kept: OoxmlNode[] = [];
    for (const block of blocks) {
      kept.push(...settled([block], docDroppable));
      yield;
    }
    blocks = kept;
  }
  const keptDocRecords = docRecords.filter((record) => !docDroppable.has(record.id));

  // Note-part rels (images/links inside note bodies), each with its own droppable set —
  // and the same dangling-drawing pass over the BODIES the blocks get.
  const noteRelRecords = (
    notesPart: OoxmlPart | null,
    notes: OoxmlElement[]
  ): RelationshipRecord[] => {
    if (!notesPart) return [];
    const used = new Set<string>();
    collectRelationshipIds(notes, used);
    addDiagramDrawingIds(pkg, notesPart.name, used);
    const records = relationshipsOf(pkg, notesPart.name).filter((record) => used.has(record.id));
    const droppable = resolveMedia(records, used);
    if (droppable.size > 0) {
      for (let index = 0; index < notes.length; index += 1) {
        const [kept] = settled([notes[index]!], droppable);
        if (kept) notes[index] = kept as OoxmlElement;
      }
    }
    return records.filter((record) => !droppable.has(record.id));
  };
  const footnoteRels = noteRelRecords(footnotesPart, literalFootnotes);
  const endnoteRels = noteRelRecords(endnotesPart, literalEndnotes);
  const literalComments = comments.comments.map(
    (comment) => literalizeThemeReferences(comment, fonts) as OoxmlElement
  );
  const commentRels = noteRelRecords(comments.part, literalComments);

  // ------------------------------------------------------------------
  // Assemble the zip.
  // ------------------------------------------------------------------
  const entries = new Map<string, Uint8Array>();
  const overrides: Array<readonly [string, string]> = [];
  // The same parts, kept as trees: the ok result carries them as an assembled
  // package so the copy path never re-parses its own zip.
  const fragmentParts = new Map<string, OoxmlPart>();
  const objectRelationships = new Map<string, readonly RelationshipRecord[]>();

  // Use the save path's resumable serializer and compressor. A single
  // w:tbl (CT_Tbl, §17.4.37) can hold thousands of rows.
  function* addXmlPart(name: string, contentType: string, root: OoxmlElement): Generator<void> {
    const partValue = syntheticPart(name, contentType, root);
    entries.set(name.slice(1), yield* serializeOoxmlPartSteps(partValue));
    overrides.push([name, contentType]);
    fragmentParts.set(name, partValue);
  }

  // A kept record RE-HOMES onto the fragment part that will own its rels part: the
  // source part may live in another folder, and a relative target would then
  // resolve against the wrong base. Internal targets become absolute (the media
  // ships under its ORIGINAL canonical name), so both flavours resolve alike.
  const rehomedRecords = (
    records: readonly RelationshipRecord[],
    ownerPart: string
  ): RelationshipRecord[] =>
    records.map((record) => {
      if (record.targetMode === 'External') return { ...record, ownerPart };
      const resolved = resolveInternalTarget(record.ownerPart, record.rawTarget);
      return {
        ...record,
        ownerPart,
        rawTarget: resolved.ok ? resolved.partName : record.rawTarget,
      };
    });

  // Fragment document rels: the used source subset plus the parts this fragment authors.
  const fragmentDocRels: RelationshipRecord[] = rehomedRecords(
    keptDocRecords,
    '/word/document.xml'
  );
  const fragmentFootnoteRels = rehomedRecords(footnoteRels, '/word/footnotes.xml');
  const fragmentEndnoteRels = rehomedRecords(endnoteRels, '/word/endnotes.xml');
  const fragmentCommentRels = rehomedRecords(commentRels, COMMENTS_PART);
  const usedIds = new Set(fragmentDocRels.map((record) => record.id));
  let relHint = 9001;
  const addFragmentRel = (type: string, target: string): void => {
    const id = freshRelationshipId(usedIds, relHint);
    relHint += 1;
    usedIds.add(id);
    fragmentDocRels.push({
      ownerPart: '/word/document.xml',
      id,
      type,
      rawTarget: target,
      targetMode: 'Internal',
      order: fragmentDocRels.length,
    });
  };

  // document.xml
  const documentRoot = documentRootFor(part, blocks);
  yield* addXmlPart('/word/document.xml', DOCUMENT_CT, documentRoot);

  // styles.xml — the closure plus materialized (theme-literal) docDefaults.
  if (literalStyles.length > 0 || literalDocDefaults) {
    const stylesRoot = withChildren(sourceStylesRoot ?? emptyStylesRoot(), [
      ...(literalDocDefaults ? [literalDocDefaults] : []),
      ...literalStyles,
    ]);
    yield* addXmlPart('/word/styles.xml', STYLES_CT, stylesRoot);
    addFragmentRel(STYLES_REL, 'styles.xml');
  }

  // numbering.xml
  if (numbering.part && (numbering.nums.length > 0 || numbering.abstracts.length > 0)) {
    const numberingRoot = withChildren(numbering.part.root as OoxmlElement, [
      ...numbering.abstracts.map((node) => literalizeThemeReferences(node, fonts) as OoxmlElement),
      ...numbering.nums,
    ]);
    yield* addXmlPart('/word/numbering.xml', NUMBERING_CT, numberingRoot);
    addFragmentRel(NUMBERING_REL, 'numbering.xml');
  }

  // notes parts
  if (footnotesPart && literalFootnotes.length > 0) {
    yield* addXmlPart(
      '/word/footnotes.xml',
      FOOTNOTES_CT,
      withChildren(footnotesPart.root as OoxmlElement, literalFootnotes)
    );
    addFragmentRel(FOOTNOTES_REL, 'footnotes.xml');
    if (fragmentFootnoteRels.length > 0) {
      entries.set('word/_rels/footnotes.xml.rels', strToU8(relationshipXml(fragmentFootnoteRels)));
    }
  }
  if (endnotesPart && literalEndnotes.length > 0) {
    yield* addXmlPart(
      '/word/endnotes.xml',
      ENDNOTES_CT,
      withChildren(endnotesPart.root as OoxmlElement, literalEndnotes)
    );
    addFragmentRel(ENDNOTES_REL, 'endnotes.xml');
    if (fragmentEndnoteRels.length > 0) {
      entries.set('word/_rels/endnotes.xml.rels', strToU8(relationshipXml(fragmentEndnoteRels)));
    }
  }

  // comments, with the thread records that say which one answers which
  if (comments.part && literalComments.length > 0) {
    yield* addXmlPart(
      COMMENTS_PART,
      COMMENTS_TYPE,
      withChildren(comments.part.root as OoxmlElement, literalComments)
    );
    addFragmentRel(COMMENTS_REL, 'comments.xml');
    if (fragmentCommentRels.length > 0)
      entries.set('word/_rels/comments.xml.rels', strToU8(relationshipXml(fragmentCommentRels)));
    if (comments.extended) {
      yield* addXmlPart(COMMENTS_EXTENDED_PART, COMMENTS_EXTENDED_TYPE, comments.extended);
      addFragmentRel(COMMENTS_EXTENDED_REL, 'commentsExtended.xml');
    }
  }

  // Object parts keep their names, so the relationships between them stay as they are.
  for (const { name, contentType, content, relationships } of objectParts.values()) {
    if (content instanceof Uint8Array) {
      entries.set(name.slice(1), content);
      overrides.push([name, contentType]);
      mediaBytes += content.byteLength;
      continue;
    }
    entries.set(name.slice(1), yield* serializeOoxmlPartSteps(content));
    overrides.push([name, contentType]);
    fragmentParts.set(name, content);
    if (relationships.length === 0) continue;
    objectRelationships.set(name, relationships);
    const slash = name.lastIndexOf('/');
    entries.set(
      `${name.slice(0, slash)}/_rels${name.slice(slash)}.rels`.slice(1),
      strToU8(relationshipXml(relationships))
    );
  }

  // media
  const mediaExtensions = new Map<string, string>();
  for (const [name, bytes] of mediaEntries) {
    entries.set(name.slice(1), bytes);
    const ext = mediaExtensionOf(name);
    if (ext && !mediaExtensions.has(ext)) {
      // The fragment names the standard type, so a reader that ignores `image/.png` still
      // admits the picture.
      mediaExtensions.set(
        ext,
        standardImageType(resolveContentTypeOf(pkg, name) ?? 'application/octet-stream')
      );
    }
  }

  // rels
  const rootRelationship: RelationshipRecord = {
    ownerPart: '/',
    id: 'rId1',
    type: OFFICE_DOCUMENT_REL,
    rawTarget: 'word/document.xml',
    targetMode: 'Internal',
    order: 0,
  };
  entries.set('word/_rels/document.xml.rels', strToU8(relationshipXml(fragmentDocRels)));
  entries.set('_rels/.rels', strToU8(relationshipXml([rootRelationship])));

  // [Content_Types].xml
  const defaults = [
    `<Default Extension="rels" ContentType="${RELS_CT}"/>`,
    '<Default Extension="xml" ContentType="application/xml"/>',
    ...[...mediaExtensions].map(
      ([ext, type]) =>
        `<Default Extension="${escapeXmlAttribute(ext)}" ContentType="${escapeXmlAttribute(type)}"/>`
    ),
  ].join('');
  const overrideRows = overrides
    .map(
      ([name, type]) =>
        `<Override PartName="${escapeXmlAttribute(name)}" ContentType="${escapeXmlAttribute(type)}"/>`
    )
    .join('');
  // Two selections that differ only by their media produce identical reduced packages.
  // Distinguish them before compression and the final size check. A generated XML comment
  // leaves Types (CT_Types, ECMA-376 Part 2 §7.2.3.2.3) and its declarations unchanged.
  const copyId =
    lean && options?.distinguishCopy
      ? '<!--' +
        Array.from(globalThis.crypto.getRandomValues(new Uint8Array(16)), (byte) =>
          byte.toString(16).padStart(2, '0')
        ).join('') +
        '-->'
      : '';
  entries.set(
    '[Content_Types].xml',
    strToU8(`${copyId}<Types xmlns="${CT_XMLNS}">${defaults}${overrideRows}</Types>`)
  );

  // The in-memory twin of the zip, from the SAME parts, rels and bytes — never a
  // second parse. Consumers that resolve media look parts up by canonical name.
  const fragmentRelationships = new Map<string, readonly RelationshipRecord[]>();
  fragmentRelationships.set('/', [rootRelationship]);
  fragmentRelationships.set('/word/document.xml', fragmentDocRels);
  if (fragmentFootnoteRels.length > 0) {
    fragmentRelationships.set('/word/footnotes.xml', fragmentFootnoteRels);
  }
  if (fragmentEndnoteRels.length > 0) {
    fragmentRelationships.set('/word/endnotes.xml', fragmentEndnoteRels);
  }
  if (fragmentCommentRels.length > 0) {
    fragmentRelationships.set(COMMENTS_PART, fragmentCommentRels);
  }
  for (const [name, records] of objectRelationships) fragmentRelationships.set(name, records);
  const externalTargets: OoxmlExternalTarget[] = [];
  for (const records of fragmentRelationships.values()) {
    for (const record of records) {
      if (record.targetMode !== 'External') continue;
      externalTargets.push({
        ownerPart: record.ownerPart,
        id: record.id,
        type: record.type,
        rawTarget: record.rawTarget,
        // The SAME verdict readOoxmlPackage(bytes) would compute — the twin must
        // never disagree with a reread of its own zip.
        sinkSafe: validateExternalTarget(record.rawTarget).ok,
      });
    }
  }
  const contentTypeDefaults = new Map<string, string>();
  contentTypeDefaults.set('rels', RELS_CT);
  contentTypeDefaults.set('xml', 'application/xml');
  for (const [ext, type] of mediaExtensions) contentTypeDefaults.set(ext, type);
  const contentTypes: ContentTypeIndex = {
    defaults: contentTypeDefaults,
    overrides: new Map(overrides.map(([name, type]) => [partNameKey(name), type])),
  };
  const fragmentPartBytes = new Map<string, Uint8Array>();
  for (const [name, bytes] of entries) {
    fragmentPartBytes.set(name.startsWith('/') ? name : `/${name}`, bytes);
  }
  const bytes = yield* writeZipSteps(entries);
  if (!lean) noteCopiedDeletions(bytes, coverage.paragraphIds, sourcePart.name, fragment.deletions);
  return {
    ok: true,
    bytes,
    // partBytes mirrors the reader exactly: EVERY entry uses its canonical
    // leading-slash name, including [Content_Types].xml and relationship parts.
    // `writeOoxmlPackage(result.package)` emits a zip the reader accepts.
    package: Object.freeze({
      parts: fragmentParts,
      partBytes: fragmentPartBytes,
      relationships: fragmentRelationships,
      externalTargets,
      contentTypes,
      mainDocumentPart: '/word/document.xml',
    }),
    lastMarkCovered: coverage.lastMarkCovered,
    blockCount: blocks.length,
    mediaBytes,
  };
}
