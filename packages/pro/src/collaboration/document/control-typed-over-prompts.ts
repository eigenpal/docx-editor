/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
/**
 * A value typed over the placeholder text of a control (`w:showingPlcHdr`, ECMA-376 Part 1
 * §17.5.2.39). The two can start or end with the same letter. That letter must not stay as a part
 * of the value: an undo then takes it for a value and hides the rest of the placeholder text, and
 * another participant who types over the same placeholder text deletes it.
 */
import { controlTexts, type ControlText } from './control-texts.ts';
import type { LogicalId } from './identity.ts';
import type { Step } from './paragraph-text-diff.ts';
import { replaceWhole, type Write } from './paragraph-text-fields.ts';
import type { DocumentRegistry } from './registry.ts';
import { isElementRecord } from './schema.ts';

/** Whether an edit that removed the nodes `removed` took the flag of a control around paragraphs. */
export function removesPromptFlag(
  registry: DocumentRegistry,
  removed: ReadonlySet<LogicalId>
): boolean {
  for (const id of removed) {
    const record = registry.record(id);
    if (record && isElementRecord(record) && record.localName === 'showingPlcHdr') return true;
  }
  return false;
}

const positionsOf = (copies: readonly ControlText[]): Set<number> => {
  const positions = new Set<number>();
  for (const { start, end } of copies) for (let at = start; at < end; at += 1) positions.add(at);
  return positions;
};

/**
 * Delete the placeholder text that typed text replaces, and insert all of the typed text. A
 * suggestion keeps the placeholder text as struck text (`w:del`, §17.13.5.14), so it replaces none.
 */
export function typedOverPrompt(
  registry: DocumentRegistry,
  write: Write,
  unflagged: boolean
): { readonly steps: readonly Step[]; readonly discarded: readonly number[] } | null {
  const edits = new Set(write.steps.map((step) => step.op));
  // Only a letter that both texts have can stay. Most edits end here.
  if (!write.text || !edits.has('eq') || edits.size === 1) return null;
  const { clientID } = registry.doc;
  const prompts = controlTexts(registry, write.id, write.before).filter(({ properties }) =>
    properties.shared ? unflagged : properties.prompt(clientID)
  );
  if (prompts.length === 0) return null;
  const after = controlTexts(registry, write.id, write.after);
  const kept = new Set(after.map((copy) => copy.text));
  const suggested = new Set(
    after.filter((copy) => copy.revision || copy.struck).map((copy) => copy.control)
  );
  const gone = prompts.filter((copy) => !kept.has(copy.text) && !suggested.has(copy.control));
  const controls = new Set(gone.map((copy) => copy.control));
  const known = new Set(prompts.map((copy) => copy.text));
  const typed = after.filter((copy) => controls.has(copy.control) && !known.has(copy.text));
  if (typed.length === 0) return null;
  const discarded = positionsOf(gone);
  return {
    steps: replaceWhole(write, discarded, positionsOf(typed)),
    discarded: [...discarded],
  };
}
