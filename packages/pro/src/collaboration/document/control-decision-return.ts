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
 * The participant who suggested a value can also take it back with undo while another accepts
 * it. The accepted text is then written again in the same way.
 *
 * Apart from that undo, only a recorded decision of another participant
 * (`paragraph-text-decisions.ts`) about text that this one deleted counts. Text that anyone else
 * deleted (`paragraph-text-deletions.ts`), or that a participant deleted after they kept it,
 * stays deleted. The question is answered once, when the control first shows that both decisions
 * met: a later deletion of the control or of its value brings nothing back.
 *
 * The decisions live in this session. Two participants who both close the document before their
 * decisions meet get no value back. A control around several paragraphs gets none either.
 * The same holds when one of them also splits the paragraph while they are apart.
 */
import * as Y from 'yjs';
import {
  controlTexts,
  ownTextOf,
  type ControlText,
  type SharedProperties,
} from './control-texts.ts';
import { asLogicalId, type LogicalId } from './identity.ts';
import { TEXT_DECISIONS_KEY, textDecisionsOf } from './paragraph-text-decisions.ts';
import {
  TEXT_DELETIONS_KEY,
  deletedRunsOf,
  textDeletionsOf,
  type TextDeletions,
} from './paragraph-text-deletions.ts';
import type { Token } from './paragraph-text-diff.ts';
import type { Write } from './paragraph-text-fields.ts';
import type { TextIdentities } from './paragraph-text-identity.ts';
import { TEXT_MARKS_KEY } from './paragraph-text-marks.ts';
import { REVISION_PREFIX } from './paragraph-text-revisions.ts';
import type { DocumentRegistry } from './registry.ts';
import { NODE_DELETED_FIELD } from './schema.ts';
import { joinStep } from './tombstone-guard.ts';
import { firstItem, structAt } from './yjs-items.ts';

const KEPT_VALUE = Symbol('docx-control-kept-value');
type Step = Y.UndoManager['undoStack'][number];

/** The most controls remembered per document; the oldest go first. */
const MAX_CONTROLS = 4096;

/** A character or embed that a decision deleted, with the revisions that held it. */
interface Deleted {
  readonly client: number;
  readonly clock: number;
  /** The identity that a deletion records, or null for an embed, which has none. */
  readonly identity: string | null;
  readonly revisions: readonly string[];
}

interface Kept {
  readonly token: Token;
  readonly identity: string | null;
  /** The item that holds it, `client:clock`. A redo keeps the identity and makes a new item. */
  readonly item: string | null;
}

/** One undo step of this replica that decided about the text of a control. */
interface Decision {
  /** The last clock of this replica in the decision's write: it finds the undo step. */
  readonly clock: number;
  readonly kept: readonly Kept[];
  readonly deleted: readonly Deleted[];
  readonly deletedText: string;
  readonly shared: SharedProperties | undefined;
  /** For a control around the paragraph, the attributes that repeat the kept value, if set. */
  values: ReadonlyMap<string, string | null> | null;
}

/** The decisions of this replica about one control, in order, until another decision met them. */
interface Decided {
  readonly text: Y.Text;
  readonly paragraph: LogicalId;
  readonly control: string;
  readonly decisions: Decision[];
  /** Another decision met these, and the control keeps the value that it got then. */
  met: boolean;
  /** The clocks of this replica that hold the kept text written again. */
  returned: { readonly from: number; readonly to: number } | null;
}

/** The decided controls of a document, by the text that holds them. */
interface Remembered {
  readonly byText: Map<Y.Text, Decided[]>;
  readonly order: Set<Decided>;
}
const rememberedOf = new WeakMap<Y.Doc, Remembered>();

function remember(doc: Y.Doc, entry: Decided): void {
  let known = rememberedOf.get(doc);
  if (!known) rememberedOf.set(doc, (known = { byText: new Map(), order: new Set() }));
  if (known.order.size >= MAX_CONTROLS) {
    const [oldest] = known.order;
    known.order.delete(oldest!);
    const left = known.byText.get(oldest!.text)!.filter((one) => one !== oldest);
    if (left.length > 0) known.byText.set(oldest!.text, left);
    else known.byText.delete(oldest!.text);
  }
  known.order.add(entry);
  const list = known.byText.get(entry.text);
  if (list) list.push(entry);
  else known.byText.set(entry.text, [entry]);
}

const revisionsOf = ({ attributes }: Token): string[] =>
  Object.keys(attributes).filter((key) => key.startsWith(REVISION_PREFIX));

const contentOf = (tokens: readonly Token[]): string =>
  tokens.map(({ insert }) => (typeof insert === 'string' ? insert : '')).join('');

const tokensOf = (kept: readonly Kept[]): Token[] => kept.map(({ token }) => token);

/** The client and clock that an item ID or an identity names. */
const numbersOf = (id: string | null | undefined): number[] =>
  id ? id.split(':').map(Number) : [];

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
function isFormatted(kept: readonly Kept[], next: readonly Kept[]): boolean {
  if (kept.length !== next.length || contentOf(tokensOf(kept)) !== contentOf(tokensOf(next)))
    return false;
  return kept.some(({ token: { attributes } }, at) => {
    const now = next[at]!.token.attributes;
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
  const earlier = new Map(
    (rememberedOf.get(doc)?.byText.get(text) ?? [])
      .filter(({ met }) => !met)
      .map((entry) => [entry.control, entry])
  );
  if (gone.size === 0 && earlier.size === 0) return;
  const held = positionsIn(controlTexts(registry, write.id, before));
  const copies = controlTexts(registry, write.id, after);
  const clock = Y.getState(doc.store, doc.clientID) - 1;
  for (const [control, positions] of positionsIn(copies)) {
    // Text this edit types is new, and nobody else decides about it.
    const kept = positions
      .filter((at) => from.has(at))
      .map((at): Kept => {
        const position = before[from.get(at)!]!.position;
        const identity = position === undefined ? null : shownIdentities.ids[position];
        const item = position === undefined ? null : shownIdentities.items[position];
        return { token: after[at]!, identity: identity ?? null, item: item ?? null };
      });
    if (kept.length === 0) continue;
    const lost = (held.get(control) ?? []).filter((at) => gone.has(at));
    const entry = earlier.get(control);
    if (lost.length === 0) {
      // An accept of the insertion alone deletes nothing, but the text is no suggestion now.
      const last = entry?.decisions.at(-1);
      if (!last || !isFormatted(last.kept, kept)) continue;
    }
    const deleted = lost.flatMap((at): Deleted[] => {
      const position = before[at]!.position;
      if (position === undefined) return [];
      const [client, itemClock] = numbersOf(shownIdentities.items[position]);
      const identity = shownIdentities.ids[position] ?? null;
      if (!Number.isSafeInteger(client) || !Number.isSafeInteger(itemClock)) return [];
      const revisions = revisionsOf(before[at]!);
      return [{ client: client!, clock: itemClock!, identity, revisions }];
    });
    if (deleted.length === 0 && lost.length > 0) continue;
    const decision: Decision = {
      clock,
      kept,
      deleted,
      deletedText: contentOf(lost.map((at) => before[at]!)),
      shared: copies.find((copy) => copy.control === control)?.properties.shared,
      values: null,
    };
    if (entry) entry.decisions.push(decision);
    else
      remember(doc, {
        text,
        paragraph: write.id,
        control,
        decisions: [decision],
        met: false,
        returned: null,
      });
  }
}

/** The value of each control in a paragraph, or null when the paragraph is gone. */
interface ShownValues {
  readonly values: ReadonlyMap<string, readonly Token[]>;
  readonly identities: TextIdentities;
}

function shownValues(registry: DocumentRegistry, { text, paragraph }: Decided): ShownValues | null {
  if (registry.inline.textOf(paragraph) !== text || registry.isTombstoned(paragraph)) return null;
  if (text.length > registry.limits.maxTextLength) return null;
  const { tokens, identities } = ownTextOf(registry, paragraph, text);
  const values = new Map<string, Token[]>();
  for (const [control, positions] of positionsIn(controlTexts(registry, paragraph, tokens)))
    values.set(
      control,
      positions.map((at) => tokens[at]!)
    );
  return { values, identities };
}

/** Whether the paragraph is all that the control around it holds. */
function isAlone(registry: DocumentRegistry, paragraph: LogicalId): boolean {
  const content = registry.parentOf(paragraph);
  const record = content && registry.record(content);
  if (!record || !('childIds' in record)) return false;
  return record.childIds.filter((id) => !registry.isTombstoned(id)).length === 1;
}

/** The position in `text` right after the item, also when the item is deleted. */
export function positionAfter(text: Y.Text, client: number, clock: number): number | null {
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
function writeValues(
  registry: DocumentRegistry,
  paragraph: LogicalId,
  { values, shared, kept }: Decision,
  step: Step
): void {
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
  const now = controlTexts(registry, paragraph, tokensOf(kept))[0]?.properties.shared;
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
  entry: Decided,
  first: Decision,
  decision: Decision,
  kept: readonly Token[],
  step: Step
): void {
  const { doc } = registry;
  const { text } = entry;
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
  entry.returned = { from, to };
  writeValues(registry, entry.paragraph, decision, step);
  const written = Y.createDeleteSet();
  written.clients.set(doc.clientID, [{ clock: from, len: to - from }] as never);
  step.insertions = Y.mergeDeleteSets([step.insertions, written]);
  registry.inline.noteDrift();
}

/** The participants whose decisions kept text that these decisions deleted. */
function opponentsOf(doc: Y.Doc, decisions: readonly Decision[]): Set<number> {
  const opponents = new Set<number>();
  const decided = textDecisionsOf(doc);
  if (decided.empty) return opponents;
  const deletions = textDeletionsOf(doc);
  for (const { deleted } of decisions)
    for (const { client, clock, identity, revisions } of deleted)
      for (const revision of revisions) {
        if (!decided.decided(revision, client, clock)) continue;
        const deleters = deletersOf(deletions, identity);
        // One who kept the text and then deleted it wants no value there.
        for (const person of decided.decidersOf(revision, client, clock))
          if (person !== doc.clientID && !deleters.has(person)) opponents.add(person);
      }
  return opponents;
}

function deletersOf(deletions: TextDeletions, identity: string | null): ReadonlySet<number> {
  if (identity === null) return new Set();
  const [client, clock] = numbersOf(identity);
  return deletions.deletersOf(client!, clock!);
}

/** The kept text without what somebody deleted for another reason than an opposite decision. */
function stillKept(doc: Y.Doc, { kept }: Decision, opponents: ReadonlySet<number>): Token[] {
  const deletions = textDeletionsOf(doc);
  return kept.flatMap(({ token, identity }) => {
    return [...deletersOf(deletions, identity)].every((person) => opponents.has(person))
      ? [token]
      : [];
  });
}

/**
 * Whether another participant took back, with undo, the suggestion `kept`.
 *
 * An undo and a typed deletion both record that their participant deleted the text. Only the
 * undo also removes the formatting that the same step wrote before that text: a deletion leaves
 * it, and the cleanup of Yjs removes only formatting after the text.
 */
function isTakenBack(kept: readonly Kept[], transaction: Y.Transaction): boolean {
  const { doc, deleteSet } = transaction;
  const [author, start] = numbersOf(kept[0]?.item);
  if (author === undefined || start === undefined || author === doc.clientID) return false;
  const deletions = textDeletionsOf(doc);
  for (const { identity, item } of kept) {
    const [client, clock] = numbersOf(item);
    if (client !== author || !Y.isDeleted(deleteSet, Y.createID(author, clock!))) return false;
    if ([...deletersOf(deletions, identity)].some((person) => person !== author)) return false;
  }
  const first = structAt(doc, { client: author, clock: start });
  if (!first || first.id.clock !== start) return false;
  for (let { left } = first; left?.content instanceof Y.ContentFormat; { left } = left)
    if (left.id.client === author && Y.isDeleted(deleteSet, left.id)) return true;
  return false;
}

/** What this replica deletes beside the text it wrote again, and the undo step for it. */
interface Beside {
  readonly step: Step;
  readonly identities: readonly string[];
  /** Another participant wrote it again, so the attributes of the control are contested too. */
  readonly rival: boolean;
}

/**
 * What goes once this replica wrote its kept text again, or null when that text is gone: the
 * text that another participant wrote again at the same time, or the first copy of either kept
 * text, which an undo of the other decision shows again.
 */
function besideReturned(
  registry: DocumentRegistry,
  { returned, decisions, control, paragraph }: Decided,
  last: Decision,
  shown: ShownValues,
  transaction: Y.Transaction,
  stepOf: (id: Y.ID) => Step | undefined
): Beside | null {
  const { doc } = registry;
  if (!returned) return null;
  const keptHere = new Set(decisions.flatMap(({ kept }) => kept.map(({ identity }) => identity)));
  const again: string[] = [];
  const theirs = new Map<number, { token: Token; characters: string; identities: string[] }>();
  let step: Step | undefined;
  for (const token of shown.values.get(control) ?? []) {
    const identity = shown.identities.ids[token.position!];
    const [client, clock] = numbersOf(shown.identities.items[token.position!]);
    if (!identity || client === undefined || clock === undefined) continue;
    // A redo writes the text once more, under the identity of the first write.
    const [author, first] = numbersOf(identity);
    if (author === doc.clientID && first! >= returned.from && first! < returned.to) {
      // An undo of another participant can put it back too, as text of theirs.
      step ??= stepOf(Y.createID(client, clock)) ?? stepOf(Y.createID(author, first!));
      continue;
    }
    if (keptHere.has(identity)) again.push(identity);
    if (client === doc.clientID || clock < (transaction.beforeState.get(client) ?? 0)) continue;
    let copy = theirs.get(client);
    if (!copy) theirs.set(client, (copy = { token, characters: '', identities: [] }));
    copy.characters += contentOf([token]);
    copy.identities.push(identity);
  }
  if (!step) return null;
  if (again.length > 0) return { step, identities: again, rival: false };
  const isPrompt = (token: Token, client: number): boolean =>
    controlTexts(registry, paragraph, [token])[0]?.properties.prompt(client) === true;
  const mine = isPrompt(last.kept[0]!.token, doc.clientID);
  for (const [client, { token, characters, identities }] of theirs) {
    // The other one's kept text is text that this replica deleted in its decision. A third
    // participant who decided as this one did writes the text that this one kept.
    const texts = [contentOf(tokensOf(last.kept)), ...decisions.map((one) => one.deletedText)];
    if (!characters || !texts.some((one) => one.includes(characters))) continue;
    const other = isPrompt(token, client);
    if (mine === other ? doc.clientID > client : other) return { step, identities, rival: true };
  }
  return { step, identities: [], rival: false };
}

/** Give each new decision about a control around the paragraph the attributes of its value. */
function rememberValues(registry: DocumentRegistry, { order }: Remembered): void {
  const { attributes } = registry.schema;
  for (const { decisions } of order)
    for (const decision of decisions) {
      if (decision.values || !decision.shared) continue;
      decision.values = new Map(
        decision.shared.valueKeys.flatMap((key) => {
          const value = attributes.get(key);
          return typeof value === 'string' || value === undefined
            ? [[key, value ?? null] as const]
            : [];
        })
      );
    }
}

/** Return the value a decision of this replica kept, when another decision deleted it. */
export function returnKeptValues(
  transaction: Y.Transaction,
  registry: DocumentRegistry,
  history: Y.UndoManager
): void {
  const { doc } = registry;
  const known = rememberedOf.get(doc);
  if (!known) return;
  if (transaction.local) return rememberValues(registry, known);
  const touched = transaction.changed as ReadonlyMap<unknown, unknown>;
  const recorded = [TEXT_DELETIONS_KEY, TEXT_DECISIONS_KEY, TEXT_MARKS_KEY].some((key) =>
    touched.has(doc.getMap(key))
  );
  const stepOf = (id: Y.ID): Step | undefined =>
    history.undoStack.find((entry) => Y.isDeleted(entry.insertions, id));
  const work: (() => void)[] = [];
  for (const [text, entries] of known.byText) {
    if (!recorded && !touched.has(text)) continue;
    // One read of the paragraph answers for all of its controls.
    let read: ShownValues | null | undefined;
    for (const entry of entries) {
      const { decisions, control, paragraph, returned } = entry;
      if (entry.met && !returned) continue;
      const opponents = entry.met ? null : opponentsOf(doc, decisions);
      if (opponents?.size === 0) {
        const { kept } = decisions.at(-1)!;
        if (!isTakenBack(kept, transaction)) continue;
        opponents.add(numbersOf(kept[0]!.item)[0]!);
      }
      const shown = (read ??= shownValues(registry, entry));
      if (!shown) break;
      const standing = decisions.filter(({ clock }) => stepOf(Y.createID(doc.clientID, clock)));
      const last = standing.at(-1) ?? decisions.at(-1)!;
      if (!opponents) {
        const beside = besideReturned(registry, entry, last, shown, transaction, stepOf);
        if (!beside || beside.identities.length === 0) continue;
        const { step, identities, rival } = beside;
        work.push(() => {
          const map = doc.getMap(TEXT_DELETIONS_KEY);
          for (const key of textDeletionsOf(doc).record(deletedRunsOf(identities)))
            joinStep(step, map, key);
          if (rival) writeValues(registry, paragraph, last, step);
        });
        continue;
      }
      const [first] = standing;
      if (!first) continue;
      const now = shown.values.get(control) ?? [];
      const mine = new Set(last.kept.flatMap(({ identity }) => identity ?? []));
      if (now.some(({ position }) => mine.has(shown.identities.ids[position!] ?? ''))) continue;
      entry.met = true;
      if (now.length > 0 || (last.shared && !isAlone(registry, paragraph))) continue;
      const kept = stillKept(doc, last, opponents);
      if (kept.length === 0) continue;
      const step = stepOf(Y.createID(doc.clientID, first.clock))!;
      work.push(() => writeAgain(registry, entry, first, last, kept, step));
    }
  }
  if (work.length === 0) return;
  doc.transact(() => {
    for (const write of work) write();
  }, KEPT_VALUE);
}
