/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
/**
 * A choice set in a content control that shows two values.
 *
 * Two participants who set a dropdown (`w:sdt` with `w:dropDownList`, ECMA-376 Part 1
 * §17.5.2.15), a combo box (§17.5.2.5), a date (§17.5.2.7) or a checkbox at the same time leave
 * one value, but only the participant whose value stays can delete the other one
 * (`control-value-copies.ts`). When that person has left, both values stay. A control in run
 * content (`CT_SdtRun`, §17.5.2.31) then shows as two elements, and an edit sets only one.
 *
 * Whoever sets the control next saw both values and chose again, so their edit deletes the rest.
 */
import { asLogicalId, type LogicalId } from './identity.ts';
import { controlTexts, type ControlText } from './control-texts.ts';
import type { Step, Token } from './paragraph-text-diff.ts';
import { replaceWhole, type Write } from './paragraph-text-fields.ts';
import type { TextIdentities } from './paragraph-text-identity.ts';
import type { DocumentRegistry } from './registry.ts';

/** What an edit deletes besides its own steps. */
interface Leftovers {
  /** The identities of the characters. */
  readonly identities: readonly string[];
  /** Checkbox marks: `w:sym` nodes (§17.3.3.30). */
  readonly nodes: readonly LogicalId[];
}

/** `Leftovers`, and the edit that sets the value, as one that replaces the old text whole. */
interface Found extends Leftovers {
  readonly steps: readonly Step[];
  /** The characters of the old text, which those steps delete. */
  readonly discarded: readonly number[];
}

/** Each `w:sdt` element of one control has its own `w:sdtPr`. A change inside it is no other one. */
const elementOf = ({ shell }: ControlText): string => JSON.stringify(shell) ?? '';

const elementsOf = (copies: readonly ControlText[], control: string): ReadonlySet<string> =>
  new Set(copies.filter((copy) => copy.control === control).map(elementOf));

/** The characters or mark of a copy, with its elements and its formatting, without IDs. */
function shapeOf(tokens: readonly Token[], copy: ControlText): string {
  const { attributes } = tokens[copy.start]!;
  const { i: _id, ...run } = JSON.parse(attributes.r ?? '{}') as Record<string, unknown>;
  const content = tokens.slice(copy.start, copy.end).map(({ insert }) => insert);
  return JSON.stringify([content, attributes.w, run]);
}

/**
 * The other values of each choice control in run content that `write` sets. Setting a value also
 * writes the `w:sdtPr` that repeats it, such as `w:lastValue`, so the edit brings new text and
 * another set of elements. Typing brings text only, and new properties bring no text. The value
 * that shows first can be picked again: the same text then comes in a new `w:t` (§17.3.3.31), with
 * the same formatting, and nothing else changes. A checkbox gets a new mark, which nobody types. It
 * replaces other marks only: text beside a mark is a label. Placeholder text (§17.5.2.39) says that
 * somebody deleted a value, and not that they chose one.
 */
function leftoversOf(
  registry: DocumentRegistry,
  write: Write & { readonly shownIdentities: TextIdentities | null }
): Found | null {
  const { id, before, after, steps, shownIdentities } = write;
  if (!shownIdentities || !before.some(({ attributes }) => attributes.w?.includes('"sdt"')))
    return null;
  const inserts = steps.some((step) => step.op === 'ins');
  const onlyDeletes = !inserts && steps.some((step) => step.op === 'del');
  const old = controlTexts(registry, id, before);
  const now = controlTexts(registry, id, after);
  const known = new Set(old.map((copy) => copy.text));
  const kept = new Set(now.map((copy) => copy.text));
  const gone = old.filter((copy) => !kept.has(copy.text));
  const identities: string[] = [];
  const nodes: LogicalId[] = [];
  const isValue = ({ properties, revision, empty }: ControlText): boolean =>
    properties.choice && !properties.shared && !revision && !empty;
  const isPrompt = ({ properties }: ControlText): boolean =>
    properties.prompt(registry.doc.clientID);
  const isMark = (tokens: readonly Token[], { start }: ControlText): boolean =>
    typeof tokens[start]!.insert !== 'string';
  const setsValue = (set: ControlText): boolean => {
    if (known.has(set.text) || !isValue(set) || isPrompt(set)) return false;
    if (isMark(after, set)) return true;
    if (!inserts) {
      const shape = shapeOf(after, set);
      return gone.some((copy) => copy.control === set.control && shapeOf(before, copy) === shape);
    }
    const had = elementsOf(old, set.control);
    const has = elementsOf(now, set.control);
    return !had.has(elementOf(set)) || [...had].some((element) => !has.has(element));
  };
  const inserted = new Set<number>();
  const discarded = new Set<number>();
  for (const set of now.filter(setsValue)) {
    // The values can also stand in one element, so that the edit itself takes out all of them. When
    // the first one is picked again, that edit only deletes. Deleting a value makes no new `w:t`.
    const values = gone.filter((copy) => copy.control === set.control && isValue(copy));
    if (onlyDeletes && values.length < 2) continue;
    const others = identities.length + nodes.length;
    for (const copy of old) {
      if (copy.control !== set.control || !kept.has(copy.text) || !isValue(copy)) continue;
      if (isMark(before, copy)) nodes.push(asLogicalId(copy.text));
      else if (!isMark(after, set))
        for (const token of before.slice(copy.start, copy.end)) {
          const identity = shownIdentities.ids[token.position!];
          if (identity) identities.push(identity);
        }
    }
    if (identities.length + nodes.length === others && values.length < 2) continue;
    for (let at = set.start; at < set.end; at += 1) inserted.add(at);
    for (const copy of gone)
      if (copy.control === set.control && !copy.revision)
        for (let at = copy.start; at < copy.end; at += 1) discarded.add(at);
  }
  if (inserted.size === 0) return null;
  // The new value keeps no character of an old one. Another participant can delete an old one at
  // the same time, and would take the characters both have in common from the new value.
  const whole = replaceWhole(write, discarded, inserted);
  return { identities, nodes, steps: whole, discarded: [...discarded] };
}

/**
 * The other values of the controls that `writes` set. Read them before the edit's own writes. Each
 * such edit becomes a whole replacement, in place, and adds what it deletes to `discarded`.
 */
export function leftoverValues<
  W extends Write & { readonly shownIdentities: TextIdentities | null },
>(
  registry: DocumentRegistry,
  writes: W[],
  discarded: { paragraph: number; index: number }[]
): readonly Leftovers[] {
  return writes.flatMap((write, paragraph) => {
    const found = leftoversOf(registry, write);
    if (!found) return [];
    writes[paragraph] = { ...write, steps: found.steps };
    for (const index of found.discarded) discarded.push({ paragraph, index });
    return [found];
  });
}

/** Delete `leftovers`: the marks here, and the characters with the others in `lost`. */
export function deleteLeftovers(
  registry: DocumentRegistry,
  leftovers: readonly Leftovers[],
  lost: Set<string>
): void {
  for (const { identities, nodes } of leftovers) {
    for (const identity of identities) lost.add(identity);
    for (const node of nodes) registry.tombstone(node);
  }
  // The editor still shows them.
  if (leftovers.length > 0) registry.inline.noteDrift();
}
