// Whether a bookmark (`w:bookmarkStart`, ECMA-376 Part 1, §17.13.6.2, and `w:bookmarkEnd`,
// §17.13.6.1) starts and ends in one paragraph. The computed text of a plain REF field
// (§17.16.5.51) reads only the paragraph where its bookmark starts, so an explicit update
// writes it only when the whole bookmarked range is in that paragraph.

import type { OoxmlElement, OoxmlNode } from '@docx-editor.dev/core/store';
import { bookmarkNameLookup } from '../store/package/bookmark-names.ts';
import { MAX_REF_BOOKMARK_NAME_CHARS } from './field-ref-parse.ts';
import { wmlAttribute } from '../store/package/field-ref-text.ts';

/** Node budget for one paragraph's bookmark walk; a larger paragraph counts as not whole. */
const MAX_NODES = 4096;
const MAX_DEPTH = 16;

/**
 * A predicate over bookmark names, read from `paragraphs` on first use. A name answers true
 * only when the first `w:bookmarkStart` with that name has its matching `w:bookmarkEnd` in
 * the same paragraph. An absent start returns undefined, distinct from a spanning bookmark.
 */
export function bookmarkInOneParagraph(
  paragraphs: () => Iterable<OoxmlElement>
): (name: string) => boolean | undefined {
  let lookup: ReturnType<typeof bookmarkNameLookup<boolean>> | undefined;
  return (name) => {
    if (!lookup) {
      const whole = new Map<string, boolean>();
      for (const paragraph of paragraphs()) readParagraph(paragraph, whole);
      lookup = bookmarkNameLookup(whole);
    }
    const match = lookup(name);
    return match === null ? false : match?.value;
  };
}

function readParagraph(paragraph: OoxmlElement, whole: Map<string, boolean>): void {
  const starts: { name: string; id: string | undefined }[] = [];
  const ends = new Set<string>();
  let budget = MAX_NODES;
  let exhausted = false;
  const stack: { node: OoxmlNode; depth: number }[] = [{ node: paragraph, depth: 0 }];
  while (stack.length > 0) {
    const { node, depth } = stack.pop()!;
    if (node.kind === 'textValue') continue;
    if (--budget < 0 || depth > MAX_DEPTH) {
      exhausted = true;
      break;
    }
    if (node.kind === 'bookmarkStart') {
      const name = wmlAttribute(node, 'name');
      if (name && name.length <= MAX_REF_BOOKMARK_NAME_CHARS)
        starts.push({ name, id: wmlAttribute(node, 'id') });
    } else if (node.kind === 'bookmarkEnd') {
      const id = wmlAttribute(node, 'id');
      if (id !== undefined) ends.add(id);
    }
    for (const child of node.children) stack.push({ node: child, depth: depth + 1 });
  }
  for (const { name, id } of starts) {
    if (whole.has(name)) continue;
    whole.set(name, !exhausted && id !== undefined && ends.has(id));
  }
}
