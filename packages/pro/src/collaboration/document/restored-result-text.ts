/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
/**
 * Tell the editor which text an undo or redo put back.
 *
 * A `PAGEREF` field (ECMA-376 Part 1, §17.16.5.45) shows its stored result again when an undo
 * puts that result back (`core/layout/field-pageref-calibration.ts`). The stored result is
 * `w:t` text (`CT_Text`, §17.3.3.31) between the `separate` and `end` `w:fldChar`
 * (`CT_FldChar`, §17.16.18). Every replica reads the same restore marks
 * (`paragraph-text-restore.ts`), so each one marks the same text elements, also a replica that
 * joined after the field update. The marks stay in shared state, so a saved room reads them
 * again. The editor keeps the mark beside its own tree object; the package does not change.
 */
import * as Y from 'yjs';
import type { OoxmlNode } from '@docx-editor.dev/core/store';
import { noteRestoredText } from '@docx-editor.dev/core/collaboration/replication';
import type { DocumentLimits } from './limits.ts';
import { marksOfText } from './paragraph-text-marks.ts';
import { decodeAttributes } from './paragraph-text.ts';
import { firstItem } from './yjs-items.ts';

/**
 * Mark the `w:t` elements of a paragraph's inline `nodes` that hold a character an undo or
 * redo put back into `text`. Returns `nodes`.
 */
export function noteRestoredResultText(
  paragraphId: string,
  text: Y.Text,
  nodes: readonly OoxmlNode[],
  limits: DocumentLimits
): readonly OoxmlNode[] {
  const ids = restoredTextIds(paragraphId, text, limits);
  if (ids.size === 0) return nodes;
  const visit = (node: OoxmlNode): void => {
    if (node.kind === 'textValue') return;
    if (node.kind === 'text') {
      if (ids.has(node.id)) noteRestoredText(node);
      return;
    }
    for (const child of node.children) visit(child);
  };
  for (const node of nodes) visit(node);
  return nodes;
}

/** The IDs of the text elements that hold a character an undo or redo put back. */
function restoredTextIds(paragraphId: string, text: Y.Text, limits: DocumentLimits): Set<string> {
  const ids = new Set<string>();
  const marks = marksOfText(text);
  // The formatting attributes in force, as Yjs reads them into a delta.
  const attributes = new Map<string, unknown>();
  for (let item = firstItem(text); item; item = item.right) {
    if (item.deleted) continue;
    const content = item.content;
    if (content instanceof Y.ContentFormat) {
      if (content.value === null) attributes.delete(content.key);
      else attributes.set(content.key, content.value);
      continue;
    }
    if (!(content instanceof Y.ContentString)) continue;
    // Read per clock: one merged item can hold clocks of two inserts.
    for (let offset = 0; offset < item.length; offset += 1) {
      if (marks.origin('restore', item.id.client, item.id.clock + offset) === null) continue;
      const decoded = decodeAttributes(Object.fromEntries(attributes), limits, paragraphId);
      if (decoded.text) ids.add(decoded.text.id);
      break;
    }
  }
  return ids;
}
