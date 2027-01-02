/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
/**
 * A suggestion in placeholder text strikes it and removes `w:showingPlcHdr` (ECMA-376 Part 1
 * §17.5.2.39). Another participant can then add text, which is the value of the control. An undo
 * of the suggestion returns the placeholder text and its flag beside that value. The flag says
 * that all the content is placeholder text, so the next letter would replace the value.
 *
 * So the session whose step returned them hides both. The placeholder text shows again when the
 * control becomes empty (`control-hidden-prompts.ts`).
 */
import * as Y from 'yjs';
import { hidePrompt, hidePromptFlags } from './control-hidden-prompts.ts';
import { ShownControls } from './control-shown-text.ts';
import { shownInControl, shownInParagraph, type ShownItem } from './control-shown-values.ts';
import { paragraphOfText, propertiesOfControl } from './control-texts.ts';
import type { LogicalId } from './identity.ts';
import type { DocumentRegistry } from './registry.ts';
import { dropPromptFlag } from './undone-typed-format.ts';
import { firstItem } from './yjs-items.ts';

type Step = Y.UndoManager['undoStack'][number];

/** The paragraphs of a step before it. */
export interface PromptsOff {
  readonly paragraphs: ReadonlySet<LogicalId>;
  /** What they held that no deletion of this session and no tracked change took away. */
  readonly held: ReadonlySet<string>;
  /** The controls that showed a placeholder. */
  readonly flagged: ReadonlySet<string>;
}

/** The controls around a paragraph, also around the cells, rows and tables that hold it. */
function* controlsAround(registry: DocumentRegistry, paragraph: LogicalId): Generator<LogicalId> {
  const seen = new Set<LogicalId>();
  for (let id = registry.parentOf(paragraph); id && !seen.has(id); id = registry.parentOf(id)) {
    seen.add(id);
    if (registry.kindOf(id) !== 'contentControlContent') continue;
    const control = registry.parentOf(id);
    if (control) yield control;
  }
}

/** Whether a control in run content (§17.5.2.31) holds text of the paragraph. */
function holdsControl(text: Y.Text): boolean {
  for (let item = firstItem(text); item; item = item.right) {
    if (item.deleted || !(item.content instanceof Y.ContentFormat)) continue;
    const { key, value } = item.content as { key: string; value: unknown };
    if (key === 'w' && typeof value === 'string' && value.includes('"sdt"')) return true;
  }
  return false;
}

/** Call it before an undo or redo, with the texts that its step formatted. */
export function promptsOff(
  registry: DocumentRegistry,
  texts: ReadonlySet<Y.Text>
): PromptsOff | null {
  const paragraphs = new Set<LogicalId>();
  const held = new Set<string>();
  const flagged = new Set<string>();
  for (const text of texts) {
    const paragraph = paragraphOfText(registry, text);
    if (!paragraph) continue;
    const around = [...controlsAround(registry, paragraph)];
    if (around.length === 0 && !holdsControl(text)) continue;
    paragraphs.add(paragraph);
    for (const item of shownInParagraph(registry, paragraph, true)) {
      if (item.suggested) continue;
      held.add(item.key);
      if (item.control && item.flagged && !item.hidden) flagged.add(item.control);
    }
    for (const control of around)
      if (propertiesOfControl(registry, control)?.shared.prompts.length) flagged.add(control);
  }
  return paragraphs.size > 0 ? { paragraphs, held, flagged } : null;
}

/**
 * Hide the placeholder text that the step returned to a control with a value. Call it in a
 * transaction after the step. `stepOf` gives the step that takes the undo or redo back.
 */
export function hideReturnedPrompts(
  registry: DocumentRegistry,
  before: PromptsOff | null,
  stepOf: () => Step
): void {
  if (!before) return;
  const shown = new ShownControls(registry);
  const isReturned = ({ paragraph, key }: ShownItem): boolean =>
    before.paragraphs.has(paragraph) && !before.held.has(key);
  /** Whether the step returned placeholder text beside a value. */
  const hide = (
    control: string,
    items: readonly ShownItem[],
    flags: readonly LogicalId[]
  ): boolean => {
    const returned = items.filter((item) => !item.suggested && isReturned(item));
    // With no returned text, the flag is that of placeholder text which already shows.
    if (returned.length === 0) return false;
    if (!items.some((item) => !item.suggested && !item.hidden && !isReturned(item))) return false;
    // The deletion of another participant can still hide the text. Then only its flag goes.
    const visible = returned.filter((item) => !item.hidden);
    const prompts = new Map<LogicalId, string[]>();
    for (const { paragraph, identity } of visible.length > 0 ? visible : returned)
      if (identity) prompts.set(paragraph, [...(prompts.get(paragraph) ?? []), identity]);
    for (const [paragraph, identities] of prompts) {
      const place = { text: registry.inline.textOf(paragraph)!, paragraph, control };
      if (visible.length > 0) hidePrompt(registry, place, identities, flags, stepOf(), shown);
      else if (flags.length > 0) hidePromptFlags(registry, place, identities, flags, stepOf());
    }
    return true;
  };
  const around = new Set<LogicalId>();
  for (const paragraph of before.paragraphs) {
    const inline = new Map<string, ShownItem[]>();
    for (const item of shownInParagraph(registry, paragraph, true)) {
      if (!item.control) continue;
      const held = inline.get(item.control);
      if (held) held.push(item);
      else inline.set(item.control, [item]);
    }
    for (const [control, items] of inline) {
      const flagged = items.filter((item) => item.flagged && !item.suggested && !item.hidden);
      if (before.flagged.has(control) || flagged.length === 0 || !hide(control, items, []))
        continue;
      // Each part of a control in run content has a flag of its own. Another participant can have
      // typed a value while the control showed its placeholder text, and this part has one too.
      // The first part counts.
      const values = items.filter((item) => !item.hidden && !isReturned(item));
      if (values[0]?.flagged)
        dropPromptFlag(
          registry.inline.textOf(paragraph)!,
          values.filter((item) => item.flagged).map(({ position }) => position)
        );
    }
    for (const control of controlsAround(registry, paragraph)) around.add(control);
  }
  for (const control of around) {
    const flags = propertiesOfControl(registry, control)?.shared.prompts ?? [];
    if (flags.length > 0 && !before.flagged.has(control))
      hide(control, [...shownInControl(registry, control, true)], flags);
  }
}
