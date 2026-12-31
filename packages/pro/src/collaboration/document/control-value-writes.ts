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
import { tokensOfText, type Step, type Token } from './paragraph-text-diff.ts';
import { fieldReplacements, replaceWhole, type Write } from './paragraph-text-fields.ts';
import type { TextIdentities } from './paragraph-text-identity.ts';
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
 * What each control of `copies` holds: its characters, and the IDs of its embedded marks.
 * Text that a tracked change deletes (`w:del`, §17.13.5.14) is no longer the value.
 */
function valuesOf(tokens: readonly Token[], copies: readonly ControlText[]): Map<string, string> {
  const values = new Map<string, string>();
  for (const { control, text, start, end, revision } of copies) {
    let value = values.get(control) ?? '';
    if (revision === 'deleted') continue;
    for (const { insert } of tokens.slice(start, end))
      value += typeof insert === 'string' ? insert : 'n' in insert ? `\n${text}` : '';
    values.set(control, value);
  }
  return values;
}

/**
 * The controls whose content an edit replaces: they stay, their value changes, and none of
 * their `w:t` stays in it. A comment on a part of a value, or formatting on it, splits the `w:t` into
 * new ones and leaves the value as it is.
 */
function replacedControls(
  { before, after }: Pick<Write, 'before' | 'after'>,
  held: readonly ControlText[],
  holds: readonly ControlText[]
): ReadonlySet<string> {
  const known = new Set(held.map((copy) => copy.text));
  const old = valuesOf(before, held);
  const replaced = new Set<string>();
  for (const [control, value] of valuesOf(after, holds))
    if (old.has(control) && old.get(control) !== value) replaced.add(control);
  for (const { control, text, revision } of holds)
    if (known.has(text) && revision !== 'deleted') replaced.delete(control);
  return replaced;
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
  const known = new Set(before.map((copy) => copy.text));
  const replacing = replacedControls(write, before, after);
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
    if (known.has(copy.text) || !replacing.has(copy.control) || !whole(copy)) continue;
    if (copy.revision === 'deleted') continue;
    replaced.add(copy.control);
    remember(values.written, copy.text);
    if (copy.properties.prompt(registry.doc.clientID)) remember(values.prompts, copy.text);
    for (let at = copy.start; at < copy.end; at += 1) inserted.add(at);
  }
  const discarded = new Set<number>();
  // A suggestion keeps the old value as deleted text beside the one it inserts.
  const kept = new Set(after.map((copy) => copy.text));
  for (const copy of before) {
    if (!replaced.has(copy.control) || kept.has(copy.text)) continue;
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
  const before = controlTexts(registry, write.id, write.before);
  if (before.length === 0) return false;
  const after = controlTexts(registry, write.id, write.after);
  const replacing = replacedControls(write, before, after);
  return after.some((copy) => copy.properties.choice && replacing.has(copy.control));
}

/**
 * The identities of the values that lost against another participant's choice (`losses` in
 * `control-value-copies.ts`), in the controls whose content this edit replaces or removes.
 *
 * Such a value is still in the text, hidden by the step that set the choice. This edit deletes
 * it too: otherwise the undo of that step shows it beside the value set here.
 */
export function lostValues(
  registry: DocumentRegistry,
  writes: readonly (Write & {
    readonly hidden: ReadonlySet<number>;
    readonly shownIdentities: TextIdentities | null;
  })[]
): string[] {
  const lost: string[] = [];
  let kept: Set<string> | undefined;
  for (const { id, text, before, after, hidden, shownIdentities, steps } of writes) {
    if (!text || !shownIdentities || hidden.size === 0) continue;
    if (!steps.some((step) => step.op === 'del')) continue;
    const { ids, deleted } = shownIdentities;
    const shown = controlTexts(registry, id, before);
    if (shown.length === 0) continue;
    kept ??= new Set(
      writes
        .flatMap((write) => controlTexts(registry, write.id, write.after))
        .filter((copy) => copy.revision !== 'deleted')
        .map((copy) => copy.text)
    );
    const value = shown.filter((copy) => copy.revision !== 'deleted');
    const gone = new Set(value.map((copy) => copy.control));
    for (const copy of value) if (kept.has(copy.text)) gone.delete(copy.control);
    const old = valuesOf(before, shown);
    for (const [control, held] of valuesOf(after, controlTexts(registry, id, after)))
      if (old.get(control) === held) gone.delete(control);
    if (gone.size === 0) continue;
    for (const copy of controlTexts(registry, id, tokensOfText(text)))
      if (gone.has(copy.control))
        for (let at = copy.start; at < copy.end; at += 1) {
          const identity = ids[at];
          if (identity && hidden.has(at) && deleted[at]) lost.push(identity);
        }
  }
  return lost;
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
