// The internal early refresh of the shared search session.
//
// An editor of this package registers a search that answers only without a story walk. The
// search session uses it to show a changed result before the typing pause. A custom editor
// registers nothing, so its session keeps the debounced refresh alone.
import type { TextMatch } from '../contracts/editor.ts';

/**
 * Matches for one query without a story walk, or undefined when a walk is necessary or the
 * new list has more than `most` matches. `'unchanged'` when the matches of the last answer
 * keep their paragraphs.
 */
export type SearchWithoutWalk = (
  query: string,
  options: { readonly matchCase: boolean; readonly wholeWord: boolean },
  most: number
) => readonly TextMatch[] | 'unchanged' | undefined;

const searches = new WeakMap<object, SearchWithoutWalk>();

export function registerSearchWithoutWalk(editor: object, search: SearchWithoutWalk): void {
  searches.set(editor, search);
}

export function searchWithoutWalk(editor: object): SearchWithoutWalk | undefined {
  return searches.get(editor);
}
