/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
/** A room in which one person is on a version that does not keep placeholder text of controls. */
import * as Y from 'yjs';
import {
  forgetPartialDeletion,
  partialDeletionsOf,
  type PartialDeletion,
} from '../document/control-partial-deletions.ts';
import { TEXT_DELETIONS_KEY, textDeletionsOf } from '../document/paragraph-text-deletions.ts';
import { prepareCollaborationServerDocument } from '../server-document.ts';
import type { Peer } from './document-field-peers.ts';
import { recordsOf } from './room-records-support.ts';

/** The deletions in controls that the session of this person remembers. */
const rememberedOf = (person: Peer): PartialDeletion[] =>
  [...partialDeletionsOf(recordsOf({ room: person })).values()].flatMap((controls) => [
    ...controls.values(),
  ]);

/**
 * Make the second person act as on an earlier version: their undo does not record that
 * placeholder text of the first one goes, and the removal of a control does not record the text
 * in it that the first one deleted before. Their updates pass a document that removes those
 * records while `isBesideText` is true. Returns the function that delivers all updates.
 */
export function deliverAsEarlier(
  first: Peer,
  second: Peer,
  isBesideText: () => boolean
): () => void {
  const records = recordsOf({ room: second });
  const between = new Y.Doc();
  prepareCollaborationServerDocument(between);
  const deletions = between.getMap(TEXT_DELETIONS_KEY);
  const send = (from: Y.Doc, to: Y.Doc): void =>
    Y.applyUpdate(to, Y.encodeStateAsUpdate(from, Y.encodeStateVector(to)), 'relay');
  send(second.ydoc, between);
  // An earlier version records only the text that its own edit deletes.
  const known = textDeletionsOf(records);
  const record = known.record.bind(known);
  known.record = (runs) =>
    record(
      runs.flatMap(({ client, from, to }) =>
        Array.from({ length: to - from }, (_, at) => from + at)
          .filter((clock) => !known.isDeleted(client, clock))
          .map((clock) => ({ client, from: clock, to: clock + 1 }))
      )
    );
  /** Records of the second person that name placeholder text of the first one beside text. */
  const strip = (): void => {
    if (!isBesideText()) return;
    const writerOf = (key: string): string => key.slice(1).split(':')[0]!;
    const writers = new Set([...deletions.keys()].map(writerOf));
    for (const [key, value] of [...deletions.entries()]) {
      const [author] = String(value).split(':');
      if (author !== writerOf(key) && writers.has(author!)) deletions.delete(key);
    }
  };
  return () => {
    for (let round = 0; round < 4; round += 1) {
      // An earlier version remembers no deletion, so it writes no placeholder text for it.
      for (const entry of rememberedOf(second)) forgetPartialDeletion(records, entry);
      send(second.ydoc, between);
      strip();
      send(between, first.ydoc);
      send(first.ydoc, between);
      send(between, second.ydoc);
    }
  };
}
