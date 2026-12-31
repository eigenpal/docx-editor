/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
import { WML_NAMESPACE_URI } from '@docx-editor.dev/core/store';
import type { LinearItem } from './paragraph-linear.ts';

/** The innermost content control around an item: its ID, and its wrapper as written. */
function controlOf(item: LinearItem): { readonly id: string; readonly written: string } | null {
  const { wrap, wrapSignatures } = item.attributes;
  let at = wrap.length - 1;
  while (
    at >= 0 &&
    !(wrap[at]!.localName === 'sdt' && wrap[at]!.namespaceUri === WML_NAMESPACE_URI)
  )
    at -= 1;
  return at < 0 ? null : { id: wrap[at]!.id, written: wrapSignatures?.[at] ?? '' };
}

/**
 * The positions of empty text that a content control in run content (`CT_SdtRun`, ECMA-376
 * Part 1 §17.5.2.31) holds beside another value, or null when there are none.
 *
 * One participant clears the control while another sets it. Each writes its own `w:sdtPr`, so
 * the empty text reads as a second control with the same ID. The value stays, and the empty
 * text has nothing to show. Empty text inside the same `w:sdtPr` is the document's own.
 */
export function emptyControlCopies(items: readonly LinearItem[]): ReadonlySet<number> | null {
  if (!items.some((item) => item.kind === 'anchor' && item.attributes.wrap.length > 0)) return null;
  const values = new Map<string, Set<string>>();
  const empty: { readonly at: number; readonly id: string; readonly written: string }[] = [];
  items.forEach((item, at) => {
    const control = item.attributes.wrap.length > 0 ? controlOf(item) : null;
    if (!control) return;
    if (item.kind === 'anchor') return void empty.push({ at, ...control });
    const written = values.get(control.id);
    if (written) written.add(control.written);
    else values.set(control.id, new Set([control.written]));
  });
  const hidden = new Set<number>();
  for (const { at, id, written } of empty) {
    const beside = values.get(id);
    if (!beside) values.set(id, new Set([written]));
    else if (!beside.has(written)) hidden.add(at);
  }
  return hidden.size > 0 ? hidden : null;
}
