import type {
  MarkdownComment,
  MarkdownPage,
  MarkdownReviewBinding,
  MarkdownReviewUnmappedReason,
} from '@docx-editor.dev/docx-to-markdown';

export interface ReviewSelectionPresentation {
  readonly markdown: string;
  readonly source: string;
  readonly label: 'Selected text' | 'Partial Markdown selection' | 'Containing Markdown construct';
  readonly unmappedReasons: readonly MarkdownReviewUnmappedReason[];
}

export type PageReviewSelectionIndex = ReadonlyMap<string, ReviewSelectionPresentation>;

export interface CommentThreadReply {
  readonly comment: MarkdownComment;
  readonly depth: number;
}

export interface CommentThread {
  readonly root: MarkdownComment;
  readonly replies: readonly CommentThreadReply[];
}

export function pageReviewSelectionKey(pageNumber: number, artifactId: string): string {
  return `${pageNumber}\0${artifactId}`;
}

type ReviewRange = MarkdownReviewBinding['ranges'][number];
const LINK_SYNTAX = /^(?:[<>\[]|\]\(<https?:\/\/[^<>]+>\))$/i;

// The exporter uses <address> or [escaped label](<destination>) for an address with a table pipe.
// Each alternative consumes a distinct opening delimiter. Escaped label characters consume a pair.
const URL_MARKUP =
  /<(https?:\/\/[^\s<>]+)>|\[(https?:\/\/(?:\\[^\s]|[^\\\s[\]<>])+)\]\(<https?:\/\/[^\s<>]+>\)/gi;

function linkLabels(markdown: string) {
  return Array.from(markdown.matchAll(URL_MARKUP), (match) => ({
    start: match.index + 1,
    end: match.index + 1 + (match[1] ?? match[2]!).length,
    after: match.index + match[0].length,
    raw: match[1] !== undefined,
  }));
}

/** Scan each reviewed field at most once. Bindings can arrive in any source order. */
function previewFor(markdown: string) {
  let labels: ReturnType<typeof linkLabels> | undefined;
  return (range: ReviewRange): string => {
    const { start, end } = range;
    const text = markdown.slice(start, end);
    if (range.precision !== 'exact' || !/[\\!*_~[\]&#|+.=@:-]/.test(text)) return text;
    labels ??= linkLabels(markdown);
    let low = 0;
    let high = labels.length;
    while (low < high) {
      const middle = (low + high) >>> 1;
      const link = labels[middle]!;
      if (start < link.start) high = middle;
      else if (start >= link.end) low = middle + 1;
      else {
        if (end > link.end) return text;
        if (start === link.start && end === link.end) return markdown.slice(start - 1, link.after);
        // Keep partial addresses literal, even if a path looks like Markdown. Table labels
        // already contain escapes. Some renderers detect links again after decoding escapes.
        const escaped = link.raw ? text.replace(/[\\!*_~[\]&#|+.=-]/g, '\\$&') : text;
        return escaped.replace(/https?(?=:\/\/)|www(?=\\?\.)|@/gi, '$&<!---->');
      }
    }
    return text;
  };
}

/** A single occurrence can span several exact ranges separated by generated link syntax. */
function* selectionParts(
  markdown: string,
  ranges: MarkdownReviewBinding['ranges'],
  previewOf: ReturnType<typeof previewFor>
) {
  let preview = '';
  let source = '';
  let previous: ReviewRange | undefined;
  for (const range of ranges) {
    if (previous) {
      const gap = markdown.slice(previous.end, range.start);
      const exact = previous.precision === 'exact' && range.precision === 'exact';
      if (exact && gap === '<!---->') {
        preview += gap;
      } else if (!exact || (gap && !LINK_SYNTAX.test(gap))) {
        yield { markdown: preview.trim(), source: source.trim() };
        preview = '';
        source = '';
      }
    }
    preview += previewOf(range);
    source += markdown.slice(range.start, range.end);
    previous = range;
  }
  yield { markdown: preview.trim(), source: source.trim() };
}

/** Index page-local review slices once per immutable result. */
export function indexPageReviewSelections(
  pages: readonly MarkdownPage[],
  bindings: readonly MarkdownReviewBinding[]
): PageReviewSelectionIndex {
  interface MutableSelection {
    selections: Map<string, string>;
    complete: boolean;
    containing: boolean;
    unmappedReasons: MarkdownReviewUnmappedReason[];
  }
  const mutable = new Map<string, MutableSelection>();
  const previews = new Map<string, ReturnType<typeof previewFor>>();
  for (const binding of bindings) {
    if (binding.projection.kind !== 'page') continue;
    const page = pages[binding.projection.pageIndex];
    if (!page || page.number !== binding.projection.pageNumber) continue;
    const key = pageReviewSelectionKey(page.number, binding.artifactId);
    const entry = mutable.get(key) ?? {
      selections: new Map<string, string>(),
      complete: true,
      containing: false,
      unmappedReasons: [],
    };
    mutable.set(key, entry);
    entry.complete &&= binding.coverage === 'complete';
    if (binding.unmappedReason && !entry.unmappedReasons.includes(binding.unmappedReason)) {
      entry.unmappedReasons.push(binding.unmappedReason);
    }
    const markdown = page[binding.projection.field];
    entry.containing ||= binding.ranges.some((range) => range.precision === 'containing-construct');
    const preview = previews.get(markdown) ?? previewFor(markdown);
    previews.set(markdown, preview);
    for (const selection of selectionParts(markdown, binding.ranges, preview)) {
      if (selection.source) entry.selections.set(selection.source, selection.markdown);
    }
  }

  const indexed = new Map<string, ReviewSelectionPresentation>();
  for (const [key, entry] of mutable) {
    indexed.set(key, {
      markdown: [...entry.selections.values()].join('\n\n'),
      source: [...entry.selections.keys()].join('\n\n'),
      label: entry.containing
        ? 'Containing Markdown construct'
        : entry.complete
          ? 'Selected text'
          : 'Partial Markdown selection',
      unmappedReasons: Object.freeze([...entry.unmappedReasons]),
    });
  }
  return indexed;
}

/** Resolve complete document-wide threads from the comments that make one page relevant. */
export function pageCommentThreads(
  pageComments: readonly MarkdownComment[],
  commentById: ReadonlyMap<string, MarkdownComment>
): readonly CommentThread[] {
  const roots: MarkdownComment[] = [];
  const seenRoots = new Set<string>();
  for (const pageComment of pageComments) {
    let root = pageComment;
    const ancestors = new Set([root.id]);
    while (root.parentId) {
      const parent = commentById.get(root.parentId);
      if (!parent || ancestors.has(parent.id)) break;
      ancestors.add(parent.id);
      root = parent;
    }
    if (!seenRoots.has(root.id)) {
      seenRoots.add(root.id);
      roots.push(root);
    }
  }

  return roots.map((root) => {
    const replies: CommentThreadReply[] = [];
    const seen = new Set([root.id]);
    const pending = root.replyIds.map((id) => ({ id, depth: 1 }));
    while (pending.length > 0) {
      const next = pending.shift()!;
      if (seen.has(next.id)) continue;
      seen.add(next.id);
      const reply = commentById.get(next.id);
      if (!reply) continue;
      replies.push({ comment: reply, depth: next.depth });
      pending.unshift(...reply.replyIds.map((id) => ({ id, depth: next.depth + 1 })));
    }
    return { root, replies };
  });
}
