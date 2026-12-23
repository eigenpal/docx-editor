/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// A merge can omit a blank paragraph without moving it. A later redo
// must check the paragraph that undo restored before hiding it again.
import {
  WML_NAMESPACE_URI,
  type OoxmlNode,
  type OoxmlParagraphNode,
} from '@docx-editor.dev/core/store';
import * as Y from 'yjs';
import type { LogicalId } from './identity.ts';
import type { PackageMaterializer } from './materialize.ts';
import type { DocumentRegistry } from './registry.ts';
import {
  childArrayOf,
  isElementRecord,
  isNodeMap,
  NODE_DELETED_FIELD,
  readNodeShell,
} from './schema.ts';
import type { SharedEffect } from './shared-effect.ts';
import { awaitingUpdates, mapEntry } from './yjs-items.ts';
import {
  deletedByStep,
  keepDetached,
  restoredByStep,
  type HistoryEdit,
} from './history-deleted-inline.ts';

const VERTICAL = Symbol('vertical cell markers');
const CHECKED = Symbol('checked blank cells');
const WIDER = Symbol('wider cell spans');
const COVERED = Symbol('cells and paragraphs omitted by a merge');
const OMITTED = Symbol('cells whose blank paragraphs a merge omits');
function include(holder: HistoryEdit, key: symbol, id: LogicalId): void {
  let ids = holder.meta.get(key) as Set<LogicalId> | undefined;
  if (!ids) holder.meta.set(key, (ids = new Set()));
  ids.add(id);
}

/**
 * w:gridSpan (CT_DecimalNumber, ECMA-376 Part 1 §17.4.17) defaults to one.
 * The merge writes the wider span before it removes the covered cells.
 * A column deletion can remove other cells in the same journal. Recording
 * the affected splice keeps those deliberate deletions separate.
 */
export function noteSpanChange(
  registry: DocumentRegistry,
  transaction: Y.Transaction,
  effect: Extract<SharedEffect, { kind: 'setAttribute' }>
): void {
  if (
    effect.qname.localName !== 'val' ||
    effect.qname.namespaceUri !== WML_NAMESPACE_URI ||
    Number(effect.value) <= 1
  )
    return;
  const id = effect.logicalId;
  const node = registry.schema.nodes.get(id);
  if (!isNodeMap(node) || readNodeShell(node).localName !== 'gridSpan') return;
  const span = registry.record(id);
  if (!span || !isElementRecord(span) || span.namespaceUri !== WML_NAMESPACE_URI) return;
  const previous = span.attributes.find(
    (a) => a.localName === 'val' && a.namespaceUri === WML_NAMESPACE_URI
  );
  // Match the table command's gridCount fallback. An invalid old span
  // still covers one column. The command bounds the new span before writing.
  const value = previous?.value;
  const oldSpan = value && /^\d{1,7}$/.test(value) ? Math.max(1, Number(value)) : 1;
  if (Number(effect.value) > oldSpan) include(transaction, WIDER, id);
}

function coveredBy(transaction: Y.Transaction, dropped: LogicalId, cell: LogicalId): void {
  let covered = transaction.meta.get(COVERED) as Map<LogicalId, LogicalId> | undefined;
  if (!covered) transaction.meta.set(COVERED, (covered = new Map()));
  covered.set(dropped, cell);
}

/** A blank first cell gives up its only paragraph to take the other cell's blocks.
 * A join earlier in this group can delete a paragraph in the same cell. Only count
 * the paragraph displaced by the move itself. */
export function noteDisplacedParagraph(
  registry: DocumentRegistry,
  transaction: Y.Transaction,
  children: readonly LogicalId[],
  effect: Extract<SharedEffect, { kind: 'spliceChildren' }>
): void {
  if (effect.deleteCount !== 1 || effect.start + 1 !== children.length || children.length > 2)
    return;
  const old = children[effect.start];
  if (!old || registry.kindOf(old) !== 'paragraph') return;
  if (effect.childLogicalIds.some((id) => id !== old && registry.kindOf(id) === 'paragraph')) {
    coveredBy(transaction, old, effect.parentLogicalId);
  }
}

/** Inserting a column can also widen a span. Its increase cannot justify
 * a removal across a w:tblGrid (CT_TblGrid, §17.4.48) change. */
export function gridChanged(transaction: Y.Transaction): void {
  transaction.meta.delete(WIDER);
}

/** Use the row's child IDs immediately before this splice, including earlier edits in this journal. */
export function noteCoveredCells(
  registry: DocumentRegistry,
  transaction: Y.Transaction,
  children: readonly LogicalId[],
  effect: Extract<SharedEffect, { kind: 'spliceChildren' }>
): void {
  const wider = transaction.meta.get(WIDER) as Set<LogicalId> | undefined;
  if (!wider?.size) return;
  // A lower row can get a fresh continuation at the start of the splice.
  // A row (w:tr, CT_Row, §17.4.78) also admits range markers between cells,
  // including w:bookmarkStart (CT_Bookmark, §17.13.6.2) and w:bookmarkEnd
  // (CT_MarkupRange, §17.13.6.1). One merge can use several splices.
  let cell = effect.childLogicalIds.find((id) => registry.kindOf(id) === 'tableCell');
  for (let at = effect.start - 1; !cell && at >= 0; at--) {
    const id = children[at];
    if (id && registry.kindOf(id) === 'tableCell') cell = id;
  }
  if (!cell) return;
  // w:tcPr (CT_TcPr, §17.4.69) comes first in w:tc (CT_Tc, §17.4.65).
  const nodes = registry.schema.nodes;
  const properties = childArrayOf(nodes.get(cell))?.get(0);
  const span =
    properties &&
    childArrayOf(nodes.get(properties))
      ?.toArray()
      .find((id) => wider.has(id));
  if (!span) return;
  for (let at = effect.start; at < effect.start + effect.deleteCount; at++) {
    const id = children[at];
    if (id && registry.kindOf(id) === 'tableCell') coveredBy(transaction, id, id);
  }
}

/** w:vMerge (CT_VMerge, §17.4.84) without w:val starts as a continuation.
 * Resolve the cell after the journal attaches the property to its parent. */
export function noteMergeProperty(transaction: Y.Transaction, id: LogicalId): void {
  include(transaction, VERTICAL, id);
}

/** Only remember a deletion the local step owns. A moved cell already has a survivor. */
export function captureCoveredCells(
  transaction: Y.Transaction,
  registry: DocumentRegistry,
  step: Y.UndoManager['undoStack'][number],
  moved: ReadonlySet<LogicalId> | undefined
): boolean {
  keepDetached(transaction, step);
  const covered = transaction.meta.get(COVERED) as Map<LogicalId, LogicalId> | undefined;
  // Mark the step at commit. Otherwise Yjs can skip an empty later step
  // and undo this merge before the session knows which cell it hides.
  const markers = transaction.meta.get(VERTICAL) as Set<LogicalId> | undefined;
  if (markers)
    for (const marker of markers) {
      const record = registry.record(marker);
      if (
        !record ||
        !isElementRecord(record) ||
        record.attributes.some((a) => a.localName === 'val' && a.value === 'restart')
      )
        continue;
      const properties = registry.parentOf(marker);
      const cell = properties && registry.parentOf(properties);
      if (cell && registry.kindOf(cell) === 'tableCell') include(step, OMITTED, cell);
    }
  if (covered)
    for (const [id, cell] of covered) {
      if (id !== cell && !moved?.has(cell)) continue;
      const node = registry.schema.nodes.get(id);
      if (!isNodeMap(node) || registry.replacedByOf(id)) continue;
      const item = mapEntry(node, NODE_DELETED_FIELD);
      if (
        item &&
        !item.deleted &&
        item.id.client === transaction.doc.clientID &&
        Y.isDeleted(step.insertions, item.id)
      )
        include(step, OMITTED, cell);
    }
  return step.meta.has(OMITTED);
}

/** Keep only the IDs of pre-existing cells, for as long as the history step survives. */
export function carryOmissions(
  from: HistoryEdit,
  to: HistoryEdit,
  created: ReadonlySet<string>
): boolean {
  const cells = from.meta.get(OMITTED) as Set<LogicalId> | undefined;
  if (!cells) return false;
  for (const id of cells) if (created.has(id)) cells.delete(id);
  if (!cells.size) return false;
  to.meta.set(OMITTED, cells);
  keepDetached(from, to);
  return true;
}

// Match cellIsBlank in tree-op-table-cell-shape.ts. An empty styled run can
// occupy a shared text position. Length alone cannot identify blank content.
// w:pPr (CT_PPr, §17.3.1.26), w:proofErr (CT_ProofErr, §17.13.8.1) and
// w:rPr (CT_RPr, §17.3.2.28) alone add no text to a w:p (CT_P, §17.3.1.22).
function blank(paragraph: OoxmlParagraphNode): boolean {
  return paragraph.children.every(
    (child) =>
      child.namespaceUri === WML_NAMESPACE_URI &&
      (child.localName === 'pPr' ||
        child.localName === 'proofErr' ||
        (child.kind === 'run' &&
          child.children.every(
            (part) => part.namespaceUri === WML_NAMESPACE_URI && part.localName === 'rPr'
          )))
  );
}

function safeToOmit(
  node: OoxmlNode | null,
  registry: DocumentRegistry,
  step: HistoryEdit,
  wasRemoved: (id: string) => boolean,
  removed: ReturnType<typeof deletedByStep>
): boolean {
  if (node?.kind !== 'tableCell') return false;
  const first = node.children[0];
  const start = first?.namespaceUri === WML_NAMESPACE_URI && first.localName === 'tcPr' ? 1 : 0;
  if (node.children.length <= start) return false;
  // The merge can omit one remaining paragraph. Every other block,
  // including a nested table, needs its own deletion in this step.
  let remaining = 0;
  for (let i = start; i < node.children.length; i++) {
    const block = node.children[i]!;
    // A removed control (w:sdt, CT_SdtBlock, §17.5.2.29) can also
    // return with paragraphs. Check all of its descendants.
    if (!wasRemoved(block.id)) {
      remaining++;
      if (remaining > 1 || block.kind !== 'paragraph') return false;
    }
    const stack: OoxmlNode[] = [block];
    while (stack.length) {
      const part = stack.pop()!;
      if (part.kind === 'paragraph') {
        if (!blank(part) && !restoredByStep(part, registry, step, wasRemoved, removed))
          return false;
      } else if (part.kind !== 'textValue') {
        for (const child of part.children) stack.push(child);
      }
    }
  }
  return true;
}

export function canOmitCells(
  step: HistoryEdit,
  view: PackageMaterializer,
  registry: DocumentRegistry,
  deletions: readonly string[] | undefined
): boolean {
  const cells = step.meta.get(OMITTED) as Set<LogicalId> | undefined;
  if (!cells) return true;
  // A detached editor still receives updates. Read its current view, even
  // when no editor port has requested a build since the latest update.
  if (registry.hasUnobservedWrites() || awaitingUpdates(registry.doc) || !view.current().ok)
    return false;
  // Each build expands a fresh set of dirty IDs. A repeated toolbar read
  // can reuse this step's decision without holding a previous view alive.
  let checks = step.meta.get(CHECKED) as WeakMap<ReadonlySet<LogicalId>, boolean> | undefined;
  const version = view.dirtyLogicalIds();
  const cached = checks?.get(version);
  if (cached !== undefined) return cached;
  if (!checks) step.meta.set(CHECKED, (checks = new WeakMap()));
  let coverage: ReturnType<typeof deletedByStep> | undefined;
  const deleted: ReturnType<typeof deletedByStep> = (client, from, to) =>
    (coverage ??= deletedByStep(registry.doc, step))(client, from, to);
  let removed: Set<string> | undefined;
  const wasRemoved = (id: string) => (removed ??= new Set(deletions)).has(id);
  for (const cell of cells) {
    const node = view.builtNode(cell);
    if (!safeToOmit(node, registry, step, wasRemoved, deleted)) {
      checks.set(version, false);
      return false;
    }
  }
  checks.set(version, true);
  return true;
}
