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
import {
  canExtendBodyOrder,
  captureBodyOrder,
  carryBodyOrder,
  type BodyOrder,
} from './body-search-order.ts';
import { updateBodySearch, type BodySearch } from './incremental-search.ts';
import { extendSearchEditRun, type SearchEditRun } from './search-edit-run.ts';
import type { SearchStory } from './document-search-frames.ts';

const CACHE_ENTRIES = 32;

/** The session's `findText`: one query, or many in one walk. */
export interface SessionTextSearch {
  (query: string, options?: DocumentSearchOptions): DocumentSearchResult;
  (queries: readonly string[], options?: DocumentSearchOptions): readonly DocumentSearchResult[];
}

function otherStories(
  part: OoxmlPart,
  pkg: OoxmlPackage,
  sections: readonly HeaderFooterSectionResolution[]
): DocumentSearchSources | undefined {
  const footnotes = resolveNotesPart(pkg, 'footnote') ?? null;
  const endnotes = resolveNotesPart(pkg, 'endnote') ?? null;
  if (
    !footnotes &&
    !endnotes &&
    !sections.some((section) => section.headers.size || section.footers.size)
  )
    return;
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
  let secondary:
    | {
        readonly key: string;
        readonly stories: readonly SearchStory[];
        readonly result: DocumentSearchResult;
      }
    | undefined;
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
    revision: number
  ) {
    const body = bodyStoryRoot(part);
    if (!body || body.kind === 'textValue')
      return collectTextMatchesForQueries(part, [query], options)[0]!;
    // Undo and redo can restore the exact immutable part. Do not retain a
    // package per undo step. Separate projections and all query options by key.
    const restored = history?.get(part.root);
    if (restored?.key === key && restored.revision !== revision) {
      latest = { ...restored, revision };
      history!.set(part.root, latest);
      return latest.result;
    }
    const change = latest?.key === key && run?.pkg === pkg ? run.change : null;
    const updated =
      change && latest
        ? updateBodySearch(latest, change, revision, body, query, options)
        : undefined;
    // A short query can reach its cap early. Extend its direct-child positions
    // during the next longer search, without another walk or a shorter prefix.
    const carried = change && latest ? carryBodyOrder(latest, change, revision, body) : undefined;
    const reuse: BodyOrder | undefined = updated ? carried : (restored ?? carried);
    const capture =
      !updated && (!reuse || canExtendBodyOrder(reuse, body))
        ? captureBodyOrder(body, reuse)
        : undefined;
    const result =
      updated ??
      collectTextMatchesForQueries(part, [query], options, undefined, capture?.visit)[0]!;
    const order = capture?.finish(revision) ?? reuse;
    if (order) {
      latest = {
        key,
        revision,
        slots: order.slots,
        plain: order.plain,
        childCount: body.children.length,
        result,
      };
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
    part: OoxmlPart,
    pkg: OoxmlPackage,
    query: string,
    options: DocumentSearchOptions,
    key: string,
    revision: number,
    sources: DocumentSearchSources
  ): DocumentSearchResult {
    const body = single(part, pkg, query, options, key, revision);
    if (body.truncated) return body;
    const stories = secondarySearchStories(sources);
    if (secondary?.key !== key || !sameStories(secondary.stories, stories)) {
      const result = collectSecondaryTextMatches(stories, query, options);
      protectResult(result);
      secondary = { key, stories, result };
    }
    return appendSecondary(body, secondary.result, searchLimit(options));
  }

  return ((query: string | readonly string[], options: DocumentSearchOptions = {}) => {
    const revision = deps.revision();
    const pkg = deps.currentPackage();
    const many = typeof query !== 'string';
    const flags = `${options.matchCase === true ? 'c' : ''}${options.wholeWord === true ? 'w' : ''}`;
    const scope = `${options.limit ?? ''}:${options.stories ?? 'all'}`;
    const key = JSON.stringify([currentFieldResultsMode(), flags, scope, query]);
    if (cache?.revision !== revision || cache.pkg !== pkg)
      cache = { revision, pkg, results: new Map() };
    const cached = cache.results.get(key);
    if (cached) return cached;
    const part = deps.bodyPart();
    const sources =
      options.stories === 'body' || (!many && !isSearchableQuery(query))
        ? undefined
        : otherStories(part, pkg, deps.headerFooterBySection());
    const result = many
      ? collectTextMatchesForQueries(part, query, options, sources)
      : !isSearchableQuery(query)
        ? collectTextMatchesForQueries(part, [query], options, sources)[0]!
        : sources
          ? withSecondary(part, pkg, query, options, key, revision, sources)
          : single(part, pkg, query, options, key, revision);
    if (Array.isArray(result)) {
      for (const item of result) protectResult(item);
      Object.freeze(result);
    } else protectResult(result);
    if (cache.results.size >= CACHE_ENTRIES)
      cache.results.delete(cache.results.keys().next().value!);
    cache.results.set(key, result);
    return result;
  }) as SessionTextSearch;
}
