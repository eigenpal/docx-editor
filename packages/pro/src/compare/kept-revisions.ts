/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
/**
 * The compare option that keeps the original's tracked changes (`keepOriginalRevisions`).
 *
 * The compare first records the differences between the original's accepted state and the
 * revised document, as it always does. Rejecting those revisions gives the accepted original.
 * Accepting the original's own revisions gives the same text. So the two documents pair token
 * by token in those views, and this module writes the original's revisions back into the
 * result at the paired places:
 *
 * - its insertions (`w:ins`, ECMA-376 Part 1 17.13.5.18) around the paired content, outside
 *   any deletion the compare records there (17.13.5.14);
 * - its deletions where they were, before what the compare inserts at the same place;
 * - its paragraph mark revisions (`w:pPr/w:rPr/w:ins` 17.13.5.20 and `w:del` 17.13.5.15);
 * - its row revisions (`w:trPr/w:ins` 17.13.5.17 and `w:del` 17.13.5.12), and whole tables
 *   whose rows it all deletes;
 * - its format records, `w:rPrChange` (17.13.5.31) and `w:pPrChange` (17.13.5.29), when the
 *   compare records no format change on the same content.
 *
 * The original's revisions keep their ids, authors, and dates. The compare's own revisions
 * use free ids, preferring those above the original's.
 *
 * Other kinds of original revisions, such as moves (`w:moveFrom` 17.13.5.22 and `w:moveTo`
 * 17.13.5.25), revisions inside other property elements such as numbering properties, and
 * table, cell, and section property records, refuse the compare.
 */
import {
  readOoxmlPackage,
  readOoxmlPart,
  serializeOoxmlPart,
  withPart,
  writeOoxmlPackage,
  type OoxmlPackage,
  type OoxmlPart,
} from '@docx-editor.dev/core/store';
import {
  emptyPlan,
  KeptPlanError,
  rebuildPart,
  type Annotation,
  type Block,
  type Item,
  type PartPlan,
} from './kept-rebuild.ts';
import {
  CONTENT_REVISIONS,
  markRevision,
  rowRevision,
  tokenizePart,
  W_NS,
  type OriginalEvent,
  type ParagraphInfo,
  type Token,
  type TokenizedPart,
} from './kept-tokens.ts';
import { keyOf, type Half } from './document-defaults.ts';
import { diffKeysWithin } from './sequence-diff.ts';
import { hasRevision, keptRevisionsCheck, REVISION_NAMES } from './self-check.ts';
import { attributeOf, childNamed, elementChildren, type ElementNode } from './xml-fragments.ts';

export type KeptOutcome =
  | { readonly ok: true; readonly pkg: OoxmlPackage; readonly bytes: Uint8Array }
  /** The original's tracked changes cannot be kept, or the result does not prove it. */
  | { readonly ok: false; readonly message: string };

/** Story parts whose revisions the compare keeps. */
const STORY_ROOTS = new Set(['document', 'hdr', 'ftr', 'footnotes', 'endnotes', 'comments']);
const INSERTIONS = new Set(['ins']);
/** Edits past this many in one part make the pairing fail: the views should be equal. */
const MAX_PAIRING_EDITS = 3000;
/** Move range markers: they take ids of the revision kind. */
const MOVE_RANGES = new Set([
  'moveFromRangeStart',
  'moveFromRangeEnd',
  'moveToRangeStart',
  'moveToRangeEnd',
]);

/**
 * `compared`, the compare of the accepted original with the revised document, with the
 * original's own tracked changes written back. `revised` is the accepted revised package that
 * the compare checked against.
 */
export function keepOriginalRevisions(
  original: OoxmlPackage,
  compared: OoxmlPackage,
  revised: OoxmlPackage
): KeptOutcome {
  const unsupported = unsupportedRevision(original);
  if (unsupported) return { ok: false, message: unsupported };
  const { pkg: renumbered, ours } = withFreshRevisionIds(compared, original);
  let pkg = renumbered;
  for (const [name, part] of original.parts) {
    if (!hasRevision(part.root)) continue;
    const result = pkg.parts.get(name);
    if (!result)
      return failed(`The result has no part ${name} for the original's tracked changes.`);
    let root: ElementNode;
    try {
      root = composePart(part.root as ElementNode, result.root as ElementNode);
    } catch (error) {
      if (error instanceof KeptPlanError) return { ok: false, message: error.message };
      throw error;
    }
    const read = readOoxmlPart(serializeOoxmlPart({ ...result, root } as OoxmlPart), {
      name: result.name,
      contentType: result.contentType,
    });
    if (!read.ok) return failed(`The part ${name} does not read back (${read.reason}).`);
    pkg = withPart(pkg, read.part);
  }
  let bytes: Uint8Array;
  try {
    bytes = writeOoxmlPackage(pkg);
  } catch (error) {
    return failed(`The result cannot be written (${(error as Error).message}).`);
  }
  const reread = readOoxmlPackage(bytes);
  if (!reread.ok) return failed(`The result does not read back (${reread.reason}).`);
  const check = keptRevisionsCheck(reread.package, original, revised, compared, ours);
  if (!check.ok)
    return failed(`The result does not keep the original's tracked changes (${check.detail}).`);
  return { ok: true, pkg: reread.package, bytes };
}

const failed = (message: string): KeptOutcome => ({ ok: false, message });

/**
 * Why the original holds a revision that the compare cannot keep, or null. The supported
 * kinds sit in story parts: content insertions and deletions in a paragraph, paragraph mark
 * and row insertions and deletions, and run and paragraph format records.
 */
export function unsupportedRevision(pkg: OoxmlPackage): string | null {
  for (const part of pkg.parts.values()) {
    const root = part.root as ElementNode;
    if (!hasRevision(root)) continue;
    if (root.namespaceUri !== W_NS || !STORY_ROOTS.has(root.localName))
      return `The part ${part.name} holds tracked changes outside the document's stories.`;
    const found = unsupportedIn(root, [], false);
    if (found) return `The original holds a tracked change that the compare cannot keep: ${found}.`;
  }
  return null;
}

function unsupportedIn(
  node: ElementNode,
  ancestors: readonly ElementNode[],
  inRun: boolean
): string | null {
  const parent = ancestors[ancestors.length - 1];
  const grandparent = ancestors[ancestors.length - 2];
  if (node.namespaceUri === W_NS && REVISION_NAMES.has(node.localName)) {
    const name = `w:${node.localName}`;
    if (inRun) return `${name} inside a text box or an embedded object`;
    switch (node.localName) {
      case 'ins':
      case 'del': {
        if (parent?.localName === 'trPr') break;
        if (parent?.localName === 'rPr' && grandparent?.localName === 'pPr') break;
        // Other property elements, such as numbering properties, hold no content to keep.
        if (parent && /Pr(Ex)?$/.test(parent.localName)) return `${name} in w:${parent.localName}`;
        const inParagraph = ancestors.some((ancestor) => ancestor.localName === 'p');
        if (!inParagraph) return `${name} around block content`;
        break;
      }
      case 'rPrChange':
        if (
          parent?.localName === 'rPr' &&
          (grandparent?.localName === 'r' || grandparent?.localName === 'pPr')
        )
          return null;
        return `${name} outside a run or a paragraph mark`;
      case 'pPrChange':
        if (parent?.localName === 'pPr' && grandparent?.localName === 'p') return null;
        return `${name} outside a paragraph`;
      default:
        return name;
    }
  }
  const run = node.namespaceUri === W_NS && node.localName === 'r';
  const next = [...ancestors, node];
  for (const child of elementChildren(node)) {
    const inside = inRun || (run && child.localName !== 'rPr');
    const found = unsupportedIn(child, next, inside);
    if (found) return found;
  }
  return null;
}

/** w:ins and w:del (CT_RunTrackChange, 17.13.5.18 and 17.13.5.14) use
 * w:id (ST_DecimalNumber, 17.18.10). Stay within the exporter's signed 32-bit range.
 * Reuse gaps when the highest original id leaves no room above it. */
function revisionAllocator(pkg: OoxmlPackage): () => string {
  const used = new Set<number>();
  let max = -1;
  for (const part of pkg.parts.values()) {
    if (!hasRevision(part.root)) continue;
    visitRevisions(part.root as ElementNode, (node) => {
      const id = Number(attributeOf(node, 'id', W_NS));
      if (!Number.isSafeInteger(id) || id < 0) return;
      used.add(id);
      max = Math.max(max, id);
    });
  }
  let next = max + 1;
  return () => {
    if (next > 2_147_483_647) next = 0;
    while (used.has(next)) next++;
    used.add(next);
    return String(next++);
  };
}

function visitRevisions(node: ElementNode, visit: (node: ElementNode) => void): void {
  if (
    node.namespaceUri === W_NS &&
    (REVISION_NAMES.has(node.localName) || MOVE_RANGES.has(node.localName)) &&
    attributeOf(node, 'id', W_NS) !== undefined
  )
    visit(node);
  for (const child of elementChildren(node)) visitRevisions(child, visit);
}

/**
 * `pkg` with every revision id assigned a free id. Sites that shared an id, author, and
 * date share their new id, and a move range keeps its pair. Returns the new ids.
 */
function withFreshRevisionIds(
  pkg: OoxmlPackage,
  original: OoxmlPackage
): { pkg: OoxmlPackage; ours: ReadonlySet<string> } {
  const ids = new Map<string, string>();
  const allocate = revisionAllocator(original);
  const ours = new Set<string>();
  const idOf = (node: ElementNode): string => {
    const old = attributeOf(node, 'id', W_NS) ?? '';
    const key = MOVE_RANGES.has(node.localName)
      ? `range|${node.localName.replace(/(Start|End)$/, '')}|${old}`
      : `${attributeOf(node, 'author', W_NS) ?? ''}|${attributeOf(node, 'date', W_NS) ?? ''}|${old}`;
    let id = ids.get(key);
    if (id === undefined) {
      id = allocate();
      ids.set(key, id);
      ours.add(id);
    }
    return id;
  };
  let out = pkg;
  for (const part of pkg.parts.values()) {
    if (!hasRevision(part.root)) continue;
    const root = renumbered(part.root as ElementNode, idOf);
    out = withPart(out, { ...part, root } as OoxmlPart);
  }
  return { pkg: out, ours };
}

function renumbered(node: ElementNode, idOf: (node: ElementNode) => string): ElementNode {
  let attributes = node.attributes;
  if (
    node.namespaceUri === W_NS &&
    (REVISION_NAMES.has(node.localName) || MOVE_RANGES.has(node.localName)) &&
    attributeOf(node, 'id', W_NS) !== undefined
  ) {
    const id = idOf(node);
    attributes = node.attributes.map((attribute) =>
      attribute.namespaceUri === W_NS && attribute.localName === 'id'
        ? { ...attribute, value: id }
        : attribute
    ) as typeof node.attributes;
  }
  let changed = attributes !== node.attributes;
  const children = node.children.map((child) => {
    if (child.kind === 'textValue') return child;
    const next = renumbered(child, idOf);
    if (next !== child) changed = true;
    return next;
  });
  return changed ? ({ ...node, attributes, children } as ElementNode) : node;
}

/** The result part's root with the original part's revisions written back. */
function composePart(originalRoot: ElementNode, resultRoot: ElementNode): ElementNode {
  const original = tokenizePart(originalRoot, 'accepted');
  const result = tokenizePart(resultRoot, 'rejected');
  const visible = original.events.flatMap((event) => (event.type === 'token' ? [event.token] : []));
  const shown = result.tokens.filter((token) => !token.hidden);
  const pairs = pairTokens(visible, shown);
  const paragraphs = new Map<ElementNode, ParagraphInfo>(
    result.paragraphs.map((info) => [info.node, info])
  );
  // The accepted view moves markers out of w:del (CT_RunTrackChange, 17.13.5.14).
  // Restore those boundaries from the deletion itself and skip their displaced copies.
  for (const key of original.deletedBoundaries) result.markers.delete(key);
  const plan = emptyPlan(result.markers, paragraphs, original.deletedBoundaries);
  new Planner(original, result, pairs, plan).run();
  coverInsertedFields(shown, new Set(pairs.values()), plan);
  return rebuildPart(resultRoot, plan);
}

/**
 * Pairs each visible original token with a shown result token. The result may hold extra
 * tokens, such as the field characters of a deleted link, but never fewer. Past
 * `MAX_PAIRING_EDITS` extra tokens, the pairing takes each next token with the same key.
 */
function pairTokens(visible: readonly Token[], shown: readonly Token[]): Map<Token, Token> {
  const pairs = new Map<Token, Token>();
  const ops = diffKeysWithin(
    visible.map((token) => token.key),
    shown.map((token) => token.key),
    MAX_PAIRING_EDITS
  );
  if (ops) {
    for (const op of ops) {
      if (op.op === 'eq') pairs.set(visible[op.a]!, shown[op.b]!);
      else if (op.op === 'del')
        throw new KeptPlanError(`The rejected result has no place for "${visible[op.a]!.key}".`);
    }
    return pairs;
  }
  let at = 0;
  for (const token of visible) {
    while (at < shown.length && shown[at]!.key !== token.key) at++;
    if (at === shown.length)
      throw new KeptPlanError('The accepted original and the rejected result differ too much.');
    pairs.set(token, shown[at++]!);
  }
  return pairs;
}

/**
 * A field the compare writes for a deleted link or simple field (`w:fldChar`, 17.16.18) has no
 * counterpart in the original, which holds the link element. When the original inserts all of
 * the field's result, the field characters and instructions go inside that insertion too, so
 * rejecting it leaves no empty field behind.
 */
function coverInsertedFields(
  shown: readonly Token[],
  paired: ReadonlySet<Token>,
  plan: PartPlan
): void {
  const open: { tokens: Token[]; insertions: readonly ElementNode[] | null | undefined }[] = [];
  for (const token of shown) {
    const field = token.piece?.child.localName === 'fldChar' && !paired.has(token);
    const type = field ? attributeOf(token.piece!.child, 'fldCharType', W_NS) : undefined;
    if (type === 'begin') open.push({ tokens: [], insertions: undefined });
    const top = open[open.length - 1];
    if (top) {
      if (paired.has(token) && token.piece) {
        const insertions = plan.pieces.get(token.piece)?.insertions ?? [];
        // Every paired token of the result must sit in the same insertions.
        if (top.insertions === undefined) top.insertions = insertions;
        else if (!sameNodes(top.insertions, insertions)) top.insertions = null;
      } else if (token.piece) top.tokens.push(token);
    }
    if (type === 'end' && top) {
      open.pop();
      const insertions = top.insertions;
      if (insertions && insertions.length > 0)
        for (const unpaired of top.tokens) plan.pieces.set(unpaired.piece!, { insertions });
      // An enclosing field sees this one's result as its own.
      const outer = open[open.length - 1];
      if (outer && insertions !== undefined) {
        if (outer.insertions === undefined) outer.insertions = insertions;
        else if (insertions === null || !sameNodes(outer.insertions ?? [], insertions))
          outer.insertions = null;
        outer.tokens.push(...top.tokens);
      }
    }
  }
}

const sameNodes = (a: readonly ElementNode[] | null, b: readonly ElementNode[]) =>
  a !== null && a.length === b.length && a.every((node, index) => node === b[index]);

/** An editor adds this proofing mark (`w:noProof`, 17.3.2.21) as it goes; it shows nothing. */
const PROOFING = new Set(['noProof']);
/**
 * Run and paragraph properties of the Boolean type (CT_OnOff, 17.17.4): `w:val` takes any
 * spelling of an on/off value (ST_OnOff, 22.9.2.7), and no `w:val` means on.
 */
const ON_OFF = new Set([
  'b',
  'bCs',
  'i',
  'iCs',
  'caps',
  'smallCaps',
  'strike',
  'dstrike',
  'outline',
  'shadow',
  'emboss',
  'imprint',
  'snapToGrid',
  'vanish',
  'webHidden',
  'specVanish',
  'rtl',
  'cs',
  'oMath',
  'keepNext',
  'keepLines',
  'pageBreakBefore',
  'widowControl',
  'suppressLineNumbers',
  'suppressAutoHyphens',
  'kinsoku',
  'wordWrap',
  'overflowPunct',
  'topLinePunct',
  'autoSpaceDE',
  'autoSpaceDN',
  'bidi',
  'adjustRightInd',
  'contextualSpacing',
  'mirrorIndents',
  'suppressOverlap',
]);
const ON = new Set(['1', 'true', 'on']);
const OFF = new Set(['0', 'false', 'off']);
/** A hexadecimal color value (ST_HexColorRGB), which takes either letter case. */
const HEX_COLOR = /^[0-9a-f]{6}$/i;

/**
 * A comparison key of a property set by meaning: on/off values in any spelling, hexadecimal
 * colors in any letter case, and no rsids, proofing marks, format records, or paragraph mark
 * revisions. Every other value, such as a style id, compares exactly.
 */
function looseKey(node: ElementNode | undefined, half: Half): string {
  if (!node) return '';
  const skipped = (child: ElementNode) =>
    child.namespaceUri === W_NS &&
    (CONTENT_REVISIONS.has(child.localName) ||
      PROOFING.has(child.localName) ||
      child.localName === 'rPrChange' ||
      child.localName === 'pPrChange' ||
      (half === 'pPr' && (child.localName === 'rPr' || child.localName === 'sectPr')));
  return elementChildren(node)
    .filter((child) => !skipped(child))
    .map((child) => {
      const onOff = child.namespaceUri === W_NS && ON_OFF.has(child.localName);
      const attributes = child.attributes
        .filter((item) => !/^rsid/.test(item.localName))
        .flatMap((item) => {
          // w:color (CT_Color, 17.3.2.6) admits hex colors. w:rStyle (CT_String,
          // 17.3.2.29) is case-sensitive even if the style id looks like a color.
          const color =
            child.namespaceUri === W_NS &&
            item.namespaceUri === W_NS &&
            ((child.localName === 'color' && item.localName === 'val') ||
              item.localName === 'color' ||
              (child.localName === 'shd' && item.localName === 'fill'));
          const value = color && HEX_COLOR.test(item.value) ? item.value.toLowerCase() : item.value;
          if (!onOff || item.localName !== 'val') return [`${item.localName}=${value}`];
          if (ON.has(value.toLowerCase())) return [];
          return [`val=${OFF.has(value.toLowerCase()) ? 'off' : value}`];
        })
        .sort();
      const inner = elementChildren(child).map((kid) => keyOf(kid));
      return `${child.localName}(${attributes.join(',')})${inner.join('')}`;
    })
    .sort()
    .join('');
}

/**
 * Whether the result changes properties that the original records a format change on. One
 * record (`w:rPrChange` 17.13.5.31, `w:pPrChange` 17.13.5.29) holds one change, so a record of
 * the compare's own, or properties it applies without one, leave no place for the original's.
 */
function formatConflict(
  kept: ElementNode | undefined,
  shown: ElementNode | undefined,
  half: Half
): boolean {
  const record = half === 'rPr' ? 'rPrChange' : 'pPrChange';
  if (shown && childNamed(shown, record)) return true;
  return looseKey(kept, half) !== looseKey(shown, half);
}

type Pair = readonly [Token, Token];
/** The paired tokens around one gap, for the deleted blocks in it. */
interface BlockPlacer {
  readonly previous: Pair | null;
  readonly next: Pair | null;
  usedNext: boolean;
}
type RowEvent = Extract<OriginalEvent, { type: 'row' }>;

class Planner {
  // A run can have thousands of UTF-16 units. Check its w:rPrChange
  // (CT_RPrChange, 17.13.5.31) only once per consecutive source and result run pair.
  #lastFormat?: { source: ElementNode; target: ElementNode };
  readonly #rows = new Set<ElementNode>();

  constructor(
    readonly original: TokenizedPart,
    readonly result: TokenizedPart,
    readonly pairs: ReadonlyMap<Token, Token>,
    readonly plan: PartPlan
  ) {}

  run(): void {
    let previous: Pair | null = null;
    let gap: OriginalEvent[] = [];
    for (const event of this.original.events) {
      if (event.type !== 'token') {
        gap.push(event);
        continue;
      }
      const pair: Pair = [event.token, this.pairs.get(event.token)!];
      this.#place(gap, previous, pair);
      gap = [];
      this.#annotate(pair);
      previous = pair;
    }
    this.#place(gap, previous, null);
  }

  #annotate([kept, shown]: Pair): void {
    const row = kept.paragraph.row;
    if (row && !this.#rows.has(row)) {
      this.#rows.add(row);
      const insertion = rowRevision(row, INSERTIONS);
      if (insertion) {
        const target = shown.paragraph.row;
        if (!target || rowRevision(target, INSERTIONS))
          throw new KeptPlanError('The compare records a change on a row the original inserts.');
        this.plan.rowInsertions.set(target, insertion);
      }
    }
    if (kept.key.startsWith('\u0002')) return;
    if (kept.isMark) {
      this.#annotateMark(kept.paragraph, shown.paragraph);
      return;
    }
    const leaf = kept.leaf!;
    const insertions = leaf.chain.filter(
      (wrapper) =>
        wrapper.namespaceUri === W_NS &&
        (wrapper.localName === 'ins' || wrapper.localName === 'moveTo')
    );
    const rPr = leaf.node.localName === 'r' ? childNamed(leaf.node, 'rPr') : undefined;
    const format = rPr && childNamed(rPr, 'rPrChange');
    if (insertions.length === 0 && !format) return;
    const annotation: Annotation = { insertions, ...(format ? { format } : {}) };
    if (shown.piece) {
      const target = shown.leaf!.node;
      if (
        format &&
        (this.#lastFormat?.source !== leaf.node || this.#lastFormat.target !== target)
      ) {
        if (formatConflict(rPr, childNamed(target, 'rPr'), 'rPr'))
          throw new KeptPlanError(
            'The compare changes the formatting of text the original reformats.'
          );
        this.#lastFormat = { source: leaf.node, target };
      }
      this.plan.pieces.set(shown.piece, annotation);
    } else if (shown.leaf && !format) this.plan.leaves.set(shown.leaf, annotation);
    else throw new KeptPlanError(`The result holds "${kept.key}" in another form.`);
  }

  #annotateMark(kept: ParagraphInfo, shown: ParagraphInfo): void {
    const insertion = markRevision(kept.markRPr, INSERTIONS);
    const format = kept.markRPr && childNamed(kept.markRPr, 'rPrChange');
    const paragraphFormat = kept.pPr && childNamed(kept.pPr, 'pPrChange');
    if (!insertion && !format && !paragraphFormat) return;
    if (format && formatConflict(kept.markRPr, shown.markRPr, 'rPr'))
      throw new KeptPlanError(
        'The compare changes the formatting of a paragraph mark the original reformats.'
      );
    if (paragraphFormat && formatConflict(kept.pPr, shown.pPr, 'pPr'))
      throw new KeptPlanError(
        'The compare changes the formatting of a paragraph the original reformats.'
      );
    this.plan.marks.set(shown.node, {
      ...(insertion ? { insertion } : {}),
      ...(format ? { format } : {}),
      ...(paragraphFormat ? { paragraphFormat } : {}),
    });
  }

  /**
   * Puts the original's deleted content of one gap back between `previous` and `next`. Deleted
   * rows go between rows, and deleted tables and whole paragraphs that no paragraph can hold go
   * between blocks. Deleted text before them stays with `previous`, and deleted text after them
   * goes with `next`.
   */
  #place(gap: readonly OriginalEvent[], previous: Pair | null, next: Pair | null): void {
    if (gap.length === 0) return;
    const kind = (event: OriginalEvent) =>
      event.type === 'row' || event.type === 'table' ? event.type : 'inline';
    const segments: OriginalEvent[][] = [];
    for (const event of gap) {
      const last = segments[segments.length - 1];
      if (last && kind(last[0]!) === kind(event) && event.type !== 'table') last.push(event);
      else segments.push([event]);
    }
    const blocks: BlockPlacer = { previous, next, usedNext: false };
    segments.forEach((segment, index) => {
      const first = segment[0]!;
      if (first.type === 'row') this.#placeRows(segment as RowEvent[], previous, next);
      else if (first.type === 'table')
        this.#placeBlock({ node: first.table }, first.ancestors, blocks);
      else
        this.#placeInline(
          segment,
          index === 0 ? previous : null,
          index === segments.length - 1 ? next : null,
          blocks,
          index > 0
        );
    });
  }

  #placeInline(
    gap: readonly OriginalEvent[],
    previous: Pair | null,
    next: Pair | null,
    blocks: BlockPlacer,
    afterBlock: boolean
  ): void {
    const items = gap.map((event): Item =>
      event.type === 'mark'
        ? { type: 'mark', paragraph: event.paragraph }
        : { type: 'leaf', leaf: (event as Extract<OriginalEvent, { type: 'leaf' }>).leaf }
    );
    const marks = items.flatMap((item) => (item.type === 'mark' ? [item.paragraph] : []));
    const last = items.map((item) => item.type).lastIndexOf('mark');
    const boundary = (pair: Pair) => pair[0].key.startsWith('\u0002');
    if (previous !== null && !previous[0].isMark && !boundary(previous)) {
      // Within a paragraph: right after the previous paired token. A deleted mark splits the
      // result paragraph there. When the compare inserts a paragraph break before the next
      // token, the content after the last deleted mark starts that next paragraph instead.
      const split = next !== null && next[1].paragraph !== previous[1].paragraph && last >= 0;
      if (last >= 0 && last + 1 < items.length && !next)
        throw new KeptPlanError('Deleted text after a deleted paragraph mark has no paragraph.');
      const anchor = previous[1].piece ?? previous[1].leaf!;
      this.#append(this.plan.after, anchor, split ? items.slice(0, last + 1) : items);
      if (split && last + 1 < items.length)
        this.#append(this.plan.atStart, next[1].paragraph.node, items.slice(last + 1));
      return;
    }
    const sameParent = (other: ParagraphInfo) =>
      marks.every((mark) => mark.parent === other.parent);
    if (next && !boundary(next) && sameParent(next[0].paragraph)) {
      this.#append(this.plan.atStart, next[1].paragraph.node, items);
      return;
    }
    const whole = last === items.length - 1;
    if (previous?.[0].isMark && whole && sameParent(previous[0].paragraph)) {
      this.#append(this.plan.afterParagraph, previous[1].paragraph.node, items);
      return;
    }
    // Whole paragraphs next to a table or another block: they go between blocks.
    const own = marks[0];
    const startsParagraph =
      afterBlock || previous === null || previous[0].isMark || boundary(previous);
    if (whole && startsParagraph && own && sameParent(own)) {
      this.#placeBlock({ items }, own.ancestors, blocks);
      return;
    }
    throw new KeptPlanError('Deleted content has no place in the result.');
  }

  /**
   * Puts a deleted block back in its container: before the result block that holds the next
   * paired token, or after the one that holds the previous paired token. Once a gap uses the
   * next token, its later blocks use it too, so they keep their order.
   */
  #placeBlock(block: Block, ancestors: readonly ElementNode[], placer: BlockPlacer): void {
    const anchor = (pair: Pair | null): ElementNode | undefined => {
      if (!pair) return undefined;
      const kept = [...pair[0].paragraph.ancestors, pair[0].paragraph.node];
      const shown = [...pair[1].paragraph.ancestors, pair[1].paragraph.node];
      const depth = ancestors.length;
      if (kept.length <= depth || shown.length !== kept.length) return undefined;
      for (let index = 0; index <= depth; index++) {
        if (index < depth && kept[index] !== ancestors[index]) return undefined;
        if (shown[index]!.localName !== kept[index]!.localName) return undefined;
      }
      return shown[depth];
    };
    const before = anchor(placer.next);
    // Both neighbors in one result block, such as two tables the result joins: no place between.
    if (before && before === anchor(placer.previous))
      throw new KeptPlanError('A deleted block sits inside a block of the result.');
    if (before) {
      placer.usedNext = true;
      this.#append(this.plan.blocksBefore, before, [block]);
      return;
    }
    const after = placer.usedNext ? undefined : anchor(placer.previous);
    if (after) {
      this.#append(this.plan.blocksAfter, after, [block]);
      return;
    }
    throw new KeptPlanError('A deleted block has no neighbor block in the result.');
  }

  #placeRows(rows: readonly RowEvent[], previous: Pair | null, next: Pair | null): void {
    const table = rows[0]!.table;
    if (rows.some((row) => row.table !== table))
      throw new KeptPlanError('Deleted rows of two tables share one place.');
    const nodes = rows.map((row) => row.row);
    const tableOf = (row: ElementNode | undefined) => row && this.original.rowTables.get(row);
    const nextRow = next?.[0].paragraph.row;
    const previousRow = previous?.[0].paragraph.row;
    if (
      nextRow &&
      tableOf(nextRow) === table &&
      previousRow !== nextRow &&
      next![1].paragraph.row
    ) {
      this.#append(this.plan.rowsBefore, next![1].paragraph.row, nodes);
      return;
    }
    if (previousRow && tableOf(previousRow) === table && previous![1].paragraph.row) {
      this.#append(this.plan.rowsAfter, previous![1].paragraph.row, nodes);
      return;
    }
    throw new KeptPlanError('A deleted row has no neighbor row in the result.');
  }

  #append<K, V>(map: Map<K, V[]>, key: K, values: readonly V[]): void {
    const list = map.get(key);
    if (list) list.push(...values);
    else map.set(key, [...values]);
  }
}
