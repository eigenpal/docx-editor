// One session shares batched queries within a package revision. Keep a
// separate bounded answer for a single active Find across adjacent edits.
import {
  collectNoteReferences,
  isSearchableQuery,
  type OoxmlPackage,
  type OoxmlPart,
  type TreeModelChange,
} from '@docx-editor.dev/core/store';
import type { HeaderFooterSectionResolution } from '../store/package/hf-references.ts';
import { currentFieldResultsMode } from '../store/package/field-result-mode.ts';
import { resolveNotesPart } from '../store/package/note-references.ts';
import { bodyStoryRoot } from '../store/package/story-blocks.ts';
import { createRecentRootCache } from '../store/store/recent-root-cache.ts';
import {
  collectSecondaryTextMatches,
  collectTextMatchesForQueries,
  searchLimit,
  secondarySearchStories,
  type DocumentSearchOptions,
  type DocumentSearchResult,
  type DocumentSearchSources,
} from './document-search.ts';
import { captureBodyOrder, carryBodyOrder, type BodyOrder } from './body-search-order.ts';
import { countEditedParagraph, updateBodySearch, type BodySearch } from './incremental-search.ts';
import { extendSearchEditRun, type SearchEditRun } from './search-edit-run.ts';
import type { SearchStory } from './document-search-frames.ts';
import {
  reusableSecondary,
  secondaryWithEvidence,
  type SecondarySearch,
} from './secondary-search-reuse.ts';

const CACHE_ENTRIES = 32;

/** An early answer: the matches of the last answer keep their paragraphs. */
export const UNCHANGED = 'unchanged';

type EarlyAnswer = DocumentSearchResult | typeof UNCHANGED | undefined;

type EarlySearch = (query: string, options?: DocumentSearchOptions, most?: number) => EarlyAnswer;

const withoutWalk = new WeakMap<SessionTextSearch, EarlySearch>();

/** The session's `findText`: one query, or many in one walk. */
export interface SessionTextSearch {
  (query: string, options?: DocumentSearchOptions): DocumentSearchResult;
  (queries: readonly string[], options?: DocumentSearchOptions): readonly DocumentSearchResult[];
}

function otherStories(
  part: OoxmlPart,
  pkg: OoxmlPackage,
  sections: readonly HeaderFooterSectionResolution[],
  collect: false
): boolean;
function otherStories(
  part: OoxmlPart,
  pkg: OoxmlPackage,
  sections: readonly HeaderFooterSectionResolution[]
): DocumentSearchSources | undefined;
function otherStories(
  part: OoxmlPart,
  pkg: OoxmlPackage,
  sections: readonly HeaderFooterSectionResolution[],
  collect = true
): DocumentSearchSources | boolean | undefined {
  const footnotes = resolveNotesPart(pkg, 'footnote') ?? null;
  const endnotes = resolveNotesPart(pkg, 'endnote') ?? null;
  if (
    !footnotes &&
    !endnotes &&
    !sections.some((section) => section.headers.size || section.footers.size)
  )
    return collect ? undefined : false;
  if (!collect) return true;
  const referencedNoteIds = { footnote: new Set<number>(), endnote: new Set<number>() };
  if (footnotes || endnotes) {
    for (const reference of collectNoteReferences(part)) {
      referencedNoteIds[reference.noteKind].add(reference.noteId);
    }
  }
  return { headerFooterBySection: sections, footnotes, endnotes, referencedNoteIds };
}

// A story after the body answers the same when it has the same part, root
// and navigation scope. Its text boxes come from the same immutable part.
function sameStories(a: readonly SearchStory[], b: readonly SearchStory[]): boolean {
  if (a.length !== b.length) return false;
  for (let index = 0; index < a.length; index++) {
    const left = a[index]!;
    const right = b[index]!;
    const x = left.scope;
    const y = right.scope;
    if (left.root !== right.root || left.part !== right.part || x?.kind !== y?.kind) return false;
    if (x?.kind === 'headerFooter' && y?.kind === 'headerFooter' && x.rId !== y.rId) return false;
    if (x?.kind === 'note' && y?.kind === 'note' && x.id !== y.id) return false;
  }
  return true;
}

// One walk scans the body first and the other stories with the budget that
// remains. A body answer under the budget plus a separate answer with the full
// budget gives the same matches and the same truncation.
function appendSecondary(
  body: DocumentSearchResult,
  secondary: DocumentSearchResult,
  limit: number
): DocumentSearchResult {
  if (body.truncated || !secondary.matches.length) return body;
  if (!body.matches.length) return secondary;
  const room = limit - body.matches.length;
  return {
    matches: [...body.matches, ...secondary.matches.slice(0, room)],
    truncated: secondary.truncated || secondary.matches.length > room,
  };
}

// Sessions share answers between consumers. Keep the same read-only contract for
// single and batched queries, including matches from other stories.
function protectResult(result: DocumentSearchResult) {
  if (Object.isFrozen(result)) return;
  for (const match of result.matches) {
    if (Object.isFrozen(match)) continue;
    if (match.scope?.kind === 'frame' && match.scope.owner) Object.freeze(match.scope.owner);
    if (match.scope) Object.freeze(match.scope);
    Object.freeze(match);
  }
  Object.freeze(result.matches);
  Object.freeze(result);
}

export function createSessionTextSearch(deps: {
  revision(): number;
  /** Calls `listener` with each published change, in order. */
  subscribe(listener: (change: TreeModelChange) => void): unknown;
  bodyPart(): OoxmlPart;
  currentPackage(): OoxmlPackage;
  headerFooterBySection(): readonly HeaderFooterSectionResolution[];
}): SessionTextSearch {
  let cache: {
    readonly revision: number;
    readonly pkg: OoxmlPackage;
    readonly results: Map<string, DocumentSearchResult | readonly DocumentSearchResult[]>;
  } | null = null;
  let latest: BodySearch | undefined;
  // The answer of the active single query in headers, footers and notes. A
  // body edit leaves their parts as they were, so the next refresh reuses it.
  // Its evidence lets a later text edit of one body paragraph keep it without a walk of
  // the body or of the notes: see `reusableSecondary`.
  let secondary: SecondarySearch | undefined;
  let history: ReturnType<typeof createRecentRootCache<BodySearch>> | undefined;
  // The edits since `latest`, folded into one change. Without an active query
  // a change costs one comparison.
  let run: SearchEditRun | undefined;
  deps.subscribe((change) => {
    run = latest
      ? extendSearchEditRun(run, change, latest.revision, deps.revision(), deps.currentPackage())
      : undefined;
  });

  function single(
    part: OoxmlPart,
    pkg: OoxmlPackage,
    query: string,
    options: DocumentSearchOptions,
    key: string,
    revision: number,
    walk: boolean,
    most = Infinity,
    // Matches that a reused answer of the other stories adds after the body.
    extra = 0
  ): DocumentSearchResult | typeof UNCHANGED | undefined {
    const body = bodyStoryRoot(part);
    if (!body || body.kind === 'textValue')
      return walk ? collectTextMatchesForQueries(part, [query], options)[0]! : undefined;
    // Undo and redo can restore the exact immutable part. Do not retain a
    // package per undo step. Separate projections and all query options by key.
    const restored = history?.get(part.root);
    if (restored?.key === key) {
      // The same immutable root gives the same body answer. At the same revision this is
      // an early answer that the complete search now takes.
      latest = restored.revision === revision ? restored : { ...restored, revision };
      history!.set(part.root, latest);
      return latest.result;
    }
    const change = latest?.key === key && run?.pkg === pkg ? run.change : null;
    // An early refresh reads the edited paragraph once. It needs only to know that the
    // matches keep their paragraphs, and it refuses a long answer before it builds it.
    const counted =
      !walk && change && latest
        ? countEditedParagraph(latest, change, revision, body, query, options, part.root)
        : undefined;
    if (counted?.unchanged) return UNCHANGED;
    if (counted && Math.min(searchLimit(options), counted.size + extra) > most) return;
    const updated =
      change && latest
        ? updateBodySearch(latest, change, revision, body, query, options, part.root, counted)
        : undefined;
    // An early refresh can only use an answer that needs no story walk.
    if (!updated && !walk) return;
    // A short query can reach its cap early. Extend the recorded positions
    // during the next longer search, without another walk or a shorter prefix.
    const carried = change && latest ? carryBodyOrder(latest, change, revision, body) : undefined;
    const reuse: BodyOrder | undefined = updated ? carried : (restored ?? carried);
    const capture =
      !updated && (!reuse || reuse.partial) ? captureBodyOrder(body, reuse) : undefined;
    const result =
      updated ??
      collectTextMatchesForQueries(part, [query], options, undefined, capture?.visit)[0]!;
    const order = capture?.finish(revision, result.truncated) ?? reuse;
    if (order) {
      latest = {
        key,
        revision,
        slots: order.slots,
        direct: order.direct,
        partial: order.partial,
        plain: order.plain,
        childCount: body.children.length,
        result,
      };
      // Undo and Redo find the roots of shown answers. An early answer takes the place of
      // the complete refresh that the editor then cancels, so it joins them too.
      (history ??= createRecentRootCache<BodySearch>(2)).set(part.root, latest);
    } else latest = undefined;
    return result;
  }

  // ECMA-376 Part 1: the main document part holds w:body (CT_Body, §17.2.2).
  // Each w:hdr and w:ftr (CT_HdrFtr, §17.10.4, §17.10.3) and each notes part
  // (CT_Footnotes, §17.11.15; CT_Endnotes, §17.11.8) is a separate part. A
  // body change can still change the stories that a search reads, for example
  // a removed w:footnoteReference or w:endnoteReference (CT_FtnEdnRef,
  // §17.11.14, §17.11.7). Compare the current story list and scan it again
  // only if it changed.
  function withSecondary(
    body: DocumentSearchResult,
    part: OoxmlPart,
    query: string,
    options: DocumentSearchOptions,
    key: string,
    revision: number,
    sources: DocumentSearchSources
  ): DocumentSearchResult {
    const stories = secondarySearchStories(sources);
    const same = secondary?.key === key && sameStories(secondary.stories, stories);
    const result = same ? secondary!.result : collectSecondaryTextMatches(stories, query, options);
    if (!same) protectResult(result);
    secondary = secondaryWithEvidence(key, stories, result, part, sources, revision);
    return appendSecondary(body, result, searchLimit(options));
  }

  /**
   * The answer of the other stories when the edits since the last answer cannot change them,
   * checked without a walk. It reads the current edit run, so call it before `single`.
   */
  function reusedSecondary(
    part: OoxmlPart,
    pkg: OoxmlPackage,
    key: string,
    revision: number
  ): SecondarySearch | undefined {
    const body = bodyStoryRoot(part);
    if (!body || body.kind === 'textValue') return;
    const change = latest?.key === key && run?.pkg === pkg ? run.change : null;
    return reusableSecondary(
      secondary,
      latest,
      change,
      key,
      revision,
      part,
      body,
      pkg,
      deps.headerFooterBySection
    );
  }

  /** `body` followed by the reused answer of the other stories, and the evidence moved on. */
  function withReused(
    body: DocumentSearchResult,
    reused: SecondarySearch,
    options: DocumentSearchOptions,
    revision: number
  ): DocumentSearchResult {
    // Only an answer kept by the body search can carry the evidence to the next edit.
    secondary = latest?.revision === revision ? { ...reused, revision } : reused;
    return appendSecondary(body, reused.result, searchLimit(options));
  }

  function search(
    query: string | readonly string[],
    options: DocumentSearchOptions,
    walk: boolean,
    most = Infinity
  ): DocumentSearchResult | readonly DocumentSearchResult[] | typeof UNCHANGED | undefined {
    const revision = deps.revision();
    const pkg = deps.currentPackage();
    const many = typeof query !== 'string';
    const flags = `${options.matchCase === true ? 'c' : ''}${options.wholeWord === true ? 'w' : ''}`;
    const scope = `${options.limit ?? ''}:${options.stories ?? 'all'}:${options.view ?? 'allMarkup'}`;
    const key = JSON.stringify([currentFieldResultsMode(), flags, scope, query]);
    if (cache?.revision !== revision || cache.pkg !== pkg)
      cache = { revision, pkg, results: new Map() };
    const cached = cache.results.get(key);
    if (cached) return cached;
    const part = deps.bodyPart();
    let result: DocumentSearchResult | DocumentSearchResult[];
    if (!walk) {
      // Notes, headers and footers need a complete walk. Their parts are
      // found by relationship, without reading the body story.
      if (many || !isSearchableQuery(query)) return;
      // Headers, footers and notes keep their answer only with evidence that the edits
      // since the last answer cannot change them.
      let reused: SecondarySearch | undefined;
      // A capped body answer needs no other story. Without evidence, take only such an answer.
      let capped = false;
      if (
        options.stories !== 'body' &&
        otherStories(part, pkg, deps.headerFooterBySection(), false)
      ) {
        reused = reusedSecondary(part, pkg, key, revision);
        if (!reused) {
          if (latest?.key !== key || !latest.result.truncated) return;
          capped = true;
        }
      }
      const extra = reused?.result.matches.length ?? 0;
      const early = single(part, pkg, query, options, key, revision, false, most, extra);
      if (!early || early === UNCHANGED) return early;
      // The body answer stays for the complete search at this revision, by its root.
      if (capped && !early.truncated) return;
      result = reused ? withReused(early, reused, options, revision) : early;
    } else if (
      !many &&
      options.stories !== 'body' &&
      isSearchableQuery(query) &&
      otherStories(part, pkg, deps.headerFooterBySection(), false)
    ) {
      // The complete refresh after an early check that kept the matches in their paragraphs:
      // the same evidence keeps the other stories without a note reference scan.
      const reused = reusedSecondary(part, pkg, key, revision);
      const body = single(part, pkg, query, options, key, revision, true) as DocumentSearchResult;
      // A capped body answer is the whole answer: no note reference scan.
      if (reused) result = withReused(body, reused, options, revision);
      else if (body.truncated) result = body;
      else {
        const sources = otherStories(part, pkg, deps.headerFooterBySection());
        result = sources ? withSecondary(body, part, query, options, key, revision, sources) : body;
      }
    } else {
      const sources =
        options.stories === 'body' || (!many && !isSearchableQuery(query))
          ? undefined
          : otherStories(part, pkg, deps.headerFooterBySection());
      result = many
        ? collectTextMatchesForQueries(part, query, options, sources)
        : !isSearchableQuery(query)
          ? collectTextMatchesForQueries(part, [query], options, sources)[0]!
          : // The branch above takes a query with other stories.
            (single(part, pkg, query, options, key, revision, true) as DocumentSearchResult);
    }
    if (Array.isArray(result)) {
      for (const item of result) protectResult(item);
      Object.freeze(result);
    } else protectResult(result);
    if (cache.results.size >= CACHE_ENTRIES)
      cache.results.delete(cache.results.keys().next().value!);
    cache.results.set(key, result);
    return result;
  }

  const findText = ((query: string | readonly string[], options: DocumentSearchOptions = {}) =>
    search(query, options, true)!) as SessionTextSearch;
  withoutWalk.set(
    findText,
    (query, options = {}, most) => search(query, options, false, most) as EarlyAnswer
  );
  return findText;
}

/**
 * Keep the early answer of `findText` on `scoped`, a wrapper of it. `wrap` gives the early
 * answer the same entry as the wrapper, for example the field-results mode of an editor, so
 * that both answers read the same cache key.
 */
export function scopeTextSearch(
  findText: SessionTextSearch,
  scoped: SessionTextSearch,
  wrap: (search: EarlySearch) => EarlySearch
): void {
  const early = withoutWalk.get(findText);
  if (early && scoped !== findText) withoutWalk.set(scoped, wrap(early));
}

/**
 * The answer `findText` gives for one query, when the session can give it without a story
 * walk: from the same revision, or from the previous answer after text edits of one body
 * paragraph. {@link UNCHANGED} when those edits keep the match count of their paragraph:
 * the session then reads that paragraph only and keeps its state. Otherwise undefined, and
 * the session stays as it was, with one exception below. Undefined also for a `findText` this
 * module did not create. Undefined, before any match is built, when the new answer has more
 * than `most` matches.
 *
 * The exception: without evidence that headers, footers and notes keep their answer, an
 * early answer is possible only after a capped answer, and only a capped body answer is
 * shown. A new uncapped body answer is then undefined, but the session keeps it for the
 * complete `findText` at the same revision, which then collects the other stories again.
 */
export function findTextWithoutWalk(
  findText: SessionTextSearch,
  query: string,
  options?: DocumentSearchOptions,
  most?: number
): EarlyAnswer {
  return withoutWalk.get(findText)?.(query, options, most);
}
