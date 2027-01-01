/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
/** What a content control in run content (`CT_SdtRun`, ECMA-376 Part 1 §17.5.2.31) shows. */
import * as Y from 'yjs';
import { charactersByControl, type Place } from './control-partial-deletions.ts';
import { controlTexts, ownTextOf } from './control-texts.ts';
import { parseClientClock, type LogicalId } from './identity.ts';
import { tokensOfText, type Token } from './paragraph-text-diff.ts';
import { itemIdentity, type TextIdentities } from './paragraph-text-identity.ts';
import { textMarksOf } from './paragraph-text-marks.ts';
import type { DocumentRegistry } from './registry.ts';
import { firstItem } from './yjs-items.ts';

/** A control, and the text that a deletion in it concerns. */
export interface PromptPlace {
  readonly text: Y.Text;
  readonly paragraph: LogicalId;
  readonly control: string;
  /** Identities that can show in another paragraph. */
  readonly rest: readonly Place[];
}

export interface ShownCharacter {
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
export class ShownControls {
  private readonly paragraphs = new Map<LogicalId, ReadonlyMap<string, Shown>>();
  private readonly places = new Map<Y.Text, ReadonlySet<LogicalId>>();

  constructor(private readonly registry: DocumentRegistry) {}

  /**
   * What the control shows in the paragraph of `entry` and in others. A split moves its
   * placeholder text to another paragraph, and text that follows a moved character shows there
   * too, but the deleted text stays here.
   */
  of(entry: PromptPlace): Shown {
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

  isEmpty(entry: PromptPlace): boolean {
    const { prompt, value } = this.of(entry);
    return prompt.length + value.length === 0;
  }

  /** The paragraph of a deletion, and those that show text of it. */
  private placesOf({ text, paragraph }: PromptPlace): ReadonlySet<LogicalId> {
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
