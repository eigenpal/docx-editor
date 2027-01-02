/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
/**
 * The edits that replace the value of a content control (`w:sdt`, ECMA-376 Part 1 §17.5.2.29 to
 * §17.5.2.32) whole.
 */
import * as Y from 'yjs';
import { controlTexts, type ControlText } from './control-texts.ts';
import { removesPromptFlag, typedOverPrompt } from './control-typed-over-prompts.ts';
import { rememberDecisions } from './control-decision-return.ts';
import { deletedWithControls, rememberPartialDeletions } from './control-partial-deletions.ts';
import { rememberReplaced } from './control-value-attributes.ts';
import { tokensOfText, type Step, type Token } from './paragraph-text-diff.ts';
import { fieldReplacements, replaceWhole, type Write } from './paragraph-text-fields.ts';
import type { TextIdentities } from './paragraph-text-identity.ts';
import type { LogicalId } from './identity.ts';
import type { DocumentRegistry } from './registry.ts';

/** The most `w:t` IDs kept per paragraph and list; the oldest go first. */
const MAX_IDS = 4096;

/** The most placeholder texts per paragraph for which `had` is kept: each has a clock per client. */
const MAX_HAD = 16;

/** The `w:t` elements this replica wrote and replaced as whole values. IDs only, no text. */
interface WholeValues {
  /** With the clock of this replica when it set the value. A new `w:t` for a part keeps it. */
  readonly written: Map<string, number>;
  readonly replaced: Set<string>;
  /** The written ones that are placeholder text (`w:showingPlcHdr`, §17.5.2.39). */
  readonly prompts: Set<string>;
  /** What this replica had when it wrote each placeholder text: the next clock of each client. */
  readonly had: Map<string, ReadonlyMap<number, number>>;
  /** The clocks of this replica that the edits which set a value took. */
  readonly spans: { readonly from: number; to: number }[];
}
const wholeValues = new WeakMap<Y.Text, WholeValues>();

/**
 * This replica's clock when it set the value that `id`, a `w:t` of `text`, holds or is a part
 * of. Undefined for text that it did not write as the whole value of a control.
 */
export const writtenAt = (text: Y.Text, id: string): number | undefined =>
  wholeValues.get(text)?.written.get(id);

/**
 * Whether this replica wrote the entries at `clocks` as the value of a control. Another
 * participant who sets the same value again gives it a new `w:t`, so `writtenAt` misses it.
 */
export function setHere(text: Y.Text, clocks: readonly number[]): boolean {
  const spans = wholeValues.get(text)?.spans ?? [];
  return clocks.every((clock) => spans.some(({ from, to }) => clock >= from && clock < to));
}

/** An edit of a paragraph with the shared items that it showed. */
type ShownWrite = Write & { readonly shownIdentities: TextIdentities | null };

/** Say that the edit of `text` is written: what this replica writes next is not its value. */
export function endValues(
  registry: DocumentRegistry,
  text: Y.Text,
  write: ShownWrite,
  writes: readonly Write[]
): void {
  rememberDecisions(registry, text, write);
  rememberPartialDeletions(registry, text, write, writes);
  const span = wholeValues.get(text)?.spans.at(-1);
  if (span?.to === Infinity) span.to = Y.getState(registry.doc.store, registry.doc.clientID);
}

const noValues = (): WholeValues => ({
  written: new Map(),
  replaced: new Set(),
  prompts: new Set(),
  had: new Map(),
  spans: [],
});

/**
 * Say that this replica wrote `tokens` into `text` as the placeholder text of a control, from
 * its clock `from` on. Call it after the write.
 */
export function rememberPrompt(
  registry: DocumentRegistry,
  paragraph: LogicalId,
  text: Y.Text,
  tokens: readonly Token[],
  from: number
): void {
  const values = wholeValues.get(text) ?? noValues();
  wholeValues.set(text, values);
  for (const copy of controlTexts(registry, paragraph, tokens)) {
    rememberAt(values.written, copy.text, from);
    remember(values.prompts, copy.text);
    // Nobody cleared the control, so text that an undo puts back replaces this text.
    values.had.set(copy.text, new Map());
  }
  if (values.spans.length >= MAX_IDS) values.spans.shift();
  values.spans.push({ from, to: Y.getState(registry.doc.store, registry.doc.clientID) });
}

/** Whether this replica replaced the whole value that `id`, a `w:t` of `text`, held. */
export const replacedHere = (text: Y.Text, id: string): boolean =>
  wholeValues.get(text)?.replaced.has(id) === true;

/**
 * Whether this replica wrote `id`, a `w:t` of `text`, as placeholder text. Another participant
 * who sets a value removes the flag that says so.
 */
export const promptedHere = (text: Y.Text, id: string): boolean =>
  wholeValues.get(text)?.prompts.has(id) === true;

/**
 * Whether this replica had the entry `clock` of `client` when it wrote `id`, a `w:t` of `text`, as
 * placeholder text. Undefined when it does not know.
 */
export function hadHere(
  text: Y.Text,
  id: string,
  client: number,
  clock: number
): boolean | undefined {
  const had = wholeValues.get(text)?.had.get(id);
  return had && clock < (had.get(client) ?? 0);
}

function rememberHad(values: WholeValues, id: string, doc: Y.Doc): void {
  if (values.had.size >= MAX_HAD) values.had.delete(values.had.keys().next().value!);
  const clients = [...doc.store.clients.keys()];
  values.had.set(id, new Map(clients.map((client) => [client, Y.getState(doc.store, client)])));
}

function makeRoom(ids: Set<string> | Map<string, number>, id: string): void {
  if (!ids.has(id) && ids.size >= MAX_IDS) ids.delete(ids.keys().next().value!);
}

function remember(ids: Set<string>, id: string): void {
  makeRoom(ids, id);
  ids.add(id);
}

function rememberAt(ids: Map<string, number>, id: string, clock: number): void {
  makeRoom(ids, id);
  ids.set(id, clock);
}

const contentOf = (tokens: readonly Token[], { text, start, end }: ControlText): string => {
  let content = '';
  for (const { insert } of tokens.slice(start, end))
    content += typeof insert === 'string' ? insert : 'n' in insert ? `\n${text}` : '';
  return content;
};

/** What a control holds: its characters, and the IDs of its embedded marks. */
interface Held {
  /** The value. Text that a tracked change deletes (`w:del`, §17.13.5.14) is not part of it. */
  value: string;
  /** The value again, by the `w:t` that hold it. */
  readonly pieces: string[];
  /** How many characters a tracked change deletes. */
  struck: number;
}

function heldBy(tokens: readonly Token[], copies: readonly ControlText[]): Map<string, Held> {
  const controls = new Map<string, Held>();
  for (const copy of copies) {
    let held = controls.get(copy.control);
    if (!held) controls.set(copy.control, (held = { value: '', pieces: [], struck: 0 }));
    const content = contentOf(tokens, copy);
    if (copy.revision === 'deleted') {
      held.struck += content.length;
    } else if (content) {
      held.value += content;
      held.pieces.push(content);
    }
  }
  return controls;
}

/**
 * Whether an edit changed a part of `old`. A letter suggested inside a value splits its `w:t`
 * around the `w:ins` (§17.13.5.18), so no old one stays, but the text around the letter does.
 */
function keepsPart(old: Held, now: Held): boolean {
  const struck = now.struck - old.struck;
  if (struck >= old.value.length) return false;
  if (now.pieces.length + (struck > 0 ? 1 : 0) < 2) return false;
  return old.value.startsWith(now.pieces[0]!) || old.value.endsWith(now.pieces.at(-1)!);
}

/** Whether a copy is the choice of a control around the paragraph (§17.5.2.34). */
const isChoiceAround = ({ properties }: ControlText): boolean =>
  properties.choice && properties.shared !== undefined;

/**
 * The controls whose content an edit replaces: they stay, their value changes, and nothing of
 * the old value stays in it. A choice in a control that held nothing counts too. A comment on
 * a part of a value, or formatting on it, splits the `w:t` into new ones and leaves the value
 * as it is.
 */
function replacedControls(
  { before, after }: Pick<Write, 'before' | 'after'>,
  held: readonly ControlText[],
  holds: readonly ControlText[]
): ReadonlySet<string> {
  const known = new Set(held.map((copy) => copy.text));
  const old = heldBy(before, held);
  const replaced = new Set<string>();
  const filled = new Set(holds.filter(isChoiceAround).map((copy) => copy.control));
  for (const [control, now] of heldBy(after, holds)) {
    const was = old.get(control);
    if (was ? was.value !== now.value && !keepsPart(was, now) : filled.has(control))
      replaced.add(control);
  }
  for (const { control, text, revision } of holds)
    if (known.has(text) && revision !== 'deleted') replaced.delete(control);
  return replaced;
}

/**
 * Keep what this replica knows about the values that an edit leaves or changes in part. The
 * same choice made again, or formatting on a part of it, gives the value new `w:t`.
 */
function inheritWhole(
  values: WholeValues,
  replacing: ReadonlySet<string>,
  before: readonly ControlText[],
  after: readonly ControlText[]
): void {
  const written = new Map<string, number>();
  const prompts = new Set<string>();
  // Text that was there is not new. Text of other people beside a placeholder is no placeholder.
  const kept = new Set(before.map((copy) => copy.text));
  for (const { control, text, revision } of before) {
    const clock = values.written.get(text);
    if (revision || replacing.has(control) || clock === undefined) continue;
    written.set(control, Math.min(clock, written.get(control) ?? clock));
    if (values.prompts.has(text)) prompts.add(control);
  }
  for (const { control, text, revision } of after) {
    const clock = written.get(control);
    if (revision || clock === undefined || kept.has(text)) continue;
    rememberAt(values.written, text, clock);
    if (prompts.has(control)) remember(values.prompts, text);
  }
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
  if (!write.text) return null;
  const earlier = wholeValues.get(write.text);
  // Formatting keeps every character, and can still give a value new `w:t`.
  const edited = write.steps.some((step) => step.op !== 'eq');
  if (!edited && !earlier) return null;
  const before = controlTexts(registry, write.id, write.before);
  // Only a control around the paragraph can get a choice in a paragraph that held nothing.
  if (before.length === 0 && write.before.length > 0) return null;
  const after = controlTexts(registry, write.id, write.after);
  const replacing = replacedControls(write, before, after);
  if (earlier) inheritWhole(earlier, replacing, before, after);
  if (!edited) return null;
  const known = new Set(before.map((copy) => copy.text));
  const whole = ({ properties }: ControlText): boolean =>
    properties.choice || properties.prompt(registry.doc.clientID) || (linked && properties.bound);
  const values = earlier ?? noValues();
  const clock = Y.getState(registry.doc.store, registry.doc.clientID);
  const inserted = new Set<number>();
  const replaced = new Set<string>();
  for (const copy of after) {
    if (known.has(copy.text) || !replacing.has(copy.control) || !whole(copy)) continue;
    if (copy.revision === 'deleted') continue;
    replaced.add(copy.control);
    rememberAt(values.written, copy.text, clock);
    if (copy.properties.prompt(registry.doc.clientID)) {
      remember(values.prompts, copy.text);
      rememberHad(values, copy.text, registry.doc);
    }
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
  if (inserted.size === 0) return promptBeside(registry, write, before, after);
  if (values.spans.length >= MAX_IDS) values.spans.shift();
  values.spans.push({ from: clock, to: Infinity });
  wholeValues.set(write.text, values);
  return { steps: replaceWhole(write, discarded, inserted), discarded: [...discarded] };
}

/**
 * Placeholder text (`w:showingPlcHdr`, §17.5.2.39) that takes the place of one of two values of a
 * control, while the other value stays. The two texts can start with the same letter. That letter
 * must not stay: the value would lose it when somebody deletes the placeholder text.
 */
function promptBeside(
  registry: DocumentRegistry,
  write: Write,
  before: readonly ControlText[],
  after: readonly ControlText[]
): { readonly steps: readonly Step[]; readonly discarded: readonly number[] } | null {
  const known = new Set(before.map((copy) => copy.text));
  const kept = new Set(after.map((copy) => copy.text));
  const prompts = after.filter(
    (copy) =>
      !known.has(copy.text) && !copy.revision && copy.properties.prompt(registry.doc.clientID)
  );
  if (prompts.length === 0) return null;
  const stays = new Set(
    before
      .filter((copy) => copy.properties.choice && !copy.revision && !copy.empty)
      .filter((copy) => kept.has(copy.text))
      .map((copy) => copy.control)
  );
  const controls = new Set(prompts.map((copy) => copy.control).filter((id) => stays.has(id)));
  const gone = before.filter(
    (copy) => controls.has(copy.control) && !copy.revision && !kept.has(copy.text)
  );
  if (gone.length === 0) return null;
  const at = (copies: readonly ControlText[]): Set<number> =>
    new Set(
      copies.flatMap(({ start, end }) => Array.from({ length: end - start }, (_, i) => start + i))
    );
  const discarded = at(gone);
  return { steps: replaceWhole(write, discarded, at(prompts)), discarded: [...discarded] };
}

/** Whether the edit replaces the value of a dropdown, combo box, date or checkbox. */
function makesChoice(registry: DocumentRegistry, write: Write): boolean {
  if (!write.text || !write.steps.some((step) => step.op !== 'eq')) return false;
  const before = controlTexts(registry, write.id, write.before);
  if (before.length === 0 && write.before.length > 0) return false;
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
  const lost = deletedWithControls(registry, writes);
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
    const old = heldBy(before, shown);
    for (const [control, now] of heldBy(after, controlTexts(registry, id, after))) {
      const was = old.get(control);
      if (was && (was.value === now.value || keepsPart(was, now))) gone.delete(control);
    }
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
  writes: W[],
  /** The nodes that the edit removed. */
  removed: ReadonlySet<LogicalId>
): { paragraph: number; index: number }[] {
  const discarded: { paragraph: number; index: number }[] = [];
  const linked = writes.some((write) => makesChoice(registry, write));
  const unflagged = removesPromptFlag(registry, removed);
  const typed = (_: DocumentRegistry, write: Write) => typedOverPrompt(registry, write, unflagged);
  writes.forEach((_, paragraph) => {
    for (const replace of [fieldReplacements, controlReplacements, typed]) {
      const found = replace(registry, writes[paragraph]!, linked);
      if (!found) continue;
      writes[paragraph] = { ...writes[paragraph]!, steps: found.steps };
      for (const index of found.discarded) discarded.push({ paragraph, index });
    }
  });
  return discarded;
}
