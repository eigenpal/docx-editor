// One search session per editor: the state the Find pane, `useDocumentSearch`, and host code
// share.
//
// A host that calls `find('Supplier')` sees the open Find pane show the same query, results,
// and highlights, and a pane's next/previous moves the same active match the host reads.
// Two search interfaces on one editor cannot disagree or repaint each other's highlights,
// because there is only one session and it alone owns the `search` highlight set.
//
// Framework-free. The adapters wrap it in `useSyncExternalStore` and a shallow ref.

import type { Editor, TextMatch } from '../contracts/editor.ts';
import type { ExecResult } from '../contracts/types.ts';
import { searchResultTruncated } from './document-search-result.ts';
import { observeContentVisibility, searchWithoutWalk } from './document-search-refresh.ts';
import { hostElementOfEditor, hostTimers } from './host-realm.ts';
import { focusedElement } from './surface-selection-owner.ts';

/** Milliseconds of quiet before a typed query runs. @public */
export const SEARCH_DEBOUNCE_MS = 150;

/** Most matches one search reports; a full result reads as "at least this many". @public */
export const SEARCH_MATCH_LIMIT = 2000;

/** The highlight set name the search session owns. @public */
export const SEARCH_HIGHLIGHT_SET = 'search';

/** Stacking priority of search highlights, above host sets at the default `0`. @public */
export const SEARCH_HIGHLIGHT_PRIORITY = 10;

/** Which matches a search interface highlights. @public */
export type DocumentSearchHighlight = 'all' | 'active' | 'none';

/** Search options that narrow a query. @public */
export interface DocumentSearchOptions {
  readonly matchCase?: boolean;
  readonly wholeWord?: boolean;
}

/** How a search moves to a match. @public */
export interface DocumentSearchNavigateOptions {
  /** Move focus to the document. Default: `false`. */
  readonly focus?: boolean;
}

/** Options for {@link DocumentSearch.find}. @public */
export interface DocumentSearchFindOptions extends DocumentSearchOptions {
  /**
   * Highlight the results until `clear()` or the next `find()`: `'all'`, `'active'`, or
   * `'none'`. Default: no request of its own, so highlights follow the Find pane and hooks.
   */
  readonly highlight?: DocumentSearchHighlight;
  /** Select the first match and scroll to it. Default: `false`. */
  readonly selectFirst?: boolean;
}

/** A snapshot of the shared search. The same object until something changes. @public */
export interface DocumentSearchState {
  /** The query as typed. It can lead the searched query by one debounce. */
  readonly query: string;
  readonly matchCase: boolean;
  readonly wholeWord: boolean;
  /** Matches for the last searched query, in document order. */
  readonly matches: readonly TextMatch[];
  /** The search stopped at {@link SEARCH_MATCH_LIMIT} with matches still ahead. */
  readonly truncated: boolean;
  /** Index of the current match, or `-1` before any navigation. */
  readonly activeIndex: number;
  /** The current match, or `null` before any navigation. */
  readonly activeMatch: TextMatch | null;
  /** A typed query is waiting for its debounce. */
  readonly isPending: boolean;
}

/**
 * The shared search of one editor. Get it with {@link createDocumentSearch}.
 * @public
 */
export interface DocumentSearch {
  /** The current state. Returns the same object until the state changes. */
  getState(): DocumentSearchState;
  /** Observe state changes. Returns an unsubscribe function. */
  subscribe(listener: () => void): () => void;
  /**
   * Search now, without a debounce, and return the matches. Clears the active match unless
   * `selectFirst` selects one. `highlight` highlights the results until `clear()`.
   */
  find(query: string, options?: DocumentSearchFindOptions): readonly TextMatch[];
  /** Update the typed query. The search runs after {@link SEARCH_DEBOUNCE_MS} of quiet. */
  setQuery(query: string): void;
  setMatchCase(value: boolean): void;
  setWholeWord(value: boolean): void;
  /**
   * Select a match and scroll to it. Focus stays where it is, so a search box keeps it and
   * Enter can move to the next match; pass `{ focus: true }` to move focus to the document.
   * Returns false for an index without a match.
   */
  goTo(index: number, options?: DocumentSearchNavigateOptions): boolean;
  /** Go to the next or previous match, wrapping at the ends. */
  next(options?: DocumentSearchNavigateOptions): boolean;
  previous(options?: DocumentSearchNavigateOptions): boolean;
  /**
   * Replace the active match with `text` and go to the next match. Without an active match,
   * or when the selection is not on it, go to a match and replace nothing, so that Replace
   * changes only the match that the reader sees selected.
   * An empty `text` deletes the match. One undo step; tracked in suggesting mode. A match
   * that cannot take the replacement, such as tracked deleted text, stays: the result is the
   * refusal, and the search still goes to the next match. A typed query that waits for its
   * debounce runs first.
   */
  replace(text: string, options?: DocumentSearchNavigateOptions): ExecResult;
  /**
   * Replace every match of the query with `text`, as one undo step, tracked in suggesting
   * mode. The result's `replacements` gives the matches replaced and skipped. The selection
   * stays. A typed query that waits for its debounce runs first; an empty query returns
   * `invalidArgs`.
   */
  replaceAll(text: string): ExecResult;
  /** Empty the query and drop the results, without changing the selection. */
  clear(): void;
  /**
   * Highlight matches while the returned function is not called. With several requests,
   * the widest wins: `'all'`, then `'active'`. Without a request, nothing is highlighted.
   * The Find pane requests highlights while its Find tab is open.
   */
  showHighlights(mode: DocumentSearchHighlight): () => void;
}

const EMPTY_MATCHES: readonly TextMatch[] = Object.freeze([]);

/**
 * The focused element when it is outside the editor and can take focus back, or `null`. A
 * focused body, or focus inside the pages, has no focus to give back. Read through the
 * editor's root node, so that focus in a shadow root names the focused element, not its host.
 */
function focusedOutsideEditor(host: Element | null): HTMLElement | null {
  const focused = host ? (focusedElement(host) as HTMLElement | null) : null;
  if (!host || !focused || focused === focused.ownerDocument.body) return null;
  if (host.contains(focused) || typeof focused.focus !== 'function') return null;
  return focused;
}
/** Longest results wait while edits keep arriving. */
const SEARCH_REFRESH_MAX_WAIT_MS = 1000;

/**
 * The active match's index in a new result list. It follows the same occurrence: the match in
 * the same paragraph whose start is nearest the old one, so an edit that adds or removes an
 * earlier match never moves the cursor onto a different occurrence. Otherwise -1.
 */
function carriedActiveIndex(previous: DocumentSearchState, matches: readonly TextMatch[]): number {
  const active = previous.activeIndex >= 0 ? previous.matches[previous.activeIndex] : undefined;
  if (!active) return -1;
  let best = -1;
  for (const [index, match] of matches.entries()) {
    if (match.blockId !== active.blockId) continue;
    if (
      best < 0 ||
      Math.abs(match.start - active.start) < Math.abs(matches[best]!.start - active.start)
    ) {
      best = index;
    }
  }
  return best;
}

/** Whether two matches cover the same text range. */
function sameRange(a: TextMatch | null, b: TextMatch | null): boolean {
  return a?.blockId === b?.blockId && a?.start === b?.start && a?.length === b?.length;
}

/** Matches in the paragraph of `match` that pass `test`. */
function countFrom(
  matches: readonly TextMatch[],
  match: TextMatch,
  test: (other: TextMatch) => boolean
): number {
  let count = 0;
  for (const other of matches) {
    if (other.blockId === match.blockId && test(other)) count += 1;
  }
  return count;
}

/** Whether a result is truncated, with the count rule for arrays without scan metadata. */
function truncatedResult(matches: readonly TextMatch[]): boolean {
  return searchResultTruncated(matches) ?? matches.length >= SEARCH_MATCH_LIMIT;
}

/**
 * Whether `next` adds or removes a match, or changes truncation, compared with `previous`.
 * A result that only moves matches within their paragraphs keeps its membership.
 */
function changesMembership(previous: readonly TextMatch[], next: readonly TextMatch[]): boolean {
  if (previous === next) return false;
  if (previous.length !== next.length) return true;
  if (truncatedResult(previous) !== truncatedResult(next)) return true;
  for (let index = 0; index < next.length; index++) {
    if (previous[index]!.blockId !== next[index]!.blockId) return true;
  }
  return false;
}

/** A selection read as a comparable key. A selected drawing has no text range: `null`. */
function selectionKey(editor: Editor): string {
  const range = editor.getSelectionRange();
  if (!range) return 'null';
  const { anchor, head } = range;
  return `${anchor.blockId}:${anchor.offset}|${head.blockId}:${head.offset}`;
}

const NO_MATCH: ExecResult = { ok: false, code: 'notFound', reason: 'there is no match' };
const sessions = new WeakMap<Editor, DocumentSearch>();

/**
 * The shared search session of an editor. Every call for the same editor returns the same
 * session, so the Find pane and your code read and drive one search.
 *
 * @example
 * ```ts
 * const search = createDocumentSearch(editor);
 * const stop = search.showHighlights('all');
 * search.find('Supplier', { wholeWord: true });
 * search.next();
 * ```
 * @public
 */
export function createDocumentSearch(editor: Editor): DocumentSearch {
  const existing = sessions.get(editor);
  if (existing) return existing;

  let state: DocumentSearchState = {
    query: '',
    matchCase: false,
    wholeWord: false,
    matches: EMPTY_MATCHES,
    truncated: false,
    activeIndex: -1,
    activeMatch: null,
    isPending: false,
  };
  let searched = '';
  // The selection that the last navigation made, as a `selectionKey`.
  let selectedAs: string | null = null;
  // The highlight request `find({ highlight })` holds, until `clear()` or the next `find()`.
  const findRequest = {};
  // The editor's own window: an opener's timers are throttled while it is hidden.
  const timers = hostTimers(() => hostElementOfEditor(editor));
  let timer: number | undefined;
  const listeners = new Set<() => void>();
  const requests = new Map<object, DocumentSearchHighlight>();
  let painted = false;

  function highlightMode(): DocumentSearchHighlight {
    let mode: DocumentSearchHighlight = 'none';
    for (const value of requests.values()) {
      if (value === 'all') return 'all';
      if (value === 'active') mode = 'active';
    }
    return mode;
  }

  function paint(): void {
    const mode = highlightMode();
    const { matches, activeIndex } = state;
    const active = activeIndex >= 0 ? matches[activeIndex] : undefined;
    const ranges = mode === 'all' ? matches : mode === 'active' && active ? [active] : [];
    // Leave the set alone until this session has painted it, so a host set of the same
    // name survives a search nobody is showing.
    if (ranges.length === 0 && !painted) return;
    editor.setHighlights(SEARCH_HIGHLIGHT_SET, ranges, {
      activeIndex: mode === 'all' ? activeIndex : ranges.length > 0 ? 0 : -1,
      priority: SEARCH_HIGHLIGHT_PRIORITY,
    });
    painted = ranges.length > 0;
  }

  function commit(next: Partial<DocumentSearchState>): void {
    const merged = { ...state, ...next };
    if (merged.matches !== state.matches && next.activeIndex === undefined) {
      merged.activeIndex = carriedActiveIndex(state, merged.matches);
      // The index can carry to another match, which the selection is not on.
      const carried = merged.matches[merged.activeIndex] ?? null;
      if (!sameRange(state.activeMatch, carried)) selectedAs = null;
    }
    merged.truncated = truncatedResult(merged.matches);
    merged.activeMatch = merged.matches[merged.activeIndex] ?? null;
    const changed = (Object.keys(merged) as (keyof DocumentSearchState)[]).some(
      (key) => merged[key] !== state[key]
    );
    if (!changed) return;
    state = merged;
    paint();
    for (const listener of [...listeners]) listener();
  }

  function derive(query = searched, options: DocumentSearchOptions = state): readonly TextMatch[] {
    if (query.length === 0) return EMPTY_MATCHES;
    return editor.findMatches(query, {
      matchCase: options.matchCase ?? false,
      wholeWord: options.wholeWord ?? false,
    });
  }

  function cancelDebounce(): void {
    timers.clearTimeout(timer);
    timer = undefined;
  }

  function run(): void {
    cancelDebounce();
    searched = state.query;
    commit({ matches: derive(), isPending: false });
  }

  // Results follow the document under the same query, after typing pauses: a rescan on every
  // keystroke would cost a document walk per character. Highlights stay on their text in
  // between, because the engine maps them through each edit. A load refreshes at once.
  let refreshTimer: number | undefined;
  let refreshFirstAt = 0;
  // When the results last followed the document, on the monotonic clock: a wall clock that
  // steps back would stop early updates. A new `find` keeps it, so the first edit after a
  // new search can update a full list at once. The debounced refresh paces the next one.
  let refreshedAt = -Infinity;
  const refreshNow = () => {
    timers.clearTimeout(refreshTimer);
    refreshTimer = undefined;
    refreshFirstAt = 0;
    refreshedAt = performance.now();
    if (searched.length > 0) commit({ matches: derive() });
  };
  const flushRefresh = () => {
    if (refreshTimer !== undefined) refreshNow();
  };
  // An edit that adds or removes a match shows before the typing pause, when the editor can
  // update the results without a story walk. The check runs in its own task after the edit,
  // never in the input handler. An edit that only moves matches waits for the refresh: the
  // highlights already follow it. Pace updates by the larger list so that adding
  // or removing many matches costs the same. A full list uses the entire interval.
  const early = searchWithoutWalk(editor);
  let earlyTimer: number | undefined;
  const refreshEarly = () => {
    earlyTimer = undefined;
    if (refreshTimer === undefined || searched.length === 0 || !early) return;
    const now = performance.now();
    const budget = ((now - refreshedAt) * SEARCH_MATCH_LIMIT) / SEARCH_REFRESH_MAX_WAIT_MS;
    if (state.matches.length > budget) return;
    // The session refuses a longer new list before it builds it.
    const matches = early(searched, state, Math.floor(budget));
    // An unchanged set of matches can still have different offsets.
    // Leave the scheduled refresh in place until we publish a complete update.
    if (
      !matches ||
      matches === 'unchanged' ||
      matches.length > budget ||
      !changesMembership(state.matches, matches)
    )
      return;
    refreshedAt = now;
    timers.clearTimeout(refreshTimer);
    refreshTimer = undefined;
    refreshFirstAt = 0;
    commit({ matches });
  };
  editor.on('change', (change) => {
    if (searched.length === 0) return;
    if (change.source) return refreshNow();
    const now = Date.now();
    if (refreshFirstAt === 0) refreshFirstAt = now;
    timers.clearTimeout(refreshTimer);
    const wait = Math.min(SEARCH_DEBOUNCE_MS, SEARCH_REFRESH_MAX_WAIT_MS - (now - refreshFirstAt));
    refreshTimer = timers.setTimeout(refreshNow, Math.max(0, wait));
    if (early && earlyTimer === undefined) earlyTimer = timers.setTimeout(refreshEarly, 0);
  });
  // The editing mode narrows which stories search can reach, and the review view which text.
  const visibilityChanged = observeContentVisibility(editor);
  let { editingMode, reviewDisplayMode, hiddenReviewAuthors } = editor.snapshot();
  editor.on('selectionChange', (snapshot) => {
    if (
      !visibilityChanged() &&
      snapshot.editingMode === editingMode &&
      snapshot.reviewDisplayMode === reviewDisplayMode &&
      snapshot.hiddenReviewAuthors === hiddenReviewAuthors
    ) {
      return;
    }
    ({ editingMode, reviewDisplayMode, hiddenReviewAuthors } = snapshot);
    refreshNow();
  });

  // A query still waiting for its debounce is the one the reader means.
  const runPendingQuery = () => {
    if (state.query !== searched) session.find(state.query);
  };

  const step = (delta: number, options?: DocumentSearchNavigateOptions): boolean => {
    flushRefresh();
    const count = state.matches.length;
    if (count === 0) return false;
    const from = state.activeIndex < 0 ? (delta > 0 ? -1 : 0) : state.activeIndex;
    return session.goTo((from + delta + count) % count, options);
  };

  const session: DocumentSearch = {
    getState: () => state,
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    find(query, options = {}) {
      cancelDebounce();
      searched = query;
      const matchCase = options.matchCase ?? state.matchCase;
      const wholeWord = options.wholeWord ?? state.wholeWord;
      const matches = derive(query, { matchCase, wholeWord });
      if (options.highlight === undefined || options.highlight === 'none') {
        requests.delete(findRequest);
      } else {
        requests.set(findRequest, options.highlight);
      }
      commit({ query, matchCase, wholeWord, matches, activeIndex: -1, isPending: false });
      // A request change with unchanged results still repaints.
      paint();
      if (options.selectFirst) session.goTo(0);
      return state.matches;
    },
    setQuery(query) {
      if (query === state.query) return;
      cancelDebounce();
      // Typing back to the searched query needs no new search.
      if (query !== searched) timer = timers.setTimeout(run, SEARCH_DEBOUNCE_MS);
      commit({ query, isPending: query !== searched });
    },
    setMatchCase(value) {
      commit({ matchCase: value, matches: derive(searched, { ...state, matchCase: value }) });
    },
    setWholeWord(value) {
      commit({ wholeWord: value, matches: derive(searched, { ...state, wholeWord: value }) });
    },
    goTo(index, options) {
      // Never select a match from results an edit has made stale.
      flushRefresh();
      const match = state.matches[index];
      if (!match) return false;
      if (options?.focus) editor.focus();
      // The selection write can move focus into the pages: the browser focuses the editing host
      // that gets the selection. Without `focus`, give focus back, so that the next Enter in a
      // search box goes to the next match and does not replace the selected match.
      const host = hostElementOfEditor(editor);
      const keep = options?.focus ? null : focusedOutsideEditor(host);
      const result = editor.selectMatch(match);
      if (keep && host && keep.isConnected && focusedElement(host) !== keep) {
        keep.focus({ preventScroll: true });
      }
      if (!result.ok) return false;
      // The selection as the editor made it: a field match selects its whole field.
      selectedAs = selectionKey(editor);
      commit({ activeIndex: index });
      return true;
    },
    next: (options) => step(1, options),
    previous: (options) => step(-1, options),
    replace(text, options) {
      runPendingQuery();
      flushRefresh();
      const index = state.activeIndex;
      const active = state.activeMatch;
      if (!active) {
        return step(1, options) ? { ok: true, changed: false } : NO_MATCH;
      }
      // Replace only the match the reader sees selected: the selection this search made is
      // still the selection. After a click or an edit elsewhere, select the active match again
      // first, so the next Replace changes what is on screen.
      if (selectionKey(editor) !== selectedAs) {
        if (session.goTo(index, options)) return { ok: true, changed: false };
        return step(1, options) ? { ok: true, changed: false } : NO_MATCH;
      }
      // The matches after the active one in its paragraph. After the edit, the same number of
      // matches at or after its start are those matches. Any more are new: the replacement
      // text, or tracked deleted text that suggesting mode keeps. A new match that starts
      // before the replaced text and runs into it is new too. Skip all of them.
      const laterInBlock = countFrom(state.matches, active, (match) => match.start > active.start);
      const result = editor.exec({ type: 'replaceMatch', match: active, text });
      flushRefresh();
      const { matches } = state;
      if (matches.length === 0) {
        commit({ activeIndex: -1 });
        return result;
      }
      const fromActive = countFrom(matches, active, (match) => match.start >= active.start);
      const into = countFrom(
        matches,
        active,
        (match) => match.start < active.start && match.start + match.length > active.start
      );
      const target = (index + into + Math.max(0, fromActive - laterInBlock)) % matches.length;
      if (!session.goTo(target, options)) commit({ activeIndex: -1 });
      return result;
    },
    replaceAll(text) {
      runPendingQuery();
      if (searched.length === 0) {
        return { ok: false, code: 'invalidArgs', reason: 'there is no query to replace' };
      }
      const result = editor.exec({
        type: 'replaceAllMatches',
        query: searched,
        text,
        matchCase: state.matchCase,
        wholeWord: state.wholeWord,
      });
      flushRefresh();
      // No match is current after Replace all. A carried index could name a match that the
      // replacement text made, which no selection shows.
      commit({ activeIndex: -1 });
      return result;
    },
    clear() {
      cancelDebounce();
      searched = '';
      requests.delete(findRequest);
      commit({ query: '', matches: EMPTY_MATCHES, activeIndex: -1, isPending: false });
    },
    showHighlights(mode) {
      const token = {};
      requests.set(token, mode);
      paint();
      return () => {
        if (!requests.delete(token)) return;
        paint();
      };
    },
  };
  sessions.set(editor, session);
  return session;
}
