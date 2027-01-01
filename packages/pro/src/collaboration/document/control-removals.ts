/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
/**
 * Whether one edit removed a content control in run content (`CT_SdtRun`, ECMA-376 Part 1
 * §17.5.2.31), and did not only empty it.
 *
 * An edit that only empties a control writes its placeholder text (`w:showingPlcHdr`, §17.5.2.39).
 * An edit that removes it deletes a range from text in front of the control to text behind it,
 * with one deletion record. That record does not have to name the text that others deleted in the
 * control before: a participant on an earlier version leaves it out, and after an Enter it stands
 * in another paragraph. So the text on both sides of the control tells it.
 *
 * One record can also name text on both sides and leave the control: one that replaces each match
 * of a search does. So the record must name the nearest text on each side that was still there,
 * and its author must not have deleted text in the control after it.
 */
import type * as Y from 'yjs';
import type { Place } from './control-partial-deletions.ts';
import { parseClientClock } from './identity.ts';
import { textDeletionsOf } from './paragraph-text-deletions.ts';
import { itemIdentity } from './paragraph-text-identity.ts';
import type { DocumentRegistry } from './registry.ts';
import { firstItem } from './yjs-items.ts';

/** The first and the last place of something in the order of the text. */
interface Span {
  from: number;
  to: number;
}

interface ReadText {
  /** Where each identity stands, with all its copies. */
  readonly places: ReadonlyMap<string, Span>;
  /** The records that deleted the character at each place, or null for one that is still there. */
  readonly records: readonly (readonly string[] | null)[];
}

const widen = (span: Span | undefined, at: number): Span =>
  span ? { from: Math.min(span.from, at), to: Math.max(span.to, at) } : { from: at, to: at };

/** The client that wrote a deletion record, and its clock then. */
const authorOf = (key: string) => parseClientClock(key.slice(1));

/** Reads each text one time, so make a new one after each write. */
export class ControlRemovals {
  private readonly texts = new Map<Y.Text, ReadText>();

  constructor(private readonly registry: DocumentRegistry) {}

  /** Whether one record deleted the text around `inside`, which is the text of one control. */
  isRemoved(text: Y.Text, inside: readonly Place[]): boolean {
    const { places, records } = this.read(text);
    let held: Span | undefined;
    for (const { client, clock } of inside) {
      const found = places.get(`${client}:${clock}`);
      if (found) held = widen(widen(held, found.from), found.to);
    }
    if (!held) return false;
    const beside = (start: number, step: 1 | -1): Set<string> => {
      const keys = new Set<string>();
      for (let at = start; records[at]; at += step) for (const key of records[at]!) keys.add(key);
      return keys;
    };
    const after = beside(held.to + 1, 1);
    const around = [...beside(held.from - 1, -1)].filter((key) => after.has(key));
    if (around.length === 0) return false;
    /** The clock of the last record in the control, by its author. */
    const last = new Map<number, number>();
    for (const keys of records.slice(held.from, held.to + 1))
      for (const key of keys ?? []) {
        const author = authorOf(key);
        if (author) last.set(author.client, Math.max(last.get(author.client) ?? 0, author.clock));
      }
    return around.some((key) => {
      const author = authorOf(key);
      return author !== null && (last.get(author.client) ?? 0) <= author.clock;
    });
  }

  private read(text: Y.Text): ReadText {
    const known = this.texts.get(text);
    if (known) return known;
    const deletions = textDeletionsOf(this.registry.doc);
    const places = new Map<string, Span>();
    const records: (readonly string[] | null)[] = [];
    for (let item = firstItem(text); item; item = item.right) {
      if (!item.countable) continue;
      for (let offset = 0; offset < item.length; offset += 1) {
        const identity = itemIdentity(text, item, offset);
        places.set(identity, widen(places.get(identity), records.length));
        const place = parseClientClock(identity);
        const keys = place ? deletions.recordsOf(place.client, place.clock) : [];
        records.push(item.deleted || keys.length > 0 ? keys : null);
      }
    }
    const read = { places, records };
    this.texts.set(text, read);
    return read;
  }
}
