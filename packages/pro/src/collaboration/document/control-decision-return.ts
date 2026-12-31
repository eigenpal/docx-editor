/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
/**
 * A content control (`w:sdt`, ECMA-376 Part 1 §17.5.2.29 to §17.5.2.32) keeps a value when two
 * participants decide differently about a value suggested for it.
 *
 * A suggested value stands in the control beside the old one: `w:ins` (§17.13.5.18) holds the
 * new text and `w:del` (§17.13.5.14) the old text. An accept deletes the old text, and a reject
 * deletes the new text. When one participant accepts while another rejects, both texts go, and
 * a control in run content goes with them, because only its characters hold it.
 *
 * Each participant chose to keep one text. So the one who sees that the other decision deleted
 * the text that they kept writes it again, in the undo step of their own decision. When both do
 * that, the control holds one value by the rule for two set values (`control-value-copies.ts`):
 * a value replaces placeholder text (`w:showingPlcHdr`, §17.5.2.39), and otherwise the text of
 * the higher client ID stays.
 *
 * Only a recorded decision of another participant (`paragraph-text-decisions.ts`) about text
 * that this one deleted counts. Deleting the control or all of its text is no such decision.
 */
import * as Y from 'yjs';
import { controlTexts, type ControlText, type SharedProperties } from './control-texts.ts';
import { asLogicalId, type LogicalId } from './identity.ts';
import { TEXT_DECISIONS_KEY, textDecisionsOf } from './paragraph-text-decisions.ts';
import { TEXT_DELETIONS_KEY, deletedRunsOf, textDeletionsOf } from './paragraph-text-deletions.ts';
import { tokensOfText, type Token } from './paragraph-text-diff.ts';
import type { Write } from './paragraph-text-fields.ts';
import type { TextIdentities } from './paragraph-text-identity.ts';
import { TEXT_MARKS_KEY } from './paragraph-text-marks.ts';
import { REVISION_PREFIX } from './paragraph-text-revisions.ts';
import { decodeAttributes } from './paragraph-text.ts';
import type { DocumentRegistry } from './registry.ts';
import { NODE_DELETED_FIELD } from './schema.ts';
import { joinStep } from './tombstone-guard.ts';
import { firstItem, structAt } from './yjs-items.ts';

const KEPT_VALUE = Symbol('docx-control-kept-value');
type Step = Y.UndoManager['undoStack'][number];

/** The most decisions remembered per document; the oldest go first. */
const MAX_DECISIONS = 256;

/** A character or embed that a decision deleted, with the revisions that held it. */
interface Deleted {
  readonly client: number;
  readonly clock: number;
  readonly revisions: readonly string[];
}

/** A decision of this replica about the text of one control. */
interface Decision {
  readonly text: Y.Text;
  readonly paragraph: LogicalId;
  readonly control: string;
  /** The last clock of this replica in the decision's write: it finds the undo step. */
  readonly clock: number;
  readonly kept: readonly Token[];
  /** The identities of the kept text: an undo elsewhere shows it again under them. */
  readonly identities: ReadonlySet<string>;
  readonly deleted: readonly Deleted[];
  readonly deletedText: string;
  readonly shared: SharedProperties | undefined;
  /** For a control around the paragraph, the attributes that repeat the kept value, if set. */
  values: ReadonlyMap<string, string | null> | null;
  /** The clocks of this replica that hold the kept text written again. */
  returned: { readonly from: number; readonly to: number } | null;
}
const decisionsOf = new WeakMap<Y.Doc, Decision[]>();

const revisionsOf = ({ attributes }: Token): string[] =>
  Object.keys(attributes).filter((key) => key.startsWith(REVISION_PREFIX));

const contentOf = (tokens: readonly Token[]): string =>
  tokens.map(({ insert }) => (typeof insert === 'string' ? insert : '')).join('');

/** The client and clock that an item ID or an identity names. */
const numbersOf = (id: string | null | undefined): number[] =>
  id ? id.split(':').map(Number) : [];

const isAnchor = ({ insert }: Token): boolean => typeof insert !== 'string' && !('n' in insert);

/** The positions of each control's text in `tokens`, by control. */
function positionsIn(copies: readonly ControlText[]): Map<string, number[]> {
  const found = new Map<string, number[]>();
  for (const { control, start, end, empty } of copies) {
    if (empty) continue;
    let positions = found.get(control);
    if (!positions) found.set(control, (positions = []));
    for (let at = start; at < end; at += 1) positions.push(at);
  }
  return found;
}

/** Whether `next` is the text of `kept` with other attributes. */
function isFormatted(kept: readonly Token[], next: readonly Token[]): boolean {
  if (kept.length !== next.length || contentOf(kept) !== contentOf(next)) return false;
  return kept.some(({ attributes }, at) => {
    const now = next[at]!.attributes;
    const keys = Object.keys(now);
    return (
      keys.length !== Object.keys(attributes).length ||
      keys.some((key) => now[key] !== attributes[key])
    );
  });
}

/**
 * Remember the decisions that `write` holds: it deletes suggested or struck text of a control,
 * and other text of the control stays. Call it after the write.
 */
export function rememberDecisions(
  registry: DocumentRegistry,
  text: Y.Text,
  write: Write & { readonly shownIdentities: TextIdentities | null }
): void {
  const { before, after, steps, shownIdentities } = write;
  if (!shownIdentities) return;
  const gone = new Set<number>();
  const from = new Map<number, number>();
  for (const step of steps) {
    if (step.op === 'eq') from.set(step.after, step.before);
    if (step.op === 'del' && revisionsOf(before[step.before]!).length > 0) gone.add(step.before);
  }
  const { doc } = registry;
  const earlier = decisionsOf.get(doc)?.some((decision) => decision.text === text) ?? false;
  if (gone.size === 0 && !earlier) return;
  const held = positionsIn(controlTexts(registry, write.id, before));
  const copies = controlTexts(registry, write.id, after);
  if (earlier) forgetEmptied(doc, text, new Set(positionsIn(copies).keys()));
  const clock = Y.getState(doc.store, doc.clientID) - 1;
  for (const [control, positions] of positionsIn(copies)) {
    // Text this edit types is new, and nobody else decides about it.
    const kept = positions.filter((at) => from.has(at));
    const lost = (held.get(control) ?? []).filter((at) => gone.has(at));
    if (kept.length === 0) continue;
    const known = decisionsOf.get(doc) ?? [];
    if (lost.length === 0) {
      // An accept of the insertion alone deletes nothing, but the text is no suggestion now.
      const last = known.filter((one) => one.text === text && one.control === control).at(-1);
      if (
        !last ||
        !isFormatted(
          last.kept,
          kept.map((at) => after[at]!)
        )
      )
        continue;
    }
    const deleted: Deleted[] = [];
    for (const at of lost) {
      const position = before[at]!.position;
      const id = position === undefined ? undefined : shownIdentities.items[position];
      const [client, itemClock] = numbersOf(id);
      if (!Number.isSafeInteger(client) || !Number.isSafeInteger(itemClock)) continue;
      deleted.push({ client: client!, clock: itemClock!, revisions: revisionsOf(before[at]!) });
    }
    if (deleted.length === 0 && lost.length > 0) continue;
    const identities = kept.flatMap((at) => {
      const position = before[from.get(at)!]!.position;
      return (position !== undefined && shownIdentities.ids[position]) || [];
    });
    if (known.length >= MAX_DECISIONS) known.shift();
    known.push({
      text,
      paragraph: write.id,
      control,
      clock,
      kept: kept.map((at) => after[at]!),
      identities: new Set(identities),
      deleted,
      deletedText: contentOf(lost.map((at) => before[at]!)),
      shared: copies.find((copy) => copy.control === control)?.properties.shared,
      values: null,
      returned: null,
    });
    decisionsOf.set(doc, known);
  }
}

/** Forget the decisions about controls that this replica emptied: it wants no value back. */
function forgetEmptied(doc: Y.Doc, text: Y.Text, filled: ReadonlySet<string>): void {
  const stay = decisionsOf
    .get(doc)!
    .filter((decision) => decision.text !== text || filled.has(decision.control));
  decisionsOf.set(doc, stay);
}

/** What the paragraph of a decision shows in the control, or null when the paragraph is gone. */
function shownIn(registry: DocumentRegistry, { text, paragraph, control, shared }: Decision) {
  if (registry.inline.textOf(paragraph) !== text || registry.isTombstoned(paragraph)) return null;
  if (text.length > registry.limits.maxTextLength) return null;
  const { hidden } = registry.inline.viewOf(paragraph).shown(text);
  const tokens = tokensOfText(text, hidden);
  const inside = tokens.filter((token) => {
    if (isAnchor(token)) return false;
    if (shared) return true;
    if (!token.attributes.w?.includes('"sdt"')) return false;
    const { wrap } = decodeAttributes(token.attributes, registry.limits, paragraph);
    return wrap.some((shell) => shell.id === control);
  });
  return { inside, identities: registry.inline.viewOf(paragraph).shown(text).identities };
}

/** Whether the paragraph is all that the control around it holds. */
function isAlone(registry: DocumentRegistry, paragraph: LogicalId): boolean {
  const content = registry.parentOf(paragraph);
  const record = content && registry.record(content);
  if (!record || !('childIds' in record)) return false;
  return record.childIds.filter((id) => !registry.isTombstoned(id)).length === 1;
}

/** The position in `text` right after the item, also when the item is deleted. */
function positionAfter(text: Y.Text, client: number, clock: number): number | null {
  const target = structAt(text.doc!, { client, clock });
  if (!target || target.parent !== text) return null;
  let position = 0;
  for (let item = firstItem(text); item; item = item.right) {
    const live = !item.deleted && item.countable;
    if (item === target) return position + (live ? clock - item.id.clock + 1 : 0);
    if (live) position += item.length;
  }
  return null;
}

/** Give the control around a paragraph the attributes and flags of the kept value. */
function writeValues(registry: DocumentRegistry, decision: Decision, step: Step): void {
  const { values, shared, kept, paragraph } = decision;
  if (!shared) return;
  const attributes = registry.schema.attributes as Y.Map<unknown>;
  for (const [key, value] of values ?? []) {
    if (attributes.get(key) === value) continue;
    if (value === null) {
      // Only a deletion: the key held the value of the text that goes.
      if (attributes.has(key)) attributes.delete(key);
      continue;
    }
    attributes.set(key, value);
    joinStep(step, attributes, key);
  }
  const now = controlTexts(registry, paragraph, kept)[0]?.properties.shared;
  for (const flag of now?.prompts ?? []) {
    // A flag that was there when this replica decided describes the text that it kept.
    const record = shared.prompts.includes(flag) ? undefined : registry.schema.nodes.get(flag);
    if (!record) continue;
    record.set(NODE_DELETED_FIELD, true);
    joinStep(step, record as Y.Map<unknown>, NODE_DELETED_FIELD);
  }
}

/**
 * Write the kept text of the last decision again, in the undo step of the first one. So the
 * control holds a value until the participant has taken back all of them.
 */
function writeAgain(
  registry: DocumentRegistry,
  first: Decision,
  decision: Decision,
  step: Step
): void {
  const { doc } = registry;
  const { text, kept } = decision;
  const place = first.deleted[0] ?? decision.deleted[0];
  if (!place) return;
  const { client, clock } = place;
  let position = positionAfter(text, client, clock);
  if (position === null) return;
  const from = Y.getState(doc.store, doc.clientID);
  for (let at = 0; at < kept.length;) {
    const { insert, attributes } = kept[at]!;
    if (typeof insert === 'string') {
      let characters = '';
      for (; at < kept.length && kept[at]!.attributes === attributes; at += 1) {
        const next = kept[at]!.insert;
        if (typeof next !== 'string') break;
        characters += next;
      }
      text.insert(position, characters, { ...attributes });
      position += characters.length;
      continue;
    }
    at += 1;
    if (!('n' in insert)) continue;
    const record = registry.schema.nodes.get(asLogicalId(insert.n));
    if (!record) continue;
    // A value, not a removed key: the other participant writes a deletion that is gone again.
    if (registry.isTombstoned(asLogicalId(insert.n))) record.set(NODE_DELETED_FIELD, false);
    text.insertEmbed(position, { ...insert }, { ...attributes });
    position += 1;
  }
  const to = Y.getState(doc.store, doc.clientID);
  first.returned = { from, to };
  writeValues(registry, decision, step);
  const written = Y.createDeleteSet();
  written.clients.set(doc.clientID, [{ clock: from, len: to - from }] as never);
  step.insertions = Y.mergeDeleteSets([step.insertions, written]);
  registry.inline.noteDrift();
}

/** Whether another participant decided about text that one of these decisions deleted. */
function isContested(doc: Y.Doc, group: readonly Decision[]): boolean {
  const decisions = textDecisionsOf(doc);
  if (decisions.empty) return false;
  return group.some(({ deleted }) =>
    deleted.some(({ client, clock, revisions }) =>
      revisions.some((revision) => decisions.decided(revision, client, clock))
    )
  );
}

/** What this replica deletes beside the text it wrote again, and the undo step for it. */
interface Beside {
  readonly step: Step;
  readonly identities: readonly string[];
  /** Another participant wrote it again, so the attributes of the control are contested too. */
  readonly rival: boolean;
}

/**
 * What goes once this replica wrote its kept text again, or null when that text is gone: the text that another participant
 * wrote again at the same time, or the first copy of either kept text, which an undo of the
 * other decision shows again.
 */
function besideReturned(
  registry: DocumentRegistry,
  { returned }: Decision,
  decision: Decision,
  group: readonly Decision[],
  transaction: Y.Transaction,
  stepOf: (id: Y.ID) => Step | undefined
): Beside | null {
  const { doc } = registry;
  const shown = shownIn(registry, decision);
  if (!shown || !returned) return null;
  const again: string[] = [];
  const theirs = new Map<number, { token: Token; characters: string; identities: string[] }>();
  let step: Step | undefined;
  for (const token of shown.inside) {
    const identity = shown.identities.ids[token.position!];
    const [client, clock] = numbersOf(shown.identities.items[token.position!]);
    if (!identity || client === undefined || clock === undefined) continue;
    // A redo writes the text once more, under the identity of the first write.
    const [author, first] = numbersOf(identity);
    if (author === doc.clientID && first! >= returned.from && first! < returned.to) {
      step ??= stepOf(Y.createID(client, clock));
      continue;
    }
    if (group.some(({ identities }) => identities.has(identity))) again.push(identity);
    if (client === doc.clientID || clock < (transaction.beforeState.get(client) ?? 0)) continue;
    let copy = theirs.get(client);
    if (!copy) theirs.set(client, (copy = { token, characters: '', identities: [] }));
    copy.characters += contentOf([token]);
    copy.identities.push(identity);
  }
  if (!step) return null;
  if (again.length > 0) return { step, identities: again, rival: false };
  const isPrompt = (token: Token, client: number): boolean =>
    controlTexts(registry, decision.paragraph, [token])[0]?.properties.prompt(client) === true;
  const mine = isPrompt(decision.kept[0]!, doc.clientID);
  for (const [client, { token, characters, identities }] of theirs) {
    // Only text that this replica deleted in its decision can be the other one's kept text.
    if (!characters || !group.some(({ deletedText }) => deletedText.includes(characters))) continue;
    const other = isPrompt(token, client);
    if (mine === other ? doc.clientID > client : other) return { step, identities, rival: true };
  }
  return { step, identities: [], rival: false };
}

/** Whether a change can show other text in the paragraph of a decision. */
function concerns({ changed, doc }: Y.Transaction, { text }: Decision): boolean {
  const touched = changed as ReadonlyMap<unknown, unknown>;
  return (
    touched.has(text) ||
    [TEXT_DELETIONS_KEY, TEXT_DECISIONS_KEY, TEXT_MARKS_KEY].some((key) =>
      touched.has(doc.getMap(key))
    )
  );
}

/** The decisions about each control's text, in the order this replica took them. */
function groupsOf(decisions: readonly Decision[]): Iterable<readonly Decision[]> {
  const groups = new Map<Y.Text, Map<string, Decision[]>>();
  for (const decision of decisions) {
    let controls = groups.get(decision.text);
    if (!controls) groups.set(decision.text, (controls = new Map()));
    const group = controls.get(decision.control);
    if (group) group.push(decision);
    else controls.set(decision.control, [decision]);
  }
  return [...groups.values()].flatMap((controls) => [...controls.values()]);
}

/** Return the value a decision of this replica kept, when another decision deleted it. */
export function returnKeptValues(
  transaction: Y.Transaction,
  registry: DocumentRegistry,
  history: Y.UndoManager
): void {
  const { doc } = registry;
  const decisions = decisionsOf.get(doc);
  if (!decisions) return;
  if (transaction.local) {
    for (const decision of decisions) {
      if (decision.values || !decision.shared) continue;
      const { attributes } = registry.schema;
      decision.values = new Map(
        decision.shared.valueKeys.flatMap((key) => {
          const value = attributes.get(key);
          return typeof value === 'string' || value === undefined
            ? [[key, value ?? null] as const]
            : [];
        })
      );
    }
    return;
  }
  const stepOf = (id: Y.ID): Step | undefined =>
    history.undoStack.find((entry) => Y.isDeleted(entry.insertions, id));
  const work: (() => void)[] = [];
  for (const group of groupsOf(decisions)) {
    if (!concerns(transaction, group[0]!)) continue;
    const standing = group.filter(({ clock }) => stepOf(Y.createID(doc.clientID, clock)));
    // Each decision keeps less text than the one before it, so the last one that stands counts.
    const last = standing.at(-1) ?? group.at(-1)!;
    const returned = group.find((decision) => decision.returned);
    const beside = returned && besideReturned(registry, returned, last, group, transaction, stepOf);
    if (beside) {
      const { step, identities, rival } = beside;
      if (identities.length === 0) continue;
      work.push(() => {
        const map = doc.getMap(TEXT_DELETIONS_KEY);
        for (const key of textDeletionsOf(doc).record(deletedRunsOf(identities)))
          joinStep(step, map, key);
        if (rival) writeValues(registry, last, step);
      });
      continue;
    }
    const [first] = standing;
    // Somebody deleted the text after it came back.
    if (!first || (returned && standing.includes(returned))) continue;
    if (!isContested(doc, standing)) continue;
    const shown = shownIn(registry, last);
    if (!shown || shown.inside.length > 0) continue;
    if (last.shared && !isAlone(registry, last.paragraph)) continue;
    const step = stepOf(Y.createID(doc.clientID, first.clock))!;
    work.push(() => writeAgain(registry, first, last, step));
  }
  if (work.length === 0) return;
  doc.transact(() => {
    for (const write of work) write();
  }, KEPT_VALUE);
}
