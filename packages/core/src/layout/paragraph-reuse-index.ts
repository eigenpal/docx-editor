// The indexes that find an earlier break of a w:p (CT_P, ECMA-376 Part 1
// §17.3.1.22) in one surface cache: a paragraph with the same content
// (`paragraph-repeat.ts`) and an earlier revision of the same paragraph
// (`paragraph-edit-reuse.ts`).

import type { OoxmlNode } from '../store/package/ooxml-tree.ts';
import type { ParagraphKeyMemoEntry } from './layout-cache.ts';
import { clearEditedParagraphs, enableEditedParagraphs } from './paragraph-edit-reuse.ts';
import { clearRepeatedParagraphs, enableRepeatedParagraphs } from './paragraph-repeat.ts';

type Variant = (node: OoxmlNode, key: string) => ParagraphKeyMemoEntry | undefined;

export function enableParagraphReuse(cache: object, variant: Variant): void {
  enableRepeatedParagraphs(cache, variant);
  enableEditedParagraphs(cache, variant);
}

export function clearParagraphReuse(cache: object): void {
  clearRepeatedParagraphs(cache);
  clearEditedParagraphs(cache);
}
