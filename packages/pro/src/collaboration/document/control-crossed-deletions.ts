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
import { ownTextOf } from './control-texts.ts';
import { rememberPrompt } from './control-value-writes.ts';
import type { LogicalId } from './identity.ts';
import {
  Coverage,
  TEXT_DELETIONS_KEY,
  deletionsChangedIn,
  textDeletionsOf,
  type DeletedRun,
} from './paragraph-text-deletions.ts';
import { tokensOfParagraph, type Token } from './paragraph-text-diff.ts';
import type { DocumentRegistry } from './registry.ts';
import { mapEntry } from './yjs-items.ts';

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
 * Show the placeholder text of each control that a deletion of this session and one of others
 * emptied. Call it after each transaction from elsewhere, and with null after an undo or redo of
 * this session.
 */
export function showCrossedPrompts(
  transaction: Y.Transaction | null,
  registry: DocumentRegistry,
  history: Y.UndoManager,
  source: PromptSource
): void {
  const { doc } = registry;
  const known = partialDeletionsOf(doc);
  if (known.size === 0) return void changesOf.delete(doc);
  if (transaction) noteChanges(doc, transaction);
  const changes = changesOf.get(doc);
  if (transaction?.local || !changes) return;
  changesOf.delete(doc);
  const isChanged = changeFinder(changes);
  const work: { readonly entry: PartialDeletion; readonly step: Step }[] = [];
  for (const [text, entries] of known) {
    const crossed = [...entries.values()].filter(
      (entry) => isChanged(entry) && isCrossed(registry, entry)
    );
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
      if (step) work.push({ entry, step });
    }
  }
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
