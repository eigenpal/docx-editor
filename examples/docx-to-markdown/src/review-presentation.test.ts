import { describe, expect, test } from 'bun:test';
import type {
  MarkdownComment,
  MarkdownPage,
  MarkdownReviewBinding,
} from '@docx-editor.dev/docx-to-markdown';
import {
  indexPageReviewSelections,
  pageCommentThreads,
  pageReviewSelectionKey,
} from './review-presentation';

const page = (markdown: string): MarkdownPage => ({
  id: 'page-1',
  number: 1,
  markdown,
  headerMarkdown: '',
  footerMarkdown: '',
  comments: [],
  trackedChanges: [],
});

const binding = (
  artifactId: string,
  options: Partial<MarkdownReviewBinding> = {}
): MarkdownReviewBinding => ({
  artifactId,
  artifactKind: 'comment',
  occurrenceIndex: 0,
  projection: { kind: 'page', pageIndex: 0, pageNumber: 1, field: 'markdown' },
  ranges: [{ start: 0, end: 4, unit: 'utf16-code-unit', precision: 'exact' }],
  coverage: 'complete',
  ...options,
});

describe('review presentation index', () => {
  test('distinguishes exact, partial, containing, and unmapped bindings', () => {
    const index = indexPageReviewSelections(
      [page('text and more')],
      [
        binding('exact'),
        binding('partial', { coverage: 'partial' }),
        binding('construct', {
          ranges: [
            { start: 0, end: 4, unit: 'utf16-code-unit', precision: 'containing-construct' },
          ],
        }),
        binding('unmapped', {
          ranges: [],
          coverage: 'none',
          unmappedReason: 'not-represented-in-markdown',
        }),
      ]
    );
    expect(index.get(pageReviewSelectionKey(1, 'exact'))?.label).toBe('Selected text');
    expect(index.get(pageReviewSelectionKey(1, 'partial'))?.label).toBe(
      'Partial Markdown selection'
    );
    expect(index.get(pageReviewSelectionKey(1, 'construct'))?.label).toBe(
      'Containing Markdown construct'
    );
    expect(index.get(pageReviewSelectionKey(1, 'unmapped'))).toMatchObject({
      markdown: '',
      label: 'Partial Markdown selection',
      unmappedReasons: ['not-represented-in-markdown'],
    });
  });

  test('indexes a dense binding set by artifact key', () => {
    const bindings = Array.from({ length: 2_000 }, (_, index) => binding(`artifact-${index}`));
    const indexed = indexPageReviewSelections([page('text')], bindings);
    expect(indexed.size).toBe(2_000);
    expect(indexed.get(pageReviewSelectionKey(1, 'artifact-1999'))?.markdown).toBe('text');
  });

  test('finds literal selections in many addresses regardless of binding order', () => {
    const url = '<https://a.example/x_y>';
    const markdown = Array(2_000).fill(url).join(' ');
    const bindings = Array.from({ length: 2_000 }, (_, i) => {
      const start = i * (url.length + 1) + url.indexOf('_');
      return binding(`url-${i}`, {
        ranges: [{ start, end: start + 1, unit: 'utf16-code-unit', precision: 'exact' }],
      });
    });
    const indexed = indexPageReviewSelections([page(markdown)], bindings.reverse());
    expect(indexed.size).toBe(2_000);
    for (const i of [0, 1000, 1999]) {
      expect(indexed.get(pageReviewSelectionKey(1, `url-${i}`))).toMatchObject({
        source: '_',
        markdown: '\\_',
      });
    }
  });

  test('escapes backslashes in raw address fragments without changing the source', () => {
    for (const [fragment, expected] of [
      [String.raw`a\\b`, String.raw`a\\\\b`],
      [String.raw`\*draft\*`, String.raw`\\\*draft\\\*`],
    ] as const) {
      const markdown = `<https://a.example/${fragment}/end>`;
      const start = markdown.indexOf(fragment);
      const range = {
        start,
        end: start + fragment.length,
        unit: 'utf16-code-unit',
        precision: 'exact',
      } as const;
      const index = indexPageReviewSelections(
        [page(markdown)],
        [binding('url', { ranges: [range] })]
      );
      expect(index.get(pageReviewSelectionKey(1, 'url'))).toMatchObject({
        source: fragment,
        markdown: expected,
      });
    }
  });

  test('joins partial link selections without including unselected text or other occurrences', () => {
    const markdown = 'See <https://a.example/path> now and more';
    const range = (start: number, end: number) =>
      ({ start, end, unit: 'utf16-code-unit', precision: 'exact' }) as const;
    const start = markdown.indexOf('https');
    const path = markdown.indexOf('/path');
    const after = markdown.indexOf(' now');
    const index = indexPageReviewSelections(
      [page(markdown)],
      [
        binding('prefix', { ranges: [range(0, start - 1), range(start, path)] }),
        binding('prefix', {
          occurrenceIndex: 1,
          ranges: [range(markdown.indexOf('more'), markdown.length)],
        }),
        binding('suffix', { ranges: [range(path, after - 1), range(after, after + 4)] }),
      ]
    );
    expect(index.get(pageReviewSelectionKey(1, 'prefix'))?.source).toBe(
      'See https://a.example\n\nmore'
    );
    expect(index.get(pageReviewSelectionKey(1, 'suffix'))?.markdown).toBe('/path now');
  });

  test('keeps unplaced replies and nested descendants in the page root thread', () => {
    const comment = (
      id: string,
      parentId: string | undefined,
      replyIds: readonly string[]
    ): MarkdownComment => ({
      kind: 'comment',
      id,
      author: id,
      initials: id,
      text: id,
      resolved: false,
      ...(parentId ? { parentId } : {}),
      replyIds,
      orphaned: false,
      occurrences: [],
    });
    const root = comment('root', undefined, ['child']);
    const child = comment('child', 'root', ['grandchild']);
    const grandchild = comment('grandchild', 'child', []);
    const byId = new Map([root, child, grandchild].map((entry) => [entry.id, entry]));
    expect(pageCommentThreads([root], byId)).toEqual([
      {
        root,
        replies: [
          { comment: child, depth: 1 },
          { comment: grandchild, depth: 2 },
        ],
      },
    ]);
  });
});
