/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
/**
 * Keep the formatting of text that a peer typed after text that an undo removes.
 *
 * Typed text reads the run properties (`w:rPr`, ECMA-376 Part 1 §17.3.2.28) of the text before
 * it from that text's own formatting markers. An undo deletes those markers together with the
 * text, and the peer's text then showed the formatting of whatever stands further left.
 * Formatting that a step put on existing text is not kept: the undo takes it back.
 *
 * The control around the text (`w:sdt`, §17.5.2.31) is also such a marker. The one of placeholder
 * text says `w:showingPlcHdr` (§17.5.2.39), and the next letter typed in the control then deletes
 * all its text. So the peer's text keeps a control without that flag.
 */
import * as Y from 'yjs';
import { isFormattingKey, isRunIdentityKey } from './paragraph-text.ts';
import { structAt } from './yjs-items.ts';

/** The attributes that text typed after a step's own text reads from the step's markers. */
export interface TypedFormat {
  readonly text: Y.Text;
  readonly held: ReadonlyMap<Y.Item, ReadonlyMap<string, unknown>>;
}

/** The format key that holds the wrappers around a run, such as an inline `w:sdt`. */
const KEY_WRAP = 'w';
/** The format key that names the `w:r` of a character. */
const KEY_RUN = 'r';
const PROMPT_FLAG = 'showingPlcHdr';

const isKept = (key: string): boolean =>
  isFormattingKey(key) || isRunIdentityKey(key) || key === KEY_WRAP;

/** Whether `now` is the wrapper `before` of the same text, with only `w:showingPlcHdr` added. */
function addsPromptFlag(before: unknown, now: unknown): boolean {
  if (typeof before !== 'string' || typeof now !== 'string' || !now.includes(PROMPT_FLAG))
    return false;
  const withoutFlag = (wrap: string): string =>
    JSON.stringify(
      JSON.parse(wrap, (_key, value: unknown) =>
        Array.isArray(value)
          ? value.filter((child: { l?: unknown } | null) => child?.l !== PROMPT_FLAG)
          : value
      )
    );
  return (
    before !== now && !before.includes(PROMPT_FLAG) && withoutFlag(now) === withoutFlag(before)
  );
}

/**
 * The step's own text, the markers that open it, and every item that was inserted behind them. Text
 * that replaces the step's text stands between those markers and the deleted text.
 */
function itemsBehind(doc: Y.Doc, text: Y.Text, wrote: (item: Y.Item) => boolean): Set<Y.Item> {
  const behind = new Set<Y.Item>();
  /** Markers of the step with no text of the step yet, and what was inserted behind them. */
  let opening = new Set<Y.Item>();
  for (let item = text._start; item; item = item.right) {
    const origin = item.origin && structAt(doc, item.origin);
    const follows = (items: ReadonlySet<Y.Item>): boolean => !!origin && items.has(origin);
    if (wrote(item)) {
      if (item.countable) {
        for (const marker of opening) behind.add(marker);
        opening = new Set();
        behind.add(item);
      } else if (item.content instanceof Y.ContentFormat && item.content.value !== null)
        opening.add(item);
    } else if (follows(opening)) opening.add(item);
    // The markers format text that was there before the step.
    else if (item.countable) opening = new Set();
    if (follows(behind)) behind.add(item);
  }
  return behind;
}

/** What text that others typed after the text of `insertions` reads, before it is undone. */
export function typedFormats(
  doc: Y.Doc,
  texts: Iterable<Y.Text>,
  insertions: unknown
): TypedFormat[] {
  // A step's insertions are a delete set, the sorted ID ranges that Yjs uses for both.
  const wrote = ({ id }: Y.Item): boolean =>
    insertions !== undefined && Y.isDeleted(insertions as Parameters<typeof Y.isDeleted>[0], id);
  const out: TypedFormat[] = [];
  for (const text of texts) {
    const held = new Map<Y.Item, ReadonlyMap<string, unknown>>();
    const behind = itemsBehind(doc, text, wrote);
    const current = new Map<string, { value: unknown; own: boolean }>();
    for (let item = text._start; item; item = item.right) {
      const own = wrote(item);
      if (item.deleted) continue;
      if (item.content instanceof Y.ContentFormat) {
        const { key, value } = item.content;
        if (isKept(key)) current.set(key, { value: value ?? null, own });
      } else if (item.countable && !own && behind.has(item)) {
        if (![...current.values()].some(({ own: fromStep }) => fromStep)) continue;
        held.set(item, new Map([...current].map(([key, { value }]) => [key, value])));
      }
    }
    if (held.size > 0) out.push({ text, held });
  }
  return out;
}

const sameValues = (a: Record<string, unknown>, b: Record<string, unknown>): boolean =>
  Object.keys(a).length === Object.keys(b).length &&
  Object.keys(a).every((key) => key in b && a[key] === b[key]);

/** Give text whose formatting the undo changed the attributes it had. */
export function keepTypedFormats(formats: readonly TypedFormat[]): void {
  for (const { text, held } of formats) {
    const changes: { index: number; length: number; values: Record<string, unknown> }[] = [];
    const current = new Map<string, unknown>();
    let index = 0;
    for (let item = text._start; item; item = item.right) {
      if (item.deleted) continue;
      if (item.content instanceof Y.ContentFormat) {
        if (isKept(item.content.key)) current.set(item.content.key, item.content.value ?? null);
        continue;
      }
      if (!item.countable) continue;
      const before = held.get(item);
      if (before) {
        const values: Record<string, unknown> = {};
        for (const key of new Set([...before.keys(), ...current.keys()])) {
          const value = before.get(key) ?? null;
          if (key === KEY_WRAP && !addsPromptFlag(value, current.get(key))) continue;
          if (value !== (current.get(key) ?? null)) values[key] = value;
        }
        const last = changes[changes.length - 1];
        // Text without a run of its own shows in the next run, with the formatting of that one.
        const lostRun = !!before.get(KEY_RUN) && !current.get(KEY_RUN);
        if (!lostRun && Object.keys(values).every(isRunIdentityKey)) {
          // The undo left the formatting of this text as it was.
        } else if (last && last.index + last.length === index && sameValues(last.values, values)) {
          last.length += item.length;
        } else changes.push({ index, length: item.length, values });
      }
      index += item.length;
    }
    for (const { index: at, length, values } of changes) text.format(at, length, values);
  }
}
