// A picture replaces a text selection with the same joins as typing.
// When the intervening paragraphs leave nothing to join, preview only
// the two ends. The actual command always plans and validates every edit.
import { listBookmarkPairs } from '../package/bookmark-list.ts';
import { isCanonicalPrimitiveCaptureActive } from '../package/canonical-primitive-capture.ts';
import { currentFieldResultsMode } from '../package/field-result-mode.ts';
import { fldSimpleInstr } from '../package/field-nodes.ts';
import {
  hidingStylesOf,
  referencesHidingStyle,
  type HidingStyles,
} from '../package/hiding-styles.ts';
import { parentNodeOf } from '../package/ooxml-edit.ts';
import {
  WML_NAMESPACE_URI,
  type OoxmlNode,
  type OoxmlElement,
  type OoxmlParagraphNode,
  type OoxmlPart,
} from '../package/ooxml-tree.ts';
import { parseTocInstruction } from '../package/toc-instruction.ts';
import { carriedFieldDepth } from './cross-paragraph-field.ts';
import { scopedInsertImageRefusal } from './insert-image-scope.ts';
import { previewRangeDeletion } from './range-deletion-preview.ts';
import { paragraphsRemovableWhole } from './range-paragraph-removal.ts';
import { createRecentRootCache } from './recent-root-cache.ts';
import { paragraphOffsetIndex } from './tree-op-segments.ts';
import type { TreeDocOp } from './tree-op-types.ts';
import { validateTreeOp } from './tree-op-validate.ts';
import { insertImageRefusal } from './tree-package-images.ts';
import { withBody } from './whole-body-removal.ts';

type Point = { readonly paragraphId: string; readonly offset: number };

// Only literal w:t (CT_Text, §17.3.3.31) inside w:r (CT_R, §17.3.2.25).
// Exclude hidden text, paragraph marks with properties, and revision hosts.
function literal(node: OoxmlNode): boolean {
  return (
    node.kind === 'run' &&
    node.children.length > 0 &&
    node.children.every((item) => item.kind === 'text' && item.children.length > 0)
  );
}

// Undo keeps older parts alive. Bound the full pair index separately from
// the constant-size interval and answer for each part.
const endsByRoot = createRecentRootCache<ReadonlyMap<string, string>>(8);

// Direct formatting that a deleted w:p (CT_P, §17.3.1.22) drops on a join.
// Children of w:rPr (CT_RPr, §17.3.2.28) from EG_RPrBase. Leave out hidden
// text (CT_OnOff, w:vanish §17.3.2.41, w:specVanish §17.3.2.36,
// w:webHidden §17.3.2.44), math and revisions (w:rPrChange,
// CT_RPrChange, §17.13.5.31).
const RUN_PROPERTIES = new Set(
  'rStyle rFonts b bCs i iCs caps smallCaps strike dstrike outline shadow emboss imprint noProof snapToGrid color spacing w kern position sz szCs highlight u effect bdr shd vertAlign rtl cs em lang'.split(
    ' '
  )
);
// Children of w:pPr (CT_PPr, §17.3.1.26) from CT_PPrBase, such as w:pStyle
// (CT_String, §17.3.1.27). A join keeps the section mark. Exclude w:sectPr
// (CT_SectPr, §17.6.18), w:pPrChange (CT_PPrChange, §17.13.5.29),
// frames, table styles and divisions.
const PARAGRAPH_PROPERTIES = new Set(
  'pStyle keepNext keepLines pageBreakBefore widowControl suppressLineNumbers shd suppressAutoHyphens kinsoku wordWrap overflowPunct topLinePunct autoSpaceDE autoSpaceDN bidi adjustRightInd snapToGrid spacing ind contextualSpacing mirrorIndents jc textDirection textAlignment outlineLvl'.split(
    ' '
  )
);
// Keep only known leaves in w:numPr (CT_NumPr, §17.3.1.19), w:tabs
// (CT_Tabs, §17.3.1.38) and w:pBdr (CT_PBdr, §17.3.1.24). Numbering
// revisions such as w:ins (CT_TrackChange, §17.13.5.19) need the full plan.
const NESTED = new Map<string, ReadonlySet<string>>([
  ['numPr', new Set(['ilvl', 'numId'])],
  ['tabs', new Set(['tab'])],
  ['pBdr', new Set(['top', 'left', 'bottom', 'right', 'between', 'bar'])],
]);

function wml(node: OoxmlNode, names: ReadonlySet<string>): boolean {
  return (
    node.kind !== 'textValue' &&
    node.namespaceUri === WML_NAMESPACE_URI &&
    names.has(node.localName)
  );
}

function leaf(node: OoxmlNode): boolean {
  return node.kind !== 'textValue' && node.children.length === 0;
}

function runProperties(node: OoxmlNode): boolean {
  return (
    node.kind === 'runProperties' &&
    node.children.every((item) => wml(item, RUN_PROPERTIES) && leaf(item))
  );
}

// The w:rPr of a paragraph mark (CT_ParaRPr, §17.3.1.29) also takes the
// mark revisions w:ins and w:del (CT_TrackChange, §17.13.5.20, §17.13.5.15)
// and w:rPrChange (CT_ParaRPrChange, §17.13.5.30). A join keeps the revisions
// of the removed mark. Check them with the complete plan.
function paragraphProperties(node: OoxmlNode): boolean {
  if (node.kind !== 'paragraphProperties') return false;
  return node.children.every((item) => {
    if (item.kind === 'runProperties') return runProperties(item);
    if (item.namespaceUri !== WML_NAMESPACE_URI) return false;
    const nested = NESTED.get(item.localName);
    if (nested) return item.children.every((child) => wml(child, nested) && leaf(child));
    return PARAGRAPH_PROPERTIES.has(item.localName) && leaf(item);
  });
}

// A literal run, or one with the direct formatting above before its text.
function formatted(node: OoxmlNode): boolean {
  if (literal(node)) return true;
  if (node.kind !== 'run' || node.children.length < 2 || !runProperties(node.children[0]!))
    return false;
  for (let i = 1; i < node.children.length; i++) {
    const item = node.children[i]!;
    if (item.kind !== 'text' || !item.children.length) return false;
  }
  return true;
}

// The paragraph content after its formatted w:pPr, if any.
function content(node: OoxmlNode): readonly OoxmlNode[] | null {
  if (node.kind !== 'paragraph') return null;
  const first = node.children[0];
  if (first?.kind !== 'paragraphProperties') return node.children;
  return paragraphProperties(first) ? node.children.slice(1) : null;
}

// A heading can have w:pPr before w:bookmarkStart. Preserve w:pPr when
// the complete marker pair leaves the preview.
function bookmarkAtStart(node: OoxmlParagraphNode): boolean {
  const offset = node.children[0]?.kind === 'paragraphProperties' ? 1 : 0;
  return node.children[offset]?.kind === 'bookmarkStart';
}

function withoutPair(children: OoxmlParagraphNode['children']): OoxmlParagraphNode['children'] {
  return children[0]?.kind === 'paragraphProperties'
    ? [children[0], ...children.slice(2, -1)]
    : children.slice(1, -1);
}

// The part's existing bookmark list resolves cross-paragraph pairs, duplicate
// starts and the listing limit. Index it only for a selection with markers.
// Do not match raw w:id values independently of the deletion planner.
function pairedEnds(part: OoxmlPart): ReadonlyMap<string, string> {
  const known = endsByRoot.get(part.root);
  if (known) return known;
  const index = new Map<string, string>();
  for (const pair of listBookmarkPairs(part)) {
    if (
      pair.copies === 1 &&
      pair.start.paragraphId === pair.end.paragraphId &&
      pair.start.offset < pair.end.offset
    )
      index.set(pair.startNodeId, pair.endNodeId);
  }
  endsByRoot.set(part.root, index);
  return index;
}

// Direct w:bookmarkStart (CT_Bookmark, §17.13.6.2) and w:bookmarkEnd
// (CT_MarkupRange, §17.13.6.1) around the entire literal paragraph.
// An interior pair is wholly enclosed. Both markers are body paragraph
// children, outside locked or bound controls. Dropping this pair cannot
// change any later match. Partially selected pairs use the endpoint plan.
function marked(children: readonly OoxmlNode[], ends: ReadonlyMap<string, string>): boolean {
  const start = children[0],
    end = children.at(-1);
  if (
    children.length < 3 ||
    start?.kind !== 'bookmarkStart' ||
    end?.kind !== 'bookmarkEnd' ||
    start.children.length ||
    end.children.length
  )
    return false;
  for (let i = 1; i < children.length - 1; i++) if (!formatted(children[i]!)) return false;
  return ends.get(start.id) === end.id;
}

// A complete w:fldSimple (CT_SimpleField, ECMA-376 Part 1 §17.16.19)
// occupies one position in atomic mode. Leave TOCs (§17.16.5.68), locks,
// nested fields and trailing atoms to the normal selection plan.
function clears(part: OoxmlPart, node: OoxmlNode, children: readonly OoxmlNode[]): boolean {
  if (node.kind !== 'paragraph') return false;
  let fields = false;
  for (const child of children) {
    if (formatted(child)) continue;
    if (child.kind !== 'fldSimple' || !child.children.every(formatted)) return false;
    const instruction = fldSimpleInstr(child);
    if (!instruction || parseTocInstruction(instruction)) return false;
    fields = true;
  }
  if (!fields) return true;
  if (!formatted(children.at(-1)!) || !paragraphsRemovableWhole([node])) return false;
  return !validateTreeOp(part, {
    op: 'deleteText',
    paragraphId: node.id,
    start: 0,
    end: paragraphOffsetIndex(node).length,
  });
}

interface Checked {
  styleKey: symbol;
  first: number;
  last: number;
  from: number;
  to: number;
  start: number;
  end: number;
  refusal: string | null;
}

// Retain one interval of verified siblings and one result per immutable part.
// Changing an offset invalidates the probe, even within the same paragraph.
const checked = new WeakMap<OoxmlPart, Checked>();
// A late unsupported paragraph must not make each toolbar subscriber
// recheck the same prefix. An interval crossing it uses the usual plan.
const unsupported = new WeakMap<OoxmlPart, { at: number; styleKey: symbol }>();

// The actual plan keeps text that the view does not paint, so the picture
// can land beside it. Leave paragraphs with a hiding style to that plan.
function visible(node: OoxmlNode, hiding: HidingStyles): boolean {
  return !hiding.ids.size || !referencesHidingStyle(node, hiding);
}

/**
 * Undefined asks the caller to run the ordinary replacement check. `styles`
 * is the session's w:styles root. Pass null only for a document without styles.
 * A different style root invalidates the cache.
 */
export function pictureRangeRefusal(
  part: OoxmlPart,
  from: Point,
  to: Point,
  a: number,
  b: number,
  styles: OoxmlElement | null
): string | null | undefined {
  if (
    currentFieldResultsMode() !== 'atomic' ||
    isCanonicalPrimitiveCaptureActive() ||
    part.root.kind !== 'document' ||
    a < 0 ||
    a >= b
  )
    return;
  const hiding = hidingStylesOf(styles);
  if (hiding.all) return;
  const blocked = unsupported.get(part);
  if (blocked?.styleKey === hiding.key && a <= blocked.at && blocked.at <= b) return;
  const body = parentNodeOf(part, from.paragraphId);
  // Only consecutive w:p (CT_P, §17.3.1.22) directly in w:body (CT_Body,
  // §17.2.2). Never treat a table cell or a hidden paragraph as a sibling.
  if (body?.kind !== 'body' || !part.root.children.includes(body)) return;
  const first = body.children[a],
    last = body.children[b];
  if (
    first?.kind !== 'paragraph' ||
    last?.kind !== 'paragraph' ||
    first.id !== from.paragraphId ||
    last.id !== to.paragraphId
  )
    return;
  const cached = checked.get(part);
  const known = cached?.styleKey === hiding.key ? cached : undefined;
  if (
    known &&
    known.from === a &&
    known.to === b &&
    known.start === from.offset &&
    known.end === to.offset
  )
    return known.refusal;
  // A w:fldChar (CT_FldChar, §17.16.18) earlier in the part can own
  // otherwise literal paragraphs. A selected field at the start can move
  // the insertion point. Keep both cases on the complete plan.
  // A formatted first paragraph keeps its own w:pPr and uses the join preview.
  const markedStart = bookmarkAtStart(first);
  const plainStart = first.children.every(literal);
  if (
    (!markedStart && !plainStart && !content(first)?.every(formatted)) ||
    carriedFieldDepth(part, first.id)
  )
    return;
  let ends: ReadonlyMap<string, string> | undefined;
  for (let i = a; i <= b; i++) {
    if (known && i >= known.first && i <= known.last) {
      i = known.last;
      continue;
    }
    const node = body.children[i]!;
    const children = content(node);
    if (!children) {
      // Fall through to the usual plan.
    } else if (children[0]?.kind === 'bookmarkStart') {
      ends ??= pairedEnds(part);
      if (marked(children, ends) && visible(node, hiding)) continue;
    } else if (clears(part, node, children) && visible(node, hiding)) continue;
    unsupported.set(part, { at: i, styleKey: hiding.key });
    return;
  }
  const joins = known && a <= known.last + 1 && b >= known.first - 1;
  const end = paragraphOffsetIndex(first).length;
  // Both markers of a fully selected pair are direct paragraph children.
  // Omit them from the two-paragraph preview only. Resolving their IDs
  // again on a synthetic root would displace the document's shared list.
  const markedEnd = bookmarkAtStart(last);
  const left =
    markedStart && from.offset === 0 ? { ...first, children: withoutPair(first.children) } : first;
  const right =
    markedEnd && to.offset === paragraphOffsetIndex(last).length
      ? { ...last, children: withoutPair(last.children) }
      : last;
  const scope = withBody(part, body, { ...body, children: [left, right] });
  const ops: TreeDocOp[] = [];
  if (from.offset !== end)
    ops.push({ op: 'deleteText', paragraphId: first.id, start: from.offset, end });
  if (to.offset !== 0)
    ops.push({ op: 'deleteText', paragraphId: last.id, start: 0, end: to.offset });
  const point = { paragraphId: first.id, offset: from.offset };
  let refusal: string | null = null;
  if (plainStart && last.children.every(literal)) {
    // Literal text cannot change eligibility at the join. Keep the existing
    // scoped picture check without simulating any edits to the selection.
    for (const op of ops) {
      refusal = validateTreeOp(scope, op);
      if (refusal) break;
    }
    refusal ??= scopedInsertImageRefusal(scope, point);
  } else {
    // A field in the suffix can forbid w:drawing (CT_Drawing, §17.3.3.9).
    // Apply real endpoint deletions and the join to retain partial bookmarks.
    ops.push({ op: 'joinParagraphs', firstId: first.id, secondId: last.id });
    const result = previewRangeDeletion(scope, ops);
    refusal = result.refusal ?? insertImageRefusal(result.part, point);
  }
  checked.set(part, {
    styleKey: hiding.key,
    first: joins ? Math.min(a, known.first) : a,
    last: joins ? Math.max(b, known.last) : b,
    from: a,
    to: b,
    start: from.offset,
    end: to.offset,
    refusal,
  });
  return refusal;
}
