/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
/**
 * A tracked deletion strikes only the characters its author saw.
 *
 * A strike is a formatting attribute over a range of the shared text (`paragraph-text-revisions.ts`),
 * and Yjs gives a character inserted inside a formatted range the range's attributes. So text a
 * peer typed in a run while another peer struck the run became part of the deletion, though its
 * author typed it and the deleting author never saw it: it showed struck, an accept removed it,
 * and the typing that came after it went past the strike, away from the text it continued.
 *
 * So a strike records what it saw, in `s` next to the revision: for each client that wrote
 * characters in the struck range, one past the last clock of them. A client's clocks only grow
 * and a peer receives each client's updates in order, so a character of the range has a clock
 * below that bound, and a character inserted there later, by a peer that had not seen the
 * strike or by an undo, has one at or above it. Reading leaves that character out of the
 * strike. Typing never lands inside a deletion, so no character its author meant to strike
 * is left out. A strike without `s`, as one an older release or an insert wrote, covers every
 * character inside it, as before.
 *
 * An undo puts a deleted character back as a new item, with a clock no strike saw, and marks
 * it with the identity of the character it replaces (`paragraph-text-restore.ts`). So the
 * reader resolves a character through those restore marks before it compares the clock with
 * `s`. An accept of a tracked deletion deletes its characters, and the undo of the accept
 * puts them back inside the strike that saw them: they read as the same deletion, with its
 * author and date. A character that an undo puts back where a peer struck around its place
 * after the deletion, which the strike's author never saw, is taken out of that strike by a
 * decision record (`paragraph-text-restored-strikes.ts`).
 *
 * The text element is one attribute with its identity, so a peer that rewrote it without
 * seeing a concurrent strike or reject, as a run split does, left live text (`w:t`) in a
 * deletion or deleted text (`w:delText`) outside one. So the reader also gives each character
 * the text element that the strikes over it call for (`textForStrikes`).
 */
import * as Y from 'yjs';
import { firstItem } from './yjs-items.ts';
import { MAX_MARK_CHAIN, textMarksOf, type TextMarks } from './paragraph-text-marks.ts';
import { textDecisionsOf, type TextDecisions } from './paragraph-text-decisions.ts';
import { isRecord, MAX_JSON_DEPTH } from './paragraph-text-codec.ts';
import {
  OUTSIDE_REVISIONS,
  parseJson,
  revisionWrapperName,
  REVISION_PREFIX,
  SUPERSEDED_KEY,
  supersededKeys,
} from './paragraph-text-revisions.ts';

/** The field of a revision value that records what a strike saw. */
export const STRIKE_SEEN_FIELD = 's';

/** How many clients one strike records; a strike over more records none and covers all. */
const MAX_SEEN_CLIENTS = 256;

const STRIKES = new Set(['del', 'moveFrom']);
const CLIENT = /^\d{1,16}$/;

type Attributes = Readonly<Record<string, unknown>>;

/** What a strike saw: one past the last clock of each client, or null to cover everything. */
type Seen = ReadonlyMap<number, number> | null;

const parsed = new Map<string, Seen>();
const MAX_PARSED = 4096;

/** What a revision value says its strike saw, or null when it is no strike that records it. */
function seenOf(value: unknown): Seen {
  if (typeof value !== 'string' || !value.includes(`"${STRIKE_SEEN_FIELD}":`)) return null;
  const cached = parsed.get(value);
  if (cached !== undefined) return cached;
  let seen: Map<number, number> | null = null;
  const data = parseJson(value);
  const field = isRecord(data) ? data[STRIKE_SEEN_FIELD] : undefined;
  // Only a strike records what it saw: a record on any other revision value is ignored.
  if (isRecord(field) && Object.keys(field).length <= MAX_SEEN_CLIENTS && isStrike(data)) {
    seen = new Map();
    for (const [client, clock] of Object.entries(field)) {
      if (!CLIENT.test(client) || !Number.isSafeInteger(clock) || (clock as number) < 0) {
        seen = null;
        break;
      }
      seen.set(Number(client), clock as number);
    }
  }
  if (parsed.size >= MAX_PARSED) parsed.clear();
  parsed.set(value, seen);
  return seen;
}

/** The items a character stood in, as client and clock pairs: its own item first. */
export type Hops = readonly (readonly [number, number])[];

/**
 * The items the character `client:clock` stood in: its own, then each item an undo or redo
 * put back replaced, through replace marks and restore marks (`paragraph-text-restore.ts`).
 * A strike records the items its author saw by their own IDs, so it saw the character when
 * it saw any of them.
 */
export function restoredHops(marks: TextMarks | null, client: number, clock: number): Hops {
  const hops: [number, number][] = [[client, clock]];
  if (!marks) return hops;
  for (let depth = 0; depth < MAX_MARK_CHAIN; depth += 1) {
    const replaced = marks.origin('replace', client, clock);
    const restored = marks.origin('restore', client, clock);
    // The restore mark names the identity, which can skip items between: it is one more item
    // the character stood in, and the walk goes on through the direct one when it is known.
    if (replaced && restored) {
      hops.push([restored.client, restored.clock + clock - restored.firstClock]);
    }
    const origin = replaced ?? restored;
    if (!origin) break;
    const nextClient = origin.client;
    const nextClock = origin.clock + clock - origin.firstClock;
    if (nextClient === client && nextClock === clock) break;
    client = nextClient;
    clock = nextClock;
    hops.push([client, clock]);
  }
  return hops;
}

/**
 * Whether the strike a revision value records saw a character that stood in `hops`, or null
 * when the value is no strike that records what it saw.
 */
export function strikeSees(value: unknown, hops: Hops): boolean | null {
  const seen = seenOf(value);
  if (!seen) return null;
  for (const [client, clock] of hops) if (clock < (seen.get(client) ?? 0)) return true;
  return false;
}

/** Whether a revision value is a strike: a tracked deletion or the source of a move. */
function isStrike(value: unknown): boolean {
  const data = typeof value === 'string' ? parseJson(value) : value;
  const element = isRecord(data) ? data.e : undefined;
  return isRecord(element) && element.n === undefined && STRIKES.has(element.l as string);
}

/**
 * Whether the revision `key` sits around one of the wrappers of a `w` value, as `placeRevisions`
 * places it: a wrapper whose `r` does not name it. A link or simple field holds every revision
 * inside unless its `x` names it.
 */
function aroundWrapper(wrap: unknown, key: string): boolean {
  const data = parseJson(wrap);
  if (!Array.isArray(data)) return false;
  const id = key.slice(REVISION_PREFIX.length);
  const names = (list: unknown) => Array.isArray(list) && list.includes(id);
  return data.some((entry) => {
    if (!isRecord(entry) || names(entry.r)) return false;
    const link = entry.n === undefined && OUTSIDE_REVISIONS.has(entry.l as string);
    return !link || names(entry.x);
  });
}

/** The new strikes in `changes` that sit around a wrapper of the characters, `wrap` their `w`. */
function strikesAroundWrapper(
  changes: Readonly<Record<string, string | null>>,
  wrap: string | undefined
): string[] {
  const out: string[] = [];
  for (const [key, value] of Object.entries(changes)) {
    if (!key.startsWith(REVISION_PREFIX) || value === null || !isStrike(value)) continue;
    if (aroundWrapper(wrap, key)) out.push(key);
  }
  return out;
}

const NONE: ReadonlySet<string> = new Set();

/**
 * Each changed position of a paragraph with the strikes that record nothing there, for
 * `recordStrikesSeen`: a strike around a whole wrapper of the position, and that strike on a
 * position right beside such a wrapper.
 *
 * A tracked deletion writes an inline content control (`w:sdt`, CT_SdtRun, ECMA-376 Part 1
 * §17.5.2.31) that it removes whole inside one `w:del` (CT_RunTrackChange, §17.13.5.14). Text a
 * peer types inside the control at the same time must join that strike. Left out of it, the
 * text splits the control into `w:sdt` copies that share one `w:id`, which must identify one
 * control (CT_SdtPr, §17.5.2.18). Text typed at an edge of the control can take the attributes
 * of the struck character beside the control, so that character records nothing either. The
 * rest of the struck text records what it saw, as before.
 */
export function withUnrecordedStrikes<
  T extends {
    readonly position: number;
    readonly changes: Readonly<Record<string, string | null>>;
    readonly wrap: string | undefined;
  },
>(entries: readonly T[]): (T & { readonly unrecorded: ReadonlySet<string> })[] {
  const around = entries.map((entry) => strikesAroundWrapper(entry.changes, entry.wrap));
  // One set for each list of keys, so the writer groups positions with equal sets into one run.
  const shared = new Map<string, ReadonlySet<string>>();
  const interned = (keys: Set<string>): ReadonlySet<string> => {
    const name = [...keys].sort().join('\n');
    let set = shared.get(name);
    if (!set) shared.set(name, (set = keys));
    return set;
  };
  return entries.map((entry, index) => {
    let keys: Set<string> | null = around[index]!.length > 0 ? new Set(around[index]) : null;
    for (const side of [index - 1, index + 1]) {
      const other = entries[side];
      if (!other || Math.abs(other.position - entry.position) !== 1) continue;
      for (const key of around[side]!) {
        if (entry.changes[key] !== undefined && entry.changes[key] !== null)
          (keys ??= new Set()).add(key);
      }
    }
    return { ...entry, unrecorded: keys ? interned(keys) : NONE };
  });
}

/**
 * `changes` for a format over characters of the given clients and clocks, with what each new
 * strike saw recorded in it. Removals and other attributes are kept as they are.
 *
 * A strike that `unrecorded` names records nothing, so it covers every character inside it, as
 * a strike without a record always did (`withUnrecordedStrikes`).
 */
export function recordStrikesSeen(
  changes: Readonly<Record<string, string | null>>,
  characters: readonly { readonly client: number; readonly clock: number }[],
  unrecorded: ReadonlySet<string> = new Set()
): Record<string, string | null> {
  let out: Record<string, string | null> | null = null;
  let seen: Record<string, number> | null = null;
  for (const [key, value] of Object.entries(changes)) {
    if (!key.startsWith(REVISION_PREFIX) || value === null || !isStrike(value)) continue;
    if (unrecorded.has(key)) continue;
    const data = parseJson(value) as Record<string, unknown>;
    if (data[STRIKE_SEEN_FIELD] !== undefined) continue;
    if (!seen) {
      const bounds = new Map<number, number>();
      for (const { client, clock } of characters) {
        if (client < 0) continue;
        bounds.set(client, Math.max(bounds.get(client) ?? 0, clock + 1));
      }
      if (bounds.size === 0 || bounds.size > MAX_SEEN_CLIENTS) return { ...changes };
      seen = {};
      for (const client of [...bounds.keys()].sort((a, b) => a - b)) {
        seen[client] = bounds.get(client)!;
      }
    }
    out ??= { ...changes };
    out[key] = JSON.stringify({ ...data, [STRIKE_SEEN_FIELD]: seen });
  }
  return out ?? { ...changes };
}

/**
 * Attributes for inserted characters: a strike they take keeps no record of what it saw, so it
 * covers them. An insert writes its attributes, so it never takes a strike by accident.
 *
 * A strike the characters only carry on from their left, which `b` names as one they do not
 * belong to, keeps its value. Another value would write a marker for it over them and restore
 * it after them, and a decision a peer makes on it at the same time would not reach those
 * markers: the strike would stay on the characters after them.
 */
export function withoutStrikesSeen<T extends Attributes>(attributes: T): T {
  let out: Record<string, unknown> | null = null;
  let left: Set<string> | null = null;
  for (const [key, value] of Object.entries(attributes)) {
    if (!key.startsWith(REVISION_PREFIX) || seenOf(value) === null) continue;
    left ??= supersededKeys(attributes[SUPERSEDED_KEY]);
    if (left.has(key)) continue;
    const { [STRIKE_SEEN_FIELD]: _seen, ...rest } = parseJson(value) as Record<string, unknown>;
    out ??= { ...attributes };
    out[key] = JSON.stringify(rest);
  }
  return (out ?? attributes) as T;
}

/** The strikes in `attributes` that saw none of the items a character stood in. */
function unseenStrikes(attributes: Attributes, hops: Hops): string[] | null {
  let keys: string[] | null = null;
  for (const key in attributes) {
    if (key.startsWith(REVISION_PREFIX) && strikeSees(attributes[key], hops) === false) {
      (keys ??= []).push(key);
    }
  }
  return keys;
}

/** How many characters from `clock` on in an item of `client` one strike set treats alike. */
function sameUntil(attributes: Attributes, client: number, clock: number, end: number): number {
  let until = end;
  for (const key in attributes) {
    if (!key.startsWith(REVISION_PREFIX)) continue;
    const bound = seenOf(attributes[key])?.get(client) ?? 0;
    if (bound > clock && bound < until) until = bound;
  }
  return until;
}

type DeltaOp = { insert: unknown; attributes?: Record<string, unknown> };

/** The attribute that holds a character's text element, as `paragraph-text.ts` writes it. */
const TEXT_KEY = 't';
/** The live text element of each deleted one, as compact data: `w:t` is the slot's default. */
const LIVE_ELEMENT: Readonly<Record<string, Readonly<Record<string, string>>>> = {
  delText: {},
  delInstrText: { l: 'instrText', k: 'instrText' },
};

/**
 * `attributes` without the strikes `keys` names. The text element then follows the strikes
 * left (`textForStrikes`), so a character left in no strike reads live text.
 */
function outOfStrikes(
  attributes: Record<string, unknown>,
  keys: readonly string[]
): Record<string, unknown> {
  const own = { ...attributes };
  for (const key of keys) delete own[key];
  return own;
}

/** The deleted text element of each live one, as compact data. */
const DELETED_ELEMENT: Readonly<Record<string, Readonly<Record<string, string>>>> = {
  t: { l: 'delText', k: 'deletedText' },
  instrText: { l: 'delInstrText' },
};

/** The longest text element value the reader reads: one a writer encodes is far shorter. */
const MAX_TEXT_VALUE = 1 << 16;

/**
 * `attributes` with the text element that the character's strikes call for, or `attributes`
 * itself when it already has that element. A character in a tracked deletion (`w:del`,
 * CT_RunTrackChange, ECMA-376 Part 1 §17.13.5.14) reads deleted text (`w:delText`, CT_Text,
 * §17.3.3.7) or a deleted field code (`w:delInstrText`, §17.16.13). A character in no strike
 * reads live text (`w:t`, or `w:instrText`, §17.16.23). The source of a move (`w:moveFrom`)
 * holds live text, so it changes nothing.
 */
function textForStrikes(attributes: Record<string, unknown>): Record<string, unknown> {
  let deletion = false;
  let strike = false;
  // A strike the character only carries on from its left, which `b` names, does not hold it,
  // and a value the decoder does not read as a revision writes no deletion.
  let superseded: Set<string> | null = null;
  let read = 0;
  for (const key in attributes) {
    const name = revisionWrapperName(key, attributes[key]);
    if (name === null) continue;
    superseded ??= supersededKeys(attributes[SUPERSEDED_KEY]);
    if (superseded.has(key)) continue;
    // A character shows no more revisions than a wrapper chain holds (`readRevisions`).
    if ((read += 1) > MAX_JSON_DEPTH) break;
    if (!STRIKES.has(name)) continue;
    strike = true;
    if (name === 'del') deletion = true;
  }
  const value = attributes[TEXT_KEY];
  if (typeof value !== 'string' || value.length > MAX_TEXT_VALUE) return attributes;
  const text = parseJson(value);
  if (!isRecord(text) || text.n !== undefined) return attributes;
  const name = typeof text.l === 'string' ? text.l : 't';
  let element: Readonly<Record<string, string>> | undefined;
  if (deletion && Object.hasOwn(DELETED_ELEMENT, name)) {
    // Only a field code is deleted as `w:delInstrText`; other `w:instrText` data stays.
    if (name === 'instrText' && text.k !== 'instrText') return attributes;
    element = DELETED_ELEMENT[name];
  } else if (!strike && Object.hasOwn(LIVE_ELEMENT, name)) {
    element = LIVE_ELEMENT[name];
  }
  if (!element) return attributes;
  const { l: _name, k: _kind, ...rest } = text;
  return { ...attributes, [TEXT_KEY]: JSON.stringify({ ...rest, ...element }) };
}

/** The revisions in `attributes` that a decision took the character `client:clock` out of. */
function decidedRevisions(
  decisions: TextDecisions,
  keys: readonly string[],
  client: number,
  clock: number
): string[] | null {
  let out: string[] | null = null;
  for (const key of keys) if (decisions.decided(key, client, clock)) (out ??= []).push(key);
  return out;
}

/** The keys of two lists, or either alone. */
function joined(left: string[] | null, right: string[] | null): string[] | null {
  if (!left) return right;
  if (!right) return left;
  return [...new Set([...left, ...right])].sort();
}

/**
 * A paragraph text's delta, as `Y.Text#toDelta` gives it, with every character left out of the
 * strikes that did not see it, and out of each revision a decision took it out of
 * (`paragraph-text-decisions.ts`).
 */
export function sharedDelta(text: Y.Text): DeltaOp[] {
  return readShared(text).ops;
}

/**
 * `sharedDelta`, and whether it left a character out of a strike: then the delta differs from
 * the attributes Yjs compares an insert with.
 */
export function readShared(text: Y.Text): { ops: DeltaOp[]; leftOut: boolean } {
  let leftOut = false;
  const ops: DeltaOp[] = [];
  const current: Record<string, unknown> = {};
  let attributes: Record<string, unknown> | null = null;
  const attributesNow = (): Record<string, unknown> => (attributes ??= { ...current });
  let hasStrikesSeen = false;
  // The restore marks, read once a strike records what it saw.
  let restores: TextMarks | null = null;
  const recorded = text.doc ? textDecisionsOf(text.doc) : null;
  const decisions = recorded && !recorded.empty ? recorded : null;
  // The revisions of the current attributes that a record names, read again after a marker.
  let decidable: string[] | null = null;
  const decidableNow = (): string[] => {
    if (decidable) return decidable;
    decidable = [];
    for (const key in current) {
      if (key.startsWith(REVISION_PREFIX) && decisions!.names(key)) decidable.push(key);
    }
    return decidable;
  };
  // The attributes object the last string op was packed with, to pack the next one into it.
  let packed: Record<string, unknown> | null = null;
  // One object for each attributes object read, so equal ops still pack.
  const elements = new Map<Record<string, unknown>, Record<string, unknown>>();
  const withElement = (given: Record<string, unknown>): Record<string, unknown> => {
    let own = elements.get(given);
    if (!own) {
      own = textForStrikes(given);
      // The text element differs from the attributes Yjs compares an insert with.
      if (own !== given) leftOut = true;
      elements.set(given, own);
    }
    return own;
  };
  const push = (insert: unknown, given: Record<string, unknown>): void => {
    const own = withElement(given);
    const op: DeltaOp = { insert };
    if (Object.keys(own).length > 0) op.attributes = own;
    ops.push(op);
    packed = null;
  };
  // One object for each set of strikes left out of the same attributes, so equal ops pack.
  let left = new Map<string, Record<string, unknown>>();
  const minus = (keys: readonly string[]): Record<string, unknown> => {
    leftOut = true;
    const joined = keys.join('\n');
    let own = left.get(joined);
    if (!own) left.set(joined, (own = outOfStrikes(attributesNow(), keys)));
    return own;
  };
  const pushString = (str: string, given: Record<string, unknown>): void => {
    const own = withElement(given);
    const last = ops.at(-1);
    // No format marker since the op before, or the same strikes left out: one insert, as
    // `toDelta` packs it.
    if (last && packed === own) last.insert = (last.insert as string) + str;
    else {
      push(str, own);
      packed = own;
    }
  };
  for (let item = firstItem(text); item; item = item.right) {
    if (item.deleted) continue;
    const content = item.content;
    if (content instanceof Y.ContentFormat) {
      if (content.value === null) delete current[content.key];
      else current[content.key] = content.value;
      if (!hasStrikesSeen && seenOf(content.value) !== null) {
        hasStrikesSeen = true;
        restores = text.doc ? textMarksOf(text.doc) : null;
      }
      attributes = null;
      decidable = null;
      left = new Map();
      continue;
    }
    const { client, clock } = item.id;
    const deciding = decisions && decidableNow().length > 0 ? decisions : null;
    if (content instanceof Y.ContentString) {
      const str = content.str;
      if (!hasStrikesSeen && !deciding) {
        pushString(str, attributesNow());
        continue;
      }
      // A restore mark can end at any character, as a record can, so either is read one
      // character at a time.
      const restored =
        restores !== null &&
        (restores.maybeMarked('restore', client, clock, clock + str.length) ||
          restores.maybeMarked('replace', client, clock, clock + str.length));
      for (let at = 0; at < str.length;) {
        const hops: Hops = restored
          ? restoredHops(restores, client, clock + at)
          : [[client, clock + at]];
        const unseen = hasStrikesSeen ? unseenStrikes(attributesNow(), hops) : null;
        const decided = deciding
          ? decidedRevisions(deciding, decidableNow(), client, clock + at)
          : null;
        const until =
          deciding || restored
            ? at + 1
            : sameUntil(attributesNow(), client, clock + at, clock + str.length) - clock;
        const out = joined(unseen, decided);
        pushString(str.slice(at, until), out ? minus(out) : attributesNow());
        at = until;
      }
      continue;
    }
    if (content instanceof Y.ContentEmbed || content instanceof Y.ContentType) {
      const hops = restoredHops(restores, client, clock);
      const unseen = hasStrikesSeen ? unseenStrikes(attributesNow(), hops) : null;
      const decided = deciding ? decidedRevisions(deciding, decidableNow(), client, clock) : null;
      const out = joined(unseen, decided);
      push(content.getContent()[0], out ? minus(out) : { ...attributesNow() });
    }
  }
  return { ops, leftOut };
}
