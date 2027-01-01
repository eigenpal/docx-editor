/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
/**
 * One value for a content control that two participants set at the same time.
 *
 * Both replace the text of the control (`w:sdtContent`, ECMA-376 Part 1 §17.5.2.34 and
 * §17.5.2.36), so both values arrive, side by side. A dropdown (§17.5.2.15), a combo box
 * (§17.5.2.5), a date (§17.5.2.7) and a checkbox hold one choice, so one value has to go. A
 * value always replaces placeholder text (§17.5.2.39), and otherwise the value of the higher
 * client ID stays: Yjs keeps the attributes of that client as well, such as `w:lastValue`.
 *
 * The author of the value that stays deletes the other one, in the undo step that set the
 * value. An undo of that step therefore shows the other participant's value.
 *
 * An undo or redo can also put an old value back beside one another participant set. The
 * author of the value they set deletes the old one: nobody chose it again. Text that was part
 * of the value they set, and that somebody deleted since, returns to it. Placeholder text
 * removes only what the person who cleared the control had. Text they did not have replaces it.
 *
 * Text whose author already had the value is an edit of it, not another value, and stays. When
 * this replica cannot tell, both stay: showing two values is better than losing typed text.
 *
 * Suggestions (tracked changes, §17.13.5) all stay, for the reviewer to accept or reject. Only
 * placeholder text goes, as it does beside a value.
 */
import * as Y from 'yjs';
import { isBaselineClient } from '../compact/layout.ts';
import {
  controlTexts,
  isSplit,
  ownTextOf,
  paragraphOfText,
  type ControlText,
} from './control-texts.ts';
import { rememberWritten } from './control-value-attributes.ts';
import { hadHere, promptedHere, replacedHere, setHere, writtenAt } from './control-value-writes.ts';
import { asLogicalId, type LogicalId } from './identity.ts';
import { tokensOfText, type Token } from './paragraph-text-diff.ts';
import { itemIdentity } from './paragraph-text-identity.ts';
import {
  Coverage,
  TEXT_DELETIONS_KEY,
  deletedRunsOf,
  deletionsChangedIn,
  textDeletionsOf,
  type DeletedRun,
} from './paragraph-text-deletions.ts';
import { textMarksOf } from './paragraph-text-marks.ts';
import type { DocumentRegistry } from './registry.ts';
import { NODE_DELETED_FIELD, childArrayOf, isNodeMap } from './schema.ts';
import { joinStep } from './tombstone-guard.ts';
import { firstItem, itemsWrittenSince, mapEntry, structAt } from './yjs-items.ts';

const ONE_VALUE = Symbol('docx-control-value-copy');
type Step = Y.UndoManager['undoStack'][number];

/** A copy of a control's value, with the shared items that hold it and who wrote them. */
interface Copy extends ControlText {
  readonly items: readonly Y.Item[];
  readonly client: number;
  /** An undo or redo put it back: its writer did not set it again. */
  readonly putBack: boolean;
  /** Several people typed in the text, and this is what one of them wrote. */
  readonly partial: boolean;
}

const isEmbedded = ({ items }: Copy): boolean => items[0]!.content instanceof Y.ContentEmbed;

/**
 * The steps that withdraw a deletion. After an undo put a value back, its redo (`again`) removes
 * the value once more, so placeholder text that the value removed shows again then.
 */
interface Withdrawal {
  readonly step: Step;
  readonly again?: Step;
}

function joinSteps({ step, again }: Withdrawal, record: Y.Map<unknown>, field: string): void {
  joinStep(step, record, field);
  if (again) joinStep(again, record, field);
}

/** Whether the undo of these steps already withdraws the entry `key` of `map`. */
const holdsRecord = ({ step, again }: Withdrawal, map: Y.Map<unknown>, key: string): boolean => {
  const id = mapEntry(map, key)?.id;
  return (
    id !== undefined &&
    Y.isDeleted(step.insertions, id) &&
    (!again || Y.isDeleted(again.insertions, id))
  );
};

/** What the steps of this replica delete, collected before anything is written. */
class Losses {
  /** The identities of characters: an undo writes them again as new items (`itemIdentity`). */
  readonly runs = new Map<Step, { readonly by: Withdrawal; readonly identities: string[] }[]>();
  readonly nodes = new Map<LogicalId, Withdrawal>();
  /** Attributes to write again: Yjs kept the write of the participant whose value goes. */
  readonly attributes = new Map<string, { readonly step: Step; readonly value: string }>();
  /** Per step that made a choice, the clients whose choice it replaces. */
  readonly choices = new Map<Step, Set<number>>();

  drop(step: Step, text: Y.Text, copy: Copy, again?: Step): void {
    // Empty text has nothing to hide, and beside a value it does not show.
    if (copy.empty) return;
    if (isEmbedded(copy)) {
      this.nodes.set(asLogicalId(copy.text), { step, again });
      return;
    }
    let runs = this.runs.get(step);
    if (!runs) this.runs.set(step, (runs = []));
    let run = runs.find(({ by }) => by.again === again);
    if (!run) runs.push((run = { by: { step, again }, identities: [] }));
    run.identities.push(...identitiesOf(text, copy));
  }

  choose(step: Step, client: number): void {
    let clients = this.choices.get(step);
    if (!clients) this.choices.set(step, (clients = new Set()));
    clients.add(client);
  }
}

const identitiesOf = (text: Y.Text, { items }: Copy): string[] =>
  items.flatMap((item) =>
    Array.from({ length: item.length }, (_, at) => itemIdentity(text, item, at))
  );

/** How many entries the search for what a writer had seen passes. */
const MAX_SEEN = 1024;

/**
 * Whether the writer of `copy` had the value that `client` set at `clock`. Yjs places text
 * beside entries its writer had, and those beside entries that their own writers had. An entry
 * `client` wrote at `clock` or later is enough: whoever has it has the value too. Undefined when
 * the search passed too many entries to tell.
 */
function sawValue(
  doc: Y.Doc,
  copy: Copy,
  clock: number,
  client = doc.clientID
): boolean | undefined {
  const seen = new Set<unknown>();
  const pending: (Y.ID | null)[] = [copy.items[0]!.origin, copy.items[0]!.rightOrigin];
  while (pending.length > 0) {
    if (seen.size >= MAX_SEEN) return undefined;
    const id = pending.pop();
    if (!id) continue;
    if (id.client === client && id.clock >= clock) return true;
    const item = structAt(doc, id);
    if (!item || seen.has(item)) continue;
    seen.add(item);
    pending.push(item.origin, item.rightOrigin);
  }
  return false;
}

/**
 * Whether the writer of `theirs` cannot have had `mine`: it now stands between two entries that
 * were neighbors when they wrote. The markers of the same edit come before its text.
 */
function wroteWithout(text: Y.Text, doc: Y.Doc, theirs: Copy, mine: Copy): boolean {
  const { rightOrigin } = theirs.items[0]!;
  let { origin } = theirs.items[0]!;
  let left = origin && structAt(doc, origin);
  for (let steps = 0; left && steps < MAX_SEEN; steps += 1) {
    if (left.id.client !== theirs.client || !(left.content instanceof Y.ContentFormat)) break;
    origin = left.origin;
    left = origin && structAt(doc, origin);
  }
  const right = rightOrigin && structAt(doc, rightOrigin);
  // An entry that is gone says nothing.
  if ((origin && !left) || (rightOrigin && !right) || (left && left === right)) return false;
  let item = left ? left.right : firstItem(text);
  for (let steps = 0; item && item !== right && steps < MAX_SEEN; steps += 1) {
    if (mine.items.includes(item)) return true;
    item = item.right;
  }
  return false;
}

/** The copies with the live items that hold them. Text that several people typed gives several. */
function withItems(
  text: Y.Text,
  tokens: readonly Token[],
  hidden: ReadonlySet<number>,
  texts: readonly ControlText[]
): Copy[] {
  const copies: Copy[] = [];
  const marks = text.doc ? textMarksOf(text.doc) : null;
  let position = 0;
  let item = firstItem(text);
  /** Whether a part of the item at `position` shows from `start` to `end`. */
  const shows = (length: number, start: number, end: number): boolean => {
    const last = Math.min(position + length, end);
    for (let at = Math.max(position, start); at < last; at += 1) if (!hidden.has(at)) return true;
    return false;
  };
  for (const found of texts) {
    const items: Y.Item[] = [];
    const start = tokens[found.start]!.position!;
    const end = tokens[found.end - 1]!.position! + 1;
    for (; item && position < end; item = item.right) {
      if (item.deleted || !item.countable) continue;
      if (shows(item.length, start, end)) items.push(item);
      position += item.length;
    }
    const clients = new Set(items.map((part) => part.id.client));
    for (const client of clients) {
      const own = clients.size === 1 ? items : items.filter((part) => part.id.client === client);
      // An embed has no restore mark, only the one for the item it replaces.
      const putBack = own.every(
        ({ id }) =>
          !!marks?.origin('restore', client, id.clock) ||
          !!marks?.origin('replace', client, id.clock)
      );
      copies.push({ ...found, items: own, client, putBack, partial: clients.size > 1 });
    }
  }
  return copies;
}

/** The format key that holds the wrappers around a run, such as an inline `w:sdt`. */
const KEY_WRAP = 'w';

/** The most deletions kept per text; the oldest go first. */
const MAX_DELETIONS = 1024;

/** Characters that another participant deleted while a value of this replica was beside them. */
interface Deletion {
  readonly client: number;
  readonly from: number;
  readonly to: number;
  /** This replica's clock when the deletion arrived. */
  readonly at: number;
}
const deletions = new WeakMap<Y.Text, Deletion[]>();

function identityOf(text: Y.Text, item: Y.Item): [client: number, clock: number] {
  const [client, clock] = itemIdentity(text, item, 0).split(':').map(Number);
  return [client!, clock!];
}

/**
 * Keep what `transaction` deletes in `text`, if this replica has content there. IDs only. When
 * that content is in a control in the line (`w` holds its wrapper), only text in one counts.
 */
function rememberDeletions(text: Y.Text, transaction: Y.Transaction): void {
  const { doc, deleteSet } = transaction;
  if (deleteSet.clients.size === 0) return;
  const inside: Deletion[] = [];
  const outside: Deletion[] = [];
  let wrapped = false;
  let own = false;
  let ownInside = false;
  const at = Y.getState(doc.store, doc.clientID);
  for (let item = firstItem(text); item; item = item.right) {
    const { client, clock } = item.id;
    if (!item.deleted) {
      if (item.content instanceof Y.ContentFormat) {
        if (item.content.key === KEY_WRAP) wrapped = item.content.value !== null;
      } else if (item.countable && client === doc.clientID) {
        own = true;
        ownInside ||= wrapped;
      }
    } else if (!hasArrived(item, transaction) && Y.isDeleted(deleteSet, item.id)) {
      const found = wrapped ? inside : outside;
      const [by, from] = identityOf(text, item);
      found.push({ client, from: clock, to: clock + item.length, at });
      // Text that an undo put back keeps the identity of the text it came from.
      if (by !== client || from !== clock)
        found.push({ client: by, from, to: from + item.length, at });
    }
  }
  const found = ownInside ? inside : [...inside, ...outside];
  if (!own || found.length === 0) return;
  const kept = deletions.get(text) ?? [];
  for (const next of found) {
    const last = kept.at(-1);
    // Text deleted one character at a time is one entry.
    if (last && last.client === next.client && last.at === next.at) {
      if (next.from <= last.to && next.to >= last.from) {
        const from = Math.min(last.from, next.from);
        kept[kept.length - 1] = { ...last, from, to: Math.max(last.to, next.to) };
        continue;
      }
    }
    kept.push(next);
  }
  deletions.set(text, kept.slice(-MAX_DELETIONS));
}

/**
 * Whether `old`, which an undo or redo put back, was part of the value that `mine` still holds:
 * it was there when `mine` was, until another participant deleted it. A value that `mine`
 * replaced was deleted before `mine` was written.
 */
function wasBeside(text: Y.Text, old: Copy, mine: Copy): boolean {
  const kept = old.putBack ? deletions.get(text) : undefined;
  if (!kept) return false;
  return old.items.some((item) => {
    const [client, clock] = identityOf(text, item);
    return kept.some(
      (gone) =>
        gone.client === client &&
        clock >= gone.from &&
        clock < gone.to &&
        mine.items.some((part) => part.id.clock < gone.at)
    );
  });
}

/** Whether a text holds content this replica wrote and content that `brought` finds. */
function isShared(text: Y.Text, client: number, brought: (item: Y.Item) => boolean): boolean {
  let own = false;
  let other = false;
  for (let item = firstItem(text); item && !(own && other); item = item.right) {
    if (item.deleted || !item.countable) continue;
    if (item.id.client === client) own = true;
    other ||= brought(item);
  }
  return own && other;
}

/** The items whose deletion records `runs` name, which can show again now. */
function itemsIn(doc: Y.Doc, runs: readonly DeletedRun[]): ReadonlySet<Y.Item> {
  const found = new Set<Y.Item>();
  for (const { client, from, to } of runs)
    for (let clock = from; clock < to;) {
      const item = structAt(doc, { client, clock });
      if (!item) break;
      if (!item.deleted && item.parent instanceof Y.Text) found.add(item);
      clock = item.id.clock + item.length;
    }
  return found;
}

/**
 * Whether an item is a copy of text whose deletion records `runs` name. Somebody can put text
 * back twice, and the copy that shows can be one that this replica wrote before.
 */
function copiesOf(doc: Y.Doc, runs: readonly DeletedRun[]): (item: Y.Item) => boolean {
  const ranges = new Map<number, DeletedRun[]>();
  for (const run of runs) {
    const same = ranges.get(run.client);
    if (same) same.push(run);
    else ranges.set(run.client, [run]);
  }
  const named = new Map([...ranges].map(([client, same]) => [client, Coverage.of(same)]));
  const marks = textMarksOf(doc);
  const known = new Map<Y.Item, boolean>();
  return (item) => {
    let found = known.get(item);
    if (found !== undefined) return found;
    found = false;
    const { client, clock } = item.id;
    const text = item.parent;
    if (
      text instanceof Y.Text &&
      (['move', 'restore', 'replace'] as const).some((kind) =>
        marks.maybeMarked(kind, client, clock, clock + item.length)
      )
    )
      for (let at = 0; at < item.length && !found; at += 1) {
        const [from, original] = itemIdentity(text, item, at).split(':').map(Number);
        found = named.get(from!)?.has(original!) === true;
      }
    known.set(item, found);
    return found;
  };
}

const hasArrived = (item: Y.Item, { beforeState }: Y.Transaction): boolean =>
  item.id.clock >= (beforeState.get(item.id.client) ?? 0);

/** Whether a copy says that the control has no value: placeholder text, or no text at all. */
const isBlank = (text: Y.Text, copy: Copy): boolean =>
  copy.empty || copy.properties.prompt(copy.client) || promptedHere(text, copy.text);

/** Whether an undo or redo put back a copy that its writer had not written. */
const isReturned = (text: Y.Text, { items, client, putBack }: Copy): boolean =>
  putBack && items.every((item) => identityOf(text, item)[0] !== client);

/**
 * Whether the participant who cleared the control had `old`, by the entries it first came from.
 * Text they did not have is not what they cleared. Everybody has what the document opened with.
 */
function sawText(text: Y.Text, doc: Y.Doc, cleared: Copy, old: Copy): boolean {
  // The person who cleared the control knows what they had. Only they decide about text that an
  // undo returned for somebody else (`isReturned`). Elsewhere both must reach the same answer.
  const known = cleared.client === doc.clientID && isReturned(text, old);
  const deletions = textDeletionsOf(doc);
  return old.items.every((item) => {
    const [client, clock] = identityOf(text, item);
    const had = known ? hadHere(text, cleared.text, client, clock) : undefined;
    if (had === false) return false;
    // Placeholder text can also follow crossed deletions: then others deleted the rest.
    for (let at = 0; at < item.length; at += 1) {
      const [from, original] = itemIdentity(text, item, at).split(':').map(Number);
      if (!deletions.deletersOf(from!, original!).has(cleared.client)) return false;
    }
    return had ?? (isBaselineClient(client) || sawValue(doc, cleared, clock, client) === true);
  });
}

/**
 * Whether `old`, which an undo or redo put back, gives way to `set`, which another participant
 * set. Text that two people set in a text control stays, as text they type does.
 */
function givesWay(text: Y.Text, doc: Y.Doc, old: Copy, set: Copy): boolean {
  // Empty text shows nothing beside a value, so there is nothing to choose between.
  if (!old.putBack || set.putBack || set.empty) return false;
  if (isBlank(text, old)) return true;
  return isBlank(text, set) ? sawText(text, doc, set, old) : old.properties.choice;
}

/**
 * What becomes of two copies of one control's value, seen by the author of `mine`:
 * - `value`: mine stays, because the other one is no value.
 * - `choice`: mine stays, because of its author.
 * - `repeat`: mine stays if the same step also made a choice that stays.
 * - `theirs`: the other one stays, and its author deletes mine.
 * - null: both stay, as text typed by two people does.
 */
function compare(
  text: Y.Text,
  doc: Y.Doc,
  mine: Copy,
  theirs: Copy,
  /**
   * Whether a comment anchor or a bookmark splits the value. Text on the other side of it does
   * not name `mine` (`sawValue`), so both stay unless their author cannot have had `mine`.
   */
  split: () => boolean
): 'value' | 'choice' | 'repeat' | 'theirs' | null {
  if (theirs.revision) return null;
  // The author of a suggestion removes placeholder text that arrives beside it.
  if (mine.revision)
    return !theirs.empty && !theirs.struck && isBlank(text, theirs) ? 'value' : null;
  // Placeholder text holds no value that returned text can be a part of.
  if (!isBlank(text, mine) && wasBeside(text, theirs, mine)) return null;
  if (givesWay(text, doc, mine, theirs)) return 'theirs';
  const clock = writtenAt(text, mine.text);
  // Text this replica typed inside the value is no choice, so the value stays with it.
  if (
    givesWay(text, doc, theirs, mine) &&
    (clock !== undefined ||
      setHere(
        text,
        mine.items.map((item) => item.id.clock)
      ))
  )
    return 'choice';
  const blank = isBlank(text, mine);
  if (blank !== isBlank(text, theirs)) return blank ? 'theirs' : 'value';
  if (clock === undefined) return null;
  if (!blank && !mine.properties.choice)
    return mine.properties.bound &&
      mine.client > theirs.client &&
      sawValue(doc, theirs, clock) === false
      ? 'repeat'
      : null;
  // A checkbox is set with a `w:sym`, so text beside its mark is a label that somebody typed.
  if (mine.properties.symbol && !isEmbedded(theirs)) return null;
  if (replacedHere(text, theirs.text)) return 'choice';
  if (sawValue(doc, theirs, clock) !== false) return null;
  if (split() && !wroteWithout(text, doc, theirs, mine)) return null;
  return mine.client > theirs.client ? 'choice' : 'theirs';
}

/**
 * What becomes of placeholder text of this replica that shows again beside text it typed since:
 * a control has no placeholder text once somebody types in it, so it goes.
 */
function besideOwnPrompt(text: Y.Text, mine: Copy, theirs: Copy): 'value' | 'theirs' | null {
  // The text can show again instead: another participant took their deletion of it back.
  const shows = promptedHere(text, mine.text);
  if (shows === promptedHere(text, theirs.text)) return null;
  const [value, prompt] = shows ? [theirs, mine] : [mine, theirs];
  if (prompt.revision || value.empty || value.revision === 'deleted') return null;
  if (value.revision && prompt.struck) return null;
  return shows ? 'theirs' : 'value';
}

/** Placeholder text of this replica, and the identities of the returned text beside it. */
interface GivenWay {
  readonly step: Step;
  readonly mine: Copy;
  readonly flags: readonly LogicalId[];
  readonly text: Y.Text;
  readonly by: string[];
}

/** Placeholder text that this replica deleted because of returned text, by its records. */
interface HiddenPrompt {
  readonly text: Y.Text;
  readonly control: string;
  readonly keys: readonly string[];
  readonly flags: readonly LogicalId[];
  readonly by: readonly string[];
}
const hiddenPrompts = new WeakMap<Y.Doc, HiddenPrompt[]>();

/**
 * Show the placeholder text again after a redo removed the returned text that replaced it, when
 * the control is empty. A participant who removes the whole control deletes its placeholder
 * text too (`deletedWithControls`), so it stays away then.
 */
function showHiddenPrompts(registry: DocumentRegistry): void {
  const { doc } = registry;
  const hidden = hiddenPrompts.get(doc);
  if (!hidden) return;
  const deletions = textDeletionsOf(doc);
  const isGone = (identity: string): boolean => {
    const [client, clock] = identity.split(':').map(Number);
    return deletions.isDeleted(client!, clock!);
  };
  const ready = hidden.filter(({ by }) => by.every(isGone));
  if (ready.length === 0) return;
  hiddenPrompts.set(
    doc,
    hidden.filter((entry) => !ready.includes(entry))
  );
  const again = ready.filter(({ text, control }) => {
    const paragraph = paragraphOfText(registry, text);
    if (!paragraph || text.length > registry.limits.maxTextLength) return false;
    const { tokens } = ownTextOf(registry, paragraph, text);
    return !controlTexts(registry, paragraph, tokens).some(
      (found) => found.control === control && !found.empty
    );
  });
  if (again.length === 0) return;
  doc.transact(() => {
    for (const { keys, flags } of again) {
      deletions.withdraw(keys);
      for (const id of flags) registry.schema.nodes.get(id)?.set(NODE_DELETED_FIELD, false);
    }
  }, ONE_VALUE);
}

/** What changed around the values that this replica compares. */
interface Change {
  readonly texts: ReadonlySet<Y.Text>;
  /** Whether the change brought an item, or shows it again. */
  readonly brought: (item: Y.Item) => boolean;
  /** For a change from another participant. */
  readonly transaction?: Y.Transaction;
}

/** Decide between the values that an update from another participant puts side by side. */
export function collapseControlValues(
  transaction: Y.Transaction,
  registry: DocumentRegistry,
  history: Y.UndoManager
): void {
  if (transaction.local) return;
  showHiddenPrompts(registry);
  // An undo can withdraw the deletion of placeholder text that somebody typed beside since.
  const changed = deletionsChangedIn(transaction);
  const again = itemsIn(transaction.doc, changed);
  const isCopy = changed.length > 0 ? copiesOf(transaction.doc, changed) : () => false;
  const texts = new Set<Y.Text>();
  for (const [type] of transaction.changed) if (type instanceof Y.Text) texts.add(type);
  for (const { parent } of again) texts.add(parent as Y.Text);
  const brought = (item: Y.Item): boolean =>
    again.has(item) ||
    isCopy(item) ||
    (item.id.client !== transaction.doc.clientID && hasArrived(item, transaction));
  collapse({ texts, brought, transaction }, registry, history);
}

/**
 * An undo or redo of this replica can put its text back beside the placeholder text of a
 * participant who did not have that text. Call it after the step, with the clock before it.
 */
export function collapseBesidePutBack(
  registry: DocumentRegistry,
  history: Y.UndoManager,
  from: number
): void {
  const { doc } = registry;
  const texts = new Set<Y.Text>();
  for (const item of itemsWrittenSince(doc, from))
    if (item.countable && item.parent instanceof Y.Text) texts.add(item.parent);
  if (texts.size === 0) return;
  collapse({ texts, brought: (item) => item.id.client !== doc.clientID }, registry, history);
}

function collapse(change: Change, registry: DocumentRegistry, history: Y.UndoManager): void {
  const { transaction, brought } = change;
  const { doc } = registry;
  const losses = new Losses();
  const stepOf = (id: Y.ID): Step | undefined =>
    history.undoStack.find((entry) => Y.isDeleted(entry.insertions, id));
  /** The step that wrote a copy, by the entries it first came from when an undo put it back. */
  function stepOfCopy(text: Y.Text, { items }: Copy): Step | undefined {
    for (const item of items) {
      const step = stepOf(item.id) ?? stepOf(Y.createID(...identityOf(text, item)));
      if (step) return step;
    }
    return undefined;
  }
  /** The redo step that removes a copy which an undo put back. */
  const againOf = ({ items, putBack }: Copy): Step | undefined =>
    putBack
      ? history.redoStack.find((entry) => items.some(({ id }) => Y.isDeleted(entry.insertions, id)))
      : undefined;
  const noStep = {
    insertions: Y.createDeleteSet(),
    deletions: Y.createDeleteSet(),
    meta: new Map(),
  };
  /** Copies of a text control that repeats a value: decided once every choice is known. */
  const repeats: { readonly step: Step; readonly text: Y.Text; readonly theirs: Copy }[] = [];
  /** Placeholder text of this replica beside text that another participant's undo returned. */
  const givenWay = new Map<string, GivenWay>();

  const flagsBy = (client: number, flags: readonly LogicalId[] = []): LogicalId[] =>
    flags.filter((flag) => mapEntry(registry.schema.nodes, flag)?.id.client === client);

  /**
   * Placeholder text can arrive with the deletion that another participant's step made. A value
   * of this replica beside it deletes it too, so it stays away when that step is undone.
   */
  function dropHiddenPrompts(text: Y.Text, shown: readonly Copy[]): void {
    const paragraph = paragraphOfText(registry, text)!;
    const none = new Set<number>();
    const tokens = tokensOfText(text, none);
    const known = new Set(shown.map((copy) => copy.text));
    for (const theirs of withItems(text, tokens, none, controlTexts(registry, paragraph, tokens))) {
      if (known.has(theirs.text) || theirs.revision || theirs.partial) continue;
      if (theirs.client === doc.clientID || !theirs.items.some(brought)) continue;
      const flags = flagsBy(theirs.client, theirs.properties.shared?.deletedPrompts);
      if (flags.length === 0 && !isBlank(text, theirs)) continue;
      const mine = shown.find(
        (copy) =>
          copy.control === theirs.control &&
          copy.client === doc.clientID &&
          copy.revision !== 'deleted' &&
          !(copy.revision && theirs.struck) &&
          !isBlank(text, copy)
      );
      const step = mine && stepOfCopy(text, mine);
      if (!step) continue;
      const again = againOf(mine);
      losses.drop(step, text, theirs, again);
      for (const flag of flags) losses.nodes.set(flag, { step, again });
    }
  }

  for (const type of change.texts) {
    if (type.length > registry.limits.maxTextLength) continue;
    if (transaction?.changed.has(type as never)) rememberDeletions(type, transaction);
    if (!isShared(type, doc.clientID, brought)) continue;
    const paragraph = paragraphOfText(registry, type);
    if (!paragraph) continue;
    const { tokens, hidden } = ownTextOf(registry, paragraph, type);
    const copies = withItems(type, tokens, hidden, controlTexts(registry, paragraph, tokens));
    if (transaction && hidden.size > 0) dropHiddenPrompts(type, copies);
    for (const mine of copies) {
      if (mine.client !== doc.clientID) continue;
      const wrote = stepOfCopy(type, mine);
      // Text that an undo returned can have no step of its own. Its redo removes it once more,
      // and after a new edit there is no redo.
      const step = wrote ?? againOf(mine) ?? (mine.putBack ? noStep : undefined);
      if (!step) continue;
      for (const theirs of copies) {
        if (theirs.control !== mine.control || theirs.text === mine.text) continue;
        if (theirs.partial || !theirs.items.some(brought)) continue;
        const outcome =
          theirs.client === mine.client
            ? besideOwnPrompt(type, mine, theirs)
            : compare(type, doc, mine, theirs, () =>
                isSplit(registry, paragraph, tokens, mine.control)
              );
        // Text that several people typed is no choice. It only removes placeholder text.
        if (!outcome || (mine.partial && outcome !== 'value')) continue;
        if (!wrote && !(outcome === 'value' && isBlank(type, theirs))) continue;
        // A step of this replica decides only about placeholder text, its own one too.
        if (!transaction && outcome !== 'value' && !(outcome === 'theirs' && isBlank(type, mine)))
          continue;
        if (outcome === 'repeat') {
          repeats.push({ step, text: type, theirs });
          continue;
        }
        const { shared } = mine.properties;
        const values = shared && rememberWritten(registry, type, mine.text, mine.client, shared);
        if (shared) rememberWritten(registry, type, theirs.text, theirs.client, shared);
        if (outcome === 'theirs') {
          // The person who put the text back deletes this one, and their redo shows it again. On
          // an earlier version they do not when they have no step for it, so its author does too.
          if (!isBlank(type, mine)) continue;
          if (theirs.client !== mine.client && !isReturned(type, theirs)) continue;
          const flags = flagsBy(mine.client, shared?.prompts);
          if (theirs.client === mine.client || isEmbedded(mine)) {
            losses.drop(step, type, mine);
            for (const flag of flags) losses.nodes.set(flag, { step });
          } else if (!mine.empty) {
            const given = givenWay.get(mine.text) ?? { step, mine, flags, text: type, by: [] };
            givenWay.set(mine.text, given);
            given.by.push(...identitiesOf(type, theirs));
          }
          continue;
        }
        const blank = isBlank(type, theirs);
        const again = blank && wrote ? againOf(mine) : undefined;
        losses.drop(step, type, theirs, again);
        if (outcome === 'choice') losses.choose(step, theirs.client);
        for (const [key, value] of values ?? [])
          if (value !== null) losses.attributes.set(key, { step, value });
        if (!blank) continue;
        for (const flag of flagsBy(theirs.client, shared?.prompts))
          losses.nodes.set(flag, { step, again });
      }
    }
  }
  for (const { step, text, theirs } of repeats)
    if (losses.choices.get(step)?.has(theirs.client)) losses.drop(step, text, theirs);
  if (transaction && losses.choices.size > 0) storedValues(transaction, registry, losses, stepOf);
  const { attributes } = registry.schema;
  for (const [key, { value }] of losses.attributes)
    if (attributes.get(key) === value) losses.attributes.delete(key);
  if (losses.runs.size + losses.nodes.size + losses.attributes.size + givenWay.size === 0) return;

  doc.transact(() => {
    for (const [key, { step, value }] of losses.attributes) {
      attributes.set(key, value);
      joinStep(step, attributes as Y.Map<unknown>, key);
    }
    for (const [id, by] of losses.nodes) {
      const record = registry.schema.nodes.get(id);
      if (!record) continue;
      // The node stays in its parent's list, so an undo of the step shows it there again.
      record.set(NODE_DELETED_FIELD, true);
      joinSteps(by, record, NODE_DELETED_FIELD);
    }
    const map = doc.getMap(TEXT_DELETIONS_KEY);
    const deletions = textDeletionsOf(doc);
    for (const { by, identities } of [...losses.runs.values()].flat()) {
      // A record that says the same again is news to the others, and their answer is news here.
      const added = identities.filter((identity) => {
        const [client, clock] = identity.split(':').map(Number);
        return !deletions.recordsOf(client!, clock!).some((key) => holdsRecord(by, map, key));
      });
      for (const key of deletions.record(deletedRunsOf(added))) joinSteps(by, map, key);
    }
    // One record each, so that each can show again without the others.
    for (const { step, mine, flags, text, by } of givenWay.values()) {
      const keys = [...deletions.record(deletedRunsOf(identitiesOf(text, mine)))];
      for (const key of keys) joinStep(step, map, key);
      for (const id of flags) {
        const record = registry.schema.nodes.get(id);
        if (!record) continue;
        record.set(NODE_DELETED_FIELD, true);
        joinStep(step, record, NODE_DELETED_FIELD);
      }
      let all = hiddenPrompts.get(doc);
      if (!all) hiddenPrompts.set(doc, (all = []));
      all.push({ text, control: mine.control, keys, flags, by });
      if (all.length > MAX_DELETIONS) all.shift();
    }
  }, ONE_VALUE);
}

/**
 * The custom XML element a control is bound to (`w:dataBinding`, §17.5.2.6) holds the value as
 * a child, so two choices leave two there. Drop the one whose choice lost.
 */
function storedValues(
  transaction: Y.Transaction,
  registry: DocumentRegistry,
  losses: Losses,
  stepOf: (id: Y.ID) => Step | undefined
): void {
  for (const [type] of transaction.changed) {
    if (!(type instanceof Y.Array)) continue;
    const record = type._item?.parent as unknown;
    if (!isNodeMap(record) || childArrayOf(record) !== (type as unknown)) continue;
    let step: Step | undefined;
    const arrived: { readonly id: LogicalId; readonly client: number }[] = [];
    for (let item = firstItem(type); item; item = item.right) {
      if (item.deleted || !item.countable) continue;
      const own = item.id.client === transaction.doc.clientID;
      if (!own && !hasArrived(item, transaction)) continue;
      for (const id of item.content.getContent() as LogicalId[]) {
        if (typeof id !== 'string' || registry.kindOf(id) !== 'textValue') continue;
        if (own) step ??= stepOf(item.id);
        else arrived.push({ id, client: item.id.client });
      }
    }
    if (!step) continue;
    const clients = losses.choices.get(step);
    for (const { id, client } of arrived) if (clients?.has(client)) losses.nodes.set(id, { step });
  }
}
