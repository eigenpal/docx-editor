/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
/**
 * What a paragraph shows, and what a control around paragraphs, cells or rows shows (`w:sdt`,
 * ECMA-376 Part 1 §17.5.2.29, §17.5.2.32, §17.5.2.30).
 */
import { ownTextOf, propertiesOfShell, revisionInside, type OwnText } from './control-texts.ts';
import { asLogicalId, parseClientClock, type LogicalId } from './identity.ts';
import { textDeletionsOf } from './paragraph-text-deletions.ts';
import { tokensOfText } from './paragraph-text-diff.ts';
import { decodeAttributes } from './paragraph-text.ts';
import type { DocumentRegistry } from './registry.ts';
import { relocatedMarkerRecord } from './relocated-markers.ts';
import { isElementRecord } from './schema.ts';

/** A character, or an embedded node such as a tab or a picture. */
export interface ShownItem {
  readonly paragraph: LogicalId;
  /** Names it also after writes that move it. */
  readonly key: string;
  /** The identity of a character, and null for an embedded node. */
  readonly identity: string | null;
  /** Where it stands in the shared text of the paragraph. */
  readonly position: number;
  /** The innermost control in run content that holds it. */
  readonly control: string | null;
  /** That control is flagged with `w:showingPlcHdr` (§17.5.2.39). */
  readonly flagged: boolean;
  /** A tracked change holds it. */
  readonly suggested: boolean;
  /** Only deletions of other participants hide it. */
  readonly hidden: boolean;
}

/** The positions that deletions of other participants hide, and no deletion of this session. */
function hiddenByOthers(registry: DocumentRegistry, { hidden, identities }: OwnText): Set<number> {
  const found = new Set<number>();
  const deletions = textDeletionsOf(registry.doc);
  for (const position of hidden) {
    const place = parseClientClock(identities.ids[position] ?? '');
    const by = place && deletions.deletersOf(place.client, place.clock);
    if (by && by.size > 0 && !by.has(registry.doc.clientID)) found.add(position);
  }
  return found;
}

/** An embedded node that only marks a position or a comment shows nothing. */
function isMark(registry: DocumentRegistry, id: LogicalId): boolean {
  if (relocatedMarkerRecord(registry.schema.nodes.get(id))) return true;
  const record = registry.record(id);
  return !record || (isElementRecord(record) && record.localName === 'commentReference');
}

/**
 * What a paragraph shows, also in tracked changes. With `alsoHidden` it gives the characters too
 * that only the deletions of other participants hide.
 */
export function* shownInParagraph(
  registry: DocumentRegistry,
  paragraph: LogicalId,
  alsoHidden = false
): Generator<ShownItem> {
  const text = registry.isTombstoned(paragraph) ? null : registry.inline.textOf(paragraph);
  if (!text || text.length > registry.limits.maxTextLength) return;
  const own = ownTextOf(registry, paragraph, text);
  const { identities } = own;
  const others = alsoHidden ? hiddenByOthers(registry, own) : new Set<number>();
  const tokens =
    others.size === 0
      ? own.tokens
      : tokensOfText(text, new Set([...own.hidden].filter((at) => !others.has(at))));
  let read: (typeof tokens)[number]['attributes'] | undefined;
  let held = { paragraph, control: null as string | null, flagged: false, suggested: false };
  for (const { insert, attributes, position } of tokens) {
    // The characters of one run share their attributes.
    if (attributes !== read) {
      read = attributes;
      const { wrap } = decodeAttributes(attributes, registry.limits, paragraph);
      let shell: (typeof wrap)[number] | undefined;
      for (const wrapper of wrap) if (wrapper.localName === 'sdt') shell = wrapper;
      held = {
        paragraph,
        control: shell?.id ?? null,
        flagged: shell !== undefined && propertiesOfShell(shell).prompt(0),
        suggested: revisionInside(wrap, -1) !== null,
      };
    }
    if (typeof insert === 'string') {
      const identity = identities.ids[position ?? -1];
      if (identity)
        yield {
          ...held,
          key: identity,
          identity,
          position: position!,
          hidden: others.has(position!),
        };
    } else if ('n' in insert) {
      const id = asLogicalId(insert.n);
      if (!registry.isTombstoned(id) && !isMark(registry, id))
        yield { ...held, key: `n:${id}`, identity: null, position: position!, hidden: false };
    }
  }
}

/** What the control shows in all its paragraphs, also in tables and controls inside it. */
export function* shownInControl(
  registry: DocumentRegistry,
  control: LogicalId,
  alsoHidden = false
): Generator<ShownItem> {
  const seen = new Set<LogicalId>();
  const open = [control];
  for (let id = open.pop(); id; id = open.pop()) {
    if (seen.has(id) || registry.isTombstoned(id)) continue;
    seen.add(id);
    if (registry.inline.textOf(id)) yield* shownInParagraph(registry, id, alsoHidden);
    const record = registry.record(id);
    if (record && isElementRecord(record)) open.push(...[...record.childIds].reverse());
  }
}
