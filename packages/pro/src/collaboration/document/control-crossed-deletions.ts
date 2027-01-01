/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
/**
 * A content control in run content (`CT_SdtRun`, ECMA-376 Part 1 §17.5.2.31) stays when two
 * participants each delete a different part of its text.
 *
 * Each of them left text in the control, so neither removed it. Together they emptied it. One
 * person who empties a control sees its placeholder text (`w:showingPlcHdr`, §17.5.2.39), so
 * these two see it too. Each one who finds that the other one deleted the rest writes it, in the
 * undo step of their own deletion. When both do, one stays (`control-value-copies.ts`). An undo
 * of one deletion shows the text it deleted, and a redo can empty the control again, so each one
 * looks again after every undo and redo.
 *
 * A participant who removes the whole control deletes the text that others deleted in it as
 * well (`deletedWithControls`), so their deletion brings no placeholder text back.
 *
 * The deletions live in this session. When all participants close the document before their
 * deletions meet, the control is gone. A control around the paragraph (`CT_SdtBlock`,
 * §17.5.2.29) stays with an empty paragraph, which the reader can reach.
 */
import * as Y from 'yjs';
import {
  WML_NAMESPACE_URI,
  contentControlPropertiesOf,
  materializeGlossaryPlaceholders,
  type OoxmlElement,
  type OoxmlNode,
  type OoxmlPackage,
} from '@docx-editor.dev/core/store';
import {
  charactersByControl,
  forgetPartialDeletion,
  partialDeletionsOf,
  type PartialDeletion,
  type Place,
} from './control-partial-deletions.ts';
import { positionAfter } from './control-decision-return.ts';
import { controlTexts, ownTextOf, paragraphOfText } from './control-texts.ts';
import { rememberPrompt } from './control-value-writes.ts';
import { parseClientClock, type LogicalId } from './identity.ts';
import {
  Coverage,
  TEXT_DELETIONS_KEY,
  deletedRunsOf,
  deletionsChangedIn,
  textDeletionsOf,
  type DeletedRun,
} from './paragraph-text-deletions.ts';
import { tokensOfParagraph, tokensOfText, type Token } from './paragraph-text-diff.ts';
import { itemIdentity, type TextIdentities } from './paragraph-text-identity.ts';
import { textMarksOf } from './paragraph-text-marks.ts';
import type { DocumentRegistry } from './registry.ts';
import { joinStep } from './tombstone-guard.ts';
import { firstItem, mapEntry } from './yjs-items.ts';

const PROMPT_AGAIN = Symbol('docx-control-prompt-again');
type Step = Y.UndoManager['undoStack'][number];

/** What the placeholder text of a control needs from the session. */
export interface PromptSource {
  /** The document, for the placeholder text that `w:placeholder` (§17.5.2.25) names. */
  readonly package: () => OoxmlPackage | null;
  readonly mint: () => LogicalId;
}

/** The part name of the paragraph that only builds placeholder text: no document has it. */
const BUILT = '/control-prompt';

/** The placeholder text of a control without a type, as when one person empties it: five spaces. */
const UNTYPED_PROMPT = '     ';

const isNamed = (node: OoxmlNode, name: string): node is OoxmlElement =>
  node.kind !== 'textValue' && node.localName === name && node.namespaceUri === WML_NAMESPACE_URI;

/** The namespaces that `nodes` name by prefix: the paragraph that builds the text declares them. */
function bindingsIn(nodes: readonly OoxmlNode[]): OoxmlElement['namespaceBindings'] {
  const found = new Map<string, string>([['w', WML_NAMESPACE_URI]]);
  const visit = (node: OoxmlNode): void => {
    if (node.kind === 'textValue') return;
    for (const { prefix, namespaceUri } of [node, ...node.attributes])
      if (prefix && !found.has(prefix)) found.set(prefix, namespaceUri);
    node.children.forEach(visit);
  };
  nodes.forEach(visit);
  return [...found].map(([prefix, namespaceUri]) => ({ prefix, namespaceUri }));
}

/** The characters of the placeholder text that the control shows, or none if it has none. */
function promptTokens(
  registry: DocumentRegistry,
  { wrap, paragraph, control }: PartialDeletion,
  pkg: OoxmlPackage,
  mint: () => LogicalId
): Token[] {
  const sdt = wrap.find(({ id }) => id === control);
  if (!sdt) return [];
  const { type, placeholderDocPart } = contentControlPropertiesOf(sdt);
  const untyped = type === 'untyped';
  const element = (localName: string, kind: string, children: OoxmlNode[]): OoxmlElement =>
    ({ ...sdt, id: `${BUILT}#${localName}`, kind, localName, children }) as unknown as OoxmlElement;
  let inner: OoxmlNode | null = null;
  for (const shell of [...wrap].reverse()) {
    let { children } = shell;
    // Rich text has the placeholder text that an untyped control names, and the rules for it.
    if (untyped && shell === sdt)
      children = children.map((child) =>
        isNamed(child, 'sdtPr')
          ? { ...child, children: [...child.children, element('richText', 'generic', [])] }
          : child
      ) as typeof children;
    inner = { ...shell, children: inner ? [...children, inner] : children } as OoxmlNode;
  }
  if (!inner) return [];
  const namespaceBindings = bindingsIn(wrap);
  const root = {
    ...element('p', 'paragraph', [inner]),
    id: paragraph,
    namespaceBindings,
  } as OoxmlElement;
  const part = { id: BUILT, name: BUILT, contentType: '', root };
  const filled = materializeGlossaryPlaceholders(pkg, part);
  if (filled === part) return [];
  const minted = new Map<string, LogicalId>();
  const named = (node: OoxmlNode): OoxmlNode | null => {
    if (node.id === `${BUILT}#richText`) return null;
    let { id } = node;
    if (id.startsWith(BUILT)) {
      if (!minted.has(id)) minted.set(id, mint());
      id = minted.get(id)!;
    }
    if (node.kind === 'textValue') return { ...node, id };
    return {
      ...node,
      id,
      children: node.children.flatMap((child) => named(child) ?? []),
    } as OoxmlNode;
  };
  const tokens = tokensOfParagraph(named(filled.root) as OoxmlElement, registry.limits).filter(
    ({ insert }) => typeof insert === 'string'
  );
  if (!untyped || placeholderDocPart !== undefined || tokens.length === 0) return tokens;
  return Array.from(UNTYPED_PROMPT, (insert) => ({ ...tokens[0]!, insert }));
}

/** Whether other participants deleted all the text that `entry` left, and nobody removed the control. */
function isCrossed(registry: DocumentRegistry, { deleted, rest }: PartialDeletion): boolean {
  const { doc, inline } = registry;
  const deletions = textDeletionsOf(doc);
  const deletersOf = ({ client, clock }: Place): Set<number> => deletions.deletersOf(client, clock);
  const others = new Set<number>();
  for (const place of rest) {
    if (!deletions.isDeleted(place.client, place.clock)) return false;
    for (const person of deletersOf(place)) others.add(person);
  }
  others.delete(doc.clientID);
  if (others.size === 0) return false;
  for (const place of deleted) {
    const deleters = deletersOf(place);
    for (const person of others) if (!deleters.has(person)) others.delete(person);
    if (others.size === 0) break;
  }
  if (others.size > 0) return false;
  // Text that an edit moved holds its control in the other paragraph.
  return [...deleted, ...rest].every(
    ({ client, clock }) => inline.follow.shownCopy(`${client}:${clock}`) === null
  );
}

interface ShownCharacter {
  readonly identity: string;
  /** The paragraph whose shared text holds it. */
  readonly holder: LogicalId;
  /** An undo or redo of another session wrote it again, and did not only take back its deletion. */
  readonly putBack: boolean;
}
/** The characters of a control that paragraphs show: its placeholder text and other text. */
interface Shown {
  readonly prompt: ShownCharacter[];
  readonly value: ShownCharacter[];
}

/**
 * What the controls of remembered deletions show. It reads each paragraph one time for all the
 * controls in it, so make a new one after each write.
 */
class ShownControls {
  private readonly paragraphs = new Map<LogicalId, ReadonlyMap<string, Shown>>();
  private readonly places = new Map<PartialDeletion['text'], ReadonlySet<LogicalId>>();

  constructor(private readonly registry: DocumentRegistry) {}

  /**
   * What the control shows in the paragraph of `entry` and in others. A split moves its
   * placeholder text to another paragraph, and text that follows a moved character shows there
   * too, but the deleted text stays here.
   */
  of(entry: PartialDeletion): Shown {
    const others = new Set(this.placesOf(entry));
    for (const { client, clock } of entry.rest)
      for (const other of this.registry.inline.follow.holdersOf(`${client}:${clock}`))
        others.add(other);
    const prompt: ShownCharacter[] = [];
    const value: ShownCharacter[] = [];
    for (const other of others) {
      const found = this.inParagraph(other).get(entry.control);
      if (!found) continue;
      for (const character of found.prompt) prompt.push(character);
      for (const character of found.value) value.push(character);
    }
    return { prompt, value };
  }

  isEmpty(entry: PartialDeletion): boolean {
    const { prompt, value } = this.of(entry);
    return prompt.length + value.length === 0;
  }

  /** The paragraph of a deletion, and those that show text of it. */
  private placesOf({ text, paragraph }: PartialDeletion): ReadonlySet<LogicalId> {
    const known = this.places.get(text);
    if (known) return known;
    const { follow } = this.registry.inline;
    const found = new Set<LogicalId>([...follow.targetsFor(paragraph), paragraph]);
    // Another participant can write beside a copy that is deleted, so each copy counts.
    for (let item = firstItem(text); item; item = item.right)
      if (item.countable)
        for (let at = 0; at < item.length; at += 1)
          for (const other of follow.holdersOf(itemIdentity(text, item, at))) found.add(other);
    this.places.set(text, found);
    return found;
  }

  private inParagraph(id: LogicalId): ReadonlyMap<string, Shown> {
    const known = this.paragraphs.get(id);
    if (known) return known;
    const { registry } = this;
    const { inline } = registry;
    const found = new Map<string, Shown>();
    this.paragraphs.set(id, found);
    const held = registry.isTombstoned(id) ? null : inline.textOf(id);
    if (!held) return found;
    const own = ownTextOf(registry, id, held);
    this.collect(found, id, own.tokens, own.identities);
    for (const { source, positions } of inline.viewOf(id).shown(held).incoming) {
      const from = source === id ? null : inline.textOf(source);
      if (!from) continue;
      const shown = new Set(positions);
      this.collect(
        found,
        source,
        tokensOfText(from, new Set()).filter(({ position }) => shown.has(position!)),
        inline.viewOf(source).shown(from).identities
      );
    }
    return found;
  }

  private collect(
    found: Map<string, Shown>,
    holder: LogicalId,
    tokens: readonly Token[],
    { ids, items }: TextIdentities
  ): void {
    const { registry } = this;
    const controls = charactersByControl(registry, holder, tokens);
    if (controls.size === 0) return;
    const marks = textMarksOf(registry.doc);
    const prompts = new Set<number>();
    for (const { start, end, properties } of controlTexts(registry, holder, tokens))
      if (properties.prompt(0)) for (let at = start; at < end; at += 1) prompts.add(at);
    for (const [control, held] of controls) {
      let shown = found.get(control);
      if (!shown) found.set(control, (shown = { prompt: [], value: [] }));
      for (const at of held) {
        const position = tokens[at]!.position ?? -1;
        const identity = ids[position];
        if (!identity) continue;
        const item = parseClientClock(items[position] ?? '');
        const putBack =
          item !== null &&
          item.client !== registry.doc.clientID &&
          (!!marks.origin('restore', item.client, item.clock) ||
            !!marks.origin('replace', item.client, item.clock));
        (prompts.has(at) ? shown.prompt : shown.value).push({ identity, holder, putBack });
      }
    }
  }
}

/**
 * The newest undo step that holds a part of this session's deletion, also after an undo and a
 * redo of it: its undo is the first one to show text in the control again.
 */
function stepOf(doc: Y.Doc, history: Y.UndoManager, entry: PartialDeletion): Step | undefined {
  const map = doc.getMap(TEXT_DELETIONS_KEY);
  const deletions = textDeletionsOf(doc);
  const written = new Map<string, Y.ID>();
  for (const { client, clock } of entry.deleted)
    for (const key of deletions.recordsOf(client, clock)) {
      const id = written.has(key) ? undefined : mapEntry(map, key)?.id;
      if (id?.client === doc.clientID) written.set(key, id);
    }
  const ids = [...written.values()];
  for (let at = history.undoStack.length - 1; at >= 0 && ids.length > 0; at -= 1) {
    const step = history.undoStack[at]!;
    if (ids.some((id) => Y.isDeleted(step.insertions, id))) return step;
  }
  return undefined;
}

/**
 * Whether `transaction` deleted the placeholder text that this session wrote, and the control is
 * empty: a participant on an earlier version removed the control, and it stays away.
 */
const isRemovedBy = (transaction: Y.Transaction, { prompt }: PartialDeletion): boolean =>
  prompt !== undefined &&
  deletionsChangedIn(transaction).some(({ client, from, to }) =>
    prompt.some((place) => place.client === client && place.clock >= from && place.clock < to)
  );

/** What changed since the last look at the remembered deletions. */
interface Changes {
  readonly texts: Set<unknown>;
  runs: DeletedRun[];
  /** There were too many runs to keep: look at every deletion. */
  all: boolean;
}
const changesOf = new WeakMap<Y.Doc, Changes>();

/** The most runs kept between two looks. */
const MAX_CHANGED_RUNS = 4096;

function noteChanges(doc: Y.Doc, transaction: Y.Transaction): void {
  let changes = changesOf.get(doc);
  if (!changes) changesOf.set(doc, (changes = { texts: new Set(), runs: [], all: false }));
  for (const type of transaction.changed.keys())
    if ((type as unknown) instanceof Y.Text) changes.texts.add(type);
  if (changes.all) return;
  const runs = deletionsChangedIn(transaction);
  if (changes.runs.length + runs.length <= MAX_CHANGED_RUNS)
    for (const run of runs) changes.runs.push(run);
  else Object.assign(changes, { runs: [], all: true });
}

/** Whether the changes name the text of a remembered deletion, or one of its characters. */
function changeFinder({ texts, runs, all }: Changes): (entry: PartialDeletion) => boolean {
  if (all) return () => true;
  const ranges = new Map<number, DeletedRun[]>();
  for (const run of runs) {
    const same = ranges.get(run.client);
    if (same) same.push(run);
    else ranges.set(run.client, [run]);
  }
  const named = new Map([...ranges].map(([client, same]) => [client, Coverage.of(same)]));
  const isChangedPlace = ({ client, clock }: Place): boolean =>
    named.get(client)?.has(clock) === true;
  return ({ text, deleted, rest }) =>
    texts.has(text) ||
    (named.size > 0 && (deleted.some(isChangedPlace) || rest.some(isChangedPlace)));
}

/**
 * Whether `entry` wrote placeholder text, and the changes name a paragraph that shows text of its
 * paragraph or the reverse: placeholder text of another participant can show beside it now.
 */
function changeBeside(
  registry: DocumentRegistry,
  { texts }: Changes
): (entry: PartialDeletion) => boolean {
  const { follow } = registry.inline;
  let changed: LogicalId[] | undefined;
  return ({ prompt, paragraph }) => {
    if (!prompt) return false;
    changed ??= [...texts].flatMap((text) => paragraphOfText(registry, text as Y.Text) ?? []);
    const targets = follow.targetsFor(paragraph);
    return changed.some((id) =>
      id === paragraph ? targets.size > 0 : targets.has(id) || follow.targetsFor(id).has(paragraph)
    );
  };
}

/**
 * Two participants can write the placeholder text in two paragraphs, when one of them splits the
 * paragraph at the same time. In one paragraph `control-value-copies.ts` chooses, and here the
 * choice is the same: the text of the highest client stays.
 */
function dropRepeatedPrompts(
  registry: DocumentRegistry,
  history: Y.UndoManager,
  entries: readonly PartialDeletion[]
): void {
  const shown = new ShownControls(registry);
  recordGone(
    registry,
    entries.flatMap((entry) => {
      const { prompt } = shown.of(entry);
      const clients = prompt.map(({ identity }) => Number(identity.split(':')[0]));
      const last = clients.reduce((high, client) => Math.max(high, client), 0);
      const gone = prompt.filter((_, at) => clients[at]! < last);
      const step = gone.length > 0 ? stepOf(registry.doc, history, entry) : undefined;
      return step ? [{ gone, step }] : [];
    })
  );
}

/** Whether an undo took a part of this deletion back. */
const isTakenBack = ({ doc }: DocumentRegistry, { deleted }: PartialDeletion): boolean => {
  const deletions = textDeletionsOf(doc);
  return deleted.some(({ client, clock }) => !deletions.isDeleted(client, clock));
};

/**
 * A participant took their deletion back. The session that wrote the placeholder text removes it,
 * because the other one can be on an earlier version, which does not. So does the one that took
 * the deletion back, unless it wrote the text again beside the placeholder text: then
 * `control-value-copies.ts` removes it there. Each one looks again if the control becomes empty
 * again.
 */
function dropReplacedPrompts(
  registry: DocumentRegistry,
  history: Y.UndoManager,
  entries: readonly PartialDeletion[]
): void {
  const { doc } = registry;
  const shown = new ShownControls(registry);
  const own = `${doc.clientID}:`;
  recordGone(
    registry,
    entries.flatMap((entry) => {
      const { prompt, value } = shown.of(entry);
      if (prompt.length === 0 || value.length === 0) return [];
      const holders = new Set(value.filter(({ putBack }) => putBack).map(({ holder }) => holder));
      const deleted = new Set(entry.deleted.map(({ client, clock }) => `${client}:${clock}`));
      const returned = value.some(({ identity }) => deleted.has(identity));
      const gone = prompt.filter(
        ({ identity, holder }) => identity.startsWith(own) || (returned && !holders.has(holder))
      );
      return gone.length > 0 ? [{ gone, step: stepOf(doc, history, entry) }] : [];
    })
  );
}

/** Characters to delete, and the step whose undo takes this back. */
interface Gone {
  readonly gone: readonly ShownCharacter[];
  readonly step?: Step;
}

/** Delete characters by identity. The text of an inner control is in the outer one too. */
function recordGone(registry: DocumentRegistry, parts: readonly Gone[]): void {
  if (parts.length === 0) return;
  const { doc } = registry;
  const map = doc.getMap(TEXT_DELETIONS_KEY);
  const known = new Set<string>();
  doc.transact(() => {
    for (const { gone, step } of parts) {
      const added = gone.map(({ identity }) => identity).filter((id) => !known.has(id));
      for (const id of added) known.add(id);
      for (const key of textDeletionsOf(doc).record(deletedRunsOf(added)))
        if (step) joinStep(step, map, key);
    }
    registry.inline.noteDrift();
  }, PROMPT_AGAIN);
}

/**
 * Delete the placeholder text beside which an undo or redo of this session returned text. The
 * step holds only the placeholder text that it deleted itself: an Enter can move that text, and
 * the undo of the Enter can bring a copy of it back. `step` takes this back.
 */
function hideReplacedPrompts(
  registry: DocumentRegistry,
  entries: readonly PartialDeletion[],
  step: Step
): void {
  const shown = new ShownControls(registry);
  recordGone(
    registry,
    entries.flatMap((entry) => {
      const { prompt, value } = shown.of(entry);
      return prompt.length > 0 && value.length > 0 ? [{ gone: prompt, step }] : [];
    })
  );
}

/**
 * Show the placeholder text of each control that a deletion of this session and one of others
 * emptied. Call it after each transaction from elsewhere, and after an undo or redo of this
 * session with the step that takes it back.
 */
export function showCrossedPrompts(
  cause: Y.Transaction | Step,
  registry: DocumentRegistry,
  history: Y.UndoManager,
  source: PromptSource
): void {
  const { doc } = registry;
  const transaction = cause instanceof Y.Transaction ? cause : null;
  const known = partialDeletionsOf(doc);
  if (known.size === 0) return void changesOf.delete(doc);
  // The placeholder text that this session writes is no news: it would write it again.
  if (transaction?.origin === PROMPT_AGAIN) return;
  if (transaction) noteChanges(doc, transaction);
  const changes = changesOf.get(doc);
  if (transaction?.local || !changes) return;
  changesOf.delete(doc);
  const isChanged = changeFinder(changes);
  const work: { readonly entry: PartialDeletion; readonly step: Step }[] = [];
  const isBeside = transaction && changeBeside(registry, changes);
  const beside: PartialDeletion[] = [];
  const replaced: PartialDeletion[] = [];
  const controls = new ShownControls(registry);
  for (const [text, entries] of known) {
    const crossed: PartialDeletion[] = [];
    for (const entry of entries.values()) {
      if (isBeside?.(entry)) beside.push(entry);
      if (!isChanged(entry)) continue;
      if (isCrossed(registry, entry)) crossed.push(entry);
      else if (!transaction || entry.prompt || isTakenBack(registry, entry)) replaced.push(entry);
    }
    if (crossed.length === 0) continue;
    const { paragraph } = crossed[0]!;
    if (registry.inline.textOf(paragraph) !== text || registry.isTombstoned(paragraph)) continue;
    if (text.length > registry.limits.maxTextLength) continue;
    const shown = charactersByControl(
      registry,
      paragraph,
      ownTextOf(registry, paragraph, text).tokens
    );
    const empty = crossed.filter(({ control }) => !shown.has(control));
    for (const entry of empty) {
      if (transaction && isRemovedBy(transaction, entry)) {
        forgetPartialDeletion(doc, entry);
        continue;
      }
      // The placeholder text of a control inside it holds this one.
      const holdsOther = empty.some(
        (other) => other !== entry && other.wrap.some(({ id }) => id === entry.control)
      );
      const step = holdsOther ? undefined : stepOf(doc, history, entry);
      if (step && controls.isEmpty(entry)) work.push({ entry, step });
    }
  }
  if (transaction) dropReplacedPrompts(registry, history, replaced);
  else hideReplacedPrompts(registry, replaced, cause as Step);
  dropRepeatedPrompts(registry, history, beside);
  const pkg = work.length > 0 ? source.package() : null;
  if (!pkg) return;
  doc.transact(() => {
    for (const { entry, step } of work) {
      const { text, item } = entry;
      let position = positionAfter(text, item.client, item.clock);
      const tokens = position === null ? [] : promptTokens(registry, entry, pkg, source.mint);
      if (position === null || tokens.length === 0) continue;
      const from = Y.getState(doc.store, doc.clientID);
      for (const { insert, attributes } of tokens) {
        text.insert(position, insert as string, { ...attributes });
        position += 1;
      }
      const to = Y.getState(doc.store, doc.clientID);
      rememberPrompt(registry, entry.paragraph, text, tokens, from);
      entry.prompt = Array.from({ length: to - from }, (_, at) => ({
        client: doc.clientID,
        clock: from + at,
      }));
      const written = Y.createDeleteSet();
      written.clients.set(doc.clientID, [{ clock: from, len: to - from }] as never);
      step.insertions = Y.mergeDeleteSets([step.insertions, written]);
      registry.inline.noteDrift();
    }
  }, PROMPT_AGAIN);
}
