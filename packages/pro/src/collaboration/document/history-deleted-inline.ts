/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// Cell merges can share an undo step with an explicit deletion. Authorize
// only the content that the step actually removed. Undo can write the same
// logical content under new Yjs item IDs.
import { WML_NAMESPACE_URI, type OoxmlParagraphNode } from '@docx-editor.dev/core/store';
import * as Y from 'yjs';
import { asLogicalId, parseClientClock, type LogicalId } from './identity.ts';
import {
  deletedRunsOf,
  textDeletionsOf,
  withdrawnText,
  type DeletedRun,
} from './paragraph-text-deletions.ts';
import { textMarksOf } from './paragraph-text-marks.ts';
import { restoredHops } from './paragraph-text-strikes.ts';
import type { DocumentRegistry } from './registry.ts';
import { isElementRecord } from './schema.ts';
import { firstItem, structAt } from './yjs-items.ts';

const DETACHED = Symbol('contents of removed blocks in cells');

export interface HistoryEdit {
  readonly meta: Map<unknown, unknown>;
  readonly insertions?: unknown;
  readonly deletions?: unknown;
}

interface Detached {
  readonly nodes: Set<string>;
  readonly anchors: Set<string>;
  readonly text: DeletedRun[];
}

function detached(step: HistoryEdit): Detached | undefined {
  return step.meta.get(DETACHED) as Detached | undefined;
}

function embedId(doc: Y.Doc, item: { client: number; clock: number }): string | undefined {
  const content = structAt(doc, item)?.content;
  if (!(content instanceof Y.ContentEmbed)) return;
  const value: unknown = content.getContent()[0];
  if (value && typeof value === 'object' && 'n' in value && typeof value.n === 'string')
    return value.n;
}

/**
 * A removed block keeps its inline records. Text deletions identify letters,
 * but not inline nodes or the anchors of empty runs. Removing a nested row
 * (w:tr, CT_Row, §17.4.78) or column removes the cells, not their text.
 * Record that text as intervals too, without changing the shared deletion.
 * Read the old listings before the journal writes, once per affected node.
 */
export function noteRemovedBlocks(
  transaction: Y.Transaction,
  registry: DocumentRegistry,
  removed: readonly LogicalId[]
): void {
  if (!removed.length) return;
  const seen = new Set<LogicalId>();
  let saved: Detached | undefined;
  for (const id of removed) {
    const kind = registry.kindOf(id);
    const structural = kind === 'tableRow' || kind === 'tableCell';
    let parent = registry.parentOf(id);
    if (structural) {
      // Only a table inside a cell can return inside that cell on undo.
      if (kind === 'tableCell' && parent) parent = registry.parentOf(parent);
      if (parent) parent = registry.parentOf(parent);
    }
    if (!parent || registry.kindOf(parent) !== 'tableCell') continue;
    const stack = [id];
    while (stack.length) {
      const node = stack.pop()!;
      if (seen.has(node)) continue;
      seen.add(node);
      if (registry.kindOf(node) !== 'paragraph') {
        const shape = registry.nodeShape(node);
        if (shape && !shape.isText) for (const child of shape.children) stack.push(child);
        continue;
      }
      const text = registry.inline.textOf(node);
      if (!text) continue;
      const { identities, hidden, incoming } = registry.inline.viewOf(node).shown(text);
      const letters: string[] = [];
      function remember(key: string, identity: string | null | undefined): void {
        if (identity) {
          if (structural) letters.push(identity);
          return;
        }
        const item = parseClientClock(key);
        if (!item) return;
        const embed = embedId(transaction.doc, item);
        saved ??= { nodes: new Set(), anchors: new Set(), text: [] };
        if (embed) saved.nodes.add(embed);
        else saved.anchors.add(key);
      }
      identities.items.forEach((key, i) => {
        if (!hidden.has(i)) remember(key, identities.ids[i]);
      });
      for (const part of incoming)
        part.items.forEach((key, i) => remember(key, part.identities[i]));
      if (letters.length) {
        saved ??= { nodes: new Set(), anchors: new Set(), text: [] };
        for (const run of deletedRunsOf(letters)) saved.text.push(run);
      }
    }
  }
  if (saved) transaction.meta.set(DETACHED, saved);
}

export function keepDetached(from: HistoryEdit, to: HistoryEdit): void {
  const source = detached(from);
  if (!source) return;
  const prior = detached(to);
  if (!prior) to.meta.set(DETACHED, source);
  else if (prior !== source) {
    for (const node of source.nodes) prior.nodes.add(node);
    for (const key of source.anchors) prior.anchors.add(key);
    for (const run of source.text) prior.text.push(run);
  }
}

export function deletedByStep(doc: Y.Doc, step: HistoryEdit): ReturnType<typeof withdrawnText> {
  return withdrawnText(doc, step.deletions, detached(step)?.text);
}

// A merge can follow a deletion in the same step. A later undo
// can restore the same character under a different physical item.
export function restoredByStep(
  paragraph: OoxmlParagraphNode,
  registry: DocumentRegistry,
  step: HistoryEdit,
  wasRemoved: (id: string) => boolean,
  removed: ReturnType<typeof deletedByStep>
): boolean {
  const insertions = step.insertions as Parameters<typeof Y.isDeleted>[0] | undefined;
  const id = paragraph.id as LogicalId;
  const text = registry.inline.textOf(id);
  if (!insertions || !text) return false;
  const saved = detached(step);
  const restored = (
    key: string,
    source: LogicalId,
    identity: string | null | undefined,
    concealed = false
  ): boolean => {
    if (identity != null) {
      const original = parseClientClock(identity);
      if (!original) return false;
      const { client, clock } = original;
      // Undo of another participant's typing can leave its copy hidden.
      return (
        removed(client, clock, clock + 1) ||
        (concealed && textDeletionsOf(registry.doc).isDeleted(client, clock))
      );
    }
    // w:tab (CT_Empty, §17.3.3.32) and w:br (CT_Br, §17.3.3.1)
    // have no character identity. Undo can restore the same node under
    // a different Yjs item. A peer's replacement has a new node ID.
    const item = parseClientClock(key);
    if (!item) return false;
    const node = embedId(registry.doc, item);
    if (node) {
      if (wasRemoved(node) || saved?.nodes.has(node)) return true;
      // Deleting the last word can leave both proofing anchors in the
      // blank paragraph (w:proofErr, CT_ProofErr, §17.13.8.1).
      const record = registry.record(asLogicalId(node));
      return (
        !!record &&
        isElementRecord(record) &&
        record.namespaceUri === WML_NAMESPACE_URI &&
        record.localName === 'proofErr'
      );
    }
    if (Y.isDeleted(insertions, item) || saved?.anchors.has(key)) return true;
    const owner = source === id ? text : registry.inline.textOf(source);
    return (
      !!owner &&
      restoredHops(textMarksOf(registry.doc), item.client, item.clock).some(
        ([client, clock]) =>
          (Y.isDeleted(insertions, { client, clock }) ||
            saved?.anchors.has(client + ':' + clock)) &&
          structAt(registry.doc, { client, clock })?.parent === owner
      )
    );
  };
  // Most restored tables still hold the original runs. Prove that all
  // their items belong to this step without expanding each character.
  // Copies, hidden items and incoming text can require the complete view.
  if (text.length && !registry.inline.follow.hasIncoming(id)) {
    const marks = textMarksOf(registry.doc);
    let count = 0;
    for (let item = firstItem(text); item; item = item.right) {
      if (item.deleted || !item.countable) continue;
      const { client, clock } = item.id;
      const to = clock + item.length;
      if (item.content instanceof Y.ContentString) {
        if (
          marks.maybeMarked('move', client, clock, to) ||
          marks.maybeMarked('restore', client, clock, to) ||
          !removed(client, clock, to)
        )
          break;
      } else if (
        !(item.content instanceof Y.ContentEmbed) ||
        item.length !== 1 ||
        !restored(client + ':' + clock, id, null)
      )
        break;
      count += item.length;
    }
    if (count === text.length) return true;
  }
  const { identities, hidden, incoming } = registry.inline.viewOf(id).shown(text);
  if (identities.items.length !== text.length || (!text.length && !incoming.length)) return false;
  return (
    identities.items.every((key, i) => restored(key, id, identities.ids[i], hidden.has(i))) &&
    incoming.every(
      (part) =>
        part.items.length > 0 &&
        part.items.length === part.positions.length &&
        part.items.every((key, i) => restored(key, part.source, part.identities[i]))
    )
  );
}
