/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
import * as Y from 'yjs';
import { textDeletionsOf } from './paragraph-text-deletions.ts';
import { MAX_BEHIND } from './paragraph-text-identity.ts';
import type { MarkLookup } from './paragraph-text-marks.ts';
import type { Origin } from './paragraph-text-moves.ts';
import { NODE_DELETED_FIELD } from './schema.ts';
import { sameId, structAt } from './yjs-items.ts';

type Step = Y.UndoManager['undoStack'][number];

/**
 * A join moves b. A peer types K after b before seeing the join. A third
 * writer adopts K into the joined w:p (CT_P, ECMA-376 Part 1 §17.3.1.22)
 * and types ! after it. If the peer undoes K, the invisible copy still
 * holds ! in this paragraph when the join is undone.
 *
 * Include just that copy in the join's Undo. Existing readers can then
 * follow the deleted K back to b. Leave the later w:t (CT_Text, §17.3.3.31)
 * in its own writer's history. Check neighbors during the usual step walk.
 */
export function withdrawnAnchor(
  doc: Y.Doc,
  step: Step,
  marks: MarkLookup,
  moved: Y.Item,
  move: Origin
): Origin | null {
  const copy = moved.right;
  const edit = copy?.right;
  if (
    !copy ||
    copy.deleted ||
    !(copy.content instanceof Y.ContentString) ||
    !edit ||
    edit.deleted ||
    !(edit.content instanceof Y.ContentString) ||
    !sameId(copy.origin, moved.lastId) ||
    !sameId(edit.origin, copy.lastId) ||
    copy.length > MAX_BEHIND ||
    Y.isDeleted(step.insertions, copy.id) ||
    Y.isDeleted(step.insertions, edit.id)
  )
    return null;

  const { client, clock } = copy.id;
  const span = marks.origin('move', client, clock);
  if (
    !span ||
    span.firstClock !== clock ||
    span.length < copy.length ||
    marks.origin('move', client, clock + span.length - 1) !== span ||
    marks.origin('move', moved.id.client, moved.lastId.clock) !== move
  )
    return null;
  const anchor = marks.follow(client, clock);
  const after = marks.follow(edit.id.client, edit.id.clock);
  const previous = move.clock + moved.lastId.clock - move.firstClock;
  if (
    !anchor ||
    anchor.before ||
    anchor.identity !== `${move.client}:${previous}` ||
    !after ||
    after.before ||
    after.identity !== `${span.client}:${span.clock + copy.length - 1}`
  )
    return null;

  // An insertion inside KQ splits the copy into K and Q. Taking only
  // K would put Q before K on Redo. Verify both pieces before taking either.
  if (copy.length < span.length) {
    const rest = edit.right;
    if (
      !rest ||
      rest.deleted ||
      !(rest.content instanceof Y.ContentString) ||
      rest.id.client !== client ||
      rest.id.clock !== clock + copy.length ||
      rest.length + copy.length !== span.length ||
      !sameId(rest.origin, copy.lastId) ||
      Y.isDeleted(step.insertions, rest.id)
    )
      return null;
  }

  // An explicit deletion can hide the same text while the original
  // remains live. That deletion owns its own restoration.
  const source = structAt(doc, span);
  const at = source?.origin;
  const until = span.clock + span.length;
  if (
    !source?.deleted ||
    source.id.clock !== span.clock ||
    source.length !== span.length ||
    !at ||
    at.client !== move.client ||
    at.clock !== previous ||
    !Y.isDeleted(step.deletions, at) ||
    marks.maybeMarked('move', span.client, span.clock, until) ||
    marks.maybeMarked('restore', span.client, span.clock, until) ||
    !textDeletionsOf(doc).isDeleted(span.client, span.clock, until)
  )
    return null;

  // Only the join that restores the source paragraph can remove the copy.
  const text = source.parent;
  if (!(text instanceof Y.Text) || text === moved.parent || structAt(doc, at)?.parent !== text)
    return null;
  const record = text.parent;
  if (!(record instanceof Y.Map) || record.get(NODE_DELETED_FIELD) !== true) return null;
  const removed = record._map.get(NODE_DELETED_FIELD);
  return removed && !removed.deleted && Y.isDeleted(step.insertions, removed.id) ? span : null;
}
