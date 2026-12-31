/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
/**
 * The attributes of a content control around a paragraph that repeat its value: `w:lastValue`
 * (ECMA-376 Part 1 §17.5.2.15 and §17.5.2.5), `w:fullDate` (§17.5.2.7) and `w14:checked`.
 *
 * Two participants who set the control each write them, and Yjs keeps one write per attribute.
 * An undo then shows the other text without its attributes: a date reads 3 July and its
 * `w:fullDate` says 1 May. This replica therefore remembers, for each `w:t` that held a
 * contested value, the attributes that belong to it, and writes them back when an undo or redo
 * shows that value again.
 */
import * as Y from 'yjs';
import { controlTexts, paragraphOfText, type SharedProperties } from './control-texts.ts';
import { tokensOfText } from './paragraph-text-diff.ts';
import type { DocumentRegistry } from './registry.ts';
import { valueBefore, writesOf } from './yjs-items.ts';

/** Packed attribute values by their key in the shared map; null for an absent attribute. */
type Values = Map<string, string | null>;

/** The most `w:t` elements remembered per paragraph, and paragraphs per document. */
const MAX_REMEMBERED = 256;

const valuesByText = new WeakMap<Y.Text, Map<string, Values>>();
/** The paragraphs whose value two participants set, each with the `w:t` that showed last. */
const contestedIn = new WeakMap<Y.Doc, Map<Y.Text, string | null>>();

/** Keep a bounded map from growing: the oldest entry goes. */
function makeRoom<Key>(entries: Map<Key, unknown>): void {
  if (entries.size >= MAX_REMEMBERED) entries.delete(entries.keys().next().value!);
}

function valuesOf(text: Y.Text, id: string): Values {
  let known = valuesByText.get(text);
  if (!known) valuesByText.set(text, (known = new Map()));
  let values = known.get(id);
  if (!values) {
    makeRoom(known);
    known.set(id, (values = new Map()));
  }
  return values;
}

const packed = (value: unknown): string | null => (typeof value === 'string' ? value : null);

/**
 * The local edit in progress replaces the value that `id`, a `w:t` of `text`, holds: the
 * attributes from before the edit belong to it.
 */
export function rememberReplaced(
  registry: DocumentRegistry,
  text: Y.Text,
  id: string,
  { valueKeys }: SharedProperties
): void {
  const { attributes } = registry.schema;
  const values = valuesOf(text, id);
  Y.transact(registry.doc, (transaction) => {
    for (const key of valueKeys) values.set(key, packed(valueBefore(transaction, attributes, key)));
  });
}

/**
 * The attributes `client` wrote belong to the value of its `w:t` `id`. Call it in the
 * transaction that brought the other participant's write: Yjs collects a replaced value after
 * it. A value collected before it arrived is not known here (`returnShownValues`).
 */
export function rememberWritten(
  registry: DocumentRegistry,
  text: Y.Text,
  id: string,
  client: number,
  { valueKeys }: SharedProperties
): Values {
  const values = valuesOf(text, id);
  for (const key of valueKeys) {
    // An undo or a write back can be the client's last write, so what is known already stays.
    if (values.has(key)) continue;
    for (const write of writesOf(registry.schema.attributes, key)) {
      if (write.id.client !== client) continue;
      const value = write.content instanceof Y.ContentAny ? packed(write.content.arr[0]) : null;
      if (value !== null) values.set(key, value);
      break;
    }
  }
  let texts = contestedIn.get(registry.doc);
  if (!texts) contestedIn.set(registry.doc, (texts = new Map()));
  if (!texts.has(text)) {
    makeRoom(texts);
    texts.set(text, null);
  }
  return values;
}

/** The `w:t` of `text` whose value a control around the paragraph shows, or null. */
function shownValue(
  registry: DocumentRegistry,
  text: Y.Text
): { readonly id: string; readonly shared: SharedProperties } | null {
  const paragraph = paragraphOfText(registry, text);
  if (!paragraph || registry.isTombstoned(paragraph)) return null;
  const { hidden } = registry.inline.viewOf(paragraph).shown(text);
  const copies = controlTexts(registry, paragraph, tokensOfText(text, hidden));
  const filled = copies.filter((copy) => !copy.empty);
  const [first, ...others] = filled.length > 0 ? filled : copies;
  const shared = first?.properties.shared;
  if (!shared || others.some((copy) => copy.text !== first.text)) return null;
  return { id: first.text, shared };
}

function writeBack(registry: DocumentRegistry, text: Y.Text, id: string): void {
  const { attributes } = registry.schema;
  for (const [key, value] of valuesByText.get(text)?.get(id) ?? []) {
    if (packed(attributes.get(key)) === value) continue;
    if (value === null) attributes.delete(key);
    else attributes.set(key, value);
  }
}

/** Call before an undo or redo. The function it returns gives each value shown its attributes. */
export function followShownValues(registry: DocumentRegistry): () => void {
  const { attributes } = registry.schema;
  const texts = contestedIn.get(registry.doc) ?? new Map<Y.Text, string | null>();
  for (const text of texts.keys()) {
    const shown = shownValue(registry, text);
    if (!shown) continue;
    texts.set(text, shown.id);
    const values = valuesOf(text, shown.id);
    for (const key of shown.shared.valueKeys) values.set(key, packed(attributes.get(key)));
  }
  return () => {
    for (const [text, before] of texts) {
      const shown = shownValue(registry, text);
      if (!shown) continue;
      if (shown.id !== before) writeBack(registry, text, shown.id);
      texts.set(text, shown.id);
    }
  };
}

const RETURNED_VALUE = Symbol('docx-control-value-returned');

/**
 * Another participant's undo or redo can show a value again whose attributes that participant
 * does not know, or that two undo steps at the same time bring back. Each replica that knows
 * them writes the same attributes, once per change of the value shown.
 */
export function returnShownValues(transaction: Y.Transaction, registry: DocumentRegistry): void {
  const texts = contestedIn.get(registry.doc);
  if (transaction.local || !texts) return;
  const returned: { readonly text: Y.Text; readonly id: string }[] = [];
  for (const [text, before] of texts) {
    const id = shownValue(registry, text)?.id;
    if (!id || id === before) continue;
    if (before !== null) returned.push({ text, id });
    texts.set(text, id);
  }
  if (returned.length === 0) return;
  registry.doc.transact(() => {
    for (const { text, id } of returned) writeBack(registry, text, id);
  }, RETURNED_VALUE);
}
