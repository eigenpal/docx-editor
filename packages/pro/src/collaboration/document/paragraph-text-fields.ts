/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/

import { WML_NAMESPACE_URI } from '@docx-editor.dev/core/store';
import type * as Y from 'yjs';
import { asLogicalId, type LogicalId } from './identity.ts';
import { decodeAttributes } from './paragraph-text.ts';
import type { Step, Token } from './paragraph-text-diff.ts';
import type { ParagraphWrite } from './paragraph-text-moves.ts';
import type { DocumentRegistry } from './registry.ts';

export type Write = ParagraphWrite<Token> & {
  readonly id: LogicalId;
  readonly text: Y.Text | null;
};

export interface ResultText {
  readonly field: string;
  readonly run: string;
  readonly text: string;
  readonly start: number;
  readonly end: number;
  readonly separator?: LogicalId;
}

// Peer snapshots can produce different scalar results for formulas (§17.16.3),
// COMPARE (§17.16.5.10), IF (§17.16.5.26), DATE and TIME (§§17.16.5.13,
// 17.16.5.65), document statistics (§§17.16.5.14, 17.16.5.41, 17.16.5.43),
// and references (§§17.16.5.40, 17.16.5.45, 17.16.5.51, 17.16.5.56,
// 17.16.5.59). Property fields and variables (§§17.16.5.4, 17.16.5.9,
// 17.16.5.11, 17.16.5.15, 17.16.5.16, 17.16.5.30, 17.16.5.31, 17.16.5.47,
// 17.16.5.52, 17.16.5.53, 17.16.5.60, 17.16.5.66) also replace a whole
// value. FORMTEXT (§17.16.5.22) must keep ordinary character edits, even
// when protection makes the editor write a fresh w:t for each keystroke.
const CALCULATED =
  /^\s*(?:=|(?:COMPARE|IF|DATE|TIME|DOCPROPERTY|NUMCHARS|NUMWORDS|NOTEREF|PAGEREF|REF|SEQ|STYLEREF|AUTHOR|COMMENTS|CREATEDATE|DOCVARIABLE|EDITTIME|KEYWORDS|LASTSAVEDBY|PRINTDATE|REVNUM|SAVEDATE|SUBJECT|TITLE)(?=\s|$))/i;

// The result of fldSimple (CT_SimpleField, ECMA-376 Part 1 §17.16.19)
// is inside the wrapper. Complex results start at the separate fldChar
// (CT_FldChar §17.16.18). Each span describes one w:t (CT_Text §17.3.3.31).
// Use the begin marker as the key. An update can supply a missing separator.
export function resultTexts(
  registry: DocumentRegistry,
  paragraph: LogicalId,
  tokens: readonly Token[],
  fields?: Set<string>
): ResultText[] {
  const values: ResultText[] = [];
  const stack: { id: string; code: string; separator?: LogicalId }[] = [];
  for (let at = 0; at < tokens.length;) {
    const start = at;
    const token = tokens[at++]!;
    const inserted = token.insert;
    const parent = stack.at(-1);
    if (typeof inserted !== 'string' && 'n' in inserted) {
      const id = asLogicalId(inserted.n);
      if (registry.kindOf(id) !== 'fldChar') continue;
      const node = registry.record(id);
      if (
        !node ||
        !('localName' in node) ||
        node.namespaceUri !== WML_NAMESPACE_URI ||
        node.localName !== 'fldChar'
      )
        continue;
      const type = node.attributes.find(
        (a) => a.namespaceUri === WML_NAMESPACE_URI && a.localName === 'fldCharType'
      )?.value;
      if (type === 'begin') {
        stack.push({ id, code: '' });
        fields?.add(id);
      }
      if (type === 'separate' && parent) parent.separator = id;
      if (type === 'end') stack.pop();
      continue;
    }
    while (
      at < tokens.length &&
      tokens[at]!.attributes === token.attributes &&
      typeof tokens[at]!.insert === 'string'
    )
      at++;
    if (!token.attributes.w && !parent) continue;
    const { wrap, run, text } = decodeAttributes(token.attributes, registry.limits, paragraph);
    const simple = wrap.find(
      (shell) => shell.namespaceUri === WML_NAMESPACE_URI && shell.localName === 'fldSimple'
    );
    if (simple) fields?.add(simple.id);
    // Only the keyword of instrText (CT_Text §17.16.23) matters here.
    if (!simple && parent && !parent.separator && text?.localName === 'instrText') {
      for (let pos = start; pos < at && parent.code.length < 32; pos++)
        parent.code += tokens[pos]!.insert;
      continue;
    }
    const field = simple?.id ?? parent?.id;
    if (
      !field ||
      !run ||
      typeof inserted !== 'string' ||
      text?.localName !== 't' ||
      text.namespaceUri !== WML_NAMESPACE_URI
    )
      continue;
    const code =
      simple?.attributes.find(
        (a) => a.namespaceUri === WML_NAMESPACE_URI && a.localName === 'instr'
      )?.value ??
      parent?.code ??
      '';
    if (!CALCULATED.test(code.slice(0, 32))) continue;
    values.push({
      field,
      run: run.id,
      text: text.id,
      start,
      end: at,
      ...(!simple && parent?.separator ? { separator: parent.separator } : {}),
    });
  }
  return values;
}

/** Which complete result runs this replica wrote. No document text or shared metadata. */
export const writtenResults = new WeakMap<
  Y.Text,
  {
    readonly paragraph: LogicalId;
    readonly texts: ReadonlySet<string>;
    readonly filled: ReadonlySet<string>;
  }
>();

/**
 * Results change in place. A total can lose a digit while another cell
 * gains the same digit. Tell the move matcher which characters this
 * update discarded. A split can still move a whole field.
 */
export function fieldReplacements(
  registry: DocumentRegistry,
  write: Write
): {
  readonly steps: readonly Step[];
  readonly discarded: readonly number[];
} | null {
  if (
    !write.text ||
    !write.before.length ||
    !write.after.length ||
    !write.steps.some((step) => step.op !== 'eq')
  )
    return null;
  const previous = new Set<string>();
  const before = resultTexts(registry, write.id, write.before, previous);
  if (!previous.size) return null;
  const kept = new Set<string>();
  const after = resultTexts(registry, write.id, write.after, kept);
  const oldText = new Set(before.map((r) => r.text));
  const keptText = new Set(after.map((r) => r.text));
  const filled = new Set(previous);
  const discarded = new Set<number>();
  for (const old of before) {
    filled.delete(old.field);
    if (!kept.has(old.field) || keptText.has(old.text)) continue;
    for (let i = old.start; i < old.end; i++) discarded.add(i);
  }
  const texts = new Set<string>();
  const inserted = new Set<number>();
  for (const result of after) {
    if (!previous.has(result.field) || oldText.has(result.text)) continue;
    texts.add(result.text);
    for (let i = result.start; i < result.end; i++) inserted.add(i);
  }
  if (!texts.size && !discarded.size) return null;
  if (texts.size) writtenResults.set(write.text, { paragraph: write.id, texts, filled });
  return { steps: replaceWhole(write, discarded, inserted), discarded: [...discarded] };
}

/** The steps that delete every `discarded` token and insert every `inserted` one whole. */
export function replaceWhole(
  write: Write,
  discarded: ReadonlySet<number>,
  inserted: ReadonlySet<number>
): readonly Step[] {
  // Preserve every unchanged token, including spaces between adjacent
  // results. An unconstrained diff can instead pair equal digits across a
  // space, deleting and inserting the same space in each participant's edit.
  const anchored: Step[] = [];
  let l = 0,
    r = 0;
  while (l < write.before.length || r < write.after.length) {
    if (discarded.has(l)) anchored.push({ op: 'del', before: l++ });
    else if (inserted.has(r)) anchored.push({ op: 'ins', after: r++ });
    else if (write.before[l]?.strong === write.after[r]?.strong) {
      anchored.push({ op: 'eq', before: l++, after: r++ });
    } else break;
  }
  if (l === write.before.length && r === write.after.length) return anchored;
  // A new w:t replaces the whole result. Do not retain isolated common
  // digits (e.g. 12 becoming 120). A peer must see one complete insert.
  const steps: Step[] = [];
  for (const step of write.steps) {
    if (step.op === 'eq' && discarded.has(step.before) && inserted.has(step.after)) {
      steps.push({ op: 'del', before: step.before }, { op: 'ins', after: step.after });
    } else steps.push(step);
  }
  return steps;
}
