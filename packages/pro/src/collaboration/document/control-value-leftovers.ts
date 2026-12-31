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
import type { Token } from './paragraph-text-diff.ts';
import type { Write } from './paragraph-text-fields.ts';
import type { TextIdentities } from './paragraph-text-identity.ts';
import type { DocumentRegistry } from './registry.ts';

/** What an edit deletes besides its own steps. */
interface Leftovers {
  /** The identities of the characters. */
  readonly identities: readonly string[];
  /** Checkbox marks: `w:sym` nodes (§17.3.3.30). */
  readonly nodes: readonly LogicalId[];
}
const NONE: Leftovers = { identities: [], nodes: [] };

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
): Leftovers {
  const { id, before, after, steps, shownIdentities } = write;
  if (!shownIdentities || !before.some(({ attributes }) => attributes.w?.includes('"sdt"')))
    return NONE;
  const inserts = steps.some((step) => step.op === 'ins');
  if (!inserts && steps.some((step) => step.op === 'del')) return NONE;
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
  for (const set of now.filter(setsValue)) {
    for (const copy of old) {
      if (copy.control !== set.control || !kept.has(copy.text) || !isValue(copy)) continue;
      if (isMark(before, copy)) nodes.push(asLogicalId(copy.text));
      else if (!isMark(after, set))
        for (const token of before.slice(copy.start, copy.end)) {
          const identity = shownIdentities.ids[token.position!];
          if (identity) identities.push(identity);
        }
    }
  }
  return identities.length + nodes.length > 0 ? { identities, nodes } : NONE;
}

/** The other values of the controls that `writes` set. Read them before the edit's own writes. */
export const leftoverValues = (
  registry: DocumentRegistry,
  writes: readonly (Write & { readonly shownIdentities: TextIdentities | null })[]
): readonly Leftovers[] =>
  writes.map((write) => leftoversOf(registry, write)).filter((found) => found !== NONE);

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
