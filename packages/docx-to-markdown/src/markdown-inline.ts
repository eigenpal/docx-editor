import {
  revisionsAreDeletion,
  type SemanticLayout,
  type StyleSpanRecord,
} from '@docx-editor.dev/core/layout';
import {
  concatMarkdown,
  literalMarkdown,
  wrapMarkdown,
  type MappedMarkdown,
  type MarkdownSourceSlice,
} from './markdown-source-map.ts';
import { plainUrlRanges, tableSafeDestination } from './markdown-urls.ts';

type MarkdownInlineStyle = 'strike' | 'italic' | 'bold';

export interface MarkdownTextToken {
  readonly span: StyleSpanRecord;
  readonly paragraphId: string;
  readonly sourceText: string;
  readonly sourceOffset?: number;
  readonly exact?: boolean;
}

type MarkdownInlineChunk =
  | {
      readonly kind: 'text';
      readonly sourceText: string;
      readonly styles: readonly MarkdownInlineStyle[];
      readonly semanticStyles: readonly MarkdownInlineStyle[];
      readonly paragraphId: string;
      readonly sourceStart: number;
      readonly sourceEnd: number;
      readonly exact: boolean;
      /** Keep w:hyperlink labels (CT_Hyperlink, ECMA-376 Part 1, 17.16.22) separate from plain URLs. */
      readonly link?: StyleSpanRecord['link'];
      readonly url?: {
        readonly kind: 'autolink' | 'link';
        readonly prefix: string;
        readonly suffix: string;
      };
    }
  | { readonly kind: 'boundary'; readonly value: MappedMarkdown };

interface MarkdownInlineContext {
  readonly tableCell: boolean;
  readonly hardBreakHtml?: boolean;
  /** A Markdown heading already communicates uniform bold emphasis. */
  readonly suppressBold?: boolean;
  readonly displayMode: SemanticLayout['displayMode'];
  readonly sourceScope: string;
  readonly sourceCapture?: MarkdownSourceCapture;
}

export interface MarkdownSourceCapture {
  /** Scopes whose cross-paragraph occurrences require every paragraph's source slices. */
  readonly allSourceScopes: ReadonlySet<string>;
  /** Sorted source boundaries needed for each reviewed paragraph. */
  readonly offsetsBySource: ReadonlyMap<string, readonly number[]>;
}

export function markdownSourceCaptureKey(sourceScope: string, paragraphId: string): string {
  return `${sourceScope}\0${paragraphId}`;
}

const MARKDOWN_PUNCTUATION = new Set('\\`*{}[]()#+-.!_|~=');
const MARKDOWN_UNICODE_PUNCTUATION = /[\p{P}\p{S}]/u;
const WORD_CHARACTER = /[\p{L}\p{N}]/u;

function isInWordHyphen(
  value: string,
  index: number,
  adjacent: { readonly before?: string; readonly after?: string }
): boolean {
  if (value[index] !== '-') return false;
  const before = index > 0 ? sourceEdge(value.slice(0, index), 'last') : adjacent.before;
  const after =
    index + 1 < value.length ? sourceEdge(value.slice(index + 1), 'first') : adjacent.after;
  return (
    before !== undefined &&
    after !== undefined &&
    WORD_CHARACTER.test(before) &&
    WORD_CHARACTER.test(after)
  );
}

function assertNever(value: never): never {
  throw new TypeError(`Unsupported Markdown inline style: ${String(value)}`);
}

/** Escape every file-derived character that can open Markdown or raw HTML. */
export function escapeText(value: string, tableCell = false): string {
  return escapedText(value, tableCell).markdown;
}

function escapedText(
  value: string,
  tableCell: boolean,
  requestedBoundaries: ReadonlySet<number> = new Set(),
  adjacent: { readonly before?: string; readonly after?: string } = {}
): { readonly markdown: string; readonly boundaries: ReadonlyMap<number, number> } {
  let markdown = '';
  const boundaries = new Map<number, number>();
  const record = (offset: number): void => {
    if (requestedBoundaries.has(offset)) boundaries.set(offset, markdown.length);
  };
  record(0);
  let index = 0;
  while (index < value.length) {
    const character = value[index]!;
    if (character === '\r' && value[index + 1] === '\n') {
      markdown += tableCell ? '<br>' : '  \n';
      index += 1;
      record(index);
      index += 1;
      record(index);
      continue;
    }
    if (character === '\r' || character === '\n' || character === '\f') {
      markdown += tableCell ? '<br>' : '  \n';
    } else if (character === '&') {
      markdown += '&amp;';
    } else if (character === '<') {
      markdown += '&lt;';
    } else if (character === '>') {
      markdown += '&gt;';
    } else if (character === '\t') {
      markdown += ' ';
    } else {
      if (MARKDOWN_PUNCTUATION.has(character) && !isInWordHyphen(value, index, adjacent)) {
        markdown += '\\';
      }
      markdown += character;
    }
    index += 1;
    record(index);
  }
  return { markdown, boundaries };
}

type MarkdownTextChunk = Extract<MarkdownInlineChunk, { kind: 'text' }>;

function sliceTextChunk(
  chunk: MarkdownTextChunk,
  chunkStart: number,
  from: number,
  to: number
): MarkdownTextChunk {
  const start = from - chunkStart;
  const end = to - chunkStart;
  if (start === 0 && end === chunk.sourceText.length) return chunk;
  return {
    ...chunk,
    sourceText: chunk.sourceText.slice(start, end),
    ...(chunk.exact
      ? { sourceStart: chunk.sourceStart + start, sourceEnd: chunk.sourceStart + end }
      : {}),
  };
}

/**
 * A single address can span several w:t (CT_Text, ECMA-376 Part 1, 17.3.3.31) elements.
 * Keep each piece's source range. A hidden revision can leave a gap between adjacent pieces.
 */
function autolinkTextSegment(
  segment: readonly MarkdownTextChunk[],
  output: MarkdownInlineChunk[],
  tableCell: boolean,
  continues: boolean
) {
  const starts: number[] = [];
  let text = '';
  for (const chunk of segment) {
    starts.push(text.length);
    text += chunk.sourceText;
  }
  starts.push(text.length);
  // Ranges arrive in order, so each cursor only moves forward and the pass stays linear.
  const cursor = (): ((from: number, to: number) => MarkdownTextChunk[]) => {
    let first = 0;
    return (from, to) => {
      const sliced: MarkdownTextChunk[] = [];
      while (first < segment.length && starts[first + 1]! <= from) first += 1;
      for (let index = first; index < segment.length && starts[index]! < to; index += 1) {
        const start = Math.max(from, starts[index]!);
        const end = Math.min(to, starts[index + 1]!);
        if (end > start) sliced.push(sliceTextChunk(segment[index]!, starts[index]!, start, end));
      }
      return sliced;
    };
  };
  const addressPieces = cursor();
  const plainPieces = cursor();
  let position = 0;
  for (const { start, end, atEnd } of plainUrlRanges(text)) {
    const address = addressPieces(start, end);
    // The external link writer already surrounds its label with Markdown link syntax.
    if (address.some(({ link }) => link?.kind === 'external' && link.href)) continue;
    const url = text.slice(start, end);
    if ((continues && atEnd) || address.some((piece) => piece.link !== undefined)) {
      // Some GFM renderers run link detection again after decoding escapes. A fixed, empty
      // comment splits the trigger without adding visible characters to a label or page fragment.
      for (const match of url.matchAll(/https?(?=:\/\/)|www(?=\.)|@/gi)) {
        const split = start + match.index + match[0].length;
        for (const piece of plainPieces(position, split)) output.push(piece);
        output.push({ kind: 'boundary', value: literalMarkdown('<!---->') });
        position = split;
      }
      continue;
    }
    if (address.some((piece) => !sameInlineStyles(piece.styles, address[0]!.styles))) continue;
    for (const piece of plainPieces(position, start)) output.push(piece);
    // GFM preserves the backslash in an autolink containing a table separator. Use a
    // separate label and destination in a w:tc (CT_Tc, ECMA-376 Part 1, 17.4.65).
    const kind = tableCell && url.includes('|') ? 'link' : 'autolink';
    const prefix = kind === 'link' ? '[' : '<';
    // The scanner excludes angle brackets. They protect parentheses in the destination.
    const suffix = kind === 'link' ? `](<${tableSafeDestination(url)}>)` : '>';
    for (const [index, piece] of address.entries()) {
      output.push({
        ...piece,
        url: {
          kind,
          prefix: index === 0 ? prefix : '',
          suffix: index === address.length - 1 ? suffix : '',
        },
      });
    }
    position = end;
  }
  for (const piece of plainPieces(position, text.length)) output.push(piece);
}

function autolinkPlainUrls(
  chunks: readonly MarkdownInlineChunk[],
  tableCell: boolean,
  continues: boolean
): readonly MarkdownInlineChunk[] {
  if (!chunks.some((chunk) => chunk.kind === 'text' && chunk.sourceText.includes(':')))
    return chunks;
  const output: MarkdownInlineChunk[] = [];
  let index = 0;
  while (index < chunks.length) {
    const chunk = chunks[index]!;
    if (chunk.kind !== 'text') {
      output.push(chunk);
      index += 1;
      continue;
    }
    const segment: MarkdownTextChunk[] = [];
    while (index < chunks.length) {
      const candidate = chunks[index]!;
      if (candidate.kind !== 'text' || candidate.paragraphId !== chunk.paragraphId) break;
      segment.push(candidate);
      index += 1;
    }
    autolinkTextSegment(segment, output, tableCell, continues && index === chunks.length);
  }
  return output;
}

function mappedTextChunk(
  chunk: Extract<MarkdownInlineChunk, { kind: 'text' }>,
  tableCell: boolean,
  capture: MarkdownSourceCapture | undefined,
  sourceScope: string,
  adjacent: { readonly before?: string; readonly after?: string } = {}
): MappedMarkdown {
  const requested = capture?.offsetsBySource.get(
    markdownSourceCaptureKey(sourceScope, chunk.paragraphId)
  );
  const raw = chunk.url?.kind === 'autolink';
  const wrap = (value: MappedMarkdown) =>
    chunk.url ? wrapMarkdown(value, chunk.url.prefix, chunk.url.suffix) : value;
  const escaped = (offsets: ReadonlySet<number>) =>
    escapedText(chunk.sourceText, tableCell, offsets, adjacent);
  if (!capture || (!capture.allSourceScopes.has(sourceScope) && !requested)) {
    return wrap(literalMarkdown(raw ? chunk.sourceText : escaped(new Set()).markdown));
  }
  // Review range lookup uses binary search. Insert both endpoints in source order.
  const relativeBoundaries = new Set<number>([0]);
  if (chunk.exact) {
    const offsets = requested ?? [];
    let low = 0;
    let high = offsets.length;
    while (low < high) {
      const middle = (low + high) >>> 1;
      if (offsets[middle]! < chunk.sourceStart) low = middle + 1;
      else high = middle;
    }
    for (let index = low; index < offsets.length; index += 1) {
      const offset = offsets[index]!;
      if (offset > chunk.sourceEnd) break;
      relativeBoundaries.add(offset - chunk.sourceStart);
    }
  }
  relativeBoundaries.add(chunk.sourceText.length);
  const rendered = raw ? undefined : escaped(relativeBoundaries);
  const markdown = rendered?.markdown ?? chunk.sourceText;
  const markdownBoundaries = chunk.exact
    ? Array.from(relativeBoundaries, (offset) => ({
        sourceOffset: chunk.sourceStart + offset,
        markdownOffset: rendered ? rendered.boundaries.get(offset)! : offset,
      }))
    : undefined;
  const source: MarkdownSourceSlice = {
    sourceScope,
    paragraphId: chunk.paragraphId,
    sourceStart: chunk.sourceStart,
    sourceEnd: chunk.sourceEnd,
    markdownStart: 0,
    markdownEnd: markdown.length,
    ...(markdownBoundaries ? { markdownBoundaries } : {}),
    exact: chunk.exact,
  };
  return wrap({ markdown, sources: [source] });
}

function markdownInlineStyles(
  span: StyleSpanRecord,
  context: MarkdownInlineContext
): readonly MarkdownInlineStyle[] {
  const deleted =
    context.displayMode === 'all-markup' &&
    span.revisions !== undefined &&
    revisionsAreDeletion(span.revisions);
  // Strike stays innermost. GFM refuses an intraword `~~` opener immediately before another
  // delimiter, while `*~~text~~*` and `**~~text~~**` remain valid in every transition direction.
  return [
    ...(span.style.italic ? (['italic'] as const) : []),
    ...(span.style.bold && !context.suppressBold ? (['bold'] as const) : []),
    ...(span.style.strike || span.style.doubleStrike || deleted ? (['strike'] as const) : []),
  ];
}

function sameInlineStyles(
  left: readonly MarkdownInlineStyle[],
  right: readonly MarkdownInlineStyle[]
): boolean {
  return left.length === right.length && left.every((style, index) => style === right[index]);
}

function isBridgeableWhitespace(value: string): boolean {
  return value.length > 0 && /^[ \t]+$/u.test(value);
}

/**
 * Documents commonly divide a visually continuous phrase into one run per word. `writeText`
 * keeps leading and trailing whitespace outside delimiters so an isolated run always produces valid
 * Markdown. When whitespace is surrounded by matching styled runs in the same paragraph, it is
 * safe—and materially cleaner—to retain that style across the run boundary.
 */
function bridgeMatchingStylesAcrossWhitespace(
  chunks: readonly MarkdownInlineChunk[]
): MarkdownInlineChunk[] {
  const bridged = [...chunks];
  let index = 0;
  while (index < chunks.length) {
    const chunk = chunks[index];
    if (
      chunk?.kind !== 'text' ||
      chunk.styles.length > 0 ||
      !isBridgeableWhitespace(chunk.sourceText)
    ) {
      index += 1;
      continue;
    }
    const start = index;
    let matchingWhitespaceStyles = true;
    while (index < chunks.length) {
      const candidate = chunks[index];
      if (
        candidate?.kind !== 'text' ||
        candidate.styles.length > 0 ||
        candidate.paragraphId !== chunk.paragraphId ||
        !isBridgeableWhitespace(candidate.sourceText)
      ) {
        break;
      }
      if (!sameInlineStyles(candidate.semanticStyles, chunk.semanticStyles)) {
        matchingWhitespaceStyles = false;
      }
      index += 1;
    }
    const previous = chunks[start - 1];
    const next = chunks[index];
    if (
      previous?.kind !== 'text' ||
      next?.kind !== 'text' ||
      previous.paragraphId !== chunk.paragraphId ||
      next.paragraphId !== chunk.paragraphId ||
      !matchingWhitespaceStyles ||
      previous.styles.length === 0 ||
      !sameInlineStyles(chunk.semanticStyles, previous.styles) ||
      !sameInlineStyles(previous.styles, next.styles)
    ) {
      continue;
    }
    for (let whitespace = start; whitespace < index; whitespace += 1) {
      const candidate = chunks[whitespace];
      if (candidate?.kind === 'text')
        bridged[whitespace] = { ...candidate, styles: previous.styles };
    }
  }
  return bridged;
}

function markdownStyleDelimiter(style: MarkdownInlineStyle): string {
  switch (style) {
    case 'strike':
      return '~~';
    case 'italic':
      return '*';
    case 'bold':
      return '**';
    default:
      return assertNever(style);
  }
}

function markdownStyleTag(style: MarkdownInlineStyle): string {
  switch (style) {
    case 'strike':
      return 'del';
    case 'italic':
      return 'em';
    case 'bold':
      return 'strong';
    default:
      return assertNever(style);
  }
}

function sharedStylePrefix(
  left: readonly MarkdownInlineStyle[],
  right: readonly MarkdownInlineStyle[]
): number {
  let retained = 0;
  while (retained < left.length && retained < right.length && left[retained] === right[retained]) {
    retained += 1;
  }
  return retained;
}

function sourceEdge(value: string, edge: 'first' | 'last'): string | undefined {
  if (value.length === 0) return undefined;
  if (edge === 'first') return String.fromCodePoint(value.codePointAt(0)!);
  const last = value.length - 1;
  const lastCodeUnit = value.charCodeAt(last);
  const previousCodeUnit = last > 0 ? value.charCodeAt(last - 1) : 0;
  const startsSurrogatePair =
    lastCodeUnit >= 0xdc00 &&
    lastCodeUnit <= 0xdfff &&
    previousCodeUnit >= 0xd800 &&
    previousCodeUnit <= 0xdbff;
  return value.slice(startsSurrogatePair ? last - 1 : last);
}

function chunkAdjacency(
  chunks: readonly MarkdownInlineChunk[],
  index: number
): { readonly before?: string; readonly after?: string } {
  const current = chunks[index];
  if (current?.kind !== 'text') return {};
  const previous = chunks[index - 1];
  const next = chunks[index + 1];
  return {
    ...(previous?.kind === 'text' && previous.paragraphId === current.paragraphId
      ? { before: sourceEdge(previous.sourceText, 'last') }
      : {}),
    ...(next?.kind === 'text' && next.paragraphId === current.paragraphId
      ? { after: sourceEdge(next.sourceText, 'first') }
      : {}),
  };
}

/** The first or last Markdown character a chunk writes, for delimiter flanking. */
function chunkEdge(chunk: MarkdownInlineChunk, edge: 'first' | 'last'): string | undefined {
  if (chunk.kind === 'boundary') return sourceEdge(chunk.value.markdown, edge);
  const wrapper = edge === 'first' ? chunk.url?.prefix : chunk.url?.suffix;
  if (wrapper) return sourceEdge(wrapper, edge);
  return sourceEdge(chunk.sourceText, edge);
}

function inlineIslandNeedsHtml(
  chunks: readonly MarkdownInlineChunk[],
  start: number,
  end: number
): boolean {
  for (let index = start; index < end; index += 1) {
    const chunk = chunks[index]!;
    if (chunk.kind !== 'text') continue;
    const previous = chunks[index - 1];
    const next = chunks[index + 1];
    const previousStyles =
      index > start && previous?.kind === 'text' ? previous.styles : ([] as const);
    const nextStyles = index + 1 < end && next?.kind === 'text' ? next.styles : ([] as const);
    const opensStyle = sharedStylePrefix(previousStyles, chunk.styles) < chunk.styles.length;
    const closesStyle = sharedStylePrefix(chunk.styles, nextStyles) < chunk.styles.length;
    const first = chunkEdge(chunk, 'first');
    const last = chunkEdge(chunk, 'last');
    const before = previous ? chunkEdge(previous, 'last') : undefined;
    const after = next ? chunkEdge(next, 'first') : undefined;
    // Backslash escaping punctuation does not change CommonMark delimiter flanking. Use fixed
    // semantic tags for this island when a delimiter would open or close against that boundary.
    if (
      opensStyle &&
      first &&
      before &&
      MARKDOWN_UNICODE_PUNCTUATION.test(first) &&
      !/\s/u.test(before)
    ) {
      return true;
    }
    if (
      closesStyle &&
      last &&
      after &&
      MARKDOWN_UNICODE_PUNCTUATION.test(last) &&
      !/\s/u.test(after)
    ) {
      return true;
    }
  }
  return false;
}

function htmlInlineIsland(
  chunks: readonly MarkdownInlineChunk[],
  start: number,
  end: number,
  tableCell: boolean,
  capture: MarkdownSourceCapture | undefined,
  sourceScope: string
): MappedMarkdown {
  const parts: MappedMarkdown[] = [];
  let openStyles: readonly MarkdownInlineStyle[] = [];
  for (let index = start; index < end; index += 1) {
    const chunk = chunks[index]!;
    if (chunk.kind !== 'text') continue;
    const retained = sharedStylePrefix(openStyles, chunk.styles);
    for (let styleIndex = openStyles.length - 1; styleIndex >= retained; styleIndex -= 1) {
      parts.push(literalMarkdown(`</${markdownStyleTag(openStyles[styleIndex]!)}>`));
    }
    for (let styleIndex = retained; styleIndex < chunk.styles.length; styleIndex += 1) {
      parts.push(literalMarkdown(`<${markdownStyleTag(chunk.styles[styleIndex]!)}>`));
    }
    parts.push(
      mappedTextChunk(chunk, tableCell, capture, sourceScope, chunkAdjacency(chunks, index))
    );
    openStyles = chunk.styles;
  }
  for (let index = openStyles.length - 1; index >= 0; index -= 1) {
    parts.push(literalMarkdown(`</${markdownStyleTag(openStyles[index]!)}>`));
  }
  return concatMarkdown(parts);
}

/** Keep delimiter state across run, line, and page-fragment boundaries of one logical paragraph. */
export class MarkdownInlineWriter {
  readonly #context: MarkdownInlineContext;
  readonly #chunks: MarkdownInlineChunk[] = [];

  constructor(context: MarkdownInlineContext) {
    this.#context = context;
  }

  #writeSourceText(
    token: MarkdownTextToken,
    sourceText: string,
    relativeStart: number,
    styles: readonly MarkdownInlineStyle[],
    exact: boolean,
    semanticStyles: readonly MarkdownInlineStyle[] = styles
  ): void {
    if (sourceText.length === 0) return;
    this.#chunks.push({
      kind: 'text',
      sourceText,
      styles,
      semanticStyles,
      paragraphId: token.paragraphId,
      link: token.span.link,
      sourceStart: exact
        ? token.span.range.start + (token.sourceOffset ?? 0) + relativeStart
        : token.span.range.start,
      sourceEnd: exact
        ? token.span.range.start + (token.sourceOffset ?? 0) + relativeStart + sourceText.length
        : token.span.range.end,
      exact,
    });
  }

  writeText(token: MarkdownTextToken): void {
    // `trimStart`/`trimEnd` split on the same `\s` set as `/^(\s*)([\s\S]*?)(\s*)$/`, in
    // linear time. The lazy middle retried the trailing `\s*$` at every inner whitespace
    // run, which is quadratic on a long run that does not reach the end.
    const source = token.sourceText;
    const textStart = source.length - source.trimStart().length;
    const textEnd = textStart === source.length ? textStart : source.trimEnd().length;
    const leading = source.slice(0, textStart);
    const text = source.slice(textStart, textEnd);
    const trailing = source.slice(textEnd);
    const exact =
      token.exact ??
      (token.span.projected !== true &&
        token.span.equation === undefined &&
        token.sourceText.length === token.span.range.end - token.span.range.start);
    const styles = markdownInlineStyles(token.span, this.#context);
    this.#writeSourceText(token, leading, 0, [], exact, styles);
    this.#writeSourceText(token, text, leading.length, styles, exact);
    this.#writeSourceText(token, trailing, leading.length + text.length, [], exact, styles);
  }

  writeBoundary(markdown: string): void {
    this.writeMappedBoundary(literalMarkdown(markdown));
  }

  writeMappedBoundary(value: MappedMarkdown): void {
    if (value.markdown.length === 0 && value.sources.length === 0) return;
    this.#chunks.push({ kind: 'boundary', value });
  }

  finishMapped(continues = false): MappedMarkdown {
    const bridged = bridgeMatchingStylesAcrossWhitespace(this.#chunks);
    const chunks = autolinkPlainUrls(bridged, this.#context.tableCell, continues);
    const parts: MappedMarkdown[] = [];
    let openStyles: readonly MarkdownInlineStyle[] = [];
    const transition = (nextStyles: readonly MarkdownInlineStyle[]): void => {
      const retained = sharedStylePrefix(openStyles, nextStyles);
      for (let index = openStyles.length - 1; index >= retained; index -= 1) {
        parts.push(literalMarkdown(markdownStyleDelimiter(openStyles[index]!)));
      }
      for (let index = retained; index < nextStyles.length; index += 1) {
        parts.push(literalMarkdown(markdownStyleDelimiter(nextStyles[index]!)));
      }
      openStyles = nextStyles;
    };
    for (let index = 0; index < chunks.length; index += 1) {
      const chunk = chunks[index]!;
      if (chunk.kind === 'boundary') {
        transition([]);
        parts.push(chunk.value);
        continue;
      }
      if (chunk.styles.length === 0) {
        transition([]);
        parts.push(this.#mappedSourceChunk(chunk, index, chunks));
        continue;
      }
      let end = index + 1;
      while (end < chunks.length) {
        const candidate = chunks[end];
        if (candidate?.kind !== 'text' || candidate.styles.length === 0) break;
        end += 1;
      }
      if (inlineIslandNeedsHtml(chunks, index, end)) {
        transition([]);
        parts.push(
          htmlInlineIsland(
            chunks,
            index,
            end,
            this.#context.tableCell || this.#context.hardBreakHtml === true,
            this.#context.sourceCapture,
            this.#context.sourceScope
          )
        );
        index = end - 1;
        continue;
      }
      // We checked all style transitions in this group. Do not rescan each suffix.
      for (let cursor = index; cursor < end; cursor += 1) {
        const styled = chunks[cursor]!;
        if (styled.kind !== 'text') continue;
        transition(styled.styles);
        parts.push(this.#mappedSourceChunk(styled, cursor, chunks));
      }
      index = end - 1;
    }
    transition([]);
    return concatMarkdown(parts);
  }

  #mappedSourceChunk(
    chunk: Extract<MarkdownInlineChunk, { kind: 'text' }>,
    index: number,
    chunks: readonly MarkdownInlineChunk[]
  ): MappedMarkdown {
    const tableCell = this.#context.tableCell || this.#context.hardBreakHtml === true;
    return mappedTextChunk(
      chunk,
      tableCell,
      this.#context.sourceCapture,
      this.#context.sourceScope,
      chunkAdjacency(chunks, index)
    );
  }

  finish(): string {
    return this.finishMapped().markdown;
  }
}
