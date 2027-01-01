/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
/**
 * Placeholder text (`w:showingPlcHdr`, ECMA-376 Part 1 §17.5.2.39) that this session wrote when
 * it cleared a control, and deleted when another participant's undo returned text beside it.
 *
 * That text can go away again: by a redo, by a later deletion, or by an undo of this session. A
 * control in run content has no characters then, and nobody would see it. So the session keeps
 * what it deleted, and shows the placeholder text again each time the control is empty.
 */
import * as Y from 'yjs';
import type { Place } from './control-partial-deletions.ts';
import { ControlRemovals } from './control-removals.ts';
import { ShownControls, type PromptPlace, type ShownCharacter } from './control-shown-text.ts';
import { controlTexts, ownTextOf } from './control-texts.ts';
import { parseClientClock, type LogicalId } from './identity.ts';
import { TEXT_DELETIONS_KEY, deletedRunsOf, textDeletionsOf } from './paragraph-text-deletions.ts';
import type { DocumentRegistry } from './registry.ts';
import { NODE_DELETED_FIELD } from './schema.ts';
import { joinStep } from './tombstone-guard.ts';

const HIDDEN_PROMPT = Symbol('docx-control-hidden-prompt');
type Step = Y.UndoManager['undoStack'][number];

/** The most controls remembered for one document; the oldest go first. */
const MAX_HIDDEN = 1024;

/** One placeholder text. `rest` holds its identities. */
interface HiddenPrompt extends PromptPlace {
  /** The own records that delete it. */
  keys: readonly string[];
  /** Its `w:showingPlcHdr` elements. */
  readonly flags: readonly LogicalId[];
  /** The text that stood beside it in the control when it went. */
  value: readonly Place[];
}
const hiddenOf = new WeakMap<Y.Doc, Map<string, HiddenPrompt>>();

/** Delete the text and its flags. Call it in a transaction. An undo of `step` takes it back. */
function hide(
  registry: DocumentRegistry,
  rest: readonly Place[],
  flags: readonly LogicalId[],
  step: Step
): string[] {
  const { doc } = registry;
  const map = doc.getMap(TEXT_DELETIONS_KEY);
  const identities = rest.map(({ client, clock }) => `${client}:${clock}`);
  const keys = textDeletionsOf(doc).record(deletedRunsOf(identities));
  for (const key of keys) joinStep(step, map, key);
  for (const id of flags) {
    const record = registry.schema.nodes.get(id);
    if (!record) continue;
    record.set(NODE_DELETED_FIELD, true);
    joinStep(step, record, NODE_DELETED_FIELD);
  }
  return keys;
}

const placesOf = (shown: readonly ShownCharacter[]): Place[] =>
  shown.flatMap(({ identity }) => parseClientClock(identity) ?? []);

/**
 * Delete placeholder text of this session, and remember it. Call it in a transaction, with what
 * the controls showed before.
 */
export function hidePrompt(
  registry: DocumentRegistry,
  place: Omit<PromptPlace, 'rest'>,
  identities: readonly string[],
  flags: readonly LogicalId[],
  step: Step,
  shown: ShownControls
): void {
  const { doc } = registry;
  const rest = identities.flatMap((identity) => parseClientClock(identity) ?? []);
  if (rest.length === 0) return;
  let all = hiddenOf.get(doc);
  if (!all) hiddenOf.set(doc, (all = new Map()));
  const value = placesOf(shown.of({ ...place, rest }).value);
  const keys = hide(registry, rest, flags, step);
  const name = identities[0]!;
  all.delete(name);
  all.set(name, { ...place, rest, keys, flags, value });
  if (all.size > MAX_HIDDEN) all.delete(all.keys().next().value!);
}

/**
 * Whether the control shows text in its paragraph, or in another one that holds it. An Enter can
 * move the control, and a later placeholder text there has no link to the text that went here.
 * `CT_SdtBlock` (§17.5.2.29) is not in the run.
 */
function showsAround(registry: DocumentRegistry, place: PromptPlace): boolean {
  const { inline, limits } = registry;
  if (inline.textOf(place.paragraph) !== place.text) return false;
  for (const paragraph of new Set([place.paragraph, ...inline.holdersOf(place.control)])) {
    const text = registry.isTombstoned(paragraph) ? null : inline.textOf(paragraph);
    if (!text) continue;
    if (text.length > limits.maxTextLength) return true;
    const { tokens } = ownTextOf(registry, paragraph, text);
    if (
      controlTexts(registry, paragraph, tokens).some(
        (found) => found.control === place.control && !found.empty
      )
    )
      return true;
  }
  return false;
}

/**
 * Show placeholder text again in each control that is empty. After an undo or redo of this
 * session, pass the step that takes it back: then placeholder text beside returned text goes
 * again too. Returns the controls that show it again.
 *
 * It stays away after an edit that removes the whole control. Then another record names the
 * placeholder text (`lostValues`, `deletedWithControls`), or one record names the text on both
 * sides of it (`control-removals.ts`).
 */
export function showHiddenPrompts(
  registry: DocumentRegistry,
  step: Step | null
): ReadonlySet<string> {
  const { doc } = registry;
  const shownAgain = new Set<string>();
  const all = hiddenOf.get(doc);
  if (!all) return shownAgain;
  const map = doc.getMap(TEXT_DELETIONS_KEY);
  const deletions = textDeletionsOf(doc);
  const shown = new ShownControls(registry);
  const removals = new ControlRemovals(registry);
  const again: HiddenPrompt[] = [];
  const beside: HiddenPrompt[] = [];
  for (const entry of all.values()) {
    const { client, clock } = entry.rest[0]!;
    const records = deletions.recordsOf(client, clock);
    if (records.length === 0) {
      if (!step) continue;
      const { prompt, value } = shown.of(entry);
      const own = `${client}:${clock}`;
      if (value.length > 0 && prompt.some(({ identity }) => identity === own)) {
        entry.value = placesOf(value);
        beside.push(entry);
      }
    } else if (
      records.every((key) => map.has(key) && entry.keys.includes(key)) &&
      shown.isEmpty(entry) &&
      !showsAround(registry, entry) &&
      !removals.isRemoved(entry.text, [...entry.rest, ...entry.value])
    )
      again.push(entry);
  }
  if (again.length + beside.length === 0) return shownAgain;
  doc.transact(() => {
    for (const { control, keys, flags } of again) {
      shownAgain.add(control);
      deletions.withdraw(keys);
      for (const id of flags) registry.schema.nodes.get(id)?.set(NODE_DELETED_FIELD, false);
    }
    for (const entry of beside) entry.keys = hide(registry, entry.rest, entry.flags, step!);
    registry.inline.noteDrift();
  }, HIDDEN_PROMPT);
  return shownAgain;
}
