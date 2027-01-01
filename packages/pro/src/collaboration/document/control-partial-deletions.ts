/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
/**
 * The edits of this session that delete a part of a content control in run content
 * (`CT_SdtRun`, ECMA-376 Part 1 §17.5.2.31) and leave other text in it.
 *
 * Another participant can delete that other text at the same time. Nobody then emptied the
 * control, but it holds no text, and only its characters hold it, so it is gone.
 * `control-crossed-deletions.ts` shows its placeholder text instead.
 */
import * as Y from 'yjs';
import type { OoxmlElement } from '@docx-editor.dev/core/store';
import type { LogicalId } from './identity.ts';
import { decodeAttributes } from './paragraph-text.ts';
import { textDeletionsOf } from './paragraph-text-deletions.ts';
import type { Token } from './paragraph-text-diff.ts';
import type { Write } from './paragraph-text-fields.ts';
import { itemIdentity, type TextIdentities } from './paragraph-text-identity.ts';
import type { DocumentRegistry } from './registry.ts';
import { firstItem } from './yjs-items.ts';

/** The format key that holds the wrappers around a run, such as an inline `w:sdt`. */
const KEY_WRAP = 'w';

/** The most controls remembered per document; the oldest go first. */
const MAX_CONTROLS = 1024;

/** The client and clock that an item ID or an identity names. */
export interface Place {
  readonly client: number;
  readonly clock: number;
}

/** What this session deleted in one control while other text of the control stayed. */
export interface PartialDeletion {
  readonly text: Y.Text;
  readonly paragraph: LogicalId;
  readonly control: string;
  /** The identities that this session deleted. */
  readonly deleted: readonly Place[];
  /** The item of the first one: its place in the text stays after the deletion. */
  readonly item: Place;
  /** The identities of the text that stayed. */
  readonly rest: readonly Place[];
  /** The wrappers around that text, outermost first. */
  readonly wrap: readonly OoxmlElement[];
  /** The placeholder text that this session last wrote for the control, if it did. */
  prompt?: readonly Place[];
}

/** By the text, and then by the control. */
type Remembered = Map<Y.Text, Map<string, PartialDeletion>>;
const rememberedOf = new WeakMap<Y.Doc, Remembered>();

export const partialDeletionsOf = (doc: Y.Doc): ReadonlyMap<Y.Text, Map<string, PartialDeletion>> =>
  rememberedOf.get(doc) ?? new Map();

function forget(known: Remembered, text: Y.Text, control: string): void {
  const controls = known.get(text);
  controls?.delete(control);
  if (controls?.size === 0) known.delete(text);
}

function remember(doc: Y.Doc, entry: PartialDeletion): void {
  let known = rememberedOf.get(doc);
  if (!known) rememberedOf.set(doc, (known = new Map()));
  forget(known, entry.text, entry.control);
  let size = 0;
  for (const controls of known.values()) size += controls.size;
  if (size >= MAX_CONTROLS) {
    const [text, controls] = known.entries().next().value!;
    forget(known, text, controls.keys().next().value!);
  }
  const controls = known.get(entry.text) ?? new Map<string, PartialDeletion>();
  controls.set(entry.control, entry);
  known.set(entry.text, controls);
}

/** Forget one deletion: a participant typed in the control or removed it. */
export function forgetPartialDeletion(doc: Y.Doc, { text, control }: PartialDeletion): void {
  const known = rememberedOf.get(doc);
  if (known) forget(known, text, control);
}

const placeOf = (id: string | null | undefined): Place | null => {
  const [client, clock] = id ? id.split(':').map(Number) : [];
  return Number.isSafeInteger(client) && Number.isSafeInteger(clock)
    ? { client: client!, clock: clock! }
    : null;
};

const isInControl = ({ attributes }: Token): boolean => attributes.w?.includes('"sdt"') === true;

/** The positions of the characters in each control in run content, also in a control inside it. */
export function charactersByControl(
  registry: DocumentRegistry,
  paragraph: LogicalId,
  tokens: readonly Token[]
): Map<string, number[]> {
  const found = new Map<string, number[]>();
  tokens.forEach((token, at) => {
    if (typeof token.insert !== 'string' || !isInControl(token)) return;
    for (const { id, localName } of decodeAttributes(token.attributes, registry.limits, paragraph)
      .wrap) {
      if (localName !== 'sdt') continue;
      const positions = found.get(id);
      if (positions) positions.push(at);
      else found.set(id, [at]);
    }
  });
  return found;
}

type ShownWrite = Write & { readonly shownIdentities: TextIdentities | null };

/** Remember what `write` deletes in controls that keep other text. Call it after the write. */
export function rememberPartialDeletions(
  registry: DocumentRegistry,
  text: Y.Text,
  write: ShownWrite
): void {
  const { id: paragraph, before, after, steps, shownIdentities } = write;
  if (!shownIdentities) return;
  const { doc } = registry;
  const earlier = rememberedOf.get(doc)?.get(text);
  const gone = new Set<number>();
  const from = new Map<number, number>();
  for (const step of steps) {
    if (step.op === 'eq') from.set(step.after, step.before);
    if (step.op === 'del' && isInControl(before[step.before]!)) gone.add(step.before);
  }
  if (gone.size === 0 && !earlier) return;
  const held = charactersByControl(registry, paragraph, before);
  const holds = charactersByControl(registry, paragraph, after);
  const identity = (at: number): Place | null =>
    placeOf(shownIdentities.ids[before[at]!.position ?? -1]);
  for (const control of new Set([...held.keys(), ...(earlier?.keys() ?? [])])) {
    const known = earlier?.get(control);
    const stays = holds.get(control) ?? [];
    // Text typed here stays when somebody deletes the rest, and a control that this edit
    // emptied has its placeholder text or is gone on purpose.
    if (stays.length === 0 || stays.some((at) => !from.has(at))) {
      if (known) forgetPartialDeletion(doc, known);
      continue;
    }
    const lost = (held.get(control) ?? []).filter((at) => gone.has(at));
    if (lost.length === 0) continue;
    const item = known?.item ?? placeOf(shownIdentities.items[before[lost[0]!]!.position ?? -1]);
    const { wrap } = decodeAttributes(after[stays[0]!]!.attributes, registry.limits, paragraph);
    if (!item) continue;
    remember(doc, {
      text,
      paragraph,
      control,
      item,
      wrap: wrap.slice(0, wrap.findIndex(({ id }) => id === control) + 2),
      deleted: [...(known?.deleted ?? []), ...lost.flatMap((at) => identity(at) ?? [])],
      rest: stays.flatMap((at) => identity(from.get(at)!) ?? []),
    });
  }
}

/**
 * The identities that other participants deleted in the controls which `writes` remove whole.
 *
 * The edit deletes them too. The other participants then know that it removed the control with
 * their deletion in it, and that the two deletions did not only cross.
 */
export function deletedWithControls(
  registry: DocumentRegistry,
  writes: readonly Write[]
): string[] {
  const found: string[] = [];
  let kept: Set<string> | undefined;
  for (const { id, text, before, steps } of writes) {
    if (!text) continue;
    if (!steps.some((step) => step.op === 'del' && isInControl(before[step.before]!))) continue;
    kept ??= new Set(
      writes.flatMap((write) => [...charactersByControl(registry, write.id, write.after).keys()])
    );
    const removed = new Set<string>();
    for (const control of charactersByControl(registry, id, before).keys())
      if (!kept.has(control)) removed.add(control);
    if (removed.size === 0) continue;
    // One control can have several wrappers: that of its placeholder text differs from that of
    // its value.
    const known = new Map<unknown, boolean>();
    const isRemoved = (w: unknown): boolean => {
      let found = known.get(w);
      if (found === undefined) {
        found =
          typeof w === 'string' &&
          decodeAttributes({ w }, registry.limits, id).wrap.some((shell) => removed.has(shell.id));
        known.set(w, found);
      }
      return found;
    };
    const { doc } = registry;
    const deletions = textDeletionsOf(doc);
    let inside = false;
    for (let item = firstItem(text); item; item = item.right) {
      if (item.content instanceof Y.ContentFormat) {
        if (!item.deleted && item.content.key === KEY_WRAP) inside = isRemoved(item.content.value);
      } else if (inside && item.deleted) {
        for (let at = 0; at < item.length; at += 1) {
          const identity = itemIdentity(text, item, at);
          const { client, clock } = placeOf(identity)!;
          if (!deletions.isDeleted(client, clock)) continue;
          if (!deletions.deletersOf(client, clock).has(doc.clientID)) found.push(identity);
        }
      }
    }
  }
  return found;
}
