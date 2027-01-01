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
 */
import type * as Y from 'yjs';
import type { Place } from './control-partial-deletions.ts';
import { parseClientClock } from './identity.ts';
import { textDeletionsOf } from './paragraph-text-deletions.ts';
import { itemIdentity } from './paragraph-text-identity.ts';
import type { DocumentRegistry } from './registry.ts';
import { firstItem } from './yjs-items.ts';

/** The first and the last character, in the order of the text, that one record names. */
interface Span {
  from: number;
  to: number;
}

interface ReadText {
  /** Where each identity stands, with all its copies. */
  readonly places: ReadonlyMap<string, Span>;
  readonly records: readonly Span[];
}

const widen = (span: Span | undefined, at: number): Span =>
  span ? { from: Math.min(span.from, at), to: Math.max(span.to, at) } : { from: at, to: at };

/** Reads each text one time, so make a new one after each write. */
export class ControlRemovals {
  private readonly texts = new Map<Y.Text, ReadText>();

  constructor(private readonly registry: DocumentRegistry) {}

  /** Whether one record names text on both sides of `inside`, which is the text of one control. */
  isRemoved(text: Y.Text, inside: readonly Place[]): boolean {
    const { places, records } = this.read(text);
    let held: Span | undefined;
    for (const { client, clock } of inside) {
      const found = places.get(`${client}:${clock}`);
      if (found) held = widen(widen(held, found.from), found.to);
    }
    if (!held) return false;
    const { from, to } = held;
    return records.some((record) => record.from < from && record.to > to);
  }

  private read(text: Y.Text): ReadText {
    const known = this.texts.get(text);
    if (known) return known;
    const deletions = textDeletionsOf(this.registry.doc);
    const places = new Map<string, Span>();
    const records = new Map<string, Span>();
    let at = 0;
    for (let item = firstItem(text); item; item = item.right) {
      if (!item.countable) continue;
      for (let offset = 0; offset < item.length; offset += 1, at += 1) {
        const identity = itemIdentity(text, item, offset);
        places.set(identity, widen(places.get(identity), at));
        const place = parseClientClock(identity);
        if (!place || !deletions.isDeleted(place.client, place.clock)) continue;
        for (const key of deletions.recordsOf(place.client, place.clock))
          records.set(key, widen(records.get(key), at));
      }
    }
    const read = { places, records: [...records.values()] };
    this.texts.set(text, read);
    return read;
  }
}
