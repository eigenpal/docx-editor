/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
import type { OoxmlElement } from '@docx-editor.dev/core/store';
import { linearizeParagraph } from './paragraph-linear.ts';

/** One insertion or deletion in a single text value. */
export interface TextSplice {
  readonly textValueId: string;
  readonly utf16Start: number;
}

/** The edit's position among paragraph tokens, if its text value still exists. */
export function spliceStartIn(
  after: OoxmlElement,
  splice: TextSplice,
  shownId?: (id: string) => string
): number | undefined {
  const items = linearizeParagraph(after).items;
  for (let at = 0; at < items.length; at += 1) {
    const item = items[at]!;
    if (item.kind !== 'char') continue;
    const id = item.attributes.textValueId;
    if (id && (id === splice.textValueId || shownId?.(id) === splice.textValueId)) {
      return at + splice.utf16Start;
    }
  }
  return undefined;
}
