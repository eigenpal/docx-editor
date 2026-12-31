/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
/**
 * The edits that replace the value of a content control (`w:sdt`, ECMA-376 Part 1 §17.5.2.29 to
 * §17.5.2.32) whole.
 */
import type * as Y from 'yjs';
import { controlTexts, type ControlText } from './control-texts.ts';
import { rememberReplaced } from './control-value-attributes.ts';
import type { Step } from './paragraph-text-diff.ts';
import { fieldReplacements, replaceWhole, type Write } from './paragraph-text-fields.ts';
import type { DocumentRegistry } from './registry.ts';

/** The most `w:t` IDs kept per paragraph and list; the oldest go first. */
const MAX_IDS = 256;

/** The `w:t` elements this replica wrote and replaced as whole values. IDs only, no text. */
interface WholeValues {
  readonly written: Set<string>;
  readonly replaced: Set<string>;
  /** The written ones that are placeholder text (`w:showingPlcHdr`, §17.5.2.39). */
  readonly prompts: Set<string>;
}
const wholeValues = new WeakMap<Y.Text, WholeValues>();

/** Whether this replica wrote `id`, a `w:t` of `text`, as the whole value of a control. */
export const writtenHere = (text: Y.Text, id: string): boolean =>
  wholeValues.get(text)?.written.has(id) === true;

/** Whether this replica replaced the whole value that `id`, a `w:t` of `text`, held. */
export const replacedHere = (text: Y.Text, id: string): boolean =>
  wholeValues.get(text)?.replaced.has(id) === true;

/**
 * Whether this replica wrote `id`, a `w:t` of `text`, as placeholder text. Another participant
 * who sets a value removes the flag that says so.
 */
export const promptedHere = (text: Y.Text, id: string): boolean =>
  wholeValues.get(text)?.prompts.has(id) === true;

function remember(ids: Set<string>, id: string): void {
  if (ids.size >= MAX_IDS) ids.delete(ids.values().next().value!);
  ids.add(id);
}

/**
 * Replace the value of a control whole. A date changed from 2026-05-01 to 2026-06-02 otherwise
 * keeps the characters both have, and a peer that sets another date deletes only those.
 *
 * Typing keeps its `w:t` (`CT_Text`, §17.3.3.31), so it still merges by character. So does text
 * set in a text control, unless `linked`: the same edit made a choice, and this control repeats it.
 */
function controlReplacements(
  registry: DocumentRegistry,
  write: Write,
  linked: boolean
): { readonly steps: readonly Step[]; readonly discarded: readonly number[] } | null {
  if (!write.text || !write.steps.some((step) => step.op !== 'eq')) return null;
  const before = controlTexts(registry, write.id, write.before);
  if (before.length === 0) return null;
  const after = controlTexts(registry, write.id, write.after);
  const controls = new Set(after.map((copy) => copy.control));
  const kept = new Set(after.map((copy) => copy.text));
  const known = new Set(before.map((copy) => copy.text));
  const whole = ({ properties }: ControlText): boolean =>
    properties.choice || properties.prompt(registry.doc.clientID) || (linked && properties.bound);
  const values = wholeValues.get(write.text) ?? {
    written: new Set(),
    replaced: new Set(),
    prompts: new Set(),
  };
  const inserted = new Set<number>();
  const replaced = new Set<string>();
  for (const copy of after) {
    if (known.has(copy.text) || !whole(copy)) continue;
    replaced.add(copy.control);
    remember(values.written, copy.text);
    if (copy.properties.prompt(registry.doc.clientID)) remember(values.prompts, copy.text);
    for (let at = copy.start; at < copy.end; at += 1) inserted.add(at);
  }
  const discarded = new Set<number>();
  for (const copy of before) {
    if (kept.has(copy.text) || !controls.has(copy.control) || !replaced.has(copy.control)) continue;
    for (let at = copy.start; at < copy.end; at += 1) discarded.add(at);
    remember(values.replaced, copy.text);
    const { shared } = copy.properties;
    if (shared) rememberReplaced(registry, write.text, copy.text, shared);
  }
  if (inserted.size === 0) return null;
  wholeValues.set(write.text, values);
  return { steps: replaceWhole(write, discarded, inserted), discarded: [...discarded] };
}

/** Whether the edit replaces the value of a dropdown, combo box, date or checkbox. */
function makesChoice(registry: DocumentRegistry, write: Write): boolean {
  if (!write.text || !write.steps.some((step) => step.op !== 'eq')) return false;
  const known = new Set(controlTexts(registry, write.id, write.before).map((copy) => copy.text));
  if (known.size === 0) return false;
  return controlTexts(registry, write.id, write.after).some(
    (copy) => copy.properties.choice && !known.has(copy.text)
  );
}

/**
 * Turn each edit of `writes` that sets a field result or a control value into a whole
 * replacement, in place. Returns the characters those edits discarded, for the move matcher.
 */
export function replaceValues<W extends Write>(
  registry: DocumentRegistry,
  writes: W[]
): { paragraph: number; index: number }[] {
  const discarded: { paragraph: number; index: number }[] = [];
  const linked = writes.some((write) => makesChoice(registry, write));
  writes.forEach((_, paragraph) => {
    for (const replace of [fieldReplacements, controlReplacements]) {
      const found = replace(registry, writes[paragraph]!, linked);
      if (!found) continue;
      writes[paragraph] = { ...writes[paragraph]!, steps: found.steps };
      for (const index of found.discarded) discarded.push({ paragraph, index });
    }
  });
  return discarded;
}
