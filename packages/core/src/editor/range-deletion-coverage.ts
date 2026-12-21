// What a range covers in the part tree: the paragraphs it takes whole, and the tables and block
// content controls (`w:tbl`, CT_Tbl; `w:sdt`, CT_SdtBlock) that go with them. The range
// deletion planner in `surface-selection-ops.ts` and the clipboard coverage read these.

import {
  parentNodeOf,
  type OoxmlElement,
  type OoxmlNode,
  type OoxmlPart,
} from '@docx-editor.dev/core/store';
import {
  NESTED_PARAGRAPH,
  paragraphContentFlags,
} from '../store/package/paragraph-content-flags.ts';
import { knownPlainTableParagraphs } from '../store/store/whole-body-removal.ts';
import type { SemanticPosition } from '@docx-editor.dev/core/layout';

type KnownParagraphs = Pick<ReadonlySet<string>, 'has'>;

// A removable w:tbl (CT_Tbl, ECMA-376 Part 1 §17.4.37) or w:sdt
// (CT_SdtBlock, §17.5.2.29) must contain a covered w:p (CT_P, §17.3.1.22).
// Follow those paths in document order. Even a drag into a table should
// leave every unrelated table and its cells untouched.
export function coveredBlockPaths(part: OoxmlPart, covered: ReadonlySet<string>) {
  const paths = new Set<OoxmlNode>();
  let tables = false;
  let controls = false;
  for (const id of covered) {
    for (let node = parentNodeOf(part, id); node; node = parentNodeOf(part, node.id)) {
      if (paths.has(node)) break;
      paths.add(node);
      if (node.kind === 'table') tables = true;
      if (node.kind === 'contentControl') controls = true;
    }
  }
  return { tables: tables ? paths : null, controls: controls ? paths : null };
}

// A continuation cell (w:vMerge, CT_VMerge, ECMA-376 Part 1 §17.4.84)
// can have a paragraph the layout omits. Keep its id when removing the
// block, but stop at the first selectable paragraph outside the range.
export function coveredBlockParagraphs(
  node: OoxmlNode,
  covered: ReadonlySet<string>,
  knownIds: KnownParagraphs
): string[] | null {
  const ids: string[] = [];
  let selectable = false;
  const visit = (child: OoxmlNode): boolean => {
    if (child.kind === 'textValue') return true;
    if (child.kind === 'paragraph') {
      if (knownIds.has(child.id)) {
        if (!covered.has(child.id)) return false;
        selectable = true;
      }
      ids.push(child.id);
      if (!(paragraphContentFlags(child) & NESTED_PARAGRAPH)) return true;
    }
    return child.children.every(visit);
  };
  return visit(node) && selectable ? ids : null;
}

/** Every paragraph id inside a subtree, in document order. */
export function paragraphIdsUnder(node: OoxmlNode): string[] {
  const ids: string[] = [];
  const walk = (current: OoxmlNode): void => {
    if (current.kind === 'textValue') return;
    if (current.kind === 'paragraph') {
      ids.push(current.id);
      if (!(paragraphContentFlags(current) & NESTED_PARAGRAPH)) return;
    }
    for (const child of current.children) walk(child);
  };
  walk(node);
  return ids;
}

/** Kind string — narrow unions grow; planning must accept typed SDTs as they land. */
function kindOf(node: OoxmlNode): string {
  return node.kind;
}

function isContentControl(node: OoxmlNode): boolean {
  return node.kind !== 'textValue' && kindOf(node) === 'contentControl';
}

export function isContentControlContent(node: OoxmlNode): boolean {
  return node.kind !== 'textValue' && kindOf(node) === 'contentControlContent';
}

/**
 * The OUTERMOST tables whose every paragraph is inside `covered`, mapped to the paragraphs
 * they take with them.
 *
 * Outermost because removing a table removes what is nested in it; naming the inner one too
 * would be a second removal of a node that is already gone. A table with no paragraph at all
 * is left alone — there is nothing the range could have covered to justify removing it.
 */
export function removableTablesIn(
  part: OoxmlPart,
  covered: ReadonlySet<string>,
  knownIds: KnownParagraphs,
  paths: ReadonlySet<OoxmlNode> | null
): Map<string, readonly string[]> {
  const removable = new Map<string, readonly string[]>();
  if (!paths) return removable;
  const walk = (node: OoxmlNode): void => {
    if (node.kind === 'textValue' || !paths.has(node)) return;
    if (node.kind === 'table') {
      const paragraphs = coveredBlockParagraphs(node, covered, knownIds);
      if (paragraphs) {
        removable.set(node.id, paragraphs);
        return;
      }
    }
    for (const child of node.children) walk(child);
  };
  walk(part.root);
  return removable;
}

/**
 * Fully covered block content controls that this plan can unwrap.
 *
 * `removeContentControl` keeps the content and drops the wrapper, so a select-all delete does
 * not leave empty SDT shells that then act as join boundaries. Controls nested inside a
 * removable table are skipped — `deleteBlock` on the table already takes them. Nested
 * controls inside a removable control ARE collected: unwrap keeps nested wrappers, so each
 * fully covered shell must be named or it survives as an empty container.
 *
 * Lock state is NOT read here. The store refuses `removeContentControl` on a locked control
 * atomically; duplicating that authority in the planner would drift the moment either side
 * moved. A control the range does not fully cover is simply never planned for removal and
 * remains a join boundary. A control in `kept` (one that holds both ends of the range) is never
 * planned either: the range edits its content and leaves the control in place.
 */
export function removableContentControlsIn(
  part: OoxmlPart,
  covered: ReadonlySet<string>,
  removableTables: ReadonlyMap<string, readonly string[]>,
  knownIds: KnownParagraphs,
  kept: ReadonlySet<string>,
  paths: ReadonlySet<OoxmlNode> | null
): Set<string> {
  const removable = new Set<string>();
  if (!paths) return removable;
  const walk = (node: OoxmlNode): void => {
    if (node.kind === 'textValue' || !paths.has(node) || removableTables.has(node.id)) return;
    if (
      isContentControl(node) &&
      !kept.has(node.id) &&
      coveredBlockParagraphs(node, covered, knownIds)
    ) {
      removable.add(node.id);
    }
    for (const child of node.children) walk(child);
  };
  walk(part.root);
  return removable;
}

/**
 * The block content controls (`sdt`, ECMA-376 Part 1 §17.5.2.29, `CT_SdtBlock`) that hold both
 * ends of a range: every control that is an ancestor of both paragraphs. A range that starts
 * and ends inside a control edits its content (`sdtContent`, §17.5.2.34,
 * `CT_SdtContentBlock`) and keeps the control, also when it holds all of that content.
 */
export function controlsHoldingRange(
  part: OoxmlPart,
  fromId: string,
  toId: string
): OoxmlElement[] {
  const ancestors = (paragraphId: string): OoxmlElement[] => {
    const out: OoxmlElement[] = [];
    for (let node = parentNodeOf(part, paragraphId); node; node = parentNodeOf(part, node.id)) {
      if (isContentControl(node)) out.push(node);
    }
    return out;
  };
  const toAncestors = new Set(ancestors(toId).map((node) => node.id));
  return ancestors(fromId).filter((node) => toAncestors.has(node.id));
}

/**
 * The mark-to-mark coverage decision, shared by the deletion planner and the clipboard
 * fragment extractor so "fully covered" means exactly one thing (rich-clipboard-fidelity
 * task 1.1). Edge paragraphs qualify only when the range reaches their far edge.
 */
export function coveredParagraphBounds(
  textOf: (paragraphId: string) => string,
  order: readonly string[],
  firstIndex: number,
  lastIndex: number,
  from: SemanticPosition,
  to: SemanticPosition
) {
  // A w:p (CT_P, ECMA-376 Part 1 §17.3.1.22) at either end must be
  // selected in full. An empty interval has first greater than last.
  const first = from.offset === 0 ? firstIndex : firstIndex + 1;
  const last =
    first <= lastIndex && to.offset !== textOf(order[lastIndex]!).length
      ? lastIndex - 1
      : lastIndex;
  return { first, last };
}

export function coveredParagraphIdsIn(
  textOf: (paragraphId: string) => string,
  order: readonly string[],
  firstIndex: number,
  lastIndex: number,
  from: SemanticPosition,
  to: SemanticPosition
): Set<string> {
  const { first, last } = coveredParagraphBounds(textOf, order, firstIndex, lastIndex, from, to);
  const covered = new Set<string>();
  for (let index = first; index <= last; index++) covered.add(order[index]!);
  return covered;
}

/**
 * Outermost tables and block SDTs whose every LAYOUT-KNOWN paragraph the range covers
 * mark-to-mark.
 *
 * Judged against the layout's paragraph universe (`knownIds`), not the raw part tree: the
 * layout legitimately omits paragraphs the reader cannot select — a TOC's hidden field
 * machinery, the empty paragraph inside a `w:vMerge` continuation cell. Requiring THOSE
 * in `covered` made a select-all read the TOC SDT and every vertically merged table as
 * "partially covered", so the SDT unwrapped and the table flattened to paragraphs. A
 * layout-invisible paragraph rides along with its block's subtree instead.
 */
export function fullyCoveredBlocksIn(
  part: OoxmlPart,
  covered: ReadonlySet<string>,
  knownIds: Pick<ReadonlySet<string>, 'has' | 'size' | 'keys'>
): string[] {
  if (!covered.size) return [];
  // A short selection reaches only ancestors of its covered paragraphs.
  // Across many paragraphs one tree walk costs less than all parent lookups.
  const paths = covered.size < 256 ? coveredBlockPaths(part, covered) : null;
  const parents = paths?.controls ?? paths?.tables;
  if (paths && !parents) return [];
  // If the entire selectable story is covered, one visible paragraph
  // proves coverage. Do not visit the remaining cells of a large table.
  // The same proof holds when the few omitted paragraphs are direct
  // children of w:body (CT_Body, §17.2.2), outside every table and SDT.
  let allNested = covered === knownIds;
  if (!allNested && knownIds.size - covered.size < 128) {
    allNested = true;
    for (const id of knownIds.keys()) {
      if (!covered.has(id) && parentNodeOf(part, id)?.kind !== 'body') {
        allNested = false;
        break;
      }
    }
  }
  const reaches = (node: OoxmlNode): boolean =>
    node.kind !== 'textValue' &&
    ((node.kind === 'paragraph' && covered.has(node.id)) || node.children.some(reaches));
  const out: string[] = [];
  const walk = (node: OoxmlNode): void => {
    if (node.kind === 'textValue' || (parents && !parents.has(node))) return;
    // Without another w:p, no block below this paragraph can be covered.
    if (node.kind === 'paragraph' && !(paragraphContentFlags(node) & NESTED_PARAGRAPH)) return;
    if (!allNested && node.kind === 'table') {
      const ids = knownPlainTableParagraphs(node);
      if (ids) {
        // There are no nested blocks. A w:vMerge continuation may be
        // absent from the layout. Require at least one selectable cell.
        let visible = false;
        for (const id of ids) {
          if (!knownIds.has(id)) continue;
          if (!covered.has(id)) return;
          visible = true;
        }
        if (visible) out.push(node.id);
        return;
      }
    }
    if (
      (node.kind === 'table' || isContentControl(node)) &&
      (allNested ? reaches(node) : coveredBlockParagraphs(node, covered, knownIds))
    ) {
      out.push(node.id);
      return;
    }
    for (const child of node.children) walk(child);
  };
  walk(part.root);
  return out;
}
